-- PRD Module 08 (Fee & Finance, FR-FIN-01..05) and Campus Wallet.
-- All money is integer paise (BIGINT). Balances/counters change only inside transactions with row locks.

/* ======================= FINANCE ======================= */

CREATE TABLE fee_heads (
    id          BIGSERIAL PRIMARY KEY,
    code        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    category    TEXT NOT NULL CHECK (category IN ('tuition', 'exam', 'library', 'lab', 'transport', 'hostel', 'misc')),
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE fee_structures (
    id                      BIGSERIAL PRIMARY KEY,
    name                    TEXT NOT NULL,
    course_id               BIGINT NOT NULL REFERENCES courses(id),
    academic_year_id        BIGINT NOT NULL REFERENCES academic_years(id),
    semester                INT NOT NULL CHECK (semester BETWEEN 1 AND 16),
    late_fee_per_day_paise  BIGINT NOT NULL DEFAULT 0 CHECK (late_fee_per_day_paise >= 0),
    late_fee_cap_paise      BIGINT CHECK (late_fee_cap_paise IS NULL OR late_fee_cap_paise >= 0),
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_by              BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (course_id, academic_year_id, semester, name)
);

CREATE TABLE fee_structure_items (
    id            BIGSERIAL PRIMARY KEY,
    structure_id  BIGINT NOT NULL REFERENCES fee_structures(id) ON DELETE CASCADE,
    fee_head_id   BIGINT NOT NULL REFERENCES fee_heads(id),
    amount_paise  BIGINT NOT NULL CHECK (amount_paise > 0),
    UNIQUE (structure_id, fee_head_id)
);

-- Gap-free sequences (receipt and invoice numbers). Row is locked FOR UPDATE when a number is taken,
-- so a rolled-back transaction gives its number back.
CREATE TABLE finance_counters (
    key      TEXT PRIMARY KEY,           -- e.g. 'receipt:2026', 'invoice:2026'
    last_no  BIGINT NOT NULL DEFAULT 0 CHECK (last_no >= 0)
);

CREATE TABLE student_fee_invoices (
    id                      BIGSERIAL PRIMARY KEY,
    invoice_no              TEXT NOT NULL UNIQUE,
    student_id              BIGINT NOT NULL REFERENCES students(id),
    structure_id            BIGINT REFERENCES fee_structures(id),
    academic_year_id        BIGINT REFERENCES academic_years(id),
    semester                INT,
    title                   TEXT NOT NULL,
    issue_date              DATE NOT NULL DEFAULT CURRENT_DATE,
    due_date                DATE NOT NULL,
    gross_paise             BIGINT NOT NULL CHECK (gross_paise > 0),
    concession_paise        BIGINT NOT NULL DEFAULT 0 CHECK (concession_paise >= 0),
    late_fee_paise          BIGINT NOT NULL DEFAULT 0 CHECK (late_fee_paise >= 0),   -- late fee charged so far
    paid_paise              BIGINT NOT NULL DEFAULT 0 CHECK (paid_paise >= 0),        -- verified payments only
    late_fee_per_day_paise  BIGINT NOT NULL DEFAULT 0 CHECK (late_fee_per_day_paise >= 0),
    late_fee_cap_paise      BIGINT CHECK (late_fee_cap_paise IS NULL OR late_fee_cap_paise >= 0),
    -- Stored status; "overdue" is derived at read time (due_date passed and balance outstanding).
    status                  TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'partial', 'paid', 'cancelled')),
    cancel_reason           TEXT,
    cancelled_at            TIMESTAMPTZ,
    last_reminder_at        TIMESTAMPTZ,
    created_by              BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (concession_paise <= gross_paise),
    -- No overpayment, ever.
    CHECK (paid_paise <= gross_paise - concession_paise + late_fee_paise),
    CHECK (due_date >= issue_date)
);
CREATE INDEX student_fee_invoices_student_idx ON student_fee_invoices (student_id);
CREATE INDEX student_fee_invoices_due_idx ON student_fee_invoices (due_date) WHERE status IN ('unpaid', 'partial');
-- Idempotent generation: one live invoice per student per structure.
CREATE UNIQUE INDEX student_fee_invoices_once ON student_fee_invoices (student_id, structure_id)
    WHERE structure_id IS NOT NULL AND status <> 'cancelled';

CREATE TABLE student_fee_invoice_items (
    id            BIGSERIAL PRIMARY KEY,
    invoice_id    BIGINT NOT NULL REFERENCES student_fee_invoices(id) ON DELETE CASCADE,
    fee_head_id   BIGINT REFERENCES fee_heads(id),
    description   TEXT NOT NULL,
    amount_paise  BIGINT NOT NULL CHECK (amount_paise > 0)
);
CREATE INDEX student_fee_invoice_items_invoice_idx ON student_fee_invoice_items (invoice_id);

CREATE TABLE fee_concessions (
    id            BIGSERIAL PRIMARY KEY,
    invoice_id    BIGINT NOT NULL REFERENCES student_fee_invoices(id),
    kind          TEXT NOT NULL CHECK (kind IN ('concession', 'scholarship', 'waiver')),
    basis         TEXT NOT NULL CHECK (basis IN ('amount', 'percent')),
    percent_bp    INT CHECK (percent_bp IS NULL OR percent_bp BETWEEN 1 AND 10000),   -- basis points when basis = percent
    amount_paise  BIGINT NOT NULL CHECK (amount_paise > 0),                           -- resolved amount
    reason        TEXT NOT NULL,
    approved_by   BIGINT NOT NULL REFERENCES users(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX fee_concessions_invoice_idx ON fee_concessions (invoice_id);

CREATE TABLE fee_payments (
    id               BIGSERIAL PRIMARY KEY,
    invoice_id       BIGINT NOT NULL REFERENCES student_fee_invoices(id),
    student_id       BIGINT NOT NULL REFERENCES students(id),
    amount_paise     BIGINT NOT NULL CHECK (amount_paise > 0),
    mode             TEXT NOT NULL CHECK (mode IN ('cash', 'upi', 'bank_transfer', 'cheque', 'card', 'wallet', 'gateway')),
    reference        TEXT,
    paid_on          DATE NOT NULL DEFAULT CURRENT_DATE,
    -- FR-FIN-03: a payment counts towards the invoice only once verified.
    status           TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'rejected')),
    note             TEXT,
    submitted_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
    verified_by      BIGINT REFERENCES users(id) ON DELETE SET NULL,
    verified_at      TIMESTAMPTZ,
    rejected_reason  TEXT,
    wallet_txn_id    BIGINT,                       -- FK added after wallet tables
    idempotency_key  TEXT UNIQUE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (status <> 'verified' OR verified_at IS NOT NULL),
    CHECK (mode <> 'wallet' OR wallet_txn_id IS NOT NULL)
);
CREATE INDEX fee_payments_invoice_idx ON fee_payments (invoice_id);
CREATE INDEX fee_payments_status_idx ON fee_payments (status, created_at DESC);
CREATE INDEX fee_payments_verified_idx ON fee_payments (verified_at) WHERE status = 'verified';
-- The same UPI / cheque / transfer reference cannot be counted twice.
CREATE UNIQUE INDEX fee_payments_reference_uq ON fee_payments (mode, LOWER(reference))
    WHERE reference IS NOT NULL AND status <> 'rejected' AND mode IN ('upi', 'bank_transfer', 'cheque', 'card');

CREATE TABLE fee_receipts (
    id            BIGSERIAL PRIMARY KEY,
    receipt_no    TEXT NOT NULL UNIQUE,
    payment_id    BIGINT NOT NULL UNIQUE REFERENCES fee_payments(id),
    invoice_id    BIGINT NOT NULL REFERENCES student_fee_invoices(id),
    student_id    BIGINT NOT NULL REFERENCES students(id),
    amount_paise  BIGINT NOT NULL CHECK (amount_paise > 0),
    issued_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
    issued_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX fee_receipts_student_idx ON fee_receipts (student_id);

/* ======================= WALLET ======================= */

CREATE TABLE wallets (
    id                   BIGSERIAL PRIMARY KEY,
    user_id              BIGINT NOT NULL UNIQUE REFERENCES users(id),
    balance_paise        BIGINT NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
    daily_limit_paise    BIGINT CHECK (daily_limit_paise IS NULL OR daily_limit_paise >= 0),   -- NULL = module default
    status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen')),
    frozen_reason        TEXT,
    frozen_by            BIGINT REFERENCES users(id) ON DELETE SET NULL,
    frozen_at            TIMESTAMPTZ,
    pin_hash             TEXT,
    pin_set_at           TIMESTAMPTZ,
    pin_failed_attempts  INT NOT NULL DEFAULT 0 CHECK (pin_failed_attempts >= 0),
    pin_locked_until     TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE merchants (
    id          BIGSERIAL PRIMARY KEY,
    code        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL UNIQUE,
    category    TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('canteen', 'stationery', 'xerox', 'store', 'other')),
    location    TEXT,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE merchant_operators (
    merchant_id BIGINT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (merchant_id, user_id)
);
CREATE INDEX merchant_operators_user_idx ON merchant_operators (user_id);

-- The ledger is the source of truth; wallets.balance_paise is a cached running total updated in the same transaction.
CREATE TABLE wallet_transactions (
    id                   BIGSERIAL PRIMARY KEY,
    wallet_id            BIGINT NOT NULL REFERENCES wallets(id),
    type                 TEXT NOT NULL CHECK (type IN ('topup', 'purchase', 'refund', 'fee_payment', 'fine_payment', 'adjustment', 'reversal')),
    amount_paise         BIGINT NOT NULL CHECK (amount_paise <> 0),     -- signed: credit > 0, debit < 0
    balance_after_paise  BIGINT NOT NULL CHECK (balance_after_paise >= 0),
    merchant_id          BIGINT REFERENCES merchants(id),
    related_txn_id       BIGINT REFERENCES wallet_transactions(id),     -- refund/reversal -> original
    mode                 TEXT CHECK (mode IS NULL OR mode IN ('cash', 'upi', 'bank_transfer', 'card', 'gateway')),
    reference            TEXT,
    note                 TEXT,
    idempotency_key      TEXT UNIQUE,
    created_by           BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (type IN ('topup', 'refund') AND amount_paise > 0) OR
        (type IN ('purchase', 'fee_payment', 'fine_payment') AND amount_paise < 0) OR
        (type IN ('adjustment', 'reversal'))
    ),
    CHECK (type NOT IN ('purchase', 'refund') OR merchant_id IS NOT NULL),
    CHECK (type NOT IN ('refund', 'reversal') OR related_txn_id IS NOT NULL)
);
CREATE INDEX wallet_transactions_wallet_idx ON wallet_transactions (wallet_id, created_at DESC);
CREATE INDEX wallet_transactions_merchant_idx ON wallet_transactions (merchant_id, created_at DESC) WHERE merchant_id IS NOT NULL;
CREATE INDEX wallet_transactions_related_idx ON wallet_transactions (related_txn_id) WHERE related_txn_id IS NOT NULL;
CREATE INDEX wallet_transactions_type_idx ON wallet_transactions (type, created_at DESC);
-- A transaction can be reversed at most once.
CREATE UNIQUE INDEX wallet_transactions_one_reversal ON wallet_transactions (related_txn_id) WHERE type = 'reversal';

-- Single-use pay tokens shown as QR by the student; nonce is consumed atomically by the vendor charge.
CREATE TABLE wallet_pay_tokens (
    nonce       TEXT PRIMARY KEY,
    wallet_id   BIGINT NOT NULL REFERENCES wallets(id),
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ,
    used_txn_id BIGINT REFERENCES wallet_transactions(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX wallet_pay_tokens_wallet_idx ON wallet_pay_tokens (wallet_id, created_at DESC);

ALTER TABLE fee_payments
    ADD CONSTRAINT fee_payments_wallet_txn_fk FOREIGN KEY (wallet_txn_id) REFERENCES wallet_transactions(id);
