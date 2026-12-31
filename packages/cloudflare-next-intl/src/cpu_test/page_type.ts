export type PageType = 'STATIC' | 'SSG' | 'SSR' | 'API' | 'REDIRECT' | '404' | 'ERROR';

export const PAGE_TYPES: Record<PageType, string> = {
    STATIC: 'a ready file from the build, sent without the Worker.',
    SSG: 'built on the first visit, then saved and sent from the cache (also ISR).',
    SSR: 'built again on every visit.',
    API: 'an API route, runs on every visit.',
    REDIRECT: 'sends the visitor to another page.',
    404: 'the "not found" answer.',
    ERROR: 'the page failed.',
};

// vinext adds the cache header to every page that it can save, on a hit and on a miss.
export function readPageType(path: string, status: number, headers: Record<string, string | string[] | undefined>): PageType {
    if (status === 0 || status >= 500) return 'ERROR';
    if (status >= 300 && status < 400) return 'REDIRECT';
    if (/^\/api(?:\/|$)/.test(path) && status !== 404) return 'API';
    if (headers['x-vinext-cache'] || headers['x-nextjs-cache']) return 'SSG';
    return status === 404 ? '404' : 'SSR';
}
