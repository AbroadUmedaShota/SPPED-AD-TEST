import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { canAnswerAgain, openAnswerCarryover } from '../02_dashboard/src/services/answerCarryover.js';

const survey = JSON.parse(await readFile('data/surveys/carryover_demo.json', 'utf8'));
const id = survey.surveyId;
const open = (definition = survey) => openAnswerCarryover(id, definition);
const answers = { employee: '00123456', memo: '受付\n午前', booth: 'A', purpose: ['demo'] };

function storage() {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
}

beforeEach(() => {
  Object.defineProperties(globalThis, {
    localStorage: { value: storage(), configurable: true },
    sessionStorage: { value: storage(), configurable: true },
    window: { value: { name: 'answer' }, configurable: true },
  });
});

test('正常送信で選択した自由回答だけを保持し、完了候補は一度だけ渡す', async () => {
  const form = open();
  assert.equal(form.values.size, 0);
  await form.saveSuccessfulAnswer(answers, new Set(['employee', 'booth']));
  const complete = open();
  assert.deepEqual([...complete.values], [['employee', answers.employee]]);
  assert.deepEqual([...complete.takeSubmittedAnswers()], [['employee', answers.employee], ['memo', answers.memo]]);
  assert.equal(complete.takeSubmittedAnswers().size, 0);
  assert.equal(window.name, 'answer');
  complete.setSelected('memo', answers.memo, true);
  assert.equal(open().values.get('memo'), answers.memo);
  assert.equal(openAnswerCarryover('other', survey).values.size, 0);
});

test('通常の設問は設定ONが必須。保存したOFFと対象外プランを優先する', () => {
  const normal = { plan: 'Premium', details: [
    { id: 'q1', type: 'text' }, { id: 'q2', type: 'free_text' },
    { id: 'q3', type: 'number' }, { id: 'q4', type: 'multi_choice' },
  ] };
  assert.equal(open(normal).definitions.size, 0);
  const key = 'thankYouScreenSettings_' + id;
  localStorage.setItem(key, JSON.stringify({ allowContinuousAnswer: true }));
  assert.deepEqual([...open(normal).definitions.keys()], ['q1', 'q2']);
  assert.equal(open({ ...normal, plan: 'Free' }).definitions.size, 0);
  open().setSelected('employee', answers.employee, true);
  localStorage.setItem(key, JSON.stringify({ allowContinuousAnswer: false }));
  assert.equal(canAnswerAgain(survey, id), false);
  assert.equal(open().definitions.size, 0);
  localStorage.removeItem(key);
  assert.equal(open().values.size, 0);
});

test('別タブの解除・設問変更・空欄送信で古い保持値が復活しない', async () => {
  open().setSelected('employee', answers.employee, true);
  const stale = open();
  open().setSelected('employee', '', false);
  await stale.saveSuccessfulAnswer(answers, new Set(['employee']));
  assert.equal(open().values.size, 0);
  open().setSelected('memo', '受付', true);
  await open().saveSuccessfulAnswer({ memo: '  ' }, new Set(['memo']));
  assert.equal(open().values.size, 0);
  open().setSelected('employee', answers.employee, true);
  const changed = structuredClone(survey);
  changed.questions[0].text = '別の設問';
  assert.equal(open(changed).values.size, 0);
});

test('日本時間の日付境界で別タブの保持・未使用の完了候補が失効する', async t => {
  let now = Date.parse('2026-12-18T23:59:59.999+09:00');
  t.mock.method(Date, 'now', () => now);
  const form = open();
  await form.saveSuccessfulAnswer(answers, new Set(['employee']));
  assert.equal(open().values.get('employee'), answers.employee);
  now++;
  assert.equal(form.refresh().expired, true);
  assert.equal(form.values.size, 0);
  assert.equal(open().takeSubmittedAnswers().size, 0);
});
