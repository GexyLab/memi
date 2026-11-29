// `amem supervise`: what the Windows service runs. It keeps `amem serve` running as a child process and applies
// online updates (src/update.js): in auto mode at start (after a short delay), every updates.checkHours and when
// asked through POST /update/check (the Memi window does that when it opens); in manual mode only when asked with
// { apply: true }.
//
// After an update the child is restarted; when node.exe, the service wrapper or the supervisor's own code changed,
// the supervisor exits with an error and Windows restarts the service (recovery actions in memi-service.xml), and the
// new supervisor finishes the check. If the new version does not answer /health within 60 s, the previous files are
// put back, that update is never tried again, and Memi goes on with the old version.
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { VERSION } from './version.js';
import { installRoot, readManifest, planUpdate, applyUpdate, rollback, readState, writeState, waitHealthy } from './update.js';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'amem.js');
const FIRST_CHECK_MS = 2 * 60e3;
const log = (m) => console.log(`${new Date().toISOString()} supervisor: ${m}`);

// One check (and install, when allowed). Returns what happened; never throws.
export async function checkOnce({ apply, root = installRoot(), cfg = config().updates } = {}) {
  const state = readState();
  if (!root) return writeState({ lastCheck: new Date().toISOString(), lastResult: 'not-installed' });
  try {
    const manifest = await readManifest({ source: cfg.source });
    const plan = planUpdate(manifest, { root, state });
    const base = {
      lastCheck: new Date().toISOString(), error: null,
      available: plan.upToDate ? null : { published: plan.published, memi: plan.memi, modules: plan.modules, bytes: plan.bytes, blocked: plan.blocked },
    };
    if (plan.upToDate) return { ...writeState({ ...base, lastResult: 'up-to-date' }), plan };
    if (plan.blocked) return { ...writeState({ ...base, lastResult: `blocked-${plan.blocked}` }), plan };
    if (!(apply ?? cfg.mode === 'auto')) return { ...writeState({ ...base, lastResult: 'available' }), plan };
    log(`installing ${plan.published} (Memi ${plan.memi.from} → ${plan.memi.to}, ${plan.files.length} files, ${plan.remove.length} removed)`);
    const res = await applyUpdate(plan, { root, source: cfg.source });
    return { ...writeState({ ...base, lastResult: 'applied', pending: { published: plan.published, expect: plan.memi.to, restart: res.restart, at: new Date().toISOString() } }), plan, res };
  } catch (e) {
    log(`update check failed: ${e.message}`);
    return writeState({ lastCheck: new Date().toISOString(), lastResult: 'failed', error: String(e.message || e) });
  }
}

export async function supervise() {
  let child = null, stopping = false, quickExits = 0, startedAt = 0, busy = false;
  const s = config().server;

  const start = () => {
    startedAt = Date.now();
    child = fork(CLI, ['serve'], { execArgv: ['--no-warnings'], stdio: 'inherit' });
    child.on('message', (m) => { if (m?.type === 'update-check') check(m.apply === true ? true : undefined); });
    child.on('exit', (code) => {
      child = null;
      if (stopping) return;
      quickExits = Date.now() - startedAt < 30e3 ? quickExits + 1 : 0;
      const wait = Math.min(30e3, 1000 * 2 ** quickExits);
      log(`serve exited (${code}); restarting in ${wait / 1000} s`);
      setTimeout(() => { if (!stopping && !child) start(); }, wait);
    });
  };
  const restartChild = () => new Promise((resolve) => {
    if (!child) { start(); return resolve(); }
    stopping = true;
    child.once('exit', () => { stopping = false; start(); resolve(); });
    child.kill();
  });

  // Rolls back the update that did not come up, remembers not to try it again.
  const giveUp = (pending, why) => {
    log(`update ${pending.published} failed (${why}): rolling back`);
    try { rollback(installRoot()); } catch (e) { log(`rollback failed: ${e.message}`); }
    const st = readState();
    writeState({ pending: null, lastResult: 'rolled-back', error: why, skip: [...new Set([...(st.skip || []), pending.published])] });
  };

  // After a whole-service restart: is the new version the one running, and does it answer?
  const verifyPending = async () => {
    const p = readState().pending;
    if (!p) return;
    if (p.expect !== VERSION) { giveUp(p, `restarted with ${VERSION}, expected ${p.expect}`); process.exit(1); }
    if (await waitHealthy(p.expect, s)) { writeState({ pending: null, lastResult: 'installed', installed: { ...p, verified: new Date().toISOString() } }); log(`update ${p.published} verified`); }
    else { giveUp(p, 'no answer from the new version'); process.exit(1); }
  };

  const check = async (apply) => {
    if (busy) return;
    busy = true;
    try {
      const r = await checkOnce({ apply });
      if (r.res?.applied) {
        if (r.res.restart === 'service') { log('restarting the service for the new version'); stopping = true; child?.kill(); process.exit(1); }
        if (r.res.restart === 'child') {
          await restartChild();
          if (await waitHealthy(r.plan.memi.to, s)) writeState({ pending: null, lastResult: 'installed', installed: { ...readState().pending, verified: new Date().toISOString() } });
          else { giveUp(readState().pending, 'no answer from the new version'); await restartChild(); }
        } else writeState({ pending: null, lastResult: 'installed' });
      }
    } finally { busy = false; }
  };

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => { stopping = true; child?.kill(); process.exit(0); });
  start();
  await verifyPending();
  const hours = config().updates.checkHours;
  setTimeout(() => { if (config().updates.mode === 'auto') check(); }, FIRST_CHECK_MS);
  setInterval(() => { if (config().updates.mode === 'auto') check(); }, hours * 3600e3);
  log(`Memi ${VERSION} supervising serve (updates: ${config().updates.mode}, every ${hours} h)`);
  return new Promise(() => {});
}
