
const db = require("../db");

/*
|--------------------------------------------------------------------------
| GET ALL ADMIN REVISION REQUESTS
|--------------------------------------------------------------------------
|
| GET /api/admin/revisions
|
| Returns revision requests from all students.
|
*/

exports.getAdminRevisions = async (req, res) => {
    try {
        const { rows } = await db.query(`
            SELECT
                r.id,
                r.order_id,
                r.user_id,
                r.title,
                r.instructions,
                r.status,
                r.admin_response,
                r.due_date,
                r.created_at,

                o.title AS order_title,

                COALESCE(
                    NULLIF(
                        TRIM(
                            CONCAT_WS(
                                ' ',
                                u.first_name,
                                u.last_name
                            )
                        ),
                        ''
                    ),
                    u.name
                ) AS student_name,

                u.email AS student_email

            FROM revisions r

            LEFT JOIN orders o
                ON o.id = r.order_id

            LEFT JOIN users u
                ON u.id = r.user_id

            ORDER BY r.created_at DESC
        `);

        return res.json({
            success: true,
            revisions: rows,
        });

    } catch (error) {
        console.error(
            "GET ADMIN REVISIONS ERROR:",
            error
        );

        return res.status(500).json({
            success: false,
            error: "Unable to load revision requests.",
        });
    }
};


/*
|--------------------------------------------------------------------------
| UPDATE ADMIN REVISION
|--------------------------------------------------------------------------
|
| PATCH /api/admin/revisions/:id
|
| Expected body:
|
| {
|   "status": "In Progress",
|   "admin_response": "Your revision is being processed.",
|   "due_date": "2026-12-15"
| }
|
*/

exports.updateAdminRevision = async (req, res) => {
    try {
        const revisionId = Number(req.params.id);

        const {
            status,
            admin_response,
            due_date,
        } = req.body;

        const allowedStatuses = [
            "Pending",
            "In Progress",
            "Completed",
        ];

        if (
            !Number.isInteger(revisionId) ||
            revisionId < 1
        ) {
            return res.status(400).json({
                success: false,
                error: "Invalid revision ID.",
            });
        }

        if (!allowedStatuses.includes(status)) {
            return res.status(400).json({
                success: false,
                error: "Invalid revision status.",
            });
        }

        if (
            admin_response !== null &&
            typeof admin_response !== "string"
        ) {
            return res.status(400).json({
                success: false,
                error: "Invalid administrator response.",
            });
        }

        let parsedDueDate = null;

        if (due_date !== null && due_date !== "") {
            if (
                typeof due_date !== "string" ||
                !/^\d{4}-\d{2}-\d{2}$/.test(due_date)
            ) {
                return res.status(400).json({
                    success: false,
                    error: "Invalid due date. Use YYYY-MM-DD.",
                });
            }

            const date = new Date(`${due_date}T00:00:00.000Z`);

            if (
                Number.isNaN(date.getTime()) ||
                date.toISOString().slice(0, 10) !== due_date
            ) {
                return res.status(400).json({
                    success: false,
                    error: "Invalid calendar date.",
                });
            }

            parsedDueDate = due_date;
        }

        /*
        |--------------------------------------------------------------------------
        | UPDATE REVISION
        |--------------------------------------------------------------------------
        */

        const updateResult = await db.query(
            `
                UPDATE revisions

                SET
                    status = $1,
                    admin_response = $2,
                    due_date = $3

                WHERE id = $4

                RETURNING *
            `,
            [
                status,
                admin_response,
                parsedDueDate,
                revisionId,
            ]
        );

        if (updateResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: "Revision request not found.",
            });
        }

        /*
        |--------------------------------------------------------------------------
        | RETURN UPDATED REVISION WITH STUDENT AND ORDER DETAILS
        |--------------------------------------------------------------------------
        */

        const result = await db.query(
            `
                SELECT
                    r.id,
                    r.order_id,
                    r.user_id,
                    r.title,
                    r.instructions,
                    r.status,
                    r.admin_response,
                    r.due_date,
                    r.created_at,

                    o.title AS order_title,

                    COALESCE(
                        NULLIF(
                            TRIM(
                                CONCAT_WS(
                                    ' ',
                                    u.first_name,
                                    u.last_name
                                )
                            ),
                            ''
                        ),
                        u.name
                    ) AS student_name,

                    u.email AS student_email

                FROM revisions r

                LEFT JOIN orders o
                    ON o.id = r.order_id

                LEFT JOIN users u
                    ON u.id = r.user_id

                WHERE r.id = $1
            `,
            [revisionId]
        );

        return res.json({
            success: true,
            message: "Revision updated successfully.",
            revision: result.rows[0],
        });

    } catch (error) {
        console.error(
            "UPDATE ADMIN REVISION ERROR:",
            error
        );

        return res.status(500).json({
            success: false,
            error: "Unable to update revision.",
        });
    }
};
