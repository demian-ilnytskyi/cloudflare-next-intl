import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

function wranglerPackage(rootDir: string): string {
    try {
        return createRequire(join(rootDir, 'package.json')).resolve('wrangler/package.json');
    } catch {
        throw new Error('wrangler is not installed in this project. Run `npm install -D wrangler`.');
    }
}

export function requireFromWrangler<T>(rootDir: string, name: string): T {
    const miniflare = createRequire(wranglerPackage(rootDir)).resolve('miniflare');
    return createRequire(miniflare)(name) as T;
}

export function startWrangler(rootDir: string, args: string[], env: Record<string, string> = {}): { child: ChildProcess; output: () => string; stop: () => Promise<void> } {
    const packagePath = wranglerPackage(rootDir);
    const { bin } = JSON.parse(readFileSync(packagePath, 'utf8'));
    const child = spawn(process.execPath, [join(dirname(packagePath), bin.wrangler), ...args], {
        cwd: rootDir,
        env: { ...process.env, CLOUDFLARE_ENV: undefined, WRANGLER_SEND_METRICS: 'false', ...env },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: string[] = [];
    child.stdout?.on('data', (chunk) => chunks.push(String(chunk)));
    child.stderr?.on('data', (chunk) => chunks.push(String(chunk)));
    const kill = () => {
        try {
            process.kill(-child.pid!, 'SIGTERM');
        } catch {
            return;
        }
    };
    const onSignal = () => {
        kill();
        process.exit(130);
    };
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    process.once('exit', kill);
    for (const signal of STOP_SIGNALS) process.once(signal, onSignal);
    return {
        child,
        output: () => chunks.join(''),
        stop: async () => {
            kill();
            await closed;
            process.off('exit', kill);
            for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
        },
    };
}
