import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { runCli, sandbox, type Sandbox } from './helpers.ts';

let sb: Sandbox;
afterEach(() => sb?.cleanup());

const at = (s: Sandbox) => ['--path', s.project];

describe('pc end to end', () => {
  test('set, apply, status, undo', async () => {
    sb = sandbox(['a@m']);
    expect((await runCli(['set', 'a@m', 'off', ...at(sb)])).code).toBe(0);
    const applied = await runCli(['apply', ...at(sb)]);
    expect(applied.code).toBe(0);
    expect(applied.stdout).toContain('/reload-plugins');
    expect(sb.readSettings()).toEqual({ enabledPlugins: { 'a@m': false } });

    const status = await runCli(['status', ...at(sb)]);
    expect(status.stdout).toContain('In step');

    const undo = await runCli(['undo', ...at(sb)]);
    expect(undo.code).toBe(0);
    expect(existsSync(sb.settingsFile)).toBe(false);
  });

  test('dry run writes nothing', async () => {
    sb = sandbox();
    await runCli(['set', 'a@m', 'on', ...at(sb)]);
    const r = await runCli(['apply', '--dry-run', ...at(sb)]);
    expect(r.stdout).toContain('Would change');
    expect(sb.readSettings()).toBeNull();
  });

  test('keeps the rest of an existing settings file and undo restores it exactly', async () => {
    sb = sandbox();
    const original = '{\n    "permissions": {"allow": ["Bash(ls)"]}\n}\n';
    sb.writeSettings(original);
    await runCli(['set', 'a@m', 'off', ...at(sb)]);
    await runCli(['apply', ...at(sb)]);
    expect(sb.readSettings()).toEqual({ permissions: { allow: ['Bash(ls)'] }, enabledPlugins: { 'a@m': false } });
    await runCli(['undo', ...at(sb)]);
    expect(readFileSync(sb.settingsFile, 'utf8')).toBe(original);
  });

  test('undo refuses when the file changed since', async () => {
    sb = sandbox();
    await runCli(['set', 'a@m', 'off', ...at(sb)]);
    await runCli(['apply', ...at(sb)]);
    sb.writeSettings({ enabledPlugins: { 'a@m': false }, model: 'opus' });
    const r = await runCli(['undo', ...at(sb)]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('refused');
    expect(sb.readSettings()).toEqual({ enabledPlugins: { 'a@m': false }, model: 'opus' });
  });

  test('an invalid settings file is left untouched', async () => {
    sb = sandbox();
    sb.writeSettings('{ not json');
    await runCli(['set', 'a@m', 'off', ...at(sb)]);
    const r = await runCli(['apply', ...at(sb)]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('left untouched');
    expect(readFileSync(sb.settingsFile, 'utf8')).toBe('{ not json');
  });

  test('profiles: add, set, use, apply', async () => {
    sb = sandbox();
    await runCli(['profile', 'add', 'web']);
    await runCli(['set', 'a@m', 'on', '--profile', 'web']);
    await runCli(['mcp', 'db', 'off', '--profile', 'web']);
    await runCli(['skill', 'pdf', 'name-only', '--profile', 'web']);
    expect((await runCli(['profile', 'use', 'web', ...at(sb)])).code).toBe(0);
    await runCli(['apply', ...at(sb)]);
    expect(sb.readSettings()).toEqual({
      enabledPlugins: { 'a@m': true },
      skillOverrides: { pdf: 'name-only' },
      disabledMcpjsonServers: ['db'],
    });
    const list = await runCli(['profile', 'list']);
    expect(list.stdout.trim()).toBe('web');
  });

  test('removing a rule removes only the key the tool wrote', async () => {
    sb = sandbox();
    sb.writeSettings({ enabledPlugins: { 'mine@m': true } });
    await runCli(['profile', 'add', 'p']);
    await runCli(['set', 'a@m', 'off', '--profile', 'p']);
    await runCli(['profile', 'use', 'p', ...at(sb)]);
    await runCli(['apply', ...at(sb)]);
    const rules = JSON.parse(readFileSync(join(sb.home, 'rules.json'), 'utf8'));
    rules.profiles.p = {};
    writeFileSync(join(sb.home, 'rules.json'), JSON.stringify(rules));
    await runCli(['apply', ...at(sb)]);
    expect(sb.readSettings()).toEqual({ enabledPlugins: { 'mine@m': true } });
  });

  test('set warns when a plugin is not installed', async () => {
    sb = sandbox(['other@m']);
    const r = await runCli(['set', 'a@m', 'on', ...at(sb)]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('not installed');
  });

  test('bad usage exits 2', async () => {
    sb = sandbox();
    expect((await runCli(['set', 'nomarket', 'on'])).code).toBe(2);
    expect((await runCli(['frobnicate'])).code).toBe(2);
  });
});
