# MCP gateway (`mcp-gateway`)

[Italiano](README.it.md)

Memi's MCP server also offers the tools of the MCP servers you put behind it. Every AI connected to Memi (Claude
Code, Codex CLI, Gemini CLI, LM Studio, Cline, Cherry Studio…) sees the same servers, configured once. Servers start
only when one of their tools is called, and your access rules decide what runs.

## How it works

- **Catalog**: `<dataDir>/mcp.json` (`~/.memi/mcp.json`), in the `mcpServers` shape Claude Code uses. Only you write
  it, by hand or with `amem mcp`. Memi never adds a server or a command that comes from an AI.
- **Names**: each tool is offered as `<server>__<tool>`, e.g. `github__create_issue`. In Claude Code that is
  `mcp__memi__github__create_issue`. Characters Claude does not accept become `_`, and names that are too long get a
  short hash.
- **Started when needed**: the tool lists are kept in Memi's database, so the list is known without starting anything.
  A stdio server starts on the first call to one of its tools. It stops after `idleMinutes` (default 10) without calls.
- **Where servers run**: stdio servers run in the stdio MCP process that each client starts, as your user, so they
  see your files and environment variables. The shared Windows service never starts them. Its HTTP endpoint (Open
  WebUI, lilOS agents) offers only the HTTP servers. The service runs under its own account, so the `${env:NAME}` of
  those servers must be machine-wide variables.
- **Two ways to see the tools**: agents named in `realToolsFor` (default: the `claude` family) get every tool as it
  is. Every other agent gets two fixed tools instead, so a model with a small context does not carry dozens of
  schemas:
  - `tools_search {query, limit}` returns the best matches with their input schemas. They are ordered by the words and
    by how often each tool was used in the last 60 days.
  - `tools_call {name, arguments}` calls a tool with the same rules as the tool itself.
- **Diary**: every call is an event `tool` in Memi's diary, with the agent that made it. It is kept 60 days, like the
  diary. The search uses it, and so can other modules.
- **Changed tools are hidden**: when a server changes a tool's description, schema or annotations after you approved
  it, the tool disappears until you approve it again (`amem mcp approve`). This stops a server from changing what a
  tool says it does behind your back. New tools that appear later wait for approval too.
- **List changes**: when the offered tools change (a rule, an approval, a server telling Memi its list changed),
  clients that listen get `notifications/tools/list_changed` and reload the list without a restart.

## Scripts (`tools_run`)

`tools_run` runs a short JavaScript that calls several tools as functions. Only what it returns comes back, so big
intermediate results, such as a long list filtered down to three rows, never enter the model's context. This is the
approach Anthropic describes in "Code execution with MCP". It works with every client, including Claude Code outside
its experimental Code Mode.

```js
const issues = await tools.github.search_issues({ q: 'repo:gexylab/lilos is:open label:bug' });
const old = issues.items.filter((i) => Date.parse(i.updated_at) < Date.now() - 30 * 864e5);
for (const i of old) await tools.github.add_labels({ issue: i.number, labels: ['stale'] });
return old.map((i) => `#${i.number} ${i.title}`);
```

- `await tools.<server>.<tool>(args)`, or `tools.call('<server>__<tool>', args)`, gives the structured result, else
  the text parsed as JSON, else the text. It throws when the tool fails. `console.log` lines come back too.
- Every call goes through your rules. `ask` tools cannot be called from a script, except by Claude Code: the Memi hook
  always makes Claude Code show the script before it runs.
- Limits: `scriptTimeoutSeconds` (default 60), 200 calls, 256 MB, 20,000 characters of result.
- **Isolation**: each script runs in its own Node process, started with Node's permission model: no files, no child
  processes, no workers. Its environment is empty. Node's permission model does not cover the network, so the runner
  closes it before the script starts: `fetch` and `WebSocket` are removed, and built-in modules come only from a
  short allowlist (also through `import()`). `process.binding`, `dlopen`, `kill` and `_debugProcess` are blocked.
  This protects against mistakes and against scripts written under prompt injection. It is not a boundary against
  someone who exploits a bug in Node itself: the process runs as your user.

## Access rules

Each server has a rule for every tool (`*`) and, if you want, one per tool: `allow`, `ask` or `deny`. A new server
starts with `ask` for everything.

- `allow`: the call runs.
- `deny`: the tool is not offered at all.
- `ask`: the call runs only after a yes:
  - **Claude Code**: its own permission prompt. Add `mcp__memi__.*` to the `PreToolUse` matcher of the Memi hook and
    the hook answers that prompt with your rule: allow, ask or deny.
  - **Clients on MCP 2026-07-28 that offer elicitation**: Memi asks the client to show a yes/no question first.
  - **Other clients**: the call is refused, with the command that allows it.
- Read-only agents (`amem agent add … --perms r`) only get tools the server marks as read-only.

## Secrets

The catalog holds no secrets. `env` values and `headers` take references that are read when the server starts:
`${env:NAME}`, `${NAME}` or `${NAME:-default}`. A literal token, password or key is refused, in `amem mcp add` and in
imports. Memi's own variables (`AMEM_*`, `MEMI_*`) are never passed to the servers.

## Commands

```powershell
amem mcp                                   # servers, tools offered, changed tools, default rule, last error
amem mcp add github --env GITHUB_TOKEN='${env:GITHUB_TOKEN}' -- npx -y @modelcontextprotocol/server-github
amem mcp add search --url https://search.example/mcp --header 'Authorization: Bearer ${env:SEARCH_KEY}'
amem mcp import                            # what your clients have: Claude Code, .mcp.json, Claude Desktop, Codex, Gemini CLI, LM Studio
amem mcp import github openback-admin      # import those (tools read once and approved)
amem mcp tools github                      # each tool: rule, offered / changed / new, name as offered
amem mcp allow github                      # every tool of github
amem mcp allow github create_issue         # one tool
amem mcp deny github delete_repo
amem mcp approve github [tool]             # after a change
amem mcp refresh github | --all            # read the tools again (approves what you see)
amem mcp remove github
```

Import reads your clients' files and never changes them. Afterwards, remove a server from a client if it should only
go through Memi. Claude.ai connectors, plugin servers and servers that need a sign-in (OAuth, such as Figma) stay
direct.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `modules.mcp-gateway.idleMinutes` | `10` | Minutes without calls before a server is stopped (1-240) |
| `modules.mcp-gateway.callTimeoutSeconds` | `60` | Seconds to wait for a server to start or answer (5-600) |
| `modules.mcp-gateway.scriptTimeoutSeconds` | `60` | Seconds a `tools_run` script may run (5-600) |
| `modules.mcp-gateway.realToolsFor` | `claude` | Families or agent ids (comma-separated, `*` for all) that see the tools as they are; the others get `tools_search` and `tools_call` |

## Not yet

OAuth sign-in, encrypted credentials, recipes (scripts saved as tools), the API proxy for clients without MCP.
Plan: `design/mcp-gateway.md`.
