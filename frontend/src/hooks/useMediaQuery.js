import { useSyncExternalStore } from "react";

/** Subscribe to a CSS media query. */
export function useMediaQuery(query) {
    return useSyncExternalStore(
        (cb) => {
            const m = window.matchMedia(query);
            m.addEventListener("change", cb);
            return () => m.removeEventListener("change", cb);
        },
        () => window.matchMedia(query).matches,
        () => false
    );
}

/** True on phone-sized screens (matches the CSS breakpoint). */
export const useIsPhone = () => useMediaQuery("(max-width: 639px)");
