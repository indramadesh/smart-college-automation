import { useEffect, useState } from "react";
import { getMyAttendance, getHistory } from "./api";

function Dashboard() {
    if (localStorage.getItem("role") !== "student") {
    return <h2 style={{ textAlign: "center" }}>Unauthorized</h2>;
}
    const [data, setData] = useState(null);
    const [history, setHistory] = useState([]);
    const [session, setSession] = useState(null);
    const formatDate = (date) => {
     return new Date(date).toLocaleDateString("en-IN");
};

    // 🔥 FETCH SUMMARY + HISTORY
    const fetchData = async () => {
        try {
            const summary = await getMyAttendance();
            if (summary.error) return alert(summary.error);
            setData(summary);

            const hist = await getHistory();
            if (hist.error) alert(hist.error);
            else setHistory(hist);

        } catch (err) {
            console.error("FETCH ERROR:", err);
        }
    };

    useEffect(() => {
        fetchData();
    }, []);

    // 🔥 FETCH ACTIVE SESSION
    useEffect(() => {
    const fetchSession = async () => {
        try {
            const res = await fetch("http://localhost:5000/active-session", {
                headers: {
                    Authorization: `Bearer ${localStorage.getItem("token")}`
                }
            });

            if (!res.ok) return;

            const data = await res.json();
            setSession(data);

        } catch (err) {
            console.error(err);
        }
    };

    fetchSession();
}, []);

    if (!data) {
        return <h2 style={{ textAlign: "center" }}>Loading...</h2>;
    }

    return (
        <div style={{
            height: "100vh",
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            background: "#0f172a"
        }}>
            <div style={{
                background: "#1e293b",
                padding: "30px",
                borderRadius: "15px",
                width: "350px",
                textAlign: "center",
                color: "white"
            }}>
                <h2>📊 Dashboard</h2>

                {/* 🔥 ACTIVE SESSION */}
                {session?.class_name ? (
                    <p>📚 Active Class: {session.class_name}</p>
                ) : (
                    <p>No active session</p>
                )}

                {/* SUMMARY */}
                <div style={{ marginTop: "20px" }}>
                    <h3>{data.total}</h3>
                    <p>Total Classes</p>
                </div>

                <div>
                    <h3>{data.present}</h3>
                    <p>Present</p>
                </div>

                <div>
                    <h3>{data.percentage}%</h3>
                    <p>Attendance %</p>
                </div>

                {/* HISTORY */}
                <h3 style={{ marginTop: "20px" }}>Attendance History</h3>

{history.length === 0 ? (
    <p>No records</p>
) : (
    history.map((item, i) => (
        <div
            key={i}
            style={{
                background: "#334155",
                margin: "5px",
                padding: "8px",
                borderRadius: "5px"
            }}
        >
            {formatDate(item.date)} - {item.status}
        </div>
    ))
)}

                {/* 🔥 MARK ATTENDANCE */}
                <button
                    onClick={async () => {
                        if (!session?.class_name) {
                            alert("No active session");
                            return;
                        }

                        const res = await fetch("http://localhost:5000/mark-attendance", {
                            method: "POST",
                            headers: {
                                "Content-Type": "application/json",
                                Authorization: `Bearer ${localStorage.getItem("token")}`
                            },
                            body: JSON.stringify({ class_name: session.class_name })
                        });

                        const result = await res.json();

                        if (result.error) {
                            alert(result.error);
                        } else {
                            alert("Marked!");
                            fetchData(); // refresh without reload
                        }
                    }}
                    style={{
                        marginTop: "10px",
                        background: "green",
                        padding: "10px",
                        border: "none",
                        color: "white",
                        borderRadius: "5px",
                        cursor: "pointer"
                    }}
                >
                    Mark Attendance
                </button>

                <button
    onClick={() => window.location.href = "/scan"}
    style={{
        marginTop: "10px",
        background: "blue",
        padding: "10px",
        border: "none",
        color: "white",
        borderRadius: "5px"
    }}
>
    Scan QR
</button>


                {/* LOGOUT */}
                <button
                    onClick={() => {
                        localStorage.clear();
                        window.location.href = "/";
                    }}
                    style={{
                        marginTop: "20px",
                        background: "red",
                        padding: "10px",
                        border: "none",
                        color: "white",
                        borderRadius: "5px",
                        cursor: "pointer"
                    }}
                >
                    Logout
                </button>
            </div>
        </div>
    );
}

export default Dashboard;