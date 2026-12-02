import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, refreshSession, setAccessToken, setSessionLostHandler } from "../services/api";
import { disconnectSocket } from "../services/socket";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null);
    const [status, setStatus] = useState("loading"); // loading | authenticated | anonymous

    useEffect(() => {
        setSessionLostHandler(() => {
            setUser(null);
            setStatus("anonymous");
            disconnectSocket();
        });
        // Restore a session from the httpOnly refresh cookie.
        refreshSession()
            .then((d) => {
                setUser(d.user);
                setStatus("authenticated");
            })
            .catch(() => setStatus("anonymous"));
    }, []);

    const login = useCallback(async (email, password) => {
        const d = await api.post("/auth/login", { email, password });
        setAccessToken(d.accessToken);
        setUser(d.user);
        setStatus("authenticated");
        return d.user;
    }, []);

    const logout = useCallback(async () => {
        await api.post("/auth/logout").catch(() => {});
        setAccessToken(null);
        disconnectSocket();
        setUser(null);
        setStatus("anonymous");
    }, []);

    const reloadProfile = useCallback(async () => {
        const me = await api.get("/auth/me");
        setUser(me);
        return me;
    }, []);

    const value = useMemo(() => {
        const perms = new Set(user?.permissions || []);
        const modules = new Set(user?.modules || []);
        return {
            user,
            status,
            login,
            logout,
            reloadProfile,
            /** true if the user has ANY of the given permissions */
            can: (...p) => p.some((x) => perms.has(x)),
            hasRole: (...r) => r.some((x) => user?.roles?.includes(x)),
            moduleEnabled: (key) => modules.has(key),
        };
    }, [user, status, login, logout, reloadProfile]);

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);
