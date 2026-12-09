import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeConfigDir } from './paths.ts';

/**
 * The plugin ids Claude Code says are installed, read from
 * <config>/plugins/installed_plugins.json. Returns null when the file is missing
 * or unreadable, so callers can warn instead of failing.
 */
export function installedPlugins(): Set<string> | null {
  const file = join(claudeConfigDir(), 'plugins', 'installed_plugins.json');
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const source =
      raw && typeof raw.plugins === 'object' && raw.plugins !== null && !Array.isArray(raw.plugins)
        ? (raw.plugins as Record<string, unknown>)
        : raw;
    return new Set(Object.keys(source).filter((k) => k.includes('@')));
  } catch {
    return null;
  }
}
