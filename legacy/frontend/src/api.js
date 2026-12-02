const API = "http://localhost:5000";

export const loginUser = async (data) => {
    const res = await fetch(`${API}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });
    return await res.json();
};

export const getMyAttendance = async () => {
    const token = localStorage.getItem("token");

    const res = await fetch(`${API}/my-attendance`, {
        headers: {
            Authorization: `Bearer ${token}`,
        },
    });

    return await res.json();
};

export const getHistory = async () => {   // ✅ MUST EXIST
    const token = localStorage.getItem("token");

    const res = await fetch(`${API}/attendance-history`, {
        headers: {
            Authorization: `Bearer ${token}`,
        },
    });

    return await res.json();
};