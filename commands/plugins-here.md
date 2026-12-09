---
description: Show which plugins, skills and MCP servers this project should have, and what differs
allowed-tools: Bash(pc:*)
---
Run `pc status $ARGUMENTS` with the Bash tool from the project folder.

Then summarise for the user in a few lines:
- which profile(s) apply to this project
- anything that differs between the rules and the project's settings
- if something differs, suggest `pc apply` and then `/reload-plugins`

If the `pc` command is not found, tell the user to run `bun link` inside the switch-plugin folder once.
