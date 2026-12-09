import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { runCli, sandbox, type Sandbox } from './helpers.ts';

let sb: Sandbox;
afterEach(() => sb?.cleanup());

const ROOT = join(import.meta.dir, '..');

/** Runs the real hook command as Claude Code would: run.sh with JSON on stdin. */
async function runHook(input: unknown, env: Record<string, string>) {
  const proc = Bun.spawn(['sh', join(ROOT, 'hooks', 'run.sh'), 'hook', 'session-start'], {
    stdin: new Blob([typeof input === 'string' ? input : JSON.stringify(input)]),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...env },
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}

describe('SessionStart hook', () => {
  test('applies the rules and tells the user to reload', async () => {
    sb = sandbox();
    await runCli(['set', 'a@m', 'off', '--path', sb.project]);
    const env = { PC_HOME: sb.home, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR! };
    const r = await runHook({ session_id: 's1', cwd: sb.project, hook_event_name: 'SessionStart', source: 'startup' }, env);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(out.systemMessage).toContain('/reload-plugins');
    expect(sb.readSettings()).toEqual({ enabledPlugins: { 'a@m': false } });

    // Second start: already in step, so it stays silent.
    const again = await runHook({ cwd: sb.project }, env);
    expect(again.code).toBe(0);
    expect(again.stdout).toBe('');
  });

  test('stays silent with no rules file', async () => {
    sb = sandbox();
    const r = await runHook({ cwd: sb.project }, { PC_HOME: sb.home });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
  });

  test('never fails the session, even with broken rules or input', async () => {
    sb = sandbox();
    mkdirSync(sb.home, { recursive: true });
    writeFileSync(join(sb.home, 'rules.json'), '{ broken');
    const r = await runHook('not json at all', { PC_HOME: sb.home });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('switch-plugin');
  });

  test('respects applyOnStart false', async () => {
    sb = sandbox();
    await runCli(['set', 'a@m', 'off', '--path', sb.project]);
    const rulesFile = join(sb.home, 'rules.json');
    const rules = JSON.parse(await Bun.file(rulesFile).text());
    rules.defaults.applyOnStart = false;
    writeFileSync(rulesFile, JSON.stringify(rules));
    const r = await runHook({ cwd: sb.project }, { PC_HOME: sb.home });
    expect(r.code).toBe(0);
    expect(sb.readSettings()).toBeNull();
  });
});

describe('SessionStart hook with detectors', () => {
  test('hints when a project matches but auto is off', async () => {
    sb = sandbox();
    writeFileSync(join(sb.project, 'manifest.json'), '{}');
    await runCli(['profile', 'add', 'obsidian']);
    await runCli(['set', 'obsidian@obsidian-skills', 'on', '--profile', 'obsidian']);
    await runCli(['detect', 'add', 'obsidian', 'manifest.json']);
    const r = await runHook({ cwd: sb.project }, { PC_HOME: sb.home });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).systemMessage).toContain('pc suggest --save');
    expect(sb.readSettings()).toBeNull();
  });

  test('applies detected profiles when auto is on', async () => {
    sb = sandbox();
    writeFileSync(join(sb.project, 'manifest.json'), '{}');
    await runCli(['profile', 'add', 'obsidian']);
    await runCli(['set', 'obsidian@obsidian-skills', 'on', '--profile', 'obsidian']);
    await runCli(['detect', 'add', 'obsidian', 'manifest.json']);
    await runCli(['auto', 'on', '--all']);
    const r = await runHook({ cwd: sb.project }, { PC_HOME: sb.home });
    expect(JSON.parse(r.stdout).systemMessage).toContain('/reload-plugins');
    expect(sb.readSettings()).toEqual({ enabledPlugins: { 'obsidian@obsidian-skills': true } });
  });
});
