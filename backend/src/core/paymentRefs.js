// One registry of external payment references (UPI / bank transfer / cheque / card) across modules.
// The same reference must never be credited twice — e.g. once as a wallet top-up and again as a fee payment.
// Callers run this INSIDE their transaction; the advisory lock serializes concurrent uses of one reference.
const { conflict } = require("./errors");

const EXTERNAL_MODES = ["upi", "bank_transfer", "cheque", "card"];

/**
 * @param db transaction client
 * @param {{ mode: string, reference?: string, ignoreWalletIdempotencyKey?: string }} p
 */
// References are compared on letters and digits only, so "UPI-123 456", "upi123456" and "UPI 123-456" are the same.
const NORMALISED = "regexp_replace(LOWER(reference), '[^a-z0-9]', '', 'g')";
const normalise = (r) => String(r).toLowerCase().replace(/[^a-z0-9]/g, "");

async function assertReferenceUnused(db, { mode, reference, ignoreWalletIdempotencyKey }) {
    if (!reference || !EXTERNAL_MODES.includes(mode)) return;
    const ref = normalise(reference);
    if (!ref) return;
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`payment-ref:${ref}`]);
    const fee = await db.query(
        `SELECT 1 FROM fee_payments WHERE ${NORMALISED} = $1 AND status <> 'rejected' AND mode = ANY($2) LIMIT 1`,
        [ref, EXTERNAL_MODES]
    );
    if (fee.rowCount) throw conflict("This payment reference has already been used for a fee payment");
    const wallet = await db.query(
        `SELECT 1 FROM wallet_transactions
          WHERE type = 'topup' AND ${NORMALISED} = $1 AND mode = ANY($2)
            AND ($3::text IS NULL OR idempotency_key IS DISTINCT FROM $3) LIMIT 1`,
        [ref, EXTERNAL_MODES, ignoreWalletIdempotencyKey || null]
    );
    if (wallet.rowCount) throw conflict("This payment reference has already been used for a wallet top-up");
}

module.exports = { assertReferenceUnused, EXTERNAL_MODES };
