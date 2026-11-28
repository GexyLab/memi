// Identity of a local caller (CLI, hooks, stdio MCP): env vars, else Claude Code.
export function localWho(over = {}) {
  return {
    agent: over.agent || process.env.AMEM_AGENT || 'claude-code',
    family: (over.family || process.env.AMEM_FAMILY || 'claude').toLowerCase(),
  };
}
