const http = require("http");
const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const env = require("./config/env");
const { pool, query } = require("./db");
const migrate = require("./db/migrate");
const { createApp } = require("./app");
const { manifests, planned } = require("./modules");
const { syncManifests } = require("./core/moduleRegistry");
const { ensureSystemRoles } = require("./core/defaultRoles");
const { setIO } = require("./core/realtime");
const { loadAuthUser } = require("./middleware/authenticate");
const { resolveScope } = require("./core/rbac");
const attendanceService = require("./modules/attendance/attendance.service");

async function start() {
    await migrate({ silent: true });
    const newPermissions = await syncManifests(manifests.filter((m) => !m.mountOnly), planned);
    await ensureSystemRoles(newPermissions);

    const app = createApp();
    const server = http.createServer(app);

    const io = new Server(server, { cors: { origin: env.corsOrigins, credentials: true } });
    setIO(io);

    // Socket auth: same access token as the REST API.
    io.use(async (socket, next) => {
        try {
            const payload = jwt.verify(socket.handshake.auth?.token, env.jwt.accessSecret);
            const user = payload.typ === "access" && (await loadAuthUser(payload.sub));
            if (!user) return next(new Error("unauthorized"));
            socket.user = user;
            next();
        } catch {
            next(new Error("unauthorized"));
        }
    });

    io.on("connection", async (socket) => {
        socket.join(`user:${socket.user.id}`);
        const scope = await resolveScope(socket.user).catch(() => null);
        if (scope?.studentId) {
            const { rows } = await query("SELECT section_id FROM students WHERE id = $1", [scope.studentId]);
            if (rows[0]?.section_id) socket.join(`section:${rows[0].section_id}`);
        }
        // Faculty watching a live attendance session.
        socket.on("session:watch", async (sessionId, ack) => {
            try {
                const session = await attendanceService.getSession(Number(sessionId));
                attendanceService.assertSessionOwner({ user: socket.user, scope }, session);
                socket.join(`session:${session.id}`);
                ack?.({ ok: true });
            } catch {
                ack?.({ ok: false });
            }
        });
        socket.on("session:unwatch", (sessionId) => socket.leave(`session:${Number(sessionId)}`));
    });

    // Auto-close expired attendance sessions (marks absentees, sends alerts).
    const sweeper = setInterval(() => attendanceService.closeExpiredSessions().catch((e) => console.error("sweeper:", e.message)), 30_000);

    server.listen(env.port, () => console.log(`Smart College API listening on http://localhost:${env.port}/api/v1`));

    const shutdown = () => {
        clearInterval(sweeper);
        io.close();
        server.close(() => pool.end().then(() => process.exit(0)));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
}

start().catch((err) => {
    console.error("Failed to start:", err);
    process.exit(1);
});
