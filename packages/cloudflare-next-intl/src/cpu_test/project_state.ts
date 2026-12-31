import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { readMainPath } from './reference_worker.js';

// Text that every option leaves in the built Worker.
const OPTION_MARKS = {
    vinextFastStaticHit: '__cfniFastStaticHit',
    vinextStartupWarmup: '__cfniVinextWarmup',
    staticNotFound: 'cfni-not-found-locale',
};

export type PackageOption = keyof typeof OPTION_MARKS;

export interface ProjectState {
    isVinext: boolean;
    isBuildOld: boolean;
    options: Record<PackageOption, 'on' | 'not in build' | 'off'>;
}

// Plugins put changed source files back in the last seconds of a build.
const BUILD_END_MS = 60_000;

function listFiles(path: string): string[] {
    if (!existsSync(path)) return [];
    if (statSync(path).isFile()) return [path];
    return readdirSync(path, { recursive: true, encoding: 'utf8' }).map((name) => join(path, name)).filter((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
}

// True when the code of the page or a parent layout reads the request, so the page cannot be SSG.
export function readsRequest(rootDir: string, path: string): boolean {
    const withoutLocale = path.replace(/^\/[a-z]{2}(?:-[A-Za-z]{2,4})?(?=\/|$)/, '') || '/';
    return ['src/app', 'app'].some((folder) => listFiles(join(rootDir, folder)).some((file) => {
        const [, route, kind] = /^(.*?)\/?(page|layout)\.[jt]sx?$/.exec(relative(join(rootDir, folder), file).replace(/\\/g, '/')) ?? [];
        if (route === undefined) return false;
        const address = `/${route.split('/').filter((part) => part && part !== '[locale]' && !part.startsWith('(')).join('/')}`;
        const matches = kind === 'layout'
            ? [path, withoutLocale].some((target) => address === '/' || target === address || target.startsWith(`${address}/`))
            : [path, withoutLocale].includes(address);
        return matches && /\bsearchParams\b|\b(?:cookies|headers)\(/.test(readFileSync(file, 'utf8'));
    }));
}

export function readProjectState(rootDir: string, config: string): ProjectState {
    const mainPath = readMainPath(rootDir, config);
    const code = listFiles(dirname(mainPath)).filter((file) => file.endsWith('.js')).map((file) => readFileSync(file, 'utf8'));
    const configFiles = ['ts', 'mts', 'js', 'mjs'].flatMap((extension) => listFiles(join(rootDir, `vite.config.${extension}`)));
    const viteConfig = configFiles.map((file) => readFileSync(file, 'utf8')).join('\n').replace(/^\s*\/\/.*$/gm, '');
    const readOption = (name: PackageOption) => {
        if (code.some((text) => text.includes(OPTION_MARKS[name]))) return 'on';
        return new RegExp(`\\b${name}\\s*:\\s*(?!false\\b)\\S`).test(viteConfig) ? 'not in build' : 'off';
    };
    const builtAt = statSync(mainPath).mtimeMs;
    const sources = [...configFiles, ...['src', 'app', 'messages'].flatMap((name) => listFiles(join(rootDir, name)))];
    return {
        isVinext: code.some((text) => /vinext/i.test(text)),
        isBuildOld: sources.some((file) => statSync(file).mtimeMs > builtAt + BUILD_END_MS),
        options: { vinextFastStaticHit: readOption('vinextFastStaticHit'), vinextStartupWarmup: readOption('vinextStartupWarmup'), staticNotFound: readOption('staticNotFound') },
    };
}
