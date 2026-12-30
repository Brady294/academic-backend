
const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { OAuth2Client } = require("google-auth-library");
const pool = require("../db");

const router = express.Router();


router.get("/config-check", (req, res) => {
  return res.status(200).json({
    googleClientIdConfigured: Boolean(
      process.env.GOOGLE_CLIENT_ID
    ),
    jwtSecretConfigured: Boolean(
      process.env.JWT_SECRET
    ),
    refreshSecretConfigured: Boolean(
      process.env.JWT_REFRESH_SECRET
    ),
  });
});
const googleClient = new OAuth2Client(
  process.env.GOOGLE_CLIENT_ID
);

function createTokens(user) {
  const accessToken = jwt.sign(
    {
      id: user.id,
      email: user.email,
      is_admin: user.is_admin,
    },
    process.env.JWT_SECRET,
    { expiresIn: "20m" }
  );

  const refreshToken = jwt.sign(
    { id: user.id },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: "7d" }
  );

  return { accessToken, refreshToken };
}

router.post("/", async (req, res) => {
  const { credential } = req.body;

  if (!credential) {
    return res.status(400).json({
      error: "Google credential is required.",
    });
  }

  if (!process.env.GOOGLE_CLIENT_ID) {
    console.error("GOOGLE_CLIENT_ID is not configured.");

    return res.status(500).json({
      error: "Google authentication is not configured.",
    });
  }

  try {
    // Verify the ID token directly with Google.
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();

    if (
      !payload ||
      !payload.sub ||
      !payload.email ||
      payload.email_verified !== true
    ) {
      return res.status(401).json({
        error: "Google account email is not verified.",
      });
    }

    const googleSub = payload.sub;
    const email = payload.email.trim().toLowerCase();

    const name =
      payload.name ||
      [payload.given_name, payload.family_name]
        .filter(Boolean)
        .join(" ") ||
      email.split("@")[0];

    const firstName =
      payload.given_name || name.split(" ")[0] || null;

    const lastName =
      payload.family_name ||
      name.split(" ").slice(1).join(" ") ||
      null;

    const avatar = payload.picture || null;

    // Check whether this Google account is already linked.
    let result = await pool.query(
      `SELECT id, name, email, is_admin, is_verified, google_sub
       FROM users
       WHERE google_sub = $1`,
      [googleSub]
    );

    let user;

    if (result.rows.length > 0) {
      user = result.rows[0];

      // Refresh profile information without changing admin privileges.
      const updated = await pool.query(
        `UPDATE users
         SET name = $1,
             first_name = COALESCE(first_name, $2),
             last_name = COALESCE(last_name, $3),
             avatar = COALESCE($4, avatar),
             is_verified = true
         WHERE id = $5
         RETURNING id, name, email, is_admin, is_verified`,
        [name, firstName, lastName, avatar, user.id]
      );

      user = updated.rows[0];
    } else {
      // Check for an existing email/password account.
      result = await pool.query(
        `SELECT id, name, email, is_admin, is_verified, google_sub
         FROM users
         WHERE LOWER(email) = LOWER($1)
         LIMIT 1`,
        [email]
      );

      if (result.rows.length > 0) {
        const existingUser = result.rows[0];

        // Never silently link a Google identity already linked elsewhere.
        if (
          existingUser.google_sub &&
          existingUser.google_sub !== googleSub
        ) {
          return res.status(409).json({
            error:
              "This email is already linked to another Google account.",
          });
        }

        // Google has verified ownership of this email.
        // Link it to the existing account and preserve its admin role.
        const updated = await pool.query(
          `UPDATE users
           SET google_sub = $1,
               is_verified = true,
               verification_code = NULL,
               verification_code_expires = NULL,
               avatar = COALESCE($2, avatar)
           WHERE id = $3
           RETURNING id, name, email, is_admin, is_verified`,
          [googleSub, avatar, existingUser.id]
        );

        user = updated.rows[0];
      } else {
        // The existing schema requires a non-null password.
        // Generate an unpredictable password that the user never receives.
        const randomPassword = crypto
          .randomBytes(48)
          .toString("hex");

        const hashedPassword = await bcrypt.hash(
          randomPassword,
          12
        );

        const inserted = await pool.query(
          `INSERT INTO users (
             name,
             email,
             password,
             is_verified,
             verification_code,
             verification_code_expires,
             first_name,
             last_name,
             avatar,
             google_sub
           )
           VALUES ($1, $2, $3, true, NULL, NULL, $4, $5, $6, $7)
           RETURNING id, name, email, is_admin, is_verified`,
          [
            name,
            email,
            hashedPassword,
            firstName,
            lastName,
            avatar,
            googleSub,
          ]
        );

        user = inserted.rows[0];
      }
    }

    const tokens = createTokens(user);

    return res.status(200).json({
      message: "Google authentication successful.",
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        is_admin: user.is_admin,
        is_verified: user.is_verified,
      },
      ...tokens,
    });
  } catch (error) {
    console.error("GOOGLE AUTHENTICATION ERROR:", error);

    if (error.code === "23505") {
      return res.status(409).json({
        error:
          "This Google account is already linked to another account.",
      });
    }

    return res.status(401).json({
      error: "Google authentication failed. Please try again.",
    });
  }
});

module.exports = router;
