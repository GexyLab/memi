# Changelog: mcp-gateway

## 0.3.0 - 2026-12-04

- `tools_run`: a short JavaScript calls several tools as functions (`tools.<server>.<tool>(args)`) and only its result
  comes back. Its own Node process with the permission model, an empty environment, the network closed by the runner
  (Node's permission model does not cover it), a time limit (`scriptTimeoutSeconds`), 200 calls, 20,000 characters.
  Every call follows the rules; "ask" tools only for Claude Code, whose prompt shows the script first.

## 0.2.0 - 2026-12-04

- Two fixed tools, `tools_search` and `tools_call`, for agents not named in the new setting `realToolsFor` (default
  `claude`): a small context instead of every schema. The search is ordered by the words and by use in the last 60 days.
- The service's HTTP endpoint offers the HTTP servers behind the gateway (never the stdio ones), with the same rules,
  per agent token; read-only agents only get tools marked read-only.
- Every call is an event `tool` in Memi's diary, with the agent that made it.

## 0.1.0 - 2026-12-04

- First version. Catalog in `<dataDir>/mcp.json` (Claude Code's `mcpServers` shape), written only by the user or
  `amem mcp`; no literal secrets (`${env:NAME}` references).
- Tools of the servers behind Memi offered as `<server>__<tool>` by the stdio MCP process of each client; lists kept in
  the database; stdio servers started on the first call, stopped after `idleMinutes`; streamable HTTP servers too
  (2026-07-28 or older protocol, sessions, SSE answers).
- Changed or new tools hidden until approved (`amem mcp approve`).
- Access rules allow / ask / deny per server and tool (new server: ask). "ask" through Claude Code's permission prompt
  (answered by the Memi hook), an elicitation for 2026-07-28 clients that offer one, else refused.
- `amem mcp` commands: list, add, import (Claude Code, `.mcp.json`, Claude Desktop, Codex, Gemini CLI, LM Studio),
  tools, allow / ask / deny, approve, refresh, remove.
