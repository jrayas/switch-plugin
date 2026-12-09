import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DesiredState } from './rules.ts';
import type { Owned } from './state.ts';

export type Json = Record<string, unknown>;

export class SettingsError extends Error {}

export interface Change {
  kind: 'plugin' | 'skill' | 'mcp';
  key: string;
  from: unknown;
  to: unknown;
}

/** The file's text (null when it does not exist) and its parsed object. */
export function readSettings(file: string): { text: string | null; json: Json } {
  if (!existsSync(file)) return { text: null, json: {} };
  const text = readFileSync(file, 'utf8');
  if (text.trim() === '') return { text, json: {} };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new SettingsError(`${file} is not valid JSON, so it was left untouched: ${(e as Error).message}`);
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new SettingsError(`${file} is not a JSON object, so it was left untouched`);
  }
  return { text, json: json as Json };
}

export function serialise(json: Json): string {
  return JSON.stringify(json, null, 2) + '\n';
}

/** Writes through a temporary file and a rename, so a crash never leaves half a file. */
export function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export function removeFile(file: string): void {
  if (existsSync(file)) unlinkSync(file);
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};
}

function asStringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * Works out the new settings object. Only keys the tool owns are touched:
 * - a desired entry is set (and becomes owned);
 * - an entry the tool wrote earlier but no longer wants is removed, unless the
 *   user has changed it since, in which case it is left alone and no longer owned;
 * - everything else in the file (permissions, hooks, other plugins) stays as it is.
 */
export function plan(current: Json, desired: DesiredState, owned: Owned): { next: Json; changes: Change[]; owned: Owned } {
  const next: Json = structuredClone(current);
  const changes: Change[] = [];
  const nextOwned: Owned = { plugin: {}, skill: {}, mcp: [] };

  // enabledPlugins
  const hadPlugins = 'enabledPlugins' in current;
  const plugins = asRecord(current.enabledPlugins);
  for (const [id, wrote] of Object.entries(owned.plugin)) {
    if (id in desired.plugins) continue;
    if (plugins[id] === wrote) {
      changes.push({ kind: 'plugin', key: id, from: plugins[id], to: undefined });
      delete plugins[id];
    }
  }
  for (const [id, on] of Object.entries(desired.plugins)) {
    if (plugins[id] !== on) changes.push({ kind: 'plugin', key: id, from: plugins[id], to: on });
    plugins[id] = on;
    nextOwned.plugin[id] = on;
  }
  if (Object.keys(plugins).length > 0) next.enabledPlugins = plugins;
  else if (!hadPlugins || Object.keys(asRecord(current.enabledPlugins)).length > 0) delete next.enabledPlugins;

  // skillOverrides
  const hadSkills = 'skillOverrides' in current;
  const skills = asRecord(current.skillOverrides);
  for (const [name, wrote] of Object.entries(owned.skill)) {
    if (name in desired.skills) continue;
    if (skills[name] === wrote) {
      changes.push({ kind: 'skill', key: name, from: skills[name], to: undefined });
      delete skills[name];
    }
  }
  for (const [name, state] of Object.entries(desired.skills)) {
    if (skills[name] !== state) changes.push({ kind: 'skill', key: name, from: skills[name], to: state });
    skills[name] = state;
    nextOwned.skill[name] = state;
  }
  if (Object.keys(skills).length > 0) next.skillOverrides = skills;
  else if (!hadSkills || Object.keys(asRecord(current.skillOverrides)).length > 0) delete next.skillOverrides;

  // disabledMcpjsonServers
  const hadMcp = 'disabledMcpjsonServers' in current;
  let mcp = asStringList(current.disabledMcpjsonServers);
  const want = new Set(desired.mcpDisabled);
  for (const server of owned.mcp) {
    if (want.has(server)) continue;
    if (mcp.includes(server)) {
      changes.push({ kind: 'mcp', key: server, from: 'disabled', to: undefined });
      mcp = mcp.filter((s) => s !== server);
    }
  }
  for (const server of desired.mcpDisabled) {
    if (!mcp.includes(server)) {
      changes.push({ kind: 'mcp', key: server, from: undefined, to: 'disabled' });
      mcp.push(server);
    }
    nextOwned.mcp.push(server);
  }
  if (mcp.length > 0) next.disabledMcpjsonServers = mcp;
  else if (!hadMcp || asStringList(current.disabledMcpjsonServers).length > 0) delete next.disabledMcpjsonServers;

  nextOwned.mcp.sort();
  return { next, changes, owned: nextOwned };
}

export function describeChange(c: Change): string {
  const label = c.kind === 'plugin' ? 'plugin' : c.kind === 'skill' ? 'skill' : 'MCP server';
  if (c.kind === 'mcp') return c.to === 'disabled' ? `${label} ${c.key}: off` : `${label} ${c.key}: no longer turned off by rules`;
  if (c.to === undefined) return `${label} ${c.key}: rule removed (was ${String(c.from)})`;
  const to = c.kind === 'plugin' ? (c.to ? 'on' : 'off') : String(c.to);
  const from = c.from === undefined ? 'not set' : c.kind === 'plugin' ? (c.from ? 'on' : 'off') : String(c.from);
  return `${label} ${c.key}: ${from} -> ${to}`;
}
