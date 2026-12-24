import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import LocaleLinkClient from './locale_link_client.js';
import { localeRedirectsKey } from '../../general/locale_redirects.js';
import config from '../../config/intl_config.js';

vi.mock('../hooks/use_path_name', () => ({ default: vi.fn(() => '/about') }));
vi.mock('next/navigation', () => ({
    useSearchParams: vi.fn(() => new URLSearchParams('')),
}));
vi.mock('../functions/set_cookie', () => ({ default: vi.fn() }));

const saveRedirects = (value: unknown) => localStorage.setItem(localeRedirectsKey, JSON.stringify(value));
const fetchedUrls = () => vi.mocked(fetch).mock.calls.map(([url]) => url).sort();

beforeEach(async () => {
    localStorage.clear();
    vi.stubGlobal('location', { ...window.location, replace: vi.fn(), hash: '' });
    vi.stubGlobal('fetch', vi.fn(async () => ({ text: async () => '' })));
    const { useSearchParams } = await import('next/navigation');
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('') as ReturnType<typeof useSearchParams>);
    const { default: usePathname } = await import('../hooks/use_path_name.js');
    vi.mocked(usePathname).mockReturnValue('/about');
});

afterEach(() => {
    cleanup();
});

describe('LocaleLinkClient', () => {
    it('renders an anchor with a locale-prefixed href for a non-default locale', () => {
        render(<LocaleLinkClient locale="de">Go</LocaleLinkClient>);
        const link = screen.getByRole('link', { name: 'Go' });
        expect(link).toHaveAttribute('href', '/de/about');
        expect(link).toHaveAttribute('hreflang', 'de');
    });

    it('renders an anchor with no locale prefix for the default locale', () => {
        render(<LocaleLinkClient locale={config.defaultLocale}>Go</LocaleLinkClient>);
        const link = screen.getByRole('link', { name: 'Go' });
        expect(link).toHaveAttribute('href', '/about');
    });

    it('appends search params to the href when present', async () => {
        const { useSearchParams } = await import('next/navigation');
        vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('foo=bar') as ReturnType<typeof useSearchParams>);
        render(<LocaleLinkClient locale="de">Go</LocaleLinkClient>);
        expect(screen.getByRole('link', { name: 'Go' })).toHaveAttribute('href', '/de/about?foo=bar');
    });

    it('renders href without a leading trailing slash for root path with a locale prefix', async () => {
        const { default: usePathname } = await import('../hooks/use_path_name.js');
        vi.mocked(usePathname).mockReturnValue('/');
        render(<LocaleLinkClient locale="de">Home</LocaleLinkClient>);
        expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/de');
    });

    it('sets the locale cookie, clears the cache and navigates on click, preventing default', async () => {
        const setCookie = (await import('../functions/set_cookie.js')).default;
        render(<LocaleLinkClient locale="de">Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        expect(setCookie).toHaveBeenCalledWith({ name: '__user_locale_key__', value: 'de' });
        expect(window.location.replace).toHaveBeenCalledWith('/de/about');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('waits for the refreshed page before navigating', async () => {
        let finishBody!: () => void;
        const text = vi.fn(() => new Promise<string>((resolve) => { finishBody = () => resolve(''); }));
        vi.mocked(fetch).mockResolvedValue({ text } as unknown as Response);
        const setCookie = (await import('../functions/set_cookie.js')).default;
        render(<LocaleLinkClient locale={config.defaultLocale}>Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        await waitFor(() => expect(text).toHaveBeenCalled());
        expect(fetch).toHaveBeenCalledWith('/about', expect.objectContaining({ cache: 'reload' }));
        expect(vi.mocked(setCookie).mock.invocationCallOrder.at(-1)!)
            .toBeLessThan(vi.mocked(fetch).mock.invocationCallOrder[0]!);
        expect(window.location.replace).not.toHaveBeenCalled();
        finishBody();
        await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/about'));
    });

    it('still navigates when the refresh fails', async () => {
        vi.mocked(fetch).mockRejectedValue(new Error('offline'));
        render(<LocaleLinkClient locale={config.defaultLocale}>Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/about'));
    });

    it('refreshes only remembered redirects and the opened page, then forgets them', async () => {
        saveRedirects({
            '/blog?page=2': { locale: 'de', time: Date.now() },
            '/about': { locale: 'de', time: Date.now() },
        });
        render(<LocaleLinkClient locale={config.defaultLocale}>Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/about'));
        expect(fetchedUrls()).toEqual(['/about', '/blog?page=2']);
        expect(localStorage.getItem(localeRedirectsKey)).toBe('{}');
    });

    it('makes no request when remembered redirects already lead to the chosen locale', () => {
        saveRedirects({ '/blog': { locale: 'de', time: Date.now() } });
        render(<LocaleLinkClient locale="de">Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        expect(window.location.replace).toHaveBeenCalledWith('/de/about');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('refreshes redirects to another prefixed locale', async () => {
        saveRedirects({ '/blog': { locale: 'fr', time: Date.now() } });
        render(<LocaleLinkClient locale="de">Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/de/about'));
        expect(fetchedUrls()).toEqual(['/blog']);
    });

    it('keeps a redirect whose refresh failed and still refreshes the rest', async () => {
        saveRedirects({
            '/bad': { locale: 'de', time: Date.now() },
            '/good': { locale: 'de', time: Date.now() },
        });
        vi.mocked(fetch).mockImplementation(async (url) => {
            if (url === '/bad') throw new Error('offline');
            return { text: async () => '' } as Response;
        });
        render(<LocaleLinkClient locale={config.defaultLocale}>Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/about'));
        expect(Object.keys(JSON.parse(localStorage.getItem(localeRedirectsKey)!))).toEqual(['/bad']);
    });

    it('drops the hash from the refreshed URL but keeps it for navigation', async () => {
        window.location.hash = '#rates';
        render(<LocaleLinkClient locale={config.defaultLocale}>Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/about#rates'));
        expect(fetchedUrls()).toEqual(['/about']);
    });

    it('navigates when AbortSignal.timeout is unavailable', async () => {
        vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => { throw new TypeError('unsupported'); });
        render(<LocaleLinkClient locale={config.defaultLocale}>Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/about'));
        vi.restoreAllMocks();
    });

    it('retries when the refresh was answered in the old locale, and restores the cookie before navigating', async () => {
        const setCookie = vi.mocked((await import('../functions/set_cookie.js')).default);
        setCookie.mockClear();
        const text = async () => '';
        vi.mocked(fetch)
            .mockResolvedValueOnce({ redirected: true, url: 'https://example.com/de/about', text } as Response)
            .mockResolvedValueOnce({ redirected: false, url: 'https://example.com/about', text } as Response);
        render(<LocaleLinkClient locale={config.defaultLocale}>Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/about'));
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(setCookie).toHaveBeenCalledTimes(3);
        expect(setCookie.mock.invocationCallOrder.at(-1)!)
            .toBeLessThan(vi.mocked(window.location.replace).mock.invocationCallOrder[0]!);
    });

    it('gives up after two answers in the old locale and keeps the address remembered', async () => {
        saveRedirects({ '/about': { locale: 'de', time: Date.now() } });
        vi.mocked(fetch).mockResolvedValue({ redirected: true, url: 'https://example.com/de/about', text: async () => '' } as Response);
        render(<LocaleLinkClient locale={config.defaultLocale}>Go</LocaleLinkClient>);
        fireEvent.click(screen.getByRole('link', { name: 'Go' }));
        await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('/about'));
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(Object.keys(JSON.parse(localStorage.getItem(localeRedirectsKey)!))).toEqual(['/about']);
    });
});
