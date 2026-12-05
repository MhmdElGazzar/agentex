'use strict';
// Posts one Slack message with the Extent report attached, using the three calls of
// Slack's external upload flow. The bot token travels only in the Authorization header.
const SLACK_API = 'https://slack.com/api';
const NEVER_LEFT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'];
const HINTS = {
  not_in_channel: 'invite the app to the channel (type /invite @YourAppName there)',
  channel_not_found: 'check SLACK_CHANNEL_ID, and invite the app if the channel is private',
  missing_scope: 'add the files:write bot scope to the app and reinstall it',
  invalid_auth: 'check SLACK_BOT_TOKEN (it starts with xoxb-)',
  not_authed: 'check SLACK_BOT_TOKEN (it starts with xoxb-)',
  token_revoked: 'reinstall the app and copy the new token',
};

const isLocal = url => ['127.0.0.1', 'localhost'].includes(url.hostname);
const safeUrl = value => {
  try { const u = new URL(value); return u.protocol === 'https:' || isLocal(u) ? u : null; } catch { return null; }
};

// Tests point the API at a stub. Only a loopback address is honoured, so an environment
// variable can never redirect the token to another host.
function apiBase(env = process.env) {
  const override = env.AGENTEX_SLACK_API;
  if (override) {
    const u = safeUrl(override);
    if (u && isLocal(u)) return override.replace(/\/+$/, '');
  }
  return SLACK_API;
}

async function call(url, options, timeoutMs) {
  const res = await fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), ...options });
  return { status: res.status, text: await res.text() };
}

const fail = (reason, delivery = 'not-sent') => ({ result: 'FAIL', delivery, reason });
const codeOf = e => (e.cause && e.cause.code) || e.name;
const apiError = (step, r) => {
  let json = null;
  try { json = JSON.parse(r.text); } catch {}
  if (r.status === 200 && json && json.ok) return { json };
  const code = String((json && json.error) || `HTTP ${r.status}`).slice(0, 80);
  return { error: `${step}: ${code}${HINTS[code] ? ` — ${HINTS[code]}` : ''}` };
};

async function uploadReport({ token, channelId, file, filename, title, comment, timeoutMs = 60000, env = process.env }) {
  const base = apiBase(env);
  const auth = { Authorization: `Bearer ${token}` };
  let fileId;
  // Nothing is visible in the channel until the third call, so a failure here is a clean miss.
  try {
    const first = apiError('files.getUploadURLExternal', await call(`${base}/files.getUploadURLExternal`, {
      headers: auth, body: new URLSearchParams({ filename, length: String(file.length) }),
    }, timeoutMs));
    if (first.error) return fail(first.error);
    const target = safeUrl(first.json.upload_url);
    if (!target || !first.json.file_id) return fail('Slack returned no usable upload address');
    fileId = first.json.file_id;
    const sent = await call(target, { headers: { 'Content-Type': 'application/octet-stream' }, body: file }, timeoutMs);
    if (sent.status !== 200) return fail(`report upload: HTTP ${sent.status}`);
  } catch (e) {
    return fail(`report upload failed (${codeOf(e)})`);
  }
  try {
    const done = apiError('files.completeUploadExternal', await call(`${base}/files.completeUploadExternal`, {
      headers: { ...auth, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ files: [{ id: fileId, title }], channel_id: channelId, initial_comment: comment }),
    }, timeoutMs));
    return done.error ? fail(done.error) : { result: 'OK', attached: filename };
  } catch (e) {
    const code = codeOf(e);
    return fail(`files.completeUploadExternal: request failed (${code})`, NEVER_LEFT.includes(code) ? 'not-sent' : 'unknown');
  }
}

module.exports = { uploadReport, apiBase };
