import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { applyProject, undoProject } from './apply.ts';
import { detectProfiles } from './detect.ts';
import { installedPlugins } from './inventory.ts';
import { localSettingsPath, normalisePath, projectRoot } from './paths.ts';
import { loadRules, resolveDesired, saveRules, type Rules } from './rules.ts';
import { describeChange, plan, readSettings } from './settings.ts';
import { dailyPluginUsage, firstEventTs, getOwned, trackedProjects, usageSince } from './state.ts';
import { enabledPluginsFor } from './usage.ts';

const DAY = 86400000;
const WINDOW = 30;

export class ApiError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

function norm(project: unknown): string {
  if (typeof project !== 'string' || !project) throw new ApiError('project is required');
  return projectRoot(normalisePath(project));
}

/** Every plugin id the page should list for a project, with where its state comes from. */
export function buildState(projectPath: string) {
  const root = norm(projectPath);
  const rules = loadRules();
  const { profiles: detected, hits } = detectProfiles(rules, root);
  const { desired, profiles, projectKey, auto } = resolveDesired(rules, root, detected);
  const file = localSettingsPath(root);
  const { json } = readSettings(file);
  const owned = getOwned(root);
  const { changes } = plan(json, desired, owned);

  const effective = new Set(enabledPluginsFor(root));
  const installed = installedPlugins() ?? new Set<string>();
  const ids = new Set<string>([...installed, ...Object.keys(desired.plugins), ...effective]);
  const since = Date.now() - WINDOW * DAY;
  const today = Math.floor(Date.now() / DAY);
  const daily = new Map<string, number[]>();
  for (const r of dailyPluginUsage(root, since)) {
    const arr = daily.get(r.source) ?? new Array(WINDOW).fill(0);
    const idx = r.day - (today - WINDOW + 1);
    if (idx >= 0 && idx < WINDOW) arr[idx] += r.calls;
    daily.set(r.source, arr);
  }
  const last = new Map(usageSince(since, root).map((r) => [`${r.source_kind}:${r.source}`, r.last_ts]));
  const rule = projectKey ? rules.projects[projectKey] : undefined;
  const plugins = [...ids]
    .sort()
    .map((id) => {
      const name = id.split('@')[0]!;
      const days = daily.get(name) ?? new Array(WINDOW).fill(0);
      const calls = days.reduce((a, b) => a + b, 0);
      const fromProfile = profiles.find((p) => rules.profiles[p]?.plugins && id in rules.profiles[p]!.plugins!);
      const source = rule?.overrides?.plugins && id in rule.overrides.plugins ? 'rule' : fromProfile ? `profile:${fromProfile}` : 'user';
      return {
        id,
        name,
        marketplace: id.split('@')[1] ?? '',
        installed: installed.has(id),
        on: effective.has(id),
        wanted: id in desired.plugins ? desired.plugins[id] : null,
        source,
        calls,
        lastTs: last.get(`plugin:${name}`) ?? null,
        daily: days,
      };
    });
  return {
    project: { path: root, name: basename(root), profiles, detected, hits: hits.map((h) => h.name ?? h.profile), auto, hasRule: !!projectKey },
    plugins,
    changes: changes.map((c) => ({ kind: c.kind, key: c.key, text: describeChange(c) })),
    profiles: Object.fromEntries(Object.entries(rules.profiles).map(([n, s]) => [n, Object.entries(s.plugins ?? {}).map(([id, on]) => ({ id, on }))])),
    projects: listProjects(rules, root),
    tracking: rules.defaults.trackUsage !== false,
    trackedSince: firstEventTs(root),
    since: new Date(Date.now() - WINDOW * DAY).toISOString().slice(0, 10),
  };
}

function listProjects(rules: Rules, current: string) {
  const paths = new Set<string>([current, ...Object.keys(rules.projects), ...trackedProjects()]);
  return [...paths]
    .filter((p) => existsSync(p))
    .map((p) => {
      const rule = rules.projects[p];
      const on = enabledPluginsFor(p);
      const used = new Set(usageSince(Date.now() - WINDOW * DAY, p).filter((r) => r.source_kind === 'plugin').map((r) => r.source));
      const idle = firstEventTs(p) === null ? 0 : on.filter((id) => !used.has(id.split('@')[0]!)).length;
      return { path: p, name: basename(p), profiles: rule?.profiles ?? [], enabled: on.length, idle };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

type Body = Record<string, unknown>;

/** The write endpoints. Each reuses the same rules and apply code as the command line. */
export function handleAction(action: string, body: Body): unknown {
  const rules = loadRules();
  const str = (k: string) => {
    const v = body[k];
    if (typeof v !== 'string' || !v) throw new ApiError(`${k} is required`);
    return v;
  };
  const pluginId = (k = 'id') => {
    const v = str(k);
    if (!/^[^@\s]+@[^@\s]+$/.test(v)) throw new ApiError(`"${v}" is not a plugin id like name@marketplace`);
    return v;
  };
  switch (action) {
    case 'plugin': {
      const root = norm(body.project);
      const id = pluginId();
      const rule = (rules.projects[root] ??= {});
      const over = (rule.overrides ??= {});
      const plugins = { ...(over.plugins ?? {}) };
      if (body.on === null) delete plugins[id];
      else if (typeof body.on === 'boolean') plugins[id] = body.on;
      else throw new ApiError('on must be true, false or null');
      if (Object.keys(plugins).length) over.plugins = plugins;
      else delete over.plugins;
      saveRules(rules);
      return buildState(root);
    }
    case 'apply': {
      const root = norm(body.project);
      const r = applyProject(root, { dryRun: body.dryRun === true, trigger: 'cli', rules });
      return { ...buildState(root), result: { written: r.written, changes: r.changes.map(describeChange) } };
    }
    case 'undo': {
      const root = norm(body.project);
      const r = undoProject(root);
      if (!r.ok) throw new ApiError(r.reason, 409);
      return { ...buildState(root), result: { restored: r.restored } };
    }
    case 'profile-plugin': {
      const name = str('name');
      const id = pluginId();
      if (!rules.profiles[name]) throw new ApiError(`no profile called "${name}"`, 404);
      const plugins = { ...(rules.profiles[name]!.plugins ?? {}) };
      if (body.on === null) delete plugins[id];
      else if (typeof body.on === 'boolean') plugins[id] = body.on;
      else throw new ApiError('on must be true, false or null');
      rules.profiles[name]!.plugins = plugins;
      saveRules(rules);
      return buildState(norm(body.project));
    }
    case 'profile-add': {
      const name = str('name');
      if (!/^[\w .-]{1,40}$/.test(name)) throw new ApiError('profile names use letters, numbers, spaces, dots and dashes');
      rules.profiles[name] ??= {};
      saveRules(rules);
      return buildState(norm(body.project));
    }
    case 'profile-use': {
      const root = norm(body.project);
      const name = str('name');
      if (!rules.profiles[name]) throw new ApiError(`no profile called "${name}"`, 404);
      const rule = (rules.projects[root] ??= {});
      const set = new Set(rule.profiles ?? []);
      if (body.use === false) set.delete(name);
      else set.add(name);
      rule.profiles = [...set];
      saveRules(rules);
      return buildState(root);
    }
    case 'auto': {
      const root = norm(body.project);
      if (typeof body.on !== 'boolean') throw new ApiError('on must be true or false');
      rules.projects[root] = { ...(rules.projects[root] ?? {}), auto: body.on };
      saveRules(rules);
      return buildState(root);
    }
    default:
      throw new ApiError(`unknown action "${action}"`, 404);
  }
}

const PAGE = join(import.meta.dir, '..', 'web', 'index.html');

export interface UiServer {
  url: string;
  token: string;
  port: number;
  stop(): void;
}

/**
 * Serves the page and its API on 127.0.0.1 only. Writes need the per-run token, and the Host and
 * Origin headers must be this server's own, so another web page cannot drive it.
 */
export function startUi(opts: { port?: number; defaultProject: string }): UiServer {
  const token = randomBytes(18).toString('hex');
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: opts.port ?? 4747,
    fetch(req) {
      const url = new URL(req.url);
      const self = `127.0.0.1:${server.port}`;
      const hostOk = req.headers.get('host') === self || req.headers.get('host') === `localhost:${server.port}`;
      if (!hostOk) return new Response('Forbidden', { status: 403 });
      const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      try {
        if (req.method === 'GET' && url.pathname === '/') {
          const html = readFileSync(PAGE, 'utf8').replace('/*__PC_BOOT__*/', `window.__PC__=${JSON.stringify({ token, project: opts.defaultProject })};`);
          return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
        }
        if (req.method === 'GET' && url.pathname === '/api/state') {
          return json(buildState(url.searchParams.get('project') || opts.defaultProject));
        }
        if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
          const origin = req.headers.get('origin');
          if (origin && origin !== `http://${self}` && origin !== `http://localhost:${server.port}`) return json({ error: 'Forbidden origin' }, 403);
          if (req.headers.get('x-pc-token') !== token) return json({ error: 'Missing or wrong token. Reload the page.' }, 403);
          return req.json().then(
            (body) => {
              try {
                return json(handleAction(url.pathname.slice('/api/'.length), body as Body));
              } catch (e) {
                return fail(e);
              }
            },
            () => json({ error: 'Body must be JSON' }, 400),
          );
        }
        return new Response('Not found', { status: 404 });
      } catch (e) {
        return fail(e);
      }
      function fail(e: unknown) {
        if (e instanceof ApiError) return json({ error: e.message }, e.status);
        return json({ error: (e as Error).message }, 500);
      }
    },
  });
  return { url: `http://127.0.0.1:${server.port}/`, token, port: server.port as number, stop: () => server.stop(true) };
}
