// Cross-module hook points for Examinations.
//
// isFeeCleared: a student is fee-cleared when they have no overdue invoice (due date passed and a balance
// outstanding). Used for hall-ticket eligibility. If the finance module is disabled, everyone is cleared.
// Must return a boolean and never throw (eligibility must still render if finance has a problem).
const { query } = require("../../db");
const { isModuleEnabled } = require("../../core/moduleRegistry");

/** @param {number} studentId @returns {Promise<boolean>} */
async function isFeeCleared(studentId) {
    try {
        if (!(await isModuleEnabled("finance"))) return true;
        const { rowCount } = await query(
            `SELECT 1 FROM student_fee_invoices
              WHERE student_id = $1 AND status IN ('unpaid', 'partial')
                AND due_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                AND gross_paise - concession_paise + late_fee_paise - paid_paise > 0
              LIMIT 1`,
            [studentId]
        );
        return rowCount === 0;
    } catch (err) {
        console.error("isFeeCleared failed:", err.message);
        return true;
    }
}

module.exports = { isFeeCleared };
