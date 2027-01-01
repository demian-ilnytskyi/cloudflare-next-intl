import { describe, it, expect } from "vitest";
import { cloudflareNextIntl, cloudflareNextIntlPlugin } from "./plugin.js";
import * as viteIndex from "./index.js";

describe("cloudflareNextIntl (main plugin)", () => {
    it("returns array of plugins by default", () => {
        const plugins = cloudflareNextIntl();
        expect(Array.isArray(plugins)).toBe(true);
        expect(plugins.length).toBe(21);

        const pluginNames = plugins.map((p) => p.name);
        expect(pluginNames).toContain("cfni:rolldown-runtime-stub");
        expect(pluginNames).toContain("cfni:auto-optimize-deps");
        expect(pluginNames).toContain("cfni:public-asset-import");
        expect(pluginNames).toContain("cloudflare-next-intl-layout-queries-check");
        expect(pluginNames).toContain("cloudflare-next-intl-auto-dynamic-pages");
        expect(pluginNames).toContain("cloudflare-next-intl-auto-locale-params");
        expect(pluginNames).toContain("cloudflare-next-intl-auto-image-loader");
        expect(pluginNames).toContain("cloudflare-next-intl-auto-client-messages");
        expect(pluginNames).toContain("cloudflare-next-intl-image-optimizer");
        expect(pluginNames).toContain("cfni:build-id-asset");
        expect(pluginNames).toContain("cfni:cf-workers-client-stub");
        expect(pluginNames).toContain("cfni:user-agent-stub");
        expect(pluginNames).toContain("cfni:vinext-route-wiring-fix");
        expect(pluginNames).toContain("cfni:locale-file");
        expect(pluginNames).toContain("cloudflare-next-intl-lucide-optimizer");
        expect(pluginNames).toContain("cloudflare-next-intl-firebase-auth-check");
        expect(pluginNames).toContain("cfni:buffer-stub");
        expect(pluginNames).toContain("cfni:react-eval-stub");
        expect(pluginNames).toContain("cfni:optional-firebase-stub");
        expect(pluginNames).toContain("cfni:tailwind-sources");
        expect(pluginNames).toContain("cfni:static-not-found-no-store");
    });

    it("keeps the vinext CPU fixes off unless they are enabled", () => {
        const names = (options?: Parameters<typeof cloudflareNextIntl>[0]) => cloudflareNextIntl(options).map((p) => p.name);
        expect(names()).not.toContain("cfni:vinext-fast-static-hit");
        expect(names()).not.toContain("cfni:vinext-startup-warmup");
        expect(names({ vinextFastStaticHit: true })).toContain("cfni:vinext-fast-static-hit");
        expect(names({ vinextFastStaticHit: true })).not.toContain("cfni:vinext-startup-warmup");
        expect(names()).not.toContain("cfni:auto-worker-routes");
        expect(names({ autoWorkerRoutes: true })).toContain("cfni:auto-worker-routes");
        expect(names({ autoWorkerRoutes: { include: ["/go/*"] } })).toContain("cfni:auto-worker-routes");
        expect(names({ staticNotFound: true })).toEqual(expect.arrayContaining(["cfni:static-not-found", "cfni:static-not-found-page"]));
        expect(names({ vinextStartupWarmup: true })).toContain("cfni:vinext-startup-warmup");
        expect(names({ vinextStartupWarmup: { paths: ["/blog"] } })).toContain("cfni:vinext-startup-warmup");
    });

    it("includes vinext-route-wiring-fix when explicitly enabled", () => {
        const plugins = cloudflareNextIntl({ vinextRouteWiringFix: true });
        const pluginNames = plugins.map((p) => p.name);
        expect(pluginNames).toContain("cfni:vinext-route-wiring-fix");
    });

    it("runs autoLocaleParams before autoDynamicPages, so an inserted setLocale is visible to the dynamic-usage scan", () => {
        const plugins = cloudflareNextIntl();
        const localeParamsIndex = plugins.findIndex((p) => p.name === "cloudflare-next-intl-auto-locale-params");
        const dynamicPagesIndex = plugins.findIndex((p) => p.name === "cloudflare-next-intl-auto-dynamic-pages");
        expect(localeParamsIndex).toBeLessThan(dynamicPagesIndex);
    });

    it("allows disabling specific plugins", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(0);
    });

    it("supports custom buildIdAsset filename", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: "CUSTOM_BUILD_ID",
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cfni:build-id-asset");
    });

    it("supports custom imageOptimizer configuration", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: {
                maxWidth: 1200,
                formats: ["webp"],
            },
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cloudflare-next-intl-image-optimizer");
    });

    it("supports custom autoOptimizeDeps configuration", () => {
        const plugins = cloudflareNextIntl({
            autoOptimizeDeps: { include: ["custom-pkg"] },
        });
        const autoOptPlugin = plugins.find((p) => p.name === "cfni:auto-optimize-deps");
        expect(autoOptPlugin).toBeDefined();
    });

    it("supports custom autoImageLoader configuration", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: {
                file: "custom-loader.ts",
            },
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cloudflare-next-intl-auto-image-loader");
    });

    it("supports custom autoClientMessages configuration", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: {
                strict: true,
            },
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cloudflare-next-intl-auto-client-messages");
    });

    it("supports custom layoutQueriesCheck configuration", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: {
                strict: true,
                runOnDev: false,
            },
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cloudflare-next-intl-layout-queries-check");
    });

    it("supports custom firebaseAuthCheck configuration", () => {
        const plugins = cloudflareNextIntl({
            firebaseAuthCheck: { strict: true, runOnDev: false },
            layoutQueriesCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cloudflare-next-intl-firebase-auth-check");
    });

    it("supports custom autoDynamicPages configuration", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: {
                mode: "report",
                target: "next",
            },
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cloudflare-next-intl-auto-dynamic-pages");
    });

    it("supports custom autoLocaleParams configuration", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: {
                mode: "report",
                localeParam: "lang",
            },
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cloudflare-next-intl-auto-locale-params");
    });

    it("supports vinextRouteWiringFix enabled exclusively", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: true,
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cfni:vinext-route-wiring-fix");
    });

    it("supports vinextRouteWiringFix with sub-option overrides", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: { routeMatching: false },
            localeFiles: false,
            lucideOptimizer: false,
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cfni:vinext-route-wiring-fix");
    });

    it("supports experimentalRouteLoadingFixes enabling both vinext fix and dynamic pages includeLoading", () => {
        const plugins = cloudflareNextIntl({
            experimentalRouteLoadingFixes: true,
        });
        const pluginNames = plugins.map((p) => p.name);
        expect(pluginNames).toContain("cfni:vinext-route-wiring-fix");
        expect(pluginNames).toContain("cloudflare-next-intl-auto-dynamic-pages");
    });

    it("experimentalRouteLoadingFixes respects explicit overrides", () => {
        const plugins = cloudflareNextIntl({
            experimentalRouteLoadingFixes: true,
            vinextRouteWiringFix: false,
            autoDynamicPages: false,
        });
        const pluginNames = plugins.map((p) => p.name);
        expect(pluginNames).not.toContain("cfni:vinext-route-wiring-fix");
        expect(pluginNames).not.toContain("cloudflare-next-intl-auto-dynamic-pages");
    });

    it("supports lucideOptimizer with custom options", () => {
        const plugins = cloudflareNextIntl({
            layoutQueriesCheck: false,
            firebaseAuthCheck: false,
            autoDynamicPages: false,
            autoLocaleParams: false,
            autoImageLoader: false,
            autoClientMessages: false,
            imageOptimizer: false,
            buildIdAsset: false,
            cfWorkersClientStub: false,
            tailwindSources: false,
            staticNotFoundNoStore: false,
            userAgentStub: false,
            vinextRouteWiringFix: false,
            localeFiles: false,
            lucideOptimizer: { normalizeNextJsImports: false },
            bufferStub: false,
            reactEvalStub: false,
            optionalFirebaseStub: false,
            rolldownRuntimeStub: false,
            publicAssetImport: false,
            autoOptimizeDeps: false,
        });

        expect(plugins.length).toBe(1);
        expect(plugins[0].name).toBe("cloudflare-next-intl-lucide-optimizer");
    });

    it("exports plugin aliases and index exports", () => {
        expect(cloudflareNextIntlPlugin).toBe(cloudflareNextIntl);
        expect(viteIndex.cloudflareNextIntl).toBe(cloudflareNextIntl);
        expect(viteIndex.default).toBe(cloudflareNextIntl);
        expect(typeof viteIndex.autoDynamicPagesPlugin).toBe("function");
        expect(typeof viteIndex.autoClientMessagesPlugin).toBe("function");
        expect(typeof viteIndex.autoLocaleParamsPlugin).toBe("function");
        expect(typeof viteIndex.autoImageLoaderPlugin).toBe("function");
        expect(typeof viteIndex.detectImageLoader).toBe("function");
        expect(typeof viteIndex.findExportedLoaderName).toBe("function");
        expect(typeof viteIndex.generateLoaderVirtualModule).toBe("function");
        expect(typeof viteIndex.imageOptimizer).toBe("function");
        expect(typeof viteIndex.imageOptimizerPlugin).toBe("function");
        expect(typeof viteIndex.buildIdAsset).toBe("function");
        expect(typeof viteIndex.localeFilePlugin).toBe("function");
        expect(typeof viteIndex.userAgentStubPlugin).toBe("function");
        expect(typeof viteIndex.cfWorkersClientStubPlugin).toBe("function");
        expect(typeof viteIndex.vinextRouteWiringFixPlugin).toBe("function");
        expect(typeof viteIndex.lucideOptimizerPlugin).toBe("function");
        expect(typeof viteIndex.layoutQueriesPlugin).toBe("function");
        expect(typeof viteIndex.publicAssetImportPlugin).toBe("function");
        expect(typeof viteIndex.rolldownRuntimeStubPlugin).toBe("function");
        expect(typeof viteIndex.autoOptimizeDepsPlugin).toBe("function");
    });

    it("includes crashlyticsSourceMaps plugin only when explicitly enabled", () => {
        const disabled = cloudflareNextIntl({
            autoDynamicPages: false, autoLocaleParams: false, autoImageLoader: false, autoClientMessages: false,
            layoutQueriesCheck: false, firebaseAuthCheck: false, imageOptimizer: false, buildIdAsset: false,
            cfWorkersClientStub: false, tailwindSources: false, staticNotFoundNoStore: false, userAgentStub: false,
            vinextRouteWiringFix: false, localeFiles: false, lucideOptimizer: false, bufferStub: false,
            reactEvalStub: false, optionalFirebaseStub: false, rolldownRuntimeStub: false, publicAssetImport: false,
            autoOptimizeDeps: false,
        });
        expect(disabled).toHaveLength(0);

        const withBool = cloudflareNextIntl({
            crashlyticsSourceMaps: true,
            autoDynamicPages: false, autoLocaleParams: false, autoImageLoader: false, autoClientMessages: false,
            layoutQueriesCheck: false, firebaseAuthCheck: false, imageOptimizer: false, buildIdAsset: false,
            cfWorkersClientStub: false, tailwindSources: false, staticNotFoundNoStore: false, userAgentStub: false,
            vinextRouteWiringFix: false, localeFiles: false, lucideOptimizer: false, bufferStub: false,
            reactEvalStub: false, optionalFirebaseStub: false, rolldownRuntimeStub: false, publicAssetImport: false,
            autoOptimizeDeps: false,
        });
        expect(withBool.map((p) => p.name)).toEqual(["cfni:crashlytics-sourcemaps"]);

        const withOpts = cloudflareNextIntl({
            crashlyticsSourceMaps: { appId: "1:123:web:abc" },
            autoDynamicPages: false, autoLocaleParams: false, autoImageLoader: false, autoClientMessages: false,
            layoutQueriesCheck: false, firebaseAuthCheck: false, imageOptimizer: false, buildIdAsset: false,
            cfWorkersClientStub: false, tailwindSources: false, staticNotFoundNoStore: false, userAgentStub: false,
            vinextRouteWiringFix: false, localeFiles: false, lucideOptimizer: false, bufferStub: false,
            reactEvalStub: false, optionalFirebaseStub: false, rolldownRuntimeStub: false, publicAssetImport: false,
            autoOptimizeDeps: false,
        });
        expect(withOpts.map((p) => p.name)).toEqual(["cfni:crashlytics-sourcemaps"]);
    });
});
