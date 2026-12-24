import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetRedirect, getStaleRedirects, isOtherLocaleUrl, localeRedirectsKey, recordRedirectScript } from './locale_redirects.js';

const save = (value: unknown) => localStorage.setItem(localeRedirectsKey, JSON.stringify(value));
const saved = () => JSON.parse(localStorage.getItem(localeRedirectsKey) ?? '{}') as Record<string, unknown>;

function visit(...targets: string[]) {
    targets.forEach((target, i) => { document.cookie = `__locale_redirect_${i}=${encodeURIComponent(target)}; path=/`; });
    new Function(recordRedirectScript(['en', 'de', 'fr'], 'en'))();
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('recordRedirectScript', () => {
    it.each([
        ['/de', '/'],
        ['/de?a=1', '/?a=1'],
        ['/de/blog', '/blog'],
        ['/de/blog?page=2', '/blog?page=2'],
        ['/de/de/x', '/de/x'],
        ['/de/%D1%96', '/%D1%96'],
    ])('remembers the address behind %s as %s and clears the cookie', (target, expected) => {
        visit(target);
        expect(Object.keys(saved())).toEqual([expected]);
        expect(document.cookie).not.toContain('__locale_redirect_');
    });

    it.each([
        ['an empty value', ''],
        ['the default locale', '/en/blog'],
        ['a path that only starts with the locale letters', '/demo'],
        ['garbage', 'x'],
    ])('ignores %s', (_name, target) => {
        visit(target);
        expect(saved()).toEqual({});
    });

    it('remembers every tab redirected at the same moment', () => {
        visit('/de/a', '/de/b', '/de/c');
        expect(Object.keys(saved()).sort()).toEqual(['/a', '/b', '/c']);
        expect(document.cookie).not.toContain('__locale_redirect_');
    });

    it('does nothing without a redirect cookie', () => {
        visit();
        expect(localStorage.getItem(localeRedirectsKey)).toBeNull();
    });

    it('drops expired entries and keeps at most 20', () => {
        const now = Date.now();
        save({
            '/expired': { locale: 'de', time: now - 2 * 3600_000 },
            ...Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`/p${i}`, { locale: 'de', time: now - i * 1000 }])),
        });
        visit('/de/new');
        const urls = Object.keys(saved());
        expect(urls).toHaveLength(20);
        expect(urls).toContain('/new');
        expect(urls).toContain('/p0');
        expect(urls).not.toContain('/p24');
        expect(urls).not.toContain('/expired');
    });

    it.each(['not json', 'null', '[]', '{"/x":null}'])('recovers from damaged storage: %s', (value) => {
        localStorage.setItem(localeRedirectsKey, value);
        visit('/de/blog');
        expect(getStaleRedirects('en')).toEqual(['/blog']);
    });

    it('never throws when storage is blocked', () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        expect(() => visit('/de/blog')).not.toThrow();
        expect(getStaleRedirects('en')).toEqual([]);
        expect(() => forgetRedirect('/blog')).not.toThrow();
    });
});

describe('forgetRedirect', () => {
    it('removes only the given address', () => {
        save({ '/a': { locale: 'de', time: Date.now() }, '/b': { locale: 'de', time: Date.now() } });
        forgetRedirect('/a');
        forgetRedirect('/missing');
        expect(Object.keys(saved())).toEqual(['/b']);
    });

    it('never throws when the list cannot be written back', () => {
        save({ '/a': { locale: 'de', time: Date.now() } });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
        expect(() => forgetRedirect('/a')).not.toThrow();
    });
});

describe('isOtherLocaleUrl', () => {
    it.each([
        ['https://a.com/de/x', 'en', true],
        ['https://a.com/fr/x', 'de', true],
        ['https://a.com/de/x', 'de', false],
        ['https://a.com/login', 'en', false],
        ['https://a.com/demo', 'en', false],
    ])('%s for %s is %s', (url, locale, expected) => {
        expect(isOtherLocaleUrl(url, locale, ['en', 'de', 'fr'])).toBe(expected);
    });
});

describe('getStaleRedirects', () => {
    it('returns only fresh redirects that lead to another locale', () => {
        const now = Date.now();
        save({
            '/a': { locale: 'de', time: now },
            '/b': { locale: 'fr', time: now },
            '/old': { locale: 'de', time: now - 2 * 3600_000 },
        });
        expect(getStaleRedirects('de')).toEqual(['/b']);
        expect(getStaleRedirects('en').sort()).toEqual(['/a', '/b']);
    });

    it.each(['//evil.com/x', '/\\\\evil.com', 'https://evil.com'])('never returns an address on another site: %s', (url) => {
        save({ [url]: { locale: 'de', time: Date.now() } });
        expect(getStaleRedirects('en')).toEqual([]);
    });

    it.each(['null', '[]', '5'])('treats a stored %s as empty', (value) => {
        localStorage.setItem(localeRedirectsKey, value);
        expect(getStaleRedirects('en')).toEqual([]);
    });

    it.each([null, 5, {}, { locale: 'de' }])('ignores a damaged entry: %j', (entry) => {
        save({ '/x': entry });
        expect(getStaleRedirects('en')).toEqual([]);
    });
});
