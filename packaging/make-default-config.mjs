// Writes the config.json template shipped by the installer, from the code's own defaults
// (so the file never drifts from them). The installer replaces __DATA_DIR__ with the chosen folder.
import fs from 'node:fs';
import { DEFAULTS } from '../src/config.js';

const out = process.argv[2];
if (!out) throw new Error('usage: node make-default-config.mjs <output file>');
const c = {
  _help: 'Memi settings. After editing, restart the service as administrator (PowerShell: Restart-Service memi) and check with: amem config check. Keys starting with _ are notes. Reference: https://github.com/GexyLab/memi#configuration',
  ...structuredClone(DEFAULTS),
  dataDir: '__DATA_DIR__',
};
fs.writeFileSync(out, JSON.stringify(c, null, 2) + '\n');
