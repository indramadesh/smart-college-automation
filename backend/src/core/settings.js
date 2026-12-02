// Institution-wide key/value settings with defaults.
const { query } = require("../db");

const DEFAULTS = {
    "institution.name": "Smart College",
    "attendance.threshold_percent": 75,          // FR-ATT-11
    "attendance.face_distance_threshold": 0.55,  // lower = stricter (face-api.js euclidean distance)
    "attendance.session_minutes": 15,
    "attendance.qr_rotate_seconds": 15,
    "attendance.require_face": true,
    "attendance.scan_ticket_seconds": 120,
    "timetable.working_days": [1, 2, 3, 4, 5, 6],
};

async function getSetting(key) {
    const { rows } = await query("SELECT value FROM settings WHERE key = $1", [key]);
    return rows[0] ? rows[0].value : DEFAULTS[key];
}

async function getAllSettings() {
    const { rows } = await query("SELECT key, value FROM settings");
    const out = { ...DEFAULTS };
    for (const r of rows) out[r.key] = r.value;
    return out;
}

async function setSetting(key, value) {
    await query(
        `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [key, JSON.stringify(value)]
    );
}

module.exports = { DEFAULTS, getSetting, getAllSettings, setSetting };
