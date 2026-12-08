import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../99_backend-docs/10_support-contact/viewer-gas/', import.meta.url);
const source = readFileSync(new URL('Code.gs', root), 'utf8');
const viewerScript = [...readFileSync(new URL('Index.html', root), 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)][1][1];
const token = 'fixture-viewer-token';
const caseId = 'fixture-case';
const actor = 'operator@example.com';

function fixture({ headers = ['submission_id', 'subject', 'message', 'attachment_refs', 'handled_status'], mode } = {}) {
  const values = { submission_id: caseId, subject: 'Fixture', message: 'Synthetic receipt body',
    attachment_refs: 'fixture-file:https://drive.google.com/file/d/fixture-file/view', handled_status: '対応済み' };
  const rows = [[...headers], headers.map((header) => values[header] || '')];
  const progress = [];
  const writes = [];
  const properties = { CONTACT_LEGACY_VIEWER_WRITE_MODE: mode, CONTACT_VIEWER_ACCESS_TOKEN: token,
    CONTACT_VIEWER_EMAILS: actor, SPREADSHEET_ID: 'fixture-sheet', DRIVE_FOLDER_ID: 'fixture-folder' };
  let locked = false;
  const sheet = {
    getLastColumn: () => rows[0].length,
    getDataRange: () => ({ getValues: () => rows.map((row) => [...row]) }),
    getRange(row, col, _height, width) {
      return {
        getValues: () => [Array.from({ length: width }, (_, index) => rows[row - 1][col - 1 + index] || '')],
        setValues: (value) => { assert.ok(locked, 'header write attempted without a lock'); writes.push(['header', value]); rows[row - 1] = [...value[0]]; },
        setValue: (value) => { assert.ok(locked); writes.push(['cell', row, col, value]); rows[row - 1][col - 1] = value; },
      };
    },
    deleteRow() { writes.push(['delete-row']); throw new Error('unexpected deletion'); },
    copyTo() { writes.push(['copy-sheet']); throw new Error('unexpected backup'); },
  };
  const file = {
    getId: () => 'fixture-file', getName: () => 'fixture.webp', getMimeType: () => 'image/webp',
    getSize: () => 3, getDescription: () => '{}', getUrl: () => 'https://drive.google.com/file/d/fixture-file/view',
    getParents() { let next = true; return { hasNext: () => next, next() { next = false; return { getId: () => 'fixture-folder' }; } }; },
    getBlob: () => ({ getBytes: () => [1, 2, 3], getContentType: () => 'image/webp' }),
    setTrashed: () => writes.push(['trash-file']),
  };
  const api = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => properties[key] ?? null }) },
    Session: { getActiveUser: () => ({ getEmail: () => actor }) },
    SpreadsheetApp: { openById: () => { progress.push('sheet'); return { getSheetByName: () => sheet }; },
      flush: () => { assert.ok(locked); progress.push('flush'); } },
    DriveApp: { getFileById: () => { progress.push('drive'); return file; } },
    Utilities: { base64Encode: (value) => Buffer.from(value).toString('base64') },
    LockService: { getScriptLock: () => ({
      waitLock() { assert.ok(!locked); locked = true; progress.push('lock'); },
      releaseLock() { assert.ok(locked); locked = false; progress.push('release'); },
    }) },
  });
  vm.runInContext(source, api);
  return { api, properties, progress, rows, writes };
}

test('legacy token reads a row with missing optional headers and its attachment without changing either', () => {
  const env = fixture();
  const before = structuredClone(env.rows);
  assert.throws(() => env.api.listContactSubmissions('wrong-token', {}), /権限/);
  assert.throws(() => env.api.getContactSubmission('wrong-token', caseId), /権限/);
  assert.throws(() => env.api.getAttachmentPreview('wrong-token', 'fixture-file'), /権限/);
  assert.deepEqual(env.progress, []);
  assert.equal(env.api.validateViewerAccessToken(token).readOnly, true);
  assert.equal(env.api.listContactSubmissions(token, { status: 'all' }).submissions[0].submission_id, caseId);
  const record = env.api.getContactSubmission(token, caseId).submission;
  assert.equal(record.message, 'Synthetic receipt body');
  assert.equal(record.attachments[0].fileId, 'fixture-file');
  assert.equal(env.api.getAttachmentPreview(token, 'fixture-file').dataUrl, 'data:image/webp;base64,AQID');
  assert.deepEqual(env.rows, before);
  assert.deepEqual(env.writes, []);
});

test('legacy reads never initialize a sheet when the receipt ID header is missing', () => {
  for (const headers of [[], ['subject']]) {
    const env = fixture({ headers });
    assert.throws(() => env.api.listContactSubmissions(token, {}), /受付ID列/);
    assert.throws(() => env.api.getContactSubmission(token, caseId), /受付ID列/);
    assert.deepEqual(env.writes, []);
  }
});

test('legacy write lock denies save and both cleanup operations before opening Sheet or Drive', () => {
  for (const mode of [undefined, 'read_only', 'unknown']) {
    const env = fixture({ mode });
    const confirmation = env.api.CONTACT_DB_CLEANUP_CONFIRMATION;
    for (const operation of [
      () => env.api.updateContactSubmissionStatus(token, caseId, '対応中', 'must not save'),
      () => env.api.executeContactDbCleanup(confirmation),
      () => env.api.executeResidualAttachmentCleanup(confirmation),
    ]) assert.throws(operation, /CONTACT_READ_ONLY/);
    assert.deepEqual(env.progress, ['lock', 'release', 'lock', 'release', 'lock', 'release']);
    assert.deepEqual(env.writes, []);
  }
  const enabled = fixture({ mode: 'enabled' });
  assert.equal(enabled.api.updateContactSubmissionStatus(token, caseId, '対応中', 'updated').submission.internal_note, 'updated');
  assert.ok(enabled.writes.some(([kind]) => kind === 'cell'));
  assert.deepEqual(enabled.progress.slice(-2), ['flush', 'release']);
});

test('a legacy fragment link opens its exact case even when the initial active list excludes it', async () => {
  const { api, writes } = fixture();
  const elements = new Map(), requests = [], history = [], storage = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      value: id === 'statusFilter' ? 'active' : '', options: [],
      classList: { add() {}, remove() {} }, addEventListener() {}, querySelectorAll: () => [],
      setAttribute() {}, removeAttribute() {},
    });
    return elements.get(id);
  };
  const location = { parameter: { id: caseId }, parameters: { id: [caseId] }, hash: 'token=' + token };
  const google = { script: {
    url: { getLocation: (callback) => callback(location) },
    history: { replace: (_state, parameters, hash) => history.push([parameters, hash]) },
    run: { withSuccessHandler(success) { return { withFailureHandler(failure) {
      return new Proxy({}, { get(_target, name) { return (...args) => {
        requests.push([name, ...args]);
        try { success(api[name](...args)); } catch (error) { failure(error); }
      }; } });
    } }; } },
  } };
  const window = {
    CONTACT_VIEWER_INITIAL_ID: caseId, CONTACT_VIEWER_CONTEXT: api.getViewerContext(),
    location: { href: 'https://script.google.com/macros/s/fixture/exec?id=' + caseId + '#token=' + token },
    sessionStorage: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    google, confirm: () => true,
  };
  const ui = vm.createContext({ window, google, URL, URLSearchParams,
    document: { getElementById: element, querySelectorAll: () => [], addEventListener() {} } });
  vm.runInContext(viewerScript.replace('    bootstrapViewer();', ''), ui);
  await ui.bootstrapViewer();
  await new Promise(setImmediate);
  assert.ok(requests.some(([name, proof, id]) => name === 'getContactSubmission' && proof === token && id === caseId));
  assert.equal(history[0][0].id[0], caseId);
  assert.equal(history[0][1], '');
  assert.equal(element('appView').hidden, false);
  assert.equal(element('legacyReadOnlyNotice').hidden, false);
  assert.equal(element('saveStatusButton').disabled, true);
  assert.match(element('detailView').innerHTML, /Synthetic receipt body/);
  assert.deepEqual(writes, []);
});
