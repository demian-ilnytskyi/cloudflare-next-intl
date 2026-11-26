# Image optimizer: regression test brief

You are checking that recent changes to the image optimizer in `cloudflare-next-intl`
did not break anything that worked before. Report what you find; do not commit, push,
or publish anything. Fix nothing in consumer projects unless asked. If you find a package
bug, say which file and line, give a failing case, and stop there.

## Where things are

- Package source: `/Volumes/External/own_projects/cloudflare-next-intl/packages/cloudflare-next-intl`
  - Image optimizer: `src/image_optimizer/` (Vite plugin `plugin.ts`, `<Image>` shim
    `next_image_shim.tsx`, client wrapper `next_image_client.tsx`, `<picture>` fallback
    `img_with_fallback.tsx`, usage scanner `scan_used.ts`, metadata rewriter
    `metadata_transform.ts`, options `types.ts`, new `cloudflare_loader.ts`).
  - Public entries: `cloudflare-next-intl/image`, `cloudflare-next-intl/image-optimizer`,
    and the new `cloudflare-next-intl/image-loader` (see `package.json` `exports`).
- Baseline to compare against: published `cloudflare-next-intl@0.14.3` (before all of this).
  `0.15.0` is published and contains part 1 below; part 2 is uncommitted in the working tree.
- Consumer apps (Next.js on vinext + `@cloudflare/vite-plugin`) that use the package. The
  local package build has been copied into each one's `node_modules/cloudflare-next-intl`:
  - `/Volumes/External/hive/hive_portal_cms` (primary; needs a login, ask the user)
  - `/Volumes/External/hive/hive-marketing`
  - `/Volumes/External/piste-mapper/pistemapper-website` (branch `migrate_vinext`)
  - `/Volumes/External/UPTA/UPTA` (preview needs a Cloudflare login, `remote = true` bindings)
  - `/Volumes/External/clarivant/CRV` and `/Volumes/External/clarivant/CRV/marketing`
  - `/Volumes/External/own_projects/portfolio`, `/Volumes/External/own_projects/inflalite`,
    `/Volumes/External/own_projects/bee_swarm_script`
  - `/Volumes/External/fwipp/fwipp/cloudflare/website`
  - `/Volumes/External/ice_cream/ice-cream/cloudflare/cms`
  - `/Volumes/External/Veteranam/flutter_template/cloudflare/website`

To refresh a consumer's copy after rebuilding the package (`npm run build` in the package):
`rsync -a --delete <package>/dist/ <app>/node_modules/cloudflare-next-intl/dist/` and copy
`<package>/package.json` over `<app>/node_modules/cloudflare-next-intl/package.json`.

Preview an app with its build command (the build half of its `preview` script) followed by
`npx vite preview --port <free port> --strictPort`. `vinext start` does not work for these
builds (Node cannot load `cloudflare:` imports); that is expected, not a regression.

## What changed

### Part 1, released in 0.15.0 (commit `d00dd44`)

1. **Manifest and loader ready on first render.** The shim used to read the image manifest
   and the auto-detected `next/image` loader with `import()`, so a client component's first
   render used the original `src` (which the build had pruned → 404). The plugin now appends
   static imports of `virtual:cloudflare-next-intl-images-manifest` and
   `virtual:cloudflare-next-intl-image-loader` to `next_image_shim` and `next_image_client`
   (`injectSyncVirtualImports` in `plugin.ts`). The `import()` stays as a fallback for
   consumers' own vitest runs, where no plugin answers the virtual ids.
2. **New option `pruneUnusedFromBuild` (default `true`).** Images under `dirs`
   (`public/images`, `public/icons`) that nothing references are not optimized and are
   removed from `dist/client`. Comments and `.md` files outside `public/` do not count as
   references; `.sql` and `.py` files do. A folder used to build paths dynamically
   (`` `/images/flags/${code}.png` ``, `"images/" + name`) keeps everything under it. If no
   image is referenced at all, nothing is pruned.
3. **Stricter `pruneOriginalsFromBuild`.** An original is removed only when `<Image>` is its
   only use. An imported or `const` image that is also used anywhere else (another prop, a
   plain `<img>`, exported, another file, `${baseUrl}/images/x.png`, an absolute URL, a
   config file, SQL) keeps its original.
4. **Apple touch icons** in metadata keep their original PNG (iOS rejects WebP); other
   rewritten icons get a matching `type`.
5. **Dev and preview servers** serve `/cdn-cgi/image/<options>/<path>` from the local file
   (`rewriteCdnCgiImage`, sets both `req.url` and `req.originalUrl`).

### Part 2, uncommitted

6. **Alt text hidden only while loading.** `NextImageClient` and `ImgWithFallback` set
   `color: transparent` until the image loads (previously only while a blur placeholder was
   active). On failure the alt text shows again; `ImgWithFallback` first retries the original
   file. An image that already finished (loaded or failed) before mount is detected through
   `img.complete`. `NextImageClient` listens for errors with a native listener, not an
   `onError` prop, because vinext's `next/image` re-assigns `img.src` when `onError` is passed.
7. **`createCloudflareImageLoader({ minWidth = 160, localPassthrough = true })`** from
   `cloudflare-next-intl/image-loader`. Returns `/cdn-cgi/image/width=<max(width, minWidth)>,format=auto[,quality=q]/<path>`,
   or the original `src` in development or when `NEXT_PUBLIC_LOCAL` is set. No consumer uses
   it yet (hive's `image-loader.ts` is still hand-written).

## What must still hold (check each)

Package level:
- `npm test` in the package passes with the coverage thresholds (100% for these files).
- `npx tsc --noEmit -p tsconfig.json`, eslint on `src`, `npm run check:exports`,
  `npm run check:size` all pass.
- Existing behaviour from 0.14.3 that must not change:
  - Remote, `data:` and `blob:` srcs pass through untouched; `.svg` srcs are unoptimized.
  - `placeholder="blur"` still shows the blur background until load and removes it after.
  - A user `style.color` is restored after load (not left transparent).
  - Multiple formats render `<picture>` with one `<source>` per extra format, in the
    configured order, and `ImgWithFallback` falls back to the original on error.
  - Size variants: an `<Image width>` resolves to the closest generated width.
  - Metadata URLs (`openGraph`, `twitter`, `icons`) are rewritten to generated assets when
    `optimizeMetadata` is on, and left alone when it is off.
  - A custom loader that throws falls back to the original `src` (`safeLoader`).
  - `dev: false` (default) does not run the optimizer scan on `vite` dev; dev still serves
    pages that import `next/image` (virtual modules always resolve).
  - Turning off `pruneOriginalsFromBuild` / `pruneUnusedFromBuild` keeps those files.

Consumer level, for every app above that builds:
- The build succeeds. Note the log line `image-optimizer: pruned N ...` and compare N with a
  build against `0.14.3` (install it into a temp copy or swap `node_modules/cloudflare-next-intl`
  for `npm pack cloudflare-next-intl@0.14.3`, then restore).
- No pruned file is still referenced. For each file the build removed, grep the repo
  (excluding `node_modules`, `dist`, `.git`, `public/generated`) for its name and confirm the
  only uses are `<Image src=...>` (original pruning) or none at all (unused pruning). Any other
  use is a regression.
  - Lists without building: `collectUnusedImages(root, DEFAULT_OPTIONS.dirs)` and
    `getPrunableOriginalPaths(await classifyImageUsages(root), manifest.images, true)` from
    `cloudflare-next-intl/image-optimizer`.
- In the preview, on every reachable page (scroll to the bottom for lazy images): every
  `<img>` ends with `complete && naturalWidth > 0`, and no image request returns 4xx/5xx.
  Count pre-existing broken images (files that never existed) separately; they are not
  regressions. Known ones: `/icons/logo-512.svg` in pistemapper and portfolio,
  `/icons/512.png` in portfolio.
- First-render check (the original bug): in hive, the sidebar arrow
  (`src/components/dashboard/Sidebar/Sidebar.tsx`, `/images/navbar/arrow_icon.png`) must
  request `/generated/images/navbar/arrow_icon.webp` (through `/cdn-cgi/image/...`), never
  the `.png`.
- Alt text while loading: with network throttling (Slow 3G), images that are still loading
  have computed `color: rgba(0, 0, 0, 0)`; after load, the element's own style is back. Make
  one image fail (e.g. change its `src` attribute to a missing file) and check the alt text
  becomes visible.

## Report format

For the package and each app: what you ran, pass/fail, and for each failure the exact
command or page, the observed vs expected result, and whether it also fails on `0.14.3`
(only failures that do not happen on `0.14.3` are regressions). Known failures that already
happen on `0.14.3`: CRV `delete_account_page_content.test.tsx` (1 test) and hive
`useInfiniteScrollSentinel.noOverflow.test.tsx` (2 tests). inflalite `main` needed the
backend peer stubs from commit `b062ea8`.
