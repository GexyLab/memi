# Changelog

## Unreleased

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
