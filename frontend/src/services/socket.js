import { io } from "socket.io-client";
import { getAccessToken } from "./api";

let socket = null;

/** One shared, authenticated socket. Reconnects use the current access token. */
export function getSocket() {
    if (!socket) {
        socket = io({ path: "/socket.io", autoConnect: false, auth: (cb) => cb({ token: getAccessToken() }) });
    }
    if (!socket.connected && getAccessToken()) socket.connect();
    return socket;
}

export function disconnectSocket() {
    if (socket) {
        socket.disconnect();
        socket = null;
    }
}
