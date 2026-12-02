import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The dev server proxies the API and websocket, so the app and API share one origin
// (the httpOnly refresh cookie then works without cross-site settings).
const API = process.env.VITE_API_PROXY || "http://localhost:5000";

export default defineConfig({
    plugins: [react()],
    // face-api.js (TensorFlow) is ~650 kB but is lazy-loaded only on the attendance camera pages.
    build: { chunkSizeWarningLimit: 700 },
    server: {
        port: 5173,
        proxy: {
            "/api": { target: API, changeOrigin: true },
            "/socket.io": { target: API, ws: true, changeOrigin: true },
        },
    },
    preview: {
        proxy: {
            "/api": { target: API, changeOrigin: true },
            "/socket.io": { target: API, ws: true, changeOrigin: true },
        },
    },
});
