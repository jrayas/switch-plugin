import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** Where the tool keeps its own files. PC_HOME overrides it (used by tests). */
export function pcHome(): string {
  return process.env.PC_HOME ?? join(homedir(), '.plugin-controller');
}

export function rulesPath(): string {
  return join(pcHome(), 'rules.json');
}

export function dbPath(): string {
  return join(pcHome(), 'usage.db');
}

export function backupsDir(): string {
  return join(pcHome(), 'backups');
}

/** Claude Code's own config folder (respects CLAUDE_CONFIG_DIR). */
export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
}

/** Absolute, symlinks resolved when the path exists, no trailing slash. */
export function normalisePath(p: string): string {
  let abs = resolve(p);
  if (existsSync(abs)) {
    try {
      abs = realpathSync(abs);
    } catch {
      // keep the resolved path
    }
  }
  return abs.length > 1 ? abs.replace(/[\\/]+$/, '') : abs;
}

/**
 * The folder whose .claude/settings.local.json Claude Code reads for this path.
 * Inside a git repository that is the repository root; otherwise the folder itself.
 */
export function projectRoot(start: string): string {
  let dir = normalisePath(start);
  if (existsSync(dir) && !statSync(dir).isDirectory()) dir = dirname(dir);
  let cur = dir;
  while (true) {
    if (existsSync(join(cur, '.git'))) return cur;
    const parent = dirname(cur);
    if (parent === cur) return dir;
    cur = parent;
  }
}

export function localSettingsPath(root: string): string {
  return join(root, '.claude', 'settings.local.json');
}
