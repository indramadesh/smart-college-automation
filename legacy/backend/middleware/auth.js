const jwt = require("jsonwebtoken");

const auth = (req, res, next) => {
    const header = req.headers.authorization;

    if (!header) {
        return res.status(401).json({ error: "No token" });
    }

    const token = header.split(" ")[1]; // MUST have Bearer

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET); // SAME SECRET
        req.user = decoded;
        next();
    } catch (err) {
        console.log("JWT ERROR:", err.message);
        return res.status(401).json({ error: "Invalid token" });
    }
};

module.exports = auth;