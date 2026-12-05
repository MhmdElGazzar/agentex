'use strict';
// Builds the notification text and the per-channel payloads. Pure: no I/O.
// The facts block comes from run-summary.json only; the agent contributes the intro.

const MAX_DEFECTS = 5;
const MAX_TITLE = 140;
const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'];

const LABELS = {
  en: {
    verdict: 'Verdict', total: 'Total', passed: 'Passed', failed: 'Failed', blocked: 'Blocked',
    flaky: 'Flaky', notRun: 'Not run', warnings: 'Warnings', viewMismatch: 'View mismatch',
    environment: 'Environment', duration: 'Duration', defects: 'Top defects', more: n => `and ${n} more in the report`,
    report: 'Report', localReport: p => `${p} (saved on the computer that ran the tests)`,
    attached: 'attached below; download it and open it in your browser',
    open: 'Open report', clickToOpen: 'Click to open the report.', verdicts: { PASS: 'PASS', FAIL: 'FAIL', BLOCKED: 'BLOCKED' },
  },
  ar: {
    verdict: 'النتيجة', total: 'الإجمالي', passed: 'ناجح', failed: 'فاشل', blocked: 'متوقف',
    flaky: 'غير مستقر', notRun: 'لم يُنفذ', warnings: 'تحذيرات', viewMismatch: 'اختلاف العرض',
    environment: 'البيئة', duration: 'المدة', defects: 'أهم الأعطال', more: n => `و ${n} أخرى في التقرير`,
    report: 'التقرير', localReport: p => `${p} (محفوظ على الجهاز الذي شغّل الاختبارات)`,
    attached: 'مرفق بالأسفل؛ نزّله وافتحه في المتصفح',
    open: 'فتح التقرير', clickToOpen: 'اضغط لفتح التقرير.', verdicts: { PASS: 'ناجح', FAIL: 'فاشل', BLOCKED: 'متوقف' },
  },
};

const labels = lang => LABELS[lang] || LABELS.en;

const oneLine = (s, max) => {
  const t = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`;
}

function topDefects(defects) {
  const list = (Array.isArray(defects) ? defects : []).filter(d => d && d.title);
  const rank = d => {
    const i = SEVERITY_ORDER.indexOf(String(d.severity || '').toLowerCase());
    return i === -1 ? SEVERITY_ORDER.length : i;
  };
  const sorted = list.map((d, i) => [d, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]);
  return {
    shown: sorted.slice(0, MAX_DEFECTS).map(d => ({ severity: oneLine(d.severity || '?', 20), title: oneLine(d.title, MAX_TITLE) })),
    extra: Math.max(0, sorted.length - MAX_DEFECTS),
  };
}

// The structured block under the intro, as an array of lines.
function factLines({ lang, verdict, counts, run, defects, reportRef, isLink, attached }) {
  const L = labels(lang);
  const parts = [
    `${L.verdict}: ${L.verdicts[verdict] || verdict}`,
    `${L.total} ${counts.total}`, `${L.passed} ${counts.passed}`, `${L.failed} ${counts.failed}`, `${L.blocked} ${counts.blocked}`,
  ];
  for (const k of ['flaky', 'notRun', 'warnings', 'viewMismatch']) if (counts[k] > 0) parts.push(`${L[k]} ${counts[k]}`);
  const lines = [parts.join(' | ')];

  const context = [];
  const env = oneLine(run && run.environment, 40);
  if (env) context.push(`${L.environment}: ${env}`);
  const duration = formatDuration(run && run.durationMs);
  if (duration) context.push(`${L.duration}: ${duration}`);
  if (context.length) lines.push(context.join(' | '));

  const { shown, extra } = topDefects(defects);
  if (shown.length) {
    lines.push(`${L.defects}:`);
    shown.forEach((d, i) => lines.push(`${i + 1}. [${d.severity}] ${d.title}`));
    if (extra) lines.push(L.more(extra));
  }
  const where = attached ? L.attached : isLink ? reportRef : L.localReport(reportRef);
  lines.push(`${L.report}: ${where}`);
  return lines;
}

// Only &, < and > are special in Slack text; escaping them disables <!channel>, <@user> and disguised links.
const escapeSlack = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function slackPayload({ intro, lines }) {
  return { text: escapeSlack([intro, '', ...lines].join('\n')) };
}

// Teams "Workflows" webhook: an Adaptive Card. RichTextBlock never interprets markdown,
// so a defect title cannot turn into a link or formatting.
function teamsPayload({ lang, title, intro, lines, link }) {
  const block = (text, extra) => ({ type: 'RichTextBlock', inlines: [{ type: 'TextRun', text, ...extra }] });
  const card = {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: '1.2',
    body: [block(title, { weight: 'Bolder', size: 'Medium' }), block(intro), ...lines.map(l => block(l))],
  };
  if (lang === 'ar') card.rtl = true;
  if (link) card.actions = [{ type: 'Action.OpenUrl', title: labels(lang).open, url: link }];
  return { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card }] };
}

function desktopMessage({ lang, title, verdict, counts, intro }) {
  const L = labels(lang);
  const numbers = `${L.passed} ${counts.passed}/${counts.total} | ${L.failed} ${counts.failed} | ${L.blocked} ${counts.blocked}`;
  return {
    title: oneLine(`${L.verdicts[verdict] || verdict}: ${title}`, 100),
    body: [intro ? oneLine(intro, 200) : L.clickToOpen, numbers],
    button: L.open,
  };
}

module.exports = { LABELS, MAX_DEFECTS, oneLine, formatDuration, topDefects, factLines, escapeSlack, slackPayload, teamsPayload, desktopMessage };
