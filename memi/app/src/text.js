// Text helpers: normalisation, tokens, globs, secret filter, correction heuristics.

const STOP = new Set(`the a an and or of to in on for with is are be this that it as at by from not no
il lo la i gli le un una uno e o di da in con su per tra fra che non mi ti ci si se ma come anche del della dei
delle nel nella sono essere questo questa quello quella fai fare poi qui cosa`.split(/\s+/));

export function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function tokens(s) {
  return norm(s).split(/[^a-z0-9_]+/).filter((t) => t.length >= 3 && !STOP.has(t));
}

// Very small stemmer: lets "commit"/"commits"/"committing", "traduci"/"traduzione" meet.
export const stem = (t) => (t.length > 5 ? t.slice(0, 5) : t);

export function globToRegex(glob) {
  let g = norm(glob).replace(/\\/g, '/');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  // Relative globs match at any depth; absolute ones (c:/…, /…) only from the start.
  return new RegExp(/^([a-z]:)?\//.test(g) ? `^${re}$` : `(^|/)${re}$`);
}

export const normPath = (p) => norm(p).replace(/\\/g, '/');

// Shell command → sub-commands without heredoc bodies; `bare` also blanks quoted strings.
export function commandParts(cmd) {
  const s = String(cmd || '').replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, ' ');
  const parts = s.split(/&&|\|\||;|\||\n/).map((x) => x.trim()).filter(Boolean);
  const bare = parts.map((p) => p.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""'));
  return { parts, bare };
}

// Leading `cd <dir>` of a command: the directory the command really works in.
export function leadingCd(cmd, cwd) {
  const first = commandParts(cmd).parts[0] || '';
  const m = /^(?:cd|Set-Location|pushd)\s+(?:-\w+\s+)?("([^"]+)"|'([^']+)'|(\S+))/i.exec(first);
  if (!m) return null;
  let d = m[2] || m[3] || m[4];
  d = d.replace(/^\/([a-z])\//i, (_, l) => `${l.toUpperCase()}:/`).replace(/^~(?=\/|$)/, process.env.USERPROFILE || process.env.HOME || '~');
  return /^([a-z]:[\\/]|\/)/i.test(d) ? d : cwd ? `${cwd.replace(/[\\/]$/, '')}/${d}` : d;
}

const SECRETS = [
  /sk-[A-Za-z0-9_-]{20,}/, /sk-ant-[A-Za-z0-9_-]{20,}/, /gh[pousr]_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/,
  /AKIA[0-9A-Z]{16}/, /xox[baprs]-[A-Za-z0-9-]{10,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
  /\b(password|passwd|pwd|secret|token|api[_-]?key)\b\s*[:=]\s*["']?[^\s"']{6,}/i,
];
export const hasSecret = (s) => SECRETS.some((r) => r.test(String(s || '')));
export const redact = (s) => SECRETS.reduce((acc, r) => acc.replace(new RegExp(r.source, r.flags.includes('g') ? r.flags : r.flags + 'g'), '[redacted]'), String(s || ''));

// Prompts that look like a correction, a lasting rule or an approval (it + en).
const CORRECTION = /^\s*(no[,.! ]|non (cosi|va|e cosi|devi|farlo|fare)|sbagliat|errore|ti (ho|avevo) detto|perche hai|smetti|basta|invece|dovevi|wrong|that's not|don't|do not|stop |why did you|you should)/;
const RULE = /(sempre|mai|d'ora in poi|da ora|ogni volta|ricorda(ti)?|regola|always|never|from now on|every time|remember)/;
const APPROVAL = /^\s*(ok|perfetto|bene|ottimo|va bene|vai|procedi|si[,.! ]|esatto|great|perfect|good|go ahead|yes)\b/;

export function classifyPrompt(p) {
  const s = norm(p).slice(0, 400);
  if (CORRECTION.test(s)) return 'correction';
  if (RULE.test(s)) return 'rule';
  if (APPROVAL.test(s) && s.length < 80) return 'approval';
  return null;
}
