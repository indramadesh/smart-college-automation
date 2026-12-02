// Demo data for the Campus Wallet: two merchants with vendor logins, wallet balances, PINs and a few purchases.
// Demo wallet PIN for student1..student10: 2580.
const bcrypt = require("bcryptjs");
const W = require("./wallet.service");

async function ensureUser(query, email, fullName, role) {
    let u = (await query("SELECT id FROM users WHERE LOWER(email) = LOWER($1)", [email])).rows[0];
    if (!u) {
        u = (await query("INSERT INTO users (email, password_hash, full_name, email_verified) VALUES ($1, $2, $3, TRUE) RETURNING id", [email, await bcrypt.hash("Password@123", 10), fullName])).rows[0];
    }
    await query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = $2 ON CONFLICT DO NOTHING", [u.id, role]);
    return u.id;
}

async function seedDemo({ query, withTransaction, adminId, log }) {
    if ((await query("SELECT 1 FROM merchants WHERE code = 'CANTEEN'")).rowCount) {
        log("already present");
        return;
    }
    await query("INSERT INTO roles (key, name, is_system) VALUES ('vendor', 'Campus Vendor (Canteen / Store)', TRUE) ON CONFLICT (key) DO NOTHING");
    const canteenUser = await ensureUser(query, "canteen@college.edu", "Main Canteen Counter", "vendor");
    const storeUser = await ensureUser(query, "store@college.edu", "Stationery Store Counter", "vendor");
    const cashier = (await query("SELECT id FROM users WHERE email = 'accounts@college.edu'")).rows[0]?.id || adminId;

    const merchant = async (code, name, category, location, op) => {
        const m = (await query("INSERT INTO merchants (code, name, category, location) VALUES ($1,$2,$3,$4) RETURNING id", [code, name, category, location])).rows[0];
        await query("INSERT INTO merchant_operators (merchant_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [m.id, op]);
        return m.id;
    };
    const canteen = await merchant("CANTEEN", "Main Canteen", "canteen", "Ground floor, Main Block", canteenUser);
    const store = await merchant("STORE", "Stationery Store", "stationery", "Library Block", storeUser);

    const students = (await query("SELECT id, email FROM users WHERE email ~ '^student([1-9]|10)@college.edu$' ORDER BY id")).rows;
    const pinHash = await bcrypt.hash("2580", 10);
    let n = 0;
    for (const s of students) {
        const num = Number(s.email.match(/\d+/)[0]);
        await withTransaction(async (db) => {
            await W.credit(db, { userId: s.id, amountPaise: 50000 + num * 10000, type: "topup", mode: num % 2 ? "cash" : "upi", reference: num % 2 ? null : `UPI-DEMO-W${1000 + num}`, note: "Demo top-up", idempotencyKey: `demo:topup:${s.id}`, createdBy: cashier });
            await db.query("UPDATE wallets SET pin_hash = $2, pin_set_at = NOW() WHERE user_id = $1", [s.id, pinHash]);
            if (num <= 4) {
                await W.debit(db, { userId: s.id, amountPaise: 4500, type: "purchase", merchantId: canteen, note: "Masala dosa + coffee", reference: "POS-CANTEEN", idempotencyKey: `demo:buy1:${s.id}`, createdBy: canteenUser, enforceDailyLimit: true });
            }
            if (num <= 2) {
                await W.debit(db, { userId: s.id, amountPaise: 12000, type: "purchase", merchantId: store, note: "Record notebook, pens", reference: "POS-STORE", idempotencyKey: `demo:buy2:${s.id}`, createdBy: storeUser, enforceDailyLimit: true });
            }
        });
        n++;
    }
    log(`2 merchants (canteen@ / store@college.edu), ${n} funded wallets (PIN 2580)`);
}

module.exports = { seedDemo };
