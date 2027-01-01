import stringifyUnknown from './stringify_unknown.js';

export type ErrorLevel = 'info' | 'warning' | 'error' | 'fatal';

function matchesAny(message: string, patterns: readonly string[]): boolean {
    const lower = message.toLowerCase();
    return patterns.some((p) => lower.includes(p.toLowerCase()));
}

/**
 * Default patterns classified as `'info'` — transient network drops,
 * aborted navigations, offline SDK calls, and expected client noise.
 */
export const defaultInfoErrorPatterns: readonly string[] = [
    'Failed to fetch',
    'NetworkError when attempting to fetch resource',
    'Load failed',
    'installations/app-offline',
    'AbortError',
    'Failed to fetch RSC payload',
    'Error in input stream',
    'The connection to the page was unexpectedly closed',
    'AuthUserProvider: session sync failed',
    '[vinext] RSC prefetch setup error:',
    '[vinext] RSC navigation error:',
];

/**
 * Default patterns classified as `'warning'` — expected auth/rate-limit
 * conditions and recoverable browser quirks that are not application crashes.
 */
export const defaultWarningErrorPatterns: readonly string[] = [
    'auth/network-request-failed',
    'auth/too-many-requests',
    'auth/user-token-expired',
    'auth/invalid-user-token',
    'ResizeObserver loop',
    'ChunkLoadError',
];

/**
 * Custom error-level classifier.
 * - Return an `ErrorLevel` to override the level.
 * - Return `null` to skip reporting the error.
 * - Return `undefined` to fall back to `defaultLevel`.
 */
export type ErrorLevelClassifier = (
    error: unknown,
    defaultLevel: ErrorLevel,
) => ErrorLevel | null | undefined;

export interface ClassifyErrorLevelOptions {
    /** Custom classifier run on top of (or instead of) the built-in defaults. */
    classifier?: ErrorLevelClassifier;
    /** Whether to apply the built-in `info`/`warning` defaults. Defaults to `true`. */
    useDefaults?: boolean;
}

/**
 * Classifies an error into `'info' | 'warning' | 'error' | 'fatal'`, or
 * returns `null` if a custom classifier chose to skip reporting it.
 */
export default function classifyErrorLevel(
    error: unknown,
    options?: ClassifyErrorLevelOptions,
): ErrorLevel | null {
    const useDefaults = options?.useDefaults ?? true;
    let defaultLevel: ErrorLevel = 'error';

    if (useDefaults) {
        const message = stringifyUnknown(error, false);
        if (matchesAny(message, defaultInfoErrorPatterns)) {
            defaultLevel = 'info';
        } else if (matchesAny(message, defaultWarningErrorPatterns)) {
            defaultLevel = 'warning';
        }
    }

    if (options?.classifier) {
        const custom = options.classifier(error, defaultLevel);
        if (custom === null) return null;
        if (custom !== undefined) return custom;
    }

    return defaultLevel;
}

export type CrashlyticsAttributeValue = string | number | boolean;

export interface BuildCrashlyticsAttributesOptions extends ClassifyErrorLevelOptions {
    /** Overrides the `reason` attribute (defaults to the resolved `errorLevel`). */
    reason?: string;
    /** Optional tag key/value pair (matches the `FailureRepository` pattern). */
    tagKey?: string;
    tag?: string;
    /** Optional non-PII diagnostic payload string. */
    data?: string;
    /** Explicit app version (falls back to `process.env.__VINEXT_BUILD_ID`). */
    appVersion?: string;
    /** Origin runtime (auto-detected via `typeof window === 'undefined'`). */
    origin?: 'client' | 'server';
    /** Additional arbitrary custom attributes (must not contain user PII). */
    attributes?: Record<string, CrashlyticsAttributeValue>;
}

/**
 * Builds anonymized Crashlytics attributes (no user ID, email, cookies, or IP)
 * for `recordError(crashlytics, error, attrs)`. Returns `null` when a custom
 * classifier skips the error.
 */
export function buildCrashlyticsAttributes(
    error: unknown,
    options?: BuildCrashlyticsAttributesOptions,
): Record<string, CrashlyticsAttributeValue> | null {
    const errorLevel = classifyErrorLevel(error, options);
    if (errorLevel === null) return null;

    const appVersion = resolveAppVersion(options?.appVersion);
    const origin = options?.origin ?? (typeof window === 'undefined' ? 'server' : 'client');
    const attrs: Record<string, CrashlyticsAttributeValue> = {
        errorLevel,
        reason: options?.reason ?? errorLevel,
        origin,
    };
    if (origin === 'server') {
        const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        attrs['session.id'] = id;
        attrs['app.installation.id'] = `server-${id.replace(/-/g, '').slice(0, 15)}`;
    }
    if (appVersion) attrs.appVersion = appVersion;
    if (options?.tagKey && options?.tag !== undefined) attrs[options.tagKey] = options.tag;
    if (options?.data !== undefined) attrs.Data = options.data;
    if (options?.attributes) Object.assign(attrs, options.attributes);
    return attrs;
}

/**
 * Resolves the application version for error reporters such as Firebase
 * Crashlytics, falling back to `process.env.__VINEXT_BUILD_ID` on the server.
 */
export function resolveAppVersion(explicit?: string): string | undefined {
    if (explicit) return explicit;
    if (typeof process !== 'undefined') {
        const buildId = process.env.__VINEXT_BUILD_ID;
        if (buildId) return buildId;
    }
    return undefined;
}
