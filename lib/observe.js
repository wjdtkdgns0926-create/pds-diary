// 5일 관찰: 지표 계산. DB 없이 검사할 수 있도록 순수 함수로 둔다.
// 지표: 시간 예측 정확도(%) = (실제 시간 합 ÷ 예상 시간 합) × 100

export const METRIC = {
  metric_name: '시간 예측 정확도',
  unit: '%',
  calc_rule: '그날(한국 날짜)이 마감일인 할 일 가운데 예상 시간이 1분 이상이고 실행 기록이 1개 이상 있는 할 일만 모아, '
    + '(그 할 일들의 실제 시간 합 ÷ 예상 시간 합) × 100 으로 계산한다. 시간은 모두 분 단위. '
    + '100%면 예상과 실제가 같고, 100%보다 크면 예상보다 오래 걸린 것이다.',
  missing_rule: '조건에 맞는 할 일이 하나도 없는 날은 값을 비워 둔다(결측). 0으로 채우지 않고 합계·평균에서 뺀다. 날짜 기록 자체는 남긴다.',
  duplicate_rule: '같은 날짜를 다시 저장하면 새 줄을 만들지 않고 그 날짜의 한 줄을 다시 계산해 고친다(고치기 전 값은 이력에 남김). '
    + '같은 할 일에 시작·종료 시각이 똑같은 실행 기록이 여러 개면 하나로 센다.',
  outlier_rule: '하루 값이 25% 미만이거나 400%를 넘으면 입력 실수로 보고 "이상값"으로 표시해 합계·평균에서 뺀다(기록은 지우지 않는다).',
  rounding_rule: '하루 값은 소수 둘째 자리에서 반올림해 소수 첫째 자리까지 쓴다(…5는 올림). '
    + '평균은 화면에 보이는 하루 값들을 더해 개수로 나눈 뒤 같은 방식으로 반올림한다.',
  week_start: '월요일 (한 주는 월요일~일요일, 주는 그 주 월요일 날짜로 표시)',
};

export const DEFAULTS = {
  question: '할 일의 예상 시간을 지난번 실제 시간을 보고 적으면, 하루 계획의 시간 예측이 실제에 더 가까워질까?',
  plan_rule: '할 일의 예상 시간은 그때 떠오르는 대로(감으로) 적는다.',
  new_rule: '할 일의 예상 시간은 같은 종류 할 일의 지난번 실제 시간을 확인하고, 그 값에 맞춰 적는다.',
};

export const OUTLIER_LOW_TENTHS = 250;    // 25.0%
export const OUTLIER_HIGH_TENTHS = 4000;  // 400.0%
export const MAX_DAYS = 5;
export const RULE_CHANGE_AFTER_DAYS = 2;

// 양의 정수 a/b를 소수 첫째 자리까지 반올림(…5 올림)한 값을 '0.1 단위 정수'로 돌려준다. 부동소수점 오차를 피하려고 정수로만 계산.
export function ratioTenths(a, b) {
  return Math.floor((2 * a * 1000 + b) / (2 * b));
}
export function avgTenths(tenthsList) {
  const n = tenthsList.length;
  if (!n) return null;
  const sum = tenthsList.reduce((s, x) => s + x, 0);
  return Math.floor((2 * sum + n) / (2 * n));
}
export const tenthsToNumber = t => t === null || t === undefined ? null : t / 10;
export const fmtTenths = t => t === null || t === undefined ? '' : (t / 10).toFixed(1);

// tasks: 그날 마감인 살아 있는 할 일들 [{id, estimated_minutes}]
// executions: 그 할 일들의 삭제되지 않은 실행 기록 [{id, task_id, started_at, ended_at, actual_minutes}]
export function computeDay(tasks, executions) {
  const seen = new Set();
  const execs = [];
  for (const e of [...executions].sort((a, b) => Number(a.id) - Number(b.id))) {
    const key = `${e.task_id}|${new Date(e.started_at).toISOString()}|${new Date(e.ended_at).toISOString()}`;
    if (seen.has(key)) continue;         // 중복값 규칙: 같은 할 일·같은 시작·같은 종료는 하나로
    seen.add(key);
    execs.push(e);
  }
  const byTask = new Map();
  for (const e of execs) {
    const k = String(e.task_id);
    if (!byTask.has(k)) byTask.set(k, []);
    byTask.get(k).push(e);
  }
  const eligible = tasks.filter(t => Number(t.estimated_minutes) > 0 && byTask.has(String(t.id)));
  const usedExecs = eligible.flatMap(t => byTask.get(String(t.id)));
  const estimated = eligible.reduce((s, t) => s + Number(t.estimated_minutes), 0);
  const actual = usedExecs.reduce((s, e) => s + (Number(e.actual_minutes) || 0), 0);
  if (!eligible.length) {
    return { status: 'missing', valueTenths: null, actual: 0, estimated: 0, taskIds: [], executionIds: [] };
  }
  const valueTenths = ratioTenths(actual, estimated);
  const status = valueTenths < OUTLIER_LOW_TENTHS || valueTenths > OUTLIER_HIGH_TENTHS ? 'outlier' : 'ok';
  return {
    status, valueTenths, actual, estimated,
    taskIds: eligible.map(t => t.id),
    executionIds: usedExecs.map(e => e.id),
  };
}

// 주 시작 요일(월요일) 규칙: 그 날짜가 속한 주의 월요일 날짜.
export function weekOf(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const dow = (d.getUTCDay() + 6) % 7;      // 월=0 … 일=6
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

// records: [{record_date, phase, value(문자열|숫자|null), status, actual_minutes, estimated_minutes}]
export function summarize(records) {
  const phase = name => {
    const rs = records.filter(r => r.phase === name);
    const counted = rs.filter(r => r.status === 'ok' && r.value !== null);
    const tenths = counted.map(r => Math.round(Number(r.value) * 10));
    const sum = tenths.reduce((s, x) => s + x, 0);
    const avg = avgTenths(tenths);
    return {
      days: rs.length,
      counted: counted.length,
      excluded: rs.length - counted.length,
      sumTenths: counted.length ? sum : null,
      avgTenths: avg,
      sum: counted.length ? fmtTenths(sum) : '',
      avg: fmtTenths(avg),
      handCalc: counted.length ? `(${counted.map(r => fmtTenths(Math.round(Number(r.value) * 10))).join(' + ')}) ÷ ${counted.length} = ${fmtTenths(avg)}` : '계산할 값 없음',
      actualMinutes: counted.reduce((s, r) => s + Number(r.actual_minutes), 0),
      estimatedMinutes: counted.reduce((s, r) => s + Number(r.estimated_minutes), 0),
    };
  };
  const before = phase('before');
  const after = phase('after');
  const diff = before.avgTenths !== null && after.avgTenths !== null ? after.avgTenths - before.avgTenths : null;
  const gap = t => t === null ? null : Math.abs(t - 1000);
  return {
    unit: '%',
    before, after,
    diffTenths: diff,
    diff: diff === null ? '' : (diff > 0 ? '+' : '') + fmtTenths(diff),
    // 해석 보조: 평균이 100%에서 얼마나 떨어져 있나(작을수록 예측이 정확). 같은 평균 값에서 바로 나온다.
    beforeGap: fmtTenths(gap(before.avgTenths)),
    afterGap: fmtTenths(gap(after.avgTenths)),
  };
}
