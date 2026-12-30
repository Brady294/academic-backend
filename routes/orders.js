const express = require("express");
const router = express.Router();

const authenticateToken = require("../middleware/authMiddleware");
const db = require("../db");

const { calculatePrice } = require("../utils/pricing");

const TECHNICAL_SUBJECTS = [
  "Computer Science",
  "Computer Engineering",
  "Software Engineering",
  "Information Technology",
  "Information Systems",
  "Data Science",
  "Web Development",
  "Electrical Engineering",
  "Electronic Engineering",
];

const TECHNICAL_SERVICES = [
  "Programming",
  "Software Development",
  "Web Development",
  "Data Analysis",
  "Technical Project",
  "Engineering Project",
];

function isTechnicalOrder(subject, serviceType) {
  const normalizedSubject = String(subject || "")
    .trim()
    .toLowerCase();

  const normalizedService = String(serviceType || "")
    .trim()
    .toLowerCase();

  const technicalSubject = TECHNICAL_SUBJECTS.some(
    (item) => item.toLowerCase() === normalizedSubject
  );

  const technicalService = TECHNICAL_SERVICES.some(
    (item) => item.toLowerCase() === normalizedService
  );

  return technicalSubject || technicalService;
}

function getDeadlineHours(deadline) {
  const deadlineDate = new Date(deadline);

  if (Number.isNaN(deadlineDate.getTime())) {
    throw new Error("Invalid deadline.");
  }

  const hoursRemaining =
    (deadlineDate.getTime() - Date.now()) / (1000 * 60 * 60);

  if (hoursRemaining <= 0) {
    throw new Error("Deadline must be in the future.");
  }

  return hoursRemaining;
}

function isValidTimezone(timezone) {
  if (!timezone) {
    return false;
  }

  try {
    Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
    });

    return true;
  } catch {
    return false;
  }
}

/*
|--------------------------------------------------------------------------
| Shared order query
|--------------------------------------------------------------------------
| Adds the most recent payment claim and whether any claim has been
| approved. The approved flag is used by the student portal to display
| the verified payment state.
|--------------------------------------------------------------------------
*/

const ORDER_PAYMENT_FIELDS = `
  orders.*,
  latest_payment.status AS payment_claim_status,
  latest_payment.payment_method,
  EXISTS (
    SELECT 1
    FROM order_payment_claims approved_claim
    WHERE approved_claim.order_id = orders.id
      AND approved_claim.status = 'approved'
  ) AS payment_approved
`;

const LATEST_PAYMENT_JOIN = `
  LEFT JOIN LATERAL (
    SELECT
      status,
      payment_method,
      submitted_at
    FROM order_payment_claims
    WHERE order_id = orders.id
    ORDER BY submitted_at DESC, id DESC
    LIMIT 1
  ) latest_payment ON TRUE
`;

/*
|--------------------------------------------------------------------------
| Create Order
|--------------------------------------------------------------------------
*/

router.post("/", authenticateToken, async (req, res) => {
  try {
    const {
      title,
      subject,
      service_type,
      academic_level,
      pages,
      spacing,
      citation_style,
      deadline,
      instructions,
      client_timezone,
      timezone: submittedTimezone,
    } = req.body;

    if (
      !title ||
      !subject ||
      !service_type ||
      !academic_level ||
      !pages ||
      !deadline
    ) {
      return res.status(400).json({
        message: "Please fill all required fields.",
      });
    }

    const requestedTimezone =
      client_timezone || submittedTimezone;

    const timezone =
      requestedTimezone && isValidTimezone(requestedTimezone)
        ? requestedTimezone
        : "UTC";

    const pageCount = Number(pages);

    if (!Number.isFinite(pageCount) || pageCount < 1) {
      return res.status(400).json({
        message: "Number of pages must be at least 1.",
      });
    }

    let deadlineHours;

    try {
      deadlineHours = getDeadlineHours(deadline);
    } catch (error) {
      return res.status(400).json({
        message: error.message,
      });
    }

    const technicalOrder = isTechnicalOrder(
      subject,
      service_type
    );

    let budget = null;
    let pricingStatus = "calculated";

    if (technicalOrder) {
      pricingStatus = "pending_review";
    } else {
      try {
        const pricing = calculatePrice(
          pageCount,
          academic_level,
          deadlineHours
        );

        budget = pricing.total;
      } catch (error) {
        return res.status(400).json({
          message: error.message,
        });
      }
    }

    const result = await db.query(
      `
        INSERT INTO orders
        (
          user_id,
          title,
          subject,
          service_type,
          academic_level,
          pages,
          spacing,
          citation_style,
          deadline,
          instructions,
          budget,
          pricing_status,
          client_timezone
        )
        VALUES
        (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13
        )
        RETURNING *
      `,
      [
        req.user.id,
        title,
        subject,
        service_type,
        academic_level,
        pageCount,
        spacing || "Double",
        citation_style || null,
        deadline,
        instructions || "",
        budget,
        pricingStatus,
        timezone,
      ]
    );

    const order = result.rows[0];

    if (technicalOrder) {
      return res.status(201).json({
        message:
          "Order submitted successfully. Our team will review your technical requirements and provide the final price.",
        pricingStatus: "pending_review",
        requiresAdminQuote: true,
        order,
      });
    }

    return res.status(201).json({
      message: "Order created successfully.",
      pricingStatus: "calculated",
      requiresAdminQuote: false,
      pricing: {
        total: budget,
        currency: "USD",
        amountDue: budget,
      },
      order,
    });
  } catch (err) {
    console.error("Create Order Error:", err);

    return res.status(500).json({
      message: "Failed to create order.",
    });
  }
});

/*
|--------------------------------------------------------------------------
| Get My Orders
|--------------------------------------------------------------------------
*/

router.get("/", authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      `
        SELECT
          ${ORDER_PAYMENT_FIELDS}
        FROM orders
        ${LATEST_PAYMENT_JOIN}
        WHERE orders.user_id = $1
        ORDER BY orders.created_at DESC
      `,
      [req.user.id]
    );

    res.json(result.rows);
  } catch (err) {
    console.error("Get My Orders Error:", err);

    res.status(500).json({
      message: "Failed to fetch orders.",
    });
  }
});

/*
|--------------------------------------------------------------------------
| Get Single Order
|--------------------------------------------------------------------------
*/

router.get("/:id", authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      `
        SELECT
          ${ORDER_PAYMENT_FIELDS}
        FROM orders
        ${LATEST_PAYMENT_JOIN}
        WHERE orders.id = $1
          AND orders.user_id = $2
      `,
      [req.params.id, req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        message: "Order not found.",
      });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error("Get Single Order Error:", err);

    res.status(500).json({
      message: "Failed to fetch order.",
    });
  }
});

/*
|--------------------------------------------------------------------------
| Update Order
|--------------------------------------------------------------------------
*/

router.put("/:id", authenticateToken, async (req, res) => {
  try {
    const {
      title,
      subject,
      pages,
      instructions,
      deadline,
      client_timezone,
      timezone: submittedTimezone,
    } = req.body;

    const requestedTimezone =
      client_timezone || submittedTimezone;

    let timezone = requestedTimezone;

    if (timezone && !isValidTimezone(timezone)) {
      return res.status(400).json({
        message: "Invalid client timezone.",
      });
    }

    const result = await db.query(
      `
        UPDATE orders
        SET
          title = $1,
          subject = $2,
          pages = $3,
          instructions = $4,
          deadline = $5,
          client_timezone = COALESCE($6, client_timezone),
          updated_at = NOW()
        WHERE id = $7
          AND user_id = $8
        RETURNING *
      `,
      [
        title,
        subject,
        pages,
        instructions,
        deadline,
        timezone,
        req.params.id,
        req.user.id,
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        message: "Order not found.",
      });
    }

    res.json({
      message: "Order updated.",
      order: result.rows[0],
    });
  } catch (err) {
    console.error("Update Order Error:", err);

    res.status(500).json({
      message: "Failed to update order.",
    });
  }
});

/*
|--------------------------------------------------------------------------
| Delete Order
|--------------------------------------------------------------------------
*/

router.delete("/:id", authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      `
        DELETE FROM orders
        WHERE id = $1
          AND user_id = $2
        RETURNING *
      `,
      [req.params.id, req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        message: "Order not found.",
      });
    }

    res.json({
      message: "Order deleted successfully.",
    });
  } catch (err) {
    console.error("Delete Order Error:", err);

    res.status(500).json({
      message: "Failed to delete order.",
    });
  }
});

module.exports = router;