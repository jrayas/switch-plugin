import { afterEach, describe, expect, test } from 'bun:test';
import { emptyRules, findProjectKey, resolveDesired, RulesError, validateRules } from '../src/rules.ts';
import { sandbox, type Sandbox } from './helpers.ts';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

describe('validateRules', () => {
  test('fills in defaults', () => {
    const r = validateRules({});
    expect(r.defaults.applyOnStart).toBe(true);
    expect(r.profiles).toEqual({});
  });
  test('rejects a plugin id without a marketplace', () => {
    expect(() => validateRules({ profiles: { a: { plugins: { foo: true } } } })).toThrow(RulesError);
  });
  test('rejects a bad skill state', () => {
    expect(() => validateRules({ profiles: { a: { skills: { x: 'maybe' } } } })).toThrow(/must be one of/);
  });
  test('rejects an unknown profile in a project', () => {
    expect(() => validateRules({ projects: { '/x': { profiles: ['nope'] } } })).toThrow(/unknown profile/);
  });
});

describe('resolveDesired', () => {
  test('later profiles win, then overrides', () => {
    sb = sandbox();
    const rules = emptyRules();
    rules.profiles.web = { plugins: { 'a@m': true, 'b@m': true }, mcpDisabled: ['db'] };
    rules.profiles.quiet = { plugins: { 'b@m': false } };
    rules.projects[sb.project] = { profiles: ['web', 'quiet'], overrides: { plugins: { 'c@m': true }, mcpEnabled: ['db'] } };
    const { desired, profiles } = resolveDesired(rules, sb.project);
    expect(profiles).toEqual(['web', 'quiet']);
    expect(desired.plugins).toEqual({ 'a@m': true, 'b@m': false, 'c@m': true });
    expect(desired.mcpDisabled).toEqual([]);
  });
  test('a sub-folder uses its parent project entry', () => {
    sb = sandbox();
    const rules = emptyRules();
    rules.projects[sb.project] = { overrides: { plugins: { 'a@m': true } } };
    const sub = join(sb.project, 'src', 'deep');
    mkdirSync(sub, { recursive: true });
    expect(findProjectKey(rules, sub)).toBe(sb.project);
  });
  test('no entry falls back to the default profile', () => {
    sb = sandbox();
    const rules = emptyRules();
    rules.profiles.base = { plugins: { 'a@m': false } };
    rules.defaults.profile = 'base';
    expect(resolveDesired(rules, sb.project).desired.plugins).toEqual({ 'a@m': false });
  });
});
