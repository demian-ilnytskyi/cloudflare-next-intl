# cloudflare-next-intl

Optimized internationalization (i18n) package specialized for Next.js App Router
and Cloudflare environment.

> **Note**: Core internationalization logic lives in [`cloudflare-next-intl-intl`](https://github.com/demian-ilnytskyi/cloudflare-next-intl/tree/main/packages/intl#readme), and Firebase Auth & App Check logic lives in [`cloudflare-next-intl-auth`](https://github.com/demian-ilnytskyi/cloudflare-next-intl/tree/main/packages/auth#readme). This umbrella package re-exports all primitives with full backward compatibility plus wires optional extensions.

## Features

- **Optimized for Cloudflare**: Designed to work seamlessly with Cloudflare
  Pages and Workers.
- **Server Components Support**: Full support for Next.js App Router and Server
  Components.
- **Fast and Efficient**: Low overhead and minimal bundle size.
- **Tree-shaking**: Properly architected for optimal tree-shaking.
- **Error handling**: shared, opt-in `console.error` override and
  `reportError`/`withErrorHandling` helpers, GDPR-aware (consent-gated).
- **Database**: optional Postgres/Drizzle data-access layer, reachable either
  directly (a connection string, e.g. from Cloudflare Hyperdrive) or through the
  Supabase Data API (project URL + anon key only), with request-scoped
  public/user contexts and RLS wiring in both modes.

## Installation

```bash
npm install cloudflare-next-intl
```

## Setup

This package resolves your routing config through the `@intl-config` module
alias, so setup has two required steps — both must be done for the package
to work.

### 1. Create your config file

```typescript
// src/i18n/intl_config.ts
import { setIntlConfig } from "cloudflare-next-intl/setIntlConfig";

export default setIntlConfig({
    locales: ["en", "de"],
    defaultLocale: "en",
    // ... other RoutingConfig fields (localePrefix, localeCookie, localeDetection)
});
```

### 2. Point `@intl-config` at it in `next.config`

Required for both webpack and Turbopack — omitting either breaks the build
mode that uses it. Path is relative to `next.config`.

```typescript
// next.config.ts
import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
    turbopack: {
        resolveAlias: {
            "@intl-config": "./src/i18n/intl_config.ts",
        },
    },
    webpack(config) {
        config.resolve.alias = {
            ...config.resolve.alias,
            "@intl-config": path.resolve(__dirname, "src/i18n/intl_config"),
        };
        return config;
    },
};

export default nextConfig;
```

If this alias is missing, any import from `cloudflare-next-intl` throws an
error naming the missing `@intl-config` alias at startup.

### 2b. Deploying to Cloudflare Workers: alias it in `wrangler.toml` too

`wrangler deploy`/`wrangler dev` bundle the Worker with their own esbuild
pass, separate from Next's webpack/Turbopack build — the `next.config`
alias above doesn't apply to it. Without this, `wrangler deploy` fails with
`Could not resolve "@intl-config"`. Path is relative to `wrangler.toml`.

```toml
# wrangler.toml
[alias]
"@intl-config" = "./src/i18n/intl_config.ts"
```

Put `[alias]` after all top-level scalar keys (`name`, `main`,
`compatibility_date`, `compatibility_flags`, etc.) and before any other
`[table]`/`[[array_of_tables]]` header — TOML assigns every key that follows
a table header to that table until the next header, so an `[alias]` placed
earlier silently swallows the keys meant for the top level.

**In a monorepo, give every Worker its own alias target — never point two
Workers' `[alias]` at the same shared config file.** Declaring `[alias]`
makes Wrangler eagerly resolve and bundle whatever it points to, even if
nothing in that Worker's own code imports `@intl-config`. If a second,
smaller Worker (e.g. a cron/background worker) points its alias at the main
app's config file, it inherits that file's whole import graph — every
package the main app's config touches (Firebase, a DB client, `zod`, etc.)
must then be a dependency of the small Worker too, or the build fails with
`Could not resolve "<package>"` for packages that Worker never actually
uses. Give it its own minimal file instead:

```typescript
// backend/src/i18n/intl_config.ts — deliberately minimal, not the main
// app's config: aliasing it there would drag in every dependency that
// config touches, even ones this Worker never imports.
import { setIntlConfig } from "cloudflare-next-intl";

export default setIntlConfig({
    locales: ["en"],
    defaultLocale: "en",
});
```

### 3. Wire up the middleware

```typescript
// src/middleware.ts
import intlMiddleware from "cloudflare-next-intl/middleware";

export const middleware = intlMiddleware;

export const config = {
    matcher: ["/((?!_next/static|_next/image|favicon.ico|generated).*)"],
};
```

Keep `generated` (the image optimizer's `outDir`) out of the matcher: `/_next/image` fetches optimized files through the request handler, and a locale redirect on `/generated/...` makes it answer 400.

## Usage

### Server Components

```tsx
import { getTranslations } from "cloudflare-next-intl/server";

export default async function Page() {
    const t = await getTranslations("Index");
    return <h1>{t("title")}</h1>;
}
```

`t(key)` always returns a `string`. For a message whose value is an array
or nested object (e.g. a list), use `t.raw(key)` to get it back as-is:

```tsx
const t = await getTranslations("Index");
const items = t.raw("items") as string[]; // messages.Index.items
```

### Client Components

```tsx
"use client";

import { LocaleLink } from "cloudflare-next-intl/client";

export function Navigation() {
    return (
        <LocaleLink href="/about">
            About Us
        </LocaleLink>
    );
}
```

`IntlProvider` sends the locale's messages to the client for `useTranslations`
in client components. By default, `clientMessages: "auto"` and `autoClientMessages`
Vite plugin are **enabled by default** with `{ onDynamic: "fallback", fallbackNamespaces: [] }`
to automatically scan and ship only the namespaces your client components use.

You can customize or disable either side:
- Set `clientMessages: false` (server-only messages), `true` (all messages), or `["Auth", "Common", "Categories*"]` in intl config.
- In `vite.config.ts`, pass `autoClientMessages: false` to disable scanning, or customize options:

```ts
// vite.config.ts (optional customization — enabled by default)
cloudflareNextIntl({
    autoClientMessages: { fallbackNamespaces: ["Common"], packages: ["@my/ui"] }
})
```

> UI library packages can declare `"i18n": { "namespaces": ["Buttons"] }` in `package.json` for automatic inclusion.

### Locale-aware links (non-locale-switching)

Use `Link` (server-safe, from `./Link`) for normal navigation that should
stay on the current locale — it prepends the locale segment for you:

```tsx
import Link from "cloudflare-next-intl/Link";

<Link href="/about">About</Link> // -> "/about" or "/de/about"
```

`LocaleLink` (client-only) is for explicitly switching locale, e.g. a
language switcher — see the Client Components example above.

When the visitor taps `LocaleLink`, it saves the new locale and refreshes the
cached locale redirects that still lead to the old one, so a redirect cached by
the browser (`Cache-Control: max-age`) cannot send the visitor back to the
previous language. All other cached pages stay in the cache. This needs
`IntlHelperScript` in the layout: it remembers which addresses were redirected.

### Reading the current locale

```tsx
// Server Components
import { getLocale } from "cloudflare-next-intl/server";
const locale = await getLocale();
```

### Geo & Timezone Resolution (Vinext & Cloudflare)

`cloudflare-next-intl` provides built-in country and timezone resolution methods that work seamlessly in Server Components, Server Actions, Route Handlers, and Middleware under Vinext and OpenNext:

```tsx
import { getCountry, getTimezone } from "cloudflare-next-intl/server";
// Or: import { getCountry, getTimezone } from "cloudflare-next-intl/geo";

export default async function Page() {
    const country = await getCountry(); // e.g. "US", "DE", "UA"
    const timezone = await getTimezone(undefined, "UTC"); // e.g. "America/New_York", "Europe/Kyiv"

    return <p>Visitor Country: {country}, Timezone: {timezone}</p>;
}
```

In middleware or custom handlers, you can pass the `request` or `headers` directly:

```typescript
import { getCountry, getTimezone } from "cloudflare-next-intl/server";

export function customHandler(request: NextRequest) {
    const country = getCountry(request);
    const timezone = getTimezone(request, "UTC");
}
```

`intlMiddleware` automatically forwards `x-cf-country` and `x-cf-timezone` headers from `request.cf` so they are immediately available downstream via `next/headers`.

Header names default to `['x-cf-country', 'cf-ipcountry']` and `['x-cf-timezone', 'cf-timezone']`. You can customize them globally in `setIntlConfig({ generate: { countryHeaderNames: [...], timezoneHeaderNames: [...] } })` or per call via `getCountry(input, generate, headerNames)` / `getTimezone(input, fallback, generate, headerNames)`.

### Vinext Runtime Configuration

When deploying under [Vinext](https://github.com/cloudflare/vinext) with `cloudflare:workers`, you can pass your `env` and execution context (`ctx`) directly in `setIntlConfig`:

```typescript
// src/i18n/intl_config.ts
import { setIntlConfig } from "cloudflare-next-intl/setIntlConfig";
import { env } from "cloudflare:workers";
import { getRequestExecutionContext } from "vinext/shims/request-context";

export default setIntlConfig({
    locales: ["en", "de"],
    defaultLocale: "en",
    generate: {
        env,
        ctx: () => getRequestExecutionContext() ?? undefined,
    },
});
```

#### Vite Plugin for Vinext & Cloudflare Workers (`cloudflare-next-intl/vite`)

When using **Vinext** (Vite + Next.js App Router for Cloudflare Workers), add `cloudflareNextIntl()` to `vite.config.ts`. It is **required** for Vinext projects to resolve translations, bundle locale files, stub Node.js dependencies, and emit the build asset:

```typescript
// vite.config.ts
import { defineConfig } from "vite";
import { cloudflareNextIntl } from "cloudflare-next-intl/vite";

export default defineConfig({
    plugins: [
        cloudflareNextIntl(), // All plugins enabled by default
    ],
});
```

##### What `cloudflareNextIntl()` Does
1. **Auto Dynamic Pages for SSG (`autoDynamicPages`)**: Automatically scans your Next.js/Vinext App Router pages during Vite configuration (`configResolved`) and inserts `export const dynamic = "force-static"` for all static pages that do not access dynamic APIs, or `export const dynamic = "force-dynamic"` for pages that do. This ensures Vinext builds all public marketing and static pages into SSG HTML automatically without extra build scripts or manually writing `export const dynamic`.

   The scan (`checkDynamicPages`, also usable standalone from `cloudflare-next-intl/checkDynamicPages`) is a text heuristic, not a real parser, so it's deliberately conservative and follows a page's own local (relative/`@/`-alias) imports transitively — cycle-safe, capped at 300 files — so a signal several files away (a component's repository calling `cookies()`) still marks the page dynamic, not just literal text in the page file itself. A locally-imported file that opens with a `"use server"` directive is never opened by the scan (its exports are Server Actions, invoked only on explicit call — never merely by being imported), the same treatment a bare npm-package import already gets. Recognized signals: `cookies()`, `headers()`, `searchParams`, `unstable_noStore()`, `connection()`, `cache: "no-store"`, `next: { revalidate: 0 }`, and this package's own `getAuthUser()`/`useAuthUser()`/`withUserDb()` (each of which reads `cookies()` internally) — except a `useAuthUser()` call in a file that opens with `"use client"`, which is this package's client-side hook (a different export under the same name) and contributes no signal. Set `resolveImports: false` on `checkDynamicPages` to restore the original single-file-only scan, or pass `aliases` to override the default `@/` → `<appDir>/..` mapping.

   Being text-only and transitive, it can over-flag: any local file the page reaches — however many imports away — that merely *calls* a recognized signal counts, even along a branch that never runs in production (a `Config.isDev`-gated `fetch(..., { cache: "no-store" })`) or one that's optional/best-effort (a `try`/`catch`-wrapped `getAuthUser()` used only to tag a log line). It cannot see that a call is conditional or swallowed. For a page whose only reason for being flagged is that kind of optional read — attaching "whoever's signed in, if anyone" to an error report, analytics event, or log line — switch that read to `resolveOptionalAuthUser()` (`cloudflare-next-intl/resolveOptionalAuthUser`, see Firebase Auth below): it wraps `getAuthUser()` the same way but, being an npm-package import, is a boundary the scan doesn't open, so it contributes no signal. If that read lives in a shared `onError` sink used by many pages at once, `resolveErrorReportingUser(useAuthUser?)` (same subpath) is the more precise fix: it's off (`{ user: null }`, no `getAuthUser()` call) by default, and only a `reportError({ ..., useAuthUser: true })` call site that actually wants the user on that report opts in per-call — instead of every page reaching that sink getting flagged.
2. **Auto Locale Params for Static Pages (`autoLocaleParams`)**: Automatically scans `page`/`layout`/`loading` files under a `[locale]`-scoped route during `configResolved` and inserts the `locale` param from `params` plus a `setLocale(locale)` call wherever `getTranslations()`/`useTranslations()` is used without one — the common cause of a page reading `NEXT_LOCALE` from cookies (and so implicitly becoming request-dependent) even though it never calls `cookies()` itself. Runs before `autoDynamicPages` so a page fixed this way no longer trips the cookie-derived-locale signal below. The scan (`checkLocaleParams`, also usable standalone from `cloudflare-next-intl/checkLocaleParams`, or via the `cfni-check-locale-params` CLI bin) is a text heuristic like `checkDynamicPages`; pass `mode: "report"` to only log without editing files, or `skip`/`overrides`/`localeParam` to fine-tune per-file.
4. **Build-Time Image Optimizer (`imageOptimizer`)**: Automatically scans your image directories (`public/images`, `public/icons`, or auto-discovered subdirectories under `public/`), downscales oversized assets, produces sibling formats (`webp` by default; also supports `avif`, `png`, `jpeg`, `gif`, `tiff`, `heif`, `jp2`, `jxl`), generates 8px `.blur.webp` thumbnails with Next.js-matching SVG Gaussian blur placeholders, and provides transparent `<Image placeholder="blur" />` shimming via virtual modules. Automatically prunes unoptimized original images from final build output (`pruneOriginalsFromBuild: true` by default) when replaced by optimized assets, while preserving images used in unoptimized contexts (raw `<img>`, CSS, schema). Automatically removes unreferenced assets and hashed copies from build outputs like `_next/static/media` (`pruneUnusedFromBuild: true` by default). Also rewrites Next.js metadata image URLs (`openGraph`, `twitter`, `icons`) to point to optimized assets (`optimizeMetadata: true` by default). When more than one format is generated for an image, the shim renders a `<picture>` with one `<source>` per format — ordered exactly as configured — so the browser picks the best format it supports, with the original untouched file as an `onError` fallback if a generated asset fails to load. When the same image is used at different widths across the codebase, each size gets its own generated variant, and each `<Image>` usage automatically resolves to the closest matching size. Remote, `data:` and `blob:` srcs (e.g. upload previews) are never matched against the manifest and pass through untouched. An auto-detected image loader is applied on the client, so `<Image>` stays safe in Server Components; a loader that throws falls back to the original `src`. Runs on production build only by default (`dev: false`) — downscaling/format conversion is a build concern, and re-scanning on every dev server start slows cold starts for no dev-time benefit; the shim degrades cleanly with no manifest (plain, unoptimized `next/image` rendering, no blur placeholder). Pass `dev: true` to also run it in dev and preview real optimized output/blur. For Cloudflare Image Transformations, `cloudflare-next-intl/image-loader` exports `createCloudflareImageLoader({ minWidth: 160 })` to use as the default export of your `images.loaderFile` (`minWidth` is the smallest width requested, default 160; the original `src` is returned in development or when `NEXT_PUBLIC_LOCAL` is set).
5. **Locale File Bundling & Resolution (`localeFiles`)**: Resolves `@locale-file/*` to your `./messages` directory and transforms dynamic imports into `import.meta.glob('/messages/*.json', { eager: true })` for lightning-fast locale loading on Cloudflare Workers.
6. **User-Agent Stub (`userAgentStub`)**: Prevents Next.js `user-agent` from importing `node:fs` during workerd runtime execution (which otherwise causes runtime 404 / 500 crashes in Workers proxy/middleware).
7. **Cloudflare Workers Client Stub (`cfWorkersClientStub`)**: Stubs `cloudflare:workers` in client builds so shared modules can be referenced without client bundling errors.
8. **Build ID Asset Emission (`buildIdAsset`)**: Emits the `BUILD_ID` static asset in the client build directory using Vite's `buildApp` hook (`order: "post"`). Resolves the ID from `process.env.__VINEXT_SHARED_BUILD_ID` or `process.env.__VINEXT_BUILD_ID`, falling back to reading `<serverOutDir>/BUILD_ID` (from `builder.environments.rsc`, `builder.environments.ssr`, or `dist/server/BUILD_ID`). If no ID is found, it generates a fallback timestamp ID and logs a warning, ensuring client output never misses `BUILD_ID`.
9. **Vinext Route Wiring & Optimistic Prefetch Fix (`vinextRouteWiringFix`)**: ⚠️ Monkey-patches Vinext's compiled runtime on disk (`node_modules/vinext/dist/**`) — **on by default** since 0.9.51 via `experimentalRouteLoadingFixes` (also defaulting to on). Fixes route wiring (a route-specific `loading.tsx` losing to an ancestor/root skeleton), route matching and optimistic (client-side) routing for leading `:locale` segments, prefetch learning (an in-flight prefetch losing the race so the previous page stays on screen), and a `refresh()` navigation cancelling an in-flight page-to-page navigation because both share the same counter. Every sub-patch is regex-based against vinext's exact compiled shape and checks that the vinext-internal identifiers it relies on (`makeThenableParams`, `trieMatch`, `getPrefetchCache`, …) are still present before touching a file — a future vinext release that renames or removes one is left unpatched (with a console warning) rather than being patched into a broken half-state. Set `experimentalRouteLoadingFixes: false` (or `vinextRouteWiringFix: false`) to opt out entirely; see **Plugin Options** below for the individual sub-patch flags (`routeWiring`, `routeMatching`, `optimisticRouting`, `prefetchLearning`, `suspenseProbe`, `renderDependency`, `optimisticLearningTimeout`, `pageInvokerSuspensionRelease`, `refreshDeferral`, `unblockRenderDependencies`, `unblockPageElementDependencies`).
10. **Layout DB Query Check (`layoutQueriesCheck`)**: Scans each `layout.tsx`/`layout.ts` and its reachable server-component import tree (also usable standalone from `cloudflare-next-intl/checkLayoutQueries`, or via the `cfni-check-layout-queries` CLI bin) for blocking `withUserDb()` / `withPublicDb()` calls. A layout re-renders on every route transition within its group, so a DB query anywhere in that tree blocks every page switch under it — the scan stops at Client Components (`'use client'`), which don't block server layout streaming. Prints a visible terminal warning with concrete fixes (move to a Client Component, wrap in `unstable_cache`, or move the query out of the shared layout into the page) by default; pass `{ strict: true }` to fail the build instead, or `false` to disable.
12. **Firebase Auth Config Check (`firebaseAuthCheck`)**: Statically validates the `firebaseAuth` block of your `@intl-config` file on both `vite dev` and `vite build` (also usable standalone from `cloudflare-next-intl/checkFirebaseAuthConfig`). Errors on the fields nothing works without (`apiKey`, `authDomain`, `projectId`, `appId`, `redirectAuthPath`, `homePath`); warns when `appCheck` is present but server-side App Check minting can't run — `clientEmail`/`appId` plus **one** of `privateKey` or the full `oauthClientId`/`oauthClientSecret`/`oauthRefreshToken` triple — the misconfiguration whose only other symptom is a signed-in user rendering as signed-out on a cold navigation. Env-var-backed fields are resolved against `.env*` (Vite `loadEnv`, empty prefix) + `process.env`, so an unset `FIREBASE_SERVICE_ACCOUNT_*` secret is caught before deploy. Deliberately conservative: a value it can't evaluate (a call, an imported constant, a `??` fallback) counts as present. Prints a warning by default; pass `{ strict: true }` to fail the build, `false` to disable, or `appCheck.reportMissingServerCredentials: false` in your config to silence just the App Check warnings. No-op when there is no `firebaseAuth` block.
11. **Lucide & Next.js Specifier Optimizer (`lucideOptimizer`)**: Auto-detects `lucide-react` in project dependencies, rewrites named imports to direct deep icon paths (`lucide-react/dist/esm/icons/<icon>.mjs`) to avoid browser socket exhaustion (`ERR_INSUFFICIENT_RESOURCES`), and normalizes Next.js `.js` specifiers (`next/dynamic.js` -> `next/dynamic`) to prevent mid-session Vite re-optimization and React dispatcher splitting.

##### Plugin Options
All features are enabled by default, and can be individually configured or toggled off:

```typescript
import { defineConfig } from "vite";
import { cloudflareNextIntl } from "cloudflare-next-intl/vite";

export default defineConfig({
    plugins: [
        cloudflareNextIntl({
            imageOptimizer: {                     // Image optimizer configuration (or `false` to disable)
                dev: false,                        // Also run the scan on dev server start, not just production build (default: false)
                maxWidth: 1920,                   // Downscale max width limit (default: 1920, or `false`)
                formats: ["avif", "webp"],        // Target sibling formats, in browser-preference order (default: ["webp"], or `false`).
                                                   // Also supports: "png", "jpeg", "gif", "tiff", "heif", "jp2", "jxl"
                quality: 80,                      // Compression quality (default: 80)
                effort: 4,                        // Encoder effort 0-9 for avif/webp/png/heif/jxl (default: sharp's own default per format)
                concurrency: 4,                   // Images processed in parallel (default: cpu count, clamped to 1-8)
                blur: { quality: 70, stdDeviation: 20 }, // Next.js blur placeholder options (or `false`)
                overrides: {                      // Per-image overrides keyed by public src path (wins over scanned <Image> props)
                    "/images/hero.png": { maxWidth: false, formats: ["webp"], blur: { quality: 80 } },
                },
                optimizeMetadata: true,           // Optimize images in Next.js metadata (OG, twitter, icons) & rewrite URLs (default: true)
                pruneOriginalsFromBuild: true,    // Prune unoptimized originals from build output when replaced (default: true)
                pruneUnusedFromBuild: true,       // Prune images in `dirs` nothing references from build output, skip optimizing them (default: true)
                autoImageLoader: true,            // Auto-detect custom image loader for standalone imageOptimizer usages (default: true, or false/options)
            },
            autoImageLoader: true,                // Auto-detect custom image loader (from next.config.* loaderFile or image-loader.ts; default: true, or options object)
            autoClientMessages: true,             // Auto-scan client useTranslations calls to trim client payload (default: true, or options object)
            autoLocaleParams: {                   // Auto-insert locale params/setLocale (or `false` to disable)
                mode: "fix",                       // "fix" | "report" | "off" (default: "fix")
                localeParam: "locale",             // Route param name to read (default: "locale")
                skip: ["src/app/[locale]/(marketing)/**"], // Glob(s) to exclude from the scan
            },
            layoutQueriesCheck: {                  // Flag blocking DB queries in the layout tree (or `false` to disable)
                strict: false,                     // Fail the build on violations instead of just warning (default: false)
                runOnDev: true,                    // Also run on `vite dev`, not just build (default: true)
            },
            firebaseAuthCheck: {                   // Validate the `firebaseAuth` config block (or `false` to disable)
                strict: false,                     // Fail the build on missing required fields instead of warning (default: false)
                runOnDev: true,                    // Also run on `vite dev`, not just build (default: true)
            },
            messagesDir: "./messages",            // Path to locale JSON files (default: './messages')
            intlConfigPath: "./src/l18n/intl_config.ts", // Path to intl config (auto-detected if omitted)
            buildIdAsset: true,                   // Emit BUILD_ID asset (or custom string filename, default: true)
            localeFiles: true,                    // Enable @locale-file & glob bundling (default: true)
            userAgentStub: true,                  // Enable regex-based user-agent stub (default: true)
            cfWorkersClientStub: true,            // Enable client cloudflare:workers stub (default: true)
            vinextRouteWiringFix: {                // ⚠️ DANGER: Monkey-patches vinext on disk (default: follows experimentalRouteLoadingFixes, i.e. true; or options object)
                routeWiring: true,                  // Route-specific loading.tsx wins over ancestor/root skeletons (default: true)
                routeMatching: true,                // Leading `:locale` segment tried against active locale first (default: true)
                optimisticRouting: true,            // Same fix client-side for optimistic (instant) navigation (default: true)
                prefetchLearning: true,             // Wait for an in-flight prefetch of the nav target instead of giving up (default: true)
                optimisticLearningTimeout: true,    // Lower the fixed safety-cap on that wait; pass a number for a custom ms cap (default: true → 200ms)
                suspenseProbe: true,                // Respect <Suspense> boundaries when probing for async page dependencies (default: true)
                renderDependency: true,             // Release a render dependency when its component suspends (default: true)
                pageInvokerSuspensionRelease: true, // Same release, unconditionally, for the page component's own barrier (default: true)
                refreshDeferral: true,              // Defer a refresh() navigation while a normal navigation is in flight (default: true)
                unblockRenderDependencies: true,    // Strip layout/template/slot/route dependency ordering (default: true)
                unblockPageElementDependencies: false, // Also strip it from the PAGE element itself (default: false — see warning below)
            },
            experimentalRouteLoadingFixes: true,  // ⚠️ DANGER: Unified switch enabling both vinextRouteWiringFix and SSG on loading.* (default: true)
            autoWorkerRoutes: false,              // Fill assets.run_worker_first in the generated wrangler.json (default: false, or options object)
            vinextFastStaticHit: false,           // Serve cached static pages from KV before the page's modules load (default: false)
            staticNotFound: false,                // Answer unknown paths with a 404 page saved at build time (default: false)
            vinextStartupWarmup: false,           // Run that path while the Worker starts; needs vinextFastStaticHit (default: false, or options object)
            lucideOptimizer: true,                // Auto-optimize lucide-react deep imports and normalize next/*.js (default: true, or options object)
        }),
    ],
});
```

> **Note:** `unblockPageElementDependencies: true` was measured, in a real app, to make page-to-page navigation noticeably slower rather than faster — it strips ordering vinext's own page-element wiring relies on. Leave it off unless you've verified otherwise for your app.

##### Automatic `run_worker_first` (`autoWorkerRoutes`)

With `not_found_handling = "404-page"` (or `"single-page-application"`), Cloudflare answers 404 for every page that has no file, unless `run_worker_first` lists it. `autoWorkerRoutes: true` (off by default) builds that list on every `vite build` and writes it to the generated `dist/server/wrangler.json`. Your own wrangler config is never changed.

- To the Worker: pages without an `.html` file, route handlers, metadata routes (`sitemap.ts`, `robots.ts`, ...), `redirects`/`rewrites` sources, and `/_next/image`.
- Not to the Worker: pages published as `.html`, files (also inside a wildcard route such as `/admin/*`), and paths in `_redirects`. For a route with params, `export const dynamicParams = false` keeps unknown paths away from the Worker too, once all its prerendered pages are published.
- Nothing changes when `not_found_handling` is `"none"` or not set (the Worker already gets every path without a file), or when your wrangler config sets `run_worker_first` itself.

If a script adds files after `vite build`, call this at its end:

```js
import { applyWorkerRoutes } from "cloudflare-next-intl/vite";

applyWorkerRoutes();
```

Paths that only your middleware knows go into `autoWorkerRoutes: { include: ["/go/*"] }`. The build fails when the list does not fit Cloudflare's limits (100 rules, 100 characters each). `basePath` is not supported: the build prints a warning and leaves the config as it is.

With `"404-page"` Cloudflare also answers missing files under `/_next/static/` with your 404 page and with the `Cache-Control` that `_headers` sets for that folder. If that is `immutable`, a browser can keep the 404 of a chunk it asked for in the middle of a deploy. `staticNotFound` below does not have this problem.

##### Ready 404 page (`staticNotFound`)

`staticNotFound: true` (off by default) renders your 404 page once at the end of `vite build` and saves it as `404.html` in the published files. The Worker then answers unknown paths with that file instead of rendering the page for every request.

- Middleware, `redirects`, `rewrites` and response headers work as before. No wrangler setting is needed; the assets binding must be called `ASSETS`.
- Every locale from `messages/*.json` gets its own page, `<locale>/404.html`, made from `[locale]/not-found`. `404.html` is used for the rest. Do not use it if your 404 page shows data that depends on the visitor or changes between deploys.
- Your own `public/404.html` is used for every locale when it exists.
- A route with `export const dynamicParams = false` uses the saved page too when its params are not in `generateStaticParams`, unless it has a `not-found` file of its own below `[locale]`.
- `notFound()` called inside a page is still rendered by that page, which costs as much CPU as a new page. When the address alone tells that there is no page, answer it in the middleware: ``intlMiddleware(request, { middlewareHandler: async (locale) => isMissing(request) ? NextResponse.rewrite(new URL(`/${locale}/404`, request.url)) : undefined })``.
- If the page cannot be rendered at build time, or vinext changed, the build prints a warning and the Worker renders the page as before.

##### Lower CPU for cached pages on Workers (`vinextFastStaticHit`, `vinextStartupWarmup`)

Both are **off by default** and need vinext's `kvDataAdapter`:

```ts
cloudflareNextIntl({
    vinextFastStaticHit: true,
    vinextStartupWarmup: { paths: ["/"], kvBinding: "VINEXT_KV_CACHE" }, // or `true` for these defaults
})
```

- `vinextFastStaticHit` answers a cached page from KV before vinext loads that page's modules. Middleware still runs first. A query string such as `?utm_source=…` gets the same cached page, unless vinext cannot prove that the page ignores the query. Draft mode, Server Actions, and stale or revalidated pages keep vinext's normal path.
- `vinextStartupWarmup` runs the same path against an in-memory page while the Worker starts, so the first request on a cold isolate is cheaper. `paths` must be static pages that answer 200 without a redirect.
- Neither lowers the cost of rendering a page that is not in the cache yet.
- **Upgrading vinext:** the fix is applied only to verified releases (vinext 1.3.0 with `@vinext/cloudflare` 1.2.0). With any other cache code the build prints a warning and vinext runs unpatched.
- The warm-up runs your middleware outside a request, where Workers forbid `fetch()`, timers and random values. With an `instrumentation` file the app's modules are loaded during the warm-up too, so run the built Worker locally once before you deploy. It is skipped when that file has a `register` function. If it fails, the first request logs a warning and is served normally. Do not enable it if your middleware caches a failed initialisation in module scope.

Individual standalone plugins are also exported if you only need a specific feature:
`imageOptimizerPlugin` (or `imageOptimizer`), `autoImageLoaderPlugin`, `autoClientMessagesPlugin`, `autoLocaleParamsPlugin`, `layoutQueriesPlugin` (or `layoutQueriesCheck`), `firebaseAuthCheckPlugin` (or `firebaseAuthCheck`), `buildIdAsset`, `localeFilePlugin`, `userAgentStubPlugin`, `cfWorkersClientStubPlugin`, `vinextRouteWiringFixPlugin`, `autoWorkerRoutesPlugin`, `staticNotFoundPlugin`, `vinextFastStaticHitPlugin`, `vinextStartupWarmupPlugin`, `lucideOptimizerPlugin`.

##### Per-Image Optimizer Settings

Instead of (or in addition to) the centralized `overrides` config, settings can be set directly as props on individual `<Image>` usages. The build scans your JSX for these props and applies them per image — a matching `overrides` entry for the same `src` still wins if both are set:

```tsx
import { Image } from "cloudflare-next-intl/image";

<Image src="/images/hero.png" formats={["avif", "webp"]} quality={95} blur={{ size: 16, quality: 90 }} />
<Image src="/images/icon.svg" formats={false} blur={false} maxWidth={false} />
```

Supported props: `formats` (array or `false`), `maxWidth` (number or `false`), `quality` (number), `blur` (`true`, `false`, or `{ size, quality, stdDeviation }`). `effort` is not scanned from JSX props — set it via the centralized `overrides` config or the global option.

##### Multi-Size Variants (Responsive Images)

Every `<Image>` usage's own `width` prop is also scanned. If the same `src` is used at different widths across the codebase — a thumbnail and a hero, say — each distinct width gets its own generated variant instead of the sizes overwriting one another:

```tsx
// components/Thumbnail.tsx
<Image src="/images/hero.png" width={200} height={150} alt="thumbnail" />

// components/Hero.tsx
<Image src="/images/hero.png" width={1200} height={900} alt="hero" />
```

This produces two sets of generated files (`hero.webp` at the default/full-resolution size and `hero-200w.webp` for the thumbnail), and each `<Image>` call automatically resolves to the closest generated size that is at least as large as its own `width` prop — no manual `srcset` configuration needed. A width larger than any generated variant falls back to the largest one available (never upscales). This is additive to `maxWidth`/`overrides`: an explicit `maxWidth` (via prop or `overrides`) still controls the *default* variant's size, while `width` usages add extra sizes alongside it.

##### Browser Format Negotiation

When an image's `formats` list has more than one entry, the generated `<source>` tags follow that exact order, so the browser always picks the first format in the list it can decode — no client-side JavaScript is involved:

```tsx
<Image src="/images/hero.png" formats={["avif", "webp"]} />
```

renders as:

```html
<picture>
  <source type="image/avif" srcset="/generated/images/hero.avif" />
  <source type="image/webp" srcset="/generated/images/hero.webp" />
  <img src="/generated/images/hero.avif" ... />
</picture>
```

If the primary generated asset fails to load at runtime (e.g. a missing/corrupted build output), the `<img>` falls back to the original, unprocessed source file automatically via `onError`.

```tsx
// Client Components ("use client")
import { useLocale } from "cloudflare-next-intl/use";
const locale = useLocale();
```

`useTranslations`/`useLocale` from `cloudflare-next-intl/use` also work
inside Server Components without `await` (backed by React's `use()`), as
long as they're rendered under `IntlProvider`.

### CPU test (`cfni-cpu-test`)

Workers Free allows 10 ms of CPU time per request. Run in the project folder:

```bash
npx cfni-cpu-test
```

It needs no deploy and no Cloudflare login. It builds the project with `npm run build`, starts the build in local `workerd` with empty storage, tests all paths (the pages from `/sitemap.xml`, the routes of the build and wrong addresses), and prints one line with the result (GOOD or BAD), a list of what to improve (for example SSR pages that can be SSG, or options of this package that are off), and a table with one row for every route: its type (`STATIC`, `SSG`, `SSR`, `API`, `REDIRECT`, `404`), the usual and the slowest visits, how many are over 10 ms, and a visit when the page is not cached (the first one, or after its cache time ended; from the time in a running Worker copy to the time in a new one). The times are estimated for Cloudflare.

| Option | Default | Meaning |
| --- | --- | --- |
| `--config` | `dist/server/wrangler.json` | Built Worker config (JSON) |
| `--no-build` | off | Do not build, test the build that is already there |
| `--requests` | `1000` | Number of requests to every page; a smaller number is faster and less exact |
| `--pages` | all | Most pages to test, for a faster run |
| `--path` | all paths | Page to test, can be repeated; `@` becomes random text |
| `--restarts` | `3` | How many new Worker copies to start; `0` skips them and the first visits |
| `--max-over` | `1` | Exit with `1` when more than this percent of the visits, without the first ones, is over 10 ms |
| `--markdown` | off | Also save the report as a markdown file, with a list of every page, for example `--markdown=reports/cpu.md` |
| `--url`, `--worker` | off | Also send the requests to the deployed site (not to pages sent as ready files) and read their real CPU time from `wrangler tail` |
| `--profile` | default | Wrangler profile passed to `wrangler tail` when using `--url` and `--worker` |

How the estimate works: the V8 profiler measures every request, and a small reference task runs in the same Worker between the requests, which evens out the speed of the computer. Disturbed requests are sent again. Between the groups it reads how busy other programs keep the fast processor cores and corrects for that; when it is more than half, the command warns that the numbers are less exact. Code, garbage collection and waiting for storage are converted to Cloudflare time apart, and the result is spread the way the servers of Cloudflare differ.

A request that is the first one for its page in a new Worker copy costs more, so the table counts 20% of the requests as such.

The conversion was fitted on one site and then checked on seven sets of pages of three sites against 8289 real requests (averages of two local runs):

| Pages | Estimated average | Real average | Estimated over 10 ms | Real over 10 ms |
| --- | --- | --- | --- | --- |
| Site 1, blog, login, 404 | 3.1 ms | 3.1 ms | 0.57% | 0.31% |
| Site 1, routes and `.rsc` | 2.8 ms | 2.9 ms | 0.51% | 0.49% |
| Site 1, other pages, one of them heavy | 4.5 ms | 4.5 ms | 5.28% | 6.82% |
| Site 2, main pages | 2.7 ms | 2.3 ms | 0.15% | 0.18% |
| Site 2, other pages | 2.7 ms | 3.1 ms | 0.27% | 0.39% |
| Site 3, main pages | 2.6 ms | 2.7 ms | 0.13% | 0.10% |
| Site 3, other pages | 2.5 ms | 2.7 ms | 0.32% | 0.13% |

A last check with the finished conversion used fifteen addresses that were never measured before (1732 real requests): 5.7 ms estimated and 5.3 ms real on site 1, 2.5 and 2.9 ms on site 2, 2.6 and 3.4 ms on site 3.

Limits:

- The average of a single page was off by 11% on average and by up to 38%. Its percent over 10 ms is only a rough number: one slow request changes it. Cloudflare itself is not steady: without any deploy, the real average of one page went from 2.2 to 4.2 ms within minutes, with 3.6 ms estimated.
- Every page is measured in a running copy, but only the heaviest page of a route is measured in a new copy. The other pages of that route, in all languages, show its number.
- The first visit of a page is a range, not one number, and real first visits differ a lot: the slowest renders of a page took from 57 to 223 ms, with 47 to 175 ms estimated for a new copy. On site 2, which was not used for this part of the fit, the first renders of three pages took 140, 124 and 106 ms, with 142, 160 and 134 ms estimated.
- The share of new Worker copies depends on the traffic. A site with few visitors has more of them than 20%, so it is slower than the table says.
- Pages that need a database or API that is not reachable locally are skipped or measured without its data. For Hyperdrive set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>`.
- The conversion was fitted on an Apple M-series computer. Other processors can shift it.
- `wrangler tail` returns only a random part of the requests, so it can miss rare slow ones.
- `--url` sends the same number of visits to the real site: 37 pages with 1000 visits are 37,000 requests, 37% of the 100,000 that Workers Free allows a day for the whole account. The command prints a warning with the numbers of your site. Use `--requests=100` or `--path` to send less.
- Run one local test at a time on a quiet machine; parallel runs skew CPU and slowdown measurements.
- For fast iteration use `--requests=50` or `--pages=20`; run the full `--requests=1000` before shipping.
- Query strings and `.rsc` client-navigation requests are not in the default list; pass `--path=/page.rsc` or `--path="/page?q=1"` when checking those paths.
- Background `ctx.waitUntil` work (including stale ISR revalidation) counts toward Cloudflare Worker CPU time; if a route triggers heavy `waitUntil` work, verify it directly.

### Root layout wiring

```tsx
import { IntlProvider, IntlHelperScript, getLocaleStaticParams } from "cloudflare-next-intl/server";

export const generateStaticParams = getLocaleStaticParams;

export default async function RootLayout({ children, params }) {
    const { locale } = await params;
    return (
        <html lang={locale}>
            <head>
                <IntlHelperScript locale={locale} />
            </head>
            <body>
                <IntlProvider language={locale}>{children}</IntlProvider>
            </body>
        </html>
    );
}
```

### Static export (`output: 'export'`) support

The regular `IntlProvider` (`cloudflare-next-intl/serverProvider`, re-exported
from the root) always has a code path to the firebase-auth client provider,
which imports a `"use server"` file (`clear_session_action`) for clearing
the session cookie on logout. Next.js registers a `"use server"` file into
the server-actions build the moment **any** `import()` in the compiled
module graph points to it — a runtime `if (config.firebaseAuth)` guard does
not remove the import *statement*, only skips executing it, so the file is
still registered even on apps that never configure `firebaseAuth`.
`output: 'export'` builds fail outright the instant any server action is
registered anywhere in the app, so this affects every app doing a static
export, not just ones using auth.

If your app is built with `output: 'export'` and does **not** configure
`firebaseAuth`, use `cloudflare-next-intl/serverProviderStatic` instead —
same signature (minus `staticSafe`, which only exists to control firebase
auth's server-side resolution), same locale/messages/cookie-consent
behavior, but its client provider has zero import anywhere pointing at the
firebase-auth client code, so there is nothing for Next's scanner to find:

```tsx
import { IntlProvider } from "cloudflare-next-intl/serverProviderStatic";
```

It throws at render time if `firebaseAuth` is configured — that combination
isn't supported by this variant; use the regular `serverProvider` for apps
that need Firebase Auth (which in turn means you can't statically export
those routes, per the constraint above).

If your app imports the regular `IntlProvider` from the package root and
can't change that import site (e.g. it's inside another package, or you
don't want to special-case your own source per build target), redirect it
at the bundler level instead — alias the **resolved absolute file path**
(not the package specifier) for both `server_provider.js` and
`client_provider.js` to their `_static` counterparts, only when building
for static export:

```ts
// next.config.ts
webpack(config) {
    if (process.env.STATIC_EXPORT === "true") {
        // realpath, not the raw node_modules path — webpack resolves
        // symlinks (e.g. `npm link`) to their real target before matching
        // aliases, so an alias keyed on the symlink path would never match.
        const root = fs.realpathSync(path.resolve(__dirname, "node_modules/cloudflare-next-intl"));
        config.resolve.alias[path.join(root, "dist/src/server/components/server_provider.js")] =
            path.join(root, "dist/src/server/components/server_provider_static.js");
        // client_hooks.ts (useLocale/useTranslations) imports LocaleContext
        // from client_provider.js directly — a second, independent edge to
        // the same firebase-auth chain that the alias above doesn't cover.
        config.resolve.alias[path.join(root, "dist/src/client/components/client_provider.js")] =
            path.join(root, "dist/src/client/components/client_provider_static.js");
    }
    return config;
},
```

### SEO metadata (hreflang/canonical)

```ts
import { alternatesLinks } from "cloudflare-next-intl/metadata";

export async function generateMetadata({ params }) {
    const { locale } = await params;
    return {
        alternates: alternatesLinks({ url: "https://example.com", locale, linkPart: "/about" }),
    };
}
```

### Theme switcher

### Firebase Auth

Set `firebaseAuth` on your `RoutingConfig` to enable — `IntlProvider` then
auto-wires `AuthUserProvider` and server-side `getAuthUser` session validation.

Requires `firebase` (or the scoped `@firebase/app` + `@firebase/auth` +
`@firebase/app-check` + `@firebase/performance` packages) as a **peer**
dependency — `npm install firebase` if you don't already have it. Declared as
a peer, not a bundled dependency, so your own `firebase` install is the one
and only copy that gets used: `@firebase/app` keeps its app registry
(`getApps()`/`initializeApp()`) as module-level state, so a second, separately
installed copy would silently initialize its own untracked Firebase app
instead of joining yours. All `firebase_auth*` subpaths load their Firebase
imports lazily (dynamic `import()`), so nothing is pulled in — installed or
bundled — for apps that never set `firebaseAuth`.

Features include:
- `whiteListPaths`: Array of paths exempt from auth redirects (matches exact path or path-segment prefix, e.g. `/bonds` matches `/bonds/some-slug`).
- `protectedPaths`: `(path) => boolean` gate that inverts `whiteListPaths` — when set, every path passes through unless `protectedPaths` (or `isAuthPath`) returns true, so unrecognised URLs reach the app's own routing instead of being redirected to `redirectAuthPath`. Preferred over `whiteListPaths` for apps where most pages are public: both the middleware and `AuthUserProvider` (client) derive their whitelist from it directly, so you don't maintain two separate path lists that can drift out of sync. `whiteListPaths` is only consulted when `protectedPaths` isn't set.
- `actionLinkPath`: Pinned route for handling Firebase action links (e.g. `/auth/action`), prioritized during cross-origin action link redirects.
- `skipPopupRedirectResolver`: Skips the Auth SDK's default `browserPopupRedirectResolver`, which proactively opens the `<authDomain>/__/auth/iframe.js` relay iframe on every page load on mobile/Safari/iOS user agents. Safe even with Google/Apple/social sign-in — pass `browserPopupRedirectResolver` as the last argument to `signInWithPopup`/`signInWithRedirect`/`getRedirectResult`/`linkWithPopup`/`reauthenticateWithPopup` at the call site instead, so the iframe only loads on the click. Also skips the Auth emulator auto-connect and the experimental `authTokenSyncURL` cookie exchange that `getAuth` does — see the JSDoc on this option before enabling it against an emulator.
- `createForgotPasswordAction(locale, actionCodeSettings?)`: Accepts optional Firebase `AuthActionCodeSettings` (e.g. `url` redirect link).
- `sendVerificationEmail(actionCodeSettings?)` on `useAuthUser()`: Custom action email settings when resending email verification.
- `followSameOriginContinueUrl`: Automatically forwards emailed action links with `continueUrl` to the specified path (or external URL) directly from `intlMiddleware` (default `true`; set `false` on `firebaseAuth` config to disable). If `continueUrl` points to home root (`/`), it resolves to `actionLinkPath` (if set) or the mode target path (e.g. `/reset-password`).
- `appCheck`: Firebase App Check integration supporting reCAPTCHA Enterprise (`recaptchaEnterpriseSiteKey`) and reCAPTCHA v3 (`recaptchaV3SiteKey`). For reCAPTCHA v3, defaults to a `CustomProvider` using an explicit `render=explicit` script tag to avoid iframe/webworker CDN integrity issues in private windows (`useExplicitRecaptchaScript: false` to opt out). When `appCheck` is configured, `getFirebaseAuthClient()` initializes App Check before it creates `auth`, so every request made through `auth` carries an `X-Firebase-AppCheck` header and passes App Check enforcement. That includes the `accounts:lookup` call Firebase makes on page load to restore a signed-in user, as well as sign-in. The trade-off: App Check (and, with token auto-refresh on, the reCAPTCHA script) now starts on the first `getFirebaseAuthClient()` call instead of the first token mint. If App Check initialization fails, the client is still returned, just without App Check. Supports server-side token minting via service accounts.
- `resolveOptionalAuthUser()` (`cloudflare-next-intl/resolveOptionalAuthUser`): best-effort variant of `getAuthUser()` for callers that want to *attach* the current user when one happens to be known — error/telemetry reporting, analytics, logging — without failing or changing behavior when no request/session context is available. Swallows every failure and resolves `{ user: null }` instead of throwing. Use `getAuthUser()` (not this) whenever your own output actually depends on who's signed in — `checkDynamicPages` (below) treats `getAuthUser()`/`useAuthUser()`/`withUserDb()` as page-blocking dynamic-API signals but does not follow into this helper, so it's also the way to read "whoever's signed in, if anyone" from a page or a module it imports without forcing that page dynamic.
- `resolveErrorReportingUser(useAuthUser?)` (same subpath): gated form of `resolveOptionalAuthUser()` for an `onError` sink — pass `ErrorHandlingParams.useAuthUser` straight through. Defaults to `false`: when not `true`, resolves `{ user: null }` immediately without calling `getAuthUser()` at all, so a page reached only through your `onError` sink's default path stays static-eligible. A specific `reportError({ ..., useAuthUser: true })` call site opts in per-call when it actually wants the user on that report.

  ```ts
  // your onError sink
  import { resolveErrorReportingUser } from "cloudflare-next-intl/resolveOptionalAuthUser";

  export default async function onError(params: ErrorHandlingParams) {
      const { user } = await resolveErrorReportingUser(params.useAuthUser);
      // ...write params + user?.email to your error store
  }
  ```

  A specific call site rarely needs to set `useAuthUser: true` by hand: `syncErrorReportingAuthUser` (`cloudflare-next-intl/checkDynamicPages`, also `checkDynamicPages`'s and the Vite plugin's `syncErrorReportingAuthUser` option, default `false`) does it for you — it finds every `reportError()` call reached *only* from pages already confirmed `force-dynamic` and inserts `useAuthUser: true` there automatically, leaving alone any call reachable from even one static/unknown-status page. Opt in explicitly (it mutates call-site arguments across your app, a bigger change than the top-of-file `export const dynamic` insertion `checkDynamicPages` does by default):

  ```ts
  await checkDynamicPages({ appDir, mode: "fix", syncErrorReportingAuthUser: true });
  ```

```tsx
import ThemeSwitcher from "cloudflare-next-intl/ThemeSwitcher";

<ThemeSwitcher lightLabelText="Light" darkLabelText="Dark" />
```


### Cookie consent

Set `cookieConsent` on your `RoutingConfig` to enable — `IntlProvider` then
auto-wires `CookieConsentProvider`, `CookieConsentAnalytics` (if
`cookieConsent.analytics`/`getAnalytics` is set), and both `CookieConsentDialog`/
`PrivacyPolicyUpdateDialog` (with their built-in default styling and
English/Ukrainian copy) with no manual nesting needed.

```typescript
// intl-config.ts
import { getCloudflareContext } from "@opennextjs/cloudflare";

export default setIntlConfig({
    locales: ["en", "de"],
    defaultLocale: "en",
    // Shared request-time resolvers — used by cookieConsent's GDPR gating
    // below AND by error_handling's ctx.waitUntil backgrounding.
    generate: {
        // Pass @opennextjs/cloudflare's getCloudflareContext directly — its
        // exact overloaded signature is accepted as-is, called internally
        // with { async: true } (cookieConsent) or { async: false } (error_handling).
        getCloudflareContext,
    },
    cookieConsent: {
        privacyPolicyDate: "2026-01-01",
        // showPrivacyPolicy: false, // defaults to true; set false to hide privacy policy link in dialogs
        // privacyPolicyPath: "/privacy-policy", // default; used by the
        // dialogs' auto-rendered link. Set false to disable that link.
        // country-based gating is enabled by default (reads Cloudflare geo
        // headers; override via countryHeaderNames). Visitors outside GDPR
        // regions skip the banner and get consent immediately.
        // countryHeaderNames: ["x-cf-country", "cf-ipcountry"],
        // gdprCountries: [...], // defaults to EU/EEA + UK + Switzerland
        // enableAnalyticsInDevMode: true, // analytics stay off in dev otherwise
        // googleTagId: "GT-XXXXXXXX", // gtag.js in IntlHelperScript; defaults to analytics.googleAdsId
        // googleTag: false, // turn off the IntlHelperScript Google tag
        // autoWireDialogs: false, // opt out and render the dialogs yourself
        // dialogProps: { acceptText: "Accept", showPrivacyPolicy: true }, // forwarded to CookieConsentDialog
        // updateDialogProps: { closeText: "Got it", showPrivacyPolicy: true }, // forwarded to PrivacyPolicyUpdateDialog
    },
});
```

`CookieConsentDialog`/`PrivacyPolicyUpdateDialog` render automatically — no
JSX needed in your layout. Set `autoWireDialogs: false` to render them
yourself instead (e.g. for full control over placement):

```tsx
import { CookieConsentDialog, PrivacyPolicyUpdateDialog, useCookieConsent } from "cloudflare-next-intl/cookieConsent";

export default function Layout({ children }) {
    return (
        <>
            {children}
            <CookieConsentDialog />
            <PrivacyPolicyUpdateDialog />
        </>
    );
}
```

```tsx
"use client";
import { useCookieConsent } from "cloudflare-next-intl/useCookieConsent";

const { consent, setConsent } = useCookieConsent();
```

Composing the providers yourself (`autoWireAnalytics: false`)? `AutoAnalyticsEvents`
is exported from `cloudflare-next-intl/AutoAnalyticsEvents` (and `cloudflare-next-intl/cookieConsent`).

See [`package/src/cookie_consent/README.md`](package/src/cookie_consent/README.md) for layout, customization, and gotchas.

### Error handling

Every risky call this package makes internally (Cloudflare-context
resolution, Firebase server auth, `cookieConsent.getAnalytics()`) reports
through a shared `error_handling` submodule you can also use in your own
app code. Enabled by default — no config needed to get the default
`console.error`-based reporting; set `errorHandling.onError` to plug in
your own transport (Sentry, Telegram, etc).

```typescript
// intl-config.ts
export default setIntlConfig({
    locales: ["en", "de"],
    defaultLocale: "en",
    generate: { getCloudflareContext }, // reports background via ctx.waitUntil when set
    errorHandling: {
        // enable: false, // fully disable reporting (errors still rethrow from withErrorHandling)
        onError: ({ formattedMessage, error, classOrMethodName, consent }) => {
            // formattedMessage is a ready-to-print "[classOrMethodName] Error: ..." string
            myErrorTracker.capture(formattedMessage);
        },
        // staleDeployPatterns: [...], // customize substrings matched by isStaleDeployError;
        //                              // defaults to defaultStaleDeployPatterns (chunk, failed to fetch, etc)
        // overrideConsoleError: true, // route every console.error(...) call through onError too
        // ignoreConsoleErrors: [...], // defaults to defaultIgnoredConsoleErrors (this package's
        //                             // own Firebase Auth codes for expected user-input failures);
        //                             // pass [] to report everything, or your own list to replace it
        // ignoreConsoleError: (message) => message.includes("known noisy warning"),
    },
});
```

Use `reportError`/`withErrorHandling` directly in your own code:

```typescript
import { reportError, withErrorHandling } from "cloudflare-next-intl/errorHandling";
import config from "./intl-config";

// Wrap a function — reports then rethrows on failure.
const safeFetch = withErrorHandling(fetchSomething, "fetchSomething", { config });

// Or report manually inside your own try/catch.
try {
    await riskyThing();
} catch (error) {
    await reportError(config, { error, classOrMethodName: "riskyThing" });
}
```

**GDPR note:** pass `consent` (from `useCookieConsent()` or your own
server-side resolution) on `ErrorHandlingParams` — reporting is skipped
whenever `consent` is set and not `true`, since sending error reports to a
third party without consent can itself be GDPR-relevant.

#### Reporting client-side errors

`reportClientError` is a ready-made server action for a client component's
own `catch`/error boundary — it resolves your `errorHandling`/`generate`
config through `@intl-config` (the alias `db`/`clearSessionAction` already
use — see "Setup" above), so there's no wrapper file or setup call beyond
that alias:

```typescript
// some_client_component.tsx
"use client";
import reportClientError from "cloudflare-next-intl/reportClientError";

try {
    await riskyClientThing();
} catch (error) {
    void reportClientError(error, "riskyClientThing");
}
```

The error is stringified before it crosses the action boundary — no need to
normalize it into an `Error` yourself first, even a non-`Error` throw or an
unresolved React reference stub comes through safely — and `isClient: true`
plus a best-effort `requestContext: { path, userAgent, referer }` (via
`next/headers`) are attached automatically. Prefer `createServerErrorAction`
instead if you want config bound explicitly per call rather than resolved
through `@intl-config`.

#### Stale Deploy & Chunk Load Error Recovery

When a new version of your application is deployed to Cloudflare Workers, users on older client sessions may encounter `ChunkLoadError` or failed dynamic imports when requesting outdated chunks.

`IntlHelperScript` renders an early-catch `<script>` (production only, id `stale-deploy-early-catch`) that runs before hydration and listens for `window.error`/`unhandledrejection` events matching the same patterns as `isStaleDeployError` (inlined as JSON, so it stays in sync with `staleDeployPatterns` config), then force-reloads (throttled to once per 15s, capped at 2 attempts per build id — a 3rd stale-deploy error for the same build id falls through instead of reloading again; the count resets once a new build id is seen). It also listens for `error` events during the capture phase to catch resource-load failures (a same-origin chunk `<script>`/`<link>` 404ing or served with a disallowed MIME type), which fire a non-bubbling, message-less `error` event on the element itself rather than surfacing as a catchable message; a failed third-party resource (analytics, reCAPTCHA, etc.) is ignored, since only the app's own build output can break its module graph. This covers the case a React-level recovery (`useStaleDeployRecovery` below) cannot: when the chunk that failed to load is part of your own error boundary/global-error bundle, React never gets a chance to render the recovery UI. Both layers share the same `sessionStorage['stale-deploy-recovery-reloaded']` marker keyed by build id, so they can't double-reload each other. No setup beyond rendering `<IntlHelperScript />` is required.

A page that the visitor is already leaving is not reloaded, because the browser cancels its unfinished chunk downloads and that looks like a stale deploy. If the visitor is still on the page about 10 seconds later, recovery runs as usual.

`installGlobalErrorOverride` (used internally by error reporting setup) also reports these same-tree resource-load failures — a failed `script`/`link` load is reported via `reportError` instead of being silently dropped, since the browser gives it no bubbling event or message to catch any other way.

For errors that don't crash the module graph itself (a normal thrown error reaching an error boundary), use `isStaleDeployError` and `clearClientCache` in error boundaries or global error handlers to automatically recover:

```typescript
import { isStaleDeployError, clearClientCache } from "cloudflare-next-intl/errorHandling";

export default function GlobalError({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    useEffect(() => {
        if (isStaleDeployError(error)) {
            clearClientCache().then(() => {
                window.location.reload();
            });
        }
    }, [error]);

    // ... render fallback UI
}
```

- `isStaleDeployError(error: unknown, patterns?: readonly string[]): boolean`: Returns `true` if the error indicates a missing chunk, failed fetch, dynamically imported module failure, CSS chunk failure, closed connection, corrupted RSC payload, hydration error #412 from a stale deployment, an unhandled `UnrecognizedActionError`/`server action not found` rejection, or an aborted stream missing an error value (`undefined`). Defaults to `defaultStaleDeployPatterns` (or patterns configured in `intl-config.ts` via `errorHandling.staleDeployPatterns`).
- `setStaleDeployPatterns(patterns: readonly string[]): void`: Setter to update the active pattern list and pre-compute lowercased substrings for maximum runtime performance.
- `getStaleDeployPatterns(): readonly string[]`: Returns the currently active pattern list.
- `clearClientCache(): Promise<void>`: Best-effort cleanup that deletes all CacheStorage caches (`window.caches`), unregisters active Service Workers, and clears `sessionStorage`.

For a ready-made recovery flow (recommended over wiring `isStaleDeployError` + `clearClientCache` by hand), use the `useStaleDeployRecovery` hook:

```typescript
'use client';

import { useStaleDeployRecovery } from "cloudflare-next-intl/errorHandling";

export default function GlobalError({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    // Optionally pass a server action to clear server-side cookies/cache
    // before the reload; runs alongside clearClientCache() and any
    // rejection is ignored (best-effort).
    const isRecovering = useStaleDeployRecovery(error /*, clearServerCookies */);

    if (isRecovering) return <LoadingIndicator />;

    // ... render your normal error UI
}
```

- `useStaleDeployRecovery(error: unknown, onRecover?: () => Promise<unknown>, delayMs = 5000): boolean`: Detects a stale-deploy error via `isStaleDeployError` and, **once per build id**, waits `delayMs`, runs `onRecover` (if provided) and `clearClientCache` in parallel, then reloads the page. The build id is read from `localStorage['buildId']` (set by `IntlHelperScript`'s `BUILD_ID` check) and a `sessionStorage` marker records which build id already spent its reload, so a repeat failure on the same build falls through to `false` (render your normal error UI) instead of reloading forever. A redeploy changes the build id and re-arms exactly one more attempt.
- `shouldRecoverFromStaleDeploy(error: unknown, buildId: string, marker: string | null, recentBuild = false): boolean`: The pure predicate behind the hook, exported for testing.
- `isRecentBuild(setAt: number | null, now: number, windowMs = 60000): boolean`: Whether `setAt` (typically `buildIdSetAt`) falls within `windowMs` of `now`.

### Database (`db`)

Thin Postgres/Drizzle data-access layer over a Postgres connection string
(which may come from a Cloudflare Hyperdrive binding). `pg` and `drizzle-orm` ship as dependencies of
this package, so there is nothing extra to install. They are loaded through
dynamic `import()` inside the `db` exports, so an app that never calls a `db`
export never pulls them into its bundle. Enable it by setting `db` on your
`RoutingConfig`:

```typescript
// src/i18n/intl_config.ts
import { getCloudflareContext } from "@opennextjs/cloudflare";

export default setIntlConfig({
    locales: ["en", "uk"] as const,
    defaultLocale: "en",
    generate: { getCloudflareContext },
    db: {
        connectionString: async () =>
            (await getCloudflareContext({ async: true })).env.HYPERDRIVE
                .connectionString,
    },
});
```

`db` fields (all optional):

- `connectionString` — a Postgres connection string, or a sync/async function
  returning one (resolved on each connect). The function form is how you reach
  a value that isn't available at module scope — a Cloudflare Hyperdrive
  binding, or a secret store — as in the example above.
- `disconnectAfterRequest` — **deprecated, ignored since 0.8.23.** Every
  `withPublicDb`/`withUserDb` call now opens and closes its own client, so
  there is no surviving connection to keep open. Hyperdrive pools the
  server-side connection.
- `authenticatedRole` — Postgres role `withUserDb` switches its
  call-scoped session to for the duration of your callback (`set role`, no
  transaction involved; the session is closed when the call ends). May be a string or
  a sync/async function returning a string. Defaults to `'authenticated'` (the Supabase RLS convention).
- `authenticatedRoleClaim` — Firebase custom claims field (default `'role'`) read
  to determine the Postgres role inside `withUserDb` when `firebaseAuth` is enabled.
  Set `false` to disable custom claim inspection and rely on `authenticatedRole`.
- `getUserId` — resolves the user id injected as
  `request.jwt.claims->>'sub'` inside `withUserDb`. Omit when
  `firebaseAuth` is configured — the uid then comes from this package's own
  `getAuthUser()` automatically. Provide it to use a different auth source
  (or when `firebaseAuth` is absent).
- `disconnectTimeoutMs` — **deprecated, ignored since 0.8.23.** Client
  teardown is awaited or deferred to `ctx.waitUntil` without a timeout.

#### Service role (`withServiceDb`)

`withServiceDb` runs a query as the **service role** — it bypasses RLS
entirely (`db.supabase.serviceRoleKey` in Supabase mode; no role downgrade in
connection-string mode) and adds no auth wiring, since the service role isn't
a signed-in user. Use it only on trusted server-side paths a request/user
can't influence — admin actions, cron jobs, webhooks — never behind an
ordinary request handler:

```typescript
import { withServiceDb } from "cloudflare-next-intl/db";

const rows = await withServiceDb((db) => db.select().from(profiles));
```

#### Choosing a transport

`db` reaches Postgres one of two ways, decided by which fields you set. The
query code is identical either way — switching is a config change only.

| Config | Transport | Use when |
|---|---|---|
| `connectionString` | Direct Postgres via `pg` | You have a Postgres connection string, or a Hyperdrive binding to read one from. |
| `supabase` | Supabase Data API (PostgREST) | You only have `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. |

A direct connection always wins if both are configured, so adding a `supabase`
block cannot silently reroute live traffic.

#### Reading as the user from a cached function

`withUserDb` normally resolves the caller from the request — cookies, the
Firebase session — every time it runs. Next forbids that inside a function
wrapped in `unstable_cache`, and the background revalidation it runs for one
happens after the response is gone, so both fail with ``` `cookies()` cannot be
called inside a function cached with `unstable_cache()` ```.

Resolve the caller once, while the request still exists, and pass the plain
values in:

```typescript
import { resolveUserDbCredentials, withUserDb } from "cloudflare-next-intl/db";
import { unstable_cache } from "next/cache";

const credentials = await resolveUserDbCredentials();
if (credentials.uid === null) return null;

const row = await unstable_cache(
    () => withUserDb((db) => db.select().from(profiles).where(eq(profiles.id, credentials.uid!)), credentials),
    ["profile-row", credentials.uid],
    { tags: [`profile:${credentials.uid}`], revalidate: 60 },
)();
```

`resolveUserDbCredentials()` returns `{ uid, accessToken, role }`, each `null`
when it cannot be resolved — a signed-out visitor gets nulls rather than a
throw, so the check above is yours to make. Passing the object to `withUserDb`
in place of a bare `uid` makes it use those values and read nothing
request-scoped; it throws naming the missing field if the one that mode needs
is `null`.

#### Standalone usage (no Next.js / `@intl-config`)

`withPublicDb`/`withUserDb` normally read their `db` config from
`@intl-config` (Next.js apps, via `setIntlConfig`). Outside Next.js — Firebase
Functions, a script, any plain TypeScript project with no bundler alias to
set up — pass the `db` block directly as the last argument instead:

```typescript
// e.g. firebase/functions/src/index.ts — no @intl-config alias needed
import { withPublicDb, withUserDb } from "cloudflare-next-intl/db";

const rows = await withPublicDb(
    (db) => db.select().from(bonds).limit(10),
    { connectionString: process.env.DATABASE_URL },
);

const own = await withUserDb(
    (db) => db.select().from(invitations),
    uid,
    { supabase: { url: process.env.SUPABASE_URL, anonKey: process.env.SUPABASE_ANON_KEY } },
);
```

Import the whole package (`npm install cloudflare-next-intl`) but only the
`cloudflare-next-intl/db` subpath — its dynamic `import()`s for `pg`/
`drizzle-orm`/`@supabase/supabase-js` mean nothing Next.js/React-specific ever
loads. This is the same `db` export Next.js apps use; the override argument is
additive; Next.js call sites that omit it keep reading `@intl-config` exactly
as before.

```typescript
export default setIntlConfig({
    locales: ["en", "uk"] as const,
    defaultLocale: "en",
    // reads NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY
    db: { supabase: {} },
});
```

```typescript
// unchanged in both modes
const rows = await withPublicDb((db) => db.select().from(bonds).limit(10));
```

Supabase mode requires one function in your database, shipped at
`node_modules/cloudflare-next-intl-db-codegen/supabase/cfni_exec.sql` (installed as a dependency). Run it once (via
`supabase db push`, a migration, or the SQL editor) — the file starts with a
`drop function if exists` so re-running it to upgrade is always safe. It is
`security invoker`, so statements execute with the caller's own privileges and
RLS applies exactly as it does over the REST API; **never** change this to
`security definer` — that would let any caller (anon included) bypass RLS
through the function, regardless of the role PostgREST resolved them as.
`@supabase/supabase-js` ships as a dependency of this package and is loaded
through dynamic `import()` inside the `db` exports, same as `pg`/`drizzle-orm`
— an app that never calls a `db` export never bundles any of them.

`db.supabase` fields (all optional):

- `url` — project URL, or a sync/async function returning one. Defaults to
  `NEXT_PUBLIC_SUPABASE_URL`.
- `anonKey` — anon/publishable key, or a sync/async function returning one.
  Defaults to `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Never put a service-role key
  here.
- `execFunction` — name of the exec function. Defaults to `'cfni_exec'`.
- `rawSql` — whether `withPublicDb`/`withUserDb` may run arbitrary SQL
  through `cfni_exec`. Defaults to `true`. Set `false` if you don't want to
  (or can't) install `cfni_exec` — see
  [Supabase mode without `cfni_exec`](#supabase-mode-without-cfni_exec) below.

Any of `connectionString`, `supabase.url`, and `supabase.anonKey` may be a
function instead of a string, resolved (and awaited) at use time rather than
when the config object is built — useful when the value lives in a secret
store or a Cloudflare binding rather than an environment variable:

```typescript
export default setIntlConfig({
    locales: ["en", "uk"] as const,
    defaultLocale: "en",
    generate: { getCloudflareContext },
    db: {
        supabase: {
            url: "https://abc.supabase.co",
            anonKey: async () => {
                const { env } = await getCloudflareContext({ async: true });
                return env.SUPABASE_ANON_KEY.get();
            },
        },
    },
});
```

`db.getAccessToken` resolves the JWT `withUserDb` sends as
`Authorization: Bearer`, which is what makes PostgREST resolve the caller as
`authenticated`. Omit it when `firebaseAuth` is configured — the signed-in
user's Firebase ID token is used automatically.

**Two differences to know about in Supabase mode:**

- **Per-statement transactions in `withUserDb`/`withPublicDb`.** Each
  statement in one of their callbacks is its own round-trip, so it is its own
  implicit transaction. Call `.transaction(...)` on the handle (below) when
  you need more than one statement to succeed or fail together.
- **Wider SQL surface.** `cfni_exec` runs statements your app generates, so any
  role that can execute it can run arbitrary SQL *within that role's own
  privileges* — a broader surface than PostgREST's normal verbs, though still
  bounded by RLS and your grants. If your app only uses `withUserDb`, drop the
  anon grant: `revoke execute on function public.cfni_exec(text) from anon;`

**What `cfni_exec` actually supports:** plain `SELECT` (including joins with
duplicate column names, CTEs, window functions), `INSERT`/`UPDATE`/`DELETE`
with or without `RETURNING` (including `ON CONFLICT ... DO UPDATE` via
`excluded`/`onConflictSet` from `cloudflare-next-intl/dbHelpers`), and
writable CTEs (`with x as (update ... returning ...) select ... from x`).
Every value round-trips through Postgres' own text representation, not JSON,
so arrays/`numeric`/timestamps/`bytea` decode the same way they do in
connection-string mode. `withUserDb`/`withPublicDb` do not run multiple
statements atomically on their own (each call is its own PostgREST
round-trip) — see [Multi-statement transactions](#multi-statement-transactions-dbtransaction)
below for the `.transaction()` API that does.

#### Multi-statement transactions (`db.transaction()`)

Call `.transaction(...)` on the handle `withUserDb`/`withPublicDb` hand your
callback whenever a write needs more than one statement to succeed or fail
together — same method name and same signature in both transport modes.

To achieve mode-transparency between Postgres/connection-string mode and Supabase/REST mode, the callback **builds** queries rather than executing them directly: call `.toSQL()` on each Drizzle query and return the array, rather than `await`ing the query directly.

```typescript
import { withUserDb } from "cloudflare-next-intl/db";
import { invitations, contractorAccessGrants } from "@/shared/db/generated/schema";

const [invitationResult, grantResult] = await withUserDb((db) =>
    db.transaction((tx) => [
        tx.insert(invitations).values({ email: "a@b.com" }).returning().toSQL(),
        tx.insert(contractorAccessGrants).values({ propertyId: 1 }).toSQL(),
    ]),
);
```

Every query in the array is executed sequentially in a single transaction block/batch:
- In **Supabase mode**, they are sent in one round-trip to `cfni_exec_batch` which runs them inside a single `plpgsql` block.
- In **connection-string mode**, they are run sequentially over the Postgres client inside a real `BEGIN`/`COMMIT` transaction. Note this is separate from — and does not run inside — the `SET`/role switch `withUserDb` itself applies to the shared session; see [Choosing a transport](#choosing-a-transport) above.

Either way, a failure on any statement rolls back every statement that ran before it in the transaction.

Each result is the `{ rows, rowCount }` shape. Because the callback only builds queries, a later statement in a `.transaction()` callback cannot read an earlier one's result — build every statement from arguments/closures you already have. The handle passed into the callback is a fully working Drizzle query builder — chain `.insert()`/`.select()`/`.where()`/etc. freely — but it has no real connection behind it: `await`ing a query directly (instead of calling `.toSQL()` and returning it) throws once execution is actually attempted, not on the property access or chaining itself, to prevent running queries outside the transaction boundary.

#### Supabase mode and REST translation

You write the exact same Drizzle code with `withPublicDb`/`withUserDb` in Supabase mode as in connection-string mode. Behind the scenes, the transport translates each statement into `@supabase/supabase-js` `.from()` PostgREST calls whenever possible:

```typescript
import { withPublicDb, withUserDb } from "cloudflare-next-intl/db";
import { eq, gte, desc } from "cloudflare-next-intl/dbHelpers";

// Automatically translated to PostgREST REST calls:
const rows = await withPublicDb((db) =>
    db.select({ id: bonds.id, name: bonds.name, yield: bonds.yield })
        .from(bonds)
        .where(gte(bonds.yield, 5))
        .orderBy(desc(bonds.yield))
        .limit(10)
);

await withPublicDb((db) => db.insert(bonds).values({ name: "10Y", yield: 4.2 }));
await withPublicDb((db) =>
    db.insert(bonds)
        .values({ id: 1, name: "10Y", yield: 4.5 })
        .onConflictDoUpdate({ target: bonds.id, set: { yield: 4.5 } })
);
await withPublicDb((db) => db.update(bonds).set({ yield: 4.3 }).where(eq(bonds.id, 1)));
await withPublicDb((db) => db.delete(bonds).where(eq(bonds.id, 1)));
```

**Transport routing:**
1. **REST translation first:** Single-table `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `on conflict`, and `returning` are mapped to `@supabase/supabase-js` `.from()` calls.
2. **`cfni_exec` fallback:** Statements PostgREST cannot express (joins, CTEs, complex subqueries) fall back to the `cfni_exec` SQL-exec function.
3. **`rawSql: false` mode:** If `db.supabase.rawSql: false` is configured (when `cfni_exec` is not installed), any statement requiring raw SQL throws an error explaining the limitation and how to resolve it.

| Operation | REST API | `cfni_exec` fallback |
| --- | --- | --- |
| Single-table `SELECT` (projections, `count(*)`, `WHERE`, `ORDER BY`, `LIMIT`, `OFFSET`) | Supported | Used if untranslatable |
| Single-table `INSERT` / `UPDATE` / `DELETE` | Supported | Used if untranslatable |
| `ON CONFLICT DO NOTHING / UPDATE` | Supported | Supported |
| `RETURNING` clauses | Supported | Supported |
| Operators: `=`, `<>`, `!=`, `>`, `>=`, `<`, `<=`, `like`, `ilike`, `is [not] null`, `[not] in`, `is [not] distinct from`, `~`, `~*`, `@>`, `<@`, `&&`, `>>`, `<<`, `&>`, `&<`, `-|-`, `@@` | Supported | Supported |
| Multi-table joins, CTEs, non-count aggregates, `GROUP BY`, `UNION`, `DISTINCT`, raw SQL | Not supported by REST | Supported |
| Multi-statement transactions without calling `.transaction()` | Not supported | Not supported (each call is its own round-trip) |
| Multi-statement transactions via `db.transaction()` | N/A — build-and-return API | Supported (`cfni_exec_batch`, one round-trip) |

#### Enforcing single API via ESLint (`cloudflare-next-intl/dbEslint`)

To prevent application code from bypassing the single `db` API with direct driver imports (`@supabase/supabase-js`, `pg`, `postgres`, or deep `dist/` paths), spread the shipped flat-config fragment in your `eslint.config.js`:

```typescript
import dbEslint from "cloudflare-next-intl/dbEslint";

export default [
    ...dbEslint,
    // your other configs...
];
```

Two query wrappers, both from `cloudflare-next-intl/db`. Choose by who is
allowed to see the rows; call `.transaction(...)` on the handle either one
hands your callback when a write needs more than one statement to succeed or
fail together (see [Multi-statement transactions](#multi-statement-transactions-dbtransaction) above):

- `withPublicDb(fn, dbOverride?)` — runs `fn` as the `anon` Postgres role.
  In connection-string mode (Hyperdrive) the connection-string user is
  temporarily downgraded to `anon` via `SET LOCAL ROLE anon` before your
  callback executes, so RLS policies apply identically to the Supabase-mode
  path (where the anon key is the PostgREST bearer token). No user id is
  attached either way, so RLS policies that test `auth.jwt()->>'sub'` will
  deny access — use `withUserDb` for user-owned rows.
- `withUserDb(fn, uid?, dbOverride?)` — runs `fn` as the signed-in user. In
  connection-string mode this opens a transaction where Postgres sees the
  resolved user id as `auth.jwt()->>'sub'` under `db.authenticatedRole`; in
  Supabase mode identity instead rides on the JWT from `getAccessToken`/
  Firebase, sent as `Authorization: Bearer` (see the atomicity caveat above).
  Either way RLS behaves as it does for a PostgREST-issued call. `uid`
  overrides the user id in connection-string mode only; when omitted there,
  the id comes from `db.getUserId()` if set, otherwise automatically from the
  signed-in Firebase user when `firebaseAuth` is configured — you rarely need
  to pass it explicitly.

`dbOverride` — a `db` block (`{ connectionString }` or `{ supabase }`) used
for that one call instead of `@intl-config`'s. This is what makes `db` usable
outside Next.js — see [Standalone usage](#standalone-usage-no-nextintl-config)
below.

```typescript
// anywhere on the server
import { withPublicDb } from "cloudflare-next-intl/db";

const rows = await withPublicDb((db) => db.select().from(bonds).limit(10));
```

`cloudflare-next-intl/dbHelpers` also exports a set of generic Drizzle SQL
helpers (`excluded`, `onConflictSet`, `ago`, `currentDate`, `windowCount`,
`unnestLateral`, `ascNullsLast`, `alwaysTrue`, `lateral`, `aliasColumn`,
`minOf`, `maxOf`, `roundReal`, `multiply`, `scalarFromCte`) for building
upsert/window/lateral-join queries without dropping to raw SQL, plus a
re-export of `drizzle-orm`'s common query-building primitives (`eq`, `and`,
`or`, `asc`, `desc`, `gte`, `gt`, `lte`, `lt`, `isNull`, `isNotNull`, `count`,
`sum`, `max`, `min`, `sql`, `inArray`, `notInArray`, `ne`, `like`, `ilike`,
`between`, `not`, `exists`) — so code that only builds queries against the
`DrizzleDb` handle from `withPublicDb`/`withUserDb` doesn't need its own
`drizzle-orm` import for these.

For schema definitions, `cloudflare-next-intl/dbSchema` re-exports the
`drizzle-orm/pg-core` table and column builders (`pgTable`, `varchar`,
`integer`, `index`, `pgEnum`, …) alongside the `sql` tag, so generated schema
files can import from this package too:

```ts
import { pgTable, varchar, integer } from 'cloudflare-next-intl/dbSchema';
```

Relations and any other advanced Drizzle surface still come from `drizzle-orm`
directly.

#### Schema codegen (`cfni-db-codegen`)

The package ships a `cfni-db-codegen` binary that regenerates Drizzle models by
introspecting a live Postgres with `drizzle-kit pull`, patches drizzle-kit's
bare function-call defaults into raw-SQL-wrapped ones, and writes a
`manifest.json` next to the schema so `--check` can fail CI when the DDL
changed without regenerating.

```bash
npx cfni-db-codegen
npx cfni-db-codegen --check
```

| Flag | Env | Default |
| --- | --- | --- |
| `--ddl-dir=` | `CFNI_DB_DDL_DIR` | `supabase/data-base` |
| `--out-dir=` | `CFNI_DB_OUT_DIR` | `src/shared/db/generated` |
| `--out-file=` | `CFNI_DB_OUT_FILE` | `schema.ts` |
| `--db-url=` | `CODEGEN_DATABASE_URL` | none (prefers `embedded-postgres`) |
| `--drizzle-config=` | `CFNI_DB_DRIZZLE_CONFIG` | none |
| `--rpc-dir=` | `CFNI_DB_RPC_DIR` | inside `--ddl-dir`, e.g. `supabase/data-base/rpcs` |
| `--rpc-file-name=` | `CFNI_DB_RPC_FILE_NAME` | `cfni_exec.sql` |
| `--tests-dir=` | `CFNI_DB_TESTS_DIR` | sibling of `--ddl-dir`, e.g. `supabase/tests` |
| `--tests-file-name=` | `CFNI_DB_TESTS_FILE_NAME` | `cfni_exec.sql` |
| `--force` | `CFNI_DB_FORCE_EXEC=true` | off |
| `--skip-exec` | `CFNI_DB_SKIP_EXEC=true` | off |
| `--check` | — | off |

`--out-dir` may be repeated, or given a comma-separated list, to generate the
same schema into several projects in one run (`CFNI_DB_OUT_DIR` accepts a
comma-separated list too). The database is introspected once and the identical
schema plus manifest is written to every target; `--check` verifies all of
them and fails naming the first one that is stale.

```bash
npx cfni-db-codegen --out-dir=src/shared/db/generated --out-dir=../other-app/src/db/generated
```

By default, `cfni-db-codegen` uses the built-in `embedded-postgres` package to spin up a throwaway local Postgres, load your project's DDL from `--ddl-dir`, and introspect it with zero external dependencies (no Docker or running Postgres required).

If you explicitly pass `--db-url=` or set `CODEGEN_DATABASE_URL`, `cfni-db-codegen` will connect to that specific live database instead. If the provided database URL is unreachable or invalid, a warning is printed and it automatically falls back to generating the schema via `embedded-postgres`.

##### Keeping `cfni_exec.sql` in sync (`--rpc-dir`/`--rpc-file-name`/`--tests-dir`/`--tests-file-name`/`--force`/`--skip-exec`)

After a successful (non-`--check`) run, `cfni-db-codegen` also copies
`supabase/cfni_exec.sql` and its pgTAP test file (see
[Testing `cfni_exec.sql` itself](#testing-cfni_execsql-itself) below) into
your project — `--rpc-dir` (defaulting inside `--ddl-dir`, so `rpcs` under
`data-base`) and `--tests-dir` (defaulting to a sibling of `--ddl-dir`, so
`tests` next to `data-base`), each named `cfni_exec.sql` by default. This keeps a project that enables Supabase mode's raw-SQL path
always holding the current version of the function, without a manual
copy-paste step. Since the file now ships both `cfni_exec` and
`cfni_exec_batch` (see
[Multi-statement transactions](#multi-statement-transactions-dbtransaction)
above), pass `--rpc-file-name=`/`--tests-file-name=` (or
`CFNI_DB_RPC_FILE_NAME`/`CFNI_DB_TESTS_FILE_NAME`) if you'd rather install it
under a name that reflects that, e.g. `cfni_exec_and_batch.sql`.

This step is gated on `db.supabase.rawSql` (see
[Supabase mode without `cfni_exec`](#supabase-mode-without-cfni_exec)):
codegen reads your `next.config.*`'s `@intl-config` alias, opens the intl
config file it points at, and looks for a literal `rawSql: true`/`rawSql:
false`. If it's explicitly `false`, the copy is skipped entirely — no
`supabase/data-base/rpcs`/`supabase/tests` folders are created. If it can't be
determined (no `next.config.*` found, no alias, or `rawSql` isn't a plain
`true`/`false` literal in the source), a warning is printed and codegen
assumes `true`, matching `withPublicDb`/`withUserDb`'s own default.

An existing target file that already matches is left untouched; one that
exists with **different** content (a customization, or a stale version) is
skipped with a warning rather than silently overwritten — pass `--force` (or
set `CFNI_DB_FORCE_EXEC=true`) to overwrite it anyway. Pass `--skip-exec` (or
set `CFNI_DB_SKIP_EXEC=true`) to turn this whole step off, independent of
`rawSql`.

To run only this step — no `drizzle-kit pull`, no live Postgres needed — use
the standalone `cfni-db-install-exec` binary instead, which accepts the same
`--rpc-dir`/`--rpc-file-name`/`--tests-dir`/`--tests-file-name`/`--force`
flags:

```bash
npx cfni-db-install-exec
npx cfni-db-install-exec --force
```

#### Testing code that calls `withPublicDb`/`withUserDb`

`cloudflare-next-intl/dbTesting` exports a fake `DrizzleDb` so repository/unit
tests don't need a real Postgres connection:

```typescript
import { makeFakeDb, rowsResult } from "cloudflare-next-intl/dbTesting";

const db = makeFakeDb([rowsResult([{ id: 1 }])]);
const rows = await db.select().from(bonds).limit(10);
// rows === [{ id: 1 }]
```

`makeFakeDb(results)` takes an ordered queue of `rowsResult(rows)` (for
`select`/`insert`/`update`/`delete`) and `executeResult(rows)` (for
`execute(...)`) entries, consumed one per terminal call in the exact order
your code issues them. Every intermediate chain call (`.where(...)`,
`.values(...)`, `.orderBy(...)`, etc.) is recorded with its exact arguments,
inspectable via `db.calls[i].chain.argsOf('where')` — so a test can assert not
just "select was called" but "the second select's `.where(...)` argument was
X". Handles `db.$with(name).as(builder)` / `db.with(...).select(...)`
CTE-style queries the same way the real Drizzle client does.

#### Testing `cfni_exec.sql` itself

Because `cfni_exec.sql` runs real SQL — statement classification (SELECT vs.
DML, writable CTEs), literal-encoding of parameters, and RLS behavior — it's
tested two ways in this package's own repo, and both are shipped so you can
reuse them against your own database rather than trusting the function
untested:

- `node_modules/cloudflare-next-intl-db-codegen/supabase/tests/cfni_exec.sql` — a [pgTAP](https://pgtap.org/) suite,
  runnable with `supabase test db` (or `pg_prove`) once both this file and
  `cfni_exec.sql` are installed in a database. It checks the SQL function
  directly: every statement shape `cfni_exec` classifies (plain `SELECT`,
  `INSERT`/`UPDATE`/`DELETE` with and without `RETURNING`, writable CTEs,
  `ON CONFLICT DO UPDATE`), value fidelity (arrays/booleans/`numeric`/`NULL`
  round-tripping through pg's own text form, not JSON), and that
  `SECURITY INVOKER` really does make RLS apply per-role (`anon` vs.
  `authenticated` see different rows under the same policy). `cfni-db-codegen`
  and `cfni-db-install-exec` copy this file into your project the same way
  they copy `cfni_exec.sql` itself, so it's there to run against your own
  schema whenever you want the same confidence.
- `src/db/cfni_exec.integration.test.ts` (in this package's source, not
  something copied into your project) — a Vitest suite that drives the exact
  same scenarios through the real TypeScript transport path:
  `inlineParams` → `cfni_exec` → `parseComposite`, over an actual Postgres
  connection. It's skipped automatically unless `CFNI_TEST_DATABASE_URL` is
  set (e.g. to a throwaway `docker run -d -e POSTGRES_PASSWORD=postgres -p
  55432:5432 postgres:15`), so it never runs — and never needs a database —
  during a normal `npm test`.

## AI Agent Setup & Conventions

When using AI coding assistants (Claude Code, Cursor, Copilot, Antigravity) with `cloudflare-next-intl`:

- **One Database API**: Always use `withPublicDb` or `withUserDb` from `cloudflare-next-intl/db`. Never import `@supabase/supabase-js`, `pg`, or `postgres` in application code.
- **Drizzle Schema & Helpers**: Always import schema definitions from `cloudflare-next-intl/dbSchema` (`pgTable`, `text`, `timestamp`, `uuid`, etc.) and query operators from `cloudflare-next-intl/dbHelpers` (`eq`, `and`, `or`, `inArray`, `count`, etc.).
- **Lint Enforcement**: Spread `...dbEslint` from `cloudflare-next-intl/dbEslint` in `eslint.config.js` to catch accidental driver imports.
- **Reference Document**: Direct AI tools to `llms.txt` in this package for concise rules and subpath exports.

## License

MIT

