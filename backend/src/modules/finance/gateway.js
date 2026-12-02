// ============================================================================
//  PAYMENT GATEWAY HOOK — NOT INTEGRATED (stub)
// ============================================================================
// No payment gateway is connected. Nothing here pretends to take money.
// To integrate a provider (Razorpay, PayU, Cashfree, …):
//   1. createOrder(): call the provider's "create order" API for the invoice balance and return its order id /
//      checkout params to the browser.
//   2. Add a PUBLIC, rate-limited webhook manifest that verifies the provider's signature, then inside
//      withTransaction: lockInvoice() -> insertPayment({ mode: 'gateway', status: 'verified', reference: <provider payment id>,
//      idempotencyKey: 'gw:' + <provider payment id> }) -> applyVerifiedPayment() (see finance.service.js).
//   3. Never mark a payment verified from a browser redirect alone — only from the signed server-to-server callback.
const { AppError } = require("../../core/errors");

const isConfigured = () => false;

// eslint-disable-next-line no-unused-vars
async function createOrder(invoice, amountPaise) {
    throw new AppError(501, "GATEWAY_NOT_CONFIGURED", "Online payment is not available yet. Pay at the accounts office, by wallet, or submit a UPI reference");
}

module.exports = { isConfigured, createOrder };
