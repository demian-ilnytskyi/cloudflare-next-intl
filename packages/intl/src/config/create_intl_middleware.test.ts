// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
import { createIntlMiddleware, type IntlMiddlewareHook } from './create_intl_middleware.js';
import { makeTestRequest as makeRequest } from '../test_utils/mock_next_server.js';
import { localeCookieName, localeRedirectCookiePrefix } from './cookie_key.js';
import reportIntlError from '../general/report_intl_error.js';

vi.mock('../general/report_intl_error.js', () => ({
    default: vi.fn(),
}));

const redirectCookies = (res: NextResponse) => res.cookies.getAll().filter(({ name }) => name.startsWith(localeRedirectCookiePrefix));

describe('createIntlMiddleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('calls afterResponse with response carrying locale cookie', async () => {
        const hookSpy = vi.fn<IntlMiddlewareHook>(async (res) => res);
        const middleware = createIntlMiddleware({ afterResponse: hookSpy });
        const req = makeRequest('https://example.com/de/x');
        const res = await middleware(req);

        expect(hookSpy).toHaveBeenCalledOnce();
        const [passedRes, ctx] = hookSpy.mock.calls[0];
        expect(passedRes.cookies.get(localeCookieName)?.value).toBe('de');
        expect(ctx.locale).toBe('de');
        expect(res.headers.get('Content-Language')).toBe('de');
    });

    it('does not call afterResponse when redirecting', async () => {
        const hookSpy = vi.fn<IntlMiddlewareHook>(async (res) => res);
        const middleware = createIntlMiddleware({ afterResponse: hookSpy });
        // non-default locale without prefix triggers redirect
        const req = makeRequest('https://example.com/x', {
            headers: { 'accept-language': 'de' },
        });
        const res = await middleware(req);

        expect(res.status).toBe(307);
        expect(hookSpy).not.toHaveBeenCalled();
    });

    it.each([
        ['https://example.com/x?a=1', '/de/x?a=1'],
        ['https://example.com/', '/de'],
    ])('names the redirect target of %s in a readable cookie', async (url, target) => {
        const res = await createIntlMiddleware()(makeRequest(url, { headers: { 'accept-language': 'de' } }));
        expect(redirectCookies(res).map(({ value }) => value)).toEqual([target]);
    });

    it.each([
        ['a page that is not redirected', 'https://example.com/de/x', {}],
        ['a client-side navigation request', 'https://example.com/x', { rsc: '1' }],
        ['an address too long for a cookie', `https://example.com/x?a=${'a'.repeat(2000)}`, {}],
    ])('sets no redirect cookie for %s', async (_name, url, headers) => {
        const res = await createIntlMiddleware()(makeRequest(url, { headers: { 'accept-language': 'de', ...headers } }));
        expect(redirectCookies(res)).toEqual([]);
    });

    it.each([
        ['POST', undefined],
        ['HEAD', undefined],
        ['GET', 'de'],
    ])('a %s from a page in the old locale sets the locale cookie to %s', async (method, expected) => {
        const req = makeRequest('https://example.com/de/x', { cookies: { [localeCookieName]: 'en' } });
        Object.defineProperty(req, 'method', { value: method });
        const res = await createIntlMiddleware()(req);
        expect(res.cookies.get(localeCookieName)?.value).toBe(expected);
    });

    it.each([
        ['empty', undefined],
        ['document', 'de'],
    ])('a GET with Sec-Fetch-Dest: %s from a page in the old locale sets the locale cookie to %s', async (dest, expected) => {
        const res = await createIntlMiddleware()(makeRequest('https://example.com/de/x', {
            cookies: { [localeCookieName]: 'en' },
            headers: { 'sec-fetch-dest': dest },
        }));
        expect(res.cookies.get(localeCookieName)?.value).toBe(expected);
    });

    it('sets the locale cookie on a POST when there is none yet', async () => {
        const req = makeRequest('https://example.com/de/x');
        Object.defineProperty(req, 'method', { value: 'POST' });
        const res = await createIntlMiddleware()(req);
        expect(res.cookies.get(localeCookieName)?.value).toBe('de');
    });

    it('gives simultaneous redirects different cookies', async () => {
        const names = new Set<string>();
        for (let i = 0; i < 50; i++) {
            const res = await createIntlMiddleware()(makeRequest(`https://example.com/p${i}`, { headers: { 'accept-language': 'de' } }));
            names.add(redirectCookies(res)[0]!.name);
        }
        expect(names.size).toBe(50);
    });

    it('returns afterResponse result', async () => {
        const hook: IntlMiddlewareHook = async () => {
            const nextRes = NextResponse.next();
            nextRes.headers.set('x-hook', '1');
            return nextRes;
        };
        const middleware = createIntlMiddleware({ afterResponse: hook });
        const req = makeRequest('https://example.com/de/x');
        const res = await middleware(req);

        expect(res.headers.get('x-hook')).toBe('1');
    });

    it('ctx.next rewrites when the request was rewritten', async () => {
        let rewriteResult: NextResponse | undefined;
        const hook: IntlMiddlewareHook = async (res, ctx) => {
            rewriteResult = ctx.next(ctx.request);
            return res;
        };
        const middleware = createIntlMiddleware({ afterResponse: hook });
        // default locale root path rewritten
        const req = makeRequest('https://example.com/x');
        await middleware(req);

        expect(rewriteResult).toBeDefined();
        expect(rewriteResult?.headers.get('x-middleware-rewrite')).toContain('/en/x');
    });

    it('ctx.next uses NextResponse.next when the request was not rewritten', async () => {
        let nextResult: NextResponse | undefined;
        const hook: IntlMiddlewareHook = async (res, ctx) => {
            nextResult = ctx.next(ctx.request);
            return res;
        };
        const middleware = createIntlMiddleware({ afterResponse: hook });
        const req = makeRequest('https://example.com/de/x');
        await middleware(req);

        expect(nextResult).toBeDefined();
        expect(nextResult?.headers.get('x-middleware-rewrite')).toBeNull();
    });

    it('hook throw is reported and falls back to NextResponse.next', async () => {
        const hook: IntlMiddlewareHook = async () => {
            throw new Error('hook boom');
        };
        const middleware = createIntlMiddleware({ afterResponse: hook });
        const req = makeRequest('https://example.com/de/x');
        const res = await middleware(req);

        expect(reportIntlError).toHaveBeenCalledWith(
            expect.anything(),
            'intlMiddleware',
        );
        expect(res.status).toBe(200);
    });
});
