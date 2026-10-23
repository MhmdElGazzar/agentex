'use strict';
// Tests for ui.html's session-store logic. The wizard UI is a single static
// file with no build step, so its <script> runs here under minimal DOM stubs —
// no browser, no dependencies. This pins the multi-environment behaviors the
// HTTP tests cannot see: session isolation, copy-on-create safety, rename/
// delete bookkeeping (deriveRenames / pendingDeletes — the exact site of the
// chained-rename defect), name-entry guards, and the invariant-#11 merges.
// Run: node scripts/wizard/ui.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

let passed = 0; const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.error(`  FAIL - ${name}: ${e.message}`); }
}

const html = fs.readFileSync(path.join(__dirname, 'ui.html'), 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];

// ── Minimal DOM/browser stubs — just enough for the script to boot ────────
const elStub = () => ({
  innerHTML: '', textContent: '', style: {}, value: '',
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  appendChild() {}, remove() {}, addEventListener() {}, setAttribute() {},
  querySelector() { return elStub(); }, querySelectorAll() { return []; },
  onclick: null, oninput: null, onchange: null, focus() {},
});
// An element that remembers what was set on it — the language chrome writes
// attributes and text the tests need to read back.
const recordingStub = () => {
  const el = elStub();
  el.attrs = {};
  el.setAttribute = (k, v) => { el.attrs[k] = v; };
  return el;
};
// Only these ids are stable across lookups; everything else stays a fresh stub
// so the existing tests keep reading empty inputs rather than stale render state.
const STABLE_IDS = ['lang-btn', 'logo-sub'];
const stable = {};
for (const id of STABLE_IDS) stable[id] = recordingStub();

const store = new Map();
global.window = {
  WIZARD_MODE: 'web', WIZARD_SCHEMA: require('./schema.json'), scrollTo() {},
  localStorage: {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
  },
};
global.document = {
  documentElement: recordingStub(),
  title: '',
  getElementById: id => stable[id] || elStub(),
  createElement: () => elStub(),
  querySelectorAll: () => [],
  body: elStub(),
};
Object.defineProperty(global, 'navigator', {
  value: { clipboard: { writeText: () => Promise.resolve() } }, configurable: true,
});
global.alert = () => {};
global.fetch = () => Promise.reject(new Error('no network in tests'));

// Evaluate the UI script and expose live views of its bindings.
const ui = new Function(script + `
;return {
  get envs(){return envs}, get envOrder(){return envOrder}, get activeEnv(){return activeEnv},
  get answers(){return answers}, get users(){return users}, get pendingDeletes(){return pendingDeletes},
  get userFieldsV(){return userFieldsSession}, get defaultsFieldsV(){return defaultsFieldsSession},
  get removedUserFieldsV(){return removedUserFields}, get removedDefaultsFieldsV(){return removedDefaultsFields},
  set existingProjectV(v){existingProject=v},
  createEnv, switchEnv, renameSessionEnv, currentDefaultName, deriveRenames,
  buildEnvConfig, buildUsersObj, buildSecretsPayload, snapshotActiveEnv, envNameProblem,
  markActiveEnvDirty, dirtyEnvNames, envVarSuffix, buildProjectConfig,
  buildField, buildDefaultsSecretField,
  stepVisible, visibleStepIndexes, nextVisibleIndex, prevVisibleIndex,
  deriveTrackerFrom, providerSwitchRemovals,
  get secretsV(){return secrets},
  addField, renameField, removeField, toggleFieldSecret, fieldKeyProblem,
  deriveUserFieldRenames, deriveDefaultsFieldRenames, userFieldDropKeys, defaultsFieldDropKeys,
  userFieldBlastRadius, defaultsFieldBlastRadius, envScopedKeys,
  fieldAddShapeConflict, renameOntoConflicts, renameFieldAdopting,
  get overwrittenUserKeysV(){return overwrittenUserKeys}, get overwrittenDefaultsKeysV(){return overwrittenDefaultsKeys},
  get builtinUserFields(){return BUILTIN_USER_FIELDS}, get builtinDefaultsFields(){return BUILTIN_DEFAULTS_FIELDS},
  get legacyDefaultsFields(){return LEGACY_DEFAULTS_FIELDS}, get legacyHintCorrections(){return LEGACY_HINT_CORRECTIONS},
  setEnvDisk: (name, diskName) => { envs[name].existsOnDisk = true; envs[name].diskName = diskName; envs[name].dirty = false; },
  setLoadedFrom: (name, v) => { envs[name].loadedFrom = v; },
  L, loc, setLang, toggleLang, KNOWN_LANGS,
  get LANG(){return LANG}, get screen(){return screen}, LANG_KEY,
};`)();

// ── Decision A-2 harness: LOCAL-mode boots through the real loadExistingConfig ──
// Each boot evaluates a fresh copy of the page script with its own token; the
// fetch stub answers /api/schema and /api/config per token, so several boots
// never see each other's disk state. createElement is swapped for recording
// elements while a boot is driven, so input handlers can be fired and the
// rendered HTML read back.
const bootCfgs = {};
let bootSeq = 0;
global.fetch = (url, opts = {}) => {
  const cfg = bootCfgs[(opts.headers || {})['X-Wizard-Token']];
  if (!cfg) return Promise.reject(new Error('no network in tests'));
  const body = String(url).endsWith('/api/schema') ? require('./schema.json') : String(url).endsWith('/api/config') ? cfg : {};
  return Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(JSON.stringify(body))) });
};
const created = [];
function richEl() {
  const el = elStub();
  const kids = {}; const handlers = {};
  el.querySelector = (sel) => (kids[sel] = kids[sel] || richEl());
  el.addEventListener = (type, fn) => { (handlers[type] = handlers[type] || []).push(fn); };
  el.fire = (type) => { for (const fn of handlers[type] || []) fn(); };
  el.appendChild = (c) => { (el.children = el.children || []).push(c); return c; };
  created.push(el);
  return el;
}
const toastEl = recordingStub();
function bootLocal(cfg) {
  const token = `a2-boot-${++bootSeq}`;
  bootCfgs[token] = { samplePristine: false, sampleName: null, pristineSamples: [], projectPristine: false, unreadable: [], environments: {}, ...cfg };
  const prev = { mode: window.WIZARD_MODE, token: window.WIZARD_TOKEN, getEl: document.getElementById };
  window.WIZARD_MODE = 'local'; window.WIZARD_TOKEN = token;
  toastEl.textContent = '';
  document.getElementById = (id) => (id === 'toast' ? toastEl : prev.getEl(id));
  const inst = new Function(script + `
;return {
  get envs(){return envs}, get envOrder(){return envOrder}, get activeEnv(){return activeEnv}, get answers(){return answers},
  get defaultsFieldsV(){return defaultsFieldsSession},
  buildEnvConfig, buildProjectConfig, buildSecretsPayload, snapshotActiveEnv, buildDefaultsSecretField,
  renderDefaultsSection, toggleFieldSecret, plainLiteralsKept, shownHint, switchEnv,
  get users(){return users}, buildUsersObj, userSecretNameInput, keepsPlainLiteral,
};`)();
  window.WIZARD_MODE = prev.mode; window.WIZARD_TOKEN = prev.token;
  return new Promise(r => setTimeout(() => { document.getElementById = prev.getEl; r({ inst, toast: toastEl.textContent }); }, 20));
}
function withRichDom(fn) {
  const prev = document.createElement;
  document.createElement = richEl;
  created.length = 0;
  try { return fn(); } finally { document.createElement = prev; }
}
const OLD_HINT_EN = 'The shared test-account password — written as-is into the environment file (not a real secret)';
const OLD_HINT_AR = 'كلمة مرور حسابات الاختبار المشتركة — تُكتب كما هي في ملف البيئة (ليست سرًّا حقيقيًا)';
const PRE_A2_TEMPLATE = {
  name: 'my-project', defaultEnvironment: 'qc', kb: { baseUrl: '', project: '' },
  figma: { fileKey: '', token: { envSecret: 'FIGMA_TOKEN' } }, login: { mode: 'session' },
  userFields: require('./engine.js').BUILTIN_USER_FIELDS,
  defaultsFields: [
    { key: 'password', label: 'كلمة المرور الافتراضية', labelEn: 'Default Password', default: 'Test@1234', hint: OLD_HINT_AR, hintEn: OLD_HINT_EN },
    { key: 'otp', label: 'OTP الافتراضي', labelEn: 'Default OTP', default: '0000' },
  ],
};
const LITERAL = 'Pil0t#literal-pw';
const diskEnv = (pw) => ({ portalUrl: 'https://qa.example.test', defaults: { password: pw, otp: '1111' },
  users: { valid_user: { phone: '0550000009' } }, customTop: 'kept' });

async function runA2Tests() {
  await (async () => {
    const { inst } = await bootLocal({ projectConfig: null, environments: {} });
    test('A-2 fresh project: typing the password fills DEFAULT_PASSWORD; JSON gets { envSecret }, the value goes to .env only', () => {
      const pw = inst.defaultsFieldsV.find(f => f.key === 'password');
      assert.strictEqual(pw.secret, true, 'a fresh project gets the secret built-in');
      withRichDom(() => {
        const div = inst.buildDefaultsSecretField(pw);
        const val = div.querySelector('.df-val');
        val.value = LITERAL; val.fire('input');
        assert.strictEqual(div.querySelector('.df-name').value, 'DEFAULT_PASSWORD');
      });
      inst.snapshotActiveEnv();
      const env = inst.buildEnvConfig(inst.activeEnv);
      assert.deepStrictEqual(env.defaults.password, { envSecret: 'DEFAULT_PASSWORD' });
      assert.strictEqual(inst.buildSecretsPayload().DEFAULT_PASSWORD, LITERAL);
      assert.ok(!JSON.stringify(env).includes(LITERAL) && !JSON.stringify(inst.buildProjectConfig()).includes(LITERAL),
        'the value appears in no JSON file');
    });
  })();

  await (async () => {
    const { inst } = await bootLocal({ projectConfig: null, environments: {} });
    test('A-2 fresh project, password left blank: no defaults.password key, no placeholder', () => {
      inst.snapshotActiveEnv();
      assert.ok(!('password' in inst.buildEnvConfig(inst.activeEnv).defaults));
    });
  })();

  await (async () => {
    const proj = { name: 'pilot', defaultEnvironment: 'qa',
      defaultsFields: [{ key: 'password', label: 'pw', default: 'Test@1234', hint: OLD_HINT_AR, hintEn: OLD_HINT_EN }, { key: 'otp', label: 'otp' }] };
    const { inst, toast } = await bootLocal({ projectConfig: proj, environments: { qa: diskEnv(LITERAL) }, defaultEnvironment: 'qa' });
    test('A-2 existing project with its own plain descriptor + a literal: prefilled, kept byte-identical, descriptor unchanged', () => {
      assert.ok(toast.includes('existing') || toast.includes('الحالية'), 'loaded as the user\'s configuration');
      assert.strictEqual(inst.answers['defaults.password'], LITERAL, 'the literal is prefilled');
      inst.snapshotActiveEnv();
      assert.strictEqual(inst.buildEnvConfig('qa').defaults.password, LITERAL, 'a no-op save keeps it');
      assert.deepStrictEqual(inst.buildProjectConfig().defaultsFields, proj.defaultsFields, 'own descriptor (and its stored hint) unchanged');
    });
    test('A-2 hint display correction: the legacy shipped hint is SHOWN corrected, the stored text is kept', () => {
      const pw = inst.defaultsFieldsV.find(f => f.key === 'password');
      assert.strictEqual(pw.hintEn, OLD_HINT_EN, 'the session descriptor keeps the stored text');
      const shown = inst.shownHint(pw);
      assert.ok(!shown.hintEn.includes('not a real secret') && !shown.hint.includes('ليست سرًّا'));
      assert.match(shown.hintEn, /stored as plain text/);
      const html = withRichDom(() => { inst.renderDefaultsSection(); return created.map(e => e.innerHTML).join('\n'); });
      assert.ok(!html.includes('not a real secret') && !html.includes('ليست سرًّا'), 'never rendered');
      assert.ok(html.includes('مخزّنة نصًّا عاديًا'), 'the corrected wording is rendered');
      assert.strictEqual(inst.buildProjectConfig().defaultsFields[0].hint, OLD_HINT_AR, 'the save writes the stored hint back');
    });
    test('A-2 the consented plain → secret toggle still clears the literal (existing behaviour, not the guard)', () => {
      inst.toggleFieldSecret('defaults', 'password');
      inst.snapshotActiveEnv();
      assert.ok(!('password' in inst.buildEnvConfig('qa').defaults), 'cleared after the toggle the user confirmed');
    });
  })();

  await (async () => {
    const proj = { name: 'legacy', defaultEnvironment: 'qa' };   // predates the field schema
    const { inst } = await bootLocal({ projectConfig: proj, environments: { qa: diskEnv(LITERAL) }, defaultEnvironment: 'qa' });
    test('A-2 loaded project without defaultsFields: the legacy PLAIN descriptor, the literal prefilled and kept', () => {
      const pw = inst.defaultsFieldsV.find(f => f.key === 'password');
      assert.ok(!pw.secret, 'legacy plain descriptor, not the new secret built-in');
      assert.strictEqual(pw.default, 'Test@1234');
      assert.strictEqual(inst.answers['defaults.password'], LITERAL);
      inst.snapshotActiveEnv();
      assert.strictEqual(inst.buildEnvConfig('qa').defaults.password, LITERAL);
    });
  })();

  for (const [label, proj] of [
    ['a secret descriptor in the project\'s own schema', { name: 'p', defaultEnvironment: 'qa',
      defaultsFields: [{ key: 'password', label: 'pw', secret: true }, { key: 'otp', label: 'otp' }] }],
    ['the new built-ins over hand-written environment files (no project.json)', null],
  ]) {
    const { inst } = await bootLocal({ projectConfig: proj, environments: { qa: diskEnv(LITERAL) }, defaultEnvironment: 'qa' });
    test(`A-2 guard — ${label}: the plain literal is kept byte-identical, the field and the review say so`, () => {
      assert.strictEqual(inst.defaultsFieldsV.find(f => f.key === 'password').secret, true);
      assert.strictEqual(inst.answers['defaults.passwordEnvVar'], undefined, 'name slot empty (the literal is not a name)');
      inst.snapshotActiveEnv();
      const env = inst.buildEnvConfig('qa');
      assert.strictEqual(env.defaults.password, LITERAL, 'never dropped or reset');
      assert.strictEqual(env.customTop, 'kept');
      assert.deepStrictEqual(inst.plainLiteralsKept(), [{ env: 'qa', key: 'password' }], 'listed on the review step');
      const html = withRichDom(() => inst.buildDefaultsSecretField(inst.defaultsFieldsV.find(f => f.key === 'password')).innerHTML);
      assert.match(html, /still holds this value as plain text|لسه شايل القيمة دي كنص عادي/);
      assert.ok(!html.includes(LITERAL), 'the note never shows the value');
    });
    test(`A-2 guard — ${label}: typing a value is the explicit act that moves it to .env`, () => {
      withRichDom(() => {
        const div = inst.buildDefaultsSecretField(inst.defaultsFieldsV.find(f => f.key === 'password'));
        const val = div.querySelector('.df-val'); val.value = 'moved-value'; val.fire('input');
      });
      inst.snapshotActiveEnv();
      assert.deepStrictEqual(inst.buildEnvConfig('qa').defaults.password, { envSecret: 'DEFAULT_PASSWORD' });
      assert.strictEqual(inst.buildSecretsPayload().DEFAULT_PASSWORD, 'moved-value');
      assert.deepStrictEqual(inst.plainLiteralsKept(), []);
    });
  }

  // Secret USER field holding a plain string on disk: ONE fixture drives engine.js
  // buildEnvUsers and ui.html buildUsersObj, and both must agree on every case.
  await (async () => {
    const engine = require('./engine.js');
    const PLAIN_U = 'Usr-plain#value-1';
    const proj = { name: 'p', defaultEnvironment: 'qa',
      userFields: [{ key: 'phone', label: 'phone' }, { key: 'apiKey', label: 'key', secret: true }] };
    const diskUsers = () => ({
      plain: { phone: '0550000001', apiKey: PLAIN_U, hand: 'kept' },
      ref:   { phone: '0550000002', apiKey: { envSecret: 'USER_REF_APIKEY' } },
    });
    const boot = () => bootLocal({ projectConfig: proj, defaultEnvironment: 'qa',
      environments: { qa: { portalUrl: 'https://qa.example.test', defaults: {}, users: diskUsers() } } });
    const both = (inst) => {
      inst.snapshotActiveEnv();
      const fromUi = inst.buildUsersObj(inst.envs.qa);
      const fromEngine = engine.buildEnvUsers(inst.users, diskUsers(), proj.userFields, []);
      assert.deepStrictEqual(fromEngine, fromUi, 'engine.js and ui.html build the same users');
      return fromUi;
    };
    const idx = (inst, h) => inst.users.findIndex(u => u.handle === h);
    await (async () => {
      const { inst } = await boot();
      test('secret user field, plain on disk (a): load then save with no edits keeps the string byte-identical', () => {
        const out = both(inst);
        assert.strictEqual(out.plain.apiKey, PLAIN_U);
        assert.deepStrictEqual(out.plain, diskUsers().plain);
        assert.strictEqual(inst.users[idx(inst, 'plain')].apiKey, '', 'the name slot stays empty (the string is not a name)');
      });
      test('secret user field, plain on disk (c): an { envSecret } value behaves exactly as before', () => {
        assert.deepStrictEqual(both(inst).ref, diskUsers().ref);
      });
      test('secret user field, plain on disk (b): an edit, then clearing it on screen, still unsets it', () => {
        const i = idx(inst, 'plain');
        inst.userSecretNameInput(i, 'apiKey', 'USER_PLAIN_APIKEY');
        assert.deepStrictEqual(both(inst).plain.apiKey, { envSecret: 'USER_PLAIN_APIKEY' }, 'typing a name moves it');
        inst.userSecretNameInput(i, 'apiKey', '');
        const out = both(inst);
        assert.ok(!('apiKey' in out.plain), 'cleared on screen → unset');
        assert.strictEqual(out.plain.hand, 'kept');
      });
      test('secret user field (c): clearing an { envSecret } name still unsets it', () => {
        inst.userSecretNameInput(idx(inst, 'ref'), 'apiKey', '');
        assert.ok(!('apiKey' in both(inst).ref));
      });
    })();
    const { inst: inst2, toast: toast2 } = await boot();
    test('one rule: engine.js and ui.html share the keep-plain-literal predicate (defaults.password guard uses it)', () => {
      const inst = inst2;
      for (const untouched of [true, false, undefined]) {
        for (const disk of [undefined, null, '', 'x', 0, { envSecret: 'N' }]) {
          assert.strictEqual(inst.keepsPlainLiteral(untouched, disk), engine.keepsPlainLiteral(untouched, disk));
        }
      }
    });
    test('secret user field: no message or output carries the plain value', () => {
      const inst = inst2, toast = toast2;
      inst.snapshotActiveEnv();
      assert.ok(!toast.includes(PLAIN_U));
      assert.ok(!JSON.stringify(inst.buildSecretsPayload()).includes(PLAIN_U));
    });
  })();

  await (async () => {
    const { inst, toast } = await bootLocal({ projectConfig: PRE_A2_TEMPLATE, projectPristine: true,
      environments: {}, pristineSamples: ['qc'], samplePristine: true, sampleName: 'qc', defaultEnvironment: 'qc' });
    test('A-2 a pristine OLD-template project seeds the current built-ins and shows no "loaded your configuration" toast', () => {
      assert.strictEqual(inst.defaultsFieldsV.find(f => f.key === 'password').secret, true);
      assert.ok(!('default' in inst.defaultsFieldsV.find(f => f.key === 'password')));
      assert.strictEqual(toast, '', 'untouched scaffolding is not "your existing configuration"');
    });
  })();
}

// init() is async (web mode: no network) — assert after it settles.
setTimeout(() => {

  test('web-mode init seeds one fresh environment under the default name', () => {
    assert.strictEqual(ui.activeEnv, 'qc');
    assert.deepStrictEqual(ui.envOrder, ['qc']);
    assert.strictEqual(ui.answers['envName'], 'qc');
  });

  // Working values for the seeded environment.
  ui.answers['portalUrl'] = 'https://qc.example';
  ui.answers['defaults.otp'] = '9999';
  ui.users[0].phone = '0551112223';
  ui.markActiveEnvDirty();

  test('copy-on-create copies SAFE sections only — never a connection target', () => {
    ui.createEnv('uat', { copyFrom: 'qc', copyUsers: true, copyDefaults: true });
    const uat = ui.envs['uat'];
    assert.strictEqual(uat.answers['defaults.otp'], '9999', 'defaults VALUES copied');
    assert.strictEqual(uat.users[0].phone, '0551112223', 'user VALUES copied');
    assert.strictEqual(uat.answers['portalUrl'], undefined, 'portalUrl NEVER copied');
    assert.strictEqual(uat.answers['db.server'], undefined, 'db NEVER copied');
    assert.strictEqual(uat.answers['api.baseUrl'], undefined, 'api NEVER copied');
  });

  test('switching environments isolates and restores the working set', () => {
    ui.switchEnv('uat');
    assert.strictEqual(ui.answers['portalUrl'], undefined, 'new env inherits no connection target');
    assert.strictEqual(ui.answers['envName'], 'uat');
    ui.answers['portalUrl'] = 'https://uat.example';
    ui.markActiveEnvDirty();
    ui.switchEnv('qc');
    assert.strictEqual(ui.answers['portalUrl'], 'https://qc.example', 'switch restores session values');
  });

  test('rename bookkeeping: op derives from diskName, default follows, rename-back cancels', () => {
    ui.setEnvDisk('qc', 'qc');
    ui.existingProjectV = { name: 'p', defaultEnvironment: 'qc' };
    ui.renameSessionEnv('qc', 'prod');
    assert.deepStrictEqual(ui.deriveRenames(), [{ from: 'qc', to: 'prod', confirmed: true }]);
    assert.strictEqual(ui.currentDefaultName(), 'prod', 'default follows the rename');
    assert.strictEqual(ui.buildProjectConfig().defaultEnvironment, 'prod');
    ui.renameSessionEnv('prod', 'qc');
    assert.deepStrictEqual(ui.deriveRenames(), [], 'renaming back cancels the op');
    ui.renameSessionEnv('qc', 'prod');
  });

  test('a disk name vacated by a session rename is BLOCKED for add and rename', () => {
    // prod's file is still on disk as qc.json until the save executes. Adding
    // or renaming another environment to "qc" would chain/overwrite renames —
    // the data-destruction path. envNameProblem must refuse it, in Arabic.
    const problem = ui.envNameProblem('qc');
    assert.ok(problem, 'the vacated disk name must be refused');
    assert.ok(problem.includes('موجود على القرص'), `Arabic entry-time message expected, got: ${problem}`);
    // The one exception: renaming the SAME env back to its own disk name —
    // that cancels its pending rename instead of chaining.
    assert.strictEqual(ui.envNameProblem('qc', { self: 'prod' }), null, 'rename-back stays allowed');
    // A genuinely free name stays allowed.
    assert.strictEqual(ui.envNameProblem('stage'), null);
  });

  test('a name pending deletion is blocked until the save lands', () => {
    ui.pendingDeletes.push('olddisk');
    assert.ok(ui.envNameProblem('olddisk'));
    ui.pendingDeletes.pop();
  });

  test('name validation mirrors design #1 rules', () => {
    assert.ok(ui.envNameProblem('UAT'), 'uppercase rejected');
    assert.ok(ui.envNameProblem('uat'), 'existing session name rejected');
    assert.ok(ui.envNameProblem('../evil'), 'path escape rejected');
  });

  test('buildEnvConfig merges onto the on-disk base — unknown props survive (invariant #11)', () => {
    ui.setLoadedFrom('prod', {
      portalUrl: 'https://old.example', customTop: 'kept',
      defaults: { locale: 'ar' },
      users: { valid_user: { phone: '0', apiKeyRef: 'hand-added' } },
    });
    ui.snapshotActiveEnv();
    const built = ui.buildEnvConfig('prod');
    assert.strictEqual(built.customTop, 'kept', 'env-level unknown keys survive');
    assert.strictEqual(built.defaults.locale, 'ar', 'defaults unknown keys survive');
    assert.strictEqual(built.users.valid_user.apiKeyRef, 'hand-added', 'per-user unknown props survive');
    assert.strictEqual(built.users.valid_user.phone, '0551112223', 'screen wins for managed fields');
    assert.strictEqual(built.portalUrl, 'https://qc.example');
  });

  test('env-scoped secrets keep separate per-environment slots via envKeyFrom', () => {
    ui.envs['prod'].secrets['api.token'] = 'tok-A';
    ui.envs['prod'].answers['api.tokenEnvVar'] = 'API_TOKEN';
    ui.envs['uat'].secrets['api.token'] = 'tok-B';
    ui.envs['uat'].answers['api.tokenEnvVar'] = 'API_TOKEN_UAT';
    const out = ui.buildSecretsPayload();
    assert.strictEqual(out['API_TOKEN'], 'tok-A');
    assert.strictEqual(out['API_TOKEN_UAT'], 'tok-B');
  });

  test('suffix helper produces a valid env-var fragment from any environment name', () => {
    assert.strictEqual(ui.envVarSuffix('my-env'), 'MY_ENV');
    assert.strictEqual(ui.envVarSuffix('uat2'), 'UAT2');
  });

  test('dirty accounting: a renamed-but-unedited on-disk env is NOT rewritten (pure rename)', () => {
    // prod was set clean by setEnvDisk and only renamed since.
    assert.deepStrictEqual([...ui.dirtyEnvNames()].sort(), ['uat'].sort());
    ui.markActiveEnvDirty();   // simulate the input listener
    assert.deepStrictEqual([...ui.dirtyEnvNames()].sort(), ['prod', 'uat']);
  });

  // ── Consumer-owned field schema (wizard design #4) ────────────────────────
  test('the field schema boots from the built-ins when the project carries none', () => {
    assert.deepStrictEqual(ui.userFieldsV.map(f => f.key), ['phone', 'email', 'role', 'notes']);
    assert.deepStrictEqual(ui.defaultsFieldsV.map(f => f.key), ['password', 'otp']);
    assert.ok(ui.userFieldsV.every(f => f._orig === f.key), 'built-ins count as on-disk keys for rename bookkeeping');
  });

  test('fieldKeyProblem mirrors the engine rules, in Arabic', () => {
    assert.ok(ui.fieldKeyProblem('user', '1bad'), 'bad pattern rejected');
    assert.ok(ui.fieldKeyProblem('user', 'handle').includes('محجوز'), 'handle is reserved');
    assert.ok(ui.fieldKeyProblem('user', 'role'), 'duplicate key rejected');
    assert.strictEqual(ui.fieldKeyProblem('user', 'national_id'), null, 'a free valid key is allowed');
    assert.strictEqual(ui.fieldKeyProblem('user', 'role', 'role'), null, 'a rename onto its own key is a no-op, not a duplicate');
  });

  test('secret user field: JSON carries { envSecret }, the value goes only to the secrets payload', () => {
    ui.addField('user', { key: 'apiKey', label: 'API Key', secret: true });
    ui.users[0].apiKey = 'USER_VALID_USER_APIKEY_P';           // env-var NAME slot
    ui.users[0]._secrets = { apiKey: 'tok-user-secret-9' };    // typed VALUE (session only)
    ui.markActiveEnvDirty();
    ui.snapshotActiveEnv();
    const built = ui.buildEnvConfig('prod');
    assert.deepStrictEqual(built.users.valid_user.apiKey, { envSecret: 'USER_VALID_USER_APIKEY_P' });
    assert.ok(!JSON.stringify(built).includes('tok-user-secret-9'), 'the value never lands in the JSON');
    const payload = ui.buildSecretsPayload();
    assert.strictEqual(payload['USER_VALID_USER_APIKEY_P'], 'tok-user-secret-9');
  });

  test('secret user field without a typed name falls back to the USER_<HANDLE>_<KEY> prefill', () => {
    ui.envs['uat'].users[0]._secrets = { apiKey: 'tok-uat-7' };   // name slot left empty
    const payload = ui.buildSecretsPayload();
    assert.strictEqual(payload['USER_VALID_USER_APIKEY'], 'tok-uat-7',
      'the owner-confirmed prefill convention names the .env key');
    delete ui.envs['uat'].users[0]._secrets;
  });

  test('renaming a field migrates the key in EVERY session environment and dirties them all', () => {
    assert.strictEqual(ui.envs['uat'].users[0].phone, '0551112223', 'value sits under the old key before');
    ui.renameField('user', 'phone', 'userId', 'User ID');
    assert.deepStrictEqual(ui.deriveUserFieldRenames(), [{ from: 'phone', to: 'userId' }]);
    assert.ok(ui.userFieldDropKeys().includes('phone'), 'the old key is dropped from every on-disk base');
    for (const n of ['prod', 'uat']) {
      assert.strictEqual(ui.envs[n].users[0].userId, '0551112223', `${n}: value migrated to the new key`);
      assert.ok(!('phone' in ui.envs[n].users[0]), `${n}: old key gone from the session`);
    }
    assert.deepStrictEqual([...ui.dirtyEnvNames()].sort(), ['prod', 'uat'],
      'a rename rides the save-all path — every environment file is rewritten');
    const built = ui.buildEnvConfig('prod');
    assert.strictEqual(built.users.valid_user.userId, '0551112223');
    assert.ok(!('phone' in built.users.valid_user),
      'the renamed-away key leaves the file — the ONE exception to unknown-prop preservation');
    assert.strictEqual(built.users.valid_user.apiKeyRef, 'hand-added', 'other unknown props still survive (invariant #11)');
  });

  test('removing a field records its blast radius and clears its values (consented op)', () => {
    ui.users[0].email = 'x@y.example';
    ui.markActiveEnvDirty();
    assert.deepStrictEqual(ui.userFieldBlastRadius('email'), ['prod'], 'blast radius names the affected environments');
    ui.removeField('user', 'email');
    assert.ok(!ui.userFieldsV.some(f => f.key === 'email'));
    assert.deepStrictEqual(ui.removedUserFieldsV.map(x => ({ key: x.key, envs: x.envs })),
      [{ key: 'email', envs: ['prod'] }]);
    assert.ok(ui.userFieldDropKeys().includes('email'));
    assert.ok(!('email' in ui.users[0]), 'session values under the removed field are gone');
  });

  test('defaults field rename migrates the per-environment answer keys and the base key', () => {
    ui.setLoadedFrom('prod', {
      portalUrl: 'https://old.example', customTop: 'kept',
      defaults: { locale: 'ar', otp: '0000' },
      users: { valid_user: { userId: '0', apiKeyRef: 'hand-added' } },
    });
    ui.renameField('defaults', 'otp', 'pin', 'PIN');
    assert.deepStrictEqual(ui.deriveDefaultsFieldRenames(), [{ from: 'otp', to: 'pin' }]);
    assert.strictEqual(ui.answers['defaults.pin'], '9999', 'active environment answer key migrated');
    assert.strictEqual(ui.envs['uat'].answers['defaults.pin'], '9999', 'every environment migrated');
    ui.snapshotActiveEnv();
    const built = ui.buildEnvConfig('prod');
    assert.strictEqual(built.defaults.pin, '9999');
    assert.ok(!('otp' in built.defaults), 'the renamed-away defaults key leaves the file');
    assert.strictEqual(built.defaults.locale, 'ar', 'unknown defaults keys still survive');
  });

  test('buildProjectConfig always writes the effective arrays, stripped of session bookkeeping', () => {
    const proj = ui.buildProjectConfig();
    assert.deepStrictEqual(proj.userFields.map(f => f.key), ['userId', 'role', 'notes', 'apiKey']);
    assert.deepStrictEqual(proj.defaultsFields.map(f => f.key), ['password', 'pin']);
    assert.ok(proj.userFields.every(f => !('_orig' in f)), 'session bookkeeping never reaches the file');
  });

  // ── Figma block (release-gate defect W2) ──────────────────────────────────
  // The wizard collects figma.fileKey / figma.tokenEnvVar but the save path
  // managed only azure/kb — typed values silently never reached
  // config/project.json (it kept the template's ""). The documented home
  // (templates/config/project.json, docs/ui-check.md) is
  // { fileKey, token: { envSecret: NAME } }.
  test('typed figma answers land in config/project.json in the documented shape', () => {
    ui.answers['figma.fileKey'] = 'SampleFileKey123';
    ui.answers['figma.tokenEnvVar'] = 'FIGMA_DESIGN_TOKEN';
    const proj = ui.buildProjectConfig();
    assert.deepStrictEqual(proj.figma,
      { fileKey: 'SampleFileKey123', token: { envSecret: 'FIGMA_DESIGN_TOKEN' } });
    ui.answers['figma.tokenEnvVar'] = '';
    assert.deepStrictEqual(ui.buildProjectConfig().figma,
      { fileKey: 'SampleFileKey123', token: { envSecret: 'FIGMA_TOKEN' } },
      'a file key with an empty name field falls back to the schema default, like db/api');
  });

  test('figma mirrors the screen: cleared keys unset, hand-added keys survive, an empty block leaves', () => {
    ui.existingProjectV = { name: 'p', defaultEnvironment: 'qc',
      figma: { fileKey: 'OldKey', token: { envSecret: 'OLD_VAR' }, note: 'hand-added' } };
    ui.answers['figma.fileKey'] = '';
    ui.answers['figma.tokenEnvVar'] = '';
    assert.deepStrictEqual(ui.buildProjectConfig().figma, { note: 'hand-added' },
      'clearing the screen unsets the managed keys but never the hand-added ones');
    ui.existingProjectV = { name: 'p', defaultEnvironment: 'qc',
      figma: { fileKey: '', token: { envSecret: 'FIGMA_TOKEN' } } };
    assert.strictEqual(ui.buildProjectConfig().figma, undefined,
      'nothing typed over a template-empty block: the block disappears, same as azure/kb');
    ui.existingProjectV = { name: 'p', defaultEnvironment: 'qc' };   // restore
    delete ui.answers['figma.fileKey'];
    delete ui.answers['figma.tokenEnvVar'];
  });

  test('envScopedKeys follows the defaults schema (a custom key is snapshot/restore-scoped)', () => {
    assert.ok(ui.envScopedKeys().includes('defaults.pin'));
    assert.ok(!ui.envScopedKeys().includes('defaults.otp'), 'the renamed-away key is no longer scoped');
  });

  // ── Collision adoption (re-gate defect 1, invariant #11) ──────────────────
  // The flagship first-run journey: a team that hand-edited environment files
  // adopts those keys into the schema — the wizard must adopt the values, and
  // silent loss must be impossible on every collision path.
  test('ADD-collision adopts hand-added user values from disk (national_id probe)', () => {
    ui.setLoadedFrom('prod', {
      portalUrl: 'https://old.example', customTop: 'kept',
      defaults: { locale: 'ar' },
      users: {
        valid_user: { userId: '0', apiKeyRef: 'hand-added', national_id: '1234567890' },
        expired_user: {},
      },
    });
    const adopted = ui.addField('user', { key: 'national_id', label: 'الرقم القومي' });
    assert.strictEqual(adopted, true, 'addField reports the adoption');
    assert.strictEqual(ui.users[0].national_id, '1234567890', 'the active form prefills from the disk value');
    assert.strictEqual(ui.envs['prod'].users[0].national_id, '1234567890');
    assert.ok(!ui.envs['uat'].users[0].national_id, 'no disk value elsewhere — that slot stays empty');
    ui.snapshotActiveEnv();
    assert.strictEqual(ui.buildEnvConfig('prod').users.valid_user.national_id, '1234567890',
      'the hand-added value survives the save instead of being screen-wins deleted');
  });

  test('ADD-collision adopts hand-added defaults values from disk (locale probe)', () => {
    const adopted = ui.addField('defaults', { key: 'locale', label: 'اللغة' });
    assert.strictEqual(adopted, true);
    assert.strictEqual(ui.answers['defaults.locale'], 'ar', 'the active form prefills from the disk value');
    assert.strictEqual(ui.envs['prod'].answers['defaults.locale'], 'ar');
    ui.snapshotActiveEnv();
    assert.strictEqual(ui.buildEnvConfig('prod').defaults.locale, 'ar', 'now managed AND preserved');
  });

  test('ADD-collision with a shape mismatch is refused with guidance — never silent loss', () => {
    ui.setLoadedFrom('prod', {
      portalUrl: 'https://old.example', customTop: 'kept',
      defaults: { locale: 'ar' },
      users: {
        valid_user: { userId: '0', apiKeyRef: 'hand-added', national_id: '1234567890',
                      secretRef: { envSecret: 'X_REF' }, meta: { nested: true } },
        expired_user: { legacy_id: 'OLD-EXP' },
      },
    });
    assert.ok(ui.fieldAddShapeConflict('user', 'secretRef', false),
      'a plaintext field over an envSecret-shaped prop is refused (the ref must not silently die)');
    assert.ok(ui.fieldAddShapeConflict('user', 'meta', false),
      'an object prop cannot become a field — refused, hands off');
    assert.ok(ui.fieldAddShapeConflict('user', 'legacy_id', true),
      'a secret field over plaintext values is refused (values must not silently die)');
    assert.strictEqual(ui.fieldAddShapeConflict('user', 'secretRef', true), null,
      'secret over envSecret-shaped is the matching shape — adoptable');
    const adopted = ui.addField('user', { key: 'secretRef', label: 'S', secret: true });
    assert.strictEqual(adopted, true);
    assert.strictEqual(ui.envs['prod'].users[0].secretRef, 'X_REF', 'the env-var NAME is adopted into the name slot');
    ui.snapshotActiveEnv();
    assert.deepStrictEqual(ui.buildEnvConfig('prod').users.valid_user.secretRef, { envSecret: 'X_REF' });
  });

  test('RENAME-onto a hand-added key with a DIFFERING value needs consent; empty slots adopt', () => {
    ui.setLoadedFrom('prod', {
      portalUrl: 'https://old.example', customTop: 'kept',
      defaults: { locale: 'ar' },
      users: {
        valid_user: { userId: '0', apiKeyRef: 'hand-added', legacy_id: 'OLD-9' },
        expired_user: { legacy_id: 'OLD-EXP' },
      },
    });
    assert.deepStrictEqual(ui.renameOntoConflicts('user', 'userId', 'legacy_id'), ['prod'],
      'the differing hand-added value is a conflict — the silent path is closed');
    // The consent dialog's confirm action:
    ui.renameFieldAdopting('user', 'userId', 'legacy_id', 'Legacy ID');
    assert.deepStrictEqual(ui.overwrittenUserKeysV, [{ key: 'legacy_id', envs: ['prod'] }],
      'the consented overwrite is recorded for the review ops list');
    assert.strictEqual(ui.envs['prod'].users[0].legacy_id, '0551112223', 'screen value wins after consent');
    assert.strictEqual(ui.envs['prod'].users[1].legacy_id, 'OLD-EXP',
      'an EMPTY migrated slot adopts the hand-added value instead of deleting it');
    ui.snapshotActiveEnv();
    const built = ui.buildEnvConfig('prod');
    assert.strictEqual(built.users.valid_user.legacy_id, '0551112223');
    assert.strictEqual(built.users.expired_user.legacy_id, 'OLD-EXP');
    assert.deepStrictEqual(ui.deriveUserFieldRenames(), [{ from: 'phone', to: 'legacy_id' }],
      'rename bookkeeping still chains from the original disk key');
  });

  test('re-adding a removed key cancels its pending removal and re-adopts', () => {
    assert.deepStrictEqual(ui.removedUserFieldsV.map(x => x.key), ['email'], 'email removal pending');
    ui.addField('user', { key: 'email', label: 'Email', type: 'email' });
    assert.deepStrictEqual(ui.removedUserFieldsV, [], 'the pending removal is cancelled');
    assert.ok(!ui.userFieldDropKeys().includes('email'), 'the base key is no longer dropped');
  });

  test('the ui built-in field arrays are deep-equal to the engine ones (labels/hints included)', () => {
    const engine = require('./engine.js');
    assert.deepStrictEqual(ui.builtinUserFields, engine.BUILTIN_USER_FIELDS,
      'key-list equality is not enough — labels/hints/placeholders must not drift');
    assert.deepStrictEqual(ui.builtinDefaultsFields, engine.BUILTIN_DEFAULTS_FIELDS);
    assert.deepStrictEqual(ui.legacyDefaultsFields, engine.LEGACY_DEFAULTS_FIELDS, 'the frozen pre-A-2 set too');
    assert.deepStrictEqual(ui.legacyHintCorrections, engine.LEGACY_HINT_CORRECTIONS, 'and the display-time hint corrections');
  });

  // ── Hint escaping (release-gate defect W1) ────────────────────────────────
  // Hints were interpolated into innerHTML raw, so the Figma hint's literal
  // "<FILE KEY>" was parsed as an HTML tag and vanished from the page.
  test('a hint with an angle-bracket placeholder renders literally, never as a swallowed tag', () => {
    const schema = require('./schema.json');
    const fileKeyField = schema.steps.find(s => s.id === 'figma').fields.find(f => f.key === 'figma.fileKey');
    assert.ok(/<FILE KEY>/.test(fileKeyField.hint), 'the real schema hint carries the placeholder this test pins');
    const div = ui.buildField(fileKeyField);
    assert.ok(!div.innerHTML.includes('<FILE KEY'), 'unescaped, the browser parses <FILE KEY> as a tag and the text disappears');
    assert.ok(div.innerHTML.includes('&lt;FILE KEY'), 'the placeholder survives, escaped');
  });

  test('the readonly-envName and secret-defaults hint injection points escape too', () => {
    const ro = { key: 'envName', readonly: true, label: 'اسم', labelEn: 'Name',
                 hint: 'اسم <NAME> هنا', hintEn: 'the <NAME> here' };
    const roDiv = ui.buildField(ro);
    assert.ok(!roDiv.innerHTML.includes('<NAME') && roDiv.innerHTML.includes('&lt;NAME'),
      'readonly branch renders the placeholder literally');
    const sec = { key: 'apiPin', label: 'PIN', secret: true,
                  hint: 'قيمة <PIN VAR>', hintEn: 'the <PIN VAR> value' };
    const secDiv = ui.buildDefaultsSecretField(sec);
    assert.ok(!secDiv.innerHTML.includes('<PIN VAR') && secDiv.innerHTML.includes('&lt;PIN VAR'),
      'secret-defaults branch renders the placeholder literally');
  });

  // ── Q12 tracker selection mirrors (Jira design §5.9) ─────────────────────
  test('the tracker select renders a disabled placeholder — no silent first-option default (Q12)', () => {
    const schema = require('./schema.json');
    const basics = schema.steps.find(s => s.id === 'project-basics');
    const trackerField = basics.fields.find(f => f.key === 'tracker');
    delete ui.answers['tracker'];
    const div = ui.buildField(trackerField);
    assert.ok(div.innerHTML.includes('selected disabled hidden'), 'placeholder option holds the empty slot');
    assert.strictEqual(ui.answers['tracker'], undefined, 'nothing is silently seeded');
    const loginField = basics.fields.find(f => f.key === 'login.mode');
    const div2 = ui.buildField(loginField);
    assert.ok(!div2.innerHTML.includes('selected disabled hidden'), 'a select WITH a default keeps its preselection');
  });

  test('when-gating: exactly one provider page is visible, keyed off the tracker answer; navigation skips the hidden one', () => {
    const schema = require('./schema.json');
    const idx = (id) => schema.steps.findIndex(s => s.id === id);
    delete ui.answers['tracker'];
    let vis = ui.visibleStepIndexes();
    assert.ok(!vis.includes(idx('azure-devops')) && !vis.includes(idx('jira')), 'no provider page before a pick');
    ui.answers['tracker'] = 'azure';
    vis = ui.visibleStepIndexes();
    assert.ok(vis.includes(idx('azure-devops')) && !vis.includes(idx('jira')));
    ui.answers['tracker'] = 'jira';
    vis = ui.visibleStepIndexes();
    assert.ok(!vis.includes(idx('azure-devops')) && vis.includes(idx('jira')));
    assert.strictEqual(ui.nextVisibleIndex(idx('project-basics')), idx('jira'), 'next skips the hidden azure page');
    assert.strictEqual(ui.prevVisibleIndex(idx('figma')), idx('jira'), 'back skips it too');
    ui.answers['tracker'] = 'none';
    assert.strictEqual(ui.nextVisibleIndex(idx('project-basics')), idx('figma'), 'none shows neither provider page');
    delete ui.answers['tracker'];
  });

  test('tracker prefill derives from the existing config — derived state, not a default', () => {
    assert.strictEqual(ui.deriveTrackerFrom({ azure: { org: 'o' } }), 'azure');
    assert.strictEqual(ui.deriveTrackerFrom({ jira: { site: 's' } }), 'jira');
    assert.strictEqual(ui.deriveTrackerFrom({}), 'none');
    assert.strictEqual(ui.deriveTrackerFrom({ azure: {} }), 'none', 'an empty block is not a selection');
  });

  test('buildProjectConfig emits ONE provider block keyed off the tracker; a switch removes the old block, announced', () => {
    const savedExisting = { name: 'p', defaultEnvironment: 'qc' };
    ui.existingProjectV = { name: 'p', defaultEnvironment: 'qc', azure: { org: 'oldorg', project: 'OldProj' } };
    ui.answers['tracker'] = 'jira';
    ui.answers['jira.site'] = 'example';
    ui.answers['jira.project'] = 'PROJ';
    ui.answers['azure.org'] = 'stale-mid-wizard';   // abandoned answers must not leak
    const proj = ui.buildProjectConfig();
    assert.ok(!('azure' in proj), 'the existing azure block is removed by the switch');
    assert.deepStrictEqual(proj.jira, { site: 'example', project: 'PROJ' });
    assert.ok(!('tracker' in proj), 'the tracker answer is never persisted — the block IS the selection');
    assert.deepStrictEqual(ui.providerSwitchRemovals(proj), ['azure'], 'the removal is announced, never silent');
    ui.answers['tracker'] = 'azure';
    const proj2 = ui.buildProjectConfig();
    assert.ok(!('jira' in proj2), 'switching back never carries the other block');
    assert.strictEqual(proj2.azure.org, 'stale-mid-wizard', 'screen wins for the CHOSEN provider');
    assert.deepStrictEqual(ui.providerSwitchRemovals(proj2), []);
    ui.answers['tracker'] = 'none';
    const proj3 = ui.buildProjectConfig();
    assert.ok(!('azure' in proj3) && !('jira' in proj3), 'none removes both');
    assert.deepStrictEqual(ui.providerSwitchRemovals(proj3), ['azure']);
    delete ui.answers['tracker'];
    delete ui.answers['jira.site']; delete ui.answers['jira.project']; delete ui.answers['azure.org'];
    ui.existingProjectV = savedExisting;
  });

  // ── plugin-owned blocks survive a re-run (skill-consolidation-foundation R7) ──
  // buildProjectConfig starts from the project on disk, and setManagedBlock
  // touches only the four managed keys — so the plugin blocks and a nested
  // <provider>.workflow survive a wizard re-run deep-equal. (The server seeds
  // what is ABSENT; it never overwrites what this function keeps.)
  test('a re-run over a project carrying every plugin block keeps them deep-equal (customized testDesign, azure.workflow)', () => {
    const savedExisting = ui.existingProjectV;
    const blocks = {
      testDesign: { approval: 'per-story', independentCoverageCheck: true },
      qaRecords: { envIssues: 'notes/env.jsonl' },
    };
    const azWorkflow = { inTestState: 'In QA', devDoneStates: ['Dev Complete'], closeOut: { state: 'Accepted', assignee: '' } };
    ui.existingProjectV = JSON.parse(JSON.stringify({ name: 'p', defaultEnvironment: 'qc', ...blocks,
      azure: { org: 'exampleorg', project: 'Sample Project', areaPath: 'Sample Project\\QA', workflow: azWorkflow } }));
    ui.answers['tracker'] = 'azure';
    ui.answers['azure.org'] = 'exampleorg';
    ui.answers['azure.project'] = 'Sample Project';
    const proj = ui.buildProjectConfig();
    for (const [k, v] of Object.entries(blocks)) assert.deepStrictEqual(proj[k], v, `${k} survives the re-run`);
    assert.deepStrictEqual(proj.azure.workflow, azWorkflow, 'azure.workflow survives the re-run');
    assert.strictEqual(proj.azure.areaPath, 'Sample Project\\QA');
    // jira pick over a jira project keeps jira.workflow the same way
    const jiWorkflow = { qaStates: ['In Review'] };
    ui.existingProjectV = { name: 'p', defaultEnvironment: 'qc', ...blocks, jira: { site: 'example', project: 'PROJ', workflow: jiWorkflow } };
    ui.answers['tracker'] = 'jira';
    ui.answers['jira.site'] = 'example';
    ui.answers['jira.project'] = 'PROJ';
    const pj = ui.buildProjectConfig();
    assert.deepStrictEqual(pj.jira.workflow, jiWorkflow);
    assert.ok(!('azure' in pj));
    for (const k of ['tracker', 'azure.org', 'azure.project', 'jira.site', 'jira.project']) delete ui.answers[k];
    ui.existingProjectV = savedExisting;
  });

  test('edge (R7): clearing every managed azure key keeps a block carrying a CUSTOMIZED workflow — never silently dropped', () => {
    const savedExisting = ui.existingProjectV;
    const azWorkflow = { inTestState: 'In QA' };
    ui.existingProjectV = { name: 'p', defaultEnvironment: 'qc', azure: { org: 'exampleorg', project: 'Sample Project', workflow: azWorkflow } };
    ui.answers['tracker'] = 'azure';
    const proj = ui.buildProjectConfig();
    assert.deepStrictEqual(proj.azure, { workflow: azWorkflow }, 'the hand-configured workflow keeps the block alive, like a hand-added areaPath');
    delete ui.answers['tracker'];
    ui.existingProjectV = savedExisting;
  });

  test('a gated-away provider\'s typed secrets never ride the save (buildSecretsPayload mirrors the gating)', () => {
    ui.secretsV['azure.pat'] = 'typed-then-abandoned';
    ui.secretsV['jira.apiToken'] = 'tok-jira-1';
    ui.secretsV['jira.email'] = 'jira.user@example.com';
    ui.answers['tracker'] = 'jira';
    const out = ui.buildSecretsPayload();
    assert.strictEqual(out['JIRA_API_TOKEN'], 'tok-jira-1');
    assert.strictEqual(out['JIRA_EMAIL'], 'jira.user@example.com', 'the email routes to .env like any secret (O9)');
    assert.ok(!('AZURE_PAT' in out), 'the abandoned provider\'s secret stays out of the payload');
    ui.answers['tracker'] = 'azure';
    const out2 = ui.buildSecretsPayload();
    assert.strictEqual(out2['AZURE_PAT'], 'typed-then-abandoned');
    assert.ok(!('JIRA_API_TOKEN' in out2) && !('JIRA_EMAIL' in out2));
    delete ui.secretsV['azure.pat']; delete ui.secretsV['jira.apiToken']; delete ui.secretsV['jira.email'];
    delete ui.answers['tracker'];
  });

  // ── Static copy checks ────────────────────────────────────────────────────
  test('review ops list spells مؤكّدة/مؤكّد correctly (الهمزة على واو بعد ضمة)', () => {
    assert.ok(html.includes('مؤكّدة'), 'إعادة تسمية مؤكّدة');
    assert.ok(html.includes('مؤكّد'), 'حذف مؤكّد');
    assert.ok(!html.includes('مأكّد'), 'the misspelled form must not appear anywhere');
  });

  test('field editor copy: the affordance exists and teaches the shared-schema model', () => {
    assert.ok(html.includes('تعديل الحقول'), 'the field-set editor affordance is present');
    assert.ok(html.includes('مشتركة بين كل البيئات'), 'the copy says the schema is shared across environments');
    assert.ok(!html.includes('هتتقري') && !html.includes('بتتقري'), 'المبني للمجهول من "قرا" آخره ألف');
  });

  test('tanween sits on the pre-alif letter — the flagged wrong forms are gone', () => {
    assert.ok(!html.includes('سراً') && !html.includes('حقيقياً'),
      'ليست سرًّا حقيقيًا — التنوين على الحرف قبل الألف، مش على الألف');
  });

  // ── Bilingual wizard (English support) ────────────────────────────────────
  // A tester who never touches the toggle must see the wizard they already had,
  // and a tester who does must not lose a single string to Arabic-only copy.

  test('Arabic is the boot default — an unasked-for language never appears', () => {
    assert.strictEqual(ui.LANG, 'ar', 'no stored preference and no ?lang= means Arabic');
    assert.strictEqual(ui.L('عربي', 'English'), 'عربي');
  });

  test('loc() takes the En twin, degrades to the original, and is never undefined', () => {
    const withTwin = { label: 'رابط التطبيق', labelEn: 'Application URL' };
    const noTwin   = { label: 'حقل بدون ترجمة' };
    const emptyEn  = { label: 'حقل', labelEn: '' };
    assert.strictEqual(ui.loc(withTwin, 'label'), 'رابط التطبيق', 'Arabic mode reads the original');
    ui.setLang('en');
    assert.strictEqual(ui.loc(withTwin, 'label'), 'Application URL', 'English mode reads the twin');
    assert.strictEqual(ui.loc(noTwin, 'label'), 'حقل بدون ترجمة', 'a missing twin degrades to Arabic');
    assert.strictEqual(ui.loc(emptyEn, 'label'), 'حقل', 'an empty twin is not a translation');
    assert.strictEqual(ui.loc(undefined, 'label'), '', 'a missing object is a blank, never undefined');
    assert.strictEqual(ui.loc({}, 'label'), '', 'a missing key is a blank, never undefined');
  });

  test('setLang("en") turns the page over: L(), direction, title, toggle, memory', () => {
    assert.strictEqual(ui.LANG, 'en');
    assert.strictEqual(ui.L('عربي', 'English'), 'English');
    assert.strictEqual(document.documentElement.attrs.lang, 'en');
    assert.strictEqual(document.documentElement.attrs.dir, 'ltr', 'English reads left-to-right');
    assert.ok(/Project Setup/.test(document.title), 'the tab title follows the language');
    assert.strictEqual(stable['logo-sub'].textContent, 'Project Setup');
    assert.strictEqual(stable['lang-btn'].textContent, 'ع', 'the toggle offers the OTHER language');
    assert.strictEqual(stable['lang-btn'].attrs['aria-label'], 'التبديل إلى العربية',
      'the toggle names its destination for a screen reader');
    assert.strictEqual(window.localStorage.getItem(ui.LANG_KEY), 'en', 'the choice is remembered');
  });

  test('an unknown language is ignored, not guessed at', () => {
    ui.setLang('fr');
    assert.strictEqual(ui.LANG, 'en', 'a language the wizard has no copy for changes nothing');
    ui.setLang('');
    assert.strictEqual(ui.LANG, 'en');
  });

  test('the toggle goes back — Arabic restores RTL and the Arabic chrome', () => {
    ui.toggleLang();
    assert.strictEqual(ui.LANG, 'ar');
    assert.strictEqual(document.documentElement.attrs.dir, 'rtl');
    assert.strictEqual(stable['lang-btn'].textContent, 'EN');
    assert.strictEqual(window.localStorage.getItem(ui.LANG_KEY), 'ar');
    ui.toggleLang();
    assert.strictEqual(ui.LANG, 'en', 'and it goes forward again');
    ui.setLang('ar');   // leave the boot language in place for anything after this
  });

  test('switching language redraws the current screen without losing typed work', () => {
    ui.answers['portalUrl'] = 'https://kept.example';
    const before = ui.screen;
    ui.setLang('en');
    assert.strictEqual(ui.screen, before, 'the same screen stays on the card');
    assert.strictEqual(ui.answers['portalUrl'], 'https://kept.example',
      'a display choice must never cost the tester work in progress');
    ui.setLang('ar');
  });

  // ── Both-languages-or-neither: the guards that stop English rotting away ──

  test('every Arabic string the schema supplies has a non-empty English twin', () => {
    const schema = require('./schema.json');
    const KEYS = ['title', 'description', 'label', 'hint', 'placeholder', 'patternMsg'];
    const ARABIC = /[\u0600-\u06FF]/;
    const missing = [];
    let checked = 0;
    (function walk(o, at) {
      if (Array.isArray(o)) return o.forEach((v, i) => walk(v, `${at}[${i}]`));
      if (!o || typeof o !== 'object') return;
      for (const k of KEYS) {
        const v = o[k];
        if (typeof v !== 'string' || !ARABIC.test(v)) continue;   // an ASCII label needs no twin
        checked++;
        const en = o[k + 'En'];
        if (typeof en !== 'string' || !en.trim()) missing.push(`${at}.${k}En`);
      }
      for (const k of Object.keys(o)) walk(o[k], `${at}.${k}`);
    })(schema, 'schema');
    assert.ok(checked > 30, `the walk found only ${checked} Arabic strings — it stopped seeing the schema`);
    assert.deepStrictEqual(missing, [], 'an English-mode tester would read Arabic here');
  });

  test('every built-in field descriptor carries its English twin too', () => {
    const ARABIC = /[\u0600-\u06FF]/;
    const missing = [];
    for (const [kind, arr] of [['user', ui.builtinUserFields], ['defaults', ui.builtinDefaultsFields]]) {
      for (const f of arr) {
        for (const k of ['label', 'hint', 'placeholder']) {
          if (typeof f[k] === 'string' && ARABIC.test(f[k]) && !(f[k + 'En'] || '').trim()) {
            missing.push(`${kind}.${f.key}.${k}En`);
          }
        }
      }
    }
    assert.deepStrictEqual(missing, [], 'the field editor would show Arabic in English mode');
  });

  test('every L() call carries both languages — a one-sided call is a missing translation', () => {
    // Walk each L( occurrence, respecting quotes, and split its top-level commas.
    const oneSided = [];
    let calls = 0;
    for (let i = 0; i < script.length; i++) {
      if (script[i] !== 'L' || script[i + 1] !== '(') continue;
      const before = script[i - 1] || ' ';
      if (/[A-Za-z0-9_$.]/.test(before)) continue;      // someElse.L( / callL( is not our helper
      calls++;
      let depth = 0, quote = null, args = [''], j = i + 1;
      for (; j < script.length; j++) {
        const c = script[j], prev = script[j - 1];
        if (quote) {
          if (c === quote && prev !== '\\') quote = null;
        } else if (c === '"' || c === "'" || c === '`') {
          quote = c;
        } else if (c === '(' || c === '[' || c === '{') {
          depth++;
        } else if (c === ')' || c === ']' || c === '}') {
          depth--;
          if (depth === 0) break;
        } else if (c === ',' && depth === 1) {
          args.push(''); continue;
        }
        if (j > i + 1) args[args.length - 1] += c;
      }
      const parts = args.map(a => a.trim()).filter(a => a !== '');
      if (parts.length !== 2) oneSided.push(script.slice(i, Math.min(i + 70, j + 1)).replace(/\n/g, ' '));
    }
    assert.ok(calls > 100, `only ${calls} L() calls found — the scanner stopped seeing the script`);
    assert.deepStrictEqual(oneSided, [], 'each of these renders the same text in both languages');
  });

  test('the language toggle is reachable from the header in either language', () => {
    assert.ok(html.includes('id="lang-btn"'), 'the toggle button exists');
    assert.ok(html.includes('onclick="toggleLang()"'), 'and it is wired to the toggle');
    assert.ok(html.includes("const LANG_REQUESTED = window.WIZARD_LANG || '';"),
      'the injection point the server rewrites for ?lang= must keep its exact shape');
  });

  test('the English copy is present across the surfaces a tester actually walks', () => {
    // A sample from every screen: if a pass ever drops the English half, this
    // fails instead of silently shipping an Arabic-only wizard again.
    for (const s of ['Project Setup', 'Extract the data', '⚡ Optional', 'Secrets',
                     'Stored safely', 'is required', 'What this save will do:',
                     'confirmed rename', '← Back', 'Next →', '💾 Save', 'Setup complete',
                     'Switch to English']) {
      assert.ok(html.includes(s), `English copy missing: ${s}`);
    }
  });

  test('the bidirectional layout rules survive — no RTL-only physical offsets', () => {
    assert.ok(html.includes('inset-inline-start: 20px'), 'the selected-mode tick follows the reading edge');
    assert.ok(html.includes('margin-inline-end: 8px'), 'the optional pill trails its label either way');
    assert.ok(html.includes('[dir="ltr"] .field select'), 'the select chevron flips with the direction');
    assert.ok(html.includes('padding-inline-start:24px'), 'the copy-options block indents from the reading edge');
  });

  runA2Tests().catch(e => { failures.push('A-2 harness'); console.error(`  FAIL - A-2 harness: ${e.stack}`); }).then(() => {
    console.log(failures.length ? `\n${failures.length} FAILED, ${passed} passed` : `\n${passed} passed`);
    process.exitCode = failures.length ? 1 : 0;
  });
}, 50);
