import { localeRedirectCookiePrefix } from '../config/cookie_key.js';

export const localeRedirectsKey = '__locale_redirects__';

const maxAgeMs = 3720_000;
const maxEntries = 20;

type LocaleRedirects = Record<string, { locale: string; time: number }>;

function read(): LocaleRedirects {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(localeRedirectsKey) ?? '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as LocaleRedirects : {};
    } catch {
        return {};
    }
}

export function getStaleRedirects(locale: string): string[] {
    const now = Date.now();
    return Object.entries(read())
        .filter(([url, entry]) =>
            /^\/(?![/\\])/.test(url) && entry?.locale !== locale && now - entry?.time < maxAgeMs)
        .sort(([, a], [, b]) => b.time - a.time)
        .slice(0, maxEntries)
        .map(([url]) => url);
}

export function forgetRedirect(url: string): void {
    try {
        const redirects = read();
        if (!(url in redirects)) return;
        delete redirects[url];
        localStorage.setItem(localeRedirectsKey, JSON.stringify(redirects));
    } catch {
        return;
    }
}

export function isOtherLocaleUrl(url: string, locale: string, locales: readonly string[]): boolean {
    const urlLocale = new URL(url, 'http://localhost').pathname.split('/')[1]!;
    return urlLocale !== locale && locales.includes(urlLocale);
}

export function recordRedirectScript(locales: readonly string[], defaultLocale: string): string {
    return `try {
                        const now = Date.now();
                        const targets = document.cookie.split('; ').filter((c) => c.startsWith('${localeRedirectCookiePrefix}'));
                        const added = [];
                        for (const cookie of targets) {
                            const split = cookie.indexOf('=');
                            document.cookie = cookie.slice(0, split) + '=; path=/; max-age=0; SameSite=Lax;';
                            const target = decodeURIComponent(cookie.slice(split + 1));
                            const urlLocale = target.split(/[/?]/)[1];
                            if (urlLocale === ${JSON.stringify(defaultLocale)} || !${JSON.stringify(locales)}.includes(urlLocale)) continue;
                            const rest = target.slice(urlLocale.length + 1);
                            added.push([rest[0] === '/' ? rest : '/' + rest, { locale: urlLocale, time: now }]);
                        }
                        if (added.length > 0) {
                            let saved = {};
                            try { saved = JSON.parse(localStorage.getItem('${localeRedirectsKey}')) || {}; } catch (e) {}
                            const fresh = Object.entries(saved)
                                .filter((entry) => entry[1] && now - entry[1].time < ${maxAgeMs})
                                .sort((a, b) => b[1].time - a[1].time)
                                .slice(0, ${maxEntries} - added.length);
                            localStorage.setItem('${localeRedirectsKey}', JSON.stringify(Object.fromEntries(fresh.concat(added))));
                        }
                    } catch (e) {}`;
}
