const { query, withTransaction } = require("../../db");
const { badRequest, conflict, forbidden, notFound } = require("../../core/errors");
const { getSetting } = require("../../core/settings");
const { audit } = require("../../core/audit");
const { notifyUsers, sectionAudience } = require("../../core/notify");

const SLOT_SELECT = `
    SELECT ts.id, ts.section_id, ts.day_of_week, ts.period_id, ts.subject_id, ts.faculty_id, ts.classroom_id,
           p.period_no, p.label AS period_label, p.start_time, p.end_time,
           sub.code AS subject_code, sub.name AS subject_name, sub.type AS subject_type,
           u.full_name AS faculty_name, cr.name AS classroom_name,
           c.code || '-S' || sec.semester || '-' || sec.name AS section_label
      FROM timetable_slots ts
      JOIN periods p ON p.id = ts.period_id
      JOIN subjects sub ON sub.id = ts.subject_id
      JOIN faculty f ON f.id = ts.faculty_id
      JOIN users u ON u.id = f.user_id
      JOIN sections sec ON sec.id = ts.section_id
      JOIN courses c ON c.id = sec.course_id
      LEFT JOIN classrooms cr ON cr.id = ts.classroom_id`;

async function canViewSection(req, sectionId) {
    const s = req.scope;
    if (s.all || s.sectionIds.includes(sectionId)) return true;
    const { rows } = await query(
        `SELECT c.department_id,
                EXISTS (SELECT 1 FROM students st WHERE st.section_id = sec.id AND (st.id = $2 OR st.id = ANY($3))) AS own
           FROM sections sec JOIN courses c ON c.id = sec.course_id WHERE sec.id = $1`,
        [sectionId, s.studentId || 0, s.childStudentIds]
    );
    if (!rows[0]) return false;
    return rows[0].own || s.departmentIds.includes(rows[0].department_id);
}

async function sectionTimetable(req, sectionId) {
    if (!(await canViewSection(req, sectionId))) throw forbidden();
    const pub = await query("SELECT published_at FROM timetable_publications WHERE section_id = $1", [sectionId]);
    const canSeeDraft = req.user.permissions.has("timetable.manage") || req.scope.all || req.scope.facultyId;
    if (!pub.rows[0] && !canSeeDraft) return { published: false, publishedAt: null, slots: [] };
    const { rows } = await query(`${SLOT_SELECT} WHERE ts.section_id = $1 ORDER BY ts.day_of_week, p.period_no`, [sectionId]);
    return { published: !!pub.rows[0], publishedAt: pub.rows[0]?.published_at || null, slots: rows };
}

/** Personal timetable: a student's published section, or a faculty member's teaching slots. */
async function myTimetable(req) {
    const s = req.scope;
    if (s.facultyId) {
        const { rows } = await query(`${SLOT_SELECT} WHERE ts.faculty_id = $1 ORDER BY ts.day_of_week, p.period_no`, [s.facultyId]);
        return { kind: "faculty", slots: rows };
    }
    const studentId = s.studentId || s.childStudentIds[0];
    if (studentId) {
        const { rows } = await query(
            `${SLOT_SELECT}
              JOIN students me ON me.section_id = ts.section_id AND me.id = $1
              JOIN timetable_publications tp ON tp.section_id = ts.section_id
             ORDER BY ts.day_of_week, p.period_no`,
            [studentId]
        );
        return { kind: "student", slots: rows };
    }
    return { kind: "none", slots: [] };
}

async function assertSlotAllowed(db, { sectionId, dayOfWeek, periodId, subjectId, facultyId, classroomId, excludeId }) {
    const days = await getSetting("timetable.working_days");
    if (!days.includes(dayOfWeek)) throw badRequest("That day is not a working day");
    const p = await db.query("SELECT is_break, label FROM periods WHERE id = $1", [periodId]);
    if (!p.rows[0]) throw notFound("Period");
    if (p.rows[0].is_break) throw badRequest(`${p.rows[0].label} is a break period`);

    const alloc = await db.query("SELECT faculty_id FROM subject_allocations WHERE section_id = $1 AND subject_id = $2", [sectionId, subjectId]);
    if (!alloc.rows[0]) throw badRequest("This subject is not allocated to the section. Allocate a faculty member first.");
    const fid = facultyId || alloc.rows[0].faculty_id;

    const ex = excludeId || 0;
    const fac = await db.query(
        `SELECT ts.id, c.code || '-S' || sec.semester || '-' || sec.name AS section_label
           FROM timetable_slots ts JOIN sections sec ON sec.id = ts.section_id JOIN courses c ON c.id = sec.course_id
          WHERE ts.faculty_id = $1 AND ts.day_of_week = $2 AND ts.period_id = $3 AND ts.id <> $4 AND ts.section_id <> $5`,
        [fid, dayOfWeek, periodId, ex, sectionId]
    );
    if (fac.rows[0]) throw conflict(`Faculty conflict: already teaching ${fac.rows[0].section_label} in this period`);
    if (classroomId) {
        const room = await db.query(
            `SELECT ts.id FROM timetable_slots ts WHERE ts.classroom_id = $1 AND ts.day_of_week = $2 AND ts.period_id = $3
               AND ts.id <> $4 AND ts.section_id <> $5`,
            [classroomId, dayOfWeek, periodId, ex, sectionId]
        );
        if (room.rows[0]) throw conflict("Classroom conflict: the room is already booked in this period");
    }
    const load = await db.query(
        `SELECT f.max_weekly_hours,
                (SELECT COUNT(*) FROM timetable_slots ts WHERE ts.faculty_id = f.id AND ts.id <> $2
                    AND NOT (ts.section_id = $3 AND ts.day_of_week = $4 AND ts.period_id = $5)) AS used
           FROM faculty f WHERE f.id = $1`,
        [fid, ex, sectionId, dayOfWeek, periodId]
    );
    if (load.rows[0].used + 1 > load.rows[0].max_weekly_hours) {
        throw conflict(`Faculty workload limit reached (${load.rows[0].max_weekly_hours} periods/week)`);
    }
    return fid;
}

async function upsertSlot(req, data) {
    const slot = await withTransaction(async (db) => {
        const facultyId = await assertSlotAllowed(db, data);
        const { rows } = await db.query(
            `INSERT INTO timetable_slots (section_id, day_of_week, period_id, subject_id, faculty_id, classroom_id)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (section_id, day_of_week, period_id) DO UPDATE
                SET subject_id = EXCLUDED.subject_id, faculty_id = EXCLUDED.faculty_id, classroom_id = EXCLUDED.classroom_id
             RETURNING *`,
            [data.sectionId, data.dayOfWeek, data.periodId, data.subjectId, facultyId, data.classroomId || null]
        );
        await audit(req, { action: "timetable.slot.upsert", entity: "timetable_slot", entityId: rows[0].id, after: rows[0] }, db);
        return rows[0];
    });
    await notifyIfPublished(data.sectionId, "Timetable updated", "A class in your timetable has changed.");
    return slot;
}

async function deleteSlot(req, id) {
    const { rows } = await query("DELETE FROM timetable_slots WHERE id = $1 RETURNING *", [id]);
    if (!rows[0]) throw notFound("Timetable slot");
    await audit(req, { action: "timetable.slot.delete", entity: "timetable_slot", entityId: id, before: rows[0] });
    await notifyIfPublished(rows[0].section_id, "Timetable updated", "A class was removed from your timetable.");
    return { deleted: true };
}

async function notifyIfPublished(sectionId, title, body) {
    const pub = await query("SELECT 1 FROM timetable_publications WHERE section_id = $1", [sectionId]);
    if (!pub.rowCount) return;
    const fac = await query("SELECT DISTINCT f.user_id FROM timetable_slots ts JOIN faculty f ON f.id = ts.faculty_id WHERE ts.section_id = $1", [sectionId]);
    await notifyUsers([...(await sectionAudience(sectionId)), ...fac.rows.map((r) => r.user_id)], { type: "timetable", title, body, link: "/timetable" });
}

/** Validation report (FR-TIME-02) — hard conflicts are prevented by constraints; this finds soft issues. */
async function validateTimetable(sectionId) {
    const issues = [];
    const hours = await query(
        `SELECT sub.code, sub.name, sub.hours_per_week, sec.id AS section_id,
                c.code || '-S' || sec.semester || '-' || sec.name AS section_label,
                (SELECT COUNT(*) FROM timetable_slots ts WHERE ts.section_id = sa.section_id AND ts.subject_id = sa.subject_id) AS scheduled
           FROM subject_allocations sa
           JOIN subjects sub ON sub.id = sa.subject_id
           JOIN sections sec ON sec.id = sa.section_id JOIN courses c ON c.id = sec.course_id
          WHERE ($1::bigint IS NULL OR sa.section_id = $1)`,
        [sectionId || null]
    );
    for (const h of hours.rows) {
        if (h.scheduled < h.hours_per_week) {
            issues.push({ severity: "warning", type: "hours_unmet", message: `${h.section_label}: ${h.code} has ${h.scheduled}/${h.hours_per_week} weekly periods scheduled` });
        } else if (h.scheduled > h.hours_per_week) {
            issues.push({ severity: "info", type: "hours_exceeded", message: `${h.section_label}: ${h.code} has ${h.scheduled} periods (needs ${h.hours_per_week})` });
        }
    }
    const overload = await query(
        `SELECT u.full_name, f.max_weekly_hours, COUNT(ts.id) AS periods
           FROM faculty f JOIN users u ON u.id = f.user_id JOIN timetable_slots ts ON ts.faculty_id = f.id
          GROUP BY f.id, u.full_name HAVING COUNT(ts.id) > f.max_weekly_hours`
    );
    for (const o of overload.rows) {
        issues.push({ severity: "error", type: "faculty_overload", message: `${o.full_name} has ${o.periods} periods (limit ${o.max_weekly_hours})` });
    }
    const labs = await query(
        `SELECT DISTINCT sub.code, cr.name, c.code || '-S' || sec.semester || '-' || sec.name AS section_label
           FROM timetable_slots ts JOIN subjects sub ON sub.id = ts.subject_id JOIN classrooms cr ON cr.id = ts.classroom_id
           JOIN sections sec ON sec.id = ts.section_id JOIN courses c ON c.id = sec.course_id
          WHERE sub.type = 'lab' AND cr.type <> 'lab' AND ($1::bigint IS NULL OR ts.section_id = $1)`,
        [sectionId || null]
    );
    for (const l of labs.rows) {
        issues.push({ severity: "warning", type: "lab_room", message: `${l.section_label}: lab ${l.code} is scheduled in non-lab room ${l.name}` });
    }
    const unroomed = await query(
        "SELECT COUNT(*) AS n FROM timetable_slots WHERE classroom_id IS NULL AND ($1::bigint IS NULL OR section_id = $1)",
        [sectionId || null]
    );
    if (unroomed.rows[0].n) issues.push({ severity: "info", type: "no_room", message: `${unroomed.rows[0].n} slot(s) have no classroom assigned` });
    return { valid: !issues.some((i) => i.severity === "error"), issues };
}

/**
 * Automatic generation for one section (greedy constraint placement).
 * Respects: working days, breaks, existing faculty/room bookings in other sections, faculty weekly limits,
 * labs in consecutive double periods in lab rooms, and spreads each subject across days.
 */
async function generate(req, { sectionId, clearExisting }) {
    const result = await withTransaction(async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtext('timetable-generate'))");
        const days = await getSetting("timetable.working_days");
        const periods = (await db.query("SELECT id, period_no, is_break FROM periods ORDER BY period_no")).rows;
        const teach = periods.filter((p) => !p.is_break);
        if (!teach.length) throw badRequest("Configure periods first");

        if (clearExisting) await db.query("DELETE FROM timetable_slots WHERE section_id = $1", [sectionId]);

        const allocs = (
            await db.query(
                `SELECT sa.subject_id, sa.faculty_id, sub.code, sub.type, sub.hours_per_week, f.max_weekly_hours,
                        (SELECT COUNT(*) FROM timetable_slots ts WHERE ts.section_id = sa.section_id AND ts.subject_id = sa.subject_id) AS have
                   FROM subject_allocations sa JOIN subjects sub ON sub.id = sa.subject_id JOIN faculty f ON f.id = sa.faculty_id
                  WHERE sa.section_id = $1
                  ORDER BY (sub.type = 'lab') DESC, sub.hours_per_week DESC`,
                [sectionId]
            )
        ).rows;
        if (!allocs.length) throw badRequest("No subjects are allocated to this section");

        const existing = (await db.query("SELECT section_id, faculty_id, classroom_id, day_of_week, period_id, subject_id FROM timetable_slots")).rows;
        const key = (...a) => a.join(":");
        const sectionBusy = new Set();
        const facultyBusy = new Set();
        const roomBusy = new Set();
        const facultyLoad = new Map();
        const subjectDay = new Map(); // subject:day -> count (this section)
        for (const s of existing) {
            if (s.section_id === sectionId) {
                sectionBusy.add(key(s.day_of_week, s.period_id));
                subjectDay.set(key(s.subject_id, s.day_of_week), (subjectDay.get(key(s.subject_id, s.day_of_week)) || 0) + 1);
            }
            facultyBusy.add(key(s.faculty_id, s.day_of_week, s.period_id));
            if (s.classroom_id) roomBusy.add(key(s.classroom_id, s.day_of_week, s.period_id));
            facultyLoad.set(s.faculty_id, (facultyLoad.get(s.faculty_id) || 0) + 1);
        }
        const rooms = (await db.query("SELECT id, type FROM classrooms ORDER BY capacity DESC")).rows;

        const free = (a, d, p) => !sectionBusy.has(key(d, p.id)) && !facultyBusy.has(key(a.faculty_id, d, p.id));
        const pickRoom = (type, d, pids) =>
            rooms
                .filter((r) => (type === "lab" ? r.type === "lab" : r.type !== "lab"))
                .concat(rooms) // fall back to any room
                .find((r) => pids.every((pid) => !roomBusy.has(key(r.id, d, pid))));

        const placed = [];
        const roomWarnings = new Set();
        const unplaced = [];
        allocs.forEach((a, idx) => {
            let need = a.hours_per_week - a.have;
            const block = a.type === "lab" ? 2 : 1;
            const maxPerDay = a.type === "lab" ? 2 : Math.max(1, Math.ceil(a.hours_per_week / days.length));
            // Rotate the starting day per subject so subjects spread across the week.
            const order = days.map((_, i) => days[(i + idx) % days.length]);
            for (let pass = 0; pass < 2 && need > 0; pass++) {
                for (const d of order) {
                    if (need <= 0) break;
                    const used = subjectDay.get(key(a.subject_id, d)) || 0;
                    if (pass === 0 && used >= maxPerDay) continue;
                    for (let i = 0; i + block - 1 < periods.length && need > 0; i++) {
                        const run = periods.slice(i, i + block);
                        if (run.some((p) => p.is_break) || run.length < block) continue;
                        if (!run.every((p) => free(a, d, p))) continue;
                        if ((facultyLoad.get(a.faculty_id) || 0) + block > a.max_weekly_hours) break;
                        const room = pickRoom(a.type, d, run.map((p) => p.id));
                        // Report when no room of the right kind was free (lab in a classroom, theory in a lab, or no room).
                        const wantLab = a.type === "lab";
                        if (!room) roomWarnings.add(`${a.code}: no free room — assign one manually`);
                        else if ((room.type === "lab") !== wantLab) roomWarnings.add(`${a.code}: placed in ${wantLab ? "a non-lab room" : "a lab"} (no suitable room free)`);
                        for (const p of run) {
                            sectionBusy.add(key(d, p.id));
                            facultyBusy.add(key(a.faculty_id, d, p.id));
                            if (room) roomBusy.add(key(room.id, d, p.id));
                            placed.push({ day: d, periodId: p.id, subjectId: a.subject_id, facultyId: a.faculty_id, classroomId: room?.id || null });
                        }
                        facultyLoad.set(a.faculty_id, (facultyLoad.get(a.faculty_id) || 0) + block);
                        subjectDay.set(key(a.subject_id, d), used + block);
                        need -= block;
                        break; // at most one block per subject per day per pass
                    }
                }
            }
            if (need > 0) unplaced.push({ subject: a.code, missingPeriods: need });
        });

        for (const p of placed) {
            await db.query(
                `INSERT INTO timetable_slots (section_id, day_of_week, period_id, subject_id, faculty_id, classroom_id)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [sectionId, p.day, p.periodId, p.subjectId, p.facultyId, p.classroomId]
            );
        }
        await audit(req, { action: "timetable.generate", entity: "section", entityId: sectionId, after: { placed: placed.length, unplaced } }, db);
        return { placed: placed.length, unplaced, warnings: [...roomWarnings] };
    });
    return result;
}

async function publish(req, sectionId) {
    const count = await query("SELECT COUNT(*) AS n FROM timetable_slots WHERE section_id = $1", [sectionId]);
    if (!count.rows[0].n) throw badRequest("The timetable is empty");
    await query(
        `INSERT INTO timetable_publications (section_id, published_by) VALUES ($1, $2)
         ON CONFLICT (section_id) DO UPDATE SET published_at = NOW(), published_by = EXCLUDED.published_by`,
        [sectionId, req.user.id]
    );
    await audit(req, { action: "timetable.publish", entity: "section", entityId: sectionId });
    await notifyIfPublished(sectionId, "Timetable published", "Your class timetable is now available.");
    return { published: true };
}

async function unpublish(req, sectionId) {
    await query("DELETE FROM timetable_publications WHERE section_id = $1", [sectionId]);
    await audit(req, { action: "timetable.unpublish", entity: "section", entityId: sectionId });
    return { published: false };
}

module.exports = { sectionTimetable, myTimetable, upsertSlot, deleteSlot, validateTimetable, generate, publish, unpublish };
