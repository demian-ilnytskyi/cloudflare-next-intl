import { describe, it, expect, vi, afterEach } from 'vitest';
import classifyErrorLevel, {
    defaultInfoErrorPatterns,
    defaultWarningErrorPatterns,
    resolveAppVersion,
    buildCrashlyticsAttributes,
} from './classify_error_level.js';

describe('classifyErrorLevel', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('classifies built-in info patterns as info', () => {
        for (const pattern of defaultInfoErrorPatterns) {
            expect(classifyErrorLevel(new Error(pattern))).toBe('info');
        }
    });

    it('classifies built-in warning patterns as warning', () => {
        for (const pattern of defaultWarningErrorPatterns) {
            expect(classifyErrorLevel(new Error(pattern))).toBe('warning');
        }
    });

    it('defaults unknown errors to error', () => {
        expect(classifyErrorLevel(new Error('Something completely unexpected'))).toBe('error');
    });

    it('lets a custom classifier override, skip (null), or fall back (undefined)', () => {
        const classifier = (err: unknown, defaultLevel: string) => {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.includes('ignore-me')) return null;
            if (msg.includes('fatal-me')) return 'fatal';
            if (msg.includes('downgrade')) return 'warning';
            expect(defaultLevel).toBe('info');
            return undefined;
        };

        expect(classifyErrorLevel(new Error('ignore-me'), { classifier })).toBeNull();
        expect(classifyErrorLevel(new Error('fatal-me'), { classifier })).toBe('fatal');
        expect(classifyErrorLevel(new Error('downgrade'), { classifier })).toBe('warning');
        expect(classifyErrorLevel(new Error('Failed to fetch'), { classifier })).toBe('info');
    });

    it('skips built-in defaults when useDefaults is false', () => {
        expect(classifyErrorLevel(new Error('Failed to fetch'), { useDefaults: false })).toBe('error');
        expect(
            classifyErrorLevel(new Error('Failed to fetch'), {
                useDefaults: false,
                classifier: (_err, defaultLevel) => defaultLevel,
            }),
        ).toBe('error');
    });

    it('resolves appVersion from explicit value or __VINEXT_BUILD_ID', () => {
        vi.stubEnv('__VINEXT_BUILD_ID', 'build-123');
        expect(resolveAppVersion('explicit-1')).toBe('explicit-1');
        expect(resolveAppVersion()).toBe('build-123');
        vi.stubEnv('__VINEXT_BUILD_ID', '');
        expect(resolveAppVersion()).toBeUndefined();
    });

    it('returns undefined from resolveAppVersion when process is unavailable', () => {
        const saved = globalThis.process;
        vi.stubGlobal('process', undefined);
        try {
            expect(resolveAppVersion()).toBeUndefined();
        } finally {
            vi.stubGlobal('process', saved);
        }
    });

    it('builds anonymized Crashlytics attributes with optional tag, data, appVersion, and custom attributes', () => {
        vi.stubEnv('__VINEXT_BUILD_ID', 'build-999');
        expect(buildCrashlyticsAttributes(new Error('Failed to fetch'))).toEqual({
            errorLevel: 'info',
            reason: 'info',
            origin: 'client',
            appVersion: 'build-999',
        });
        expect(
            buildCrashlyticsAttributes(new Error('boom'), {
                reason: 'custom-reason',
                origin: 'server',
                tagKey: 'Screen',
                tag: 'BondsPage',
                data: 'ticker=UA123',
                appVersion: '1.2.3',
                attributes: { retries: 2, cached: false },
            }),
        ).toEqual(expect.objectContaining({
            errorLevel: 'error',
            reason: 'custom-reason',
            origin: 'server',
            'session.id': expect.any(String),
            'app.installation.id': expect.stringMatching(/^server-/),
            appVersion: '1.2.3',
            Screen: 'BondsPage',
            Data: 'ticker=UA123',
            retries: 2,
            cached: false,
        }));
        expect(
            buildCrashlyticsAttributes(new Error('skip'), {
                classifier: () => null,
            }),
        ).toBeNull();

        const savedWindow = globalThis.window;
        vi.stubGlobal('window', undefined);
        try {
            expect(buildCrashlyticsAttributes(new Error('srv'))).toEqual(
                expect.objectContaining({
                    origin: 'server',
                    'session.id': expect.any(String),
                }),
            );
        } finally {
            vi.stubGlobal('window', savedWindow);
        }
    });
});
