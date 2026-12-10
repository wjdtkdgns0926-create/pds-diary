// 모든 API 요청을 처리한다. db는 pg.Pool(또는 같은 query/connect를 가진 객체).
import { SCHEMA_SQL } from './schema.js';
import { computeRetro } from './retro.js';
import * as v from './validate.js';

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

async function createPlan(db, b) {
  const p = planInput(b);
  const appliedRetro = b.applied_retro_id ? v.id(b.applied_retro_id, '반영할 개선점') : null;
  return tx(db, async c => {
    if (appliedRetro && !(await one(c, 'select id from retros where id=$1', [appliedRetro]))) throw notFound('개선점');
    const row = await one(c,
      `insert into plans (title, period_start, period_end, priority, success_criteria, estimated_minutes, applied_retro_id)
       values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [p.title, p.period_start, p.period_end, p.priority, p.success_criteria, p.estimated_minutes, appliedRetro]);
    await c.query('insert into plan_revisions (plan_id, version, snapshot) values ($1, 1, $2)', [row.id, snapshotOf(row)]);
    return row;
  });
}

async function updatePlan(db, id, b) {
  const p = planInput(b);
  return tx(db, async c => {
    const cur = await one(c, 'select * from plans where id=$1 and deleted_at is null for update', [id]);
    if (!cur) throw notFound('계획');
    // 반영할 개선점: 보내지 않으면 그대로, 빈 값이면 해제, 번호면 그 개선점으로(다른 계획의 회고만 가능)
    let applied = cur.applied_retro_id;
    if (b.applied_retro_id !== undefined) {
      applied = b.applied_retro_id === null || b.applied_retro_id === '' ? null : v.id(b.applied_retro_id, '반영할 개선점');
      if (applied) {
        const rt = await one(c, 'select r.id, r.plan_id from retros r join plans p on p.id=r.plan_id where r.id=$1 and p.deleted_at is null', [applied]);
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

async function getPlan(db, id) {
  const plan = await one(db, 'select * from plans where id=$1 and deleted_at is null', [id]);
  if (!plan) throw notFound('계획');
  const revisions = await many(db, 'select * from plan_revisions where plan_id=$1 order by version', [id]);
  const appliedRetro = plan.applied_retro_id
    ? await one(db, `select r.id, r.improvement, r.created_at, r.plan_id, p.title as plan_title
                     from retros r join plans p on p.id=r.plan_id where r.id=$1`, [plan.applied_retro_id])
    : null;
  return { plan, revisions, appliedRetro };
}

// 계획 삭제: 아직 시작하지 않은 계획(시작일 > 오늘)은 바로 삭제.
// 이미 시작했거나 지난 계획은 실제 기록이 사라지는 것을 막기 위해 계획 이름을 정확히 입력해야 삭제된다.
// 삭제는 deleted_at을 채우는 방식이며, 계획에 속한 할 일도 함께 숨긴다(내보내기에는 남음).
async function deletePlan(db, id, b, today) {
  return tx(db, async c => {
    const plan = await one(c, 'select * from plans where id=$1 and deleted_at is null for update', [id]);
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

async function listTasks(db, planId, q) {
  if (!(await one(db, 'select id from plans where id=$1 and deleted_at is null', [planId]))) throw notFound('계획');
  const where = ['plan_id=$1', 'deleted_at is null'];
  const params = [planId];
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

async function createTask(db, planId, b) {
  const t = taskInput(b);
  if (!(await one(db, 'select id from plans where id=$1 and deleted_at is null', [planId]))) throw notFound('계획');
  return one(db,
    `insert into tasks (plan_id, title, note, due_date, priority, tags, estimated_minutes)
     values ($1,$2,$3,$4,$5,$6,$7) returning *`,
    [planId, t.title, t.note, t.due_date, t.priority, t.tags, t.estimated_minutes]);
}

async function updateTask(db, id, b) {
  const t = taskInput(b);
  const row = await one(db,
    `update tasks set title=$2, note=$3, due_date=$4, priority=$5, tags=$6, estimated_minutes=$7, updated_at=now()
     where id=$1 and deleted_at is null returning *`,
    [id, t.title, t.note, t.due_date, t.priority, t.tags, t.estimated_minutes]);
  if (!row) throw notFound('할 일');
  return row;
}

async function deleteTask(db, id) {
  const row = await one(db, 'update tasks set deleted_at=now(), updated_at=now() where id=$1 and deleted_at is null returning id', [id]);
  if (!row) throw notFound('할 일');
  return { deleted: true, id: row.id };
}

async function completeTask(db, id, key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) {
    throw new HttpError(400, 'Idempotency-Key 헤더가 필요합니다');
  }
  return tx(db, async c => {
    const task = await one(c, 'select * from tasks where id=$1 and deleted_at is null for update', [id]);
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

async function reopenTask(db, id) {
  return tx(db, async c => {
    const task = await one(c, 'select * from tasks where id=$1 and deleted_at is null for update', [id]);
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

async function createExecution(db, taskId, b) {
  const x = executionInput(b);
  if (!(await one(db, 'select id from tasks where id=$1 and deleted_at is null', [taskId]))) throw notFound('할 일');
  return one(db,
    `insert into executions (task_id, started_at, ended_at, actual_minutes, blocker, note)
     values ($1,$2,$3,$4,$5,$6) returning *`,
    [taskId, x.started, x.ended, x.actual, x.blocker, x.note]);
}

// 실행 기록 수정: 고치기 전 값을 execution_revisions에 남기고 고친다(계획·할 일 값은 건드리지 않음).
async function updateExecution(db, id, b) {
  const x = executionInput(b);
  return tx(db, async c => {
    const cur = await one(c, `select e.* from executions e join tasks t on t.id=e.task_id
                              where e.id=$1 and e.deleted_at is null and t.deleted_at is null for update of e`, [id]);
    if (!cur) throw notFound('실행 기록');
    await c.query('insert into execution_revisions (execution_id, version, snapshot) values ($1,$2,$3)',
      [id, cur.version, { started_at: cur.started_at, ended_at: cur.ended_at, actual_minutes: cur.actual_minutes, blocker: cur.blocker, note: cur.note }]);
    return one(c, `update executions set started_at=$2, ended_at=$3, actual_minutes=$4, blocker=$5, note=$6, version=version+1
                   where id=$1 returning *`, [id, x.started, x.ended, x.actual, x.blocker, x.note]);
  });
}

// 실행 기록 삭제: 잘못 넣은 중복 기록 정리용. deleted_at만 채워 집계에서 빼고, 내보내기에는 남긴다.
async function deleteExecution(db, id) {
  const row = await one(db, 'update executions set deleted_at=now() where id=$1 and deleted_at is null returning id', [id]);
  if (!row) throw notFound('실행 기록');
  return { deleted: true, id: row.id };
}

// ── 회고 ───────────────────────────────────────────────
async function retroFor(db, planId, today) {
  const plan = await one(db, 'select * from plans where id=$1 and deleted_at is null', [planId]);
  if (!plan) throw notFound('계획');
  const tasks = await many(db, 'select * from tasks where plan_id=$1 order by id', [planId]);
  const executions = await many(db,
    `select e.* from executions e join tasks t on t.id=e.task_id where t.plan_id=$1 and e.deleted_at is null order by e.started_at, e.id`, [planId]);
  const metrics = computeRetro(tasks, executions, today);
  const retros = await many(db, 'select * from retros where plan_id=$1 order by id', [planId]);
  const appliedIn = await many(db,
    'select id, title, applied_retro_id from plans where deleted_at is null and applied_retro_id in (select id from retros where plan_id=$1)', [planId]);
  return { plan, today, metrics, tasks: tasks.filter(t => !t.deleted_at), executions, retros, appliedIn };
}

async function createRetro(db, planId, b, today) {
  const improvement = v.str(b.improvement, '개선점', { min: 1, max: 300 });
  const r = await retroFor(db, planId, today);
  return one(db, 'insert into retros (plan_id, improvement, snapshot) values ($1,$2,$3) returning *',
    [planId, improvement, { today, metrics: r.metrics }]);
}

// ── 달력·날짜별 ────────────────────────────────────────
// 실행 기록의 '날짜'는 시작 시각을 한국 날짜로 바꾼 값이다.
const KST_DATE = `(e.started_at at time zone 'Asia/Seoul')::date`;

async function calendar(db, q) {
  const from = v.date(q.from, '시작일');
  const to = v.date(q.to, '종료일');
  if (to < from || (Date.parse(to) - Date.parse(from)) > 62 * 86400000) throw new HttpError(400, '조회 기간은 62일 이하여야 합니다');
  const tasks = await many(db,
    `select t.*, p.title as plan_title from tasks t join plans p on p.id=t.plan_id
     where t.deleted_at is null and p.deleted_at is null and t.due_date between $1 and $2 order by t.due_date, t.priority, t.id`, [from, to]);
  const undated = await many(db,
    `select t.*, p.title as plan_title from tasks t join plans p on p.id=t.plan_id
     where t.deleted_at is null and p.deleted_at is null and t.due_date is null order by t.id`);
  const execDays = await many(db,
    `select ${KST_DATE}::text as day, count(*)::int as count, sum(e.actual_minutes)::int as minutes
     from executions e join tasks t on t.id=e.task_id
     where t.deleted_at is null and e.deleted_at is null and ${KST_DATE} between $1 and $2 group by 1`, [from, to]);
  const dayRetros = await many(db, 'select retro_date::text as retro_date, version from day_retros where retro_date between $1 and $2', [from, to]);
  const plans = await many(db, 'select * from plans where deleted_at is null and period_start <= $2 and period_end >= $1 order by id', [from, to]);
  return { from, to, tasks, undated, execDays, dayRetros, plans };
}

async function dayView(db, day, today) {
  const date = v.date(day, '날짜');
  const tasks = await many(db,
    `select t.*, p.title as plan_title from tasks t join plans p on p.id=t.plan_id
     where t.deleted_at is null and p.deleted_at is null and t.due_date=$1 order by t.priority, t.id`, [date]);
  const ids = tasks.map(t => t.id);
  const executionsOfTasks = ids.length
    ? await many(db, 'select * from executions where task_id = any($1::bigint[]) and deleted_at is null order by started_at, id', [ids]) : [];
  const executionsThatDay = await many(db,
    `select e.*, t.title as task_title, t.due_date as task_due_date from executions e join tasks t on t.id=e.task_id
     where t.deleted_at is null and e.deleted_at is null and ${KST_DATE}=$1 order by e.started_at, e.id`, [date]);
  const metrics = computeRetro(tasks, executionsOfTasks, today);
  const retro = await one(db, 'select * from day_retros where retro_date=$1', [date]);
  const plans = await many(db, 'select * from plans where deleted_at is null and period_start <= $1 and period_end >= $1 order by id', [date]);
  const allPlans = await many(db, 'select id, title, period_start, period_end from plans where deleted_at is null order by id desc');
  const improvements = plans.length
    ? await many(db, 'select * from retros where plan_id = any($1::bigint[]) order by id', [plans.map(p => p.id)]) : [];
  return { date, today, tasks, executionsOfTasks, executionsThatDay, metrics, retro, plans, allPlans, improvements };
}

async function saveDayRetro(db, day, b) {
  const date = v.date(day, '날짜');
  const good = v.str(b.good, '잘된 점', { max: 2000 });
  const bad = v.str(b.bad, '아쉬운 점', { max: 2000 });
  const next_action = v.str(b.next_action, '다음에 바꿀 점', { max: 2000 });
  if (!good && !bad && !next_action) throw new HttpError(400, '회고 내용을 한 칸 이상 적어 주세요');
  return one(db,
    `insert into day_retros (retro_date, good, bad, next_action) values ($1,$2,$3,$4)
     on conflict (retro_date) do update set good=excluded.good, bad=excluded.bad, next_action=excluded.next_action,
       version=day_retros.version+1, updated_at=now()
     returning *`, [date, good, bad, next_action]);
}

// ── 내보내기 ───────────────────────────────────────────
async function exportAll(db) {
  const tables = ['plans', 'plan_revisions', 'tasks', 'task_completions', 'executions', 'execution_revisions', 'retros', 'day_retros'];
  const out = { format: 'pds-diary-export', schema: 'contracts/pds-schema-v2.json', exported_at: new Date().toISOString(),
    timezone_note: '시각은 UTC(ISO 8601), 날짜는 한국 날짜(YYYY-MM-DD), 시간 단위는 분', data: {} };
  for (const t of tables) out.data[t] = await many(db, `select * from ${t} order by ${t === 'day_retros' ? 'retro_date' : 'id'}`);
  return out;
}

// ── 라우터 ─────────────────────────────────────────────
export async function handle(db, { method, path, query = {}, body = {}, headers = {} }, { today = todayKST() } = {}) {
  await ensureSchema(db);
  const seg = path.replace(/^\/?api\/?/, '').split('/').filter(Boolean);
  const m = method.toUpperCase();
  const b = body && typeof body === 'object' ? body : {};
  const r = (status, data, extra) => ({ status, body: data, headers: extra });

  if (seg[0] === 'health' && m === 'GET') {
    const x = await one(db, 'select now() as now');
    return r(200, { ok: true, db: 'connected', serverTime: x.now, today, version: (process.env.VERCEL_GIT_COMMIT_SHA || 'local').slice(0, 7) });
  }
  if (seg[0] === 'plans') {
    if (seg.length === 1 && m === 'GET') {
      return r(200, await many(db, `
        select p.*, count(t.id) filter (where t.deleted_at is null)::int as task_count,
               count(t.id) filter (where t.deleted_at is null and t.status='done')::int as done_count
        from plans p left join tasks t on t.plan_id=p.id where p.deleted_at is null group by p.id order by p.id desc`));
    }
    if (seg.length === 1 && m === 'POST') return r(201, await createPlan(db, b));
    const pid = v.id(seg[1], '계획 번호');
    if (seg.length === 2 && m === 'GET') return r(200, await getPlan(db, pid));
    if (seg.length === 2 && m === 'PUT') return r(200, await updatePlan(db, pid, b));
    if (seg.length === 2 && m === 'DELETE') return r(200, await deletePlan(db, pid, b, today));
    if (seg[2] === 'tasks' && seg.length === 3 && m === 'GET') return r(200, await listTasks(db, pid, query));
    if (seg[2] === 'tasks' && seg.length === 3 && m === 'POST') return r(201, await createTask(db, pid, b));
    if (seg[2] === 'retro' && seg.length === 3 && m === 'GET') return r(200, await retroFor(db, pid, today));
    if (seg[2] === 'retros' && seg.length === 3 && m === 'POST') return r(201, await createRetro(db, pid, b, today));
  }
  if (seg[0] === 'tasks' && seg[1]) {
    const tid = v.id(seg[1], '할 일 번호');
    if (seg.length === 2 && m === 'GET') {
      const t = await one(db, 'select * from tasks where id=$1 and deleted_at is null', [tid]);
      if (!t) throw notFound('할 일');
      return r(200, t);
    }
    if (seg.length === 2 && m === 'PUT') return r(200, await updateTask(db, tid, b));
    if (seg.length === 2 && m === 'DELETE') return r(200, await deleteTask(db, tid));
    if (seg[2] === 'complete' && m === 'POST') {
      const res = await completeTask(db, tid, headers['idempotency-key']);
      return r(res.created ? 201 : 200, res);
    }
    if (seg[2] === 'reopen' && m === 'POST') return r(200, await reopenTask(db, tid));
    if (seg[2] === 'executions' && m === 'GET') {
      return r(200, await many(db, 'select * from executions where task_id=$1 and deleted_at is null order by started_at, id', [tid]));
    }
    if (seg[2] === 'executions' && m === 'POST') return r(201, await createExecution(db, tid, b));
  }
  if (seg[0] === 'executions' && seg[1]) {
    const eid = v.id(seg[1], '실행 기록 번호');
    if (seg.length === 2 && m === 'PUT') return r(200, await updateExecution(db, eid, b));
    if (seg.length === 2 && m === 'DELETE') return r(200, await deleteExecution(db, eid));
    if (seg[2] === 'revisions' && m === 'GET') {
      return r(200, await many(db, 'select * from execution_revisions where execution_id=$1 order by version', [eid]));
    }
  }
  if (seg[0] === 'retros' && seg.length === 1 && m === 'GET') {
    return r(200, await many(db, `select r.id, r.plan_id, r.improvement, r.created_at, p.title as plan_title,
      (select count(*)::int from plans x where x.applied_retro_id=r.id and x.deleted_at is null) as applied_count
      from retros r join plans p on p.id=r.plan_id where p.deleted_at is null order by r.id desc`));
  }
  if (seg[0] === 'calendar' && seg.length === 1 && m === 'GET') return r(200, await calendar(db, query));
  if (seg[0] === 'days' && seg[1]) {
    if (seg.length === 2 && m === 'GET') return r(200, await dayView(db, seg[1], today));
    if (seg[2] === 'retro' && m === 'PUT') return r(200, await saveDayRetro(db, seg[1], b));
  }
  if (seg[0] === 'export' && m === 'GET') {
    const data = await exportAll(db);
    return r(200, data, { 'Content-Disposition': `attachment; filename="pds-diary-export-${today}.json"` });
  }
  throw new HttpError(404, '없는 주소입니다');
}
