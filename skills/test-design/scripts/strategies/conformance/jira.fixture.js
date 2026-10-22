'use strict';
// Conformance fixture for the Jira test-design strategy — see
// ../conformance.test.js for the fixture contract. Generic example values only.
const fs = require('node:fs');
const path = require('node:path');

const SENTINEL = 'SENTINEL-JIRA-TOKEN-cc-conf-5566';
const refs = { story: 'PROJ-1', nonStory: 'PROJ-1', missing: 'PROJ-909' };
const brief = (key) => ({ key, fields: { summary: `case ${key}`, issuetype: { name: 'Task' }, status: { name: 'To Do' } } });
const linked = (key) => ({ ...brief(key), fields: { ...brief(key).fields, description: { type: 'doc', version: 1, content: [{ type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Open the page' }] }] }] }] } } });
const storyItem = (type) => ({
  key: 'PROJ-1',
  fields: {
    issuetype: { name: type }, summary: 'Capture contact preferences', status: { name: 'In Progress' },
    issuelinks: [{ type: { name: 'Relates' }, outwardIssue: brief('PROJ-301') }],
    subtasks: [brief('PROJ-302')],
  },
  renderedFields: { description: '<div>desc</div>' },
});
const TYPES = { issueTypes: [
  { id: '10001', name: 'Story', subtask: false }, { id: '10002', name: 'Sub-task', subtask: true },
  { id: '10003', name: 'Bug', subtask: false }, { id: '10004', name: 'Task', subtask: false },
] };
const META = { total: 3, fields: [
  { fieldId: 'summary', name: 'Summary', required: true },
  { fieldId: 'description', name: 'Description', required: false },
  { fieldId: 'assignee', name: 'Assignee', required: false },
] };

const isWrite = (c) => c.method !== 'GET' && !(c.method === 'POST' && (c.url.includes('/search/jql') || c.url.includes('/issue/bulkfetch')));

module.exports = {
  sentinels: [SENTINEL],
  refs,
  nonStoryReason: 'story-not-a-story',
  casesCount: 2,
  // Jira only: the artifact type is the user's Q11 choice — without it NO write
  // may be planned or made.
  q11: { reason: 'missing-artifact-type', spec: (r) => ({ ...module.exports.spec(r), artifactType: undefined }) },
  project(dir) {
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify({ jira: { site: 'example', project: 'PROJ', assignee: 'qa.engineer@example.com' } }));
    fs.writeFileSync(path.join(dir, '.env'), `JIRA_EMAIL=qa.engineer@example.com\nJIRA_API_TOKEN=${SENTINEL}\n`);
  },
  routes(scenario) {
    let created = 70; let writes = 0;
    const failAt = scenario && scenario.failWriteAt;
    const story = scenario === 'story-missing'
      ? { match: '/rest/api/3/issue/PROJ-1?', status: 404, text: JSON.stringify({ errorMessages: ['Issue does not exist'] }) }
      : { match: '/rest/api/3/issue/PROJ-1?', json: storyItem(scenario === 'non-story' ? 'Bug' : 'Story') };
    const write = (mk) => () => {
      writes += 1;
      return failAt && writes === failAt ? { status: 500, text: 'boom' } : mk();
    };
    return [
      story,
      { method: 'POST', match: '/search/jql', json: { issues: [] } },
      { method: 'POST', match: '/issue/bulkfetch', json: { issues: [linked('PROJ-301'), linked('PROJ-302')] } },
      { match: '/issue/createmeta/PROJ/issuetypes/10004', json: META },
      { match: '/issue/createmeta/PROJ/issuetypes', json: TYPES },
      { match: '/rest/api/3/user/search', json: [{ accountId: 'acc-9', emailAddress: 'qa.engineer@example.com', displayName: 'QA' }] },
      { match: '/rest/api/3/issueLinkType', json: { issueLinkTypes: [{ id: '1', name: 'Relates' }] } },
      { method: 'POST', match: '/rest/api/3/issueLink', respond: write(() => ({ status: 201, text: '' })) },
      { method: 'POST', match: '/rest/api/3/issue', respond: write(() => ({ json: { key: `PROJ-${++created}` } })) },
    ];
  },
  spec: (r) => ({
    storyId: r.story, assignee: 'qa.engineer@example.com', artifactType: 'Task', linkType: 'Relates',
    cases: [
      { title: 'User || Step1 || checks the page', steps: [{ type: 'action', text: 'Open the page' }, { type: 'validate', text: 'check the title', expected: 'title shown' }] },
      { title: 'User || Step1 || checks the text', steps: [{ type: 'validate', text: 'check labels', expected: 'labels match' }] },
    ],
  }),
  isWrite,
};
