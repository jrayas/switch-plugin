import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { recordToolEvent } from '../src/state.ts';
import { startUi, type UiServer } from '../src/ui.ts';
import { runCli, sandbox, type Sandbox } from './helpers.ts';

let sb: Sandbox;
let ui: UiServer | undefined;
afterEach(() => {
  ui?.stop();
  ui = undefined;
  sb?.cleanup();
});

const post = (u: UiServer, name: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(u.url + 'api/' + name, { method: 'POST', headers: { 'content-type': 'application/json', 'x-pc-token': u.token, ...headers }, body: JSON.stringify(body) });

describe('pc ui server', () => {
  test('serves the page with its token and the project state', async () => {
    sb = sandbox(['obsidian@obsidian-skills', 'a@m']);
    recordToolEvent({ project: sb.project, session_id: 's', tool: 'Skill', source_kind: 'plugin', source: 'obsidian' });
    ui = startUi({ port: 0, defaultProject: sb.project });
    const html = await (await fetch(ui.url)).text();
    expect(html).toContain(ui.token);
    expect(html).not.toContain('/*__PC_BOOT__*/');
    const s = (await (await fetch(ui.url + 'api/state?project=' + encodeURIComponent(sb.project))).json()) as any;
    expect(s.project.path).toBe(sb.project);
    const o = s.plugins.find((p: any) => p.id === 'obsidian@obsidian-skills');
    expect(o.calls).toBe(1);
    expect(o.daily).toHaveLength(30);
    expect(s.trackedSince).toBeGreaterThan(0);
  });

  test('writes need the token and a local origin', async () => {
    sb = sandbox();
    ui = startUi({ port: 0, defaultProject: sb.project });
    const body = { project: sb.project, id: 'a@m', on: false };
    expect((await fetch(ui.url + 'api/plugin', { method: 'POST', body: JSON.stringify(body) })).status).toBe(403);
    expect((await post(ui, 'plugin', body, { 'x-pc-token': 'wrong' })).status).toBe(403);
    expect((await post(ui, 'plugin', body, { origin: 'http://evil.example' })).status).toBe(403);
    expect((await post(ui, 'plugin', body)).status).toBe(200);
  });

  test('set a rule, apply it, then undo it', async () => {
    sb = sandbox(['a@m']);
    ui = startUi({ port: 0, defaultProject: sb.project });
    const set = (await (await post(ui, 'plugin', { project: sb.project, id: 'a@m', on: false })).json()) as any;
    expect(set.plugins.find((p: any) => p.id === 'a@m').wanted).toBe(false);
    expect(set.changes).toHaveLength(1);
    expect(existsSync(sb.settingsFile)).toBe(false);

    const applied = (await (await post(ui, 'apply', { project: sb.project })).json()) as any;
    expect(applied.result.written).toBe(true);
    expect(applied.changes).toHaveLength(0);
    expect(sb.readSettings()).toEqual({ enabledPlugins: { 'a@m': false } });

    const undone = await post(ui, 'undo', { project: sb.project });
    expect(undone.status).toBe(200);
    expect(existsSync(sb.settingsFile)).toBe(false);
    expect((await post(ui, 'undo', { project: sb.project })).status).toBe(409);
  });

  test('profiles and rules made in the page match the command line', async () => {
    sb = sandbox();
    ui = startUi({ port: 0, defaultProject: sb.project });
    await post(ui, 'profile-add', { project: sb.project, name: 'web' });
    await post(ui, 'profile-plugin', { project: sb.project, name: 'web', id: 'v@m', on: true });
    await post(ui, 'profile-use', { project: sb.project, name: 'web' });
    const st = await runCli(['status', '--path', sb.project]);
    expect(st.stdout).toContain('plugin v@m: on');
    const s = (await (await post(ui, 'auto', { project: sb.project, on: true })).json()) as any;
    expect(s.project.auto).toBe(true);
  });

  test('bad input is a clear 4xx, not a crash', async () => {
    sb = sandbox();
    ui = startUi({ port: 0, defaultProject: sb.project });
    expect((await post(ui, 'plugin', { project: sb.project, id: 'nomarket', on: true })).status).toBe(400);
    expect((await post(ui, 'plugin', { project: sb.project, id: 'a@m', on: 'yes' })).status).toBe(400);
    expect((await post(ui, 'profile-plugin', { project: sb.project, name: 'nope', id: 'a@m', on: true })).status).toBe(404);
    expect((await post(ui, 'frobnicate', {})).status).toBe(404);
    const bad = await fetch(ui.url + 'api/plugin', { method: 'POST', headers: { 'x-pc-token': ui.token }, body: '{{' });
    expect(bad.status).toBe(400);
  });
});
