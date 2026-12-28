import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    applyWorkerRoutes,
    autoWorkerRoutesPlugin,
    readNextConfigRoutes,
    WORKER_ROUTES_MANIFEST,
    type AutoWorkerRoutesPluginOptions,
} from './auto_worker_routes_plugin.js';

let root: string;
const logger = { info: vi.fn(), warn: vi.fn() };

function write(file: string, content: string | object = ''): void {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), typeof content === 'string' ? content : JSON.stringify(content));
}

function writeConfig(assets?: object, dir = 'dist/server'): void {
    write(`${dir}/wrangler.json`, assets ? { name: 'x', assets: { directory: '../client', ...assets } } : { name: 'x' });
}

function rules(): unknown {
    return (JSON.parse(readFileSync(join(root, 'dist/server/wrangler.json'), 'utf8')) as { assets: { run_worker_first?: unknown } }).assets.run_worker_first;
}

async function build(options?: AutoWorkerRoutesPluginOptions, code = '', environments: object = {}): Promise<void> {
    const plugin = autoWorkerRoutesPlugin(options);
    (plugin.transform as (code: string, id: string) => void)(code, '\0virtual:vinext-rsc-entry');
    (plugin.transform as (code: string, id: string) => void)('configRedirects: [{"source":"/ignored"}],', '/src/a.ts');
    const { handler } = plugin.buildApp as { handler: (builder: object) => Promise<void> };
    await handler({ config: { root, logger }, environments });
}

beforeEach(() => {
    vi.clearAllMocks();
    root = mkdtempSync(join(tmpdir(), 'cfni-worker-routes-'));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const IMAGES = ['/_next/image', '/_vinext/image'];

describe('autoWorkerRoutesPlugin', () => {
    it('writes rules for pages without a file, handlers and config redirects', async () => {
        writeConfig({ not_found_handling: '404-page' });
        write('messages/en.json', '{}');
        write('src/app/[locale]/about/page.tsx');
        write('src/app/[locale]/blog/page.tsx');
        write('src/app/api/x/route.ts');
        write('dist/client/about.html');
        await build(undefined, 'const __configRedirects = [{"source":"/old","destination":"/"}];\nconst __configRewrites = {"beforeFiles":[{"source":"/r/:a"}]};');
        expect(rules()).toEqual(['/en/about', '/en/about/', '/blog', '/blog/', '/en/blog', '/en/blog/', '/api/x', '/api/x/', ...IMAGES, '/old', '/old/', '/r', '/r/*']);
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('14 rules'));
    });

    it('supports the Pages Router, own directories and extra rules', async () => {
        writeConfig({ not_found_handling: 'single-page-application', html_handling: 'none' }, 'out');
        write('web/page.tsx');
        write('pages/p.tsx');
        write('dist/client/index.html');
        await build({ appDir: 'web', messagesDir: 'none', include: ['/go/*'] }, '', { rsc: { config: { build: { outDir: 'out' } } } });
        const config = JSON.parse(readFileSync(join(root, 'out/wrangler.json'), 'utf8')) as { assets: { run_worker_first: string[] } };
        expect(config.assets.run_worker_first).toEqual(['/', '/_next/data/*', '/p', '/p/', ...IMAGES, '/go/*']);
    });

    it.each([
        ['the project does not need the list', { not_found_handling: 'none' }],
        ['not_found_handling is not set', {}],
        ['the project has its own list', { not_found_handling: '404-page', run_worker_first: ['/a'] }],
        ['the project turned it off', { not_found_handling: '404-page', run_worker_first: false }],
    ])('changes nothing when %s', async (_, assets) => {
        writeConfig(assets);
        write('app/page.tsx');
        const before = rules();
        await build();
        expect(rules()).toEqual(before);
        expect(applyWorkerRoutes({ root })).toBeNull();
        expect(existsSync(join(root, 'dist/server', WORKER_ROUTES_MANIFEST))).toBe(false);
    });

    it('does nothing without a generated config, assets or routes', async () => {
        await build();
        writeConfig();
        await build();
        writeConfig({ not_found_handling: '404-page' });
        await build();
        expect(rules()).toBeUndefined();
    });

    it('warns about basePath', async () => {
        writeConfig({ not_found_handling: '404-page' });
        write('app/page.tsx');
        await build(undefined, 'const __basePath = "/docs";');
        expect(rules()).toBeUndefined();
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('basePath'));
    });
});

describe('applyWorkerRoutes', () => {
    it('uses the files that were added after the build', async () => {
        writeConfig({ not_found_handling: '404-page' });
        write('messages/en.json', '{}');
        write('app/[locale]/r/[slug]/page.tsx', 'export const dynamicParams = false');
        write('app/admin/[[...path]]/route.ts');
        write('dist/server/vinext-prerender.json', {
            routes: [{ route: '/:locale/r/:slug', path: '/en/r/a', status: 'rendered' }, { route: '/:locale', path: '/en', status: 'rendered' }, { route: '/404', status: 'rendered' }, { route: '/admin/:path*', status: 'skipped' }],
        });
        await build();
        expect(rules()).toEqual(['/r/*', '/en/r/*', '/admin', '/admin/*', ...IMAGES]);

        write('dist/client/r/a.html');
        write('dist/client/admin/cms.js');
        write('dist/client/_redirects', '/en/r/a /r/a 308\n');
        const expected = ['/admin', '/admin/*', ...IMAGES, '!/admin/cms.js'];
        expect(applyWorkerRoutes({ root })).toEqual(expected);
        expect(applyWorkerRoutes({ root })).toEqual(expected);
        expect(rules()).toEqual(expected);
    });

    it('returns null when there is nothing to update', () => {
        expect(applyWorkerRoutes()).toBeNull();
        writeConfig();
        write(`dist/server/${WORKER_ROUTES_MANIFEST}`, { routes: [], locales: [], include: [] });
        expect(applyWorkerRoutes({ root })).toBeNull();
        write('dist/server/vinext-prerender.json', {});
        writeConfig({});
        expect(applyWorkerRoutes({ root })).toEqual([]);
        expect(rules()).toBeUndefined();
    });
});

it('readNextConfigRoutes reads a source at the end of the code', () => {
    const into = { sources: new Set<string>(), basePath: '' };
    readNextConfigRoutes('configRedirects: [{"source":"/last"}]', into);
    expect([...into.sources]).toEqual(['/last']);
});
