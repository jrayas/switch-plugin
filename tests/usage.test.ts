import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classify } from '../src/usage.ts';
import { recordToolEvent } from '../src/state.ts';
import { runCli, sandbox, type Sandbox } from './helpers.ts';

let sb: Sandbox;
afterEach(() => sb?.cleanup());
const at = (s: Sandbox) => ['--path', s.project];
const DAY = 86400000;

describe('classify', () => {
  test('plugin MCP tools go to the plugin, longest name first', () => {
    expect(classify('mcp__plugin_asana_asana__create_task', {}, ['asana'])).toEqual({ source_kind: 'plugin', source: 'asana' });
    expect(classify('mcp__plugin_claude_mem_search__q', {}, ['claude_mem', 'claude'])).toEqual({ source_kind: 'plugin', source: 'claude_mem' });
  });
  test('plain MCP tools go to the server', () => {
    expect(classify('mcp__postgres__query', {})).toEqual({ source_kind: 'mcp', source: 'postgres' });
  });
  test('Skill tool: plugin skills credit the plugin, others are skills', () => {
    expect(classify('Skill', { skill: 'obsidian:markdown' })).toEqual({ source_kind: 'plugin', source: 'obsidian' });
    expect(classify('Skill', { skill: 'pdf' })).toEqual({ source_kind: 'skill', source: 'pdf' });
  });
  test('agents from plugins count; built-in tools are not tracked', () => {
    expect(classify('Task', { subagent_type: 'feature-dev:code-reviewer' })).toEqual({ source_kind: 'plugin', source: 'feature-dev' });
    expect(classify('Task', { subagent_type: 'general-purpose' })).toBeNull();
    expect(classify('Bash', { command: 'ls' })).toBeNull();
  });
});

async function hook(sb: Sandbox, payload: unknown) {
  const proc = Bun.spawn(['sh', join(import.meta.dir, '..', 'hooks', 'run.sh'), 'hook', 'post-tool-use'], {
    stdin: new Blob([JSON.stringify(payload)]),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, PC_HOME: sb.home, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR! },
  });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { stdout, code };
}

describe('PostToolUse hook, usage and prune', () => {
  test('records plugin use silently and ignores built-ins', async () => {
    sb = sandbox(['obsidian@obsidian-skills']);
    const a = await hook(sb, { session_id: 's1', cwd: sb.project, tool_name: 'Skill', tool_input: { skill: 'obsidian:markdown' } });
    const b = await hook(sb, { session_id: 's1', cwd: sb.project, tool_name: 'Bash', tool_input: {} });
    expect(a).toEqual({ stdout: '', code: 0 });
    expect(b).toEqual({ stdout: '', code: 0 });
    const u = await runCli(['usage', ...at(sb)]);
    expect(u.stdout).toContain('obsidian');
    expect(u.stdout).not.toContain('Bash');
  });

  test('trackUsage false stops recording', async () => {
    sb = sandbox();
    mkdirSync(sb.home, { recursive: true });
    writeFileSync(join(sb.home, 'rules.json'), JSON.stringify({ defaults: { applyOnStart: true, trackUsage: false } }));
    await hook(sb, { cwd: sb.project, tool_name: 'Skill', tool_input: { skill: 'a:b' } });
    expect((await runCli(['usage', ...at(sb)])).stdout).toContain('No data yet');
  });

  test('hook never fails on junk input', async () => {
    sb = sandbox();
    const proc = Bun.spawn(['sh', join(import.meta.dir, '..', 'hooks', 'run.sh'), 'hook', 'post-tool-use'], {
      stdin: new Blob(['{{nope']), stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PC_HOME: sb.home },
    });
    expect(await proc.exited).toBe(0);
  });

  test('usage reports no data, then counts', async () => {
    sb = sandbox();
    expect((await runCli(['usage', ...at(sb)])).stdout).toContain('No data yet');
    recordToolEvent({ project: sb.project, session_id: 's', tool: 'x', source_kind: 'plugin', source: 'a' });
    recordToolEvent({ project: sb.project, session_id: 's', tool: 'x', source_kind: 'plugin', source: 'a' });
    const u = await runCli(['usage', ...at(sb)]);
    expect(u.stdout).toMatch(/2\s+a/);
  });

  test('prune lists enabled plugins with no recent use', async () => {
    sb = sandbox();
    sb.writeSettings({ enabledPlugins: { 'used@m': true, 'idle@m': true, 'off@m': false } });
    recordToolEvent({ project: sb.project, session_id: 's', tool: 'x', source_kind: 'plugin', source: 'used' }, Date.now() - 40 * DAY);
    recordToolEvent({ project: sb.project, session_id: 's', tool: 'x', source_kind: 'plugin', source: 'used' });
    const r = await runCli(['prune', ...at(sb)]);
    expect(r.stdout).toContain('pc set idle@m off');
    expect(r.stdout).not.toContain('used@m');
    expect(r.stdout).not.toContain('off@m off');
  });

  test('prune with no data says so; --delete-old removes old rows', async () => {
    sb = sandbox();
    expect((await runCli(['prune', ...at(sb)])).stdout).toContain('No data yet');
    recordToolEvent({ project: sb.project, session_id: 's', tool: 'x', source_kind: 'plugin', source: 'a' }, Date.now() - 400 * DAY);
    const r = await runCli(['prune', '--delete-old', '--days', '180']);
    expect(r.stdout).toContain('Deleted 1 usage record');
  });
});
