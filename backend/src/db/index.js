const { Pool, types } = require("pg");
const env = require("../config/env");

// Return BIGINT/COUNT as JS numbers (ids and counts stay well within 2^53).
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
// NUMERIC -> number
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// DATE -> keep as 'YYYY-MM-DD' string (avoid timezone shifts)
types.setTypeParser(1082, (v) => v);

const pool = new Pool({ ...env.db, max: 20 });

pool.on("error", (err) => {
    console.error("Unexpected PostgreSQL pool error:", err.message);
});

const query = (text, params) => pool.query(text, params);

/**
 * Run fn(client) inside a transaction. Commits on success, rolls back on error.
 */
async function withTransaction(fn) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
    } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

module.exports = { pool, query, withTransaction };
