
const express = require("express");

const router = express.Router();

const auth = require("../middleware/authMiddleware");
const admin = require("../middleware/adminMiddleware");

const {
    getAdminRevisions,
    updateAdminRevision,
} = require("../controllers/adminRevisionController");

/*
|--------------------------------------------------------------------------
| ADMIN REVISIONS
|--------------------------------------------------------------------------
|
| GET   /api/admin/revisions
| PATCH /api/admin/revisions/:id
|
| Requires authentication and admin privileges.
|
*/

router.get(
    "/",
    auth,
    admin,
    getAdminRevisions
);

router.patch(
    "/:id",
    auth,
    admin,
    updateAdminRevision
);

module.exports = router;
