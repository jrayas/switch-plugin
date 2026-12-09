import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDb } from '../src/state.ts';
import { normalisePath } from '../src/paths.ts';

export interface Sandbox {
  home: string;
  project: string;
  settingsFile: string;
  readSettings(): Record<string, any> | null;
  writeSettings(v: unknown): void;
  cleanup(): void;
}

/** A fresh PC_HOME, CLAUDE_CONFIG_DIR and git project for each test. */
export function sandbox(installed: string[] = []): Sandbox {
  const base = normalisePath(mkdtempSync(join(tmpdir(), 'pc-test-')));
  const home = join(base, 'pc-home');
  const claude = join(base, 'claude');
  const project = join(base, 'proj');
  mkdirSync(join(project, '.git'), { recursive: true });
  mkdirSync(join(claude, 'plugins'), { recursive: true });
  writeFileSync(
    join(claude, 'plugins', 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: Object.fromEntries(installed.map((id) => [id, [{ scope: 'user' }]])) }),
  );
  process.env.PC_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = claude;
  closeDb();
  const settingsFile = join(project, '.claude', 'settings.local.json');
  return {
    home,
    project,
    settingsFile,
    readSettings: () => (existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : null),
    writeSettings: (v) => {
      mkdirSync(join(project, '.claude'), { recursive: true });
      writeFileSync(settingsFile, typeof v === 'string' ? v : JSON.stringify(v, null, 2) + '\n');
    },
    cleanup: () => {
      closeDb();
      rmSync(base, { recursive: true, force: true });
    },
  };
}

/** Runs the CLI in-process and captures what it prints. */
export async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const { main } = await import('../src/cli.ts');
  let stdout = '';
  let stderr = '';
  const ow = process.stdout.write.bind(process.stdout);
  const ew = process.stderr.write.bind(process.stderr);
  (process.stdout as any).write = (s: string) => ((stdout += s), true);
  (process.stderr as any).write = (s: string) => ((stderr += s), true);
  try {
    const code = await main(args);
    return { code, stdout, stderr };
  } finally {
    (process.stdout as any).write = ow;
    (process.stderr as any).write = ew;
  }
}
