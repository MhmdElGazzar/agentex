'use strict';
// Tests for scripts/harvest/session_friction.js and its wiring into harvest.js — the agent's
// execution friction read from the host's session transcripts.
// Run: node scripts/harvest/session_friction.test.js
// Offline. Config dirs, sessions dirs and roots are temp folders; transcripts are written in
// the host's JSONL shape (one event per line, tool_use in assistant content, tool_result in
// user content).
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sf = require('./session_friction.js');
const harvest = require('./harvest.js');
const REPO = path.resolve(__dirname, '..', '..');

let passed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.stack ? e.message : e}`); }
}
const tmp = (p = 'agentex-sf-') => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
function write(abs, text) { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, text); }

// Sentinels that must never reach a report: command text, a URL, a selector, a typed value.
const URL_SENTINEL = ['https://app', 'sentinel', 'test/login'].join('.');
const VALUE_SENTINEL = ['SF', 'TYPED', 'VALUE', '91'].join('_');
const SELECTOR_SENTINEL = ['#pay', 'sentinel', 'button'].join('-');

// A tiny transcript builder.
let n = 0;
const ts = (i) => `2026-10-${String(10 + (i % 15)).padStart(2, '0')}T10:00:00.000Z`;
function session({ cwd = '/x/proj', events }) {
  const lines = [JSON.stringify({ type: 'queue-operation', operation: 'enqueue' })];
  for (const ev of events) {
    const id = `toolu_${++n}`;
    if (ev.userText) { lines.push(JSON.stringify({ type: 'user', cwd, timestamp: ts(n), message: { role: 'user', content: ev.userText } })); continue; }
    lines.push(JSON.stringify({ type: 'assistant', cwd, timestamp: ts(n), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: ev.tool || 'Bash', input: ev.input }] } }));
    if (ev.result !== undefined) lines.push(JSON.stringify({ type: 'user', cwd, timestamp: ts(n), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: !!ev.isError, content: ev.result }] } }));
  }
  return `${lines.join('\n')}\n`;
}
const pw = (verb, args, result, isError = false) => ({ input: { command: `npx playwright-cli -s=s1 ${verb} ${args}` }, result, isError });

function counts(signals) {
  const m = {};
  for (const s of signals) m[`${s.category}|${s.detail}|${s.skill}`] = s.count;
  return m;
}

(async () => {
  await test('encodeProjectDir: every non-alphanumeric character becomes a dash', () => {
    assert.strictEqual(sf.encodeProjectDir('/Users/a-b/My_Projects/P_C'), '-Users-a-b-My-Projects-P-C');
    assert.strictEqual(sf.encodeProjectDir('C:\\work\\p.c'), 'C--work-p-c');
  });

  await test('classify: browser failures by kind, environment apart, app console errors ignored', () => {
    const c = (cmd, text, isError = false) => sf.classify({ name: 'Bash', input: { command: cmd } }, text, isError);
    assert.deepStrictEqual(c('npx playwright-cli click e12', '### Error\nTimeoutError: Timeout 5000ms exceeded.'), { category: 'browser', detail: 'timeout (click)' });
    assert.deepStrictEqual(c('npx playwright-cli click "x"', '### Error\nError: "x" does not match any elements.'), { category: 'browser', detail: 'no-match (click)' });
    assert.deepStrictEqual(c('npx playwright-cli click e3', '### Error\nError: Ref e3 not found in the current page snapshot.'), { category: 'browser', detail: 'stale-ref (click)' });
    assert.deepStrictEqual(c('npx playwright-cli check e4', '### Error\n<label> intercepts pointer events'), { category: 'browser', detail: 'intercepted (check)' });
    assert.deepStrictEqual(c('npx playwright-cli run-code "x"', '### Error\nError: strict mode violation: getByRole'), { category: 'browser', detail: 'strict-mode (run-code)' });
    assert.deepStrictEqual(c('npx playwright-cli run-code "x"', '### Error\nReferenceError: require is not defined'), { category: 'browser', detail: 'code-error (run-code)' });
    assert.deepStrictEqual(c('npx playwright-cli open --timeout 5', 'Exit code 1\nUnknown option: --timeout', true), { category: 'unknown-command', detail: 'playwright-cli open' });
    assert.deepStrictEqual(c('npx playwright-cli goto u', '### Error\nError: net::ERR_NAME_NOT_RESOLVED at u'), { category: 'environment', detail: 'network' });
    assert.strictEqual(c('npx playwright-cli console', '[ERROR] TypeError: Cannot read properties of undefined'), null);
    assert.strictEqual(c('npx playwright-cli snapshot', '### Page\n- Page URL: u'), null);
  });

  await test('classify: plugin script reasons, failed commands by family, declines are not friction', () => {
    const c = (cmd, text, isError = false) => sf.classify({ name: 'Bash', input: { command: cmd } }, text, isError);
    assert.deepStrictEqual(c('node "/c/plugins/cache/agentex/1.0/skills/x/scripts/create-cases.js" --spec a', '{"ok":false,"result":"ERROR","reason":"dup-check-failed"}', true), { category: 'plugin-script', detail: 'create-cases.js: dup-check-failed' });
    assert.deepStrictEqual(c('az boards work-item show --id 1', 'ERROR: TF401320', true), { category: 'command-failed', detail: 'az boards' });
    assert.deepStrictEqual(c('cd /a && node -e "x"', 'SyntaxError', true), { category: 'command-failed', detail: 'node -e' });
    assert.deepStrictEqual(c('9ffad0fd-49d0" --x', 'nope', true), { category: 'command-failed', detail: 'shell' });
    assert.strictEqual(sf.classify({ name: 'Edit', input: {} }, "The user doesn't want to proceed with this tool use.", true), null);
    assert.deepStrictEqual(sf.classify({ name: 'Edit', input: {} }, 'String to replace not found in file.', true), { category: 'tool-error', detail: 'Edit' });
    assert.strictEqual(c('ls', 'a\nb', false), null);
  });

  // ---- harvest wiring ------------------------------------------------------------------------
  const root = path.join(tmp(), 'proj-a'); fs.mkdirSync(root);
  const other = path.join(tmp(), 'proj-b'); fs.mkdirSync(other);
  const cfg1 = tmp('agentex-sf-cfg1-'); const cfg2 = tmp('agentex-sf-cfg2-');
  const enc = sf.encodeProjectDir(root);
  const S1 = session({ cwd: root, events: [
    { tool: 'Skill', input: { skill: 'agentex:execute-test' }, result: 'Launching skill' },
    pw('fill', `e5 "${VALUE_SENTINEL}"`, '### Error\nTimeoutError: Timeout 5000ms exceeded.'),
    pw('click', `"${SELECTOR_SENTINEL}"`, `### Error\nError: "${SELECTOR_SENTINEL}" does not match any elements.`),
    pw('click', `"${SELECTOR_SENTINEL}"`, `### Error\nError: "${SELECTOR_SENTINEL}" does not match any elements.`),
    pw('goto', URL_SENTINEL, `### Error\nError: net::ERR_NAME_NOT_RESOLVED at ${URL_SENTINEL}`),
    { input: { command: `node -e "console.log('${VALUE_SENTINEL}')"` }, result: 'ok' },
    { tool: 'Edit', input: { file_path: '/home/u/.claude/plugins/cache/elgazzar-plugins/agentex/0.21.1/skills/bug-report/scripts/_lib.js', old_string: 'a', new_string: 'b' }, result: 'ok' },
    { tool: 'Write', input: { file_path: `${root}/.agentex/scripts/own-helper.js`, content: VALUE_SENTINEL }, result: 'ok' },
    { userText: '[Request interrupted by user]' },
    { tool: 'Skill', input: { skill: 'our-local-skill' }, result: 'Launching skill' },
    { input: { command: 'az boards work-item create --title x' }, result: 'ERROR: TF401320', isError: true },
  ] });
  write(path.join(cfg1, 'projects', enc, 'sess-1.jsonl'), S1);
  write(path.join(cfg2, 'projects', enc, 'sess-1.jsonl'), S1);                  // the same session in a second profile
  write(path.join(cfg1, 'projects', enc, 'sess-1', 'subagents', 'agent-a1.jsonl'), session({ cwd: root, events: [
    pw('click', 'e9', '### Error\nTimeoutError: Timeout 5000ms exceeded.'),
  ] }));
  write(path.join(cfg1, 'projects', enc, 'sess-1', 'subagents', 'agent-a1.meta.json'), JSON.stringify({ agentType: 'agentex:qa-executor' }));
  write(path.join(cfg1, 'projects', enc, 'notes.jsonl'), 'not a transcript\n{"a":1}\n');
  // A copied transcript from another machine, matched to a root by its cwd basename.
  const copied = tmp('agentex-sf-copied-');
  write(path.join(copied, 'sess-9.jsonl'), session({ cwd: 'd:\\work\\space\\proj-b', events: [
    { tool: 'Skill', input: { skill: 'agentex:test-design' }, result: 'Launching skill' },
    pw('click', 'e1', '### Error\nTimeoutError: Timeout 5000ms exceeded.'),
    pw('click', 'e1', '### Error\nTimeoutError: Timeout 5000ms exceeded.'),
    pw('click', 'e1', '### Error\nTimeoutError: Timeout 5000ms exceeded.'),
  ] }));
  write(path.join(copied, 'sess-10.jsonl'), session({ cwd: 'd:\\work\\space\\unknown-proj', events: [pw('click', 'e1', '### Error\nTimeoutError: x')] }));

  const before = fs.readFileSync(path.join(cfg1, 'projects', enc, 'sess-1.jsonl'));
  const out = path.join(tmp('agentex-sf-out-'), 'r');
  const r = await harvest.run(['--root', root, '--root', other, '--sessions-dir', copied, '--out', out], { configDirs: [cfg1, cfg2], pluginRepo: REPO });

  await test('harvest: exit 0 and the session-friction count on the stdout line', () => {
    assert.strictEqual(r.code, 0, JSON.stringify(r.out));
    assert.ok(r.out.signals['session-friction'] > 0);
  });

  const json = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'));
  const md = fs.readFileSync(path.join(out, 'report.md'), 'utf8');
  const a = json.signals.filter((s) => s.project === 'proj-a' && s.kind === 'session-friction');
  const b = json.signals.filter((s) => s.project === 'proj-b' && s.kind === 'session-friction');

  await test('harvest: friction attributed to the active plugin skill, a session counted once across profiles', () => {
    const m = counts(a);
    assert.strictEqual(m['browser|timeout (fill)|execute-test'], 1);
    assert.strictEqual(m['browser|no-match (click)|execute-test'], 2);
    assert.strictEqual(m['environment|network|execute-test'], 1);
    assert.strictEqual(m['ad-hoc-code|node -e|execute-test'], 1);
    assert.strictEqual(m['plugin-cache-patch|skills/bug-report/scripts/_lib.js|execute-test'], 1);
    assert.strictEqual(m['own-script|.js|execute-test'], 1);
    assert.strictEqual(m['user-interrupt|-|execute-test'], 1);
    assert.strictEqual(m['command-failed|az boards|project-skill'], 1, 'a non-plugin skill is named generically');
    assert.ok(a.every((s) => s.sessions === 1));
  });

  await test('harvest: a subagent transcript counts under its plugin agent; an unrecognised file is skipped', () => {
    assert.strictEqual(counts(a)['browser|timeout (click)|agent:qa-executor'], 1);
    const root0 = json.roots.find((x) => x.label === 'proj-a');
    assert.strictEqual(root0.sessions.sessions, 1);
    assert.strictEqual(root0.sessions.subagents, 1);
    assert.strictEqual(root0.sessions.unrecognized, 1);
  });

  await test('harvest: --sessions-dir matches a copied transcript by its cwd basename, failure streaks counted', () => {
    const m = counts(b);
    assert.strictEqual(m['browser|timeout (click)|test-design'], 3);
    assert.strictEqual(m['failure-streak|click|test-design'], 1);
    assert.strictEqual(json.sessionsUnattributed, 1);
  });

  await test('harvest: no command text, URL, selector or typed value reaches the report', () => {
    for (const text of [md, JSON.stringify(json)]) {
      for (const s of [URL_SENTINEL, VALUE_SENTINEL, SELECTOR_SENTINEL, 'work-item create']) assert.ok(!text.includes(s), `leaked ${s}`);
    }
  });

  await test('harvest: the report has a session section naming environment friction apart', () => {
    assert.ok(/## Session friction/.test(md));
    assert.ok(/environment/i.test(md));
    assert.ok(/proj-a: 1 session/.test(md));
  });

  await test('harvest: transcripts are only read', () => {
    assert.ok(before.equals(fs.readFileSync(path.join(cfg1, 'projects', enc, 'sess-1.jsonl'))));
  });

  await test('harvest: --no-sessions reads no transcript', async () => {
    const out2 = path.join(tmp('agentex-sf-out-'), 'r');
    const r2 = await harvest.run(['--root', root, '--no-sessions', '--out', out2], { configDirs: [cfg1], pluginRepo: REPO });
    assert.strictEqual(r2.code, 0);
    assert.strictEqual(r2.out.signals['session-friction'], 0);
  });

  await test('harvest: a --sessions-dir inside the plugin repo is refused', async () => {
    const r3 = await harvest.run(['--root', root, '--sessions-dir', path.join(REPO, 'scripts'), '--out', path.join(tmp(), 'r')], { configDirs: [], pluginRepo: REPO });
    assert.strictEqual(r3.code, 2);
    assert.strictEqual(r3.out.reason, 'sessions-dir-in-plugin-repo');
  });

  await test('defaultConfigDirs: CLAUDE_CONFIG_DIR first, then ~/.claude and every Claude Studio profile', () => {
    const home = tmp('agentex-sf-home-');
    fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude-studio', 'profiles', 'p1', 'config', 'projects'), { recursive: true });
    const dirs = sf.defaultConfigDirs({ CLAUDE_CONFIG_DIR: '/custom' }, home);
    assert.deepStrictEqual(dirs, ['/custom', path.join(home, '.claude'), path.join(home, '.claude-studio', 'profiles', 'p1', 'config')]);
  });

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
})();
