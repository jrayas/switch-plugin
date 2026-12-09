#!/usr/bin/env bun
import { existsSync } from 'node:fs';
import { applyProject, undoProject } from './apply.ts';
import { describeDetector, detectProfiles } from './detect.ts';
import { installedPlugins } from './inventory.ts';
import { localSettingsPath, normalisePath, projectRoot, rulesPath } from './paths.ts';
import {
  emptyRules,
  isEmptyDesired,
  isPluginId,
  loadRules,
  resolveDesired,
  RulesError,
  saveRules,
  SKILL_STATES,
  type Detector,
  type RuleSet,
  type Rules,
  type SkillState,
} from './rules.ts';
import { describeChange, plan, readSettings, SettingsError } from './settings.ts';
import { startUi } from './ui.ts';
import { closeDb, deleteEventsBefore, firstEventTs, getOwned, recordToolEvent, usageSince } from './state.ts';
import { classify, enabledPluginsFor, namesOf } from './usage.ts';

const HELP = `pc: turn Claude Code plugins, skills and MCP servers on or off per project.

Usage:
  pc init                                 create ~/.plugin-controller/rules.json
  pc status [--path DIR]                  show the rules for this project and what would change
  pc apply [--dry-run] [--path DIR]       write the rules into .claude/settings.local.json
  pc set <name@marketplace> on|off [--profile NAME | --path DIR]
  pc skill <name> on|name-only|user-invocable-only|off [--profile NAME | --path DIR]
  pc mcp <server> on|off [--profile NAME | --path DIR]
  pc profile add <name>                   create an empty profile
  pc profile list                         list profiles
  pc profile show <name>                  print one profile
  pc profile use <name>... [--path DIR]   give this project these profiles (in order)
  pc undo [--path DIR]                    put back the file as it was before the last apply
  pc suggest [--save] [--path DIR]        profiles this project's files point to; --save adds them
  pc auto on|off [--all | --path DIR]     apply detected profiles without asking (one project, or all)
  pc detect add <profile> [file|glob]... [--contains FILE=TEXT]... [--name NAME]
  pc detect list                          list detectors, numbered
  pc detect remove <number>               remove one detector
  pc usage [--days 30] [--all] [--path DIR]   calls per plugin, skill and MCP server
  pc prune [--days 30] [--path DIR]       plugins that are on here but unused, with the command to turn each off
  pc prune --delete-old [--days 180]      delete usage records older than this many days
  pc ui [--port 4747] [--no-open]         open the dashboard in your browser (localhost only)
  pc hook session-start | post-tool-use   used by the plugin's hooks

After apply, run /reload-plugins in Claude Code (or start a new session) to load plugin changes.`;

interface Args {
  positional: string[];
  flags: Record<string, string | boolean>;
  /** Every value given for a flag, for flags that can repeat (e.g. --contains). */
  all: Record<string, string[]>;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const all: Record<string, string[]> = {};
  const BOOL = new Set(['--dry-run', '--help', '-h', '--json', '--save', '--all', '--delete-old', '--no-open']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (BOOL.has(a)) flags[a.replace(/^-+/, '')] = true;
    else if (a.startsWith('--')) {
      const body = a.slice(2);
      const eq = body.indexOf('=');
      const k = eq >= 0 ? body.slice(0, eq) : body;
      const v = eq >= 0 ? body.slice(eq + 1) : (argv[++i] ?? '');
      flags[k] = v;
      (all[k] ??= []).push(v);
    } else positional.push(a);
  }
  return { positional, flags, all };
}

function cwdFrom(args: Args): string {
  return typeof args.flags.path === 'string' && args.flags.path ? normalisePath(args.flags.path) : process.cwd();
}

function out(line = ''): void {
  process.stdout.write(line + '\n');
}

class UsageError extends Error {}

/** The rule set a `set`/`skill`/`mcp` command should edit: a profile, or this project's overrides. */
function targetSet(rules: Rules, args: Args): { set: RuleSet; where: string } {
  if (typeof args.flags.profile === 'string') {
    const name = args.flags.profile;
    if (!rules.profiles[name]) throw new UsageError(`no profile called "${name}" (create it with: pc profile add ${name})`);
    return { set: rules.profiles[name]!, where: `profile ${name}` };
  }
  const root = projectRoot(cwdFrom(args));
  const key = root;
  rules.projects[key] ??= {};
  rules.projects[key]!.overrides ??= {};
  return { set: rules.projects[key]!.overrides!, where: `project ${key}` };
}

function cmdInit(): number {
  if (existsSync(rulesPath())) {
    out(`${rulesPath()} already exists; left as it is.`);
    return 0;
  }
  saveRules(emptyRules());
  out(`Created ${rulesPath()}.`);
  return 0;
}

function cmdStatus(args: Args): number {
  const rules = loadRules();
  const root = projectRoot(cwdFrom(args));
  const file = localSettingsPath(root);
  const { profiles: detected } = detectProfiles(rules, root);
  const { desired, profiles, projectKey, auto } = resolveDesired(rules, root, detected);
  out(`Project:  ${root}`);
  out(`Settings: ${file}${existsSync(file) ? '' : ' (not created yet)'}`);
  out(`Rule:     ${projectKey ? `entry for ${projectKey}` : rules.defaults.profile ? 'none, using the default profile' : 'none'}`);
  out(`Profiles: ${profiles.length ? profiles.join(', ') : '(none)'}`);
  const unused = detected.filter((p) => !profiles.includes(p));
  if (detected.length) out(`Detected: ${detected.join(', ')} (auto ${auto ? 'on' : 'off'})`);
  if (unused.length) out(`Suggest:  pc suggest --save  (or pc auto on) to use ${unused.join(', ')}`);
  if (isEmptyDesired(desired)) out('Wanted:   nothing');
  else {
    out('Wanted:');
    for (const [id, on] of Object.entries(desired.plugins)) out(`  plugin ${id}: ${on ? 'on' : 'off'}`);
    for (const [n, s] of Object.entries(desired.skills)) out(`  skill ${n}: ${s}`);
    for (const m of desired.mcpDisabled) out(`  MCP server ${m}: off`);
  }
  const installed = installedPlugins();
  if (installed) {
    const missing = Object.keys(desired.plugins).filter((id) => !installed.has(id));
    if (missing.length) out(`Not installed: ${missing.join(', ')}`);
  }
  const { json } = readSettings(file);
  const { changes } = plan(json, desired, getOwned(root));
  if (changes.length === 0) out('In step: nothing to apply.');
  else {
    out('Apply would change:');
    for (const c of changes) out(`  ${describeChange(c)}`);
    out('Run: pc apply   then /reload-plugins in Claude Code.');
  }
  return 0;
}

function cmdApply(args: Args): number {
  const dryRun = args.flags['dry-run'] === true;
  const r = applyProject(cwdFrom(args), { dryRun, trigger: 'cli' });
  if (r.changes.length === 0) {
    out(`${r.file}: already in step, nothing written.`);
    return 0;
  }
  out(`${dryRun ? 'Would change' : 'Changed'} ${r.file}:`);
  for (const c of r.changes) out(`  ${describeChange(c)}`);
  if (!dryRun) out('Run /reload-plugins in Claude Code (or start a new session) to load plugin changes. Undo with: pc undo');
  return 0;
}

function parseOnOff(v: string | undefined): boolean {
  if (v === 'on' || v === 'true') return true;
  if (v === 'off' || v === 'false') return false;
  throw new UsageError('say on or off');
}

function cmdSet(args: Args): number {
  const [, id, state] = args.positional;
  if (!id || !isPluginId(id)) throw new UsageError('usage: pc set <name@marketplace> on|off');
  const on = parseOnOff(state);
  const rules = loadRules();
  const { set, where } = targetSet(rules, args);
  set.plugins = { ...(set.plugins ?? {}), [id]: on };
  saveRules(rules);
  out(`${where}: plugin ${id} ${on ? 'on' : 'off'}.`);
  const installed = installedPlugins();
  if (installed && !installed.has(id)) out(`Warning: ${id} is not installed, so this rule has no effect until it is.`);
  if (!args.flags.profile) out('Run pc apply to write it into this project.');
  return 0;
}

function cmdSkill(args: Args): number {
  const [, name, state] = args.positional;
  if (!name || !state || !SKILL_STATES.includes(state as SkillState)) {
    throw new UsageError(`usage: pc skill <name> ${SKILL_STATES.join('|')}`);
  }
  const rules = loadRules();
  const { set, where } = targetSet(rules, args);
  set.skills = { ...(set.skills ?? {}), [name]: state as SkillState };
  saveRules(rules);
  out(`${where}: skill ${name} ${state}. (Plugin skills follow their plugin, not this setting.)`);
  return 0;
}

function cmdMcp(args: Args): number {
  const [, server, state] = args.positional;
  if (!server) throw new UsageError('usage: pc mcp <server> on|off');
  const on = parseOnOff(state);
  const rules = loadRules();
  const { set, where } = targetSet(rules, args);
  const dis = new Set(set.mcpDisabled ?? []);
  const en = new Set(set.mcpEnabled ?? []);
  if (on) {
    dis.delete(server);
    if (!args.flags.profile) en.add(server);
  } else {
    dis.add(server);
    en.delete(server);
  }
  set.mcpDisabled = [...dis].sort();
  if (en.size) set.mcpEnabled = [...en].sort();
  else delete set.mcpEnabled;
  if (!set.mcpDisabled.length) delete set.mcpDisabled;
  saveRules(rules);
  out(`${where}: MCP server ${server} ${on ? 'on' : 'off'}.`);
  return 0;
}

function cmdProfile(args: Args): number {
  const [, sub, ...names] = args.positional;
  const rules = loadRules();
  switch (sub) {
    case 'add': {
      const name = names[0];
      if (!name) throw new UsageError('usage: pc profile add <name>');
      if (rules.profiles[name]) {
        out(`Profile ${name} already exists.`);
        return 0;
      }
      rules.profiles[name] = {};
      saveRules(rules);
      out(`Created profile ${name}.`);
      return 0;
    }
    case 'list': {
      const list = Object.keys(rules.profiles);
      out(list.length ? list.join('\n') : '(no profiles yet: pc profile add <name>)');
      return 0;
    }
    case 'show': {
      const name = names[0];
      if (!name || !rules.profiles[name]) throw new UsageError(`no profile called "${name ?? ''}"`);
      out(JSON.stringify(rules.profiles[name], null, 2));
      return 0;
    }
    case 'use': {
      if (!names.length) throw new UsageError('usage: pc profile use <name>...');
      for (const n of names) if (!rules.profiles[n]) throw new UsageError(`no profile called "${n}"`);
      const root = projectRoot(cwdFrom(args));
      rules.projects[root] = { ...(rules.projects[root] ?? {}), profiles: names };
      saveRules(rules);
      out(`project ${root}: profiles ${names.join(', ')}. Run pc apply to write them.`);
      return 0;
    }
    default:
      throw new UsageError('usage: pc profile add|list|show|use');
  }
}

function cmdUndo(args: Args): number {
  const r = undoProject(cwdFrom(args));
  if (!r.ok) {
    out(`Undo refused: ${r.reason}.`);
    return 1;
  }
  out(r.restored === 'removed' ? `Removed ${r.file} (it did not exist before).` : `Restored ${r.file} to how it was before the last apply.`);
  out('Run /reload-plugins in Claude Code to load the change.');
  return 0;
}

function cmdSuggest(args: Args): number {
  const rules = loadRules();
  const root = projectRoot(cwdFrom(args));
  const { profiles: detected, hits } = detectProfiles(rules, root);
  if (!detected.length) {
    out(rules.detectors.length ? 'No detector matches this project.' : 'No detectors yet. Add one with: pc detect add <profile> <file>');
    return 0;
  }
  out(`Project: ${root}`);
  for (const d of hits) out(`  ${describeDetector(d)}`);
  const rule = rules.projects[root];
  const current = rule?.profiles ?? [];
  const missing = detected.filter((p) => !current.includes(p));
  if (!args.flags.save) {
    if (missing.length) out(`Run pc suggest --save to add ${missing.join(', ')} to this project, then pc apply.`);
    else out('This project already uses every detected profile.');
    return 0;
  }
  if (!missing.length) {
    out('Nothing to add: this project already uses every detected profile.');
    return 0;
  }
  // Detected profiles go first so the project's own profiles and overrides still win.
  rules.projects[root] = { ...(rule ?? {}), profiles: [...missing, ...current] };
  saveRules(rules);
  out(`project ${root}: profiles ${rules.projects[root]!.profiles!.join(', ')}. Run pc apply to write them.`);
  return 0;
}

function cmdAuto(args: Args): number {
  const on = parseOnOff(args.positional[1]);
  const rules = loadRules();
  if (args.flags.all) {
    rules.defaults.autoDetect = on;
    saveRules(rules);
    out(`Auto ${on ? 'on' : 'off'} for every project without its own setting.`);
    return 0;
  }
  const root = projectRoot(cwdFrom(args));
  rules.projects[root] = { ...(rules.projects[root] ?? {}), auto: on };
  saveRules(rules);
  out(`project ${root}: auto ${on ? 'on' : 'off'}. ${on ? 'Detected profiles now apply at session start or on pc apply.' : ''}`.trim());
  return 0;
}

function cmdDetect(args: Args): number {
  const [, sub, ...rest] = args.positional;
  const rules = loadRules();
  switch (sub) {
    case 'add': {
      const [profile, ...files] = rest;
      if (!profile) throw new UsageError('usage: pc detect add <profile> [file|glob]... [--contains FILE=TEXT]');
      if (!rules.profiles[profile]) throw new UsageError(`no profile called "${profile}" (create it with: pc profile add ${profile})`);
      const contains = (args.all.contains ?? []).map((c) => {
        const eq = c.indexOf('=');
        if (eq <= 0) throw new UsageError('--contains takes FILE=TEXT, e.g. --contains package.json=obsidian');
        return { file: c.slice(0, eq), text: c.slice(eq + 1) };
      });
      if (!files.length && !contains.length) throw new UsageError('give at least one file or --contains FILE=TEXT');
      const d: Detector = { match: {}, profile };
      if (typeof args.flags.name === 'string') d.name = args.flags.name;
      if (files.length) d.match.anyFile = files;
      if (contains.length) d.match.contains = contains;
      rules.detectors.push(d);
      saveRules(rules);
      out(`Added detector ${rules.detectors.length}: ${describeDetector(d)}`);
      return 0;
    }
    case 'list': {
      if (!rules.detectors.length) out('(no detectors yet: pc detect add <profile> <file>)');
      rules.detectors.forEach((d, i) => out(`${i + 1}. ${describeDetector(d)}`));
      return 0;
    }
    case 'remove': {
      const n = Number(rest[0]);
      if (!Number.isInteger(n) || n < 1 || n > rules.detectors.length) throw new UsageError('usage: pc detect remove <number from pc detect list>');
      const [gone] = rules.detectors.splice(n - 1, 1);
      saveRules(rules);
      out(`Removed: ${describeDetector(gone!)}`);
      return 0;
    }
    default:
      throw new UsageError('usage: pc detect add|list|remove');
  }
}

const DAY = 24 * 60 * 60 * 1000;

function daysFrom(args: Args, fallback: number): number {
  const n = Number(args.flags.days ?? fallback);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError('--days takes a number above 0');
  return n;
}

function ago(ts: number): string {
  const d = Math.floor((Date.now() - ts) / DAY);
  return d <= 0 ? 'today' : d === 1 ? '1 day ago' : `${d} days ago`;
}

/** Bare plugin names from the user's plugin inventory, used to read plugin MCP tool names. */
function knownPluginNames(): string[] {
  return namesOf(installedPlugins() ?? []);
}

function cmdUsage(args: Args): number {
  const days = daysFrom(args, 30);
  const root = projectRoot(cwdFrom(args));
  const project = args.flags.all ? undefined : root;
  const rows = usageSince(Date.now() - days * DAY, project);
  out(`Usage in the last ${days} days, ${project ? root : 'all projects'}:`);
  if (!rows.length) {
    out(firstEventTs(project) === null ? 'No data yet. Tracking starts once the plugin is installed and a session uses a plugin, skill or MCP tool.' : 'Nothing used in this period.');
    return 0;
  }
  for (const kind of ['plugin', 'skill', 'mcp'] as const) {
    const group = rows.filter((r) => r.source_kind === kind);
    if (!group.length) continue;
    out(`\n${kind === 'mcp' ? 'MCP servers' : kind === 'plugin' ? 'Plugins' : 'Skills'}:`);
    for (const r of group) out(`  ${String(r.calls).padStart(5)}  ${r.source}  (last ${ago(r.last_ts)})`);
  }
  const first = firstEventTs(project);
  if (first !== null) out(`\nTracking since ${new Date(first).toISOString().slice(0, 10)}.`);
  return 0;
}

function cmdPrune(args: Args): number {
  if (args.flags['delete-old']) {
    const days = daysFrom(args, 180);
    const n = deleteEventsBefore(Date.now() - days * DAY);
    out(`Deleted ${n} usage record${n === 1 ? '' : 's'} older than ${days} days.`);
    return 0;
  }
  const days = daysFrom(args, 30);
  const root = projectRoot(cwdFrom(args));
  const first = firstEventTs(root);
  if (first === null) {
    out('No data yet for this project, so there is nothing to base a suggestion on. Use it for a while, then try again.');
    return 0;
  }
  const trackedDays = Math.floor((Date.now() - first) / DAY);
  const used = new Set(usageSince(Date.now() - days * DAY, root).filter((r) => r.source_kind === 'plugin').map((r) => r.source));
  const unused = enabledPluginsFor(root).filter((id) => !used.has(id.split('@')[0]!) && !id.startsWith('switch-plugin@'));
  out(`Project: ${root}`);
  out(`Tracked for ${trackedDays} day${trackedDays === 1 ? '' : 's'}; looking at the last ${days}.`);
  if (trackedDays < days) out(`Warning: tracking is newer than the ${days}-day window, so treat this list as a first guess.`);
  if (!unused.length) {
    out('Every plugin that is on here was used. Nothing to switch off.');
    return 0;
  }
  out('On here but not used (no skill, agent or MCP tool calls):');
  for (const id of unused) out(`  pc set ${id} off`);
  out('A plugin can still be doing work that tracking cannot see (hooks, slash commands, LSP, output styles), so check before turning one off.');
  return 0;
}

/** PostToolUse hook. Silent, fast, and always exit 0. */
async function cmdHookPostToolUse(): Promise<number> {
  try {
    const raw = await readStdin();
    const input = raw ? (JSON.parse(raw) as { tool_name?: string; tool_input?: unknown; session_id?: string; cwd?: string }) : {};
    if (!input.tool_name) return 0;
    if (existsSync(rulesPath()) && loadRules().defaults.trackUsage === false) return 0;
    const c = classify(input.tool_name, input.tool_input, knownPluginNames());
    if (!c) return 0;
    const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
    recordToolEvent({ project: projectRoot(cwd), session_id: input.session_id ?? '', tool: input.tool_name, ...c });
  } catch (e) {
    process.stderr.write(`switch-plugin: ${(e as Error).message}\n`);
  }
  return 0;
}

function openBrowser(url: string): void {
  try {
    const cmd = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : ['xdg-open', url];
    Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore' }).unref();
  } catch {
    // the URL is printed anyway
  }
}

async function cmdUi(args: Args): Promise<number> {
  const wanted = args.flags.port !== undefined ? Number(args.flags.port) : 4747;
  if (!Number.isInteger(wanted) || wanted < 0 || wanted > 65535) throw new UsageError('--port takes a number from 0 to 65535');
  const defaultProject = projectRoot(cwdFrom(args));
  let ui;
  try {
    ui = startUi({ port: wanted, defaultProject });
  } catch {
    if (args.flags.port !== undefined) throw new UsageError(`port ${wanted} is busy; pick another with --port`);
    ui = startUi({ port: 0, defaultProject });
  }
  out(`switch-plugin dashboard: ${ui.url}`);
  out(`Project: ${defaultProject}`);
  out('Only this computer can reach it. Press Ctrl+C to stop.');
  if (!args.flags['no-open']) openBrowser(ui.url);
  process.on('SIGINT', () => {
    ui.stop();
    closeDb();
    process.exit(0);
  });
  await new Promise<void>(() => {});
  return 0;
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  try {
    return await Promise.race([
      Bun.stdin.text(),
      new Promise<string>((res) => setTimeout(() => res(''), 2000)),
    ]);
  } catch {
    return '';
  }
}

/** SessionStart hook. Never blocks the session: every path ends in exit code 0. */
async function cmdHookSessionStart(): Promise<number> {
  try {
    const raw = await readStdin();
    let input: { cwd?: string } = {};
    try {
      input = raw ? JSON.parse(raw) : {};
    } catch {
      input = {};
    }
    const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
    if (!existsSync(rulesPath())) return 0;
    const rules = loadRules();
    if (!rules.defaults.applyOnStart) return 0;
    const r = applyProject(cwd, { trigger: 'session-start', rules });
    if (!r.written) {
      const unused = r.detected.filter((p) => !r.profiles.includes(p));
      if (unused.length && !r.projectKey) {
        out(
          JSON.stringify({
            systemMessage: `switch-plugin: this project looks like ${unused.join(', ')}. Run pc suggest --save && pc apply to use it, or pc auto on to do this automatically.`,
          }),
        );
      }
      return 0;
    }
    const summary = r.changes.map(describeChange).join('; ');
    out(
      JSON.stringify({
        systemMessage: `switch-plugin updated ${r.file}: ${summary}. Run /reload-plugins to load plugin changes.`,
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: `The plugin controller (pc) changed this project's plugin settings: ${summary}. Plugin changes load after /reload-plugins; suggest it if the user expects them now.`,
        },
      }),
    );
  } catch (e) {
    process.stderr.write(`switch-plugin: ${(e as Error).message}\n`);
  }
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const cmd = args.positional[0];
  try {
    if (!cmd || args.flags.help || args.flags.h || cmd === 'help') {
      out(HELP);
      return 0;
    }
    switch (cmd) {
      case 'init':
        return cmdInit();
      case 'status':
        return cmdStatus(args);
      case 'apply':
        return cmdApply(args);
      case 'set':
        return cmdSet(args);
      case 'skill':
        return cmdSkill(args);
      case 'mcp':
        return cmdMcp(args);
      case 'profile':
        return cmdProfile(args);
      case 'undo':
        return cmdUndo(args);
      case 'suggest':
        return cmdSuggest(args);
      case 'auto':
        return cmdAuto(args);
      case 'detect':
        return cmdDetect(args);
      case 'ui':
        return await cmdUi(args);
      case 'usage':
        return cmdUsage(args);
      case 'prune':
        return cmdPrune(args);
      case 'hook':
        if (args.positional[1] === 'session-start') return await cmdHookSessionStart();
        if (args.positional[1] === 'post-tool-use') return await cmdHookPostToolUse();
        return 0; // unknown hooks are ignored so a newer hooks.json never breaks a session
      default:
        throw new UsageError(`unknown command "${cmd}". Try: pc help`);
    }
  } catch (e) {
    if (e instanceof UsageError || e instanceof RulesError || e instanceof SettingsError) {
      process.stderr.write(`pc: ${e.message}\n`);
      return e instanceof UsageError ? 2 : 1;
    }
    throw e;
  } finally {
    closeDb();
  }
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
