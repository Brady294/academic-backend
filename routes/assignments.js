
const express = require("express");
const pool = require("../db");
const auth = require("../middleware/authMiddleware");
const admin = require("../middleware/adminMiddleware");
const upload = require("../middleware/upload");
const path = require("path");

const { calculatePrice } = require("../utils/pricing");
const { convertFromUSD } = require("../utils/currency");

const router = express.Router();

/**
 * =========================================================
 * TECHNICAL / PROGRAMMING DETECTION
 * =========================================================
 *
 * Technical work is NOT automatically priced.
 * The admin must review the requirements before quoting.
 */

const TECHNICAL_KEYWORDS = [
  "programming",
  "software",
  "coding",
  "computer science",
  "information technology",
  "software engineering",
  "data science",
  "artificial intelligence",
  "cybersecurity",
  "web development",
  "app development",
  "mobile development",
  "database",
  "sql",
  "python",
  "java",
  "javascript",
  "typescript",
  "c++",
  "c#",
  "matlab",
  "engineering",
  "program code",
  "source code",
  "debugging",
  "algorithm",
  "algorithms",
  "machine learning",
  "deep learning",
  "api development",
  "api integration",
  "backend development",
  "frontend development",
  "full stack",
  "full-stack",
];

function isTechnicalOrder({
  subject = "",
  service_type = "",
  title = "",
  instructions = "",
}) {
  const combinedText = [
    subject,
    service_type,
    title,
    instructions,
  ]
    .join(" ")
    .toLowerCase();

  return TECHNICAL_KEYWORDS.some((keyword) =>
    combinedText.includes(keyword.toLowerCase())
  );
}

/**
 * =========================================================
 * SUBMIT ASSIGNMENT (CLIENT)
 * =========================================================
 *
 * Requires authentication.
 */
router.post("/", auth, async (req, res) => {
  try {
    const {
      title,
      subject,
      instructions,
      deadline,
    } = req.body;

    if (!title || !subject || !instructions || !deadline) {
      return res.status(400).json({
        error:
          "Title, subject, instructions and deadline are required.",
      });
    }

    const result = await pool.query(
      `INSERT INTO assignments
       (user_id, title, subject, instructions, deadline)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [
        req.user.id,
        title,
        subject,
        instructions,
        deadline,
      ]
    );

    return res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error("ASSIGNMENT SUBMISSION ERROR:", err);

    return res.status(500).json({
      error: "Assignment submission failed",
    });
  }
});

/**
 * =========================================================
 * UPLOAD FILE TO ASSIGNMENT (CLIENT)
 * =========================================================
 *
 * Requires authentication.
 */
router.post(
  "/:id/upload",
  auth,
  upload.single("file"),
  async (req, res) => {
    try {
      const assignmentId = req.params.id;
      const file = req.file;

      if (!file) {
        return res.status(400).json({
          error: "No file uploaded",
        });
      }

      const assignmentResult = await pool.query(
        `SELECT *
         FROM assignments
         WHERE id = $1`,
        [assignmentId]
      );

      if (assignmentResult.rows.length === 0) {
        return res.status(404).json({
          error: "Assignment not found",
        });
      }

      const assignment = assignmentResult.rows[0];

      if (
        Number(assignment.user_id) !== Number(req.user.id) &&
        !req.user.is_admin
      ) {
        return res.status(403).json({
          error:
            "You are not allowed to upload files to this assignment",
        });
      }

      const result = await pool.query(
        `INSERT INTO assignment_files
         (
           assignment_id,
           original_name,
           stored_name,
           file_type,
           file_size
         )
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [
          assignmentId,
          file.originalname,
          file.filename,
          file.mimetype,
          file.size,
        ]
      );

      return res.status(201).json(result.rows[0]);
    } catch (err) {
      console.error("FILE UPLOAD ERROR:", err);

      return res.status(500).json({
        error: "File upload failed",
      });
    }
  }
);

/**
 * =========================================================
 * UPDATE ASSIGNMENT STATUS (ADMIN)
 * =========================================================
 *
 * Requires authentication + admin privileges.
 *
 * An assignment cannot be moved into progress until
 * its full payment has been verified by an admin.
 */
router.patch(
  "/:id/status",
  auth,
  admin,
  async (req, res) => {
    try {
      const { status } = req.body;
      const assignmentId = req.params.id;

      const validStatuses = [
        "submitted",
        "in_progress",
        "completed",
      ];

      if (!validStatuses.includes(status)) {
        return res.status(400).json({
          error: "Invalid status",
        });
      }

      if (status === "in_progress") {
        const assignmentResult = await pool.query(
          `SELECT id, total_amount, payment_status
           FROM assignments
           WHERE id = $1`,
          [assignmentId]
        );

        if (assignmentResult.rows.length === 0) {
          return res.status(404).json({
            error: "Assignment not found",
          });
        }

        const assignment = assignmentResult.rows[0];

        if (
          assignment.total_amount === null ||
          Number(assignment.total_amount) <= 0
        ) {
          return res.status(400).json({
            error:
              "An admin must set the final price before work can begin.",
          });
        }

        if (assignment.payment_status !== "fully_paid") {
          return res.status(400).json({
            error:
              "Full payment must be verified and approved before work can begin.",
          });
        }
      }

      const result = await pool.query(
        `UPDATE assignments
         SET status = $1
         WHERE id = $2
         RETURNING *`,
        [
          status,
          assignmentId,
        ]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          error: "Assignment not found",
        });
      }

      return res.json(result.rows[0]);
    } catch (err) {
      console.error("STATUS UPDATE ERROR:", err);

      return res.status(500).json({
        error: "Status update failed",
      });
    }
  }
);

/**
 * =========================================================
 * SET ASSIGNMENT PRICING (ADMIN)
 * =========================================================
 *
 * Requires authentication + admin privileges.
 *
 * The full quoted amount is due upfront.
 * The legacy deposit_amount column is retained for
 * database compatibility and set equal to total_amount.
 */
router.patch(
  "/:id/pricing",
  auth,
  admin,
  async (req, res) => {
    try {
      const { total_amount } = req.body;
      const assignmentId = req.params.id;

      const total = Number(total_amount);

      if (
        !Number.isFinite(total) ||
        total <= 0
      ) {
        return res.status(400).json({
          error:
            "Total amount must be a valid positive number.",
        });
      }

      const result = await pool.query(
        `UPDATE assignments
         SET
           total_amount = $1,
           deposit_amount = $1,
           paid_amount = 0,
           payment_status = 'unpaid'
         WHERE id = $2
         RETURNING *`,
        [
          total,
          assignmentId,
        ]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          error: "Assignment not found",
        });
      }

      return res.json(result.rows[0]);
    } catch (err) {
      console.error("PRICING UPDATE ERROR:", err);

      return res.status(500).json({
        error: "Pricing update failed",
      });
    }
  }
);

/**
 * =========================================================
 * RECORD PAYMENT (LEGACY CLIENT ENDPOINT)
 * =========================================================
 *
 * Direct client-submitted payments are disabled.
 *
 * A client must submit a payment claim through the
 * manual payment verification workflow. Only an admin
 * can verify receipt and approve payment.
 */
router.post(
  "/:id/pay",
  auth,
  async (req, res) => {
    return res.status(409).json({
      error:
        "Direct payment recording is disabled. Submit a payment claim for admin verification instead.",
    });
  }
);

/**
 * =========================================================
 * DOWNLOAD FILE
 * =========================================================
 *
 * Owner or admin.
 *
 * Normal users must have verified full payment before
 * downloading completed work.
 */
router.get(
  "/files/:fileId",
  auth,
  async (req, res) => {
    try {
      const fileId = req.params.fileId;

      const result = await pool.query(
        `SELECT
           af.*,
           a.user_id,
           a.payment_status
         FROM assignment_files af
         JOIN assignments a
           ON af.assignment_id = a.id
         WHERE af.id = $1`,
        [fileId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          error: "File not found",
        });
      }

      const file = result.rows[0];

      if (
        Number(file.user_id) !== Number(req.user.id) &&
        !req.user.is_admin
      ) {
        return res.status(403).json({
          error: "You are not allowed to access this file",
        });
      }

      if (
        file.payment_status !== "fully_paid" &&
        !req.user.is_admin
      ) {
        return res.status(403).json({
          error: "Complete verified payment required",
        });
      }

      const filePath = path.join(
        __dirname,
        "../uploads",
        file.stored_name
      );

      return res.download(
        filePath,
        file.original_name
      );
    } catch (err) {
      console.error("FILE DOWNLOAD ERROR:", err);

      return res.status(500).json({
        error: "File download failed",
      });
    }
  }
);

/**
 * =========================================================
 * PRICE PREVIEW (PUBLIC)
 * =========================================================
 *
 * This endpoint does NOT require authentication.
 *
 * Normal academic work:
 * High School = $10/page
 * University  = $12/page
 * Masters     = $18/page
 *
 * Deadline multiplier:
 * < 12 hours = 2.0
 * <= 24 hours = 1.5
 * <= 72 hours = 1.2
 * > 72 hours = 1.0
 *
 * The full amount is due upfront.
 *
 * Technical/programming work requires admin review.
 *
 * KES is not returned as a client-facing currency.
 */
router.post(
  "/preview-price",
  async (req, res) => {
    try {
      const {
        pages,
        academic_level,
        subject,
        service_type,
        title,
        instructions,
        deadline_hours,
        currency = "USD",
      } = req.body;

      const numericPages = Number(pages);
      const numericDeadlineHours = Number(deadline_hours);

      let requestedCurrency = String(currency || "USD")
        .trim()
        .toUpperCase();

      if (requestedCurrency === "KES") {
        requestedCurrency = "USD";
      }

      if (!/^[A-Z]{3}$/.test(requestedCurrency)) {
        return res.status(400).json({
          error: "A valid three-letter currency code is required.",
        });
      }

      if (
        !Number.isFinite(numericPages) ||
        numericPages <= 0
      ) {
        return res.status(400).json({
          error: "Pages must be a positive number",
        });
      }

      if (
        !academic_level ||
        typeof academic_level !== "string"
      ) {
        return res.status(400).json({
          error: "Academic level is required",
        });
      }

      if (
        !Number.isFinite(numericDeadlineHours) ||
        numericDeadlineHours <= 0
      ) {
        return res.status(400).json({
          error: "Deadline must be in the future",
        });
      }

      const technical = isTechnicalOrder({
        subject,
        service_type,
        title,
        instructions,
      });

      if (technical) {
        return res.json({
          technical: true,
          requires_admin_review: true,
          currency: requestedCurrency,
          base_price_per_page_usd: null,
          deadline_multiplier: null,
          price_per_page_usd: null,
          total_usd: null,
          total_converted: null,
          message:
            "Technical/programming work requires admin review. Please provide all necessary materials, source files, requirements, specifications and instructions. The final price will be provided by the admin.",
        });
      }

      const pricing = calculatePrice(
        numericPages,
        academic_level,
        numericDeadlineHours
      );

      const convertedTotal = await convertFromUSD(
        pricing.total,
        requestedCurrency
      );

      return res.json({
        technical: false,
        requires_admin_review: false,
        currency: requestedCurrency,
        base_price_per_page_usd: pricing.basePricePerPage,
        deadline_multiplier: pricing.deadlineMultiplier,
        price_per_page_usd: pricing.pricePerPage,
        total_usd: pricing.total,
        total_converted: Number(convertedTotal).toFixed(2),
        message: "Estimated full price calculated successfully.",
      });
    } catch (err) {
      console.error("PRICE PREVIEW ERROR:", err);

      return res.status(500).json({
        error: "Pricing calculation failed",
        message:
          err?.message ||
          "An unexpected pricing error occurred.",
      });
    }
  }
);

/**
 * =========================================================
 * EXPORT ROUTER
 * =========================================================
 */

module.exports = router;
