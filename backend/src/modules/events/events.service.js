// Events helpers: rotating self check-in QR, waitlist promotion, credit awarding.
const crypto = require("crypto");
const { query } = require("../../db");

const QR_PREFIX = "SCE1";
const QR_ROTATE_SECONDS = 20;
const DEFAULT_REQUIRED_CREDITS = 20;
const CATEGORIES = ["technical", "cultural", "sports", "workshop", "seminar", "nss_ncc", "hackathon", "club", "other"];

/* ---------- Rotating event QR: "SCE1.<eventId>.<window>.<sig>", sig = HMAC(event.qr_secret, "<id>.<window>") ---------- */
const currentWindow = (now = Date.now()) => Math.floor(now / 1000 / QR_ROTATE_SECONDS);
const signQr = (secret, eventId, window) => crypto.createHmac("sha256", secret).update(`event.${eventId}.${window}`).digest("base64url").slice(0, 22);

function makeEventQr(event, now = Date.now()) {
    const window = currentWindow(now);
    const secondsLeft = QR_ROTATE_SECONDS - (Math.floor(now / 1000) % QR_ROTATE_SECONDS);
    return { token: `${QR_PREFIX}.${event.id}.${window}.${signQr(event.qr_secret, event.id, window)}`, secondsLeft, rotateSeconds: QR_ROTATE_SECONDS };
}

function parseEventQr(token) {
    const parts = String(token || "").trim().split(".");
    if (parts.length !== 4 || parts[0] !== QR_PREFIX) return null;
    const eventId = Number(parts[1]);
    const window = Number(parts[2]);
    if (!Number.isSafeInteger(eventId) || eventId <= 0 || !Number.isSafeInteger(window)) return null;
    return { eventId, window, sig: parts[3] };
}

/** Current window or the previous one (scan latency grace). */
function verifyEventQr(event, parsed, now = Date.now()) {
    const cur = currentWindow(now);
    if (parsed.window !== cur && parsed.window !== cur - 1) return false;
    const expected = Buffer.from(signQr(event.qr_secret, event.id, parsed.window));
    const given = Buffer.from(parsed.sig);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

const newQrSecret = () => crypto.randomBytes(32).toString("hex");

async function requiredCredits() {
    try {
        const { rows } = await query("SELECT settings->>'required_credits' AS v FROM modules WHERE key = 'events'");
        const v = Number(rows[0]?.v);
        return Number.isFinite(v) && v > 0 ? v : DEFAULT_REQUIRED_CREDITS;
    } catch {
        return DEFAULT_REQUIRED_CREDITS;
    }
}

/**
 * Fill free seats from the waitlist (FIFO). Call inside a transaction holding the event row lock.
 * Returns promoted [{ student_id, user_id }].
 */
async function promoteWaitlist(db, event) {
    let free;
    if (event.capacity == null) free = null;
    else {
        const { rows } = await db.query("SELECT COUNT(*)::int AS n FROM event_registrations WHERE event_id = $1 AND status = 'registered'", [event.id]);
        free = event.capacity - rows[0].n;
        if (free <= 0) return [];
    }
    const { rows } = await db.query(
        `UPDATE event_registrations r SET status = 'registered', updated_at = NOW()
          WHERE r.id IN (SELECT id FROM event_registrations WHERE event_id = $1 AND status = 'waitlisted'
                          ORDER BY queued_at, id ${free == null ? "" : "LIMIT $2"})
          RETURNING r.student_id, (SELECT user_id FROM students WHERE id = r.student_id) AS user_id`,
        free == null ? [event.id] : [event.id, free]
    );
    return rows;
}

/**
 * Award participation + position credits for a completed event. Idempotent: the partial unique index
 * credit_ledger_event_once_uq guarantees each student gets each kind of credit for an event at most once.
 * Returns the inserted ledger rows.
 */
async function awardEventCredits(db, event, awardedBy) {
    const participation = await db.query(
        `INSERT INTO credit_ledger (student_id, event_id, source, category, credits, reason, awarded_by)
         SELECT r.student_id, $1, 'event_participation', $2, $3::numeric, 'Participation: ' || $4, $5
           FROM event_registrations r
          WHERE r.event_id = $1 AND r.status = 'registered' AND r.attended_at IS NOT NULL AND $3::numeric > 0
         ON CONFLICT (event_id, student_id, source) WHERE source IN ('event_participation', 'event_position') DO NOTHING
         RETURNING id, student_id, credits, source`,
        [event.id, event.category, event.participation_credits, event.title, awardedBy]
    );
    const positions = await db.query(
        `INSERT INTO credit_ledger (student_id, event_id, source, category, credits, reason, awarded_by)
         SELECT x.student_id, $1, 'event_position', $2, x.credits, x.label || ' place: ' || $3, $4
           FROM (SELECT r.student_id,
                        CASE r.position WHEN 1 THEN $5::numeric WHEN 2 THEN $6::numeric ELSE $7::numeric END AS credits,
                        CASE r.position WHEN 1 THEN '1st' WHEN 2 THEN '2nd' ELSE '3rd' END AS label
                   FROM event_registrations r
                  WHERE r.event_id = $1 AND r.position IS NOT NULL AND r.attended_at IS NOT NULL) x
          WHERE x.credits > 0
         ON CONFLICT (event_id, student_id, source) WHERE source IN ('event_participation', 'event_position') DO NOTHING
         RETURNING id, student_id, credits, source`,
        [event.id, event.category, event.title, awardedBy, event.winner_credits_1, event.winner_credits_2, event.winner_credits_3]
    );
    return [...participation.rows, ...positions.rows];
}

module.exports = {
    QR_ROTATE_SECONDS,
    DEFAULT_REQUIRED_CREDITS,
    CATEGORIES,
    makeEventQr,
    parseEventQr,
    verifyEventQr,
    newQrSecret,
    requiredCredits,
    promoteWaitlist,
    awardEventCredits,
};
