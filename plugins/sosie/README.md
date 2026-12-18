# Sosie's plugin

Sosie's MCP server, and a skill that tells the agent how to read a database or an API through Sosie. In Claude Code,
Copilot CLI and VS Code, two hooks as well. The plugin starts no Sosie and holds no credentials: you start Sosie in
your own terminal, as the [README](../../README.md) says.

## What it runs

Everything the plugin runs of Sosie is one published package, `@sosie/cli`, at the version `mcp.json` pins. That is
the plugin's own version in `plugin.json`: a test fails when the two differ, and each release moves both.

- **The MCP server** is `npx -y @sosie/cli@<version> mcp`.
- **The hooks** are the Node scripts in [`hooks/`](hooks/), in this folder. They import only Node's own modules.
- **The scan** when a session ends is [`hooks/scan.mjs`](hooks/scan.mjs). It runs
  `npx -y @sosie/cli@<version> scan` on the session's files, with the version it reads from `mcp.json`. It runs from
  the plugin's data folder, not the project's, so a `@sosie/cli` in the project's `node_modules` cannot run instead.

`@sosie/cli` depends on `@sosie/core` and the six sources (`@sosie/postgres`, `@sosie/mysql`, `@sosie/mongodb`,
`@sosie/sqlserver`, `@sosie/rest`, `@sosie/graphql`) at exactly its own version, never a range. So one version of
the CLI runs one version of Sosie's code. CI publishes all eight packages from this repository's tag `v<version>`,
with npm provenance: `npm audit signatures` checks it, and `npm view @sosie/cli@<version> dependencies` lists them.
Their other dependencies are other authors' npm packages, which npm resolves within the ranges in each package's
`package.json`, under [`packages/`](../../packages/).

## What the hooks read and write

| When | Hook | Reads | Writes |
| --- | --- | --- | --- |
| A session starts | [`session-start.mjs`](hooks/session-start.mjs) | Which Sosies are running, from `$SOSIE_HOME/running/`; the project's `sosie.yml`; what earlier scans found | What it reported, in the plugin's data folder |
| A session ends in Claude Code or Copilot CLI; a turn ends in VS Code (`Stop`) | [`session-end.mjs`](hooks/session-end.mjs), then [`scan.mjs`](hooks/scan.mjs) | The session's transcript, and the folder beside it: Claude Code's subagent transcripts and long tool results, or Copilot CLI's session folder | What the scan found, in `scans/` in the plugin's data folder |

`$SOSIE_HOME` is `~/.sosie` unless you set it. The plugin's data folder is the one Claude Code or Copilot CLI keeps
for the plugin, or `$SOSIE_HOME/plugin` in VS Code.

The scan runs only when Sosie has faked values on this machine, so that there is a store to compare with. `sosie
scan` reads each file of the session, passing over `.git`, `node_modules` and binary files, and compares its words,
by keyed hash, with the real values in Sosie's stores in `$SOSIE_HOME`. For each real value it finds, it keeps the
file, the line and the field the value came from (`users.email`), never the value, in a file only you can read. The
next session tells you. The scan sends nothing anywhere: npx reaches npm only to download `@sosie/cli` when it is
not in npm's cache.

Cursor and Codex load the MCP server and the skill, but run no hooks from a plugin in this format.
