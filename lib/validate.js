// 입력 검증. 잘못된 값은 HttpError(400)로 거절한다.
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = msg => new HttpError(400, msg);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function str(v, name, { min = 0, max = 2000 } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(`${name}: 문자열이어야 합니다`);
  const s = v.trim();
  if (s.length < min) throw bad(`${name}: 비어 있을 수 없습니다`);
  if (s.length > max) throw bad(`${name}: ${max}자 이하여야 합니다`);
  return s;
}

export function date(v, name, { optional = false } = {}) {
  if ((v === undefined || v === null || v === '') && optional) return null;
  if (typeof v !== 'string' || !DATE_RE.test(v) || isNaN(Date.parse(v + 'T00:00:00Z'))) {
    throw bad(`${name}: YYYY-MM-DD 형식이어야 합니다`);
  }
  return v;
}

export function int(v, name, { min = 0, max = 100000 } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name}: ${min}~${max} 사이 정수여야 합니다`);
  return n;
}

export function priority(v) { return int(v, '우선순위', { min: 1, max: 3 }); }

export function timestamp(v, name) {
  if (typeof v !== 'string' || isNaN(Date.parse(v))) throw bad(`${name}: 날짜·시각 형식이 아닙니다`);
  // 시간대 표시가 없는 값은 받지 않는다(저장·표시 시간대가 어긋나는 것을 막기 위해).
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(v)) throw bad(`${name}: 시간대(+09:00 또는 Z)가 포함되어야 합니다`);
  return new Date(v).toISOString();
}

export function tags(v) {
  if (v === undefined || v === null || v === '') return [];
  const arr = Array.isArray(v) ? v : String(v).split(',');
  const out = [...new Set(arr.map(t => String(t).trim()).filter(Boolean))];
  if (out.length > 10) throw bad('태그는 10개 이하여야 합니다');
  for (const t of out) if (t.length > 30) throw bad('태그는 30자 이하여야 합니다');
  return out;
}

export function id(v, name = 'id') {
  if (!/^\d{1,18}$/.test(String(v))) throw bad(`${name}: 올바른 번호가 아닙니다`);
  return String(v);
}
