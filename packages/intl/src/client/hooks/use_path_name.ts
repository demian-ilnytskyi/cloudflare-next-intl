"use client";

import { usePathname as nextUsePathname } from "next/navigation.js"
import { useLocale } from "./client_hooks.js";

/**
 * Client hook: like `next/navigation`'s `usePathname`, but with the locale
 * segment stripped — so `/de/about` returns `/about`, matching the
 * locale-agnostic paths used elsewhere in this package (e.g. `Link` href).
 * Must be used inside `IntlProvider`/`LocaleContext` (via {@link useLocale}).
 *
 * @returns The current pathname without its locale prefix (e.g. `/about`, or
 *   `/` for the root).
 */
export default function usePathname(): string {
    const pathname = nextUsePathname();
    const locale = useLocale();
    if (!pathname) {
        return '/';
    }

    const prefix = `/${locale}`;
    if (pathname === prefix) return '/';
    return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : pathname;
}

export { usePathname };
