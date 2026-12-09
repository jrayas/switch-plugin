import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectProfiles, matches } from '../src/detect.ts';
import { emptyRules, RulesError, validateRules } from '../src/rules.ts';
import { runCli, sandbox, type Sandbox } from './helpers.ts';

let sb: Sandbox;
afterEach(() => sb?.cleanup());

const at = (s: Sandbox) => ['--path', s.project];

/** An Obsidian plugin project: manifest.json plus obsidian in package.json. */
function obsidianProject(s: Sandbox) {
  writeFileSync(join(s.project, 'manifest.json'), '{"id":"x"}');
  writeFileSync(join(s.project, 'package.json'), '{"devDependencies":{"obsidian":"latest"}}');
}

async function obsidianRules() {
  await runCli(['profile', 'add', 'obsidian']);
  await runCli(['set', 'obsidian@obsidian-skills', 'on', '--profile', 'obsidian']);
  await runCli(['detect', 'add', 'obsidian', 'manifest.json', '--contains', 'package.json=obsidian', '--name', 'Obsidian plugin']);
}

describe('matches', () => {
  test('every condition must hold', () => {
    sb = sandbox();
    obsidianProject(sb);
    expect(matches(sb.project, { profile: 'p', match: { anyFile: ['manifest.json'], contains: [{ file: 'package.json', text: 'obsidian' }] } })).toBe(true);
    expect(matches(sb.project, { profile: 'p', match: { anyFile: ['manifest.json'], contains: [{ file: 'package.json', text: 'react' }] } })).toBe(false);
    expect(matches(sb.project, { profile: 'p', match: { allFiles: ['manifest.json', 'missing.txt'] } })).toBe(false);
  });
  test('glob patterns, skipping node_modules', () => {
    sb = sandbox();
    mkdirSync(join(sb.project, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(sb.project, 'node_modules', 'x', 'a.py'), '');
    expect(matches(sb.project, { profile: 'p', match: { anyFile: ['**/*.py'] } })).toBe(false);
    mkdirSync(join(sb.project, 'src'));
    writeFileSync(join(sb.project, 'src', 'main.py'), '');
    expect(matches(sb.project, { profile: 'p', match: { anyFile: ['**/*.py'] } })).toBe(true);
  });
  test('validation rejects an empty match or unknown profile', () => {
    expect(() => validateRules({ profiles: { p: {} }, detectors: [{ match: {}, profile: 'p' }] })).toThrow(RulesError);
    expect(() => validateRules({ detectors: [{ match: { anyFile: ['a'] }, profile: 'nope' }] })).toThrow(/unknown profile/);
  });
  test('detectProfiles lists each profile once', () => {
    sb = sandbox();
    obsidianProject(sb);
    const rules = emptyRules();
    rules.profiles.o = {};
    rules.detectors = [
      { profile: 'o', match: { anyFile: ['manifest.json'] } },
      { profile: 'o', match: { anyFile: ['package.json'] } },
    ];
    expect(detectProfiles(rules, sb.project).profiles).toEqual(['o']);
  });
});

describe('pc suggest and auto', () => {
  test('suggest only suggests; nothing applies until saved', async () => {
    sb = sandbox();
    obsidianProject(sb);
    await obsidianRules();
    const s = await runCli(['suggest', ...at(sb)]);
    expect(s.stdout).toContain('Obsidian plugin');
    expect(s.stdout).toContain('pc suggest --save');
    await runCli(['apply', ...at(sb)]);
    expect(sb.readSettings()).toBeNull();

    await runCli(['suggest', '--save', ...at(sb)]);
    await runCli(['apply', ...at(sb)]);
    expect(sb.readSettings()).toEqual({ enabledPlugins: { 'obsidian@obsidian-skills': true } });
  });

  test('saved detected profiles go first so the project still wins', async () => {
    sb = sandbox();
    obsidianProject(sb);
    await obsidianRules();
    await runCli(['profile', 'add', 'quiet']);
    await runCli(['set', 'obsidian@obsidian-skills', 'off', '--profile', 'quiet']);
    await runCli(['profile', 'use', 'quiet', ...at(sb)]);
    await runCli(['suggest', '--save', ...at(sb)]);
    await runCli(['apply', ...at(sb)]);
    expect(sb.readSettings()).toEqual({ enabledPlugins: { 'obsidian@obsidian-skills': false } });
  });

  test('auto on for one project applies detected profiles', async () => {
    sb = sandbox();
    obsidianProject(sb);
    await obsidianRules();
    await runCli(['auto', 'on', ...at(sb)]);
    await runCli(['apply', ...at(sb)]);
    expect(sb.readSettings()).toEqual({ enabledPlugins: { 'obsidian@obsidian-skills': true } });
    // Turning auto off removes what it added.
    await runCli(['auto', 'off', ...at(sb)]);
    await runCli(['apply', ...at(sb)]);
    expect(sb.readSettings()).toEqual({});
  });

  test('auto on --all, and a project can opt out', async () => {
    sb = sandbox();
    obsidianProject(sb);
    await obsidianRules();
    await runCli(['auto', 'on', '--all']);
    const st = await runCli(['status', ...at(sb)]);
    expect(st.stdout).toContain('Detected: obsidian (auto on)');
    await runCli(['auto', 'off', ...at(sb)]);
    const st2 = await runCli(['status', ...at(sb)]);
    expect(st2.stdout).toContain('auto off');
  });

  test('detect list and remove', async () => {
    sb = sandbox();
    await obsidianRules();
    expect((await runCli(['detect', 'list'])).stdout).toContain('1. Obsidian plugin');
    await runCli(['detect', 'remove', '1']);
    expect((await runCli(['detect', 'list'])).stdout).toContain('no detectors');
    expect((await runCli(['detect', 'remove', '5'])).code).toBe(2);
  });
});
