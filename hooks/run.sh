#!/bin/sh
# Finds Bun even when Claude Code was started without ~/.bun/bin on PATH, then runs the CLI.
B=$(command -v bun 2>/dev/null)
if [ -z "$B" ]; then
  if [ -n "$BUN_INSTALL" ] && [ -x "$BUN_INSTALL/bin/bun" ]; then B="$BUN_INSTALL/bin/bun"; else B="$HOME/.bun/bin/bun"; fi
fi
if [ ! -x "$B" ]; then
  # Never block a session: no Bun means do nothing.
  exit 0
fi
DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
exec "$B" "$DIR/src/cli.ts" "$@"
