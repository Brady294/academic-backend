
const { Pool } = require("pg");

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,

    ssl: {
        rejectUnauthorized: false,
    },

    max: 5,

    idleTimeoutMillis: 30000,

    connectionTimeoutMillis: 10000,

    keepAlive: true,

    keepAliveInitialDelayMillis: 10000,
});

/*
|--------------------------------------------------------------------------
| HANDLE UNEXPECTED DATABASE CONNECTION ERRORS
|--------------------------------------------------------------------------
|
| PostgreSQL or the hosting provider may terminate an idle connection.
| The pool should report the error without crashing the application.
|
*/

pool.on("error", (err) => {
    console.error(
        "Unexpected PostgreSQL idle client error:",
        err.message
    );
});

/*
|--------------------------------------------------------------------------
| INITIAL DATABASE CONNECTION CHECK
|--------------------------------------------------------------------------
|
| Use pool.query() instead of pool.connect().
| pool.query() automatically releases the client after the query.
|
*/

pool.query("SELECT 1")
    .then(() => {
        console.log("Database connected successfully");
    })
    .catch((err) => {
        console.error(
            "Database connection failed:",
            err.message
        );
    });

module.exports = pool;
