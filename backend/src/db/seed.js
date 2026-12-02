// Seeds a super admin, plus (unless --minimal) a realistic demo college with past attendance.
// Usage: npm run seed            -> demo data
//        npm run seed -- --minimal  -> only the super admin account
const crypto = require("crypto");
const { pool, query, withTransaction } = require("./index");
const migrate = require("./migrate");
const { manifests, planned } = require("../modules");
const { syncManifests } = require("../core/moduleRegistry");
const { ensureSystemRoles } = require("../core/defaultRoles");
const { hashPassword } = require("../modules/auth/auth.service");
const timetable = require("../modules/timetable/timetable.service");

const DEMO_PASSWORD = "Password@123";
const minimal = process.argv.includes("--minimal");

async function user(db, email, fullName, roles, phone) {
    const existing = await db.query("SELECT id FROM users WHERE LOWER(email) = LOWER($1)", [email]);
    if (existing.rows[0]) return existing.rows[0].id;
    const { rows } = await db.query(
        "INSERT INTO users (email, password_hash, full_name, phone, email_verified) VALUES ($1, $2, $3, $4, TRUE) RETURNING id",
        [email, await hashPassword(DEMO_PASSWORD), fullName, phone || null]
    );
    await db.query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = ANY($2)", [rows[0].id, roles]);
    return rows[0].id;
}

const one = async (db, sql, params) => (await db.query(sql, params)).rows[0].id;

async function seed() {
    await migrate({ silent: true });
    const newPermissions = await syncManifests(manifests.filter((m) => !m.mountOnly), planned);
    await ensureSystemRoles(newPermissions);

    const adminExists = (await query("SELECT 1 FROM users WHERE email = 'admin@college.edu'")).rowCount;
    if (adminExists) {
        console.log("Core demo data already present (admin@college.edu exists).");
        if (!minimal) await seedModuleDemos();
        return;
    }

    const ids = await withTransaction(async (db) => {
        const adminId = await user(db, "admin@college.edu", "System Administrator", ["super_admin"]);
        if (minimal) return { adminId };

        await db.query("INSERT INTO institutions (name, code, address) VALUES ('Smart College of Engineering', 'SCE', 'Hyderabad, India')");
        await db.query(`INSERT INTO settings (key, value) VALUES ('institution.name', '"Smart College of Engineering"') ON CONFLICT DO NOTHING`);

        await user(db, "registrar@college.edu", "Anita Rao (Registrar)", ["admin"]);
        await user(db, "principal@college.edu", "Dr. Suresh Kumar", ["principal"]);

        const cse = await one(db, "INSERT INTO departments (name, code) VALUES ('Computer Science & Engineering', 'CSE') RETURNING id");
        const ece = await one(db, "INSERT INTO departments (name, code) VALUES ('Electronics & Communication Engineering', 'ECE') RETURNING id");
        const year = await one(db, "INSERT INTO academic_years (name, start_date, end_date, is_current) VALUES ('2026-27', '2026-07-01', '2027-06-30', TRUE) RETURNING id");
        const btCse = await one(db, "INSERT INTO courses (department_id, name, code) VALUES ($1, 'B.Tech Computer Science', 'BTCSE') RETURNING id", [cse]);
        const btEce = await one(db, "INSERT INTO courses (department_id, name, code) VALUES ($1, 'B.Tech Electronics', 'BTECE') RETURNING id", [ece]);
        const secA = await one(db, "INSERT INTO sections (course_id, academic_year_id, semester, name) VALUES ($1, $2, 3, 'A') RETURNING id", [btCse, year]);
        const secB = await one(db, "INSERT INTO sections (course_id, academic_year_id, semester, name) VALUES ($1, $2, 3, 'B') RETURNING id", [btCse, year]);
        const secE = await one(db, "INSERT INTO sections (course_id, academic_year_id, semester, name) VALUES ($1, $2, 3, 'A') RETURNING id", [btEce, year]);

        const subj = async (course, code, name, type, hours, credits) =>
            one(db, "INSERT INTO subjects (course_id, semester, code, name, type, hours_per_week, credits) VALUES ($1, 3, $2, $3, $4, $5, $6) RETURNING id", [course, code, name, type, hours, credits]);
        const s = {
            ds: await subj(btCse, "CS301", "Data Structures", "theory", 4, 4),
            dbms: await subj(btCse, "CS302", "Database Management Systems", "theory", 4, 4),
            oop: await subj(btCse, "CS303", "Object Oriented Programming", "theory", 3, 3),
            dm: await subj(btCse, "CS304", "Discrete Mathematics", "theory", 3, 3),
            dsl: await subj(btCse, "CS305", "Data Structures Lab", "lab", 4, 2),
            sig: await subj(btEce, "EC301", "Signals & Systems", "theory", 4, 4),
            edc: await subj(btEce, "EC302", "Electronic Devices & Circuits", "theory", 4, 4),
            math: await subj(btEce, "EC303", "Engineering Mathematics III", "theory", 3, 3),
            edcl: await subj(btEce, "EC304", "Electronics Lab", "lab", 4, 2),
        };

        const fac = async (email, name, dept, code, designation, hod) => {
            const uid = await user(db, email, name, hod ? ["faculty", "hod"] : ["faculty"]);
            const fid = await one(
                db,
                "INSERT INTO faculty (user_id, faculty_code, department_id, designation, qualification, joined_on, max_weekly_hours) VALUES ($1, $2, $3, $4, 'Ph.D', '2018-06-01', 20) RETURNING id",
                [uid, code, dept, designation]
            );
            if (hod) await db.query("UPDATE departments SET hod_user_id = $1 WHERE id = $2", [uid, dept]);
            return fid;
        };
        const f = {
            hodCse: await fac("hod.cse@college.edu", "Dr. Meera Iyer", cse, "FACCSE001", "Professor & HOD", true),
            ravi: await fac("ravi@college.edu", "Ravi Teja", cse, "FACCSE002", "Assistant Professor"),
            priya: await fac("priya@college.edu", "Priya Sharma", cse, "FACCSE003", "Associate Professor"),
            hodEce: await fac("hod.ece@college.edu", "Dr. Arjun Menon", ece, "FACECE001", "Professor & HOD", true),
            kiran: await fac("kiran@college.edu", "Kiran Reddy", ece, "FACECE002", "Assistant Professor"),
        };
        const alloc = (sub, sec, fid) => db.query("INSERT INTO subject_allocations (subject_id, section_id, faculty_id) VALUES ($1, $2, $3)", [sub, sec, fid]);
        for (const sec of [secA, secB]) {
            await alloc(s.ds, sec, f.ravi);
            await alloc(s.dbms, sec, f.priya);
            await alloc(s.oop, sec, sec === secA ? f.hodCse : f.ravi);
            await alloc(s.dm, sec, f.hodCse);
            await alloc(s.dsl, sec, sec === secA ? f.ravi : f.priya);
        }
        await alloc(s.sig, secE, f.hodEce);
        await alloc(s.edc, secE, f.kiran);
        await alloc(s.math, secE, f.hodEce);
        await alloc(s.edcl, secE, f.kiran);

        const periods = [
            [1, "Period 1", "09:00", "09:50", false], [2, "Period 2", "09:50", "10:40", false], [3, "Short Break", "10:40", "11:00", true],
            [4, "Period 3", "11:00", "11:50", false], [5, "Period 4", "11:50", "12:40", false], [6, "Lunch", "12:40", "13:30", true],
            [7, "Period 5", "13:30", "14:20", false], [8, "Period 6", "14:20", "15:10", false], [9, "Period 7", "15:10", "16:00", false],
        ];
        for (const p of periods) await db.query("INSERT INTO periods (period_no, label, start_time, end_time, is_break) VALUES ($1,$2,$3,$4,$5)", p);
        for (const [name, type, cap] of [["CR-101", "lecture", 70], ["CR-102", "lecture", 70], ["CR-201", "lecture", 70], ["LAB-1", "lab", 40], ["LAB-2", "lab", 40]]) {
            await db.query("INSERT INTO classrooms (name, building, capacity, type) VALUES ($1, 'Main Block', $2, $3)", [name, cap, type]);
        }

        const firstNames = ["Aarav", "Diya", "Vihaan", "Ananya", "Arjun", "Ishita", "Kabir", "Saanvi", "Rohan", "Meera", "Aditya", "Kavya", "Nikhil", "Pooja", "Rahul", "Sneha", "Varun", "Tanvi", "Yash", "Riya", "Harsh", "Neha"];
        const lastNames = ["Sharma", "Reddy", "Patel", "Nair", "Gupta", "Iyer", "Singh", "Rao", "Das", "Joshi", "Kulkarni"];
        const studentIds = { [secA]: [], [secB]: [], [secE]: [] };
        let n = 0;
        const plan = [[secA, btCse, cse, "CSE", 12], [secB, btCse, cse, "CSE", 8], [secE, btEce, ece, "ECE", 8]];
        for (const [sec, course, dept, dcode, count] of plan) {
            for (let i = 0; i < count; i++, n++) {
                const name = `${firstNames[n % firstNames.length]} ${lastNames[(n * 7) % lastNames.length]}`;
                const uid = await user(db, `student${n + 1}@college.edu`, name, ["student"], `98${String(10000000 + n * 7919).slice(0, 8)}`);
                const sid = await one(
                    db,
                    `INSERT INTO students (user_id, student_code, admission_no, gender, department_id, course_id, section_id, admission_date, guardian_name, guardian_phone)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, '2025-07-15', $8, $9) RETURNING id`,
                    [uid, `2025${dcode}${String(n + 1).padStart(4, "0")}`, `ADM2025${String(n + 1).padStart(4, "0")}`, n % 2 ? "female" : "male",
                     dept, course, sec, `Mr. ${lastNames[(n * 7) % lastNames.length]}`, "9000000000"]
                );
                studentIds[sec].push(sid);
            }
        }
        const parentId = await user(db, "parent@college.edu", "Mr. Sharma (Parent)", ["parent"]);
        await db.query("INSERT INTO student_guardians (student_id, user_id, relation) VALUES ($1, $2, 'Father')", [studentIds[secA][0], parentId]);

        await db.query(
            `INSERT INTO announcements (title, body, audience, priority, created_by)
             VALUES ('Welcome to the Smart College portal', 'Attendance, timetable, learning materials and notifications are now available online. Students: please register your face from the Attendance page before your next class.', 'all', 'important', $1)`,
            [adminId]
        );
        return { adminId, sections: [secA, secB, secE], studentIds };
    });

    if (minimal) {
        console.log(`Super admin created: admin@college.edu / ${DEMO_PASSWORD}  (change it after first login)`);
        return;
    }

    // Timetables (uses the real generator so constraints are respected).
    const req = { user: { id: ids.adminId } };
    for (const sec of ids.sections) {
        const r = await timetable.generate(req, { sectionId: sec, clearExisting: true });
        await timetable.publish(req, sec);
        console.log(`  timetable for section ${sec}: ${r.placed} periods placed${r.unplaced.length ? `, unplaced ${JSON.stringify(r.unplaced)}` : ""}`);
    }

    // Two weeks of past attendance matching the timetable, with a few low-attendance students.
    const slots = (await query("SELECT ts.*, sa.id AS allocation_id FROM timetable_slots ts JOIN subject_allocations sa ON sa.subject_id = ts.subject_id AND sa.section_id = ts.section_id")).rows;
    const periods = new Map((await query("SELECT id, start_time FROM periods")).rows.map((p) => [p.id, p.start_time]));
    let sessions = 0;
    for (let back = 14; back >= 1; back--) {
        const day = new Date();
        day.setDate(day.getDate() - back);
        const dow = day.getDay() === 0 ? 7 : day.getDay();
        for (const slot of slots.filter((x) => x.day_of_week === dow)) {
            const [hh, mm] = periods.get(slot.period_id).split(":");
            const start = new Date(day);
            start.setHours(Number(hh), Number(mm), 0, 0);
            const sid = await one(
                { query },
                `INSERT INTO attendance_sessions (allocation_id, subject_id, section_id, faculty_id, started_by, started_at, expires_at, closed_at, status, qr_secret)
                 VALUES ($1, $2, $3, $4, $5, $6, $6::timestamptz + INTERVAL '15 minutes', $6::timestamptz + INTERVAL '15 minutes', 'closed', $7) RETURNING id`,
                [slot.allocation_id, slot.subject_id, slot.section_id, slot.faculty_id, ids.adminId, start, crypto.randomBytes(16).toString("hex")]
            );
            const roster = ids.studentIds[slot.section_id];
            for (let i = 0; i < roster.length; i++) {
                // Students at index 2 and 5 attend less often to demonstrate shortage alerts.
                const p = i === 2 ? 0.55 : i === 5 ? 0.65 : 0.92;
                const present = Math.random() < p;
                await query(
                    `INSERT INTO attendance_records (session_id, student_id, status, method, marked_at) VALUES ($1, $2, $3, $4, $5)`,
                    [sid, roster[i], present ? "present" : "absent", present ? "qr_face" : "auto_absent", start]
                );
            }
            sessions++;
        }
    }
    console.log(`  ${sessions} past attendance sessions generated`);

    console.log(`
Demo data ready. All accounts use password: ${DEMO_PASSWORD}
  Super admin   admin@college.edu
  Administrator registrar@college.edu
  Principal     principal@college.edu
  HOD (CSE)     hod.cse@college.edu
  Faculty       ravi@college.edu, priya@college.edu, kiran@college.edu
  Students      student1@college.edu ... student28@college.edu   (student1-12: CSE-S3-A)
  Parent        parent@college.edu  (linked to student1)`);
    await seedModuleDemos();
}

// Each module may ship an idempotent demo.js; run them in dependency order.
const DEMO_ORDER = ["staff", "admissions", "leave", "finance", "wallet", "examinations", "library", "documents", "events"];

async function seedModuleDemos() {
    const fs = require("fs");
    const path = require("path");
    const adminId = (await query("SELECT id FROM users WHERE email = 'admin@college.edu'")).rows[0]?.id;
    for (const name of DEMO_ORDER) {
        const file = path.join(__dirname, "..", "modules", name, "demo.js");
        if (!fs.existsSync(file)) continue;
        try {
            await require(file).seedDemo({ query, withTransaction, adminId, log: (m) => console.log(`  [${name}] ${m}`) });
            console.log(`  ${name} demo data ready`);
        } catch (err) {
            console.error(`  ${name} demo failed: ${err.message}`);
        }
    }
}

seed()
    .then(() => pool.end())
    .catch((err) => {
        console.error("Seed failed:", err);
        process.exit(1);
    });
