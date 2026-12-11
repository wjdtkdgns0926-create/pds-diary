// 모든 API 요청을 처리한다. db는 pg.Pool(또는 같은 query/connect를 가진 객체).
import { SCHEMA_SQL } from './schema.js';
import { computeRetro } from './retro.js';
import * as v from './validate.js';
import * as auth from './auth.js';
import * as obs from './observe.js';

const { HttpError } = v;

export function todayKST(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(now);
}

// 테이블 만들기는 한 번만. 같은 서버 안의 동시 요청은 같은 Promise를 기다리고,
// 서로 다른 서버(서버리스 인스턴스) 사이에서는 DB 잠금(advisory lock)으로 한 번에 하나만 실행한다.
const migrations = new WeakMap();
function ensureSchema(db) {
  if (!migrations.has(db)) {
    const p = tx(db, async c => {
      await c.query('select pg_advisory_xact_lock(726354001)');
      await c.query(SCHEMA_SQL);
    });
    p.catch(() => migrations.delete(db));
    migrations.set(db, p);
  }
  return migrations.get(db);
}

async function tx(db, fn) {
  const c = await db.connect();
  try {
    await c.query('begin');
    const r = await fn(c);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];
const many = async (db, sql, params) => (await db.query(sql, params)).rows;
const notFound = what => new HttpError(404, `${what}을(를) 찾을 수 없습니다`);

// ── 계획 ───────────────────────────────────────────────
function planInput(b) {
  const p = {
    title: v.str(b.title, '계획 이름', { min: 1, max: 200 }),
    period_start: v.date(b.period_start, '시작일'),
    period_end: v.date(b.period_end, '종료일'),
    priority: v.priority(b.priority),
    success_criteria: v.str(b.success_criteria, '성공 기준', { min: 1, max: 1000 }),
    estimated_minutes: v.int(b.estimated_minutes, '예상 시간(분)', { min: 0, max: 100000 }),
  };
  if (p.period_end < p.period_start) throw new HttpError(400, '종료일은 시작일보다 빠를 수 없습니다');
  return p;
}
const PLAN_FIELDS = ['title', 'period_start', 'period_end', 'priority', 'success_criteria', 'estimated_minutes', 'applied_retro_id'];
const snapshotOf = p => Object.fromEntries(PLAN_FIELDS.map(k => [k, p[k] ?? null]));

async function createPlan(db, uid, b) {
  const p = planInput(b);
  const appliedRetro = b.applied_retro_id ? v.id(b.applied_retro_id, '반영할 개선점') : null;
  return tx(db, async c => {
    if (appliedRetro && !(await one(c, 'select id from retros where id=$1 and user_id=$2', [appliedRetro, uid]))) throw notFound('개선점');
    const row = await one(c,
      `insert into plans (title, period_start, period_end, priority, success_criteria, estimated_minutes, applied_retro_id, user_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [p.title, p.period_start, p.period_end, p.priority, p.success_criteria, p.estimated_minutes, appliedRetro, uid]);
    await c.query('insert into plan_revisions (plan_id, version, snapshot) values ($1, 1, $2)', [row.id, snapshotOf(row)]);
    return row;
  });
}

async function updatePlan(db, uid, id, b) {
  const p = planInput(b);
  return tx(db, async c => {
    const cur = await one(c, 'select * from plans where id=$1 and user_id=$2 and deleted_at is null for update', [id, uid]);
    if (!cur) throw notFound('계획');
    // 반영할 개선점: 보내지 않으면 그대로, 빈 값이면 해제, 번호면 그 개선점으로(다른 계획의 회고만 가능)
    let applied = cur.applied_retro_id;
    if (b.applied_retro_id !== undefined) {
      applied = b.applied_retro_id === null || b.applied_retro_id === '' ? null : v.id(b.applied_retro_id, '반영할 개선점');
      if (applied) {
        const rt = await one(c, 'select r.id, r.plan_id from retros r join plans p on p.id=r.plan_id where r.id=$1 and p.user_id=$2 and p.deleted_at is null', [applied, uid]);
        if (!rt) throw notFound('개선점');
        if (String(rt.plan_id) === String(id)) throw new HttpError(400, '자기 계획의 회고는 다음 계획에 반영해 주세요');
      }
    }
    const row = await one(c,
      `update plans set title=$2, period_start=$3, period_end=$4, priority=$5, success_criteria=$6,
         estimated_minutes=$7, applied_retro_id=$8, version=version+1, updated_at=now() where id=$1 returning *`,
      [id, p.title, p.period_start, p.period_end, p.priority, p.success_criteria, p.estimated_minutes, applied]);
    await c.query('insert into plan_revisions (plan_id, version, snapshot) values ($1,$2,$3)', [id, row.version, snapshotOf(row)]);
    return row;
  });
}

async function getPlan(db, uid, id) {
  const plan = await one(db, 'select * from plans where id=$1 and user_id=$2 and deleted_at is null', [id, uid]);
  if (!plan) throw notFound('계획');
  const revisions = await many(db, 'select * from plan_revisions where plan_id=$1 order by version', [id]);
  const appliedRetro = plan.applied_retro_id
    ? await one(db, `select r.id, r.improvement, r.created_at, r.plan_id, p.title as plan_title
                     from retros r join plans p on p.id=r.plan_id where r.id=$1 and p.user_id=$2`, [plan.applied_retro_id, uid])
    : null;
  return { plan, revisions, appliedRetro };
}

// 계획 삭제: 아직 시작하지 않은 계획(시작일 > 오늘)은 바로 삭제.
// 이미 시작했거나 지난 계획은 실제 기록이 사라지는 것을 막기 위해 계획 이름을 정확히 입력해야 삭제된다.
// 삭제는 deleted_at을 채우는 방식이며, 계획에 속한 할 일도 함께 숨긴다(내보내기에는 남음).
async function deletePlan(db, uid, id, b, today) {
  return tx(db, async c => {
    const plan = await one(c, 'select * from plans where id=$1 and user_id=$2 and deleted_at is null for update', [id, uid]);
    if (!plan) throw notFound('계획');
    const started = plan.period_start <= today;
    if (started) {
      const typed = typeof b.confirm_title === 'string' ? b.confirm_title.trim() : '';
      if (typed !== plan.title) {
        throw new HttpError(409, '이미 시작했거나 지난 계획입니다. 삭제하려면 계획 이름을 정확히 입력해 주세요');
      }
    }
    const t = await c.query('update tasks set deleted_at=now(), updated_at=now() where plan_id=$1 and deleted_at is null', [id]);
    await c.query('update plans set deleted_at=now(), updated_at=now() where id=$1', [id]);
    return { deleted: true, id: plan.id, started, hiddenTasks: t.rowCount };
  });
}

// ── 할 일 ──────────────────────────────────────────────
function taskInput(b) {
  return {
    title: v.str(b.title, '할 일', { min: 1, max: 200 }),
    note: v.str(b.note, '메모', { max: 2000 }),
    due_date: v.date(b.due_date, '마감일', { optional: true }),
    priority: v.priority(b.priority),
    tags: v.tags(b.tags),
    estimated_minutes: v.int(b.estimated_minutes, '예상 시간(분)', { min: 0, max: 100000 }),
  };
}

export const SORTS = {
  due_date: { label: '마감일', sql: 'due_date' },
  priority: { label: '우선순위', sql: 'priority' },
  created_at: { label: '등록 순서', sql: 'created_at' },
  estimated_minutes: { label: '예상 시간', sql: 'estimated_minutes' },
  title: { label: '이름', sql: 'title' },
};

async function listTasks(db, uid, planId, q) {
  if (!(await one(db, 'select id from plans where id=$1 and user_id=$2 and deleted_at is null', [planId, uid]))) throw notFound('계획');
  const where = ['plan_id=$1', 'user_id=$2', 'deleted_at is null'];
  const params = [planId, uid];
  if (q.q) { params.push(`%${String(q.q).slice(0, 100)}%`); where.push(`(title ilike $${params.length} or note ilike $${params.length})`); }
  if (q.status === 'open' || q.status === 'done') { params.push(q.status); where.push(`status=$${params.length}`); }
  if (q.tag) { params.push(String(q.tag).slice(0, 30)); where.push(`$${params.length} = any(tags)`); }
  if (q.priority) { params.push(v.priority(q.priority)); where.push(`priority=$${params.length}`); }
  const sortKey = SORTS[q.sort] ? q.sort : 'due_date';
  const dir = q.dir === 'desc' ? 'desc' : 'asc';
  // 정렬 값이 같으면 id(등록 번호) 오름차순으로 순서를 고정한다.
  const order = `${SORTS[sortKey].sql} ${dir} nulls last, id asc`;
  const rows = await many(db, `select * from tasks where ${where.join(' and ')} order by ${order}`, params);
  return {
    sort: { key: sortKey, dir, label: `${SORTS[sortKey].label} ${dir === 'asc' ? '오름차순' : '내림차순'} → 같으면 등록 번호 오름차순` },
    tasks: rows,
  };
}

async function createTask(db, uid, planId, b) {
  const t = taskInput(b);
  if (!(await one(db, 'select id from plans where id=$1 and user_id=$2 and deleted_at is null', [planId, uid]))) throw notFound('계획');
  return one(db,
    `insert into tasks (plan_id, title, note, due_date, priority, tags, estimated_minutes, user_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [planId, t.title, t.note, t.due_date, t.priority, t.tags, t.estimated_minutes, uid]);
}

async function updateTask(db, uid, id, b) {
  const t = taskInput(b);
  const row = await one(db,
    `update tasks set title=$2, note=$3, due_date=$4, priority=$5, tags=$6, estimated_minutes=$7, updated_at=now()
     where id=$1 and user_id=$8 and deleted_at is null returning *`,
    [id, t.title, t.note, t.due_date, t.priority, t.tags, t.estimated_minutes, uid]);
  if (!row) throw notFound('할 일');
  return row;
}

async function deleteTask(db, uid, id) {
  const row = await one(db, 'update tasks set deleted_at=now(), updated_at=now() where id=$1 and user_id=$2 and deleted_at is null returning id', [id, uid]);
  if (!row) throw notFound('할 일');
  return { deleted: true, id: row.id };
}

async function completeTask(db, uid, id, key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) {
    throw new HttpError(400, 'Idempotency-Key 헤더가 필요합니다');
  }
  return tx(db, async c => {
    const task = await one(c, 'select * from tasks where id=$1 and user_id=$2 and deleted_at is null for update', [id, uid]);
    if (!task) throw notFound('할 일');
    const ins = await one(c,
      `insert into task_completions (task_id, idempotency_key) values ($1,$2)
       on conflict do nothing returning *`, [id, key]);
    const completion = ins || await one(c,
      'select * from task_completions where task_id=$1 and cancelled_at is null', [id]);
    if (!completion) {
      // 같은 키가 이미 다른 할 일이나 취소된 완료에 쓰인 경우
      throw new HttpError(409, '이미 사용된 요청 키입니다. 화면을 새로고침해 주세요');
    }
    const updated = await one(c, `update tasks set status='done', updated_at=now() where id=$1 returning *`, [id]);
    return { created: !!ins, completion, task: updated };
  });
}

async function reopenTask(db, uid, id) {
  return tx(db, async c => {
    const task = await one(c, 'select * from tasks where id=$1 and user_id=$2 and deleted_at is null for update', [id, uid]);
    if (!task) throw notFound('할 일');
    await c.query('update task_completions set cancelled_at=now() where task_id=$1 and cancelled_at is null', [id]);
    return one(c, `update tasks set status='open', updated_at=now() where id=$1 returning *`, [id]);
  });
}

// ── 실행 기록 ──────────────────────────────────────────
function executionInput(b) {
  const started = v.timestamp(b.started_at, '시작 시각');
  const ended = v.timestamp(b.ended_at, '종료 시각');
  if (ended < started) throw new HttpError(400, '종료 시각은 시작 시각보다 빠를 수 없습니다');
  const computed = Math.round((Date.parse(ended) - Date.parse(started)) / 60000);
  const actual = b.actual_minutes === undefined || b.actual_minutes === null || b.actual_minutes === ''
    ? computed : v.int(b.actual_minutes, '실제 소요 시간(분)', { min: 0, max: 100000 });
  // 시작과 종료를 같은 시각으로 넣는 실수를 막는다(걸린 시간이 있는데 시작=종료인 경우).
  if (started === ended && actual > 0) throw new HttpError(400, '시작 시각과 종료 시각이 같습니다. 시작 시각을 확인해 주세요');
  return { started, ended, actual,
    blocker: v.str(b.blocker, '막힘 사유', { max: 1000 }),
    note: v.str(b.note, '메모', { max: 2000 }) };
}

async function createExecution(db, uid, taskId, b) {
  const x = executionInput(b);
  if (!(await one(db, 'select id from tasks where id=$1 and user_id=$2 and deleted_at is null', [taskId, uid]))) throw notFound('할 일');
  return one(db,
    `insert into executions (task_id, started_at, ended_at, actual_minutes, blocker, note, user_id)
     values ($1,$2,$3,$4,$5,$6,$7) returning *`,
    [taskId, x.started, x.ended, x.actual, x.blocker, x.note, uid]);
}

// 실행 기록 수정: 고치기 전 값을 execution_revisions에 남기고 고친다(계획·할 일 값은 건드리지 않음).
async function updateExecution(db, uid, id, b) {
  const x = executionInput(b);
  return tx(db, async c => {
    const cur = await one(c, `select e.* from executions e join tasks t on t.id=e.task_id
                              where e.id=$1 and e.user_id=$2 and t.user_id=$2 and e.deleted_at is null and t.deleted_at is null for update of e`, [id, uid]);
    if (!cur) throw notFound('실행 기록');
    await c.query('insert into execution_revisions (execution_id, version, snapshot) values ($1,$2,$3)',
      [id, cur.version, { started_at: cur.started_at, ended_at: cur.ended_at, actual_minutes: cur.actual_minutes, blocker: cur.blocker, note: cur.note }]);
    return one(c, `update executions set started_at=$2, ended_at=$3, actual_minutes=$4, blocker=$5, note=$6, version=version+1
                   where id=$1 returning *`, [id, x.started, x.ended, x.actual, x.blocker, x.note]);
  });
}

// 실행 기록 삭제: 잘못 넣은 중복 기록 정리용. deleted_at만 채워 집계에서 빼고, 내보내기에는 남긴다.
async function deleteExecution(db, uid, id) {
  const row = await one(db, 'update executions set deleted_at=now() where id=$1 and user_id=$2 and deleted_at is null returning id', [id, uid]);
  if (!row) throw notFound('실행 기록');
  return { deleted: true, id: row.id };
}

// ── 회고 ───────────────────────────────────────────────
async function retroFor(db, uid, planId, today) {
  const plan = await one(db, 'select * from plans where id=$1 and user_id=$2 and deleted_at is null', [planId, uid]);
  if (!plan) throw notFound('계획');
  const tasks = await many(db, 'select * from tasks where plan_id=$1 and user_id=$2 order by id', [planId, uid]);
  const executions = await many(db,
    `select e.* from executions e join tasks t on t.id=e.task_id where t.plan_id=$1 and e.user_id=$2 and e.deleted_at is null order by e.started_at, e.id`, [planId, uid]);
  const metrics = computeRetro(tasks, executions, today);
  const retros = await many(db, 'select * from retros where plan_id=$1 and user_id=$2 order by id', [planId, uid]);
  const appliedIn = await many(db,
    'select id, title, applied_retro_id from plans where user_id=$2 and deleted_at is null and applied_retro_id in (select id from retros where plan_id=$1)', [planId, uid]);
  return { plan, today, metrics, tasks: tasks.filter(t => !t.deleted_at), executions, retros, appliedIn };
}

async function createRetro(db, uid, planId, b, today) {
  const improvement = v.str(b.improvement, '개선점', { min: 1, max: 300 });
  const r = await retroFor(db, uid, planId, today);
  return one(db, 'insert into retros (plan_id, improvement, snapshot, user_id) values ($1,$2,$3,$4) returning *',
    [planId, improvement, { today, metrics: r.metrics }, uid]);
}

// ── 달력·날짜별 ────────────────────────────────────────
// 실행 기록의 '날짜'는 시작 시각을 한국 날짜로 바꾼 값이다.
const KST_DATE = `(e.started_at at time zone 'Asia/Seoul')::date`;

async function calendar(db, uid, q) {
  const from = v.date(q.from, '시작일');
  const to = v.date(q.to, '종료일');
  if (to < from || (Date.parse(to) - Date.parse(from)) > 62 * 86400000) throw new HttpError(400, '조회 기간은 62일 이하여야 합니다');
  const tasks = await many(db,
    `select t.*, p.title as plan_title from tasks t join plans p on p.id=t.plan_id
     where t.user_id=$3 and p.user_id=$3 and t.deleted_at is null and p.deleted_at is null and t.due_date between $1 and $2 order by t.due_date, t.priority, t.id`, [from, to, uid]);
  const undated = await many(db,
    `select t.*, p.title as plan_title from tasks t join plans p on p.id=t.plan_id
     where t.user_id=$1 and p.user_id=$1 and t.deleted_at is null and p.deleted_at is null and t.due_date is null order by t.id`, [uid]);
  const execDays = await many(db,
    `select ${KST_DATE}::text as day, count(*)::int as count, sum(e.actual_minutes)::int as minutes
     from executions e join tasks t on t.id=e.task_id
     where e.user_id=$3 and t.user_id=$3 and t.deleted_at is null and e.deleted_at is null and ${KST_DATE} between $1 and $2 group by 1`, [from, to, uid]);
  const dayRetros = await many(db, 'select retro_date::text as retro_date, version from day_retros where user_id=$3 and retro_date between $1 and $2', [from, to, uid]);
  const plans = await many(db, 'select * from plans where user_id=$3 and deleted_at is null and period_start <= $2 and period_end >= $1 order by id', [from, to, uid]);
  return { from, to, tasks, undated, execDays, dayRetros, plans };
}

// 그날 마감인 할 일과 그 실행 기록(관찰 지표 계산에도 같은 조회를 쓴다).
async function dayTasksAndExecs(db, uid, date) {
  const tasks = await many(db,
    `select t.*, p.title as plan_title from tasks t join plans p on p.id=t.plan_id
     where t.user_id=$2 and p.user_id=$2 and t.deleted_at is null and p.deleted_at is null and t.due_date=$1 order by t.priority, t.id`, [date, uid]);
  const ids = tasks.map(t => t.id);
  const executionsOfTasks = ids.length
    ? await many(db, 'select * from executions where task_id = any($1::bigint[]) and user_id=$2 and deleted_at is null order by started_at, id', [ids, uid]) : [];
  return { tasks, executionsOfTasks };
}

async function dayView(db, uid, day, today) {
  const date = v.date(day, '날짜');
  const { tasks, executionsOfTasks } = await dayTasksAndExecs(db, uid, date);
  const executionsThatDay = await many(db,
    `select e.*, t.title as task_title, t.due_date as task_due_date from executions e join tasks t on t.id=e.task_id
     where e.user_id=$2 and t.user_id=$2 and t.deleted_at is null and e.deleted_at is null and ${KST_DATE}=$1 order by e.started_at, e.id`, [date, uid]);
  const metrics = computeRetro(tasks, executionsOfTasks, today);
  const retro = await one(db, 'select * from day_retros where user_id=$2 and retro_date=$1', [date, uid]);
  const plans = await many(db, 'select * from plans where user_id=$2 and deleted_at is null and period_start <= $1 and period_end >= $1 order by id', [date, uid]);
  const allPlans = await many(db, 'select id, title, period_start, period_end from plans where user_id=$1 and deleted_at is null order by id desc', [uid]);
  const improvements = plans.length
    ? await many(db, 'select * from retros where plan_id = any($1::bigint[]) and user_id=$2 order by id', [plans.map(p => p.id), uid]) : [];
  return { date, today, tasks, executionsOfTasks, executionsThatDay, metrics, retro, plans, allPlans, improvements };
}

async function saveDayRetro(db, uid, day, b) {
  const date = v.date(day, '날짜');
  const good = v.str(b.good, '잘된 점', { max: 2000 });
  const bad = v.str(b.bad, '아쉬운 점', { max: 2000 });
  const next_action = v.str(b.next_action, '다음에 바꿀 점', { max: 2000 });
  if (!good && !bad && !next_action) throw new HttpError(400, '회고 내용을 한 칸 이상 적어 주세요');
  return one(db,
    `insert into day_retros (retro_date, good, bad, next_action, user_id) values ($1,$2,$3,$4,$5)
     on conflict (user_id, retro_date) do update set good=excluded.good, bad=excluded.bad, next_action=excluded.next_action,
       version=day_retros.version+1, updated_at=now()
     returning *`, [date, good, bad, next_action, uid]);
}

// ── 5일 관찰 ───────────────────────────────────────────
async function observationView(db, uid, today) {
  const observation = await one(db, 'select * from observations where user_id=$1', [uid]);
  if (!observation) return { observation: null, defaults: { ...obs.DEFAULTS, ...obs.METRIC }, today };
  const ruleChange = await one(db, 'select * from observation_rule_changes where observation_id=$1 and user_id=$2', [observation.id, uid]);
  const records = await many(db,
    `select * from observation_records where observation_id=$1 and user_id=$2 order by record_date`, [observation.id, uid]);
  const revisions = records.length
    ? await many(db, 'select * from observation_record_revisions where record_id = any($1::bigint[]) order by record_id, version', [records.map(r => r.id)]) : [];
  // 오늘 값 미리보기(저장 전 확인용)
  const { tasks, executionsOfTasks } = await dayTasksAndExecs(db, uid, today);
  const preview = obs.computeDay(tasks, executionsOfTasks);
  return {
    observation, ruleChange, today, defaults: { ...obs.DEFAULTS, ...obs.METRIC },
    records: records.map(r => ({ ...r, week: obs.weekOf(r.record_date), value: r.value === null ? null : Number(r.value).toFixed(1) })),
    revisions,
    summary: obs.summarize(records),
    preview: { date: today, ...preview, value: obs.fmtTenths(preview.valueTenths) },
    limits: { maxDays: obs.MAX_DAYS, ruleChangeAfterDays: obs.RULE_CHANGE_AFTER_DAYS },
  };
}

async function createObservation(db, uid, b) {
  const question = v.str(b.question, '질문', { min: 5, max: 300 });
  const plan_rule = v.str(b.plan_rule, '계획 규칙', { min: 5, max: 300 });
  const M = obs.METRIC;
  try {
    return await one(db,
      `insert into observations (user_id, question, metric_name, unit, calc_rule, plan_rule, missing_rule, duplicate_rule, outlier_rule, rounding_rule, week_start)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
      [uid, question, M.metric_name, M.unit, M.calc_rule, plan_rule, M.missing_rule, M.duplicate_rule, M.outlier_rule, M.rounding_rule, M.week_start]);
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, '관찰 설정은 한 번만 정할 수 있습니다(이미 저장됨)');
    throw e;
  }
}

// 하루 기록 저장: 그 날짜의 다이어리 기록으로 서버가 값을 계산한다(값을 손으로 넣지 않음).
async function saveObservationRecord(db, uid, b, today) {
  const date = v.date(b.date || today, '날짜');
  if (date > today) throw new HttpError(400, '아직 오지 않은 날짜는 기록할 수 없습니다');
  const note = v.str(b.note, '메모', { max: 500 });
  return tx(db, async c => {
    const o = await one(c, 'select * from observations where user_id=$1 for update', [uid]);
    if (!o) throw new HttpError(409, '먼저 관찰 설정(질문·지표·계획 규칙)을 저장해 주세요');
    const rc = await one(c, 'select * from observation_rule_changes where observation_id=$1', [o.id]);
    const existing = await one(c, 'select * from observation_records where observation_id=$1 and record_date=$2 for update', [o.id, date]);
    const dates = (await c.query('select record_date::text as d from observation_records where observation_id=$1 order by record_date', [o.id])).rows.map(r => r.d);
    const changeDate = rc ? todayKST(new Date(rc.changed_at)) : null;
    let phase;
    if (existing) {
      phase = existing.phase;                               // 다시 저장해도 구간은 그대로
    } else {
      if (dates.length >= obs.MAX_DAYS) throw new HttpError(409, `기록은 서로 다른 날짜 ${obs.MAX_DAYS}일까지입니다`);
      if (dates.length && date < dates[dates.length - 1]) throw new HttpError(409, '마지막 기록 날짜보다 앞선 날짜는 새로 넣을 수 없습니다');
      if (!rc) {
        if (dates.length >= obs.RULE_CHANGE_AFTER_DAYS) throw new HttpError(409, '3일차 기록 전에 계획 규칙을 먼저 바꿔 주세요');
        phase = 'before';
      } else {
        if (date <= changeDate) throw new HttpError(409, '규칙을 바꾼 날짜보다 뒤의 날짜만 3일차 이후로 기록할 수 있습니다');
        phase = 'after';
      }
    }
    const { tasks, executionsOfTasks } = await dayTasksAndExecs(c, uid, date);
    const d = obs.computeDay(tasks, executionsOfTasks);
    const value = d.valueTenths === null ? null : obs.fmtTenths(d.valueTenths);
    if (existing) {
      await c.query('insert into observation_record_revisions (record_id, version, snapshot) values ($1,$2,$3)', [existing.id, existing.version,
        { value: existing.value, status: existing.status, actual_minutes: existing.actual_minutes, estimated_minutes: existing.estimated_minutes,
          task_ids: existing.task_ids, execution_ids: existing.execution_ids, note: existing.note, updated_at: existing.updated_at }]);
      return one(c, `update observation_records set actual_minutes=$2, estimated_minutes=$3, value=$4, status=$5, task_ids=$6, execution_ids=$7,
                       note=$8, version=version+1, updated_at=now() where id=$1 returning *`,
        [existing.id, d.actual, d.estimated, value, d.status, d.taskIds, d.executionIds, note]);
    }
    return one(c, `insert into observation_records (observation_id, user_id, record_date, phase, actual_minutes, estimated_minutes, value, status, task_ids, execution_ids, note)
                   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
      [o.id, uid, date, phase, d.actual, d.estimated, value, d.status, d.taskIds, d.executionIds, note]);
  });
}

async function changeObservationRule(db, uid, b) {
  const new_rule = v.str(b.new_rule, '바뀐 계획 규칙', { min: 5, max: 300 });
  const reason = v.str(b.reason, '바꾼 이유', { min: 5, max: 500 });
  return tx(db, async c => {
    const o = await one(c, 'select * from observations where user_id=$1 for update', [uid]);
    if (!o) throw new HttpError(409, '먼저 관찰 설정을 저장해 주세요');
    if (await one(c, 'select id from observation_rule_changes where observation_id=$1', [o.id])) throw new HttpError(409, '계획 규칙은 한 번만 바꿀 수 있습니다(이미 바꿈)');
    const n = (await one(c, 'select count(*)::int as n from observation_records where observation_id=$1', [o.id])).n;
    if (n !== obs.RULE_CHANGE_AFTER_DAYS) throw new HttpError(409, `계획 규칙은 ${obs.RULE_CHANGE_AFTER_DAYS}일차 기록을 남긴 뒤, 3일차 기록 전에 바꿀 수 있습니다(지금 ${n}일 기록)`);
    if (new_rule === o.plan_rule) throw new HttpError(400, '바뀐 규칙이 원래 규칙과 같습니다');
    return one(c, `insert into observation_rule_changes (observation_id, user_id, old_rule, new_rule, reason) values ($1,$2,$3,$4,$5) returning *`,
      [o.id, uid, o.plan_rule, new_rule, reason]);
  });
}

// 같은 이름 할 일의 지난번 실제 시간(바뀐 규칙대로 예상 시간을 적을 때 참고).
async function lastActual(db, uid, title) {
  const t = v.str(title, '할 일 이름', { min: 1, max: 200 });
  return one(db,
    `select t.id as task_id, t.title, t.due_date, t.estimated_minutes, sum(e.actual_minutes)::int as actual_minutes, max(e.ended_at) as last_ended_at
     from tasks t join executions e on e.task_id=t.id and e.deleted_at is null
     where t.user_id=$1 and t.deleted_at is null and lower(t.title)=lower($2)
     group by t.id order by max(e.ended_at) desc limit 1`, [uid, t]);
}

// ── 내보내기 ───────────────────────────────────────────
// 내 계정의 자료만 담는다. 비밀번호 해시·세션 값은 넣지 않는다.
async function exportAll(db, user) {
  const uid = user.id;
  const out = { format: 'pds-diary-export', schema: 'contracts/pds-schema-v3.json', exported_at: new Date().toISOString(),
    account: { username: user.username },
    timezone_note: '시각은 UTC(ISO 8601), 날짜는 한국 날짜(YYYY-MM-DD), 시간 단위는 분', data: {} };
  const q = {
    plans: 'select * from plans where user_id=$1 order by id',
    plan_revisions: 'select r.* from plan_revisions r join plans p on p.id=r.plan_id where p.user_id=$1 order by r.id',
    tasks: 'select * from tasks where user_id=$1 order by id',
    task_completions: 'select c.* from task_completions c join tasks t on t.id=c.task_id where t.user_id=$1 order by c.id',
    executions: 'select * from executions where user_id=$1 order by id',
    execution_revisions: 'select r.* from execution_revisions r join executions e on e.id=r.execution_id where e.user_id=$1 order by r.id',
    retros: 'select * from retros where user_id=$1 order by id',
    day_retros: 'select * from day_retros where user_id=$1 order by retro_date',
    observations: 'select * from observations where user_id=$1 order by id',
    observation_rule_changes: 'select * from observation_rule_changes where user_id=$1 order by id',
    observation_records: 'select * from observation_records where user_id=$1 order by record_date',
    observation_record_revisions: 'select r.* from observation_record_revisions r join observation_records o on o.id=r.record_id where o.user_id=$1 order by r.id',
  };
  for (const [t, sql] of Object.entries(q)) out.data[t] = await many(db, sql, [uid]);
  return out;
}

// ── 계정 ───────────────────────────────────────────────
// 6번 과제 때(로그인 없던 시절) 넣은 주인 없는 기록을 정해 둔 계정으로 옮긴다. 한 번 옮기면 null이 없어서 다시 일어나지 않는다.
async function claimLegacy(c, user) {
  if (user.username !== auth.LEGACY_OWNER) return 0;
  let moved = 0;
  for (const t of ['plans', 'tasks', 'executions', 'retros', 'day_retros']) {
    moved += (await c.query(`update ${t} set user_id=$1 where user_id is null`, [user.id])).rowCount;
  }
  return moved;
}

async function signup(db, b, secure) {
  const username = auth.usernameOf(b.username);
  const password = auth.newPasswordOf(b.password, username);
  const hash = await auth.hashPassword(password);
  return tx(db, async c => {
    let user;
    try {
      user = await one(c, 'insert into users (username, password_hash) values ($1,$2) returning id, username, created_at', [username, hash]);
    } catch (e) {
      if (e.code === '23505') throw new HttpError(409, '이미 사용 중인 아이디입니다');
      throw e;
    }
    const moved = await claimLegacy(c, user);
    const s = await auth.createSession(c, user.id);
    return { status: 201, body: { ok: true, user, session: { created_at: s.created_at, expires_at: s.expires_at }, movedLegacyRows: moved },
      headers: { 'Set-Cookie': auth.sessionCookie(s.token, { secure }) } };
  });
}

async function login(db, b, secure) {
  const key = typeof b.username === 'string' ? b.username.trim().toLowerCase().slice(0, 60) : '';
  if (!key || typeof b.password !== 'string' || !b.password) throw new HttpError(400, '아이디와 비밀번호를 입력해 주세요');
  if (await auth.tooManyFails(db, key)) {
    throw new HttpError(429, `로그인 실패가 많아 ${auth.LOGIN_WINDOW_MIN}분 동안 막아 두었습니다. 잠시 뒤 다시 시도해 주세요`);
  }
  const user = await one(db, 'select * from users where username=$1', [key]);
  const ok = await auth.checkPassword(b.password, user ? user.password_hash : null);   // 아이디가 없어도 비교는 똑같이 한다
  await auth.recordAttempt(db, key, !!(user && ok));
  if (!user || !ok) throw new HttpError(401, auth.LOGIN_FAIL_MESSAGE);
  return tx(db, async c => {
    await claimLegacy(c, user);
    const s = await auth.createSession(c, user.id);
    return { status: 200, body: { ok: true, user: { id: user.id, username: user.username }, session: { created_at: s.created_at, expires_at: s.expires_at } },
      headers: { 'Set-Cookie': auth.sessionCookie(s.token, { secure }) } };
  });
}

async function changePassword(db, user, b, secure) {
  const cur = await one(db, 'select * from users where id=$1', [user.id]);
  if (!(await auth.checkPassword(b.current_password, cur.password_hash))) throw new HttpError(400, '지금 비밀번호가 맞지 않습니다');
  const pw = auth.newPasswordOf(b.new_password, cur.username);
  if (await auth.checkPassword(pw, cur.password_hash)) throw new HttpError(400, '새 비밀번호가 지금 비밀번호와 같습니다');
  const hash = await auth.hashPassword(pw);
  return tx(db, async c => {
    await c.query('update users set password_hash=$2, password_changed_at=now() where id=$1', [user.id, hash]);
    // 이 계정의 모든 세션(지금 쓰는 것 포함)을 끊고, 지금 브라우저에만 새 세션을 준다.
    const r = await c.query(`update sessions set revoked_at=now(), revoked_reason='password_changed' where user_id=$1 and revoked_at is null`, [user.id]);
    const s = await auth.createSession(c, user.id);
    return { status: 200, body: { ok: true, revokedSessions: r.rowCount, session: { created_at: s.created_at, expires_at: s.expires_at } },
      headers: { 'Set-Cookie': auth.sessionCookie(s.token, { secure }) } };
  });
}

// 계정 삭제: 비밀번호와 아이디를 다시 받은 뒤, 이 계정의 기록을 모두 지우고(되살릴 수 없음) 계정도 지운다.
async function deleteAccount(db, user, b, secure) {
  const cur = await one(db, 'select * from users where id=$1', [user.id]);
  if (typeof b.confirm_username !== 'string' || b.confirm_username.trim().toLowerCase() !== cur.username) {
    throw new HttpError(400, '확인을 위해 아이디를 정확히 입력해 주세요');
  }
  if (!(await auth.checkPassword(b.password, cur.password_hash))) throw new HttpError(400, '비밀번호가 맞지 않습니다');
  return tx(db, async c => {
    const uid = user.id;
    const del = {};
    const run = async (name, sql) => { del[name] = (await c.query(sql, [uid])).rowCount; };
    await run('observations', 'delete from observations where user_id=$1');          // 기록·규칙 변경·이력은 함께 지워짐(cascade)
    await run('task_completions', 'delete from task_completions where task_id in (select id from tasks where user_id=$1)');
    await run('execution_revisions', 'delete from execution_revisions where execution_id in (select id from executions where user_id=$1)');
    await run('executions', 'delete from executions where user_id=$1 or task_id in (select id from tasks where user_id=$1)');
    await c.query('update plans set applied_retro_id=null where user_id=$1', [uid]);
    await run('retros', 'delete from retros where user_id=$1 or plan_id in (select id from plans where user_id=$1)');
    await run('tasks', 'delete from tasks where user_id=$1');
    await run('plan_revisions', 'delete from plan_revisions where plan_id in (select id from plans where user_id=$1)');
    await run('plans', 'delete from plans where user_id=$1');
    await run('day_retros', 'delete from day_retros where user_id=$1');
    await c.query('delete from login_attempts where username_key=$1', [cur.username]);
    await run('users', 'delete from users where id=$1');                                // 세션은 함께 지워짐(cascade)
    return { status: 200, body: { ok: true, deleted: del }, headers: { 'Set-Cookie': auth.clearCookie({ secure }) } };
  });
}

// ── 라우터 ─────────────────────────────────────────────
// 다른 사이트에서 보낸 쓰기 요청을 막는다(쿠키 SameSite=Lax와 함께 이중으로).
function checkWriteRequest(m, headers) {
  if (m === 'GET' || m === 'HEAD') return;
  const ct = String(headers['content-type'] || '');
  if (!ct.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'JSON 요청만 받습니다');
  const origin = headers.origin;
  if (origin) {
    let host;
    try { host = new URL(origin).host; } catch { host = ''; }
    if (host !== headers.host) throw new HttpError(403, '다른 사이트에서 보낸 요청은 받지 않습니다');
  }
}

export async function handle(db, { method, path, query = {}, body = {}, headers = {} }, { today = todayKST(), secure = true } = {}) {
  await ensureSchema(db);
  const seg = path.replace(/^\/?api\/?/, '').split('/').filter(Boolean);
  const m = method.toUpperCase();
  const b = body && typeof body === 'object' ? body : {};
  const r = (status, data, extra) => ({ status, body: data, headers: extra });

  if (seg[0] === 'health' && m === 'GET') {
    const x = await one(db, 'select now() as now');
    return r(200, { ok: true, db: 'connected', serverTime: x.now, today, version: (process.env.VERCEL_GIT_COMMIT_SHA || 'local').slice(0, 7) });
  }
  checkWriteRequest(m, headers);

  // 로그인 없이 쓸 수 있는 것: 가입·로그인·로그아웃·내 상태 확인
  if (seg[0] === 'auth') {
    if (seg[1] === 'signup' && m === 'POST') return signup(db, b, secure);
    if (seg[1] === 'login' && m === 'POST') return login(db, b, secure);
    if (seg[1] === 'logout' && m === 'POST') {
      const token = auth.parseCookies(headers.cookie)[auth.COOKIE_NAME];
      let revoked = 0;
      if (token && token.length <= 100) {
        revoked = (await db.query(`update sessions set revoked_at=now(), revoked_reason='logout' where id=$1 and revoked_at is null`, [auth.hashToken(token)])).rowCount;
      }
      return r(200, { ok: true, revoked }, { 'Set-Cookie': auth.clearCookie({ secure }) });
    }
    if (seg[1] === 'me' && m === 'GET') {
      const me = await auth.userFromRequest(db, headers);
      if (!me) throw new HttpError(401, '로그인이 필요합니다');
      return r(200, { ok: true, user: { id: me.id, username: me.username },
        session: { created_at: me.session_created_at, expires_at: me.session_expires_at, valid_days: auth.SESSION_DAYS } });
    }
  }

  // 여기부터는 로그인한 사람만. 요청 주소·헤더·본문에 다른 사람 번호를 적어도 쓰지 않고, 쿠키로 찾은 사람(uid)만 쓴다.
  const user = await auth.userFromRequest(db, headers);
  if (!user) throw new HttpError(401, '로그인이 필요합니다');
  const uid = user.id;

  if (seg[0] === 'auth' && seg[1] === 'password' && m === 'POST') return changePassword(db, user, b, secure);
  if (seg[0] === 'account' && seg[1] === 'delete' && m === 'POST') return deleteAccount(db, user, b, secure);

  if (seg[0] === 'plans') {
    if (seg.length === 1 && m === 'GET') {
      return r(200, await many(db, `
        select p.*, count(t.id) filter (where t.deleted_at is null)::int as task_count,
               count(t.id) filter (where t.deleted_at is null and t.status='done')::int as done_count
        from plans p left join tasks t on t.plan_id=p.id and t.user_id=p.user_id
        where p.user_id=$1 and p.deleted_at is null group by p.id order by p.id desc`, [uid]));
    }
    if (seg.length === 1 && m === 'POST') return r(201, await createPlan(db, uid, b));
    const pid = v.id(seg[1], '계획 번호');
    if (seg.length === 2 && m === 'GET') return r(200, await getPlan(db, uid, pid));
    if (seg.length === 2 && m === 'PUT') return r(200, await updatePlan(db, uid, pid, b));
    if (seg.length === 2 && m === 'DELETE') return r(200, await deletePlan(db, uid, pid, b, today));
    if (seg[2] === 'tasks' && seg.length === 3 && m === 'GET') return r(200, await listTasks(db, uid, pid, query));
    if (seg[2] === 'tasks' && seg.length === 3 && m === 'POST') return r(201, await createTask(db, uid, pid, b));
    if (seg[2] === 'retro' && seg.length === 3 && m === 'GET') return r(200, await retroFor(db, uid, pid, today));
    if (seg[2] === 'retros' && seg.length === 3 && m === 'POST') return r(201, await createRetro(db, uid, pid, b, today));
  }
  if (seg[0] === 'tasks' && seg[1] === 'last-actual' && m === 'GET') {
    return r(200, { last: (await lastActual(db, uid, query.title)) || null });
  }
  if (seg[0] === 'tasks' && seg[1]) {
    const tid = v.id(seg[1], '할 일 번호');
    if (seg.length === 2 && m === 'GET') {
      const t = await one(db, 'select * from tasks where id=$1 and user_id=$2 and deleted_at is null', [tid, uid]);
      if (!t) throw notFound('할 일');
      return r(200, t);
    }
    if (seg.length === 2 && m === 'PUT') return r(200, await updateTask(db, uid, tid, b));
    if (seg.length === 2 && m === 'DELETE') return r(200, await deleteTask(db, uid, tid));
    if (seg[2] === 'complete' && m === 'POST') {
      const res = await completeTask(db, uid, tid, headers['idempotency-key']);
      return r(res.created ? 201 : 200, res);
    }
    if (seg[2] === 'reopen' && m === 'POST') return r(200, await reopenTask(db, uid, tid));
    if (seg[2] === 'executions' && m === 'GET') {
      if (!(await one(db, 'select id from tasks where id=$1 and user_id=$2 and deleted_at is null', [tid, uid]))) throw notFound('할 일');
      return r(200, await many(db, 'select * from executions where task_id=$1 and user_id=$2 and deleted_at is null order by started_at, id', [tid, uid]));
    }
    if (seg[2] === 'executions' && m === 'POST') return r(201, await createExecution(db, uid, tid, b));
  }
  if (seg[0] === 'executions' && seg[1]) {
    const eid = v.id(seg[1], '실행 기록 번호');
    if (seg.length === 2 && m === 'PUT') return r(200, await updateExecution(db, uid, eid, b));
    if (seg.length === 2 && m === 'DELETE') return r(200, await deleteExecution(db, uid, eid));
    if (seg[2] === 'revisions' && m === 'GET') {
      if (!(await one(db, 'select id from executions where id=$1 and user_id=$2', [eid, uid]))) throw notFound('실행 기록');
      return r(200, await many(db, 'select * from execution_revisions where execution_id=$1 order by version', [eid]));
    }
  }
  if (seg[0] === 'retros' && seg.length === 1 && m === 'GET') {
    return r(200, await many(db, `select r.id, r.plan_id, r.improvement, r.created_at, p.title as plan_title,
      (select count(*)::int from plans x where x.applied_retro_id=r.id and x.user_id=$1 and x.deleted_at is null) as applied_count
      from retros r join plans p on p.id=r.plan_id where r.user_id=$1 and p.user_id=$1 and p.deleted_at is null order by r.id desc`, [uid]));
  }
  if (seg[0] === 'calendar' && seg.length === 1 && m === 'GET') return r(200, await calendar(db, uid, query));
  if (seg[0] === 'days' && seg[1]) {
    if (seg.length === 2 && m === 'GET') return r(200, await dayView(db, uid, seg[1], today));
    if (seg[2] === 'retro' && m === 'PUT') return r(200, await saveDayRetro(db, uid, seg[1], b));
  }
  if (seg[0] === 'observation') {
    if (seg.length === 1 && m === 'GET') return r(200, await observationView(db, uid, today));
    if (seg.length === 1 && m === 'POST') return r(201, await createObservation(db, uid, b));
    if (seg[1] === 'records' && m === 'POST') return r(200, await saveObservationRecord(db, uid, b, today));
    if (seg[1] === 'rule-change' && m === 'POST') return r(201, await changeObservationRule(db, uid, b));
  }
  if (seg[0] === 'export' && m === 'GET') {
    const data = await exportAll(db, user);
    return r(200, data, { 'Content-Disposition': `attachment; filename="pds-diary-export-${today}.json"` });
  }
  throw new HttpError(404, '없는 주소입니다');
}
