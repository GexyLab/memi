// Static snapshot for clients that only read instruction files (AGENTS.md, GEMINI.md, custom
// instructions). Weakest hook: no triggers, so it carries core + project rules + how to call the service.
import { open } from './db.js';
import { rowToNode } from './store.js';
import { trustFor, familyName } from './recall.js';
import { currentOs } from './context.js';
import { config } from './config.js';

export function exportText({ project, family = 'claude' }) {
  const rows = open().prepare("SELECT * FROM nodes WHERE status = 'active'").all().map(rowToNode)
    .filter((n) => n.scope === 'person' || (n.scope === 'env' && (!n.scope_key || n.scope_key === currentOs()))
      || (n.scope === 'project' && n.scope_key === project) || (n.scope === 'agent' && n.scope_key === family));
  const order = { core: 0, rule: 1, open: 2, fact: 3, pointer: 4 };
  rows.sort((a, b) => order[a.kind] - order[b.kind] || b.trust - a.trust);
  const lines = rows.map((n) => {
    const { foreign, low } = trustFor(n, family);
    return `- [${n.id}]${foreign ? ` (from ${familyName(n.source_family)}, another AI${low ? ' · trust low' : ''})` : ''} ${n.kind === 'open' ? 'OPEN: ' : ''}${n.text}${n.why ? ` — why: ${n.why}` : ''}`;
  });
  return `# Memi (Agentic Memory) snapshot (${new Date().toISOString().slice(0, 10)}${project ? `, project ${project}` : ''})
Shared memory of the AI agents working with this user. Live service: \`amem recall "<task>"\` (shell),
MCP server "memi", or POST http://127.0.0.1:${config().server.port}/v1/recall. When the user corrects you or states a
lasting rule: \`amem learn "<condition → action>" --why "<reason>" --basis user-correction\` (set AMEM_FAMILY to your model family).

${lines.join('\n')}
`;
}
