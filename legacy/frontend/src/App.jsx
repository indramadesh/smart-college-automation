import { BrowserRouter, Routes, Route } from "react-router-dom";
import Login from "./Login";
import Dashboard from "./Dashboard";
import TeacherDashboard from "./TeacherDashboard";
import QRScanner  from "./QRScanner";
import FaceTest from "./FaceTest";

function App() {
    return (
        <BrowserRouter>
            <Routes>
                <Route path="/" element={<Login />} />
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/teacher" element={<TeacherDashboard />} />
                <Route path="/scan" element={<QRScanner />} />
                <Route path="/face-test" element={<FaceTest />} />
            </Routes>
        </BrowserRouter>
    );
}

export default App;