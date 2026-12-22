import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile('99_backend-docs/10_support-contact/gas/Code.gs', 'utf8');
function viewerLink(token = 'legacy-test-token', baseUrl = 'https://script.google.com/macros/s/workspace-viewer/exec') {
  const values = {
    CONTACT_VIEWER_BASE_URL: baseUrl,
    CONTACT_VIEWER_ACCESS_TOKEN: token,
  };
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => values[key] ?? null }) },
  });
  vm.runInContext(source, context);
  return context.buildViewerDetailUrl_('synthetic-id');
}

test('workspace notification link contains only the submission id, never a legacy token', () => {
  assert.equal(viewerLink(''), 'https://script.google.com/macros/s/workspace-viewer/exec?id=synthetic-id');
});
test('legacy notification links remain compatible while a token is configured', () => {
  assert.match(viewerLink(), /#token=legacy-test-token$/);
});
test('missing notification target does not emit a link', () => {
  assert.equal(viewerLink('', ''), '');
});

test('internal notification is a minimal alert addressed to the mailbox and group', () => {
  const values = {
    CONTACT_FROM_EMAIL: 'customer@speed-ad.com',
    CONTACT_REPLY_TO_EMAIL: 'customer@speed-ad.com',
    CONTACT_NOTIFY_EMAIL: 'customer@speed-ad.com,speed-ad-support@abroad-o.com',
    CONTACT_VIEWER_BASE_URL: 'https://script.google.com/macros/s/workspace-viewer/exec',
  };
  const sent = [];
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => values[key] ?? null }) },
    GmailApp: { sendEmail: (...args) => sent.push(args) },
  });
  vm.runInContext(source, context);
  context.sendInternalNotification_({
    submissionId: 'synthetic-id',
    contactTypeLabel: '一般',
    name: 'Private Name',
    email: 'customer@example.com',
    subject: 'Private Subject',
    message: 'Private Body',
  }, '2026-11-11T00:00:00.000Z', { mode: 'primary' });
  assert.equal(sent.length, 1);
  const [to, subject, body, options] = sent[0];
  assert.equal(to, 'customer@speed-ad.com,speed-ad-support@abroad-o.com');
  assert.equal(subject, '【SPEED AD】新規お問い合わせ');
  assert.equal(options.replyTo, 'customer@speed-ad.com');
  assert.match(body, /synthetic-id/);
  assert.match(body, /2026-11-11T00:00:00.000Z/);
  assert.match(body, /exec\?id=synthetic-id/);
  for (const value of ['Private Name', 'customer@example.com', 'Private Subject', 'Private Body', '#token=']) {
    assert.doesNotMatch(body, new RegExp(value));
  }
});

test('OPS changes only the internal link, and an invalid id still stores and sends both emails', () => {
  const id = '123e4567-e89b-42d3-a456-426614174000';
  function submit(target, submissionId, testMode = false) {
    const values = {
      CONTACT_NOTIFY_LINK_TARGET: target,
      CONTACT_NOTIFY_EMAIL: 'customer@speed-ad.com,speed-ad-support@abroad-o.com',
      CONTACT_VIEWER_BASE_URL: 'https://script.google.com/macros/s/workspace-viewer/exec?existing=1',
      CONTACT_VIEWER_ACCESS_TOKEN: 'legacy-test-token',
    };
    const sent = [], rows = [], updates = [];
    const context = vm.createContext({
      PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => values[key] ?? null }) },
      GmailApp: { sendEmail: (...args) => sent.push(structuredClone(args)) },
    });
    vm.runInContext(source, context);
    context.normalizePayload_ = () => ({
      submissionId, email: 'fixture@example.com', name: 'Fixture', contactTypeLabel: '一般', attachments: [], testMode,
    });
    context.evaluateAntiBotSignals_ = () => ({ blocked: false });
    context.verifyTurnstile_ = () => ({ ok: true });
    context.appendRow_ = (row) => rows.push(row);
    context.updateSubmission_ = (...args) => updates.push(args);
    context.getFromState_ = () => ({ mode: 'primary' });
    context.jsonOut_ = (value) => value;
    context.Date = class extends Date { constructor() { super('2026-12-09T00:00:00Z'); } };
    return { result: context.submitContact_({}), sent, rows, updates };
  }
  for (const testMode of [false, true]) {
    const legacy = submit(undefined, id, testMode);
    const ops = submit('ops', id, testMode);
    assert.equal(ops.result.ok, true);
    assert.equal(ops.sent.length, 2);
    assert.deepEqual(ops.sent[1], legacy.sent[1]);
    const expectedLegacy = 'https://script.google.com/macros/s/workspace-viewer/exec?existing=1&id=' + id + '#token=legacy-test-token';
    const expectedOps = 'https://ops.speed-ad.com/?contactId=' + id;
    assert.ok(legacy.sent[0][2].includes(expectedLegacy));
    assert.equal(ops.sent[0][2], legacy.sent[0][2].replace(expectedLegacy, expectedOps));
    for (const index of [0, 1, 3]) assert.deepEqual(ops.sent[0][index], legacy.sent[0][index]);
    assert.doesNotMatch(ops.sent[0][2], /legacy-test-token/);

    const uppercase = id.toUpperCase();
    const upperOps = submit('ops', uppercase, testMode);
    const upperViewer = submit('viewer', uppercase, testMode);
    assert.ok(upperOps.sent[0][2].includes(expectedOps + '\n'));
    assert.ok(upperViewer.sent[0][2].includes(expectedLegacy.replace(id, uppercase)));
    for (const unknownTarget of ['invalid', '', 'OPS']) {
      const unknown = submit(unknownTarget, id, testMode);
      assert.equal(unknown.result.ok, true);
      assert.equal(unknown.result.mailStatus, 'sent');
      assert.equal(unknown.rows.length, 1);
      assert.equal(unknown.rows[0].submission_id, id);
      assert.equal(unknown.updates[0][1].mail_status, 'sent');
      assert.equal(unknown.sent.length, 2);
      assert.deepEqual(unknown.sent[1], legacy.sent[1]);
      for (const index of [0, 1, 3]) assert.deepEqual(unknown.sent[0][index], legacy.sent[0][index]);
      assert.equal(unknown.sent[0][2], legacy.sent[0][2].replace(expectedLegacy, 'CONTACT_NOTIFY_LINK_TARGET の設定を確認してください'));
      assert.doesNotMatch(unknown.sent[0][2], /script\.google\.com|ops\.speed-ad\.com|legacy-test-token/);
    }
  }
  for (const invalidId of ['invalid', id + '?x=1', '00000000-0000-0000-0000-000000000000']) {
    const invalid = submit('ops', invalidId);
    assert.equal(invalid.result.ok, true);
    assert.equal(invalid.result.mailStatus, 'sent');
    assert.equal(invalid.rows.length, 1);
    assert.equal(invalid.rows[0].submission_id, invalidId);
    assert.equal(invalid.updates[0][1].mail_status, 'sent');
    assert.equal(invalid.sent.length, 2);
    assert.equal(invalid.sent[1][0], 'fixture@example.com');
    assert.doesNotMatch(invalid.sent[0][2], /https:\/\/ops\.speed-ad\.com|legacy-test-token/);
  }
});
