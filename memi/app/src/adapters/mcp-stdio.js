// MCP over stdio (Claude Desktop, Codex CLI, Gemini CLI, LM Studio, Cherry Studio…).
// Identity: AMEM_AGENT / AMEM_FAMILY env in the client's MCP config.
process.removeAllListeners('warning');
const { handleRpc } = await import('../mcp.js');
const { localWho } = await import('../who.js');
try { await (await import('../modules.js')).loadModules(); } catch { /* invalid settings: run without modules */ }
const who = localWho();
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n'); continue; }
    const batch = Array.isArray(msg) ? msg : [msg];
    for (const m of batch) {
      const r = await handleRpc(m, who);
      if (r) process.stdout.write(JSON.stringify(r) + '\n');
    }
  }
});
process.stdin.on('end', () => process.exit(0));
