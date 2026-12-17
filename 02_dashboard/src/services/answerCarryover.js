const STORAGE_KEY = 'speedAd.answerCarryover.v1';
const TAB_PREFIX = 'speedAd.answerCarryover:';
const LIFETIME_MS = 30 * 60 * 1000;

export function canAnswerAgain(survey) {
  if (survey?.plan !== 'premium') return false;
  // 既存アンケートは従来どおりプランで判定する。
  if (!survey.mockAnswerCarryover) return true;
  const settings = survey.thankYouScreenSettings || survey.settings?.thankYouScreen;
  return (settings?.allowContinuousAnswer ?? survey.allowContinuousAnswer) !== false;
}

function eligibleQuestions(survey) {
  const ids = survey.mockAnswerCarryover.questionIds || [];
  const questions = survey.questions || survey.details || [];
  return new Map(questions.filter(question =>
    question.id && ids.includes(question.id)
    && questions.filter(item => item.id === question.id).length === 1
    && ['free_answer', 'single_answer'].includes(question.type)
    && !['manualBizcardInfo', 'bizcardImages'].includes(question.id)
  ).map(question => [question.id, JSON.stringify(question)]));
}

// sessionStorage は opener から複製されることがある。画面遷移ごとに発行した
// 一度限りの印を同じタブで消費し、通常の回答URLや新しいタブでは復元しない。
function consumeTicket() {
  if (!window.name.startsWith(TAB_PREFIX)) return '';
  const ticket = window.name.slice(TAB_PREFIX.length, TAB_PREFIX.length + 36);
  window.name = window.name.slice(TAB_PREFIX.length + 36);
  return ticket;
}

export function openAnswerCarryover(surveyId, survey, page, continuous) {
  const definitions = continuous ? eligibleQuestions(survey) : new Map();
  const values = new Map();
  let expiresAt = 0;
  let available = true;
  const ticket = consumeTicket();

  function clearStorage() {
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      available = false;
    }
  }

  function persist(nextPage) {
    if (!available || values.size === 0) {
      clearStorage();
      return;
    }
    const entries = Array.from(values, ([id, value]) => ({ id, value, definition: definitions.get(id) }));
    try {
      const nextTicket = nextPage ? crypto.randomUUID() : '';
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        surveyId, expiresAt, entries, page: nextPage, ticket: nextTicket,
      }));
      if (nextPage) window.name = TAB_PREFIX + nextTicket + window.name;
    } catch {
      available = false;
      if (nextPage || page === 'complete') values.clear();
      clearStorage();
    }
  }

  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw && ticket && continuous) {
      const saved = JSON.parse(raw);
      if (saved.ticket === ticket && saved.page === page && saved.surveyId === surveyId
          && Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now()
          && Array.isArray(saved.entries)) {
        expiresAt = saved.expiresAt;
        for (const entry of saved.entries) {
          if (definitions.has(entry.id) && definitions.get(entry.id) === entry.definition
              && typeof entry.value === 'string' && entry.value.trim()) {
            values.set(entry.id, entry.value);
          }
        }
      }
    }
    // 一時保存が禁止・容量不足のときは初回表示から通常回答に切り替える。
    if (!values.size && continuous) sessionStorage.setItem(STORAGE_KEY, '{}');
    persist();
    if (!available) values.clear();
  } catch {
    available = false;
    values.clear();
    clearStorage();
  }

  return {
    definitions,
    values,
    get available() { return available; },
    get expiresAt() { return expiresAt; },
    get expired() { return values.size > 0 && Date.now() >= expiresAt; },
    disable() {
      available = false;
      values.clear();
      clearStorage();
    },
    remove(id) {
      values.delete(id);
      persist();
    },
    clear() {
      values.clear();
      clearStorage();
    },
    saveSuccessfulAnswer(answers, selected) {
      values.clear();
      for (const id of selected) {
        const value = answers[id];
        if (available && definitions.has(id) && typeof value === 'string' && value.trim()) {
          values.set(id, value);
        }
      }
      expiresAt = Date.now() + LIFETIME_MS;
      persist('complete');
    },
    continueAnswer() {
      if (Date.now() >= expiresAt) values.clear();
      persist('answer');
    },
  };
}
