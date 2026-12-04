// Claude Code hook adapter: one script for every hook event. Push, not pull: the model
// gets the rules at session start, on each prompt and right before each risky tool call.
// It must never break a session: on any error it prints nothing and exits 0.
process.removeAllListeners('warning');
import fs from 'node:fs';
import path from 'node:path';

const TOOL_PATHS = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' };

// permission: { decision: allow|ask|deny, reason } for PreToolUse, from a module (e.g. the MCP gateway's rules).
function out(event, text, permission) {
  if (!text && !permission) return;
  const o = { hookEventName: event, ...(text && { additionalContext: text.slice(0, 9500) }) };
  if (permission) Object.assign(o, { permissionDecision: permission.decision, permissionDecisionReason: permission.reason });
  process.stdout.write(JSON.stringify({ hookSpecificOutput: o }));
}

// A tool of Memi's own MCP server ("memi", or a name with memi in it) → the module's access rule for it.
async function permissionFor(toolName) {
  const m = /^mcp__([^_]*memi[^_]*)__(.+)$/i.exec(toolName || '');
  if (!m) return null;
  const p = (await import('../modules.js')).moduleToolPermission(m[2]);
  return p && { decision: p.decision, reason: `Memi rule for ${m[2]} (module ${p.module}): ${p.decision}` };
}

async function main() {
  const raw = fs.readFileSync(0, 'utf8');
  const h = JSON.parse(raw || '{}');
  const { open } = await import('../db.js');
  const { apiRecall, apiRecord } = await import('../api.js');
  await (await import('../modules.js')).loadModules();
  const db = open();
  const ev = h.hook_event_name;
  const sub = h.agent_type ? `/${h.agent_type}` : '';
  const who = { agent: `claude-code${sub}`, family: 'claude' };
  // Subagents have their own context: keep their dedupe apart from the main session's.
  const session = h.session_id ? `cc:${h.session_id}${h.agent_id ? ':' + h.agent_id : ''}` : null;
  const base = { cwd: h.cwd, session, transcript: h.transcript_path || null };

  if (ev === 'SessionStart') {
    // Context was reset (compact/clear) or is new: everything may be shown again.
    if (session) db.prepare('DELETE FROM injected WHERE session = ?').run(session);
    db.prepare('INSERT OR IGNORE INTO sessions(id, agent, started) VALUES(?,?,?)').run(session, who.agent, new Date().toISOString());
    out(ev, apiRecall({ ...base, event: 'session' }, who).text);
  } else if (ev === 'SubagentStart') {
    const s = `cc:${h.session_id}:${h.agent_id}`;
    out(ev, apiRecall({ ...base, session: s, event: 'subagent' }, { agent: `claude-code/${h.agent_type}`, family: 'claude' }).text);
  } else if (ev === 'UserPromptSubmit') {
    const prev = session && db.prepare('SELECT last_assistant FROM sessions WHERE id = ?').get(session);
    if (h.prompt && !h.prompt.startsWith('<')) apiRecord({ ...base, kind: 'prompt', text: h.prompt, ref: prev?.last_assistant || null }, who);
    out(ev, apiRecall({ ...base, event: 'prompt', prompt: h.prompt }, who).text);
  } else if (ev === 'PreToolUse') {
    const ti = h.tool_input || {};
    const input = { ...base, event: 'tool', tool: h.tool_name, paths: [] };
    if (h.tool_name === 'Bash' || h.tool_name === 'PowerShell') {
      input.command = ti.command;
      const { leadingCd } = await import('../text.js');
      const d = leadingCd(ti.command, h.cwd);
      if (d && fs.existsSync(d)) input.cwd = d; // "cd other/repo && git commit" → rules of that repo
    }
    else if (TOOL_PATHS[h.tool_name]) input.paths.push(path.resolve(h.cwd || '.', String(ti[TOOL_PATHS[h.tool_name]] || '')));
    else if (h.tool_name === 'Agent') input.command = `${ti.subagent_type || ''} ${ti.description || ''} ${ti.model || ''}`;
    out(ev, apiRecall(input, who).text, await permissionFor(h.tool_name));
  } else if (ev === 'Stop' || ev === 'SubagentStop') {
    if (session && h.last_assistant_message && ev === 'Stop') {
      db.prepare('INSERT INTO sessions(id, agent, started, last_assistant) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET last_assistant = excluded.last_assistant')
        .run(session, who.agent, new Date().toISOString(), String(h.last_assistant_message).slice(-700));
    }
  }
}

main().catch(async (e) => {
  try {
    // The config itself may be what failed: fall back to the default data folder.
    let HOME;
    try { HOME = (await import('../config.js')).config().dataDir; } catch {
      const home = process.env.USERPROFILE || process.env.HOME || '.';
      HOME = process.env.AMEM_HOME || [path.join(home, '.memi'), path.join(home, '.agent-memory')].find((d) => fs.existsSync(d)) || path.join(home, '.memi');
    }
    fs.mkdirSync(HOME, { recursive: true });
    fs.appendFileSync(path.join(HOME, 'hook-errors.log'), `${new Date().toISOString()} ${e?.stack || e}\n`);
  } catch {}
}).finally(() => process.exit(0));
