import { useState } from "react";
import { loginUser } from "./api";
import { useNavigate } from "react-router-dom";

function Login() {
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const navigate = useNavigate();

    const handleLogin = async () => {
        const res = await loginUser({ email, password });

        console.log("LOGIN RESPONSE:", res);

        if (res.token) {
            // ✅ Save token
            localStorage.setItem("token", res.token);

            // ✅ Decode token
            const payload = JSON.parse(atob(res.token.split(".")[1]));
            console.log("PAYLOAD:", payload);

            // ✅ Save role
            localStorage.setItem("role", payload.role);

            // ✅ Redirect based on role
            if (payload.role === "teacher") {
                navigate("/teacher");
            } else {
                navigate("/dashboard");
            }

        } else {
            alert(res.error);
        }
    };

    return (
        <div style={{ textAlign: "center", marginTop: "50px" }}>
            <h2>Login</h2>

            <input
                placeholder="Email"
                onChange={(e) => setEmail(e.target.value)}
            />
            <br /><br />

            <input
                type="password"
                placeholder="Password"
                onChange={(e) => setPassword(e.target.value)}
            />
            <br /><br />

            <button onClick={handleLogin}>Login</button>
        </div>
    );
}

export default Login;