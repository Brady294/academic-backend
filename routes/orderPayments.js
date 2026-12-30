const express = require("express");
const pool = require("../db");
const auth = require("../middleware/authMiddleware");
const admin = require("../middleware/adminMiddleware");
const { convertFromUSD } = require("../utils/currency");

const router = express.Router();

function getClientCurrency(value) {
  const currency = String(value || "USD")
    .trim()
    .toUpperCase();

  if (!/^[A-Z]{3}$/.test(currency) || currency === "KES") {
    return "USD";
  }

  return currency;
}

async function getConvertedAmount(amount, currency) {
  const numericAmount = Number(amount);

  if (!Number.isFinite(numericAmount) || numericAmount < 0) {
    return {
      amount: null,
      currency: "USD",
    };
  }

  if (currency === "USD") {
    return {
      amount: numericAmount,
      currency: "USD",
    };
  }

  try {
    const convertedAmount = await convertFromUSD(
      numericAmount,
      currency
    );

    if (
      !Number.isFinite(Number(convertedAmount)) ||
      Number(convertedAmount) < 0
    ) {
      throw new Error("Invalid converted amount.");
    }

    return {
      amount: Number(convertedAmount),
      currency,
    };
  } catch (err) {
    console.error(
      `CURRENCY CONVERSION ERROR (${currency}):`,
      err.message
    );

    return {
      amount: numericAmount,
      currency: "USD",
    };
  }
}

/**
 * =========================================================
 * GET ACTIVE PAYMENT METHODS (CLIENT)
 * =========================================================
 */

router.get("/methods", auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
        id,
        method_code,
        display_name,
        recipient_name,
        recipient_phone,
        account_details,
        instructions
      FROM payment_methods
      WHERE is_active = TRUE
      ORDER BY sort_order ASC, display_name ASC`
    );

    return res.json(result.rows);
  } catch (err) {
    console.error("GET PAYMENT METHODS ERROR:", err);

    return res.status(500).json({
      error: "Unable to retrieve payment methods.",
    });
  }
});

/**
 * =========================================================
 * GET PAYMENT INFORMATION FOR AN ORDER (CLIENT)
 * =========================================================
 *
 * USD remains the base pricing currency.
 *
 * The client may request a preferred currency through:
 * ?currency=GBP
 *
 * KES is never returned as a client-facing currency.
 * If conversion fails, the endpoint falls back to USD.
 *
 */

router.get(
  "/orders/:orderId",
  auth,
  async (req, res) => {
    try {
      const { orderId } = req.params;
      const requestedCurrency = getClientCurrency(
        req.query.currency
      );

      const orderResult = await pool.query(
        `SELECT
          id,
          user_id,
          title,
          budget,
          pricing_status
        FROM orders
        WHERE id = $1`,
        [orderId]
      );

      if (orderResult.rows.length === 0) {
        return res.status(404).json({
          error: "Order not found.",
        });
      }

      const order = orderResult.rows[0];

      if (
        Number(order.user_id) !== Number(req.user.id) &&
        !req.user.is_admin
      ) {
        return res.status(403).json({
          error: "You are not allowed to view this payment information.",
        });
      }

      const methodsResult = await pool.query(
        `SELECT
          id,
          method_code,
          display_name,
          recipient_name,
          recipient_phone,
          account_details,
          instructions
        FROM payment_methods
        WHERE is_active = TRUE
        ORDER BY sort_order ASC, display_name ASC`
      );

      const claimsResult = await pool.query(
        `SELECT
          id,
          payment_method,
          status,
          review_note,
          submitted_at,
          reviewed_at
        FROM order_payment_claims
        WHERE order_id = $1
        ORDER BY submitted_at DESC, id DESC`,
        [orderId]
      );

      const latestClaim = claimsResult.rows[0] || null;

      const converted = await getConvertedAmount(
        order.budget,
        requestedCurrency
      );

      return res.json({
        order: {
          id: order.id,
          title: order.title,
          budget: order.budget,
          currency: "USD",
          pricing_status: order.pricing_status,
          amount_due: order.budget,
          amount_due_local: converted.amount,
          local_currency: converted.currency,
        },
        payment_methods: methodsResult.rows,
        latest_claim: latestClaim,
        claims: claimsResult.rows,
        payment_approved: claimsResult.rows.some(
          (claim) => claim.status === "approved"
        ),
      });
    } catch (err) {
      console.error("GET ORDER PAYMENT ERROR:", err);

      return res.status(500).json({
        error: "Unable to retrieve order payment information.",
      });
    }
  }
);

/**
 * =========================================================
 * SUBMIT PAYMENT CLAIM (CLIENT)
 * =========================================================
 *
 * The client confirms that payment has been sent.
 * This does not mark the order as paid.
 * An admin must verify receipt before approval.
 *
 */

router.post(
  "/orders/:orderId/claims",
  auth,
  async (req, res) => {
    let client;

    try {
      client = await pool.connect();

      const { orderId } = req.params;
      const { payment_method } = req.body;

      if (
        !payment_method ||
        typeof payment_method !== "string" ||
        !payment_method.trim()
      ) {
        return res.status(400).json({
          error: "Select a payment method.",
        });
      }

      await client.query("BEGIN");

      const orderResult = await client.query(
        `SELECT
          id,
          user_id,
          budget,
          pricing_status
        FROM orders
        WHERE id = $1
        FOR UPDATE`,
        [orderId]
      );

      if (orderResult.rows.length === 0) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error: "Order not found.",
        });
      }

      const order = orderResult.rows[0];

      if (Number(order.user_id) !== Number(req.user.id)) {
        await client.query("ROLLBACK");

        return res.status(403).json({
          error: "You are not allowed to submit payment for this order.",
        });
      }

      if (
        order.pricing_status === "pending_review" ||
        order.budget === null ||
        Number(order.budget) <= 0
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error: "This order must receive its final admin quotation first.",
        });
      }

      const approvedResult = await client.query(
        `SELECT id
        FROM order_payment_claims
        WHERE order_id = $1
          AND status = 'approved'
        LIMIT 1`,
        [orderId]
      );

      if (approvedResult.rows.length > 0) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          error: "Payment for this order has already been approved.",
        });
      }

      const methodResult = await client.query(
        `SELECT method_code
        FROM payment_methods
        WHERE method_code = $1
          AND is_active = TRUE`,
        [payment_method.trim()]
      );

      if (methodResult.rows.length === 0) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error: "The selected payment method is unavailable.",
        });
      }

      const existingClaim = await client.query(
        `SELECT id
        FROM order_payment_claims
        WHERE order_id = $1
          AND status = 'pending'
        LIMIT 1`,
        [orderId]
      );

      if (existingClaim.rows.length > 0) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          error: "A payment claim is already awaiting admin verification.",
        });
      }

      const claimResult = await client.query(
        `INSERT INTO order_payment_claims
        (
          order_id,
          user_id,
          payment_method,
          status
        )
        VALUES ($1, $2, $3, 'pending')
        RETURNING
          id,
          order_id,
          payment_method,
          status,
          submitted_at`,
        [
          orderId,
          req.user.id,
          payment_method.trim(),
        ]
      );

      await client.query("COMMIT");

      return res.status(201).json({
        message:
          "Payment claim submitted. Your payment remains pending until an admin verifies receipt.",
        claim: claimResult.rows[0],
      });
    } catch (err) {
      if (client) {
        await client.query("ROLLBACK");
      }

      if (err.code === "23505") {
        return res.status(409).json({
          error: "A pending payment claim already exists for this order.",
        });
      }

      console.error("SUBMIT PAYMENT CLAIM ERROR:", err);

      return res.status(500).json({
        error: "Unable to submit payment claim.",
      });
    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

/**
 * =========================================================
 * GET PAYMENT CLAIMS FOR AN ORDER (ADMIN)
 * =========================================================
 */

router.get(
  "/admin/orders/:orderId/claims",
  auth,
  admin,
  async (req, res) => {
    try {
      const { orderId } = req.params;

      const result = await pool.query(
        `SELECT
          c.*,
          u.first_name,
          u.last_name,
          u.email
        FROM order_payment_claims c
        JOIN users u
          ON u.id = c.user_id
        WHERE c.order_id = $1
        ORDER BY c.submitted_at DESC, c.id DESC`,
        [orderId]
      );

      return res.json(result.rows);
    } catch (err) {
      console.error("GET ADMIN PAYMENT CLAIMS ERROR:", err);

      return res.status(500).json({
        error: "Unable to retrieve payment claims.",
      });
    }
  }
);

/**
 * =========================================================
 * APPROVE OR REJECT PAYMENT CLAIM (ADMIN)
 * =========================================================
 *
 * Approval requires the actual KES amount received.
 * The admin is responsible for checking the M-Pesa statement.
 *
 */

router.patch(
  "/admin/claims/:claimId",
  auth,
  admin,
  async (req, res) => {
    const client = await pool.connect();

    try {
      const { claimId } = req.params;
      const { status, amount_received_kes, review_note } = req.body;

      if (!["approved", "rejected"].includes(status)) {
        return res.status(400).json({
          error: "Status must be approved or rejected.",
        });
      }

      let receivedAmount = null;

      if (status === "approved") {
        receivedAmount = Number(amount_received_kes);

        if (
          !Number.isFinite(receivedAmount) ||
          receivedAmount <= 0
        ) {
          return res.status(400).json({
            error: "Enter the positive KES amount received.",
          });
        }
      }

      await client.query("BEGIN");

      const claimResult = await client.query(
        `SELECT *
        FROM order_payment_claims
        WHERE id = $1
        FOR UPDATE`,
        [claimId]
      );

      if (claimResult.rows.length === 0) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error: "Payment claim not found.",
        });
      }

      const claim = claimResult.rows[0];

      if (claim.status !== "pending") {
        await client.query("ROLLBACK");

        return res.status(409).json({
          error: "This payment claim has already been reviewed.",
        });
      }

      if (status === "approved") {
        const otherApproved = await client.query(
          `SELECT id
          FROM order_payment_claims
          WHERE order_id = $1
            AND status = 'approved'
            AND id <> $2
          LIMIT 1`,
          [claim.order_id, claimId]
        );

        if (otherApproved.rows.length > 0) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            error: "Another payment claim for this order has already been approved.",
          });
        }
      }

      const updateResult = await client.query(
        `UPDATE order_payment_claims
        SET
          status = $1,
          amount_received_kes = $2,
          review_note = $3,
          reviewed_by = $4,
          reviewed_at = NOW()
        WHERE id = $5
        RETURNING *`,
        [
          status,
          receivedAmount,
          review_note || null,
          req.user.id,
          claimId,
        ]
      );

      await client.query("COMMIT");

      return res.json({
        message:
          status === "approved"
            ? "Payment claim approved."
            : "Payment claim rejected.",
        claim: updateResult.rows[0],
      });
    } catch (err) {
      await client.query("ROLLBACK");

      console.error("REVIEW PAYMENT CLAIM ERROR:", err);

      return res.status(500).json({
        error: "Unable to review payment claim.",
      });
    } finally {
      client.release();
    }
  }
);

/**
 * =========================================================
 * CREATE PAYMENT METHOD (ADMIN)
 * =========================================================
 */

router.post(
  "/admin/methods",
  auth,
  admin,
  async (req, res) => {
    try {
      const {
        method_code,
        display_name,
        recipient_name,
        recipient_phone,
        account_details,
        instructions,
        sort_order = 0,
        is_active = true,
      } = req.body;

      if (
        !method_code ||
        !display_name ||
        !instructions
      ) {
        return res.status(400).json({
          error: "Method code, display name and instructions are required.",
        });
      }

      const result = await pool.query(
        `INSERT INTO payment_methods
        (
          method_code,
          display_name,
          recipient_name,
          recipient_phone,
          account_details,
          instructions,
          sort_order,
          is_active,
          updated_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING *`,
        [
          method_code.trim(),
          display_name.trim(),
          recipient_name || null,
          recipient_phone || null,
          account_details || null,
          instructions.trim(),
          Number(sort_order) || 0,
          Boolean(is_active),
          req.user.id,
        ]
      );

      return res.status(201).json(result.rows[0]);
    } catch (err) {
      if (err.code === "23505") {
        return res.status(409).json({
          error: "A payment method with this code already exists.",
        });
      }

      console.error("CREATE PAYMENT METHOD ERROR:", err);

      return res.status(500).json({
        error: "Unable to create payment method.",
      });
    }
  }
);

/**
 * =========================================================
 * UPDATE PAYMENT METHOD (ADMIN)
 * =========================================================
 */

router.put(
  "/admin/methods/:methodId",
  auth,
  admin,
  async (req, res) => {
    try {
      const { methodId } = req.params;

      const {
        method_code,
        display_name,
        recipient_name,
        recipient_phone,
        account_details,
        instructions,
        sort_order,
        is_active,
      } = req.body;

      const result = await pool.query(
        `UPDATE payment_methods
        SET
          method_code = COALESCE($1, method_code),
          display_name = COALESCE($2, display_name),
          recipient_name = $3,
          recipient_phone = $4,
          account_details = $5,
          instructions = COALESCE($6, instructions),
          sort_order = COALESCE($7, sort_order),
          is_active = COALESCE($8, is_active),
          updated_by = $9,
          updated_at = NOW()
        WHERE id = $10
        RETURNING *`,
        [
          method_code === undefined ? null : method_code.trim(),
          display_name === undefined ? null : display_name.trim(),
          recipient_name ?? null,
          recipient_phone ?? null,
          account_details ?? null,
          instructions === undefined ? null : instructions.trim(),
          sort_order === undefined ? null : Number(sort_order),
          is_active === undefined ? null : Boolean(is_active),
          req.user.id,
          methodId,
        ]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          error: "Payment method not found.",
        });
      }

      return res.json(result.rows[0]);
    } catch (err) {
      if (err.code === "23505") {
        return res.status(409).json({
          error: "A payment method with this code already exists.",
        });
      }

      console.error("UPDATE PAYMENT METHOD ERROR:", err);

      return res.status(500).json({
        error: "Unable to update payment method.",
      });
    }
  }
);

/**
 * =========================================================
 * DELETE PAYMENT METHOD (ADMIN)
 * =========================================================
 *
 * Soft delete: deactivate the method so historical claims
 * continue to reference a valid payment method code.
 *
 */

router.delete(
  "/admin/methods/:methodId",
  auth,
  admin,
  async (req, res) => {
    try {
      const result = await pool.query(
        `UPDATE payment_methods
        SET
          is_active = FALSE,
          updated_by = $1,
          updated_at = NOW()
        WHERE id = $2
        RETURNING id, method_code, display_name, is_active`,
        [
          req.user.id,
          req.params.methodId,
        ]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          error: "Payment method not found.",
        });
      }

      return res.json({
        message: "Payment method deactivated.",
        method: result.rows[0],
      });
    } catch (err) {
      console.error("DELETE PAYMENT METHOD ERROR:", err);

      return res.status(500).json({
        error: "Unable to deactivate payment method.",
      });
    }
  }
);

module.exports = router;