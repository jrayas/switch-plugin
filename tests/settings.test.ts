import { describe, expect, test } from 'bun:test';
import { plan } from '../src/settings.ts';
import { emptyOwned } from '../src/state.ts';

const want = (plugins: Record<string, boolean> = {}, mcpDisabled: string[] = [], skills: Record<string, any> = {}) => ({ plugins, skills, mcpDisabled });

describe('plan', () => {
  test('adds desired keys and leaves everything else alone', () => {
    const current = { permissions: { allow: ['Bash(ls)'] }, enabledPlugins: { 'mine@m': true } };
    const r = plan(current, want({ 'a@m': false }), emptyOwned());
    expect(r.next).toEqual({ permissions: { allow: ['Bash(ls)'] }, enabledPlugins: { 'mine@m': true, 'a@m': false } });
    expect(r.owned.plugin).toEqual({ 'a@m': false });
    expect(r.changes).toHaveLength(1);
  });
  test('removes a key it wrote once the rule is gone', () => {
    const owned = { ...emptyOwned(), plugin: { 'a@m': false } };
    const r = plan({ enabledPlugins: { 'a@m': false } }, want(), owned);
    expect(r.next).toEqual({});
    expect(r.owned.plugin).toEqual({});
  });
  test('keeps a key the user changed after the tool wrote it', () => {
    const owned = { ...emptyOwned(), plugin: { 'a@m': false } };
    const r = plan({ enabledPlugins: { 'a@m': true } }, want(), owned);
    expect(r.next).toEqual({ enabledPlugins: { 'a@m': true } });
    expect(r.changes).toHaveLength(0);
    expect(r.owned.plugin).toEqual({});
  });
  test('MCP servers: adds and removes only its own', () => {
    const owned = { ...emptyOwned(), mcp: ['old'] };
    const r = plan({ disabledMcpjsonServers: ['user', 'old'] }, want({}, ['new']), owned);
    expect(r.next.disabledMcpjsonServers).toEqual(['user', 'new']);
    expect(r.owned.mcp).toEqual(['new']);
  });
  test('skills are written as overrides', () => {
    const r = plan({}, want({}, [], { pdf: 'off' }), emptyOwned());
    expect(r.next).toEqual({ skillOverrides: { pdf: 'off' } });
  });
  test('no changes when already in step', () => {
    const r = plan({ enabledPlugins: { 'a@m': true } }, want({ 'a@m': true }), emptyOwned());
    expect(r.changes).toHaveLength(0);
  });
});
