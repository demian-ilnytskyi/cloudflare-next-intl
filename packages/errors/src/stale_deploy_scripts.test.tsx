import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import StaleDeployScripts, { defaultReloadHtml } from './stale_deploy_scripts.js';
import { defaultStaleDeployPatterns } from './is_stale_deploy_error.js';

afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
});

describe('StaleDeployScripts', () => {
    it('with NODE_ENV=production renders scripts embedding patterns and BUILD_ID', () => {
        vi.stubEnv('NODE_ENV', 'production');
        const { container } = render(<StaleDeployScripts />);
        const earlyCatch = container.querySelector('#stale-deploy-early-catch');
        expect(earlyCatch).not.toBeNull();
        expect(earlyCatch?.textContent).toContain(JSON.stringify(defaultStaleDeployPatterns));
        expect(earlyCatch?.textContent).toContain(JSON.stringify(defaultReloadHtml));

        const buildId = container.querySelector('#build-id-script');
        expect(buildId).not.toBeNull();
        expect(buildId?.textContent).toContain("'/BUILD_ID'");
    });

    it('with NODE_ENV=development renders nothing', async () => {
        vi.stubEnv('NODE_ENV', 'development');
        const { container } = render(<StaleDeployScripts />);
        expect(container.innerHTML).toBe('');
    });

    it('renders custom reloadHtml when provided', () => {
        vi.stubEnv('NODE_ENV', 'production');
        const customHtml = '<p>custom spinner</p>';
        const { container } = render(<StaleDeployScripts reloadHtml={customHtml} />);
        const earlyCatch = container.querySelector('#stale-deploy-early-catch');
        expect(earlyCatch?.textContent).toContain(customHtml);
    });

    describe('while the visitor is already leaving the page', () => {
        type Handler = (event: unknown) => void;

        function runEarlyCatch() {
            vi.stubEnv('NODE_ENV', 'production');
            vi.useFakeTimers();
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            sessionStorage.clear();
            const { container } = render(<StaleDeployScripts />);
            const code = container.querySelector('#stale-deploy-early-catch')?.textContent ?? '';
            const handlers: Record<string, Handler[]> = {};
            const replace = vi.fn();
            const fakeWindow: Record<string, unknown> = {
                location: { href: 'https://example.com/x', origin: 'https://example.com', replace },
                addEventListener: (type: string, handler: Handler) => { (handlers[type] ??= []).push(handler); },
            };
            const fetchMock = vi.fn(async () => new Response('', { headers: { 'content-type': 'text/javascript' } }));
            new Function('window', 'fetch', code)(fakeWindow, fetchMock);
            const fire = (type: string, event: unknown = {}) => handlers[type]?.forEach((handler) => handler(event));
            const failChunk = () => fire('error', { target: { tagName: 'SCRIPT', src: 'https://example.com/_next/a.js' } });
            return { fire, failChunk, replace };
        }

        afterEach(() => {
            vi.useRealTimers();
            vi.restoreAllMocks();
            document.querySelectorAll('[id^="cfni-stale"]').forEach((el) => el.remove());
        });

        it('reloads for a failed chunk when nobody is navigating', async () => {
            const { failChunk, replace } = runEarlyCatch();
            failChunk();
            await vi.advanceTimersByTimeAsync(100);
            expect(replace).toHaveBeenCalledTimes(1);
        });

        it('does not reload for a chunk aborted by a navigation', async () => {
            const { fire, failChunk, replace } = runEarlyCatch();
            fire('beforeunload');
            failChunk();
            await vi.advanceTimersByTimeAsync(5000);
            expect(replace).not.toHaveBeenCalled();
        });

        it('still recovers when the navigation never happened', async () => {
            const { fire, failChunk, replace } = runEarlyCatch();
            fire('beforeunload');
            failChunk();
            await vi.advanceTimersByTimeAsync(12000);
            expect(replace).toHaveBeenCalledTimes(1);
        });

        it('recovers normally after the page is restored by the Back button', async () => {
            const { fire, failChunk, replace } = runEarlyCatch();
            fire('beforeunload');
            fire('pageshow', { persisted: true });
            failChunk();
            await vi.advanceTimersByTimeAsync(100);
            expect(replace).toHaveBeenCalledTimes(1);
        });
    });
});
