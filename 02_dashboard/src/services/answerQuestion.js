export function normalizeQuestion(rawQuestion, index) {
  const rawType = String(rawQuestion.type).toLowerCase();
  const type = normalizeQuestionType(rawQuestion.type);
  const isMatrix = (type === 'matrix_sa' || type === 'matrix_ma');
  const options = (type === 'single_answer' || type === 'multi_answer' || type === 'dropdown')
    ? normalizeOptions(rawQuestion.options || rawQuestion.choices)
    : [];

  // マトリクス設問: columns が無い場合は options をカラムとして使用
  const columns = isMatrix
    ? normalizeOptions(rawQuestion.columns || rawQuestion.options)
    : (rawQuestion.columns || []);

  const meta = { ...rawQuestion.meta };
  // 旧 "time" タイプは date_time に正規化されるが、時刻のみ表示にする
  if (rawType === 'time' && !meta.dateTimeConfig) {
    meta.dateTimeConfig = { inputMode: 'time' };
  }
  // 旧 "date" タイプも日付のみ表示にする
  if (rawType === 'date' && !meta.dateTimeConfig) {
    meta.dateTimeConfig = { inputMode: 'date' };
  }

  return {
    ...rawQuestion,
    id: String(rawQuestion.id ?? `q${index}`),
    type,
    text: rawQuestion.text || rawQuestion.title,
    required: rawQuestion.required || rawQuestion.isRequired || false,
    options,
    columns,
    rows: (rawQuestion.rows || []).map((row, rowIndex) =>
      typeof row === 'string' ? { id: rowIndex, text: row } : { ...row, text: row.text ?? row.label }),
    meta,
  };
}

function normalizeQuestionType(type) {
  const t = String(type).toLowerCase();
  if (t.includes('single') || t.includes('radio')) return 'single_answer';
  if (t.includes('multi') || t.includes('check')) return 'multi_answer';
  if (t.includes('free') || t.includes('text')) return 'free_answer';
  if (t.includes('number')) return 'number_answer';
  if (t.includes('date') || t === 'time') return 'date_time';
  if (t.includes('image')) return 'image_upload';
  if (t.includes('dropdown')) return 'dropdown';
  if (t.includes('matrix_sa')) return 'matrix_sa';
  if (t.includes('matrix_ma')) return 'matrix_ma';
  if (t.includes('handwriting')) return 'handwriting_space';
  if (t.includes('explanation')) return 'explanation_card';
  return type;
}

function normalizeOptions(options) {
  return (options || []).map(option => {
    if (typeof option === 'string') {
      return { text: option, value: option };
    }
    return {
      ...option,
      text: option.text || option.label,
      value: String(option.value ?? option.id ?? option.text ?? option.label),
    };
  });
}
