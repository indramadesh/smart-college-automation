// Creates the application database if it does not exist yet.
const { Client } = require("pg");
const env = require("../config/env");

(async () => {
    const client = new Client({ ...env.db, database: "postgres" });
    await client.connect();
    const name = env.db.database;
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
        throw new Error(`Refusing to create database with unsafe name: ${name}`);
    }
    const exists = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (exists.rowCount) {
        console.log(`Database "${name}" already exists.`);
    } else {
        await client.query(`CREATE DATABASE ${name}`);
        console.log(`Database "${name}" created.`);
    }
    await client.end();
})().catch((err) => {
    console.error(err.message);
    process.exit(1);
});
