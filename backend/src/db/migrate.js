// Minimal versioned migration runner.
// Applies every database/migrations/NNN_name.sql file not yet recorded in schema_migrations,
// each inside its own transaction.
const fs = require("fs");
const path = require("path");
const { pool } = require("./index");

const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "..", "database", "migrations");

async function migrate({ silent = false } = {}) {
    const log = silent ? () => {} : console.log;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version    TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);

    const applied = new Set((await pool.query("SELECT version FROM schema_migrations")).rows.map((r) => r.version));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();

    let count = 0;
    for (const file of files) {
        if (applied.has(file)) continue;
        const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await client.query(sql);
            await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
            await client.query("COMMIT");
            log(`  applied ${file}`);
            count++;
        } catch (err) {
            await client.query("ROLLBACK");
            throw new Error(`Migration ${file} failed: ${err.message}`);
        } finally {
            client.release();
        }
    }
    log(count ? `${count} migration(s) applied.` : "Database is up to date.");
}

module.exports = migrate;

if (require.main === module) {
    migrate()
        .then(() => pool.end())
        .catch((err) => {
            console.error(err.message);
            process.exit(1);
        });
}
