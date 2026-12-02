import { useState } from "react";

function TeacherQR() {
    const [qr, setQr] = useState("");

    const generateQR = async () => {
        const res = await fetch(
            "http://localhost:5000/generate-qr?class_name=CSE",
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
            <h2>Teacher QR Panel</h2>

            <button
                onClick={generateQR}
                style={{
                    padding: "10px",
                    background: "green",
                    color: "white",
                    border: "none",
                    borderRadius: "5px"
                }}
            >
                Generate QR
            </button>

            {qr && (
                <div style={{ marginTop: "20px" }}>
                    <img src={qr} alt="QR Code" />
                </div>
            )}
        </div>
    );
}

export default TeacherQR;