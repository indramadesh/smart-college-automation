// In-app notifications (SCM-COMM-012). Respects per-user opt-outs and pushes in real time.
// Email/SMS/WhatsApp channels plug in here later as optional integrations.
const { query } = require("../db");
const { emitToUser } = require("./realtime");
const { isModuleEnabled } = require("./moduleRegistry");

/**
 * @param {number[]} userIds
 * @param {{type:string,title:string,body?:string,link?:string}} n
 */
async function notifyUsers(userIds, { type, title, body = null, link = null }) {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (!ids.length) return 0;
    try {
        if (!(await isModuleEnabled("communication"))) return 0;
        const { rows } = await query(
            `INSERT INTO notifications (user_id, type, title, body, link)
             SELECT u, $2, $3, $4, $5 FROM unnest($1::bigint[]) AS u
              WHERE NOT EXISTS (
                    SELECT 1 FROM notification_preferences np
                     WHERE np.user_id = u AND np.type = $2 AND np.channel = 'in_app' AND NOT np.enabled)
             RETURNING id, user_id, type, title, body, link, created_at`,
            [ids, type, title, body, link]
        );
        for (const n of rows) emitToUser(n.user_id, "notification", n);
        return rows.length;
    } catch (err) {
        // Notifications are best-effort; never break the calling workflow.
        console.error("notifyUsers failed:", err.message);
        return 0;
    }
}

/** User ids of all students (and optionally their guardians) in a section. */
async function sectionAudience(sectionId, { includeGuardians = false } = {}) {
    const { rows } = await query(
        `SELECT s.user_id FROM students s WHERE s.section_id = $1 AND s.status = 'active'
         ${includeGuardians ? "UNION SELECT sg.user_id FROM student_guardians sg JOIN students s ON s.id = sg.student_id WHERE s.section_id = $1" : ""}`,
        [sectionId]
    );
    return rows.map((r) => r.user_id);
}

module.exports = { notifyUsers, sectionAudience };
