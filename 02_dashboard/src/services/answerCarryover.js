function continuousSetting(survey, surveyId) {
  try {
    const saved = JSON.parse(localStorage.getItem(`thankYouScreenSettings_${surveyId}`));
    if (typeof saved?.allowContinuousAnswer === 'boolean') return saved.allowContinuousAnswer;
  } catch {
    // ブラウザの設定が読めない場合もアンケート自体は表示する。
  }
  return survey.settings?.thankYouScreen?.allowContinuousAnswer
    ?? survey.thankYouScreenSettings?.allowContinuousAnswer
    ?? survey.allowContinuousAnswer;
}

export function canAnswerAgain(survey, surveyId) {
  if (String(survey?.plan).toLowerCase() !== 'premium') return false;
  const enabled = continuousSetting(survey, surveyId);
  // 設定を持たない旧形式は従来の再回答導線だけ維持し、保持には使わない。
  return enabled === true || (enabled == null && survey.plan === 'premium');
}

function eligibleQuestions(survey) {
  const questions = survey.questions || survey.details || [];
  return new Map(questions.filter(question =>
    question.id && questions.filter(item => String(item.id) === String(question.id)).length === 1
    && ['free_answer', 'free_text', 'text', 'textarea'].includes(String(question.type).toLowerCase())
    && !['manualBizcardInfo', 'bizcardImages', '__proto__'].includes(question.id)
  ).map(question => [String(question.id), JSON.stringify(question)]));
}

const TICKET_PREFIX = 'speedAd.sentAnswer:';
const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function nextMidnight() {
  return (Math.floor((Date.now() + JST_OFFSET_MS) / DAY_MS) + 1) * DAY_MS - JST_OFFSET_MS;
}

export function openAnswerCarryover(surveyId, survey) {
  const key = `speedAd.answerCarryover.v2.${surveyId}`;
  const enabled = () => String(survey.plan).toLowerCase() === 'premium'
    && continuousSetting(survey, surveyId) === true;
  const definitions = enabled() ? eligibleQuestions(survey) : new Map();
  let values = new Map();
  let expiresAt = nextMidnight();
  let available = true;

  function disable() {
    available = false;
    values.clear();
  }

  function serialize(items, ticket) {
    const entries = Array.from(items, ([id, value]) => ({ id, value, definition: definitions.get(id) }));
    return JSON.stringify({ surveyId, expiresAt, entries, ticket });
  }

  function persist() {
    if (!available) return;
    try {
      if (!values.size) {
        localStorage.removeItem(key);
        return;
      }
      localStorage.setItem(key, serialize(values));
    } catch {
      disable();
    }
  }

  function filteredValues(entries) {
    const current = new Map();
    for (const entry of entries) {
      if (definitions.has(entry?.id) && definitions.get(entry.id) === entry.definition
          && typeof entry.value === 'string' && entry.value.trim()) {
        current.set(entry.id, entry.value);
      }
    }
    return current;
  }

  // 正常送信直後の完了画面だけに候補を渡す。新しいタブに複製される
  // sessionStorage だけに頼らず、同一タブの一度限りの印も照合する。
  function passSubmittedAnswers(answers) {
    const candidates = new Map();
    for (const id of definitions.keys()) {
      const value = answers[id];
      if (typeof value === 'string' && value.trim()) candidates.set(id, value);
    }
    if (!candidates.size) return;
    try {
      const ticket = crypto.getRandomValues(new Uint32Array(4)).join('-');
      sessionStorage.setItem(key, serialize(candidates, ticket));
      window.name = TICKET_PREFIX + ticket + ':' + window.name;
    } catch {
      // 保存を使えない場合も通常の回答完了へ進む。
    }
  }

  function takeSubmittedAnswers() {
    if (!window.name.startsWith(TICKET_PREFIX)) return new Map();
    const end = window.name.indexOf(':', TICKET_PREFIX.length);
    if (end === -1) return new Map();
    const ticket = window.name.slice(TICKET_PREFIX.length, end);
    window.name = window.name.slice(end + 1);
    try {
      const raw = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
      const saved = JSON.parse(raw);
      if (saved?.ticket === ticket && saved.surveyId === surveyId && saved.expiresAt === expiresAt
          && Array.isArray(saved.entries)) return filteredValues(saved.entries);
    } catch {
      // 受け渡しできない場合は候補を表示しない。
    }
    return new Map();
  }

  function read(prune) {
    const raw = localStorage.getItem(key);
    if (!raw) return new Map();
    let saved;
    try {
      saved = JSON.parse(raw);
    } catch {
      localStorage.removeItem(key);
      return new Map();
    }
    if (saved?.surveyId !== surveyId || saved.expiresAt !== expiresAt || !Array.isArray(saved.entries)) {
      localStorage.removeItem(key);
      return new Map();
    }
    const current = filteredValues(saved.entries);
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
        if (enabled()) {
          values = read(false);
        } else {
          localStorage.removeItem(key);
          disable();
        }
      } catch {
        disable();
      }
    }
    const changed = Array.from(definitions.keys()).filter(id => previous.get(id) !== values.get(id));
    return { changed, expired: previousExpiry !== expiresAt };
  }

  if (definitions.size) {
    try {
      // 書き込めない環境ではピンを出さずに通常回答を続行する。
      localStorage.setItem(`${key}.probe`, '1');
      localStorage.removeItem(`${key}.probe`);
      values = read(true);
    } catch {
      disable();
    }
  } else {
    try {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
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
    takeSubmittedAnswers,
    setSelected(id, value, checked) {
      if (!available || !definitions.has(id)) return;
      if (checked) values.set(id, value);
      else values.delete(id);
      persist();
    },
    clear() {
      values.clear();
      persist();
    },
    async saveSuccessfulAnswer(answers, selected) {
      if (!available || !definitions.size || !enabled()) return;
      passSubmittedAnswers(answers);
      if (!selected.size) return;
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
