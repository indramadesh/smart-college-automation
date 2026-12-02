const { Pool } = require("pg");

const pool = new Pool({
    user: "postgres",
    host: "localhost",
    database: "smart_classroom",
    password: process.env.DB_PASSWORD, // never commit real passwords
    port: 5432,
});

module.exports = pool;