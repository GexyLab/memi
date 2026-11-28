# Memi (Agentic Memory)

Local memory service shared by AI agents. Lessons learned working with the user are nodes of a graph
(SQLite, `~/.agent-memory/memory.db`) with triggers, scope, provenance and trust; adapters push the few
that matter into a model's context at the right moment, or let the model pull them.

- Node: `kind` core|rule|fact|pointer|open · `scope` person|env|project|agent · `triggers` {always, kw[], cmd[] regex, path[] glob, tool[]} · `basis` user-correction|user-stated|imported|own-error|observation · `trust` · fired/confirmed/contradicted.
- Edges: supersedes, see, … Learning a near-duplicate merges into the existing node as a confirmation.
- Score = match × trust × usefulness × freshness; per-event budget; per-session dedupe.
- Lessons of another model family are always labelled `from X, another AI` and capped at low trust until that family (or the user, through it) confirms them.
- Secrets are refused (nodes) or redacted (diary). HTTP binds 127.0.0.1 only, checks Host, refuses browser Origins, needs a per-agent token.

## Hooks (push first, pull as fallback)

| Client | Hook | Setup |
|---|---|---|
| Claude Code | hooks → `src/adapters/claude-code.js` (SessionStart, UserPromptSubmit, PreToolUse, SubagentStart, Stop) | in `~/.claude/settings.json` |
| Codex CLI, Gemini CLI | their hooks run `amem recall "<prompt>"` with `AMEM_FAMILY=chatgpt`/`gemini`; plus MCP stdio | below |
| Claude Desktop, Codex, Gemini CLI, LM Studio, Cherry Studio, Cline… | MCP stdio: `node --no-warnings C:/Users/Eugenio/Desktop/agent-memory/src/adapters/mcp-stdio.js`, env `AMEM_AGENT`, `AMEM_FAMILY` | client's MCP config |
| Open WebUI, any MCP-over-HTTP client | `POST http://127.0.0.1:4777/mcp`, `Authorization: Bearer <token>` | `amem agent add` |
| DeepSeek API, Ollama, LM Studio server, any OpenAI-/Anthropic-compatible API | proxy: base URL `http://127.0.0.1:4777/p/<token>/v1`; memory goes into the system prompt of every request, user turns go to the diary | `amem agent add deepseek --family deepseek --upstream https://api.deepseek.com --style openai` · Ollama: `--family local --upstream http://127.0.0.1:11434` |
| lilOS agents, scripts | REST `POST /v1/recall {query, command, paths, cwd}`, `/v1/learn`, `/v1/feedback`, `/v1/record`, `GET /v1/digest` | token |
| Clients that only read files (AGENTS.md, GEMINI.md, custom instructions) | `amem export [--project <key>] [--family <f>]` → paste/write | static, weakest |
| ChatGPT web, claude.ai web | cannot reach localhost (their calls come from the vendor cloud) | needs a tunnel: not provided |

HTTP adapters need `amem serve` running (`scripts/start-hidden.vbs` runs it hidden; put it in shell:startup for sign-in).

## CLI

`amem` without arguments prints the commands. Tests: `npm test` (throw-away data folder).

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free to use and modify for personal, study, research and academic
purposes, and for noncommercial organizations. Commercial or business use (including internal use by a company)
requires a separate written license from the author: open an issue on GitHub to ask.
