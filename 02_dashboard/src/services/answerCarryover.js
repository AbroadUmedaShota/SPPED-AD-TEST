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

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function nextMidnight() {
  return (Math.floor((Date.now() + JST_OFFSET_MS) / DAY_MS) + 1) * DAY_MS - JST_OFFSET_MS;
}

export function openAnswerCarryover(surveyId, survey) {
  const key = `speedAd.answerCarryover.v2.${surveyId}`;
  const definitions = canAnswerAgain(survey) ? eligibleQuestions(survey) : new Map();
  let values = new Map();
  let expiresAt = nextMidnight();
  let available = true;

  function disable() {
    available = false;
    values.clear();
  }

  function persist() {
    if (!available) return;
    try {
      if (!values.size) {
        localStorage.removeItem(key);
        return;
      }
      const entries = Array.from(values, ([id, value]) => ({ id, value, definition: definitions.get(id) }));
      localStorage.setItem(key, JSON.stringify({ surveyId, expiresAt, entries }));
    } catch {
      disable();
    }
  }

  function read(prune) {
    const current = new Map();
    const raw = localStorage.getItem(key);
    if (!raw) return current;
    let saved;
    try {
      saved = JSON.parse(raw);
    } catch {
      localStorage.removeItem(key);
      return current;
    }
    if (saved?.surveyId !== surveyId || saved.expiresAt !== expiresAt || !Array.isArray(saved.entries)) {
      localStorage.removeItem(key);
      return current;
    }
    for (const entry of saved.entries) {
      if (definitions.has(entry?.id) && definitions.get(entry.id) === entry.definition
          && typeof entry.value === 'string' && entry.value.trim()) {
        current.set(entry.id, entry.value);
      }
    }
    // 設問変更後の初回表示で、互換性を失った保存値を除去する。
    if (prune && current.size !== saved.entries.length) {
      values = current;
      persist();
    }
    return current;
  }

  function refresh() {
    const previous = values;
    const previousExpiry = expiresAt;
    expiresAt = nextMidnight();
    if (available && definitions.size) {
      try {
        values = read(false);
      } catch {
        disable();
      }
    }
    const changed = Array.from(definitions.keys()).filter(id => previous.get(id) !== values.get(id));
    return { changed, expired: previousExpiry !== expiresAt };
  }

  if (definitions.size) {
    try {
      // 読み出しだけ可能な環境でも、回答前に保存不可を案内する。
      localStorage.setItem(`${key}.probe`, '1');
      localStorage.removeItem(`${key}.probe`);
      values = read(true);
    } catch {
      disable();
    }
  }

  return {
    key,
    definitions,
    get values() { return values; },
    get available() { return available; },
    get expiresAt() { return expiresAt; },
    refresh,
    disable,
    remove(id) {
      if (values.delete(id)) persist();
    },
    clear() {
      values.clear();
      persist();
    },
    async saveSuccessfulAnswer(answers, selected) {
      if (!available || !selected.size) return;
      // 先に送信した別タブの更新や解除を古いフォームで上書きしない。
      function save() {
        const { changed, expired } = refresh();
        if (expired || !available) return;
        for (const id of selected) {
          if (!definitions.has(id) || changed.includes(id)) continue;
          const value = answers[id];
          if (typeof value === 'string' && value.trim()) values.set(id, value);
          else values.delete(id);
        }
        persist();
      }
      try {
        if (navigator.locks) await navigator.locks.request(key, save);
        else save();
      } catch {
        disable();
      }
    },
  };
}
