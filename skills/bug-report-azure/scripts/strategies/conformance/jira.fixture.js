'use strict';
// Conformance fixture for the Jira bug-filing strategy (see ../conformance.test.js for the
// contract). bug-report.jira.test.js reuses its routes and project.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pngBytes } = require('./ado.fixture.js');

const ISSUE_TYPES = { issueTypes: [
  { id: '10001', name: 'Story', subtask: false },
  { id: '10002', name: 'Sub-task', subtask: true },
  { id: '10003', name: 'Bug', subtask: false },
] };
const BUG_META = (extra = []) => ({ total: 5 + extra.length, fields: [
  { fieldId: 'summary', name: 'Summary', required: true },
  { fieldId: 'description', name: 'Description', required: false },
  { fieldId: 'priority', name: 'Priority', required: true, allowedValues: [{ name: 'Highest' }, { name: 'High' }, { name: 'Medium' }] },
  { fieldId: 'assignee', name: 'Assignee', required: false },
  { fieldId: 'customfield_10040', name: 'Severity', required: false, allowedValues: [{ value: 'Critical' }, { value: 'Major' }] },
  ...extra,
] });
const STORY = (extra = {}) => ({
  key: 'PROJ-9',
  fields: { issuetype: { name: 'Story' }, summary: 'Checkout story', status: { name: 'In Progress' }, issuelinks: [], subtasks: [], ...extra },
});
const BUG_ISSUE = (key, summary, description) => ({
  key, id: key.replace(/\D/g, ''),
  fields: {
    issuetype: { name: 'Bug' }, summary, status: { name: 'Open' },
    description: description ? { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: description }] }] } : null,
  },
});
const USER = { accountId: 'acc-123', emailAddress: 'qa.engineer@example.com', displayName: 'QA Engineer' };

// Happy-flow routes; `extra` entries come first so a test can override any of them.
function routes(extra = []) {
  let created = 100;
  return [
    ...extra,
    { match: '/rest/api/3/myself', json: { accountId: 'acc-me', displayName: 'Me' } },
    { match: '/rest/api/3/issue/PROJ-9?', json: STORY() },
    { match: '/issue/createmeta/PROJ/issuetypes/10003', json: BUG_META() },
    { match: '/issue/createmeta/PROJ/issuetypes', json: ISSUE_TYPES },
    { match: '/rest/api/3/field', json: [{ id: 'customfield_10040', name: 'Severity' }] },
    { match: '/rest/api/3/issueLinkType', json: { issueLinkTypes: [{ id: '1', name: 'Relates' }, { id: '2', name: 'Blocks' }] } },
    { match: '/rest/api/3/user/search', json: [USER] },
    { method: 'POST', match: '/search/jql', json: { issues: [] } },
    { method: 'POST', match: '/issue/bulkfetch', json: { issues: [] } },
    { method: 'POST', match: '/attachments', json: [{ id: 'att-1', content: 'https://example.atlassian.net/rest/api/3/attachment/content/1' }] },
    { method: 'POST', match: '/rest/api/3/issueLink', json: {} },
    { method: 'POST', match: '/rest/api/3/issue', respond: () => ({ json: { key: `PROJ-${++created}` } }) },
  ];
}

const isWrite = (call) => call.method === 'POST' && !/\/issue\/bulkfetch|\/search\/jql/.test(call.url);

module.exports = {
  ISSUE_TYPES, BUG_META, STORY, BUG_ISSUE, USER, routes, isWrite,
  parent: 'PROJ-9',
  writeSteps: 3,
  project(dir, jira = {}) {
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify({
      jira: { site: 'example', project: 'PROJ', assignee: 'qa.engineer@example.com', bugLinkType: 'Relates', bugCacheDays: 0, ...jira },
    }));
    fs.writeFileSync(path.join(dir, '.env'), 'JIRA_EMAIL=qa.engineer@example.com\nJIRA_API_TOKEN=SENTINEL-JIRA-conformance-00112233\n');
    fs.writeFileSync(path.join(dir, 'evidence.png'), pngBytes());
  },
  intent(dir, overrides = {}) {
    return {
      title: 'Payment fails at checkout', summary: 'Clicking Pay shows an error page',
      steps: ['Open checkout', 'Click Pay'], expected: 'Confirmation', actual: 'HTTP 500',
      severity: 'Critical', priority: 'High', classificationReason: 'Core flow blocked.',
      parentStoryId: 'PROJ-9', linkType: null,
      evidence: { attach: [path.join(dir, 'evidence.png')], reject: [] },
      testCase: { action: 'skip' },
      ...overrides,
    };
  },
  isUpload: (call) => call.method === 'POST' && call.url.endsWith('/attachments'),
  // The multipart body carries the file; its digest is read back from the form.
  async uploadedDigest(call) {
    const file = call.body.get('file');
    return crypto.createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex');
  },
};
