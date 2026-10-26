// session_friction.js — the agent's execution friction, read from the host's session
// transcripts of each harvested project (the `session-friction` signal of harvest.js).
//
// The executions/ folder holds a run's evidence, not what the agent went through to get it.
// The transcripts do: every command, every failed click, every retry. This module turns them
// into categories and counts, never content.
//
// Where transcripts come from:
//   config dirs    <cfg>/projects/<encoded root path>/*.jsonl, plus
//                  <cfg>/projects/<encoded>/<session>/subagents/*.jsonl (parallel workers).
//                  <cfg> is CLAUDE_CONFIG_DIR, ~/.claude and every
//                  ~/.claude-studio/profiles/*/config (defaultConfigDirs).
//   sessions dirs  --sessions-dir <dir>: transcripts copied from another machine. Each is
//                  matched to the root whose folder name equals the basename of the
//                  transcript's recorded cwd (either path separator); no match is counted as
//                  unattributed, never guessed.
// A session is counted once per root, however many profiles hold it. A file with no line in
// the host's event shape is skipped and counted as unrecognized.
//
// What is kept per event: a category, a detail from a fixed vocabulary (a playwright-cli verb,
// a command family such as `az boards`, a plugin script's basename and its reason code, a
// path inside the plugin cache), the active plugin skill, and the date. Never the command
// text, a URL, a selector, a typed value or a tool result.
//
// Categories:
//   browser             a failed playwright-cli call: timeout, no-match, stale-ref,
//                       intercepted, strict-mode, modal, code-error (run-code / eval), error
//   unknown-command     a command, option or argument the tool does not know
//   plugin-script       a script answered {"result":"ERROR"|"BLOCKED", "reason": …}
//   command-failed      any other failed shell command, by family
//   tool-error          a failed non-shell tool call (Edit, Read, …), by tool name
//   environment         DNS, connection, certificate failures: shown apart, not plugin friction
//   failure-streak      STREAK_MIN or more failed browser calls in a row
//   ad-hoc-code         node -e / python -c / a heredoc script run by the agent
//   own-script          a script file the agent wrote (by extension)
//   plugin-cache-patch  an Edit or Write inside the installed plugin's cache (by plugin path)
//   user-interrupt      the user stopped the agent mid-turn
// The user declining a tool call is not friction and is not counted.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STREAK_MIN = 3;                               // tunable (Q8)
const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;     // tunable (Q8): a bigger file is skipped
const UNATTRIBUTED_SKILL = 'none';
const PROJECT_SKILL = 'project-skill';

const DECLINED = /doesn't want to proceed|tool use was rejected|Request interrupted by user|user denied/i;
const ENVIRONMENT = /net::ERR_|ERR_CERT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|getaddrinfo|socket hang up/;
const UNKNOWN_CMD = /Unknown (?:option|command|argument)|unrecognized arguments?|is not in the '[^']*' command group|command not found/i;
const PW_FAILURE = /^### Error|^Exit code [1-9]/m;
const PLUGIN_RESULT = /"result"\s*:\s*"(?:ERROR|BLOCKED)"/;
const PLUGIN_REASON = /"reason"\s*:\s*"([a-z0-9][a-z0-9-]{0,40})"/;
const PLUGIN_CACHE = /plugins[\\/]cache[\\/](?:[^\\/]+[\\/])?agentex[\\/][^\\/]+[\\/](.+)$/i;
const SCRIPT_FILE = /\.(m?js|cjs|ts|py|sh|ps1)$/i;
const SCRIPT_BASE = /^[\w.-]+\.(?:m?js|cjs|ts|py)$/i;
const TOKEN = /^[A-Za-z][\w.-]{0,30}$/;
const NO_TOOL_ERROR = new Set(['AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode']);
const APP_LOG_VERBS = new Set(['console', 'network']);
const BROWSER_KINDS = [
  ['strict-mode', /strict mode violation/i],
  ['intercepted', /intercepts pointer events/i],
  ['stale-ref', /Ref \S+ not found in the current page snapshot/i],
  ['no-match', /does not match any elements|resolved to 0 elements/i],
  ['modal', /does not handle the modal state/i],
  ['timeout', /TimeoutError|Timeout \d+ms exceeded/],
];

const encodeProjectDir = (abs) => abs.replace(/[^A-Za-z0-9]/g, '-');

function defaultConfigDirs(env = process.env, home = os.homedir()) {
  const dirs = [];
  if (env.CLAUDE_CONFIG_DIR) dirs.push(env.CLAUDE_CONFIG_DIR);
  dirs.push(path.join(home, '.claude'));
  const profiles = path.join(home, '.claude-studio', 'profiles');
  let names = [];
  try { names = fs.readdirSync(profiles, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { /* none */ }
  for (const p of names) dirs.push(path.join(profiles, p, 'config'));
  return [...new Set(dirs)];
}

// ---- classification ------------------------------------------------------------------------------
const unquote = (t) => String(t || '').replace(/^["']+|["']+$/g, '');
const base = (t) => unquote(t).split(/[\\/]/).pop();
const safe = (t) => (TOKEN.test(t) ? t : null);

// The first command of a shell line, by family: `az boards`, `node -e`, `node x.js`, `git log`.
function commandFamily(command) {
  const first = String(command).trim().replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)+/, '');
  const tokens = first.split(/\s+/).filter((t) => !/^[A-Z_][A-Z0-9_]*=/.test(t));
  let i = 0;
  if (base(tokens[0]) === 'npx') i++;
  const head = safe(base(tokens[i]));
  if (!head) return 'shell';
  const next = tokens[i + 1];
  if (head === 'node' || /^python3?$/.test(head)) {
    const lang = head === 'node' ? 'node' : 'python';
    if (next === '-e' || next === '--eval' || next === '-c' || (next || '').startsWith('<<')) return `${lang} -${lang === 'node' ? 'e' : 'c'}`;
    return SCRIPT_BASE.test(base(next)) ? `${lang} ${base(next)}` : lang;
  }
  if (['az', 'git', 'gh', 'npm', 'playwright-cli'].includes(head) && safe(unquote(next)) && !String(next).startsWith('-')) return `${head} ${unquote(next)}`;
  return head;
}

function playwrightVerb(command) {
  const after = String(command).split(/playwright-cli/)[1] || '';
  const tokens = after.trim().split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '-s' || t === '--session') { i++; continue; }
    if (t.startsWith('-')) continue;
    return /^[a-z][a-z-]{0,20}$/.test(t) ? t : '?';
  }
  return '?';
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('\n');
  return '';
}

// classify(toolUse, resultText, isError) → {category, detail} | null
function classify(use, text, isError) {
  if (DECLINED.test(text)) return null;
  const command = use.name === 'Bash' && use.input ? String(use.input.command || '') : null;
  if (command !== null && /playwright-cli/.test(command)) {
    const verb = playwrightVerb(command);
    if (APP_LOG_VERBS.has(verb)) return null;
    if (UNKNOWN_CMD.test(text)) return { category: 'unknown-command', detail: `playwright-cli ${verb}` };
    if (!isError && !PW_FAILURE.test(text)) return null;
    if (ENVIRONMENT.test(text)) return { category: 'environment', detail: 'network' };
    const kind = BROWSER_KINDS.find(([, re]) => re.test(text));
    if (kind) return { category: 'browser', detail: `${kind[0]} (${verb})` };
    if ((verb === 'run-code' || verb === 'eval') && /SyntaxError|ReferenceError|TypeError|is not a function/.test(text)) return { category: 'browser', detail: `code-error (${verb})` };
    return { category: 'browser', detail: `error (${verb})` };
  }
  if (command !== null) {
    const family = commandFamily(command);
    if (PLUGIN_RESULT.test(text)) {
      const reason = (PLUGIN_REASON.exec(text) || [])[1] || 'unknown';
      const script = family.startsWith('node ') && family !== 'node -e' ? family.slice(5) : 'script';
      return { category: 'plugin-script', detail: `${script}: ${reason}` };
    }
    if (!isError) return null;
    if (ENVIRONMENT.test(text)) return { category: 'environment', detail: 'network' };
    if (UNKNOWN_CMD.test(text)) return { category: 'unknown-command', detail: family };
    return { category: 'command-failed', detail: family };
  }
  if (!isError || NO_TOOL_ERROR.has(use.name)) return null;
  return { category: 'tool-error', detail: /^[A-Za-z][\w-]{0,80}$/.test(use.name) ? use.name : 'tool' };
}

// Events a tool call carries on its own, before any result.
function callEvents(use) {
  const out = [];
  const input = use.input || {};
  if (use.name === 'Bash') {
    const c = String(input.command || '');
    if (/\bnode\s+(?:-e|--eval)\b|\bnode\s*<</.test(c)) out.push({ category: 'ad-hoc-code', detail: 'node -e' });
    if (/\bpython3?\s+-c\b|\bpython3?\s*<</.test(c)) out.push({ category: 'ad-hoc-code', detail: 'python -c' });
  }
  if ((use.name === 'Edit' || use.name === 'Write' || use.name === 'MultiEdit') && typeof input.file_path === 'string') {
    const m = PLUGIN_CACHE.exec(input.file_path);
    if (m) out.push({ category: 'plugin-cache-patch', detail: m[1].split('\\').join('/') });
    else if (use.name === 'Write' && SCRIPT_FILE.test(input.file_path)) out.push({ category: 'own-script', detail: `.${SCRIPT_FILE.exec(input.file_path)[1].toLowerCase()}` });
  }
  return out;
}

// ---- one transcript --------------------------------------------------------------------------------
function skillName(raw, inv) {
  const s = String(raw || '');
  if (s.startsWith('agentex:')) return s.slice('agentex:'.length);
  return inv.names.has(s) ? s : PROJECT_SKILL;
}
function agentName(type, inv) {
  const t = String(type || '');
  const bare = t.startsWith('agentex:') ? t.slice('agentex:'.length) : t;
  return (t.startsWith('agentex:') || inv.agents.has(bare)) ? `agent:${bare}` : 'agent:other';
}

// parseTranscript(text, inv, {skill}) → {recognized, cwd, events:[{category, detail, skill, date}], toolCalls, browserCalls, browserFailed}
function parseTranscript(text, inv, { skill = UNATTRIBUTED_SKILL } = {}) {
  const res = { recognized: false, cwd: null, events: [], toolCalls: 0, browserCalls: 0, browserFailed: 0 };
  const uses = new Map();
  let current = skill;
  let streak = null;
  const endStreak = () => {
    if (streak && streak.length >= STREAK_MIN) res.events.push({ category: 'failure-streak', detail: streak.verb, skill: streak.skill, date: streak.date });
    streak = null;
  };
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || (o.type !== 'user' && o.type !== 'assistant') || !o.message) continue;
    res.recognized = true;
    if (!res.cwd && typeof o.cwd === 'string') res.cwd = o.cwd;
    const date = typeof o.timestamp === 'string' ? o.timestamp.slice(0, 10) : null;
    const content = typeof o.message.content === 'string' ? [{ type: 'text', text: o.message.content }] : Array.isArray(o.message.content) ? o.message.content : [];
    for (const c of content) {
      if (!c || typeof c !== 'object') continue;
      if (o.type === 'user' && c.type === 'text' && typeof c.text === 'string') {
        if (/^\[Request interrupted by user/.test(c.text)) res.events.push({ category: 'user-interrupt', detail: '-', skill: current, date });
        const cmd = /<command-name>\/([\w:-]+)<\/command-name>/.exec(c.text);
        if (cmd && c.text.trimStart().startsWith('<command-')) {
          const name = cmd[1];
          if (name.startsWith('agentex:') || inv.names.has(name)) current = skillName(name, inv);
        }
      } else if (c.type === 'tool_use') {
        res.toolCalls++;
        uses.set(c.id, c);
        if (c.name === 'Skill' && c.input) current = skillName(c.input.skill, inv);
        for (const ev of callEvents(c)) res.events.push({ ...ev, skill: current, date });
      } else if (c.type === 'tool_result') {
        const use = uses.get(c.tool_use_id);
        if (!use) continue;
        const isBrowser = use.name === 'Bash' && /playwright-cli/.test(String((use.input || {}).command || ''));
        if (isBrowser) res.browserCalls++;
        const hit = classify(use, resultText(c.content), c.is_error === true);
        if (hit) res.events.push({ ...hit, skill: current, date });
        if (isBrowser) {
          if (hit && hit.category === 'browser') {
            res.browserFailed++;
            if (!streak) streak = { verb: playwrightVerb(use.input.command), skill: current, date, length: 0 };
            streak.length++;
          } else if (!hit || hit.category !== 'environment') endStreak();
        }
      }
    }
  }
  endStreak();
  return res;
}

// ---- collection over roots ---------------------------------------------------------------------------
function listJsonl(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isFile() && !e.isSymbolicLink() && e.name.endsWith('.jsonl')).map((e) => e.name).sort();
}
function readTranscript(abs) {
  try {
    const st = fs.lstatSync(abs);
    if (!st.isFile() || st.size > MAX_TRANSCRIPT_BYTES) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch { return null; }
}
function readMeta(abs) {
  try { return JSON.parse(fs.readFileSync(abs, 'utf8')); } catch { return {}; }
}
const cwdBase = (cwd) => String(cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop().toLowerCase();

// collect({roots, configDirs, sessionsDirs, inv}) →
//   {perRoot: Map(root → {signals, summary}), unattributed, unrecognized}
// inv: {names: Set of plugin skills and commands, agents: Set of plugin agents}
function collect({ roots, configDirs = [], sessionsDirs = [], inv }) {
  const state = new Map(roots.map((r) => [r, { seen: new Set(), events: [], summary: { sessions: 0, subagents: 0, toolCalls: 0, browserCalls: 0, browserFailed: 0, unrecognized: 0, tooLarge: 0 } }]));
  const add = (root, key, parsed, isSub) => {
    const st = state.get(root);
    st.seen.add(key);
    st.summary[isSub ? 'subagents' : 'sessions']++;
    st.summary.toolCalls += parsed.toolCalls;
    st.summary.browserCalls += parsed.browserCalls;
    st.summary.browserFailed += parsed.browserFailed;
    const session = key.split('/')[0];
    for (const ev of parsed.events) st.events.push({ ...ev, session });
  };
  for (const root of roots) {
    const st = state.get(root);
    const enc = encodeProjectDir(root);
    for (const cfg of configDirs) {
      const dir = path.join(cfg, 'projects', enc);
      for (const name of listJsonl(dir)) {
        const id = name.slice(0, -'.jsonl'.length);
        if (st.seen.has(id)) continue;
        const text = readTranscript(path.join(dir, name));
        if (text === null) { st.summary.tooLarge++; continue; }
        const parsed = parseTranscript(text, inv);
        if (!parsed.recognized) { st.summary.unrecognized++; st.seen.add(id); continue; }
        add(root, id, parsed, false);
        const subDir = path.join(dir, id, 'subagents');
        for (const sub of listJsonl(subDir)) {
          const key = `${id}/${sub}`;
          if (st.seen.has(key)) continue;
          const subText = readTranscript(path.join(subDir, sub));
          if (subText === null) { st.summary.tooLarge++; continue; }
          const meta = readMeta(path.join(subDir, sub.replace(/\.jsonl$/, '.meta.json')));
          const subParsed = parseTranscript(subText, inv, { skill: agentName(meta.agentType, inv) });
          if (subParsed.recognized) add(root, key, subParsed, true);
        }
      }
    }
  }
  let unattributed = 0; let unrecognized = 0;
  const byBase = new Map();
  for (const r of roots) { const b = path.basename(r).toLowerCase(); if (!byBase.has(b)) byBase.set(b, r); }
  for (const dir of sessionsDirs) {
    for (const name of listJsonl(dir)) {
      const text = readTranscript(path.join(dir, name));
      if (text === null) { unrecognized++; continue; }
      const parsed = parseTranscript(text, inv);
      if (!parsed.recognized) { unrecognized++; continue; }
      const root = byBase.get(cwdBase(parsed.cwd));
      if (!root) { unattributed++; continue; }
      const id = name.slice(0, -'.jsonl'.length);
      if (!state.get(root).seen.has(id)) add(root, id, parsed, false);
    }
  }
  const perRoot = new Map();
  for (const [root, st] of state) perRoot.set(root, { signals: aggregate(st.events), summary: st.summary });
  return { perRoot, unattributed, unrecognized };
}

function aggregate(events) {
  const groups = new Map();
  for (const ev of events) {
    const key = `${ev.category}\u0000${ev.detail}\u0000${ev.skill}`;
    let g = groups.get(key);
    if (!g) { g = { kind: 'session-friction', category: ev.category, detail: ev.detail, skill: ev.skill, count: 0, sessionIds: new Set(), first: null, last: null }; groups.set(key, g); }
    g.count++;
    g.sessionIds.add(ev.session);
    if (ev.date && (!g.first || ev.date < g.first)) g.first = ev.date;
    if (ev.date && (!g.last || ev.date > g.last)) g.last = ev.date;
  }
  return [...groups.values()]
    .map(({ sessionIds, ...g }) => ({ ...g, sessions: sessionIds.size }))
    .sort((a, b) => b.count - a.count || (a.category + a.detail < b.category + b.detail ? -1 : 1));
}

function loadAgents(pluginRoot) {
  try { return new Set(fs.readdirSync(path.join(pluginRoot, 'agents')).filter((n) => n.endsWith('.md')).map((n) => n.slice(0, -3))); } catch { return new Set(); }
}

module.exports = { encodeProjectDir, defaultConfigDirs, classify, commandFamily, parseTranscript, collect, loadAgents, STREAK_MIN, PROJECT_SKILL, UNATTRIBUTED_SKILL };
