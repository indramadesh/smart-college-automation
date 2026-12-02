// Cross-module hook points for the Library.
//
// payFineFromWallet is called inside the library's transaction (`db` is the transaction client) by
// POST /library/fines/:id/pay with { method: "wallet" }. It debits the member's wallet in the same
// transaction (wallet row locked FOR UPDATE; rejected if the balance is insufficient or the wallet is frozen),
// so the fine and the wallet movement commit or roll back together. Throwing leaves the fine unpaid.
const { AppError } = require("../../core/errors");
const { isModuleEnabled } = require("../../core/moduleRegistry");

/**
 * @param {{ db: import('pg').PoolClient, userId: number, amountPaise: number, fineId: number, description: string }} args
 * @returns {Promise<string>} wallet transaction reference
 */
async function payFineFromWallet({ db, userId, actorId, amountPaise, fineId, description }) {
    if (!(await isModuleEnabled("wallet"))) {
        throw new AppError(501, "WALLET_UNAVAILABLE", "Wallet payments are not available. Please pay at the library desk.");
    }
    const wallet = require("../wallet/wallet.service");
    const txn = await wallet.debit(db, {
        userId,
        amountPaise,
        type: "fine_payment",
        reference: `LIB-FINE-${fineId}`,
        // One wallet debit per fine, even if the request is retried.
        idempotencyKey: `library-fine-${fineId}`,
        createdBy: actorId || userId,
        note: description || "Library fine",
    });
    return `WALLET-TXN-${txn.id}`;
}

module.exports = { payFineFromWallet };
