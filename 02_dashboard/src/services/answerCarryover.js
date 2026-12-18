import { normalizeQuestion } from './answerQuestion.js';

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

// 複数選択・マトリクスは表示順の配列。別タブからの読み直し後も内容で比較する。
export function sameAnswer(a, b) {
  return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((value, index) => sameAnswer(value, b[index])));
}

function nonBlank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isChoice(value, options) {
  return nonBlank(value) && options.some(option => option.value === value);
}

function isSelection(values, options, limit) {
  if (!Array.isArray(values) || (limit > 0 && values.length > limit)) return false;
  return new Set(values).size === values.length && values.every(value => isChoice(value, options));
}

function isMatrix(values, question) {
  const limit = question.type === 'matrix_sa' ? 1 : 0;
  return Array.isArray(values) && values.length === question.rows.length
    && values.every(row => isSelection(row, question.columns, limit))
    && values.some(row => row.length > 0);
}

function isDateTime(value, question) {
  if (!nonBlank(value)) return false;
  const mode = question.meta.dateTimeConfig?.inputMode || 'datetime';
  const [date, time, extra] = value.includes('-') ? value.split('T') : [undefined, value];
  if (extra !== undefined) return false;
  if (date !== undefined && (mode === 'time' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) return false;
  return time === undefined || (mode !== 'date' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time));
}

function isImage(value) {
  return typeof value === 'string' && /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(value);
}

// 回答画面の型と対応させ、空欄や定義にない選択肢、形式違いの保存値は復元しない。
const validators = {
  free_answer: nonBlank,
  number_answer: value => nonBlank(value) && /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
    && Number.isFinite(Number(value)),
  date_time: isDateTime,
  single_answer: (value, question) => isChoice(value, question.options),
  dropdown: (value, question) => isChoice(value, question.options),
  multi_answer: (value, question) => isSelection(value, question.options, question.meta.maxSelections)
    && value.length > 0,
  matrix_sa: isMatrix,
  matrix_ma: isMatrix,
  rating_scale: (value, question) => nonBlank(value) && /^[1-9]\d*$/.test(value)
    && Number(value) <= (question.meta.ratingScaleConfig?.points || 5),
  handwriting_space: isImage,
  image_upload: isImage,
};

function eligibleQuestions(survey) {
  const raw = survey.questions || survey.details || [];
  const normalized = raw.map(normalizeQuestion);
  const counts = new Map();
  for (const { id } of normalized) counts.set(id, (counts.get(id) || 0) + 1);
  const questions = new Map();
  const definitions = new Map();
  normalized.forEach((question, index) => {
    const { id } = question;
    if (raw[index].id == null || !id.trim() || counts.get(id) !== 1
        || ['manualBizcardInfo', 'bizcardImages', '__proto__'].includes(id)
        || !Object.hasOwn(validators, question.type)) return;
    questions.set(id, question);
    definitions.set(id, JSON.stringify(raw[index]));
  });
  return { questions, definitions };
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
  const { questions, definitions } = eligibleQuestions(enabled() ? survey : {});
  let values = new Map();
  let expiresAt = nextMidnight();
  let available = true;
  let skipped = false;

  function valid(id, value) {
    const question = questions.get(id);
    return Boolean(question && validators[question.type](value, question));
  }

  function disable() {
    available = false;
    values.clear();
  }

  // 容量不足では今回追加・変更した画像だけを大きい順に外す。他設問の保持は残す。
  function write(storage, items, edited, ticket) {
    const images = [...edited].filter(id => items.has(id)
      && ['image_upload', 'handwriting_space'].includes(questions.get(id)?.type))
      .sort((a, b) => items.get(a).length - items.get(b).length);
    while (items.size || ticket) {
      const entries = Array.from(items, ([id, value]) => ({ id, value, definition: definitions.get(id) }));
      try {
        storage.setItem(key, JSON.stringify({ surveyId, expiresAt, entries, ticket, skipped: ticket && skipped }));
        return;
      } catch (error) {
        if (error.name !== 'QuotaExceededError' || !images.length) throw error;
        items.delete(images.pop());
        skipped = true;
      }
    }
    storage.removeItem(key);
  }

  function persist(edited = []) {
    if (!available) return;
    try {
      write(localStorage, values, edited);
    } catch (error) {
      skipped = error.name === 'QuotaExceededError';
      disable();
    }
  }

  function filteredValues(entries) {
    const current = new Map();
    for (const entry of entries) {
      if (definitions.has(entry?.id) && definitions.get(entry.id) === entry.definition
          && valid(entry.id, entry.value)) {
        current.set(entry.id, entry.value);
      }
    }
    return current;
  }

  // 正常送信直後の完了画面だけに候補を渡す。新しいタブに複製される
  // sessionStorage だけに頼らず、同一タブの一度限りの印も照合する。
  function passSubmittedAnswers(candidates) {
    if (!candidates.size && !skipped) return;
    try {
      const ticket = crypto.getRandomValues(new Uint32Array(4)).join('-');
      write(sessionStorage, candidates, candidates.keys(), ticket);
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
          && Array.isArray(saved.entries)) {
        skipped = saved.skipped === true;
        return filteredValues(saved.entries);
      }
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
    const changed = Array.from(definitions.keys()).filter(id => !sameAnswer(previous.get(id), values.get(id)));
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
    questions,
    definitions,
    get skipped() { return skipped; },
    get values() { return values; },
    get available() { return available; },
    get expiresAt() { return expiresAt; },
    refresh,
    disable,
    takeSubmittedAnswers,
    setSelected(id, value, checked) {
      if (!available || !definitions.has(id) || (checked && !valid(id, value))) return;
      const { expired, changed } = refresh();
      if (expired || !available || changed.includes(id)) return;
      if (checked) values.set(id, value);
      else values.delete(id);
      persist([id]);
    },
    clear() {
      values.clear();
      persist();
    },
    async saveSuccessfulAnswer(answers, selected) {
      if (!available || !definitions.size || !enabled()) return;
      const submittedExpiry = expiresAt;
      const candidates = new Map();
      for (const id of definitions.keys()) {
        if (valid(id, answers[id])) candidates.set(id, answers[id]);
      }
      if (!selected.size) return passSubmittedAnswers(candidates);
      // 先に送信した別タブの更新や解除を古いフォームで上書きしない。
      function save() {
        const { changed, expired } = refresh();
        if (expired || !available) return;
        const edited = [];
        for (const id of selected) {
          if (!definitions.has(id) || changed.includes(id) || sameAnswer(values.get(id), candidates.get(id))) continue;
          edited.push(id);
          if (candidates.has(id)) values.set(id, candidates.get(id));
          else values.delete(id);
        }
        if (edited.length) persist(edited);
      }
      try {
        if (navigator.locks) await navigator.locks.request(key, save);
        else save();
      } catch {
        disable();
      }
      // ロック待機中に日付や連続回答の設定が変わっても、前の候補を渡さない。
      if (submittedExpiry === expiresAt && enabled()) passSubmittedAnswers(candidates);
    },
  };
}
