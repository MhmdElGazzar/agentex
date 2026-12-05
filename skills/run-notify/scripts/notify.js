#!/usr/bin/env node
'use strict';
// AgenTeX run notifier — tells people a run is done and its Extent report is ready.
// Usage:
//   node notify.js --check
//   node notify.js --run-dir <executions/execu_...> --channel desktop [--intro-file <f>]
//   node notify.js --run-dir <dir> --channel teams|slack --intro-file <f>     # sends
//   (--preview shows the message and sends nothing; --resend repeats a recorded notification)
// SLACK_BOT_TOKEN + SLACK_CHANNEL_ID in .env post to Slack with the report file attached.
// A webhook in the project's .env (TEAMS_WEBHOOK_URL / SLACK_WEBHOOK_URL) turns notifications
// on by itself; config/project.json "notify" tunes or (enabled:false) switches them off.
// Prints ONE JSON line: {"result":"OK|DRY_RUN|SKIPPED|FAIL|BLOCKED", ...}.
// Exit: 0 OK/DRY_RUN/SKIPPED, 1 send failed, 2 BLOCKED or usage.
// Webhook URLs are secrets: read from .env, never printed.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..', '..', '..');
const pc = require(path.join(root, 'scripts', 'lib', 'project_config.js'));
const { computeVerdict, resolvePolicy, COUNT_KEYS } = require(path.join(root, 'skills', 'test-execution', 'scripts', 'write_verdict.js'));
const payloads = require('./lib/payloads.js');
const { showToast } = require('./lib/desktop.js');
const { uploadReport } = require('./lib/slack_upload.js');

const TEAM_CHANNELS = ['teams', 'slack'];
const DEFAULT_ENV = { teams: 'TEAMS_WEBHOOK_URL', slack: 'SLACK_WEBHOOK_URL' };
const CHANNELS = ['desktop', ...TEAM_CHANNELS];
const BOT_ENV = { token: 'SLACK_BOT_TOKEN', channel: 'SLACK_CHANNEL_ID' };
const MAX_INTRO = 600;
const MIN_SECRET = 6;
const REPORT = 'extent-report.html';

class Blocked extends Error {}
const block = reason => { throw new Blocked(reason); };

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) block(`unexpected argument: ${argv[i]}`);
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    o[key] = next !== undefined && !next.startsWith('--') ? (i++, next) : true;
  }
  return o;
}

// The default webhook names count only when the project's own .env holds them: a variable
// that happens to exist on the machine must never start posting a project's results.
function inProjectEnv(cwd, name) {
  try { return pc.parseEnvValue(fs.readFileSync(path.join(cwd, '.env'), 'utf8'), name) !== null; }
  catch { return false; }
}

function loadSettings(cwd) {
  const raw = pc.loadProjectConfig(cwd).notify || {};
  const language = raw.language === undefined ? 'en' : raw.language;
  if (!payloads.LABELS[language]) block(`notify.language must be "en" or "ar", got ${JSON.stringify(language)}`);
  const settings = { ...raw, language, desktop: raw.desktop !== false };
  let hasWebhook = false;
  for (const channel of TEAM_CHANNELS) {
    if (raw[channel] === false) { delete settings[channel]; continue; }
    const configured = raw[channel] && raw[channel].webhook;
    if (!configured && inProjectEnv(cwd, DEFAULT_ENV[channel])) settings[channel] = { webhook: { envSecret: DEFAULT_ENV[channel] } };
    const field = settings[channel] && settings[channel].webhook;
    if (field && (typeof field === 'string' || pc.readEnvVar(cwd, field.envSecret || ''))) hasWebhook = true;
  }
  // A Slack bot can attach the report file; when its keys are in .env it replaces the webhook.
  if (raw.slack !== false && Object.values(BOT_ENV).some(name => inProjectEnv(cwd, name))) {
    settings.slack = { ...settings.slack, attach: true };
    if (pc.readEnvVar(cwd, BOT_ENV.token)) hasWebhook = true;
  }
  settings.enabled = raw.enabled === false ? false : raw.enabled === true || hasWebhook;
  return settings;
}

// The webhook is a secret, so only the { envSecret } form is accepted.
function resolveWebhook(cwd, settings, channel) {
  const field = settings[channel] && settings[channel].webhook;
  if (!field) block(`${channel} is not configured: add notify.${channel}.webhook = { "envSecret": "NAME" } to config/project.json`);
  if (typeof field !== 'object' || typeof field.envSecret !== 'string') {
    block(`notify.${channel}.webhook must be { "envSecret": "NAME" } — a webhook URL is a secret and belongs in .env only`);
  }
  const value = pc.readEnvVar(cwd, field.envSecret);
  if (!value) block(`env var ${field.envSecret} (${channel} webhook) is not set`);
  let url;
  try { url = new URL(value); } catch { block(`env var ${field.envSecret} is not a valid URL`); }
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) block(`env var ${field.envSecret} must be an https URL`);
  return value;
}

function resolveBot(cwd) {
  const token = pc.readEnvVar(cwd, BOT_ENV.token);
  const channelId = pc.readEnvVar(cwd, BOT_ENV.channel);
  if (!token) block(`env var ${BOT_ENV.token} is not set (needed to attach the report in Slack)`);
  if (!channelId) block(`env var ${BOT_ENV.channel} is not set (needed to attach the report in Slack)`);
  if (!/^[CGD][A-Z0-9]{6,}$/.test(channelId)) block(`env var ${BOT_ENV.channel} must be the channel ID (like C0123ABCD), not the channel name`);
  return { token, channelId };
}

function check(cwd) {
  const settings = loadSettings(cwd);
  const channels = {};
  for (const channel of TEAM_CHANNELS) {
    if (!settings[channel]) continue;
    try {
      if (settings[channel].attach) { resolveBot(cwd); channels[channel] = { ready: true, attachesReport: true }; }
      else { resolveWebhook(cwd, settings, channel); channels[channel] = { ready: true }; }
    }
    catch (e) {
      if (!(e instanceof Blocked)) throw e;
      channels[channel] = { ready: false, reason: e.message };
    }
  }
  const ci = process.env.AGENTEX_CI === '1';
  return { result: 'OK', enabled: settings.enabled && !ci, ciMode: ci, language: settings.language, desktop: settings.desktop, channels };
}

function loadRun(cwd, runDirArg) {
  const runDir = path.resolve(cwd, runDirArg);
  const report = path.join(runDir, REPORT);
  if (!fs.existsSync(report)) block(`${REPORT} not found in ${runDirArg} — notify only after the Extent report is built`);
  let data;
  try { data = JSON.parse(fs.readFileSync(path.join(runDir, 'run-summary.json'), 'utf8')); }
  catch (e) { block(`run-summary.json unreadable in ${runDirArg}: ${e.code || e.message}`); }
  const summary = data && data.summary;
  if (!summary || typeof summary.total !== 'number') block('run-summary.json has no summary counts');
  const counts = {};
  for (const k of new Set(['total', ...COUNT_KEYS])) {
    const v = summary[k] === undefined ? 0 : summary[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) block(`summary.${k} must be a non-negative number`);
    counts[k] = v;
  }
  const { verdict } = computeVerdict(counts, [], resolvePolicy(cwd, {}));
  return { runDir, report, data, counts, verdict, title: payloads.oneLine(data.title || path.basename(runDir), 100) };
}

// The link teammates get: only when the project says where reports are published.
function reportReference(cwd, settings, run) {
  const folder = path.basename(run.runDir);
  const base = typeof settings.reportBaseUrl === 'string' ? settings.reportBaseUrl.trim() : '';
  if (base) {
    if (!/^https?:\/\//i.test(base)) block('notify.reportBaseUrl must start with http:// or https://');
    return { reportRef: `${base.replace(/\/+$/, '')}/${encodeURIComponent(folder)}/${REPORT}`, isLink: true };
  }
  const rel = path.relative(cwd, run.report);
  const shown = rel.startsWith('..') || path.isAbsolute(rel) ? `${folder}/${REPORT}` : rel;
  return { reportRef: shown.replace(/\\/g, '/'), isLink: false };
}

function readIntro(cwd, file) {
  let text;
  try { text = fs.readFileSync(path.resolve(cwd, file), 'utf8'); }
  catch (e) { block(`intro file unreadable: ${e.code || e.message}`); }
  text = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) block('intro file is empty');
  if (text.length > MAX_INTRO) block(`intro is ${text.length} characters; keep it under ${MAX_INTRO} (two or three sentences)`);
  if (/https?:\/\/|www\./i.test(text)) block('intro must not contain links — the script adds the report link itself');
  return text;
}

// Last line of defence: no value from .env may appear in an outgoing message.
function assertNoSecrets(cwd, text) {
  let env;
  try { env = fs.readFileSync(path.join(cwd, '.env'), 'utf8'); } catch { return; }
  for (const line of env.split(/\r\n|\n|\r/)) {
    const m = line.match(/^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/);
    if (!m) continue;
    for (const value of [pc.parseEnvValue(line, m[1]), pc.readEnvVar(cwd, m[1])]) {
      if (value && value.length >= MIN_SECRET && text.includes(value)) {
        block('the message contains a value from .env — reword the intro or the defect title, then try again');
      }
    }
  }
}

const ledgerFile = run => path.join(run.runDir, 'notify', 'ledger.json');
function readLedger(run) {
  try { return JSON.parse(fs.readFileSync(ledgerFile(run), 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return {};
    return block('notify/ledger.json is unreadable — check what was already sent before trying again');
  }
}
function record(run, channel, state) {
  const ledger = readLedger(run);
  ledger[channel] = { state, at: new Date().toISOString() };
  fs.mkdirSync(path.dirname(ledgerFile(run)), { recursive: true });
  fs.writeFileSync(ledgerFile(run), JSON.stringify(ledger, null, 2));
}
function assertNotSent(run, channel, resend) {
  const prior = readLedger(run)[channel];
  if (!prior || resend) return;
  block(prior.state === 'unknown'
    ? `an earlier ${channel} send for this run may have arrived (${prior.at}) — check the channel; --resend only if it did not`
    : `${channel} was already notified for this run (${prior.at}) — --resend to send it again`);
}

// One attempt only: retrying a webhook after a lost response would double-post.
async function post(webhook, payload, timeoutMs) {
  const redact = s => String(s).split(webhook).join('<webhook>');
  let res, body = '';
  try {
    res = await fetch(webhook, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
  } catch (e) {
    const code = (e.cause && e.cause.code) || e.name;
    const neverLeft = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code);
    return { result: 'FAIL', delivery: neverLeft ? 'not-sent' : 'unknown', reason: `request failed (${code})` };
  }
  try { body = await res.text(); } catch {}
  if (res.status >= 200 && res.status < 300) return { result: 'OK', status: res.status };
  return { result: 'FAIL', delivery: 'not-sent', status: res.status, reason: redact(body).slice(0, 200) || `HTTP ${res.status}` };
}

async function notify(cwd, args) {
  const channel = args.channel;
  if (!CHANNELS.includes(channel)) block(`--channel must be one of ${CHANNELS.join(', ')}`);
  if (typeof args['run-dir'] !== 'string') block('--run-dir <executions/execu_...> is required');
  if (process.env.AGENTEX_CI === '1') return { result: 'SKIPPED', channel, reason: 'ci-mode' };
  const settings = loadSettings(cwd);
  if (!settings.enabled) return { result: 'SKIPPED', channel, reason: 'off — add a webhook URL to .env, or set notify.enabled to true in config/project.json (enabled:false keeps it off)' };
  if (channel === 'desktop' && !settings.desktop) return { result: 'SKIPPED', channel, reason: 'notify.desktop is false' };

  const run = loadRun(cwd, args['run-dir']);
  const lang = settings.language;
  const intro = typeof args['intro-file'] === 'string' ? readIntro(cwd, args['intro-file']) : null;

  if (channel === 'desktop') {
    const message = payloads.desktopMessage({ lang, title: run.title, verdict: run.verdict, counts: run.counts, intro });
    assertNoSecrets(cwd, JSON.stringify(message));
    const launch = pathToFileURL(run.report).href;
    if (args.preview) return { result: 'DRY_RUN', channel, message, launch };
    assertNotSent(run, channel, args.resend);
    const shown = showToast(message, launch);
    if (shown.result === 'OK') record(run, channel, 'sent');
    return { ...shown, channel, report: run.report };
  }

  if (!intro) block('--intro-file is required for team channels');
  const bot = channel === 'slack' && settings.slack && settings.slack.attach ? resolveBot(cwd) : null;
  const webhook = bot ? null : resolveWebhook(cwd, settings, channel);
  const { reportRef, isLink } = bot ? { reportRef: null, isLink: false } : reportReference(cwd, settings, run);
  const lines = payloads.factLines({
    lang, verdict: run.verdict, counts: run.counts, run: run.data.run, defects: run.data.defects, reportRef, isLink, attached: !!bot,
  });
  const preview = [run.title, '', intro, '', ...lines].join('\n');
  assertNoSecrets(cwd, preview);
  // The attached file leaves the machine too, so it passes the same .env check.
  const file = bot ? fs.readFileSync(run.report) : null;
  if (file) assertNoSecrets(cwd, file.toString('utf8'));
  const payload = channel === 'slack'
    ? payloads.slackPayload({ intro: `${run.title}\n\n${intro}`, lines })
    : payloads.teamsPayload({ lang, title: run.title, intro, lines, link: isLink ? reportRef : null });
  if (args.preview) return { result: 'DRY_RUN', channel, preview };

  assertNotSent(run, channel, args.resend);
  const sent = bot
    ? await uploadReport({
      ...bot, file, title: run.title, comment: payload.text,
      filename: `extent-report_${path.basename(run.runDir)}.html`,
    })
    : await post(webhook, payload, 20000);
  if (sent.result === 'OK') record(run, channel, 'sent');
  else if (sent.delivery === 'unknown') record(run, channel, 'unknown');
  return { ...sent, channel, preview };
}

async function main() {
  const cwd = process.cwd();
  const args = parseArgs(process.argv.slice(2));
  return args.check ? check(cwd) : notify(cwd, args);
}

main().then(
  out => { console.log(JSON.stringify(out)); process.exitCode = out.result === 'FAIL' ? 1 : 0; },
  e => { console.log(JSON.stringify({ result: 'BLOCKED', reason: String((e && e.message) || e) })); process.exitCode = 2; },
);
