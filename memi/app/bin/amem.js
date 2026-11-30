#!/usr/bin/env node
process.removeAllListeners('warning');
const { main } = await import('../src/cli.js');
try {
  await main(process.argv.slice(2));
} catch (e) {
  console.error(`amem: ${e.message || e}`);
  process.exit(1);
}
