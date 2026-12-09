import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Detector, Rules } from './rules.ts';

const SKIP = /(^|\/)(node_modules|\.git|dist|build|\.venv|vendor)\//;
const MAX_SCANNED = 5000;
const MAX_READ = 1024 * 1024;

/** True when the pattern names an existing file; `*` patterns are scanned, skipping heavy folders. */
function present(root: string, pattern: string): boolean {
  if (!pattern.includes('*')) return existsSync(join(root, pattern));
  const glob = new Bun.Glob(pattern);
  let n = 0;
  for (const hit of glob.scanSync({ cwd: root, dot: true, onlyFiles: false, followSymlinks: false })) {
    if (++n > MAX_SCANNED) return false;
    if (!SKIP.test(hit)) return true;
  }
  return false;
}

function fileIncludes(root: string, file: string, text: string): boolean {
  const p = join(root, file);
  try {
    if (!existsSync(p) || !statSync(p).isFile() || statSync(p).size > MAX_READ) return false;
    return readFileSync(p, 'utf8').includes(text);
  } catch {
    return false;
  }
}

export function matches(root: string, d: Detector): boolean {
  const m = d.match;
  if (m.anyFile?.length && !m.anyFile.some((f) => present(root, f))) return false;
  if (m.allFiles?.length && !m.allFiles.every((f) => present(root, f))) return false;
  if (m.contains?.length && !m.contains.every((c) => fileIncludes(root, c.file, c.text))) return false;
  return true;
}

/** Profiles whose detectors match this project root, in detector order, without repeats. */
export function detectProfiles(rules: Rules, root: string): { profiles: string[]; hits: Detector[] } {
  const hits = rules.detectors.filter((d) => matches(root, d));
  return { profiles: [...new Set(hits.map((d) => d.profile))], hits };
}

export function describeDetector(d: Detector): string {
  const parts: string[] = [];
  if (d.match.anyFile?.length) parts.push(`any of ${d.match.anyFile.join(', ')}`);
  if (d.match.allFiles?.length) parts.push(`all of ${d.match.allFiles.join(', ')}`);
  for (const c of d.match.contains ?? []) parts.push(`${c.file} contains "${c.text}"`);
  return `${d.name ? d.name + ': ' : ''}${parts.join(' and ')} -> profile ${d.profile}`;
}
