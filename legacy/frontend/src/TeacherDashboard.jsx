import { useState } from "react";

function TeacherDashboard() {
    const [className, setClassName] = useState("CSE");
    const [qr, setQr] = useState("");

    // ❌ BLOCK UNAUTHORIZED ACCESS
    if (localStorage.getItem("role") !== "teacher") {
        return <h2 style={{ textAlign: "center" }}>Unauthorized</h2>;
    }

    const startSession = async () => {
        const res = await fetch("http://localhost:5000/start-session", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${localStorage.getItem("token")}`
            },
            body: JSON.stringify({ class_name: className })
        });

        const data = await res.json();
        alert(data.message || data.error);
    };

    const generateQR = async () => {
        const res = await fetch(
            `http://localhost:5000/generate-qr?class_name=${className}`,
            {
                headers: {
                    Authorization: `Bearer ${localStorage.getItem("token")}`
                }
            }
        );

        const data = await res.json();

        if (data.error) {
            alert(data.error);
        } else {
            setQr(data.qr);
        }
    };

    return (
        <div style={{ textAlign: "center", marginTop: "50px" }}>
            <h2>👨‍🏫 Teacher Dashboard</h2>

            <input
                value={className}
                onChange={(e) => setClassName(e.target.value)}
            />

            <br /><br />

            <button onClick={startSession}>Start Session</button>

            <button onClick={generateQR} style={{ marginLeft: "10px" }}>
                Generate QR
            </button>

            {qr && (
                <div style={{ marginTop: "20px" }}>
                    <img src={qr} alt="QR" />
                </div>
            )}
        </div>
    );
}

export default TeacherDashboard;