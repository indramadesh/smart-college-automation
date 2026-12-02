import { useCallback, useEffect, useState } from "react";
import { api } from "../services/api";

/**
 * Fetch data on mount / when `path` changes. Pass null to skip.
 * Returns { data, meta, error, loading, reload, setData }.
 * `loading` is derived: true until a response for the current path (and reload tick) arrives.
 */
export function useApi(path, { paged = false, initial = null } = {}) {
    const [tick, setTick] = useState(0);
    const key = path ? `${paged ? "p" : "g"}:${path}#${tick}` : null;
    const [state, setState] = useState({ key: null, data: initial, meta: null, error: null });

    useEffect(() => {
        if (!key) return;
        const ctrl = new AbortController();
        const req = paged ? api.page(path, { signal: ctrl.signal }) : api.get(path, { signal: ctrl.signal }).then((data) => ({ data, meta: null }));
        req.then(({ data, meta }) => setState({ key, data, meta, error: null })).catch((error) => {
            if (error.name !== "AbortError") setState((s) => ({ ...s, key, error }));
        });
        return () => ctrl.abort();
        // `key` encodes path, paged and tick.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    const reload = useCallback(() => setTick((t) => t + 1), []);
    const setData = useCallback((fn) => setState((s) => ({ ...s, data: typeof fn === "function" ? fn(s.data) : fn })), []);
    return {
        data: state.data,
        meta: state.meta,
        error: state.key === key ? state.error : null,
        loading: !!key && state.key !== key,
        reload,
        setData,
    };
}
