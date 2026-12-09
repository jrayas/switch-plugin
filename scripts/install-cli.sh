#!/bin/sh
# Puts `pc` on your PATH by linking src/cli.ts into the folder that holds bun.
set -e
DIR=$(cd "$(dirname "$0")/.." && pwd)
BUN=$(command -v bun) || { echo "bun is not installed. Get it from https://bun.sh" >&2; exit 1; }
TARGET="$(dirname "$BUN")/pc"
chmod +x "$DIR/src/cli.ts"
ln -sf "$DIR/src/cli.ts" "$TARGET"
echo "Linked $TARGET -> $DIR/src/cli.ts"
echo "Try: pc help"
