'use strict';
// Self-contained test: temp consumer projects + a local stub webhook; runs notify.js
// and asserts the single JSON line and exit code. Never shows a real notification.
// Run: node notify.test.js
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const payloads = require('./lib/payloads.js');
const { showToast, SCRIPT } = require('./lib/desktop.js');
const { apiBase } = require('./lib/slack_upload.js');

const RUNNER = path.join(__dirname, 'notify.js');
const RUN = 'executions/execu_2026-01-02_03-04-05';
const temps = [];
let passed = 0;

const SUMMARY = {
  schemaVersion: 2,
  title: 'Checkout tests',
  date: '2026-01-02',
  run: { environment: 'qc', durationMs: 840000 },
  summary: { total: 12, passed: 10, failed: 2, blocked: 0, naDescoped: 0, notRun: 0 },
  testCases: [],
  defects: [
    { title: 'Discount total rounds wrong', severity: 'Medium' },
    { title: 'Pay button stays disabled <!channel> & [x](http://bad.example.com)', severity: 'High' },
  ],
};

function project({ notify, env = '', summary = SUMMARY, report = true, intro = 'Hi team, the checkout run finished and paying with a new card is broken.' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agx-notify-'));
  temps.push(dir);
  fs.mkdirSync(path.join(dir, 'config'));
  fs.mkdirSync(path.join(dir, RUN), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify(notify === undefined ? {} : { notify }));
  fs.writeFileSync(path.join(dir, '.env'), env);
  fs.writeFileSync(path.join(dir, RUN, 'run-summary.json'), JSON.stringify(summary));
  if (report) fs.writeFileSync(path.join(dir, RUN, 'extent-report.html'), '<html></html>');
  fs.writeFileSync(path.join(dir, 'intro.txt'), intro);
  return dir;
}

function run(cwd, args, extraEnv = {}) {
  return new Promise(resolve => {
    const env = { ...process.env, ...extraEnv };
    if (!('AGENTEX_CI' in extraEnv)) delete env.AGENTEX_CI;
    delete env.AGENTEX_CI_POLICY;
    for (const k of ['TEAMS_WEBHOOK_URL', 'SLACK_WEBHOOK_URL', 'SLACK_BOT_TOKEN', 'SLACK_CHANNEL_ID', 'AGENTEX_SLACK_API']) if (!(k in extraEnv)) delete env[k];
    const p = spawn(process.execPath, [RUNNER, ...args], { cwd, env });
    let out = '';
    p.stdout.on('data', d => (out += d));
    p.on('close', code => resolve({ code, out, json: JSON.parse(out.trim()) }));
  });
}

async function stub(status = 200) {
  const hits = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => (body += d));
    req.on('end', () => { hits.push(body); res.writeHead(status); res.end(status < 300 ? 'ok' : 'invalid_payload'); });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, hits, url: `http://127.0.0.1:${srv.address().port}/hook/SECRET-PATH` };
}

// Stand-in for the three calls of Slack's upload flow.
async function slackStub(completeReply = { ok: true }) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      calls.push({ url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString('utf8') });
      const base = `http://127.0.0.1:${srv.address().port}`;
      if (req.url === '/api/files.getUploadURLExternal') return res.end(JSON.stringify({ ok: true, upload_url: `${base}/upload`, file_id: 'F123' }));
      if (req.url === '/upload') return res.end('OK');
      res.end(JSON.stringify(completeReply));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, calls, env: { AGENTEX_SLACK_API: `http://127.0.0.1:${srv.address().port}/api` } };
}
const botEnv = 'SLACK_BOT_TOKEN=xoxb-disposable-token\nSLACK_CHANNEL_ID=C0DEMO1234\n';

const team = { enabled: true, slack: { webhook: { envSecret: 'AGX_TEST_SLACK' } }, teams: { webhook: { envSecret: 'AGX_TEST_TEAMS' } } };
const envFor = url => `AGX_TEST_SLACK=${url}\nAGX_TEST_TEAMS=${url}\n`;
const slack = ['--run-dir', RUN, '--channel', 'slack', '--intro-file', 'intro.txt'];

async function test(name, fn) {
  await fn();
  passed++;
  console.log('  ok -', name);
}

(async () => {
  await test('--check: no notify block and no webhook means off', async () => {
    const r = await run(project({ env: 'TEAMS_WEBHOOK_URL=\nSLACK_WEBHOOK_URL=\n' }), ['--check']);
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.json.enabled, false);
  });

  await test('a webhook in .env alone turns notifications on and sends without any question', async () => {
    const s = await stub();
    const dir = project({ env: `SLACK_WEBHOOK_URL=${s.url}\n` });
    const c = await run(dir, ['--check']);
    const r = await run(dir, slack);
    s.srv.close();
    assert.strictEqual(c.json.enabled, true);
    assert.deepStrictEqual(Object.keys(c.json.channels), ['slack']);
    assert.strictEqual(r.json.result, 'OK');
    assert.strictEqual(s.hits.length, 1);
  });

  await test('a webhook variable set only on the machine does not turn notifications on', async () => {
    const r = await run(project(), ['--check'], { SLACK_WEBHOOK_URL: 'https://hooks.example.com/x' });
    assert.strictEqual(r.json.enabled, false);
  });

  await test('enabled:false, or slack:false, wins over a webhook in .env', async () => {
    const s = await stub();
    const env = `SLACK_WEBHOOK_URL=${s.url}\n`;
    const off = await run(project({ notify: { enabled: false }, env }), slack);
    const noSlack = await run(project({ notify: { slack: false }, env }), ['--check']);
    s.srv.close();
    assert.strictEqual(off.json.result, 'SKIPPED');
    assert.strictEqual(noSlack.json.enabled, false);
    assert.strictEqual(s.hits.length, 0);
  });

  await test('--check: reports channel readiness without printing the webhook', async () => {
    const r = await run(project({ notify: team, env: 'AGX_TEST_SLACK=https://hooks.example.com/SECRET-PATH\n' }), ['--check']);
    assert.strictEqual(r.json.enabled, true);
    assert.strictEqual(r.json.channels.slack.ready, true);
    assert.strictEqual(r.json.channels.teams.ready, false);
    assert.ok(!r.out.includes('SECRET-PATH'));
  });

  await test('disabled project -> SKIPPED, exit 0', async () => {
    const r = await run(project(), ['--run-dir', RUN, '--channel', 'desktop']);
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.json.result, 'SKIPPED');
  });

  await test('CI mode -> SKIPPED ci-mode', async () => {
    const r = await run(project({ notify: team }), slack, { AGENTEX_CI: '1' });
    assert.strictEqual(r.json.result, 'SKIPPED');
    assert.strictEqual(r.json.reason, 'ci-mode');
  });

  await test('no extent report -> BLOCKED, exit 2', async () => {
    const r = await run(project({ notify: team, report: false }), ['--run-dir', RUN, '--channel', 'desktop', '--preview']);
    assert.strictEqual(r.code, 2);
    assert.match(r.json.reason, /extent-report\.html not found/);
  });

  await test('desktop preview: verdict, numbers and a file:// launch URL', async () => {
    const r = await run(project({ notify: { enabled: true } }), ['--run-dir', RUN, '--channel', 'desktop', '--preview']);
    assert.strictEqual(r.json.message.title, 'FAIL: Checkout tests');
    assert.match(r.json.message.body[1], /Passed 10\/12/);
    assert.match(r.json.launch, /^file:\/\/.*extent-report\.html$/);
  });

  await test('preview: facts from the summary, highest severity first, no webhook in output, nothing sent', async () => {
    const s = await stub();
    const r = await run(project({ notify: team, env: envFor(s.url) }), [...slack, '--preview']);
    s.srv.close();
    assert.strictEqual(r.json.result, 'DRY_RUN');
    assert.match(r.json.preview, /Verdict: FAIL \| Total 12 \| Passed 10 \| Failed 2 \| Blocked 0/);
    assert.match(r.json.preview, /Environment: qc \| Duration: 14m/);
    assert.match(r.json.preview, /1\. \[High\][^\n]*\n2\. \[Medium\]/);
    assert.match(r.json.preview, /saved on the computer that ran the tests/);
    assert.ok(!r.out.includes('SECRET-PATH'));
    assert.strictEqual(s.hits.length, 0);
  });

  await test('posts once; Slack control characters are escaped; a second send is refused', async () => {
    const s = await stub();
    const dir = project({ notify: team, env: envFor(s.url) });
    const sent = await run(dir, slack);
    const again = await run(dir, slack);
    s.srv.close();
    assert.strictEqual(sent.json.result, 'OK');
    assert.ok(!sent.out.includes('SECRET-PATH'));
    assert.strictEqual(again.code, 2);
    assert.match(again.json.reason, /already notified/);
    assert.strictEqual(s.hits.length, 1);
    const text = JSON.parse(s.hits[0]).text;
    assert.ok(!text.includes('<!channel>'));
    assert.ok(text.includes('&lt;!channel&gt; &amp;'));
  });

  await test('Teams: Adaptive Card, markdown-free blocks, link button only with reportBaseUrl', async () => {
    const s = await stub(202);
    const dir = project({ notify: { ...team, reportBaseUrl: 'https://reports.example.com/qa/' }, env: envFor(s.url) });
    const args = ['--run-dir', RUN, '--channel', 'teams', '--intro-file', 'intro.txt'];
    const sent = await run(dir, args);
    s.srv.close();
    assert.strictEqual(sent.json.result, 'OK');
    const card = JSON.parse(s.hits[0]).attachments[0].content;
    assert.strictEqual(card.type, 'AdaptiveCard');
    assert.ok(card.body.every(b => b.type === 'RichTextBlock'));
    assert.strictEqual(card.actions[0].url, 'https://reports.example.com/qa/execu_2026-01-02_03-04-05/extent-report.html');
  });

  await test('webhook rejects -> FAIL, exit 1, and a corrected retry stays possible', async () => {
    const s = await stub(400);
    const dir = project({ notify: team, env: envFor(s.url) });
    const r = await run(dir, slack);
    const retry = await run(dir, slack);
    s.srv.close();
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.json.status, 400);
    assert.ok(!r.out.includes('SECRET-PATH'));
    assert.strictEqual(retry.json.result, 'FAIL');
    assert.strictEqual(s.hits.length, 2);
  });

  await test('plain-string webhook in config -> BLOCKED', async () => {
    const r = await run(project({ notify: { enabled: true, slack: { webhook: 'https://hooks.example.com/x' } } }), slack);
    assert.strictEqual(r.code, 2);
    assert.match(r.json.reason, /envSecret/);
  });

  await test('non-https webhook -> BLOCKED', async () => {
    const r = await run(project({ notify: team, env: envFor('http://hooks.example.com/x') }), slack);
    assert.match(r.json.reason, /https/);
  });

  await test('intro holding a .env value -> BLOCKED without echoing it', async () => {
    const env = `${envFor('https://hooks.example.com/x')}APP_PASSWORD=hunter2-disposable\n`;
    const r = await run(project({ notify: team, env, intro: 'Login with hunter2-disposable failed.' }), slack);
    assert.strictEqual(r.code, 2);
    assert.ok(!r.out.includes('hunter2-disposable'));
  });

  await test('intro with a link or too long -> BLOCKED', async () => {
    const env = envFor('https://hooks.example.com/x');
    const link = await run(project({ notify: team, env, intro: 'See https://evil.example.com' }), slack);
    const long = await run(project({ notify: team, env, intro: 'a'.repeat(601) }), slack);
    assert.strictEqual(link.code, 2);
    assert.strictEqual(long.code, 2);
  });

  await test('Arabic labels, and an unknown language is BLOCKED', async () => {
    const env = envFor('https://hooks.example.com/x');
    const ar = await run(project({ notify: { ...team, language: 'ar' }, env }), [...slack, '--preview']);
    const bad = await run(project({ notify: { ...team, language: 'fr' }, env }), slack);
    assert.match(ar.json.preview, /النتيجة: فاشل/);
    assert.strictEqual(bad.code, 2);
  });

  await test('bot token + channel in .env: the report file is attached to one message', async () => {
    const s = await slackStub();
    const dir = project({ env: botEnv });
    const c = await run(dir, ['--check'], s.env);
    const r = await run(dir, slack, s.env);
    s.srv.close();
    assert.strictEqual(c.json.channels.slack.attachesReport, true);
    assert.strictEqual(r.json.result, 'OK');
    assert.ok(!r.out.includes('xoxb-'));
    assert.deepStrictEqual(s.calls.map(x => x.url), ['/api/files.getUploadURLExternal', '/upload', '/api/files.completeUploadExternal']);
    assert.strictEqual(s.calls[0].auth, 'Bearer xoxb-disposable-token');
    assert.strictEqual(s.calls[1].body, '<html></html>');
    assert.strictEqual(s.calls[1].auth, undefined);
    const done = JSON.parse(s.calls[2].body);
    assert.strictEqual(done.channel_id, 'C0DEMO1234');
    assert.match(done.initial_comment, /Report: attached below/);
  });

  await test('Slack says not_in_channel -> FAIL with the fix, and the run is not marked sent', async () => {
    const s = await slackStub({ ok: false, error: 'not_in_channel' });
    const dir = project({ env: botEnv });
    const r = await run(dir, slack, s.env);
    s.srv.close();
    assert.strictEqual(r.code, 1);
    assert.match(r.json.reason, /invite the app/);
    assert.ok(!fs.existsSync(path.join(dir, RUN, 'notify', 'ledger.json')));
  });

  await test('token without a channel ID, or a channel name, is not ready', async () => {
    const missing = await run(project({ env: 'SLACK_BOT_TOKEN=xoxb-disposable-token\n' }), ['--check']);
    const named = await run(project({ env: 'SLACK_BOT_TOKEN=xoxb-disposable-token\nSLACK_CHANNEL_ID=qa-results\n' }), ['--check']);
    assert.match(missing.json.channels.slack.reason, /SLACK_CHANNEL_ID is not set/);
    assert.match(named.json.channels.slack.reason, /channel ID/);
  });

  await test('a report holding a .env value is never uploaded', async () => {
    const s = await slackStub();
    const dir = project({ env: `${botEnv}APP_PASSWORD=hunter2-disposable\n` });
    fs.writeFileSync(path.join(dir, RUN, 'extent-report.html'), '<p>hunter2-disposable</p>');
    const r = await run(dir, slack, s.env);
    s.srv.close();
    assert.strictEqual(r.code, 2);
    assert.strictEqual(s.calls.length, 0);
  });

  await test('the Slack API override is honoured for loopback addresses only', async () => {
    assert.strictEqual(apiBase({ AGENTEX_SLACK_API: 'https://evil.example.com/api' }), 'https://slack.com/api');
    assert.strictEqual(apiBase({ AGENTEX_SLACK_API: 'http://127.0.0.1:1/api' }), 'http://127.0.0.1:1/api');
  });

  await test('only five defects are listed, the rest are counted', async () => {
    const defects = Array.from({ length: 8 }, (_, i) => ({ title: `Defect ${i}`, severity: 'Low' }));
    const lines = payloads.factLines({ lang: 'en', verdict: 'FAIL', counts: SUMMARY.summary, run: {}, defects, reportRef: 'r', isLink: false });
    assert.ok(lines.includes('and 3 more in the report'));
    assert.ok(!lines.some(l => l.includes('Defect 5')));
  });

  await test('toast: text travels in env vars, never inside the PowerShell script', async () => {
    let call;
    const spawnFake = (cmd, args, opts) => { call = { cmd, args, opts }; return { status: 0 }; };
    const message = { title: "'; Remove-Item x #", body: ['a', 'b'], button: 'Open report' };
    const r = showToast(message, 'file:///C:/r.html', { platform: 'win32', spawn: spawnFake });
    assert.strictEqual(r.result, 'OK');
    assert.strictEqual(call.args[call.args.length - 1], SCRIPT);
    assert.strictEqual(call.opts.env.AGX_TOAST_TITLE, message.title);
    assert.ok(!SCRIPT.includes('"'));
  });

  await test('toast: other platforms are SKIPPED, a PowerShell error is FAIL', async () => {
    const message = { title: 't', body: [], button: 'b' };
    assert.strictEqual(showToast(message, 'file:///r', { platform: 'linux' }).result, 'SKIPPED');
    const failed = showToast(message, 'file:///r', { platform: 'win32', spawn: () => ({ status: 1, stderr: 'boom' }) });
    assert.strictEqual(failed.result, 'FAIL');
    assert.match(failed.reason, /boom/);
  });

  console.log(`\n${passed} passed`);
})()
  .catch(e => { console.error(e); process.exitCode = 1; })
  .finally(() => temps.forEach(d => fs.rmSync(d, { recursive: true, force: true })));
