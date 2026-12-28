import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    buildWorkerRouteRules,
    configSourceToRoutes,
    listAssetFiles,
    scanAppRoutes,
    scanPagesRoutes,
    type WorkerRoute,
} from './worker_route_rules.js';

let root: string;

function write(files: Record<string, string> | string[]): void {
    const entries = Array.isArray(files) ? files.map((file) => [file, ''] as const) : Object.entries(files);
    for (const [file, content] of entries) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), content);
    }
}

const paths = (routes: WorkerRoute[]): string[] => routes.map((route) => route.path).sort();
const page = (path: string, closed?: boolean): WorkerRoute => (closed ? { path, kind: 'page', closed } : { path, kind: 'page' });
const handler = (path: string): WorkerRoute => ({ path, kind: 'handler' });

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cfni-worker-rules-'));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

describe('scanAppRoutes', () => {
    it('follows App Router folder conventions', () => {
        write([
            'page.tsx', 'layout.tsx', '(shop)/cart/page.mdx', '@modal/login/page.tsx', 'feed/(.)photo/page.tsx',
            '_private/page.tsx', '%5Fopen/page.tsx', '.cache/page.tsx', 'node_modules/x/page.tsx',
            'api/items/[id]/route.ts', 'docs/[[...slug]]/page.tsx', 'files/[...path]/page.tsx',
        ]);
        expect(paths(scanAppRoutes(root))).toEqual([
            '/', '/_open', '/api/items/*', '/cart', '/docs', '/docs/*', '/files/*', '/login',
        ]);
    });

    it('adds the locale-free path and one path per locale', () => {
        write(['[locale]/page.tsx', '[locale]/about/page.tsx']);
        expect(paths(scanAppRoutes(root, ['en', 'uk']))).toEqual(['/', '/about', '/en', '/en/about', '/uk', '/uk/about']);
        expect(paths(scanAppRoutes(root))).toEqual(['/', '/*', '/*/about', '/about']);
    });

    it('adds metadata routes', () => {
        write(['sitemap.ts', 'robots.txt', 'manifest.json', 'favicon.ico', 'blog/opengraph-image.tsx', 'icon1.png']);
        expect(paths(scanAppRoutes(root))).toEqual([
            '/blog/opengraph-image*', '/favicon.ico', '/icon*', '/manifest.webmanifest', '/robots.txt', '/sitemap.xml', '/sitemap/*',
        ]);
    });

    it('detects dynamicParams = false', () => {
        write({ '[slug]/page.tsx': 'export const dynamicParams: boolean = false;' });
        expect(scanAppRoutes(root)).toEqual([page('/*', true)]);
    });
});

it('scanPagesRoutes follows Pages Router conventions', () => {
    write(['index.tsx', '_app.tsx', '404.tsx', 'about.tsx', 'blog/index.tsx', 'blog/[slug].tsx', 'api/hello.ts', 'types.d.ts', 'notes.txt']);
    const routes = scanPagesRoutes(root);
    expect(paths(routes)).toEqual(['/', '/_next/data/*', '/about', '/api/hello', '/blog', '/blog/*']);
    expect(routes).toContainEqual(handler('/api/hello'));
});

it('configSourceToRoutes keeps the literal part of a source', () => {
    expect(paths(configSourceToRoutes('/old'))).toEqual(['/old']);
    expect(paths(configSourceToRoutes('/old/:slug*'))).toEqual(['/old', '/old/*']);
    expect(paths(configSourceToRoutes('/post-:id(\\d+)/x'))).toEqual(['/post-*']);
    expect(paths(configSourceToRoutes('/:path*'))).toEqual(['/', '/*']);
});

describe('buildWorkerRouteRules', () => {
    it('leaves out pages that have an html file or a redirect', () => {
        const rules = buildWorkerRouteRules({
            routes: [page('/'), page('/about'), page('/docs'), page('/login'), page('/en/about'), page('/en/blog/*'), handler('/api/x'), handler('/old')],
            files: ['index.html', 'about.html', 'docs/index.html', 'logo.png'],
            redirects: '# comment\n\n/en/about /about 308\n/en/blog/:slug /blog/:slug 308\n/old /new\n',
        });
        expect(rules).toEqual(['/login', '/login/', '/api/x', '/api/x/']);
    });

    it('ignores html files when html_handling is none', () => {
        expect(buildWorkerRouteRules({ routes: [page('/about')], files: ['about.html'], htmlPages: false })).toEqual(['/about', '/about/']);
    });

    it('keeps files under a wildcard route away from the Worker', () => {
        const rules = buildWorkerRouteRules({
            routes: [handler('/admin'), handler('/admin/*'), page('/admin/tools/*')],
            files: ['admin/app.html', 'admin/cms.js', 'admin/assets/a.js', 'admin/assets/deep/b.js', 'admin/tools/t.js', 'admin/mix/i.html', 'admin/mix/m.js'],
        });
        expect(rules).toEqual(['/admin', '/admin/*', '!/admin/cms.js', '!/admin/assets/*', '!/admin/tools/t.js', '!/admin/mix/m.js']);
    });

    it('never excludes a folder that also has routes of a catch-all page', () => {
        const rules = buildWorkerRouteRules({
            routes: [page('/*'), page('/en/*'), page('/en/feedback')],
            files: ['en/manifest.json', 'images/a.png'],
        });
        expect(rules).toEqual(['/*', '!/en/manifest.json', '!/images/*']);
    });

    it('sends only missing paths of a partly static route to the Worker', () => {
        expect(buildWorkerRouteRules({
            routes: [page('/docs/*'), page('/docs/new')],
            files: ['docs/a.html', 'docs/b/index.html'],
            redirects: '/docs/old /docs/a 308',
        })).toEqual(['/docs/*', '!/docs/a', '!/docs/b', '!/docs/old']);
    });

    it('leaves out a closed route only when every prerendered path is a file', () => {
        const input = { routes: [page('/r/*', true)], files: ['r/a.html'] };
        expect(buildWorkerRouteRules({ ...input, prerendered: ['/r/a'] })).toEqual([]);
        expect(buildWorkerRouteRules({ ...input, prerendered: ['/r/a', '/r/b'] })).toEqual(['/r/*', '!/r/a']);
        expect(buildWorkerRouteRules(input)).toEqual(['/r/*', '!/r/a']);
    });

    it('adds the include rules without duplicates', () => {
        expect(buildWorkerRouteRules({ routes: [page('/go/a')], files: [], include: ['/go/*', '!/go/x'] })).toEqual(['/go/*', '!/go/x']);
    });

    it('keeps an explicit config path that also has an html file', () => {
        expect(buildWorkerRouteRules({
            routes: [page('/about'), ...configSourceToRoutes('/about'), page('/*')],
            files: ['about.html'],
        })).toEqual(['/*', '!/about']);
    });

    it('shortens long rules and merges the largest groups above the limit', () => {
        const long = `/docs/${'a'.repeat(60)}/${'b'.repeat(60)}`;
        expect(buildWorkerRouteRules({ routes: [page(long)], files: [] })).toEqual([`/docs/${'a'.repeat(60)}/*`]);

        const many = Array.from({ length: 60 }, (_, index) => [page(`/a/${index}`), page(`/b/${index}`)]).flat();
        const rules = buildWorkerRouteRules({ routes: [...many, page('/a')], files: ['a/f.js', ...Array.from({ length: 90 }, (_, index) => `b/1${index}.js`)] });
        expect(rules).toEqual(expect.arrayContaining(['/a', '/a/*', '/b/*', '!/a/f.js']));
        expect(rules.length).toBeLessThanOrEqual(100);
    });

    it('sends the address with a trailing slash to the Worker, as one rule when there are too many', () => {
        const routes = Array.from({ length: 48 }, (_, index) => page(`/p${index + 10}`));
        const special = [page('/'), page('/en'), page('/en/x'), page('/bonds'), page('/bonds/*'), handler('/robots.txt'), handler('/_next/image')];
        expect(buildWorkerRouteRules({ routes: special, files: [] })).toEqual(['/', '/en', '/en/', '/en/x', '/en/x/', '/bonds', '/bonds/*', '/robots.txt', '/_next/image']);
        const joined = buildWorkerRouteRules({ routes: [...special, ...routes], files: [] });
        expect(joined.slice(0, 7)).toEqual(['/', '/en', '/en/', '/en/x*', '/bonds*', '/robots.txt', '/_next/image']);
        expect(joined).toContain('/p10*');
    });

    it('fails when the rules cannot fit the Cloudflare limits', () => {
        const flat = Array.from({ length: 101 }, (_, index) => page(`/p${index + 100}`));
        expect(() => buildWorkerRouteRules({ routes: flat, files: [] })).toThrow('needs 101 rules');
        expect(() => buildWorkerRouteRules({ routes: [page('/*')], files: [`${'f'.repeat(120)}.js`] })).toThrow('longer than 100');
    });
});

it('listAssetFiles skips what Cloudflare does not serve', () => {
    write(['_headers', '_redirects', '.assetsignore', '.vite/m.json', '.well-known/x.json', 'a/_headers', 'b.js']);
    expect(listAssetFiles(root)).toEqual(['.well-known/x.json', 'a/_headers', 'b.js']);
    expect(listAssetFiles(join(root, 'missing'))).toEqual([]);
});
