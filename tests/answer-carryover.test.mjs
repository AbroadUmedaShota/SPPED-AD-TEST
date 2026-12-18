import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { canAnswerAgain, openAnswerCarryover, sameAnswer } from '../02_dashboard/src/services/answerCarryover.js';

const survey = JSON.parse(await readFile('data/surveys/carryover_demo.json', 'utf8'));
const allTypes = JSON.parse(await readFile('data/surveys/carryover_all.json', 'utf8'));
const openAll = () => openAnswerCarryover(allTypes.surveyId, allTypes);
const id = survey.surveyId;
const open = (definition = survey) => openAnswerCarryover(id, definition);
const answers = { employee: '00123456', memo: '受付\n午前', booth: 'A', purpose: ['demo'] };
const allAnswers = {
  ...answers, purpose: ['info', 'demo'], area: 'west', count: '0',
  appointment: '2026-12-18T10:20', rating: '5',
  interest: [['low'], []], materials: [['paper', 'pdf'], ['pdf']],
  sketch: 'data:image/png;base64,YQ==', photo: 'data:image/jpeg;base64,Yg==',
};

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

test('正常送信で選択した設問だけを保持し、完了候補は一度だけ渡す', async () => {
  const form = open();
  assert.equal(form.values.size, 0);
  await form.saveSuccessfulAnswer(answers, new Set(['employee', 'booth']));
  const complete = open();
  assert.deepEqual([...complete.values], [['employee', answers.employee], ['booth', 'A']]);
  assert.deepEqual(Object.fromEntries(complete.takeSubmittedAnswers()), answers);
  assert.equal(complete.takeSubmittedAnswers().size, 0);
  assert.equal(window.name, 'answer');
  complete.setSelected('purpose', answers.purpose, true);
  complete.setSelected('booth', 'A', false);
  assert.deepEqual(Object.fromEntries(open().values), { employee: answers.employee, purpose: answers.purpose });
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
  assert.deepEqual([...open(normal).definitions.keys()], ['q1', 'q2', 'q3', 'q4']);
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

test('全形式の回答を保持し、説明カード・名刺・連絡先は候補にも含めない', async () => {
  const form = openAll();
  const submitted = { ...allAnswers, end: '説明', bizcardImages: '名刺', manualBizcardInfo: '連絡先' };
  assert.equal(form.questions.size, Object.keys(allAnswers).length);
  await form.saveSuccessfulAnswer(submitted, new Set(Object.keys(submitted)));
  const next = openAll();
  assert.deepEqual(Object.fromEntries(next.values), allAnswers);
  assert.deepEqual(Object.fromEntries(next.takeSubmittedAnswers()), allAnswers);
  assert.deepEqual(next.refresh().changed, []);
  assert.equal(sameAnswer(next.values.get('materials'), allAnswers.materials), true);
  assert.equal(sameAnswer(next.values.get('interest'), [[], ['low']]), false);
});

test('別タブで更新した複数選択を保護し、未変更のマトリクスだけ編集・解除できる', async () => {
  const original = openAll();
  const selected = new Set(['materials', 'purpose']);
  await original.saveSuccessfulAnswer(allAnswers, selected);
  const editing = openAll();
  openAll().setSelected('purpose', ['consult'], true);
  const materials = [[], ['paper']];
  await editing.saveSuccessfulAnswer({ materials, purpose: ['info'] }, selected);
  assert.deepEqual(Object.fromEntries(openAll().values), { materials, purpose: ['consult'] });
  await openAll().saveSuccessfulAnswer({ materials: [[], []], purpose: [] }, selected);
  assert.equal(openAll().values.size, 0);
});

test('選択肢にない値、空欄、型違い、外部URLを保存・復元・候補から除外する', async () => {
  const form = openAll();
  const invalid = {
    employee: '  ', memo: [], booth: 'unknown', purpose: ['info', 'info'], area: 'south',
    count: 'NaN', appointment: '2026-02-30T10:00', rating: '6',
    interest: [['low', 'high'], []], materials: [['pdf']],
    sketch: 'data:text/html;base64,YQ==', photo: 'https://example.com/image.jpg',
  };
  await form.saveSuccessfulAnswer(invalid, new Set(form.definitions.keys()));
  assert.equal(form.values.size, 0);
  assert.equal(openAll().takeSubmittedAnswers().size, 0);
  await form.saveSuccessfulAnswer(allAnswers, new Set(form.definitions.keys()));
  const stored = JSON.parse(localStorage.getItem(form.key));
  for (const entry of stored.entries) entry.value = invalid[entry.id];
  localStorage.setItem(form.key, JSON.stringify(stored));
  assert.equal(openAll().values.size, 0);
  assert.equal(localStorage.getItem(form.key), null);
});

test('旧形式の選択肢・日時を復元し、重複IDやIDなしの設問は対象外にする', async () => {
  const legacy = { plan: 'premium', allowContinuousAnswer: true, details: [
    { id: 0, type: 'dropdown', options: [{ text: '番号ゼロ', value: 0 }] },
    { id: 'radio', type: 'single_choice', choices: ['A', 'B'] },
    { id: 'checks', type: 'multi_choice', options: ['A', 'B'] },
    { id: 'day', type: 'date' }, { id: 'hour', type: 'time' },
    { id: '1', type: 'text' }, { id: 1, type: 'text' }, { type: 'text' },
    { id: 'manualBizcardInfo', type: 'text' }, { id: 'bizcardImages', type: 'image' },
  ] };
  const form = open(legacy);
  const data = { 0: '0', radio: 'B', checks: ['A'], day: '2024-02-29', hour: '01:00' };
  assert.deepEqual([...form.definitions.keys()], Object.keys(data));
  await form.saveSuccessfulAnswer(data, new Set(form.definitions.keys()));
  assert.deepEqual(Object.fromEntries(open(legacy).values), data);
});

test('日付が変わったタブの古い回答を翌日の保持・完了候補に残さない', async t => {
  let now = Date.parse('2026-12-18T23:59:59.999+09:00');
  t.mock.method(Date, 'now', () => now);
  const form = openAll();
  now++;
  await form.saveSuccessfulAnswer(allAnswers, new Set(form.definitions.keys()));
  const next = openAll();
  assert.equal(next.values.size, 0);
  assert.equal(next.takeSubmittedAnswers().size, 0);
});

test('容量超過時は今回の大きな画像だけを除き、既存画像と他の回答・完了候補を保つ', async () => {
  const form = openAll();
  form.setSelected('sketch', allAnswers.sketch, true);
  for (const storage of [localStorage, sessionStorage]) {
    const setItem = storage.setItem;
    storage.setItem = (key, value) => {
      if (value.length > 2500) throw new DOMException('full', 'QuotaExceededError');
      setItem(key, value);
    };
  }
  const photo = 'data:image/jpeg;base64,' + 'YgAB'.repeat(1000);
  const data = { photo, booth: 'B', sketch: allAnswers.sketch };
  await form.saveSuccessfulAnswer(data, new Set(Object.keys(data)));
  const complete = openAll();
  const expected = { booth: 'B', sketch: allAnswers.sketch };
  assert.deepEqual(Object.fromEntries(complete.values), expected);
  assert.deepEqual(Object.fromEntries(complete.takeSubmittedAnswers()), expected);
  assert.equal(complete.skipped, true);
  assert.equal(complete.available, true);
  complete.setSelected('photo', photo, true);
  assert.deepEqual(Object.fromEntries(openAll().values), expected);
});
