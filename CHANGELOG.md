# Changelog

## Unreleased

- **MCP 2026-07-28** next to the older protocol, on stdio and HTTP: `server/discover`, version, identity and
  capabilities in every request, `resultType` and server info in every result, the new error codes (unsupported
  version, missing field, header mismatch) and, on HTTP, the `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name`
  checks with their status codes. Older clients (`initialize`, 2025-11-25 back to 2024-11-05) work as before.
- **Tool list changes** reach the clients that listen: `subscriptions/listen` (a stream on HTTP), or an older client
  after `initialize` on stdio, gets `notifications/tools/list_changed` within a few seconds of a module being turned
  on or off. `tools/list` carries `ttlMs` and `cacheScope` (Claude Code refuses the list without them).
- **MCP gateway** module `mcp-gateway` 0.3.0: other MCP servers behind Memi, offered to every AI as
  `<server>__<tool>`, or through `tools_search` / `tools_call` for small models, plus `tools_run` scripts that call
  several tools and return only the result (see modules/mcp-gateway). New `amem mcp` commands.
- Modules: `mcpTools` may be a function of the module API (a list that changes); a module tool gets the call's
  context (client, capabilities, protocol era, confirmation answers), can return an MCP result as is or ask the client
  for a confirmation first (2026-07-28 `input_required`), and can answer Claude Code's permission prompt for its tools
  (`toolPermission`; the hook's `PreToolUse` matcher needs `mcp__memi__.*`). Tool titles and annotations reach the
  clients.
- `amem`: everything after `--` is passed on untouched; `--env` and `--header` can be repeated.
- A module's MCP tool list may depend on the caller (`mcpTools(api, who)`; the spec allows a list that varies by the
  request's authorization, never by connection). Each listening client is told when the list *it* gets changes.
  `mcp-gateway` 0.2.0 uses it: fixed tools for agents with a small context, HTTP servers in the service.

## 0.5.0 - 2026-11-30

- **Modules**: optional parts of Memi that each person turns on or off (`amem modules`, `amem modules
  enable|disable <id> [--machine]`, `modules.<id>.*` settings). A module can add recall text, `amem` commands, MCP
  tools and tables of its own; one that fails to load or throws is skipped and logged in `module-errors.log`.
- **Online updates** from the `production` branch: Ed25519-signed manifest, every file checked against its SHA-256
  and size, a full copy of the new version must pass `amem selftest`, files replaced one by one with rollback if the
  new version does not answer. Settings `updates.mode` (`auto` / `manual`), `updates.source`, `updates.checkHours`;
  commands `amem update [check|apply|rollback|status]`, `amem selftest`, `amem supervise`.
- The Windows service runs `amem supervise` (keeps `amem serve` running, installs the updates). The installer gives
  the service account write access to the program folder and to `%ProgramData%\Memi\state`, and removes what earlier
  online updates left (`.update`, old `app` and `modules` files) on install and uninstall.
- Memi window: new **Modules** tab with the update state, *Check now*, *Update now*, *Back to the previous version…*
  (the window does the check, or the install as administrator, when the service is not running), and every module
  with its on/off switch and the settings generated from its `module.json`. Settings tab: *Updates* (automatic /
  manual) and *Check every (hours)*. About: *Check for updates* opens the Modules tab (no more GitHub release query).
  When the window opens in automatic mode, the service checks for updates.
- Status icon: when an update replaces `memi-tray.exe`, it starts the new one and closes (`--relaunch`).
- Links to the repository point to the `development` branch.
- Publishing script `scripts/publish.mjs` (`keygen`, `dev`, `prod`), GitHub test workflow, LF line endings everywhere.
- Memi window: new **Log** tab with the service's log files (output, errors, WinSW, rotated ones), read-only,
  last 512 KB of large files, *Follow new lines* while the tab is on screen, *Open in Notepad*, *Open folder*.
- Status icon: *Open logs* opens the Memi window on the *Log* tab instead of the folder in Explorer.

## 0.4.0 - 2026-11-29

- **Memi window** (Start menu → *Memi*, or double-click the status icon), in English, Italian, Chinese (Simplified)
  and Russian, following Windows or chosen in the window:
  - *Settings*: your personal settings (identity, recall table, merging, diary), saved without administrator
    rights; the service settings (address, port, network access, allowed hosts, request size, proxy, data folder),
    saved after one administrator prompt, then the service restarts. A new data folder gets the service's write access.
  - *Memory*: rules with search and filters, editing of text, reason, triggers, kind and scope, right / wrong
    feedback, retire, restore, delete for good, new rules written by you; raw events waiting for consolidation
    (mark done, discard); agents (add with a one-time token, revoke).
  - *Cloud sync*: placeholder, coming later; nothing leaves the computer.
  - *About*: version, service state and restart, file locations, counts, bundled Node.js, update check on demand
    (the only network call, only when pressed), links.
- **Personal settings file** `<dataDir>/settings.json` on top of the computer file, for `identity`, `recall`,
  `learn` and `diary`. The service reads it too and applies changes while running.
- New commands: `amem config set|unset` (validated before writing, notes kept), `amem restore`, `amem delete`
  (inactive rules only), `amem digest drop`, `amem info`, `amem list --json`, and `amem rpc` (the JSON bridge the
  window uses).
- Rules written in the window count as the user's own: every AI reads them without the "another AI" label, and
  confirmations given there count for every model family.
- Data folder renamed to `~/.memi`. The installer moves an existing `~/.agent-memory` there (when nothing holds it
  open) and updates `dataDir`; without an installer the older folder keeps working while it is the only one.
- Installer in Russian and Chinese (Simplified) too, when the build's Inno Setup has those languages. Start menu:
  one *Memi* entry instead of *Memi status icon* and *Memi settings*; the sign-in shortcut is now *Memi*.
- Status icon: *Open Memi…* replaces *Open settings…* (Notepad editing is still in the window's *Edit JSON file*).

## 0.3.0 - 2026-11-29

- Status icon in the notification area (`memi-tray.exe`, started at sign-in for every user). It shows whether
  the service runs and answers (green / amber / grey dot) and notifies when Memi stops. Menu: open the settings
  in Notepad as administrator (also double-click), open the settings or logs folder, restart or start the
  service, guide, close. Saved settings are validated, then a click on the notification restarts Memi to
  apply them. Start menu: *Memi status icon*, *Memi settings*. Installer and uninstaller get the Memi icon.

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
