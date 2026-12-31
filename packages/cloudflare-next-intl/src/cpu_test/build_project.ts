import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const OUTPUT_LENGTH = 3000;

export async function buildProject(rootDir: string): Promise<void> {
    const packageFile = join(rootDir, 'package.json');
    const { scripts = {} } = existsSync(packageFile) ? JSON.parse(readFileSync(packageFile, 'utf8')) as { scripts?: Record<string, string> } : {};
    if (!scripts.build) throw new Error('package.json has no "build" script. Add it, or build the project yourself and use --no-build.');
    let output = '';
    const child = spawn('npm', ['run', 'build'], { cwd: rootDir, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output = (output + data).slice(-OUTPUT_LENGTH); });
    const code = await new Promise<number | null>((resolve, reject) => child.on('error', reject).on('close', resolve));
    if (code !== 0) throw new Error(`The build failed:\n${output}`);
}
