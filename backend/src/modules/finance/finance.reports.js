// Finance reports: collections, outstanding dues, defaulters. All respect the caller's finance scope.
const { query } = require("../../db");
const F = require("./finance.service");

const VERIFIED_DAY = `(p.verified_at AT TIME ZONE '${F.TZ}')::date`;

async function collections(req, { from, to, departmentId, mode }) {
    const params = [from, to];
    let where = `p.status = 'verified' AND ${VERIFIED_DAY} BETWEEN $1 AND $2`;
    if (departmentId) {
        params.push(departmentId);
        where += ` AND s.department_id = $${params.length}`;
    }
    if (mode) {
        params.push(mode);
        where += ` AND p.mode = $${params.length}`;
    }
    where += ` AND ${F.scopeSql(req, "s", params)}`;
    const base = `FROM fee_payments p JOIN students s ON s.id = p.student_id JOIN departments d ON d.id = s.department_id WHERE ${where}`;
    const [totals, byMode, byDepartment, byDay, payments] = await Promise.all([
        query(`SELECT COUNT(*)::int AS count, COALESCE(SUM(p.amount_paise),0)::bigint AS amount_paise ${base}`, params),
        query(`SELECT p.mode, COUNT(*)::int AS count, SUM(p.amount_paise)::bigint AS amount_paise ${base} GROUP BY p.mode ORDER BY 3 DESC`, params),
        query(`SELECT d.code AS department_code, d.name AS department_name, COUNT(*)::int AS count, SUM(p.amount_paise)::bigint AS amount_paise ${base} GROUP BY d.code, d.name ORDER BY 4 DESC`, params),
        query(`SELECT ${VERIFIED_DAY} AS day, COUNT(*)::int AS count, SUM(p.amount_paise)::bigint AS amount_paise ${base} GROUP BY 1 ORDER BY 1`, params),
        query(
            `SELECT p.id, p.amount_paise, p.mode, p.reference, p.paid_on, p.verified_at, r.receipt_no, i.invoice_no,
                    s.student_code, u.full_name AS student_name, d.code AS department_code, vu.full_name AS verified_by_name
               ${base.replace("WHERE", `JOIN student_fee_invoices i ON i.id = p.invoice_id JOIN users u ON u.id = s.user_id
               LEFT JOIN fee_receipts r ON r.payment_id = p.id LEFT JOIN users vu ON vu.id = p.verified_by WHERE`)}
              ORDER BY p.verified_at DESC LIMIT 2000`,
            params
        ),
    ]);
    return { from, to, totals: totals.rows[0], byMode: byMode.rows, byDepartment: byDepartment.rows, byDay: byDay.rows, payments: payments.rows };
}

async function outstanding(req, { departmentId, sectionId, overdueOnly }) {
    const params = [];
    let where = "i.status IN ('unpaid','partial') AND calc.balance > 0";
    if (departmentId) {
        params.push(departmentId);
        where += ` AND s.department_id = $${params.length}`;
    }
    if (sectionId) {
        params.push(sectionId);
        where += ` AND s.section_id = $${params.length}`;
    }
    if (overdueOnly) where += " AND calc.display_status = 'overdue'";
    where += ` AND ${F.scopeSql(req, "s", params)}`;
    const { rows } = await query(`${F.INVOICE_SELECT} WHERE ${where} ORDER BY i.due_date, s.student_code LIMIT 5000`, params);
    const total = rows.reduce((a, r) => a + Number(r.balance_paise), 0);
    return { invoices: rows, totalOutstandingPaise: total };
}

async function defaulters(req, { departmentId, minDaysOverdue = 1 }) {
    const params = [minDaysOverdue];
    let where = "i.status IN ('unpaid','partial') AND calc.balance > 0 AND calc.days_overdue >= $1";
    if (departmentId) {
        params.push(departmentId);
        where += ` AND s.department_id = $${params.length}`;
    }
    where += ` AND ${F.scopeSql(req, "s", params)}`;
    const { rows } = await query(
        `SELECT x.student_id, x.student_code, x.student_name, x.department_code, x.section_label,
                COUNT(*)::int AS invoices, SUM(x.balance_paise)::bigint AS overdue_paise, MAX(x.days_overdue)::int AS max_days_overdue,
                MIN(x.due_date) AS oldest_due_date
           FROM (${F.INVOICE_SELECT} WHERE ${where}) x
          GROUP BY x.student_id, x.student_code, x.student_name, x.department_code, x.section_label
          ORDER BY overdue_paise DESC`,
        params
    );
    return rows;
}

module.exports = { collections, outstanding, defaulters };
