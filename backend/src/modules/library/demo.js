// Demo data for the Library (idempotent): librarian account, ~40 books with copies, library cards,
// current loans (some overdue), a returned loan with a paid fine, a reservation and today's gate log.
const bcrypt = require("bcryptjs");

const BOOKS = [
    ["9780262046305", "Introduction to Algorithms", "Cormen, Leiserson, Rivest, Stein", "MIT Press", 2022, "Computer Science"],
    ["9780132576277", "Data Structures and Algorithm Analysis in C++", "Mark Allen Weiss", "Pearson", 2013, "Computer Science"],
    ["9780073523323", "Database System Concepts", "Silberschatz, Korth, Sudarshan", "McGraw-Hill", 2019, "Computer Science"],
    ["9780133970777", "Fundamentals of Database Systems", "Elmasri, Navathe", "Pearson", 2015, "Computer Science"],
    ["9780134685991", "Effective Java", "Joshua Bloch", "Addison-Wesley", 2018, "Programming"],
    ["9780201633610", "Design Patterns", "Gamma, Helm, Johnson, Vlissides", "Addison-Wesley", 1994, "Programming"],
    ["9780132350884", "Clean Code", "Robert C. Martin", "Prentice Hall", 2008, "Programming"],
    ["9780135957059", "The Pragmatic Programmer", "David Thomas, Andrew Hunt", "Addison-Wesley", 2019, "Programming"],
    ["9780073383095", "Discrete Mathematics and Its Applications", "Kenneth H. Rosen", "McGraw-Hill", 2018, "Mathematics"],
    ["9780470458365", "Advanced Engineering Mathematics", "Erwin Kreyszig", "Wiley", 2011, "Mathematics"],
    ["9788126537860", "Higher Engineering Mathematics", "B.S. Grewal", "Khanna Publishers", 2017, "Mathematics"],
    ["9780131103627", "The C Programming Language", "Kernighan, Ritchie", "Prentice Hall", 1988, "Programming"],
    ["9780321563842", "The C++ Programming Language", "Bjarne Stroustrup", "Addison-Wesley", 2013, "Programming"],
    ["9781118063330", "Operating System Concepts", "Silberschatz, Galvin, Gagne", "Wiley", 2018, "Computer Science"],
    ["9780133594140", "Computer Networking: A Top-Down Approach", "Kurose, Ross", "Pearson", 2016, "Computer Science"],
    ["9780132126953", "Computer Networks", "Andrew S. Tanenbaum", "Pearson", 2010, "Computer Science"],
    ["9780128119051", "Computer Organization and Design", "Patterson, Hennessy", "Morgan Kaufmann", 2017, "Computer Science"],
    ["9780321486813", "Compilers: Principles, Techniques, and Tools", "Aho, Lam, Sethi, Ullman", "Pearson", 2006, "Computer Science"],
    ["9781133187790", "Introduction to the Theory of Computation", "Michael Sipser", "Cengage", 2012, "Computer Science"],
    ["9780136042594", "Artificial Intelligence: A Modern Approach", "Russell, Norvig", "Pearson", 2020, "Computer Science"],
    ["9781492032649", "Hands-On Machine Learning", "Aurelien Geron", "O'Reilly", 2019, "Computer Science"],
    ["9780262035613", "Deep Learning", "Goodfellow, Bengio, Courville", "MIT Press", 2016, "Computer Science"],
    ["9781593279509", "Eloquent JavaScript", "Marijn Haverbeke", "No Starch Press", 2018, "Programming"],
    ["9781449373320", "Designing Data-Intensive Applications", "Martin Kleppmann", "O'Reilly", 2017, "Computer Science"],
    ["9780138147570", "Signals and Systems", "Oppenheim, Willsky, Nawab", "Pearson", 1996, "Electronics"],
    ["9780133508987", "Digital Signal Processing", "Proakis, Manolakis", "Pearson", 2013, "Electronics"],
    ["9780199339136", "Microelectronic Circuits", "Sedra, Smith", "Oxford University Press", 2014, "Electronics"],
    ["9780132622264", "Electronic Devices and Circuit Theory", "Boylestad, Nashelsky", "Pearson", 2012, "Electronics"],
    ["9780134220130", "Digital Design", "M. Morris Mano, Michael Ciletti", "Pearson", 2017, "Electronics"],
    ["9780195136425", "Communication Systems", "Simon Haykin", "Wiley", 2009, "Electronics"],
    ["9780073380667", "Fundamentals of Electric Circuits", "Alexander, Sadiku", "McGraw-Hill", 2016, "Electronics"],
    ["9780131471658", "Microprocessor Architecture, Programming and Applications with the 8085", "Ramesh Gaonkar", "Penram", 2013, "Electronics"],
    ["9780071808552", "Engineering Electromagnetics", "Hayt, Buck", "McGraw-Hill", 2018, "Electronics"],
    ["9780198077527", "Control Systems Engineering", "I.J. Nagrath, M. Gopal", "New Age", 2017, "Electronics"],
    ["9780393354737", "The Elements of Style", "Strunk, White", "Pearson", 1999, "General"],
    ["9780143130727", "Wings of Fire", "A.P.J. Abdul Kalam", "Universities Press", 1999, "General"],
    ["9780062316097", "Sapiens: A Brief History of Humankind", "Yuval Noah Harari", "Harper", 2015, "General"],
    ["9780735211292", "Atomic Habits", "James Clear", "Avery", 2018, "General"],
    ["9780307887894", "The Lean Startup", "Eric Ries", "Crown Business", 2011, "Management"],
    ["9780062312686", "Zero to One", "Peter Thiel", "Crown Business", 2014, "Management"],
];

async function seedDemo({ query, withTransaction, log }) {
    let librarian = (await query("SELECT id FROM users WHERE LOWER(email) = 'library@college.edu'")).rows[0]?.id;
    if (!librarian) {
        librarian = (await query(
            "INSERT INTO users (email, password_hash, full_name, email_verified) VALUES ('library@college.edu', $1, 'Lakshmi Narayan (Librarian)', TRUE) RETURNING id",
            [await bcrypt.hash("Password@123", 10)]
        )).rows[0].id;
        await query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = 'librarian'", [librarian]);
        log("created library@college.edu");
    }
    if ((await query("SELECT 1 FROM library_books WHERE isbn = $1", [BOOKS[0][0]])).rowCount) {
        log("library catalog already present");
        return;
    }

    await withTransaction(async (db) => {
        let acc = 1;
        const copies = {}; // isbn -> [copy ids]
        for (const [i, [isbn, title, authors, publisher, year, category]] of BOOKS.entries()) {
            const shelf = `${category.slice(0, 2).toUpperCase()}-${String(Math.floor(i / 5) + 1).padStart(2, "0")}`;
            const book = (await db.query(
                `INSERT INTO library_books (isbn, title, authors, publisher, publish_year, category, shelf_location) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
                [isbn, title, authors, publisher, year, category, shelf]
            )).rows[0].id;
            copies[isbn] = [];
            const n = i % 3 === 0 ? 3 : i % 3 === 1 ? 2 : 1;
            for (let k = 0; k < n; k++) {
                const c = (await db.query("INSERT INTO library_copies (book_id, accession_no) VALUES ($1, $2) RETURNING id", [book, `ACC${String(acc++).padStart(5, "0")}`])).rows[0].id;
                copies[isbn].push(c);
            }
        }

        const user = async (email) => (await db.query("SELECT id FROM users WHERE email = $1", [email])).rows[0]?.id;
        const card = async (userId, type, n) => {
            if (!userId) return;
            await db.query(
                `INSERT INTO library_cards (user_id, card_no, member_type, valid_until) VALUES ($1, $2, $3, CURRENT_DATE + INTERVAL '1 year') ON CONFLICT (user_id) DO NOTHING`,
                [userId, `LIB${new Date().getFullYear()}${String(userId).padStart(5, "0")}`, type]
            );
            return n;
        };
        const s1 = await user("student1@college.edu");
        const s2 = await user("student2@college.edu");
        const s3 = await user("student3@college.edu");
        const ravi = await user("ravi@college.edu");
        for (const [id, t] of [[s1, "student"], [s2, "student"], [s3, "student"], [ravi, "faculty"]]) await card(id, t);

        // loan(user, isbn, issuedDaysAgo, loanDays, returnedDaysAgo?)
        const loan = async (userId, isbn, issuedAgo, days, returnedAgo = null) => {
            if (!userId) return null;
            const copy = copies[isbn][0];
            const l = (await db.query(
                `INSERT INTO library_loans (copy_id, user_id, issued_at, due_date, issued_by, returned_at, returned_by)
                 VALUES ($1, $2, NOW() - make_interval(days => $3), CURRENT_DATE - $3::int + $4::int, $5,
                         CASE WHEN $6::int IS NULL THEN NULL ELSE NOW() - make_interval(days => $6::int) END, CASE WHEN $6::int IS NULL THEN NULL ELSE $5::bigint END)
                 RETURNING *`,
                [copy, userId, issuedAgo, days, librarian, returnedAgo]
            )).rows[0];
            if (returnedAgo === null) await db.query("UPDATE library_copies SET status = 'issued' WHERE id = $1", [copy]);
            return l;
        };
        await loan(s1, "9780262046305", 5, 14);            // Algorithms: due in 9 days
        await loan(s1, "9780073523323", 20, 14);           // DB concepts: 6 days overdue
        await loan(s2, "9780132350884", 25, 14);           // Clean Code: 11 days overdue
        await loan(s3, "9781492032649", 2, 14);            // only copy issued -> reservable
        await loan(ravi, "9780136042594", 10, 60);
        // History: returned 3 days late with a paid fine.
        const past = await loan(s2, "9780135957059", 40, 14, 23);
        if (past) {
            await db.query(
                `INSERT INTO library_fines (user_id, loan_id, kind, amount_paise, days_overdue, status, paid_method, paid_at, collected_by)
                 VALUES ($1, $2, 'overdue', 600, 3, 'paid', 'cash', NOW() - INTERVAL '23 days', $3)`,
                [s2, past.id, librarian]
            );
        }
        // student1 waits for the hands-on ML book (only copy is with student3).
        const ml = (await db.query("SELECT id FROM library_books WHERE isbn = '9781492032649'")).rows[0].id;
        if (s1) await db.query("INSERT INTO library_reservations (book_id, user_id) VALUES ($1, $2)", [ml, s1]);
        // Today's gate log.
        for (const [id, minsAgo, dir] of [[s1, 120, "in"], [s1, 60, "out"], [s2, 90, "in"], [s3, 45, "in"], [ravi, 30, "in"]])
            if (id) await db.query("INSERT INTO library_gate_logs (user_id, direction, scanned_by, scanned_at) VALUES ($1, $2, $3, GREATEST(CURRENT_DATE::timestamptz, NOW() - make_interval(mins => $4)))", [id, dir, librarian, minsAgo]);
    });
    log(`created ${BOOKS.length} books with copies, cards, loans (2 overdue), a reservation and gate entries`);
}

module.exports = { seedDemo };
