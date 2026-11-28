# Changelog

## 0.2.1 - 2026-11-28

- `exact` trigger option (`amem learn/edit --exact`, MCP `memory_learn.exact`): the rule fires only on its
  own kw/cmd/path/tool triggers, never on words it shares with the request.
- `amem edit --scope <scope> [--project <key>]` gives the new scope its key the way `learn` does (current
  repo or `--project`, OS, model family), so a node never ends up in a project scope without a project.

## 0.2.0 - 2026-11-28

- Windows installer (`Memi-Setup-0.2.0.exe`): bundles Node.js 24 LTS, runs Memi as the Windows
  service `memi` (WinSW, virtual account `NT SERVICE\memi`, automatic start, restart on failure),
  optionally adds `amem` to the system PATH. Upgrades keep the configuration and the memory.
- JSON configuration file (`%ProgramData%\Memi\config.json` when installed): data folder, network
  (host, port, allowed host names, remote access guard, request size), proxy on/off, default
  identity, recall budgets and thresholds, duplicate merging, diary retention. Validated on load:
  unknown keys and wrong types are reported. New commands `amem config [check|path|defaults]`
  and `amem version`.
- `/health` reports the version.
- Renamed to Memi (Agentic Memory); PolyForm Noncommercial 1.0.0 license.
- Detailed READMEs in English and Italian.

## 0.1.0 - 2026-11-28

- First version: memory graph in SQLite, Claude Code hooks, MCP (stdio and HTTP), REST, API proxy,
  CLI `amem`, static export.
