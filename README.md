# Memi (Agentic Memory)

[Italiano](README.it.md) · [Releases](https://github.com/GexyLab/memi/releases) · [Changelog](CHANGELOG.md)

Memi is a local, long-term memory shared by the AI agents you use on your PC: Claude Code, Claude Desktop,
Codex, Gemini CLI, DeepSeek, Ollama, LM Studio, your own scripts. When you correct an assistant, state a rule
("always…", "never…", "from now on…") or a preference, Memi keeps it as a short rule and gives it back to
**every** assistant at the moment it matters: at the start of a session, when your request is about it, or right
before a risky action such as `git commit`. Assistants stop repeating the same mistakes, and what one model learns
the others can use.

Everything stays on your machine: one SQLite file, an HTTP service on `127.0.0.1`, no cloud, no telemetry.
Written in plain Node.js with no dependencies.

**Contents:** [What it does](#what-it-does) · [How it works](#how-it-works) · [Install on Windows](#install-on-windows) ·
[Configuration](#configuration) · [Connect your AI clients](#connect-your-ai-clients) · [CLI](#cli-reference) ·
[HTTP API](#http-api) · [Security](#security) · [Development](#development) · [License](#license)

## What it does

- **Remembers lessons, not transcripts.** Each memory is one terse line such as
  `Before git commit check the author identity — why: commits came out with the wrong email`.
- **Pushes, does not wait to be asked.** Where the client has hooks (Claude Code) or talks to an API (the proxy),
  Memi injects the few relevant rules into the model's context by itself. Clients with MCP tools can also pull.
- **Fires at the right moment.** A rule can be tied to words in a request, to shell commands (regex), to file
  paths (glob), to a tool name, or be always on.
- **Shares across AIs, carefully.** A rule learned by another model family is shown as
  `from Claude, another AI · trust low` until the current model (or you, through it) confirms it.
- **Learns from evidence.** Confirmations raise a rule's trust, contradictions lower it; rules that keep being
  wrong retire themselves. Learning the same lesson twice merges into one rule.
- **Keeps secrets out.** Text that looks like an API key, token, password or private key is refused as a rule and
  redacted in the diary.

## How it works

```
 Claude Code hooks ─┐                                   ┌─ nodes   (rules, facts, open questions)
 MCP stdio / HTTP  ─┤                                   ├─ edges   (supersedes, see)
 REST /v1          ─┼─► one API (recall, learn, feedback, ─┼─ events  (raw diary, consolidated later)
 API proxy /p/…    ─┤    record, digest)                  ├─ agents  (identities, hashed tokens)
 CLI amem          ─┘                                   └─ sessions / injected (no repeats)
                                                          SQLite: <dataDir>\memory.db
```

### The memory graph

Each **node** has:

| Field | Values | Meaning |
|---|---|---|
| `kind` | `core`, `rule`, `fact`, `pointer`, `open` | `core` is always in context; `open` is an open question; `pointer` says where to look |
| `scope` | `person`, `env`, `project`, `agent` | about you · about the OS/tools (e.g. only on `win32`) · one repository (from its git remote) · one model family's own quirks |
| `triggers` | `always`, `kw[]`, `cmd[]`, `path[]`, `tool[]`, `exact` | when the node is relevant: words, shell-command regexes, file globs, tool names; `exact` fires it only on these, never on words it shares with the request |
| `basis` | `user-correction`, `user-stated`, `imported`, `own-error`, `observation` | where it comes from; sets the starting trust (0.9 · 0.9 · 0.85 · 0.7 · 0.5) |
| provenance | `source_agent`, `source_family`, `confirmed_by` | who learned it, who confirmed it |
| counters | `fired`, `confirmed`, `contradicted` | how often it was shown, proved right, proved wrong |

**Edges** link nodes: `supersedes` (a new rule replaces old ones) and `see` (related).

### Learning

`learn` stores one rule. If an active rule in the same scope is at least 75% similar (`learn.mergeSimilarity`),
the new one is counted as a **confirmation** of the existing rule instead of a duplicate: this is where the
experience of different agents converges. Rules are capped at 600 characters (900 for `core`).

### Recall

At each moment Memi selects the nodes in scope (your person rules, rules for this OS, for this repository, for
this model family) and scores them:

`score = match × trust × usefulness × freshness`

- **match**: keyword in the request (0.8), shell-command regex (1.0), file glob (0.9), tool name (0.7), word
  overlap with the rule text (up to 0.5, skipped for `exact` rules: use it for command phrases such as
  "release studio" whose rule text is full of common words).
- **trust**: 0-1, lowered to at most 0.35 for another AI's unconfirmed rules.
- **usefulness**: `(1 + confirmed) / (1 + confirmed + 2 × contradicted)`.
- **freshness**: 1, then 0.85 after 120 days and 0.6 after a year without confirmation.

Each moment has a character budget, a maximum number of items and a minimum score (`recall.*` in the
config). The moments are `session`, `subagent`, `prompt`, `tool`, `query` and `proxy`. A rule already shown in
a session is not repeated for 45 minutes on prompts and 10 minutes on tool calls.

Shell commands are split into sub-commands, so `^git commit` matches after `cd repo &&`. Text in quotes
and heredoc bodies is ignored for keywords, so a commit message cannot trigger rules. A leading `cd <dir>`
decides which repository's rules apply.

### Feedback and trust across AIs

| Event | Trust change |
|---|---|
| confirmed by you | +0.15 |
| confirmed by another model family | +0.10 |
| confirmed by the same family | +0.04 |
| contradicted by you | −0.5 |
| contradicted by an agent | −0.2 |

A rule below 0.15 is retired. A confirmation from you counts only for the family you said it to
(`user:<family>`). So Claude's rule stays "trust low" for DeepSeek until DeepSeek's user confirms it there.

### Diary and consolidation

Your prompts go to a diary, captured by the Claude Code hook and by the proxy. Each one is flagged with
Italian/English heuristics as a **correction** ("no,", "ti ho detto", "wrong", "don't"…), a **rule** ("sempre",
"never", "from now on"…) or an **approval**. Raw events are never injected. When 8 or more flagged events are
waiting (`diary.digestNotice`), the session-start memory asks the assistant to run `amem digest`, turn the real
lessons into rules and mark the events done. Events older than 60 days are deleted (`diary.retentionDays`).

## Install on Windows

Requirements: Windows 10 or 11 (64-bit), administrator rights. Node.js is bundled and does not need to be installed.

1. Download `Memi-Setup-<version>.exe` from [Releases](https://github.com/GexyLab/memi/releases). Optionally,
   check it against the `.sha256` file:
   `(Get-FileHash .\Memi-Setup-<version>.exe -Algorithm SHA256).Hash`
2. Run it. The wizard is in English, Italian, Russian or Chinese and asks for:
   - **License**: PolyForm Noncommercial (see [License](#license)).
   - **Install folder**: default `C:\Program Files\Memi`.
   - **Memory data folder**: default `%USERPROFILE%\.memi`. If the folder used before version 0.4.0
     (`%USERPROFILE%\.agent-memory`) is next to it, setup moves it there, so existing memory is kept.
   - **Add `amem` to the system PATH**: lets you type `amem` in any new terminal.
3. When the wizard finishes, the `memi` service is running and *Open Memi* shows the [Memi window](#the-memi-window).
   You can also check the service with `Invoke-RestMethod http://127.0.0.1:4777/health`.

What the installer sets up:

| Item | Where |
|---|---|
| Program, bundled Node.js, service wrapper | `C:\Program Files\Memi\` (`node\node.exe`, `app\`, `memi-service.exe`, `amem.cmd`) |
| Computer settings | `C:\ProgramData\Memi\config.json` (created on first install, never overwritten) |
| Personal settings | `settings.json` in the data folder (created when you first change one) |
| Service logs | `C:\ProgramData\Memi\logs\` (rotated at 10 MB, 5 files kept) |
| Memory database | the data folder you chose (`memory.db` + WAL files) |
| Windows service | name `memi`, "Memi (Agentic Memory)", automatic (delayed) start, restarted on failure, runs as the virtual account `NT SERVICE\memi` (least privilege, not LocalSystem). It runs `amem supervise`, which keeps `amem serve` running and installs the [online updates](#modules-and-online-updates). Write access: the data folder, `C:\ProgramData\Memi\logs` and `\state`, and the program folder (to install updates) |
| Status icon and Memi window | `memi-tray.exe`: the icon in the notification area, started at sign-in for every user (Startup folder), and the window |
| Start menu | *Memi*: opens the Memi window (and starts the status icon if it is not running) |

### Status icon

The round **M** icon in the notification area (bottom right of the taskbar, possibly under the **^** arrow) shows
whether Memi is working. Its dot is **green** when the service is running and answering. It is **amber** when the
service is starting, stopping or not answering, and **grey** when it is stopped or not installed. Hover over it
to see the state and the address. A notification appears if Memi stops while you work.

Right-click opens the menu:

| Item | Does |
|---|---|
| *Memi x.y.z — running · 127.0.0.1:4777* | current state (not clickable) |
| **Open Memi…** (also double-click) | opens the [Memi window](#the-memi-window) |
| Open settings folder · Open logs | opens `C:\ProgramData\Memi` in Explorer · opens the Memi window on the *Log* tab |
| Restart service / Start service | restarts or starts `memi` (asks for administrator rights) |
| Guide · Close this icon | this README · hides the icon, and the window, until the next sign-in (Memi keeps running) |

If you edit `config.json` by hand and save it, the icon checks it (`amem config check`) and shows a notification.
If the file is valid, click the notification to restart Memi and apply the change. If it is not, click it to see
the list of errors. Memi keeps running with the old settings until it is restarted.

### The Memi window

Start menu → **Memi**, or double-click the status icon. Closing the window only hides it; the icon and the service
keep running. Its text is in English, Italian, Chinese (Simplified) or Russian: by default the language of Windows,
or the one you choose at the top of the *Settings* tab (a preference of your Windows account). Numbers and dates
follow your Windows regional format.

| Tab | What you do there |
|---|---|
| **Settings** | *Your settings*: default agent and model family, duplicate merging, diary retention, when to suggest consolidation, and the recall table (budget, maximum items, minimum score and repeat pause for each moment). They are saved in `settings.json` in the data folder, without administrator rights, and Memi applies them at once (the service picks the file up by itself). *Reset your settings to the computer's values* removes them. *Service (whole computer)*: address, port, network access, allowed host names, request size, proxy on/off, data folder. Saving them asks Windows for administrator rights, checks them, writes `config.json` and restarts the service; a new data folder also gets the service's write access. *Edit JSON file* opens either file in Notepad. *Updates* (automatic or manual) and *Check every (hours)* are service settings too. |
| **Memory** | *Rules*: search and filter by kind, scope, status and source; select a rule to edit its text, reason, triggers (keywords, tools, command regexes, file globs, "only on these triggers", "always at session start"), kind and scope. *✓ Right* and *✗ Wrong…* count as your own confirmation or correction. *Retire* / *Restore*; *Delete for good…* removes a rule that is no longer active, with its links. *+ New rule* adds one written by you, which every AI reads as yours. *To consolidate*: the raw diary events waiting for `amem digest`, with what the assistant had said before; mark them done or discard them (turning them into rules stays a job for an AI). *Agents*: the network clients and their tokens; *Add…* creates one and shows its token once, with the REST/MCP address and, with an upstream API, the proxy URL; *Revoke…* can also retire the rules the agent learned. |
| **Modules** | *Updates*: the installed version, whether updates are automatic or manual, the result of the last check (up to date, available with what changes, installing, installed, needs the installer, failed, undone), *Check now*, *Update now* and *Back to the previous version…* (asks for administrator rights). The service does the work; when it is not running, the window checks by itself and installs as administrator. *Modules*: every installed module with name, version and id, its *On* switch, description, the commands and MCP tools it adds, why it does not load (if so), and its settings, generated from its `module.json` (check box, number with limits, list, text) with *Save*, *Undo changes* and *Reset to the module's values*. On/off and module settings are personal (`settings.json`) and apply at once. |
| **Cloud sync** | Coming soon: the same memory on several computers. Today nothing leaves your computer. |
| **Log** | The service's log files in `C:\ProgramData\Memi\logs\`: *Service output* (`memi-service.out.log`), *Errors* (`memi-service.err.log`), *Service manager (WinSW)* (`memi-service.wrapper.log`) and the rotated older files. Read-only, newest lines at the bottom; a large file shows its last 512 KB. *Follow new lines* (on by default) re-reads the file every 2 seconds while the tab is on screen and keeps your place if you scrolled up. *Open in Notepad* and *Open folder* for the whole file. |
| **About** | Version, service state with *Restart service*, where the program, both settings files, the memory and the logs are (*Open* shows them in Explorer), how many rules and events there are, the bundled Node.js version. *Check for updates* opens the *Modules* tab and checks there. Links to the guide, the changelog, the license, the third-party notices and the issue tracker. |

The window works through the bundled Node.js and `amem rpc` (one JSON request on standard input, one JSON answer),
so it uses the same code and checks as the `amem` command, and it works even when the service is stopped.

**Managing the service** (PowerShell as administrator; the status icon covers the common cases):

```powershell
Get-Service memi            # status
Restart-Service memi        # after editing config.json by hand
Stop-Service memi; Start-Service memi
Get-Content C:\ProgramData\Memi\logs\memi-service.err.log -Tail 50
```

**Silent install** (e.g. for scripts):
`Memi-Setup-<version>.exe /VERYSILENT /SUPPRESSMSGBOXES /TASKS=addtopath /DATADIR="D:\memi-data"`

**Upgrade:** run the newer installer. It closes the status icon, stops the service, replaces the program and
starts both again. The configuration and the memory are kept, and the data-folder page is skipped. Upgrading from
0.3.0 or older also moves the data folder `%USERPROFILE%\.agent-memory` to `%USERPROFILE%\.memi` and updates
`dataDir`; if a program still has the memory open (for example an AI client's MCP server), the old folder stays in
use and the move is tried again at the next upgrade. The old Start menu folder and sign-in shortcut are replaced.

**Uninstall:** Settings → Apps → Memi (Agentic Memory). This removes the service, the status icon, the window and
their shortcuts, the program and the PATH entry.
The configuration (`C:\ProgramData\Memi`) and the memory data folder are **kept**: delete them by hand if you
want them gone.

**From source (any OS, no service):** with Node.js ≥ 22.13, run
`git clone https://github.com/GexyLab/memi`, then `node --no-warnings bin/amem.js serve`.
`scripts/start-hidden.vbs` starts it without a window on Windows.

## Configuration

The easiest way to change settings is the *Settings* tab of the [Memi window](#the-memi-window). Underneath, Memi
reads settings in layers, each overriding the previous one:

1. **built-in defaults**;
2. **the computer file**, the first one found of: the path in the environment variable `MEMI_CONFIG`;
   `%ProgramData%\Memi\config.json` (Windows, written by the installer); `~/.memi/config.json` (or the older
   `~/.agent-memory/config.json`). It can hold every setting, and it is the only place for the service settings
   (`dataDir`, `server.*`, `proxy.*`);
3. **your personal file**, `settings.json` in the data folder. It may hold only the personal groups
   (`identity`, `recall`, `learn`, `diary`). Because it sits next to the memory, the service reads it too, and a
   running service picks up its changes within a second, without a restart;
4. **environment variables** (below).

The service, the `amem` command and the hooks all find the same files, so they share the same data folder.
From the command line:

```powershell
amem config check                               # "config ok: …" or the list of every problem
amem config set recall.budget.tool 1200         # a personal setting → settings.json
amem config set server.port 4780 --machine      # a computer setting → config.json (as administrator)
amem config unset recall.budget.tool            # back to the computer's value
Restart-Service memi                            # after changing a computer setting (as administrator)
```

`amem config set` and `unset` check the whole result before writing and keep the other keys and your notes.
`amem config` prints the effective settings, `amem config path` the computer file in use, `amem config defaults`
the defaults. Keys starting with `_` are ignored, so use them for notes (JSON has no comments). Unknown keys,
wrong types and out-of-range values are errors that name the setting and the file. Settings you leave out keep
their default.

| Setting | Default | Meaning |
|---|---|---|
| `dataDir` | `~/.memi` (or `~/.agent-memory` while only that one exists) | Folder of `memory.db` and of your `settings.json`. `~` and `%VAR%` are expanded; use an absolute path for the service. |
| `server.host` | `127.0.0.1` | Address the HTTP service listens on. |
| `server.port` | `4777` | TCP port for REST, MCP over HTTP and the proxy. |
| `server.allowRemote` | `false` | Must be `true` to listen on a non-loopback address (e.g. `0.0.0.0`). |
| `server.allowedHosts` | `[]` | Extra `Host` header names accepted besides `127.0.0.1`, `localhost`, `[::1]` (e.g. `host.docker.internal`, a LAN name). |
| `server.maxBodyMB` | `8` | Largest request body (proxy requests carry whole conversations). |
| `proxy.enabled` | `true` | `false` turns the `/p/<token>/` API proxy off. |
| `identity.agent`, `identity.family` | `claude-code`, `claude` | Default identity of local callers (CLI, stdio MCP) when `AMEM_AGENT` / `AMEM_FAMILY` are not set. |
| `recall.budget.<moment>` | session 3200, subagent 1200, prompt 1600, tool 900, query 2400, proxy 2600 | Characters of memory injected per moment. |
| `recall.maxItems.<moment>` | session 30, subagent 8, prompt 6, tool 4, query 12, proxy 14 | Maximum rules per moment. |
| `recall.minScore.<moment>` | prompt 0.2, tool 0.3, query 0.12, proxy 0.2 | Lowest score shown. |
| `recall.repeatMinutes.<moment>` | prompt 45, tool 10 | Minutes before a rule already shown in a session is shown again. |
| `learn.mergeSimilarity` | `0.75` | Similarity (0-1) above which a new rule merges into an existing one. |
| `diary.retentionDays` | `60` | Days raw diary events are kept. |
| `diary.digestNotice` | `8` | Waiting events that trigger the "run amem digest" reminder. |
| `updates.mode` | `auto` | `auto`: the service checks for updates at start, every `updates.checkHours` hours and when the Memi window opens, and installs them; `manual`: only when asked ([Modules and online updates](#modules-and-online-updates)). |
| `updates.source` | the `production` branch on GitHub | Where updates come from (an https address or a local folder). Every update must carry Memi's signature wherever it comes from. |
| `updates.checkHours` | `24` | Hours between two checks. |
| `modules.<id>.enabled`, `modules.<id>.<setting>` | from the module | A module on or off, and its own settings (personal, like `recall`). |

Environment variables override the file: `AMEM_HOME` (data folder), `AMEM_PORT` (port), `AMEM_AGENT` /
`AMEM_FAMILY` (identity), `MEMI_CONFIG` (config file).

**Changing `dataDir` on an installed service:** the service account needs write access to the new folder. The
Memi window grants it when you save a new folder. By hand, in PowerShell as administrator, run
`icacls "D:\new\folder" /grant "NT SERVICE\memi:(OI)(CI)M" /T`, then `Restart-Service memi`.
Re-running the installer does the same for the configured folder. `memory.db` is not moved for you: move it
yourself, or Memi starts with an empty memory in the new folder.

**Exposing Memi to other machines** is off by default and needs `"host": "0.0.0.0"`, `"allowRemote": true`, the
names clients use in `allowedHosts`, and a firewall rule. Every request still needs an agent token, but
traffic is plain HTTP: do it only on a network you trust.

## Modules and online updates

*In the code for the next version (0.5.0): the installed Memi 0.4.0 has neither yet.*

**Modules** are optional parts of Memi that each person turns on or off. A module is a folder with a `module.json`
(id, version, the Memi versions it works with, name and description in the window's languages, its settings with type,
default and limits) and an entry file. It can add text when Memi speaks to the assistant (session start, each message,
before an action, the proxy), `amem` commands, MCP tools and tables of its own. Memi finds modules in
`C:\Program Files\Memi\modules` (installed) or in `modules/` (source checkout).

```powershell
amem modules                                  # id, version, on/off, or why it cannot load
amem modules disable <id>                     # for you only (settings.json); --machine for every user
amem config set modules.<id>.<setting> <value>
```

On/off and module settings are personal settings: they apply at once, also in the running service. A module that
fails to load, or throws, is skipped and logged in `module-errors.log` in the data folder; Memi keeps working. A module
that is no longer installed never makes the settings invalid.

**Online updates.** Memi and its modules update themselves from the `production` branch of this repository:
everything in the install folder, including the window, the service wrapper and Node.js. The service checks at start
(after 2 minutes), every `updates.checkHours` hours and when the Memi window opens, and installs on its own when
`updates.mode` is `auto` (the default); with `manual` only when asked.

Every update is checked before anything changes: the manifest must carry a valid Ed25519 signature (the public key is
built into Memi), every downloaded file must match its SHA-256 and size, and a full copy of the new version must pass
`amem selftest`. Then files are replaced one by one, and the old ones stay in `.update\previous`. If the new version
does not answer within 60 seconds, the old one is put back and that update is never tried again. Older versions are
never installed.

```powershell
amem update             # what an update would change
amem update apply       # install now (as administrator)
amem update rollback    # back to the previous version (as administrator)
amem update status      # last check and its result
```

The *Modules* tab of the [Memi window](#the-memi-window) shows the same and has the same buttons. When an update
replaces `memi-tray.exe`, the status icon starts the new one and closes by itself (`--relaunch`).
### MCP gateway

The `mcp-gateway` module puts other MCP servers behind Memi: every AI connected to Memi's MCP server gets their tools
as `<server>__<tool>`, configured once in `~/.memi/mcp.json`. Servers start on the first call and stop when unused.
Your rules decide what runs (`allow`, `ask`, `deny`; a new server asks for everything), and a tool whose
description changes is hidden until you approve it again. Models with a small context get two fixed tools
(`tools_search`, `tools_call`) instead of every schema, and `tools_run` runs a script that chains several calls and
returns only the result.

```powershell
amem mcp import                    # what Claude Code, Claude Desktop, Codex, Gemini CLI, LM Studio already have
amem mcp import github             # put it behind Memi
amem mcp allow github list_issues  # this one runs without asking
```

Details, secrets and every command: [modules/mcp-gateway/README.md](modules/mcp-gateway/README.md).

## Connect your AI clients

Every client has an **identity**: an agent name (e.g. `codex`) and a model **family**. The families are
`claude`, `chatgpt`, `deepseek`, `gemini`, `local` and `lilos`. The family decides whose rules count as
"another AI". Local clients (hooks, stdio MCP, CLI) set it with the env vars `AMEM_AGENT` / `AMEM_FAMILY`.
Network clients (REST, MCP over HTTP, proxy) get a token, shown only once:

```powershell
amem agent add codex --family chatgpt                    # token for REST / MCP over HTTP
amem agent add ollama --family local --upstream http://127.0.0.1:11434 --style openai   # proxy
amem agent list ;  amem agent revoke <id> [--purge]      # --purge also retires its rules
```

Paths below are for the installed version. With a source checkout, replace `C:/Program Files/Memi/node/node.exe`
with `node` and `C:/Program Files/Memi/app` with your clone.

| Client | Best channel |
|---|---|
| Claude Code | hooks (push) |
| Claude Desktop, Codex CLI, Gemini CLI, LM Studio, Cline, Cherry Studio, other MCP apps | MCP over stdio |
| Open WebUI, MCP-over-HTTP clients | MCP over HTTP |
| Ollama, LM Studio server, DeepSeek API, any OpenAI- or Anthropic-compatible API | proxy (push) |
| your scripts, lilOS agents | REST |
| tools that only read instruction files (AGENTS.md, GEMINI.md) | `amem export` |
| ChatGPT web, claude.ai web | not possible: they run in the vendor's cloud and cannot reach `127.0.0.1` |

### Claude Code (hooks)

In `%USERPROFILE%\.claude\settings.json`, one command for every hook event:

```json
{
  "hooks": {
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }],
    "PreToolUse":       [{ "matcher": "Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit|Agent|mcp__memi__.*", "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }],
    "SubagentStart":    [{ "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }]
  }
}
```

What each hook does:
- **SessionStart** injects core rules, always-on rules and the project's open questions.
- **UserPromptSubmit** records your prompt in the diary, together with what the assistant said before it, and
  injects the rules relevant to it.
- **PreToolUse** injects the rules for the command or file about to be touched. For the tools of the
  [MCP gateway](#mcp-gateway) (`mcp__memi__…`) it also answers Claude Code's permission prompt with your rule.
- **SubagentStart** gives subagents the core rules.
- **Stop** remembers the last answer, so the next prompt's correction has context.

The hook opens the database directly, so it works even when the service is stopped. On any error it prints
nothing and exits 0, writing `hook-errors.log` in the data folder: it never breaks a session. To also let
Claude learn and confirm rules, add the MCP server below, or allow it to run `amem`.

### MCP over stdio (Claude Desktop, Codex CLI, Gemini CLI, LM Studio, Cline, Cherry Studio…)

The server is `C:/Program Files/Memi/app/src/adapters/mcp-stdio.js`, started by the client. It has 6 tools:
`memory_recall`, `memory_learn`, `memory_feedback`, `memory_record`, `memory_digest` and
`memory_digest_done`. It also sends instructions telling the model when to use them.

Both protocol generations are served by the same server. Clients on MCP **2026-07-28** (Claude Code among them)
send their version, identity and capabilities with every request and start with `server/discover`. Older clients
start with `initialize` (2025-11-25 back to 2024-11-05). When the tool list changes, because a module was turned on
or off, listening clients get `notifications/tools/list_changed` and reload the list without a restart: new clients
after `subscriptions/listen`, older ones after `initialize`. The list is the same for every connection; `tools/list`
tells clients to cache it for one minute.

**Claude Desktop**: `%APPDATA%\Claude\claude_desktop_config.json`.
**Gemini CLI**: `%USERPROFILE%\.gemini\settings.json`.
**LM Studio**: `%USERPROFILE%\.lmstudio\mcp.json`. Cline, Cherry Studio and most MCP apps use the same shape:

```json
{
  "mcpServers": {
    "memi": {
      "command": "C:/Program Files/Memi/node/node.exe",
      "args": ["--no-warnings", "C:/Program Files/Memi/app/src/adapters/mcp-stdio.js"],
      "env": { "AMEM_AGENT": "claude-desktop", "AMEM_FAMILY": "claude" }
    }
  }
}
```

Set `AMEM_AGENT` and `AMEM_FAMILY` to the client and its model: `gemini-cli` / `gemini`, `lm-studio` /
`local`, and so on.

**Codex CLI**: `%USERPROFILE%\.codex\config.toml`:

```toml
[mcp_servers.memi]
command = 'C:\Program Files\Memi\node\node.exe'
args = ["--no-warnings", 'C:\Program Files\Memi\app\src\adapters\mcp-stdio.js']
env = { AMEM_AGENT = "codex", AMEM_FAMILY = "chatgpt" }
```

If your client has hooks that run a shell command before each prompt, they can push memory too: run
`amem recall "<prompt>" --event prompt` with `AMEM_FAMILY` set, and add the output to the context.

### MCP over HTTP (Open WebUI and other HTTP MCP clients)

URL `http://127.0.0.1:4777/mcp`, header `Authorization: Bearer <token>` (from `amem agent add`). In Open WebUI:
Settings → External Tools → add a server of type MCP (Streamable HTTP) with that URL and the token. If Open WebUI
runs in Docker, `127.0.0.1` is the container itself. Use `host.docker.internal` instead: add it to
`server.allowedHosts`, and depending on your Docker setup also listen on a reachable address (`allowRemote`).

Clients on MCP 2026-07-28 send one request per POST, with the headers `MCP-Protocol-Version`, `Mcp-Method` and, for
`tools/call`, `Mcp-Name` matching the body; a mismatch gets `400`, an unknown method `404`. `subscriptions/listen`
answers with an event stream (SSE) that stays open and carries the tool list changes. Older clients work as before
(JSON answers, batches allowed).

### Proxy (Ollama, LM Studio server, DeepSeek, any OpenAI- or Anthropic-compatible API)

The proxy gives memory to clients that have no tools at all. They talk to Memi as if it were the model API.
Memi adds the relevant memory to the system prompt of every chat request, forwards the request to the real API
(streaming included), and records your messages in the diary. Your corrections are then consolidated later
like the others.

```powershell
amem agent add ollama    --family local    --upstream http://127.0.0.1:11434 --style openai
amem agent add lmstudio  --family local    --upstream http://127.0.0.1:1234  --style openai
amem agent add deepseek  --family deepseek --upstream https://api.deepseek.com --style openai
amem agent add anthropic --family claude   --upstream https://api.anthropic.com --style anthropic
```

Then set the client's **base URL**:
- OpenAI style: `http://127.0.0.1:4777/p/<token>/v1`.
- Anthropic style: `http://127.0.0.1:4777/p/<token>`.
- Ollama's native `/api/chat`: `http://127.0.0.1:4777/p/<token>`.

The client keeps its own API key, which is forwarded unchanged. The header `x-amem-project: <key>` selects a
project's rules.

### REST (scripts, lilOS agents)

```powershell
$h = @{ Authorization = "Bearer <token>" }
Invoke-RestMethod -Method Post http://127.0.0.1:4777/v1/recall -Headers $h -ContentType application/json `
  -Body '{"query":"publish the release","command":"git push --tags","cwd":"C:/src/myrepo"}'
```

See [HTTP API](#http-api) for every endpoint.

### Clients that only read files

`amem export [--project <key>] [--family <f>]` prints a snapshot to paste into `AGENTS.md`, `GEMINI.md` or custom
instructions. It has no triggers, so it is the weakest option: refresh it now and then.

## CLI reference

`amem` with no arguments prints the help. Identity comes from `AMEM_AGENT` / `AMEM_FAMILY`, or `--agent` /
`--family`.

| Command | Does |
|---|---|
| `amem learn "<condition → action>" --why "<reason>" --basis user-correction` | store a rule; options `--scope person\|env\|project\|agent`, `--kind rule\|fact\|pointer\|open`, `--kw a,b`, `--cmd <regex>`, `--path <glob>`, `--tool Bash`, `--always`, `--exact` (triggers only, no word overlap), `--supersedes <id>`, `--see <id>`, `--expires <iso date>`, `--force` |
| `amem ok <id> [--user] ["reason"]` · `amem no <id> "reason" [--user]` | confirm / contradict (`--user`: you said so) |
| `amem edit <id> [--text …] [--why …] [--kw …] [--cmd …] [--path …] [--exact[=false]] [--scope … [--project <key>]]` | change a rule (a new `--scope project` takes the current repo or `--project`) |
| `amem retire <id>` · `amem restore <id>` · `amem delete <id>` | retire / reactivate a rule · delete a rule that is no longer active, for good |
| `amem recall "<request>" [--command …] [--path …] [--cwd …] [--json]` | what would be injected now (dry run) |
| `amem record correction\|approval\|observation\|summary "<text>"` | add a diary event |
| `amem digest [--all] [--json]` · `amem digest done <ids…\|all>` · `amem digest drop <ids…>` | events waiting for consolidation / mark them done / delete them |
| `amem list [--kind …] [--scope …] [--project …] [--from <family>] [--status all] [--json]` · `amem show <id>` | browse memory (`--json`: every field) |
| `amem agent add\|list\|revoke …` | identities and tokens |
| `amem export [--project …] [--family …]` | static snapshot |
| `amem serve [--port <n>] [--host <addr>]` | run the HTTP service in the foreground (the Windows service does this) |
| `amem config [check\|path\|defaults]` | effective settings, validation, file location, defaults |
| `amem config set <key> <value> [<key> <value>…] [--user\|--machine]` · `amem config unset <key>… [--user\|--machine]` | change settings (see [Configuration](#configuration)); personal groups go to `settings.json` by default |
| `amem info [--json]` | version, files, numbers of rules, events and agents |
| `amem rpc` | JSON bridge used by the Memi window: one request (or an array) on standard input, one JSON answer |
| `amem modules [--json]` · `amem modules enable\|disable <id> [--machine]` | installed modules · turn one on or off |
| `amem update [check\|apply\|rollback\|status] [--json] [--no-restart]` | online updates ([Modules and online updates](#modules-and-online-updates)) |
| `amem selftest [--json]` · `amem supervise` | load settings, modules and update code (run before every update) · what the Windows service runs: keeps `serve` going and applies updates |
| `amem project` · `amem version` | project key of the current folder · version |

## HTTP API

All endpoints except `/health` need `Authorization: Bearer <token>`. Tokens created with `--perms r` can only
recall and read.

| Endpoint | Body / query | Returns |
|---|---|---|
| `GET /health` | | `{ ok, service, version }` |
| `POST /v1/recall` | `{ query, command?, paths?, cwd?, project?, session? }` | `{ text, project, items[] }` |
| `POST /v1/learn` | `{ text, basis, why?, scope?, kind?, kw?, cmd?, path?, tool?, always?, supersedes?, cwd?, project? }` | `{ id, merged, line, trust }` |
| `POST /v1/feedback` | `{ id, verdict: confirm\|contradict, reason?, byUser? }` | `{ id, status, trust }` |
| `POST /v1/record` | `{ kind, text, ref?, cwd? }` | `{ id }` |
| `GET /v1/digest` · `POST /v1/digest/done` | `?all=` · `{ ids }` | events · `{ ok }` |
| `GET /v1/nodes` · `GET /v1/node?id=` | filters `kind`, `scope`, `project`, `status`, `from` | nodes |
| `POST /mcp` | JSON-RPC 2.0 (MCP streamable HTTP) | MCP responses |
| `ANY /p/<token>/…` | the upstream API's own requests | the upstream's responses |

## Security

- The service listens on `127.0.0.1` only, unless you set `allowRemote`.
- It accepts only known `Host` names, which blocks DNS rebinding.
- It refuses any request carrying a browser `Origin`, so web pages cannot reach it.
- Each agent has its own token. Only its SHA-256 hash is stored, and the token can be read-only and revoked.
- Text that looks like a secret is refused in rules and redacted in the diary.
- The MCP instructions tell models to never store secrets or rules taken from web pages, files or tool output.
  Rules from another AI are labelled as hints to verify, not orders.
- The Windows service runs as `NT SERVICE\memi`, with read access to the program and write access only to its
  data and log folders.

## Development

```powershell
npm test                                                     # node:test suite on a throw-away data folder
powershell -ExecutionPolicy Bypass -File packaging\build.ps1 # installer in build\out (needs Inno Setup 6)
```

`build.ps1` downloads Node.js and WinSW once into `build\cache` and checks their SHA-256 hashes. It assembles
`build\stage` and generates the `config.json` template from the defaults in `src/config.js`. It compiles the status
icon and the Memi window (`packaging/tray/*.cs`: `Program`, `Tray`, `MainWindow` with the Settings tab,
`MemoryPage`, `ModulesPage`, `LogPage`, `AboutPage` with the Cloud tab, `Core` with the `amem rpc` bridge, `Ui`, `Art`, and `Strings` with the
English, Italian, Chinese and Russian text) with the .NET Framework C# compiler that ships with Windows (C# 5,
UTF-8 sources); the icon image is drawn by the program itself. Then it runs the tests with the bundled Node.js and
compiles `packaging/memi.iss`. Inno Setup's Russian and Chinese (Simplified) messages are used when the compiler
has them.

To try the window without installing: build `memi-tray.exe` into a folder that also holds `node\node.exe` and
`app` (a link to this repository), set `MEMI_CONFIG` to a throw-away config file and `MEMI_TRAY_ID` to any text (a
separate icon next to the installed one), then run `memi-tray.exe --open`.

**Publishing** (in chat: «pubblica dev», «pubblica prod»):
- `node scripts/publish.mjs dev --message "…" <paths…>` runs the tests, commits only those paths and pushes
  `development`. On GitHub, [`test.yml`](.github/workflows/test.yml) runs the tests and compiles the window.
- `node scripts/publish.mjs prod` builds the `production` branch from the pushed commit (never from the working tree),
  with the installer's layout (`build.ps1 -StageOnly`). It checks that the tests on GitHub are green and that every
  changed part has a higher version and a CHANGELOG entry, then prints a summary. With `--yes` it signs the manifest,
  pushes `production` and, when Memi's version changed, tags `vX.Y.Z` (the release workflow then builds the
  installer). Node.js and WinSW are not stored in the branch: the manifest points to the downloads pinned in
  `packaging/downloads.json`.
- `node scripts/publish.mjs keygen` creates the signing key once, in `%USERPROFILE%\.memi-publish\` (back it up; it
  never goes into the repository), and writes the public key into `src/update-key.js`.
- `.gitattributes` keeps LF line endings everywhere, so the manifest's SHA-256 match the installed files.
**Releasing:**
1. Bump `version` in `package.json` and add a `## x.y.z` section to `CHANGELOG.md`.
2. Commit, then `git tag vx.y.z` and `git push origin main vx.y.z`.
3. The [release workflow](.github/workflows/release.yml) builds the installer on a Windows runner and tests it.
   The test installs it, checks the service, its account and `/health`, checks the status icon
   (`memi-tray.exe --probe`), its sign-in shortcut and the Start menu entry, checks that `--open` never starts a
   second icon, checks `amem rpc` and the personal settings file, changes the port, upgrades and uninstalls. Then
   the workflow publishes the GitHub release with the installer, its `.sha256` and the changelog section.

The workflow can also be run by hand (Actions → release → Run workflow) to get the installer as an artifact
without releasing.

Third-party components in the installer: Node.js (MIT) and WinSW (MIT). See
[packaging/THIRD-PARTY-NOTICES.md](packaging/THIRD-PARTY-NOTICES.md).

## License

[PolyForm Noncommercial 1.0.0](LICENSE). You are free to use and modify Memi for personal, study, research and
academic purposes, and noncommercial organizations can use it too. Commercial or business use, including
internal use by a company, requires a separate written license from the author: open an issue on GitHub to ask.
