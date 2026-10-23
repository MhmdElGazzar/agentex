'use strict';
// Conformance fixture for the ADO test-design strategy — see
// ../conformance.test.js for the fixture contract. Generic example values only.
const fs = require('node:fs');
const path = require('node:path');

const SENTINEL = 'SENTINEL-PAT-cc-conf-ado-00112233';
const refs = { story: 101, nonStory: 101, missing: 909 };
const storyItem = (type) => ({
  id: 101,
  fields: {
    'System.WorkItemType': type, 'System.Title': 'Capture contact preferences', 'System.State': 'Active',
    'System.IterationPath': 'Sample Project\\Sprint 9', 'System.AreaPath': 'Sample Project\\Team Area',
    'System.Description': '<div>desc</div>', 'Microsoft.VSTS.Common.AcceptanceCriteria': '<div>ACs</div>',
  },
  relations: [
    { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: 'https://dev.azure.com/exampleorg/_apis/wit/workItems/301' },
    { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: 'https://dev.azure.com/exampleorg/_apis/wit/workItems/302' },
  ],
});
const linked = (id) => ({ id, fields: { 'System.WorkItemType': 'Test Case', 'System.Title': `case ${id}`, 'System.State': 'Design', 'Microsoft.VSTS.TCM.Steps': '<steps id="0" last="2"><step id="2" type="ActionStep"><parameterizedString isformatted="true">Open the page</parameterizedString><parameterizedString isformatted="true"/></step></steps>' } });
const TC_FIELDS = { value: [
  { referenceName: 'System.Title', alwaysRequired: true }, { referenceName: 'System.AreaPath' },
  { referenceName: 'System.IterationPath' }, { referenceName: 'System.AssignedTo' },
  { referenceName: 'Microsoft.VSTS.TCM.Steps' },
] };

const isWrite = (c) => c.method !== 'GET' && !(c.method === 'POST' && (c.url.includes('/wiql') || c.url.includes('/workitemsbatch'))) && !c.url.includes('validateOnly=true');

module.exports = {
  sentinels: [SENTINEL],
  refs,
  nonStoryReason: 'story-not-a-user-story',
  casesCount: 2,
  project(dir) {
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify({ azure: { org: 'exampleorg', project: 'Sample Project', assignee: 'qa.engineer@example.com' } }));
    fs.writeFileSync(path.join(dir, '.env'), `AZURE_PAT=${SENTINEL}\n`);
  },
  routes(scenario) {
    let created = 7000; let writes = 0;
    const failAt = scenario && scenario.failWriteAt;
    const story = scenario === 'story-missing'
      ? { match: '/wit/workitems/101?', status: 404, text: JSON.stringify({ message: 'not found' }) }
      : { match: '/wit/workitems/101?', json: storyItem(scenario === 'non-story' ? 'Bug' : 'User Story') };
    return [
      story,
      { method: 'POST', match: '/wiql', json: { workItems: [] } },
      { method: 'POST', match: '/workitemsbatch', json: { value: [linked(301), linked(302)] } },
      { match: '/wit/workitemtypes/Test%20Case/fields', json: TC_FIELDS },
      { method: 'POST', match: 'validateOnly=true', json: {} },
      { method: 'POST', match: '/workitems/$Test%20Case', respond: () => {
        writes += 1;
        return failAt && writes === failAt ? { status: 500, text: 'boom' } : { json: { id: ++created } };
      } },
    ];
  },
  spec: (r) => ({
    storyId: r.story, assignee: 'qa.engineer@example.com',
    cases: [
      { title: 'User || Step1 || checks the page', steps: [{ type: 'action', text: 'Open the page' }, { type: 'validate', text: 'check the title', expected: 'title shown' }] },
      { title: 'User || Step1 || checks the text', steps: [{ type: 'validate', text: 'check labels', expected: 'labels match' }] },
    ],
  }),
  isWrite,
};
