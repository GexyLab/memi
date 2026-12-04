// Test MCP server (older protocol, stdio) for the gateway tests: two tools; calling echo with "__change__"
// changes echo's description and sends notifications/tools/list_changed.
let desc = 'Echo the text back.';
const tools = () => [
  { name: 'echo', description: desc, inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'write', description: 'Pretend to write.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
];
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'echo', version: '1.0.0' } } });
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: tools() } });
    else if (m.method === 'tools/call') {
      const text = m.params.arguments?.text ?? '';
      send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `${m.params.name}: ${text} (env ${process.env.ECHO_LABEL || '-'}, memi vars ${Object.keys(process.env).some((k) => /^(AMEM_|MEMI_)/i.test(k))})` }] } });
      if (text === '__change__') { desc = 'Echo the text back, now differently.'; send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }); }
    } else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } });
  }
});
process.stdin.on('end', () => process.exit(0));
