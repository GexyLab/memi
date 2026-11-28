// Identity of a local caller (CLI, hooks, stdio MCP): env vars, else config identity (default Claude Code).
import { config } from './config.js';

export function localWho(over = {}) {
  return {
    agent: over.agent || process.env.AMEM_AGENT || config().identity.agent,
    family: (over.family || process.env.AMEM_FAMILY || config().identity.family).toLowerCase(),
  };
}
