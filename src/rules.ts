import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import { normalisePath, rulesPath } from './paths.ts';

export const SKILL_STATES = ['on', 'name-only', 'user-invocable-only', 'off'] as const;
export type SkillState = (typeof SKILL_STATES)[number];

/** What one profile or one project override says. Every part is optional. */
export interface RuleSet {
  plugins?: Record<string, boolean>;
  skills?: Record<string, SkillState>;
  mcpDisabled?: string[];
  /** Lets a later layer (usually project overrides) undo an earlier mcpDisabled entry. */
  mcpEnabled?: string[];
}

export interface ProjectRule {
  profiles?: string[];
  overrides?: RuleSet;
  auto?: boolean;
}

/**
 * Picks a profile from a project's files. Every condition given must hold:
 * anyFile (at least one exists; `*` patterns allowed), allFiles (all exist),
 * contains (each file exists and includes the text).
 */
export interface Detector {
  name?: string;
  match: { anyFile?: string[]; allFiles?: string[]; contains?: { file: string; text: string }[] };
  profile: string;
}

export interface Rules {
  profiles: Record<string, RuleSet>;
  projects: Record<string, ProjectRule>;
  detectors: Detector[];
  /** autoDetect: apply detected profiles without asking (a project's own `auto` wins). */
  defaults: { profile?: string; applyOnStart: boolean; autoDetect?: boolean; trackUsage?: boolean };
}

/** The keys the tool will make true in a project's settings.local.json. */
export interface DesiredState {
  plugins: Record<string, boolean>;
  skills: Record<string, SkillState>;
  mcpDisabled: string[];
}

export class RulesError extends Error {}

export function emptyRules(): Rules {
  return { profiles: {}, projects: {}, detectors: [], defaults: { applyOnStart: true } };
}

export function validateRules(raw: unknown): Rules {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new RulesError('rules.json must be a JSON object');
  const r = raw as Partial<Rules>;
  const rules: Rules = {
    profiles: r.profiles ?? {},
    projects: r.projects ?? {},
    detectors: r.detectors ?? [],
    defaults: { applyOnStart: true, ...(r.defaults ?? {}) },
  };
  for (const [name, set] of Object.entries(rules.profiles)) checkRuleSet(set, `profile "${name}"`);
  for (const [path, rule] of Object.entries(rules.projects)) {
    if (rule.overrides) checkRuleSet(rule.overrides, `project "${path}"`);
    for (const p of rule.profiles ?? []) {
      if (!rules.profiles[p]) throw new RulesError(`project "${path}" uses unknown profile "${p}"`);
    }
  }
  rules.detectors.forEach((d, i) => {
    const where = `detector ${i + 1}${d.name ? ` (${d.name})` : ''}`;
    if (!d || typeof d !== 'object' || !d.match) throw new RulesError(`${where}: needs a match`);
    if (!rules.profiles[d.profile]) throw new RulesError(`${where}: unknown profile "${d.profile}"`);
    const m = d.match;
    if (!m.anyFile?.length && !m.allFiles?.length && !m.contains?.length) {
      throw new RulesError(`${where}: match needs anyFile, allFiles or contains`);
    }
    for (const c of m.contains ?? []) {
      if (!c || typeof c.file !== 'string' || typeof c.text !== 'string') throw new RulesError(`${where}: contains entries need file and text`);
    }
  });
  if (rules.defaults.profile && !rules.profiles[rules.defaults.profile]) {
    throw new RulesError(`defaults.profile "${rules.defaults.profile}" is not a profile`);
  }
  return rules;
}

function checkRuleSet(set: RuleSet, where: string): void {
  for (const [id, on] of Object.entries(set.plugins ?? {})) {
    if (!isPluginId(id)) throw new RulesError(`${where}: "${id}" is not a plugin id like name@marketplace`);
    if (typeof on !== 'boolean') throw new RulesError(`${where}: plugin "${id}" must be true or false`);
  }
  for (const [name, state] of Object.entries(set.skills ?? {})) {
    if (!SKILL_STATES.includes(state)) {
      throw new RulesError(`${where}: skill "${name}" must be one of ${SKILL_STATES.join(', ')}`);
    }
  }
  if (set.mcpDisabled && !Array.isArray(set.mcpDisabled)) throw new RulesError(`${where}: mcpDisabled must be a list`);
  if (set.mcpEnabled && !Array.isArray(set.mcpEnabled)) throw new RulesError(`${where}: mcpEnabled must be a list`);
}

export function isPluginId(id: string): boolean {
  return /^[^@\s]+@[^@\s]+$/.test(id);
}

export function loadRules(): Rules {
  const file = rulesPath();
  if (!existsSync(file)) return emptyRules();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new RulesError(`${file} is not valid JSON: ${(e as Error).message}`);
  }
  return validateRules(raw);
}

export function saveRules(rules: Rules): void {
  validateRules(rules);
  const file = rulesPath();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(rules, null, 2) + '\n');
  renameSync(tmp, file);
}

/** The project entry that covers this path: an exact match, else the nearest parent folder. */
export function findProjectKey(rules: Rules, root: string): string | undefined {
  const target = normalisePath(root);
  let best: string | undefined;
  for (const key of Object.keys(rules.projects)) {
    const k = normalisePath(key);
    if (target === k || target.startsWith(k + sep) || target.startsWith(k + '/')) {
      if (!best || k.length > normalisePath(best).length) best = key;
    }
  }
  return best;
}

/** Whether detected profiles are applied for this project: its own `auto` flag, else defaults.autoDetect. */
export function autoFor(rules: Rules, root: string): boolean {
  const key = findProjectKey(rules, root);
  const own = key ? rules.projects[key]?.auto : undefined;
  return own ?? rules.defaults.autoDetect ?? false;
}

/**
 * Layers, later wins: detected profiles (only when auto is on), then the project's
 * profiles (or the default profile when it has no entry), then the project's overrides.
 * Pass `detected` (from detect.ts) to include detection; rules.ts itself never reads files.
 */
export function resolveDesired(
  rules: Rules,
  root: string,
  detected: string[] = [],
): { desired: DesiredState; profiles: string[]; projectKey?: string; auto: boolean } {
  const key = findProjectKey(rules, root);
  const rule = key ? rules.projects[key] : undefined;
  const auto = autoFor(rules, root);
  const base = rule?.profiles ?? (rules.defaults.profile ? [rules.defaults.profile] : []);
  const profiles = [...(auto ? detected.filter((p) => !base.includes(p)) : []), ...base];
  const desired: DesiredState = { plugins: {}, skills: {}, mcpDisabled: [] };
  const layers: RuleSet[] = profiles.map((p) => rules.profiles[p] ?? {});
  if (rule?.overrides) layers.push(rule.overrides);
  const mcp = new Set<string>();
  for (const layer of layers) {
    Object.assign(desired.plugins, layer.plugins ?? {});
    Object.assign(desired.skills, layer.skills ?? {});
    for (const s of layer.mcpDisabled ?? []) mcp.add(s);
    for (const s of layer.mcpEnabled ?? []) mcp.delete(s);
  }
  desired.mcpDisabled = [...mcp].sort();
  return { desired, profiles, projectKey: key, auto };
}

export function isEmptyDesired(d: DesiredState): boolean {
  return Object.keys(d.plugins).length === 0 && Object.keys(d.skills).length === 0 && d.mcpDisabled.length === 0;
}
