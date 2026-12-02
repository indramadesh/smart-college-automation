// Demo data: past completed events with credits awarded, upcoming events open for registration, one draft.
const svc = require("./events.service");

const DAY = 24 * 3600 * 1000;

async function seedDemo({ query, withTransaction, adminId, log }) {
    if ((await query("SELECT 1 FROM events WHERE title = 'CodeSprint 2026 Hackathon'")).rowCount) {
        log("events already present, skipping");
        return;
    }
    const uid = async (email) => (await query("SELECT id FROM users WHERE email = $1", [email])).rows[0]?.id || adminId;
    const dept = async (code) => (await query("SELECT id FROM departments WHERE code = $1", [code])).rows[0]?.id || null;
    const students = (await query("SELECT st.id, u.email FROM students st JOIN users u ON u.id = st.user_id")).rows;
    const sid = (n) => students.find((s) => s.email === `student${n}@college.edu`)?.id;
    const ravi = await uid("ravi@college.edu");
    const priya = await uid("priya@college.edu");
    const kiran = await uid("kiran@college.edu");
    const hodEce = await uid("hod.ece@college.edu");
    const cse = await dept("CSE");
    const ece = await dept("ECE");
    const at = (days, hour) => {
        const d = new Date(Date.now() + days * DAY);
        d.setHours(hour, 0, 0, 0);
        return d;
    };
    const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

    const events = [
        {
            title: "CodeSprint 2026 Hackathon", category: "hackathon", organizer: "CSE Coding Club", department_id: cse, coordinator: ravi,
            venue: "Main Computer Lab", start: at(-40, 9), end: at(-39, 17), capacity: 40, audience: "all", pc: 3, w: [6, 4, 2],
            status: "completed", registered: range(1, 10), attended: range(1, 8), winners: { 1: 3, 2: 1, 3: 7 },
            description: "24-hour hackathon on campus problems. Teams of up to 4; individual registration.",
        },
        {
            title: "Tarang — Annual Cultural Fest", category: "cultural", organizer: "Cultural Committee", department_id: null, coordinator: priya,
            venue: "Open Air Theatre", start: at(-25, 10), end: at(-24, 21), capacity: null, audience: "all", pc: 2, w: [4, 3, 2],
            status: "completed", registered: [1, 5, 9, 10, 11, 12, 13, 14, 15, 21, 22, 23, 24], attended: [1, 5, 9, 10, 11, 13, 14, 15, 21, 22, 23], winners: { 1: 13, 2: 22 },
            description: "Music, dance and drama competitions across departments.",
        },
        {
            title: "Inter-Department Cricket Tournament", category: "sports", organizer: "Sports Council", department_id: null, coordinator: kiran,
            venue: "College Ground", start: at(-12, 8), end: at(-10, 17), capacity: 30, audience: "all", pc: 2, w: [3, 2, 0],
            status: "completed", registered: [...range(21, 28), 4, 5, 6, 16, 17], attended: [...range(21, 27), 4, 5, 16], winners: {},
            description: "Department teams play a T10 league.",
        },
        {
            title: "Workshop: Cloud Computing with AWS", category: "workshop", organizer: "CSE Department", department_id: cse, coordinator: ravi,
            venue: "Seminar Hall 1", start: at(7, 10), end: at(7, 16), capacity: 40, audience: "department", audience_department_id: cse, pc: 1.5, w: [0, 0, 0],
            status: "published", registered: [1, 2, 3, 4, 5, 13, 14],
            description: "Hands-on session: EC2, S3, IAM and deploying a web app. Bring your laptop.",
        },
        {
            title: "Guest Seminar: AI in Healthcare", category: "seminar", organizer: "IEEE Student Branch", department_id: null, coordinator: priya,
            venue: "Auditorium", start: at(3, 14), end: at(3, 16), capacity: null, audience: "all", pc: 1, w: [0, 0, 0],
            status: "published", registered: [2, 6, 21],
            description: "Talk by Dr. Meera Nair (AIIMS) on clinical AI and its limits.",
        },
        {
            title: "NSS Blood Donation Camp", category: "nss_ncc", organizer: "NSS Unit", department_id: null, coordinator: hodEce,
            venue: "Health Centre", start: at(14, 9), end: at(14, 15), capacity: 3, audience: "all", pc: 2, w: [0, 0, 0],
            status: "published", registered: [7, 8, 22], waitlisted: [9, 23],
            description: "Voluntary blood donation with the Red Cross. Donors must be 18+ and over 50 kg.",
        },
        {
            title: "Circuit Design Challenge", category: "technical", organizer: "ECE Electronics Club", department_id: ece, coordinator: kiran,
            venue: "ECE Lab 2", start: at(21, 10), end: at(21, 17), capacity: 25, audience: "department", audience_department_id: ece, pc: 2, w: [5, 3, 2],
            status: "draft", registered: [],
            description: "Design and simulate an analog filter. Draft — not yet published.",
        },
    ];

    await withTransaction(async (db) => {
        for (const e of events) {
            const deadline = new Date(Math.min(e.end.getTime(), e.start.getTime() - 3600 * 1000));
            const { rows } = await db.query(
                `INSERT INTO events (title, description, category, organizer, department_id, coordinator_user_id, venue, start_at, end_at,
                                     registration_deadline, capacity, audience, audience_department_id, participation_credits,
                                     winner_credits_1, winner_credits_2, winner_credits_3, status, qr_secret, created_by, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20, $8::timestamptz - INTERVAL '20 days')
                 RETURNING *`,
                [e.title, e.description, e.category, e.organizer, e.department_id, e.coordinator, e.venue, e.start, e.end, deadline, e.capacity,
                 e.audience, e.audience_department_id || null, e.pc, e.w[0], e.w[1], e.w[2], e.status === "completed" ? "published" : e.status,
                 svc.newQrSecret(), e.coordinator]
            );
            const ev = rows[0];
            for (const n of e.registered) {
                if (!sid(n)) continue;
                const attended = (e.attended || []).includes(n);
                const position = Object.entries(e.winners || {}).find(([, s]) => s === n)?.[0] || null;
                await db.query(
                    `INSERT INTO event_registrations (event_id, student_id, status, queued_at, attended_at, checkin_method, checked_in_by, position)
                     VALUES ($1,$2,'registered', $3::timestamptz - INTERVAL '5 days', $4, $5, $6, $7)`,
                    [ev.id, sid(n), e.start, attended ? e.start : null, attended ? "pass" : null, attended ? e.coordinator : null, position ? Number(position) : null]
                );
            }
            for (const n of e.waitlisted || []) {
                if (sid(n)) await db.query("INSERT INTO event_registrations (event_id, student_id, status, queued_at) VALUES ($1,$2,'waitlisted', NOW() - INTERVAL '1 day')", [ev.id, sid(n)]);
            }
            if (e.status === "completed") {
                await db.query("UPDATE events SET status = 'completed', completed_at = end_at WHERE id = $1", [ev.id]);
                const awarded = await svc.awardEventCredits(db, ev, e.coordinator);
                log(`${e.title}: ${awarded.length} credit entries`);
            }
        }
        // One manual award (e.g. NCC camp certificate submitted by the student).
        if (sid(2)) {
            await db.query(
                "INSERT INTO credit_ledger (student_id, source, category, credits, reason, awarded_by) VALUES ($1, 'manual', 'nss_ncc', 2, 'NCC annual training camp (certificate verified)', $2)",
                [sid(2), adminId]
            );
        }
    });
    log(`${events.length} events (3 completed with credits, 3 open, 1 draft)`);
}

module.exports = { seedDemo };
