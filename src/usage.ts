import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeConfigDir } from './paths.ts';
import type { ToolEvent } from './state.ts';

export type Classified = Pick<ToolEvent, 'source_kind' | 'source'>;

/** Plugin names (without the @marketplace part) from a set of ids, longest first so prefixes resolve correctly. */
function namesOf(ids: Iterable<string>): string[] {
  return [...new Set([...ids].map((id) => id.split('@')[0]!))].sort((a, b) => b.length - a.length);
}

/**
 * Works out which plugin, skill or MCP server a tool call belongs to. Returns null for built-in tools,
 * which are not tracked. Rules, checked against the plugin docs on 9 Dec 2026:
 * - `mcp__plugin_<plugin>_<server>__<tool>` is a tool of a plugin's bundled MCP server (credited to the plugin);
 * - `mcp__<server>__<tool>` is a user or project MCP server;
 * - the Skill tool's input names the skill, `plugin:skill` for a plugin's skill;
 * - the Task/Agent tool's `subagent_type` is `plugin:agent` for a plugin's agent.
 * Plugin names with several marketplaces cannot be told apart here, so the bare name is stored
 * and resolved to ids when reporting.
 */
export function classify(tool: string, input: unknown, pluginNames: string[] = []): Classified | null {
  const inp = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (tool.startsWith('mcp__')) {
    const rest = tool.slice('mcp__'.length);
    const server = rest.split('__')[0] ?? '';
    if (server.startsWith('plugin_')) {
      const body = server.slice('plugin_'.length);
      const match = pluginNames.find((n) => body === n || body.startsWith(n + '_'));
      return { source_kind: 'plugin', source: match ?? body.split('_')[0]! };
    }
    return server ? { source_kind: 'mcp', source: server } : null;
  }
  if (tool === 'Skill') {
    const name = typeof inp.skill === 'string' ? inp.skill : typeof inp.command === 'string' ? inp.command : '';
    if (!name) return null;
    const i = name.indexOf(':');
    return i > 0 ? { source_kind: 'plugin', source: name.slice(0, i) } : { source_kind: 'skill', source: name };
  }
  if (tool === 'Task' || tool === 'Agent') {
    const t = typeof inp.subagent_type === 'string' ? inp.subagent_type : '';
    const i = t.indexOf(':');
    return i > 0 ? { source_kind: 'plugin', source: t.slice(0, i) } : null;
  }
  return null;
}

export { namesOf };

function readEnabled(file: string): Record<string, boolean> {
  try {
    if (!existsSync(file)) return {};
    const j = JSON.parse(readFileSync(file, 'utf8')) as { enabledPlugins?: Record<string, unknown> };
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(j.enabledPlugins ?? {})) if (typeof v === 'boolean') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/**
 * Plugin ids switched on for a project the way Claude Code layers settings:
 * user, then project, then local (later wins).
 */
export function enabledPluginsFor(root: string): string[] {
  const merged = {
    ...readEnabled(join(claudeConfigDir(), 'settings.json')),
    ...readEnabled(join(root, '.claude', 'settings.json')),
    ...readEnabled(join(root, '.claude', 'settings.local.json')),
  };
  return Object.entries(merged)
    .filter(([, on]) => on)
    .map(([id]) => id)
    .sort();
}
