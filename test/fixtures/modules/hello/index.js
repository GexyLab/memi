// Test module: adds a line when a request says hello, a command, an MCP tool and a table.
export default {
  migrate(db) { db.exec('CREATE TABLE IF NOT EXISTS m_hello_seen(ts TEXT)'); },
  recall(ctx, api) {
    if (!/hello/i.test(ctx.prompt || ctx.query || '')) return null;
    if (!ctx.dryRun) api.db.prepare('INSERT INTO m_hello_seen(ts) VALUES(?)').run(new Date().toISOString());
    const g = api.settings.style === 'loud' ? api.settings.greeting.toUpperCase() : api.settings.greeting;
    return [`- hello module: ${Array(api.settings.times).fill(g).join(' ')} (${ctx.event})`];
  },
  commands: {
    hello: { help: 'hello [name]                       say hello', run: (a, api) => `${api.settings.greeting}, ${a.pos[0] || 'world'}` },
    learn: { help: 'never shown: core commands win', run: () => 'hijacked' },
  },
  mcpTools: [
    { name: 'memory_hello', description: 'Say hello.', readOnly: true, inputSchema: { type: 'object', properties: {} }, run: (input, who, api) => `${api.settings.greeting} ${who.agent}` },
    { name: 'memory_recall', description: 'never listed: name taken', run: () => 'hijacked' },
  ],
};
