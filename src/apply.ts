import { readFileSync, existsSync } from 'node:fs';
import { detectProfiles } from './detect.ts';
import { localSettingsPath, projectRoot } from './paths.ts';
import { loadRules, resolveDesired, type Rules } from './rules.ts';
import { plan, readSettings, removeFile, serialise, writeAtomic, type Change } from './settings.ts';
import { getOwned, lastUndoable, markUndone, recordApply, type Owned } from './state.ts';

export interface ApplyResult {
  root: string;
  file: string;
  profiles: string[];
  projectKey?: string;
  detected: string[];
  auto: boolean;
  changes: Change[];
  written: boolean;
  logId?: number;
}

/** Brings one project's settings.local.json in line with the rules. */
export function applyProject(
  cwd: string,
  opts: { dryRun?: boolean; trigger?: 'cli' | 'session-start'; rules?: Rules } = {},
): ApplyResult {
  const root = projectRoot(cwd);
  const file = localSettingsPath(root);
  const rules = opts.rules ?? loadRules();
  const { profiles: detected } = detectProfiles(rules, root);
  const { desired, profiles, projectKey, auto } = resolveDesired(rules, root, detected);
  const { text, json } = readSettings(file);
  const ownedBefore = getOwned(root);
  const { next, changes, owned } = plan(json, desired, ownedBefore);
  const base: ApplyResult = { root, file, profiles, projectKey, detected, auto, changes, written: false };
  if (opts.dryRun) return base;
  // Nothing to write. Ownership is left as is; the next real write settles it.
  if (changes.length === 0) return base;
  const after = serialise(next);
  writeAtomic(file, after);
  const logId = recordApply({
    project: root,
    trigger: opts.trigger ?? 'cli',
    changed: changes,
    beforeContent: text,
    afterContent: after,
    ownedBefore,
    ownedAfter: owned,
  });
  return { ...base, written: true, logId };
}

export type UndoResult =
  | { ok: true; root: string; file: string; restored: 'previous' | 'removed'; logId: number }
  | { ok: false; root: string; file: string; reason: string };

/** Puts back the file as it was before the last write, if nobody has changed it since. */
export function undoProject(cwd: string): UndoResult {
  const root = projectRoot(cwd);
  const file = localSettingsPath(root);
  const row = lastUndoable(root);
  if (!row) return { ok: false, root, file, reason: 'nothing to undo for this project' };
  const current = existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (current !== row.after_content) {
    return { ok: false, root, file, reason: `${file} has changed since the last apply, so undo was refused to keep your edits` };
  }
  if (row.before_content === null) removeFile(file);
  else writeAtomic(file, row.before_content);
  markUndone(row.id, root, JSON.parse(row.owned_before) as Owned);
  return { ok: true, root, file, restored: row.before_content === null ? 'removed' : 'previous', logId: row.id };
}
