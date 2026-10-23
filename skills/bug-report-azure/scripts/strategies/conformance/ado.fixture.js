'use strict';
// Conformance fixture for the ADO bug-filing strategy (see ../conformance.test.js for the contract).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function png() {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0); ihdr.write('IHDR', 4);
  ihdr.writeUInt32BE(1280, 8); ihdr.writeUInt32BE(720, 12);
  ihdr[16] = 8; ihdr[17] = 6;
  const idat = Buffer.alloc(12 + 16384);
  idat.writeUInt32BE(16384, 0); idat.write('IDAT', 4);
  for (let i = 0; i < 16384; i++) idat[8 + i] = (i * 37) % 251;
  const iend = Buffer.alloc(12); iend.writeUInt32BE(0, 0); iend.write('IEND', 4);
  return Buffer.concat([signature, ihdr, idat, iend]);
}

const BUG_FIELDS = { value: [
  { referenceName: 'System.Title', alwaysRequired: true },
  { referenceName: 'System.AssignedTo', alwaysRequired: true },
  { referenceName: 'Microsoft.VSTS.Common.Severity', alwaysRequired: true, allowedValues: ['1 - Critical', '2 - High'] },
  { referenceName: 'Microsoft.VSTS.Common.Priority', alwaysRequired: true, allowedValues: ['1', '2', '3', '4'] },
  { referenceName: 'Custom.Environment', allowedValues: ['QA', 'UAT'] },
  { referenceName: 'Microsoft.VSTS.TCM.ReproSteps', alwaysRequired: true },
] };
const PARENT = { id: 321, fields: { 'System.WorkItemType': 'User Story', 'System.Title': 'Checkout story', 'System.State': 'Active' } };

module.exports = {
  pngBytes: png,
  parent: 321,
  writeSteps: 4,
  project(dir) {
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'project.json'), JSON.stringify({
      azure: { org: 'exampleorg', project: 'Sample Project', assignee: 'qa.engineer@example.com', environment: 'QA', bugCacheDays: 0 },
    }));
    fs.writeFileSync(path.join(dir, '.env'), 'AZURE_PAT=SENTINEL-PAT-conformance-ado-00112233\n');
    fs.writeFileSync(path.join(dir, 'evidence.png'), png());
  },
  routes() {
    return [
      { match: '/wit/workitems/321', json: PARENT },
      { match: '/workitemtypes/Bug/fields', json: BUG_FIELDS },
      { method: 'POST', match: '/wit/workitemsbatch', status: 405, text: '{"message":"unavailable"}' },
      { method: 'POST', match: '/wiql', json: { workItems: [] } },
      { method: 'POST', match: 'validateOnly=true', json: {} },
      { method: 'POST', match: '/wit/attachments', json: { id: 'att-1', url: 'https://example.test/_apis/wit/attachments/att-1' } },
      { method: 'POST', match: '/workitems/$Bug', json: { id: 4711 } },
      { method: 'PATCH', match: '/workitems/4711', json: { id: 4711 } },
    ];
  },
  intent(dir) {
    return {
      title: 'Payment fails at checkout', summary: 'Clicking Pay shows an error page',
      steps: ['Open checkout', 'Click Pay'], expected: 'Confirmation', actual: 'HTTP 500',
      severity: '1 - Critical', priority: 1, classificationReason: 'Core flow blocked.',
      parentStoryId: 321, evidence: { attach: [path.join(dir, 'evidence.png')], reject: [] },
      testCase: { action: 'skip' },
    };
  },
  isWrite: (call) => call.method === 'PATCH' ||
    (call.method === 'POST' && (call.url.includes('/attachments') || (call.url.includes('/workitems/$') && !call.url.includes('validateOnly=true')))),
  isUpload: (call) => call.method === 'POST' && call.url.includes('/wit/attachments'),
  uploadedDigest: (call) => crypto.createHash('sha256').update(Buffer.isBuffer(call.body) ? call.body : Buffer.from(call.body)).digest('hex'),
};
