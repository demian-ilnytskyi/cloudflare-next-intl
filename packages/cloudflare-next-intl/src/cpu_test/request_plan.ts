export const RANDOM_MARK = '@';

export function readSitemapPaths(xml: string): string[] {
    const paths = Array.from(xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g), ([, url]) => new URL(url.replace(/&amp;/g, '&')).pathname);
    return [...new Set(paths)];
}

function pageGroup(path: string, locales: string[]): string {
    const [first, ...rest] = path.split('/').filter(Boolean);
    const hasLocale = locales.includes(first);
    const segments = hasLocale ? rest : [first, ...rest].filter(Boolean);
    return `${hasLocale ? first : ''}/${segments.length > 1 ? `${segments[0]}/${segments.length}` : segments.join('/')}`;
}

function findLocales(paths: string[]): string[] {
    return [...new Set(paths.map((path) => path.split('/')[1]).filter((part) => /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(part)))];
}

// The build lists its routes as pattern:`/:locale/blogs/:slug` and servedUrl:`/robots.txt`.
export function readRoutePaths(workerCode: string, sitemapPaths: string[]): string[] {
    const routes = Array.from(workerCode.matchAll(/\b(?:pattern|servedUrl):\s*[`"'](\/[^`"']*)[`"']/g), ([, route]) => route.replace(/\[(?:\.\.\.)?([^\]/]+)\]/g, ':$1'));
    const locales = findLocales(sitemapPaths);
    const isDefaultHidden = locales.length === 0 || sitemapPaths.some((path) => !locales.includes(path.split('/')[1]));
    const prefixes = [...(isDefaultHidden ? [''] : []), ...locales.map((locale) => `/${locale}`)];
    const paths = [...new Set(routes)].flatMap((route) => {
        const path = route.replace(/\/:[^/]+\*/g, '').replace(/:(?!locale(?:\/|$))[^/]+/g, `x${RANDOM_MARK}`);
        return /^\/:locale(?:\/|$)/.test(path) ? prefixes.map((prefix) => path.replace('/:locale', prefix)) : [path];
    });
    return [...new Set(paths.map((path) => path || '/'))];
}

// Pages of one route in all languages. Wrong addresses are a group of their own.
export function groupByRoute(paths: string[]): { name: string; pages: string[] }[] {
    const locales = findLocales(paths);
    const groups = new Map<string, string[]>();
    for (const path of paths) {
        const route = pageGroup(path, locales).replace(/^[^/]*/, '') + (path.includes(RANDOM_MARK) ? RANDOM_MARK : '');
        groups.set(route, [...(groups.get(route) ?? []), path]);
    }
    return [...groups.values()].map((pages) => {
        const segments = pages[0].split('/').filter((part, i) => part && !(i === 1 && locales.includes(part)));
        const isUnknown = pages[0].includes(RANDOM_MARK);
        const isOneRoute = pages.every((page) => page.endsWith(`/${segments.join('/')}`)) || segments.length === 0;
        const names = segments.map((segment, i) => {
            if (isUnknown && segment.includes(RANDOM_MARK)) return '(unknown)';
            return i === 0 || isOneRoute ? segment : '*';
        });
        const locale = pages.length === 1 && locales.includes(pages[0].split('/')[1]) ? `/${pages[0].split('/')[1]}` : '';
        return { name: `${locale}/${names.join('/')}`.replace(/(.)\/$/, '$1'), pages };
    });
}

export function nameRoutes(pages: string[]): string {
    return groupByRoute(pages).map(({ name }) => name).join(', ');
}

export function pickPages(paths: string[], maxPages: number): string[] {
    const locales = findLocales(paths);
    const groups = new Map<string, string[]>();
    for (const path of paths) {
        const group = pageGroup(path, locales);
        groups.set(group, [...(groups.get(group) ?? []), path]);
    }
    const picked: string[] = [];
    const lists = [...groups.values()];
    for (let i = 0; picked.length < Math.min(maxPages, paths.length); i++) {
        for (const list of lists) if (i < list.length && picked.length < maxPages) picked.push(list[i]);
    }
    return picked;
}

export function wrongAddresses(paths: string[]): string[] {
    const sections = paths
        .map((path) => path.split('/').filter(Boolean))
        .filter((segments) => segments.length > 1)
        .map((segments) => `/${segments.slice(0, -1).join('/')}/x${RANDOM_MARK}`);
    return [...new Set([`/x${RANDOM_MARK}`, ...sections])];
}

// Two visits of a page differ in these parts even when the page is the same.
export function withoutRequestIds(html: string): string {
    return html.replace(/nonce(?:=|\\?":\\?)"?[^"\\\s>]+/g, '').replace(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi, '').replace(/\b1[0-9]{12}\b/g, '');
}

export function fillRandom(template: string): string {
    return template.split(RANDOM_MARK).join(Math.random().toString(36).slice(2, 10));
}
