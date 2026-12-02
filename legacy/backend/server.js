
require("dotenv").config();
const express = require("express");
const app = express();

const cors = require("cors");
app.use(cors({ origin: "http://localhost:5173" }));

const auth = require("./middleware/auth");
const roleCheck = require("./middleware/role");
const pool = require("./db");

const QRCode = require("qrcode");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

app.use(express.json());

function euclideanDistance(a, b) {

    let sum = 0;

    for (let i = 0; i < a.length; i++) {

        const diff = a[i] - b[i];

        sum += diff * diff;
    }

    return Math.sqrt(sum);
}

app.post(
    "/verify-face",
    auth,
    roleCheck("student"),
    async (req, res) => {

        try {

            const { embedding } = req.body;

            const result =
                await pool.query(
                    `
                    SELECT embedding
                    FROM face_embeddings
                    WHERE student_id=$1
                    `,
                    [req.user.id]
                );

            if (result.rows.length === 0) {

                return res.status(404).json({
                    error: "Face not registered"
                });
            }

            const storedEmbedding =
                result.rows[0].embedding;

            const distance =
                euclideanDistance(
                    storedEmbedding,
                    embedding
                );

            const verified =
                distance < 0.65;

            res.json({
                verified,
                distance
            });

        } catch (err) {

            console.error(err);

            res.status(500).json({
                error: "Verification Failed"
            });
        }
    }
);


/* ================= BASIC ================= */

app.get("/", (req, res) => {
    res.send("Server is running...");
});

app.get("/test-db", async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM users");
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/* ================= AUTH ================= */

app.post("/register", async (req, res) => {
    const { name, email, password, role } = req.body;

    try {
        const hashedPassword = await bcrypt.hash(password, 10);

        const result = await pool.query(
            "INSERT INTO users (name, email, password, role) VALUES ($1, $2, $3, $4) RETURNING *",
            [name, email, hashedPassword, role]
        );

        res.json(result.rows[0]);

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post("/login", async (req, res) => {
    const { email, password } = req.body;

    try {
        const result = await pool.query(
            "SELECT * FROM users WHERE email = $1",
            [email]
        );

        if (result.rows.length === 0) {
            return res.status(400).json({ error: "User not found" });
        }

        const user = result.rows[0];

        const validPassword = await bcrypt.compare(password, user.password);

        if (!validPassword) {
            return res.status(400).json({ error: "Invalid password" });
        }

        const token = jwt.sign(
            { id: user.id, role: user.role },
            process.env.JWT_SECRET,
            { expiresIn: "1d" }
        );

        res.json({ message: "Login successful", token });

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/* ================= USER ================= */

app.get("/profile", auth, async (req, res) => {
    try {
        const user = await pool.query(
            "SELECT id, name, email, role FROM users WHERE id = $1",
            [req.user.id]
        );
        res.json(user.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/* ================= SESSION ================= */

app.post("/start-session", auth, roleCheck("teacher"), async (req, res) => {
    const { class_name } = req.body;

    try {
        const result = await pool.query(
            `INSERT INTO sessions (class_name, active, expires_at)
             VALUES ($1, true, NOW() + INTERVAL '30 minutes')
             RETURNING *`,
            [class_name]
        );

        res.json({ message: "Session started", data: result.rows[0] });

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post("/stop-session", auth, roleCheck("teacher"), async (req, res) => {
    const { class_name } = req.body;

    try {
        const result = await pool.query(
            "UPDATE sessions SET active = false WHERE class_name = $1 AND active = true RETURNING *",
            [class_name]
        );

        if (result.rows.length === 0) {
            return res.status(400).json({ error: "No active session" });
        }

        res.json({ message: "Session stopped" });

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/* ================= QR ================= */

app.get("/generate-qr", auth, roleCheck("teacher"), async (req, res) => {
    const { class_name } = req.query;

    try {
        const session = await pool.query(
            `SELECT * FROM sessions 
             WHERE class_name = $1 
             AND active = true 
             AND expires_at > NOW()`,
            [class_name]
        );

        if (session.rows.length === 0) {
            return res.status(400).json({ error: "No active session" });
        }

        const data = JSON.stringify({
            class_name,
            time: Date.now()
        });

        const qr = await QRCode.toDataURL(data);

        res.json({ qr, raw: data });

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/* ================= ATTENDANCE ================= */

app.post("/mark-attendance", auth, roleCheck("student"), async (req, res) => {
    const { class_name } = req.body;

    try {
        const session = await pool.query(
            `SELECT * FROM sessions 
             WHERE class_name = $1 
             AND active = true 
             AND expires_at > NOW()`,
            [class_name]
        );

        if (session.rows.length === 0) {
            return res.status(403).json({ error: "No active session" });
        }

        const result = await pool.query(
            `INSERT INTO attendance (student_id, class_name, status)
             VALUES ($1, $2, $3) RETURNING *`,
            [req.user.id, class_name, "present"]
        );

        res.json({ message: "Marked", data: result.rows[0] });

    } catch (err) {
        if (err.code === "23505") {
            return res.status(400).json({ error: "Already marked" });
        }
        res.status(500).json({ error: err.message });
    }
});

app.post("/scan-attendance", auth, roleCheck("student"), async (req, res) => {
    const { qrData } = req.body;

    try {
        const parsed = JSON.parse(qrData);
        const { class_name, time } = parsed;

        if (Date.now() - time > 5 * 60 * 1000) {
            return res.status(400).json({ error: "QR expired" });
        }

        const result = await pool.query(
            `INSERT INTO attendance (student_id, class_name, status)
             VALUES ($1, $2, $3) RETURNING *`,
            [req.user.id, class_name, "present"]
        );

        res.json({ message: "QR Attendance marked" });

    } catch (err) {
        if (err.code === "23505") {
            return res.status(400).json({ error: "Already marked" });
        }
        res.status(500).json({ error: "Invalid QR" });
    }
});

app.post(
    "/register-face",
    auth,
    roleCheck("student"),
    async (req, res) => {

        try {

            const { embedding } = req.body;

            await pool.query(
                `
                INSERT INTO face_embeddings
                (student_id, embedding)
                VALUES ($1,$2)
                `,
                [
                    req.user.id,
                    JSON.stringify(embedding)
                ]
            );

            res.json({
                message: "Face Registered"
            });

        } catch (err) {

            console.error(err);

            res.status(500).json({
                error: "Failed"
            });
        }
    }
);

/* ================= DASHBOARD ================= */

app.get("/my-attendance", auth, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT 
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE status = 'present') AS present
             FROM attendance
             WHERE student_id = $1`,
            [req.user.id]
        );

        const total = parseInt(result.rows[0].total);
        const present = parseInt(result.rows[0].present);

        const percentage = total > 0 ? (present / total) * 100 : 0;

        res.json({ total, present, percentage: percentage.toFixed(2) });

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get("/attendance-history", auth, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT class_name, date, status
             FROM attendance
             WHERE student_id = $1
             ORDER BY date DESC`,
            [req.user.id]
        );

        res.json(result.rows);

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get("/active-session", auth, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT class_name, expires_at 
             FROM sessions 
             WHERE active = true 
             AND expires_at > NOW()
             LIMIT 1`
        );

        if (result.rows.length === 0) {
            return res.json(null); // important
        }

        res.json(result.rows[0]);

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get(
    "/my-face",
    auth,
    roleCheck("student"),
    async (req, res) => {

        try {

            const result = await pool.query(
                `
                SELECT embedding
                FROM face_embeddings
                WHERE student_id = $1
                `,
                [req.user.id]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    error: "No face registered"
                });
            }

            res.json(result.rows[0]);

        } catch (err) {

            console.error(err);

            res.status(500).json({
                error: "Server Error"
            });
        }
    }
);
/* ================= SERVER ================= */

const http = require("http");
const { Server } = require("socket.io");

const server = http.createServer(app);

const io = new Server(server, {
    cors: {
        origin: "http://localhost:5173"
    }
});

app.set("io", io);

// optional: socket logic
io.on("connection", (socket) => {
    console.log("User connected:", socket.id);
});

// ✅ ADD THIS (missing piece)
server.listen(5000, () => {
    console.log("Server running on port 5000");
});