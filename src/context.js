// Works out the project key from a working directory (git remote, worktrees included).
import fs from 'node:fs';
import path from 'node:path';

const cache = new Map();

function gitRoot(dir) {
  let d = path.resolve(dir);
  for (;;) {
    const g = path.join(d, '.git');
    if (fs.existsSync(g)) return { root: d, git: g };
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

function configOf(gitPath) {
  try {
    if (fs.statSync(gitPath).isFile()) {
      // worktree / submodule: "gitdir: <main>/.git/worktrees/<name>"
      const m = /gitdir:\s*(.+)/.exec(fs.readFileSync(gitPath, 'utf8'));
      if (!m) return null;
      let gd = path.resolve(path.dirname(gitPath), m[1].trim());
      const wt = gd.replace(/\\/g, '/').match(/^(.*\/\.git)\/(worktrees|modules)\//);
      if (wt) gd = wt[1];
      return fs.readFileSync(path.join(gd, 'config'), 'utf8');
    }
    return fs.readFileSync(path.join(gitPath, 'config'), 'utf8');
  } catch { return null; }
}

export function projectKey(cwd) {
  if (!cwd) return null;
  if (cache.has(cwd)) return cache.get(cwd);
  let key = null;
  const r = gitRoot(cwd);
  if (r) {
    const cfg = configOf(r.git) || '';
    const m = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(cfg) || /url\s*=\s*(\S+)/.exec(cfg);
    if (m) {
      key = m[1].replace(/^[a-z+]+:\/\//i, '').replace(/^[^@]+@/, '').replace(':', '/').replace(/\.git$/, '').toLowerCase();
    } else key = 'local/' + path.basename(r.root).toLowerCase();
  }
  cache.set(cwd, key);
  return key;
}

export const currentOs = () => process.platform; // win32 | darwin | linux
