# switch-plugin

Turn Claude Code plugins, skills and MCP servers on or off per project, from one rules file.

`pc` keeps your rules in `~/.plugin-controller/rules.json` and writes them into each project's
`.claude/settings.local.json` (the personal, git-ignored settings file Claude Code already reads).
It only touches the entries it wrote itself, so your own settings in that file are left alone.

## Install (macOS or Linux, needs Bun 1.2 or later)

Get [Bun](https://bun.sh) first, then:

```sh
git clone https://github.com/jrayas/switch-plugin.git
cd switch-plugin
bun install                 # dev tools only (types, TypeScript)
sh scripts/install-cli.sh   # puts `pc` next to bun, so it is on your PATH
pc init                     # creates ~/.plugin-controller/rules.json
```

Optional: the Claude Code plugin, which applies your rules when a session starts, counts plugin use and adds `/plugins-here`.

```sh
claude plugin marketplace add jrayas/switch-plugin
claude plugin install switch-plugin@switch-plugin
```

The `pc` command and the dashboard work on their own. The plugin hooks need `sh`, so on Windows use WSL.

## Everyday use

```sh
cd path/to/your/project
pc status                                # what this project wants, and what apply would change
pc set frontend-design@claude-plugins-official off
pc apply                                 # writes .claude/settings.local.json
pc undo                                  # puts the file back as it was
```

Then run `/reload-plugins` in Claude Code (or start a new session). Plugin changes do not load mid-session without it.

Profiles let several projects share a set of rules:

```sh
pc profile add web
pc set frontend-design@claude-plugins-official on --profile web
pc mcp postgres off --profile web
pc skill pdf name-only --profile web
pc profile use web                       # this project now uses the web profile
pc apply
```

Rules are layered: profiles in the order given (later wins), then the project's own overrides.
A project with no entry uses `defaults.profile`, if set. See `rules.example.json`.

## Automatic picking

Detectors match a project by its files and point to a profile. By default `pc` only suggests; nothing changes until you say so.

```sh
pc profile add obsidian
pc set obsidian@obsidian-skills on --profile obsidian
pc detect add obsidian manifest.json --contains package.json=obsidian --name "Obsidian plugin"

pc suggest            # which profiles this project's files point to
pc suggest --save     # add them to this project, then: pc apply
pc auto on            # or: apply detected profiles here automatically
pc auto on --all      # ...or in every project that has no setting of its own
```

A detector holds when every condition holds: `anyFile` (one exists; `*` globs work, `node_modules`, `.git`, `dist`,
`build`, `.venv` and `vendor` are skipped), `allFiles`, and each `contains` (file includes the text).
Detected profiles sit underneath a project's own profiles and overrides, so your own choices always win.
With auto off, a new session in a matching project shows a one-line hint instead.

## Dashboard

```sh
pc ui              # opens http://127.0.0.1:4747 for the project you are in
pc ui --no-open --port 5000
```

A page with a mascot that rolls about while idle, thinks while `pc` works and hops when something is written. It has a switch board for the plugins in a project (with a 30-day usage strip for each), a map of your projects and profiles, profile editing (drag a plugin onto a profile), pending changes with Apply and Undo, and the list of unused plugins. It uses the same rules file and the same safe write and undo as the command line, so the two always agree.

It listens on 127.0.0.1 only. Changes need a one-time token that the page gets when `pc ui` serves it, and requests from other websites are refused. Opening `web/index.html` straight from the folder shows the same page with sample data, which makes a good showcase. The mascot stops moving if your system asks for reduced motion.

## Usage tracking

With the plugin installed, a PostToolUse hook counts when a session uses a plugin's skill, agent or MCP tool, or one of your own skills or MCP servers. It runs only for those tool calls (not Bash, Read, Edit and so on), stores just the tool name, the plugin, skill or server, the project folder and the time, and stays on your Mac in `~/.plugin-controller/usage.db`.

```sh
pc usage                  # this project, last 30 days
pc usage --days 7 --all   # every project, last week
pc prune                  # plugins that are on here but unused, each with its `pc set ... off` line
pc prune --delete-old     # delete records older than 180 days
```

`pc prune` never changes anything. Tracking cannot see plugins that work through hooks, slash commands, LSP servers or output styles, so check before switching one off. Turn tracking off with `"defaults": { "trackUsage": false }` in rules.json.

How a call is credited (checked against the plugin docs, 9 Dec 2026): `mcp__plugin_<plugin>_<server>__<tool>` goes to the plugin, `mcp__<server>__<tool>` to that server, the Skill tool's `plugin:skill` to the plugin, and an agent's `plugin:agent` to the plugin. Slash commands are not tool calls, so they are not counted.

## What it changes

| Rules field | Settings key it writes |
| --- | --- |
| `plugins` | `enabledPlugins` (`"name@marketplace": true/false`) |
| `skills` | `skillOverrides` (`on`, `name-only`, `user-invocable-only`, `off`); plugin skills follow their plugin |
| `mcpDisabled` / `mcpEnabled` | `disabledMcpjsonServers` (servers from the project's `.mcp.json`) |

Safety:
- Writes are atomic (temporary file, then rename).
- A settings file that is not valid JSON is never touched.
- An entry the tool wrote is removed only if it still holds the value the tool wrote.
- Every write is logged in `~/.plugin-controller/usage.db` with the file before and after; `pc undo` refuses if you have edited the file since.
- The SessionStart hook always exits 0, so it can never block a session. Set `"defaults": { "applyOnStart": false }` to turn it off.

## Development

```sh
bun test           # 52 tests; each uses its own temporary PC_HOME and project
bun run typecheck
```


## Privacy

Everything stays on your computer. Rules live in `~/.plugin-controller/rules.json` and usage counts in `~/.plugin-controller/usage.db`.
Nothing is sent anywhere. Usage records hold only a tool name, the plugin, skill or server it belongs to, the project folder and a time.

## Licence

MIT. See `LICENSE`.
