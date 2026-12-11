// 과제 7: 가입·로그인·세션·계정별 접근 제어·5일 관찰·계정 삭제 검사.
// 예: TEST_DATABASE_URL=postgres://pds:pds@localhost/pds_test npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import '../lib/db.js';
import { handle } from '../lib/app.js';
import { TABLES } from './tables.mjs';

const URL_ = process.env.TEST_DATABASE_URL;
const skip = !URL_ && 'TEST_DATABASE_URL 없음';
let db;
const H = (cookie, extra = {}) => ({ 'content-type': 'application/json', host: 'localhost', ...(cookie ? { cookie } : {}), ...extra });
const req = (method, path, { body = {}, cookie, headers, query = {}, today = '2026-12-11' } = {}) =>
  handle(db, { method, path, body, query, headers: { ...H(cookie), ...(headers || {}) } }, { today, secure: false });
const fails = async (p, status) => { await assert.rejects(p, e => { assert.equal(e.status, status, e.message); return true; }); };
const errOf = async p => { try { await p; } catch (e) { return e; } throw new Error('거절되지 않음'); };
const cookieOf = res => res.headers['Set-Cookie'].split(';')[0];

const users = {};
before(async () => {
  if (skip) return;
  db = new pg.Pool({ connectionString: URL_ });
  await db.query(`drop table if exists ${TABLES} cascade`);
});
after(async () => { if (db) await db.end(); });

test('C94·C95 가입하면 바로 로그인 상태, 쿠키는 HttpOnly·SameSite', { skip }, async () => {
  const a = await req('POST', '/api/auth/signup', { body: { username: 'Alice_1', password: 'same-password-1' } });
  assert.equal(a.status, 201);
  assert.equal(a.body.user.username, 'alice_1');            // 소문자로 저장
  const sc = a.headers['Set-Cookie'];
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Lax/); assert.match(sc, /Max-Age=604800/);
  users.a = cookieOf(a);
  const b = await req('POST', '/api/auth/signup', { body: { username: 'bob_2', password: 'same-password-1' } });
  users.b = cookieOf(b);
  const me = await req('GET', '/api/auth/me', { cookie: users.a });
  assert.equal(me.body.user.username, 'alice_1');
});

test('C98 같은 아이디(대소문자만 달라도)로 두 번 가입되지 않는다', { skip }, async () => {
  const e = await errOf(req('POST', '/api/auth/signup', { body: { username: 'ALICE_1', password: 'another-pass-9' } }));
  assert.equal(e.status, 409);
  assert.equal(e.message, '이미 사용 중인 아이디입니다');
  const n = (await db.query(`select count(*)::int n from users where username='alice_1'`)).rows[0].n;
  assert.equal(n, 1);
  await fails(req('POST', '/api/auth/signup', { body: { username: 'ab', password: 'long-enough-1' } }), 400);
  await fails(req('POST', '/api/auth/signup', { body: { username: 'carol', password: 'short' } }), 400);
});

test('C103·C104 저장된 비밀번호는 bcrypt 해시, 같은 비밀번호여도 계정마다 다르다', { skip }, async () => {
  const rows = (await db.query(`select username, password_hash from users where username in ('alice_1','bob_2') order by username`)).rows;
  for (const r of rows) {
    assert.match(r.password_hash, /^\$2b\$12\$.{53}$/);
    assert.ok(!r.password_hash.includes('same-password-1'));
  }
  assert.notEqual(rows[0].password_hash, rows[1].password_hash);
  // 로그인 시도 기록에도 비밀번호가 남지 않는다
  const cols = (await db.query(`select column_name from information_schema.columns where table_name='login_attempts'`)).rows.map(r => r.column_name);
  assert.ok(!cols.some(c => c.includes('pass')));
});

test('C99 비밀번호만 틀림 / 없는 아이디 → 같은 상태 코드·같은 문구', { skip }, async () => {
  const wrongPw = await errOf(req('POST', '/api/auth/login', { body: { username: 'alice_1', password: 'wrong-password' } }));
  const noUser = await errOf(req('POST', '/api/auth/login', { body: { username: 'nobody_here', password: 'wrong-password' } }));
  assert.equal(wrongPw.status, 401);
  assert.equal(noUser.status, 401);
  assert.equal(wrongPw.message, noUser.message);
  const ok = await req('POST', '/api/auth/login', { body: { username: 'alice_1', password: 'same-password-1' } });
  assert.equal(ok.status, 200);
});

test('C97 로그인하지 않은 요청은 자료 대신 401', { skip }, async () => {
  for (const p of ['/api/plans', '/api/calendar', '/api/export', '/api/observation', '/api/auth/me']) {
    await fails(req('GET', p, { query: { from: '2026-12-01', to: '2026-12-31' } }), 401);
  }
  await fails(req('POST', '/api/plans', { body: {} }), 401);
  await fails(req('GET', '/api/plans', { cookie: 'pds_session=made-up-value' }), 401);
});

test('C109·C110·C114 같은 요청: 로그인 상태 200 → 로그아웃 뒤 같은 값으로 401', { skip }, async () => {
  const l = await req('POST', '/api/auth/login', { body: { username: 'alice_1', password: 'same-password-1' } });
  const c = cookieOf(l);
  assert.equal((await req('GET', '/api/plans', { cookie: c })).status, 200);
  const out = await req('POST', '/api/auth/logout', { cookie: c });
  assert.equal(out.body.revoked, 1);
  assert.match(out.headers['Set-Cookie'], /Max-Age=0/);
  await fails(req('GET', '/api/plans', { cookie: c }), 401);           // 쿠키를 지우지 않고 그대로 다시 보내도 거절
  assert.equal((await req('GET', '/api/plans', { cookie: users.a })).status, 200);   // 다른 세션은 그대로
});

test('C111 세션 만료 시각: 로그인 시각 + 7일, 만료된 세션은 거절', { skip }, async () => {
  const me = (await req('GET', '/api/auth/me', { cookie: users.b })).body.session;
  const days = (Date.parse(me.expires_at) - Date.parse(me.created_at)) / 86400000;
  assert.equal(days, 7);
  const l = await req('POST', '/api/auth/login', { body: { username: 'bob_2', password: 'same-password-1' } });
  const c = cookieOf(l);
  await db.query(`update sessions set expires_at = now() - interval '1 second' where created_at = (select max(created_at) from sessions)`);
  await fails(req('GET', '/api/plans', { cookie: c }), 401);
});

test('C114 비밀번호를 바꾸면 이전 세션은 모두 끊기고 새 세션만 통한다', { skip }, async () => {
  const other = cookieOf(await req('POST', '/api/auth/login', { body: { username: 'bob_2', password: 'same-password-1' } }));
  await fails(req('POST', '/api/auth/password', { cookie: users.b, body: { current_password: 'nope-nope-1', new_password: 'new-password-22' } }), 400);
  const ch = await req('POST', '/api/auth/password', { cookie: users.b, body: { current_password: 'same-password-1', new_password: 'new-password-22' } });
  assert.ok(ch.body.revokedSessions >= 2);
  await fails(req('GET', '/api/plans', { cookie: users.b }), 401);
  await fails(req('GET', '/api/plans', { cookie: other }), 401);
  users.b = cookieOf(ch);
  assert.equal((await req('GET', '/api/plans', { cookie: users.b })).status, 200);
  await fails(req('POST', '/api/auth/login', { body: { username: 'bob_2', password: 'same-password-1' } }), 401);
  assert.equal((await req('POST', '/api/auth/login', { body: { username: 'bob_2', password: 'new-password-22' } })).status, 200);
});

test('DB의 세션 id는 쿠키 값이 아니라 그 해시', { skip }, async () => {
  const raw = users.a.split('=')[1];
  const ids = (await db.query('select id from sessions')).rows.map(r => r.id);
  assert.ok(!ids.includes(raw));
  assert.ok(ids.every(x => /^[0-9a-f]{64}$/.test(x)));
});

// ── 카드 4: 계정별 접근 제어 ─────────────────────────────
const plan = t => ({ title: t, period_start: '2026-12-11', period_end: '2026-12-31', priority: 1, success_criteria: '기준', estimated_minutes: 60 });
const ids = { a: {}, b: {} };
async function seed(who) {
  const c = users[who];
  const p = await req('POST', '/api/plans', { cookie: c, body: plan(`${who}의 계획`) });
  const t = await req('POST', `/api/plans/${p.body.id}/tasks`, { cookie: c, body: { title: `${who}의 할 일`, due_date: '2026-12-11', priority: 1, estimated_minutes: 30 } });
  const e = await req('POST', `/api/tasks/${t.body.id}/executions`, { cookie: c, body: { started_at: '2026-12-11T09:00:00+09:00', ended_at: '2026-12-11T09:40:00+09:00' } });
  await req('PUT', '/api/days/2026-12-11/retro', { cookie: c, body: { good: `${who} 좋았던 점` } });
  ids[who] = { plan: p.body.id, task: t.body.id, exec: e.body.id };
}
const counts = async who => {
  const uid = (await db.query('select id from users where username=$1', [who === 'a' ? 'alice_1' : 'bob_2'])).rows[0].id;
  const q = async t => (await db.query(`select count(*)::int n from ${t} where user_id=$1 and ${t === 'day_retros' ? 'true' : 'deleted_at is null'}`, [uid])).rows[0].n;
  return { plans: await q('plans'), tasks: await q('tasks'), executions: await q('executions'), day_retros: await q('day_retros') };
};

test('C116 계정 두 개에 각각 자료를 넣는다', { skip }, async () => {
  await seed('a'); await seed('b');
  assert.deepEqual(await counts('a'), { plans: 1, tasks: 1, executions: 1, day_retros: 1 });
  assert.deepEqual(await counts('b'), { plans: 1, tasks: 1, executions: 1, day_retros: 1 });
});

for (const [me, other] of [['a', 'b'], ['b', 'a']]) {
  test(`C117~C122 ${me} 계정으로 ${other} 계정 자료 읽기·수정·삭제 → 모두 404, 건수 그대로`, { skip }, async () => {
    const c = users[me];
    const o = ids[other];
    const before_ = await counts(other);
    // 읽기
    await fails(req('GET', `/api/plans/${o.plan}`, { cookie: c }), 404);
    await fails(req('GET', `/api/plans/${o.plan}/tasks`, { cookie: c }), 404);
    await fails(req('GET', `/api/plans/${o.plan}/retro`, { cookie: c }), 404);
    await fails(req('GET', `/api/tasks/${o.task}`, { cookie: c }), 404);
    await fails(req('GET', `/api/tasks/${o.task}/executions`, { cookie: c }), 404);
    await fails(req('GET', `/api/executions/${o.exec}/revisions`, { cookie: c }), 404);
    // 수정
    await fails(req('PUT', `/api/plans/${o.plan}`, { cookie: c, body: plan('가로채기') }), 404);
    await fails(req('PUT', `/api/tasks/${o.task}`, { cookie: c, body: { title: '가로채기', priority: 1, estimated_minutes: 1 } }), 404);
    await fails(req('PUT', `/api/executions/${o.exec}`, { cookie: c, body: { started_at: '2026-12-11T09:00:00+09:00', ended_at: '2026-12-11T09:01:00+09:00' } }), 404);
    await fails(req('POST', `/api/tasks/${o.task}/complete`, { cookie: c, headers: { 'idempotency-key': `steal-${me}-12345` } }), 404);
    await fails(req('POST', `/api/plans/${o.plan}/tasks`, { cookie: c, body: { title: '끼워넣기', priority: 1, estimated_minutes: 1 } }), 404);
    await fails(req('POST', `/api/tasks/${o.task}/executions`, { cookie: c, body: { started_at: '2026-12-11T09:00:00+09:00', ended_at: '2026-12-11T09:10:00+09:00' } }), 404);
    // 삭제
    await fails(req('DELETE', `/api/plans/${o.plan}`, { cookie: c, body: { confirm_title: `${other}의 계획` } }), 404);
    await fails(req('DELETE', `/api/tasks/${o.task}`, { cookie: c }), 404);
    await fails(req('DELETE', `/api/executions/${o.exec}`, { cookie: c }), 404);
    assert.deepEqual(await counts(other), before_);
    const t = (await db.query('select title, status from tasks where id=$1', [o.task])).rows[0];
    assert.equal(t.title, `${other}의 할 일`);
    assert.equal(t.status, 'open');
  });
}

test('C123 주소·헤더·본문에 다른 계정을 적어 보내도 내 자료만 온다', { skip }, async () => {
  const bId = (await db.query(`select id from users where username='bob_2'`)).rows[0].id;
  const r = await req('GET', '/api/plans', { cookie: users.a, headers: { 'x-user-id': String(bId) }, query: { user_id: String(bId) } });
  assert.deepEqual(r.body.map(p => p.id), [ids.a.plan]);
  const p = await req('POST', '/api/plans', { cookie: users.a, body: { ...plan('본문에 남의 번호'), user_id: bId } });
  const owner = (await db.query('select user_id from plans where id=$1', [p.body.id])).rows[0].user_id;
  assert.notEqual(String(owner), String(bId));
  await req('DELETE', `/api/plans/${p.body.id}`, { cookie: users.a, body: { confirm_title: '본문에 남의 번호' } });
});

test('C124 로그인하지 않고 자료 번호로 직접 요청 → 401', { skip }, async () => {
  await fails(req('GET', `/api/plans/${ids.a.plan}`), 401);
  await fails(req('GET', `/api/tasks/${ids.a.task}`), 401);
  await fails(req('DELETE', `/api/tasks/${ids.a.task}`), 401);
});

test('C125 목록 응답(계획·달력·날짜·회고·내보내기)에 다른 계정 자료가 없다', { skip }, async () => {
  const a = users.a;
  const plans = (await req('GET', '/api/plans', { cookie: a })).body;
  assert.ok(plans.every(p => p.title.startsWith('a')));
  const cal = (await req('GET', '/api/calendar', { cookie: a, query: { from: '2026-12-01', to: '2026-12-31' } })).body;
  assert.deepEqual(cal.tasks.map(t => t.id), [ids.a.task]);
  assert.equal(cal.execDays[0].count, 1);
  const day = (await req('GET', '/api/days/2026-12-11', { cookie: a })).body;
  assert.deepEqual(day.tasks.map(t => t.id), [ids.a.task]);
  assert.deepEqual(day.executionsThatDay.map(e => e.id), [ids.a.exec]);
  assert.equal(day.retro.good, 'a 좋았던 점');
  const x = (await req('GET', '/api/export', { cookie: a })).body;
  const text = JSON.stringify(x);
  assert.ok(!text.includes('b의 계획') && !text.includes('b 좋았던 점'));
  assert.ok(!text.includes('$2b$'));                     // 비밀번호 해시도 내보내지 않음
});

test('다른 사이트에서 보낸 쓰기 요청과 JSON이 아닌 요청은 거절', { skip }, async () => {
  await fails(req('POST', '/api/plans', { cookie: users.a, body: plan('x'), headers: { origin: 'https://evil.example' } }), 403);
  await fails(req('POST', '/api/plans', { cookie: users.a, body: plan('x'), headers: { 'content-type': 'text/plain' } }), 415);
});

test('같은 아이디로 15분 안에 5번 틀리면 잠시 막힘(없는 아이디도 똑같이)', { skip }, async () => {
  await db.query('delete from login_attempts');
  for (const name of ['bob_2', 'ghost_user']) {
    for (let i = 0; i < 5; i++) await fails(req('POST', '/api/auth/login', { body: { username: name, password: 'bad-guess-' + i } }), 401);
    const e = await errOf(req('POST', '/api/auth/login', { body: { username: name, password: 'new-password-22' } }));
    assert.equal(e.status, 429);
  }
  await db.query(`delete from login_attempts`);
});

// ── 카드 5: 5일 관찰 ──────────────────────────────────────
test('관찰: 설정은 한 번만, 2일차 뒤 3일차 앞에 규칙 변경 한 번, 값은 서버가 계산', { skip }, async () => {
  const c = users.a;
  await fails(req('POST', '/api/observation/records', { cookie: c, body: {} }), 409);   // 설정 전
  const o = await req('POST', '/api/observation', { cookie: c, body: { question: '예상 시간을 고치면 정확해질까?', plan_rule: '감으로 적는다' } });
  assert.equal(o.status, 201);
  assert.equal(o.body.unit, '%');
  await fails(req('POST', '/api/observation', { cookie: c, body: { question: '다른 질문으로 바꾸기', plan_rule: '다른 규칙' } }), 409);

  // 날짜별 다이어리 기록: (예상, 실제) 분
  const p = (await req('POST', '/api/plans', { cookie: c, body: plan('관찰용') })).body.id;
  const day = async (date, items) => {
    for (const [est, act, dup] of items) {
      const t = (await req('POST', `/api/plans/${p}/tasks`, { cookie: c, body: { title: `일 ${date}`, due_date: date, priority: 2, estimated_minutes: est } })).body.id;
      if (act === null) continue;
      const end = new Date(Date.parse(`${date}T10:00:00+09:00`) + act * 60000).toISOString();
      await req('POST', `/api/tasks/${t}/executions`, { cookie: c, body: { started_at: `${date}T10:00:00+09:00`, ended_at: end } });
      if (dup) await req('POST', `/api/tasks/${t}/executions`, { cookie: c, body: { started_at: `${date}T10:00:00+09:00`, ended_at: end } });
    }
  };
  // 12/11에는 seed에서 넣은 a의 할 일(예상 30, 실제 40)도 있다
  await day('2026-12-11', [[60, 90], [20, null]]);           // (40+90)/(30+60) = 144.4…%, 실행 없는 일은 빠짐
  await day('2026-12-14', [[30, 30, true]]);                 // 똑같은 실행 기록 두 번 → 한 번만: 100.0%
  await day('2026-12-15', [[40, 50]]);                       // 125.0%
  await day('2026-12-16', [[100, 10]]);                      // 10.0% → 이상값
  await day('2026-12-17', [[45, 50]]);                       // 111.1%

  const save = (date, today) => req('POST', '/api/observation/records', { cookie: c, body: { date }, today });
  const d1 = await save('2026-12-11', '2026-12-11');
  assert.equal(d1.body.value, '144.4');
  assert.equal(d1.body.phase, 'before');
  assert.deepEqual([d1.body.actual_minutes, d1.body.estimated_minutes], [130, 90]);
  await fails(save('2026-12-12', '2026-12-11'), 400);         // 아직 오지 않은 날짜
  await fails(req('POST', '/api/observation/rule-change', { cookie: c, body: { new_rule: '지난번 실제 시간을 보고 적는다', reason: '예상보다 오래 걸림' }, today: '2026-12-11' }), 409); // 1일만 기록
  const d2 = await save('2026-12-14', '2026-12-14');
  assert.equal(d2.body.value, '100.0');
  assert.equal(d2.body.execution_ids.length, 1);
  const again = await save('2026-12-14', '2026-12-14');       // 같은 날짜 다시 저장 → 같은 줄, version 2
  assert.equal(again.body.id, d2.body.id);
  assert.equal(again.body.version, 2);
  await fails(save('2026-12-15', '2026-12-15'), 409);         // 규칙 변경 전에는 3일차 불가
  const rc = await req('POST', '/api/observation/rule-change', { cookie: c, body: { new_rule: '지난번 실제 시간을 보고 적는다', reason: '1·2일차 예상이 빗나감' }, today: '2026-12-14' });
  assert.equal(rc.status, 201);
  assert.equal(rc.body.old_rule, '감으로 적는다');
  await fails(req('POST', '/api/observation/rule-change', { cookie: c, body: { new_rule: '또 바꾸기 규칙', reason: '한 번 더 바꾸기' } }), 409);
  const d3 = await save('2026-12-15', '2026-12-15');
  assert.equal(d3.body.phase, 'after');
  assert.equal(d3.body.value, '125.0');
  const d4 = await save('2026-12-16', '2026-12-16');
  assert.equal(d4.body.status, 'outlier');
  await save('2026-12-17', '2026-12-17');
  await fails(save('2026-12-18', '2026-12-18'), 409);          // 6일째는 받지 않음

  const v = (await req('GET', '/api/observation', { cookie: c, today: '2026-12-17' })).body;
  assert.equal(v.records.length, 5);
  assert.deepEqual(v.records.map(r => r.week), ['2026-12-07', '2026-12-14', '2026-12-14', '2026-12-14', '2026-12-14']);
  // 손으로 더한 값과 같은지: 전 (144.4 + 100.0) / 2 = 122.2, 후 (125.0 + 111.1) / 2 = 118.05 → 118.1 (이상값 10.0 제외)
  assert.equal(v.summary.before.sum, '244.4');
  assert.equal(v.summary.before.avg, '122.2');
  assert.equal(v.summary.after.sum, '236.1');
  assert.equal(v.summary.after.avg, '118.1');
  assert.equal(v.summary.after.excluded, 1);
  assert.equal(v.summary.diff, '-4.1');
  assert.equal(v.revisions.length, 1);

  // b 계정에서는 a의 관찰이 보이지 않는다
  const vb = (await req('GET', '/api/observation', { cookie: users.b })).body;
  assert.equal(vb.observation, null);
  const x = (await req('GET', '/api/export', { cookie: c })).body;
  assert.equal(x.data.observation_records.length, 5);
  assert.equal(x.data.observation_rule_changes.length, 1);
});

test('지난번 실제 시간 조회(바뀐 규칙용)는 내 기록에서만', { skip }, async () => {
  const r = await req('GET', '/api/tasks/last-actual', { cookie: users.a, query: { title: 'a의 할 일' } });
  assert.equal(r.body.last.actual_minutes, 40);
  const rb = await req('GET', '/api/tasks/last-actual', { cookie: users.b, query: { title: 'a의 할 일' } });
  assert.equal(rb.body.last, null);
});

// ── 6번 기록 이관 ────────────────────────────────────────
test('C100 주인 없는 6번 기록은 아무에게도 안 보이다가 damiano 가입 순간 그 계정으로 옮겨진다', { skip }, async () => {
  const p = (await db.query(`insert into plans (title, period_start, period_end, priority, estimated_minutes) values ('6번 계획','2026-12-09','2026-12-10',1,240) returning id`)).rows[0].id;
  const t = (await db.query(`insert into tasks (plan_id, title, priority, due_date) values ($1,'6번 할 일',1,'2026-12-09') returning id`, [p])).rows[0].id;
  await db.query(`insert into executions (task_id, started_at, ended_at, actual_minutes) values ($1, now(), now(), 0)`, [t]);
  await db.query(`insert into day_retros (retro_date, good) values ('2026-12-09','6번 회고')`);
  await fails(req('GET', `/api/plans/${p}`, { cookie: users.a }), 404);
  const s = await req('POST', '/api/auth/signup', { body: { username: 'damiano', password: 'legacy-owner-1' } });
  assert.equal(s.body.movedLegacyRows, 4);
  const c = cookieOf(s);
  assert.equal((await req('GET', `/api/plans/${p}`, { cookie: c })).body.plan.title, '6번 계획');
  assert.equal((await req('GET', '/api/days/2026-12-09', { cookie: c })).body.retro.good, '6번 회고');
  await fails(req('GET', `/api/plans/${p}`, { cookie: users.a }), 404);
});

// ── 계정 삭제 ────────────────────────────────────────────
test('C134 계정을 지우면 그 계정 자료가 모두 지워지고 세션도 끊긴다. 다른 계정은 그대로', { skip }, async () => {
  const bBefore = await counts('b');
  await fails(req('POST', '/api/account/delete', { cookie: users.a, body: { confirm_username: 'alice_1', password: 'wrong-pass-1' } }), 400);
  await fails(req('POST', '/api/account/delete', { cookie: users.a, body: { confirm_username: 'alice', password: 'same-password-1' } }), 400);
  const d = await req('POST', '/api/account/delete', { cookie: users.a, body: { confirm_username: 'alice_1', password: 'same-password-1' } });
  assert.equal(d.body.deleted.users, 1);
  await fails(req('GET', '/api/plans', { cookie: users.a }), 401);
  for (const t of ['plans', 'tasks', 'executions', 'day_retros', 'observation_records', 'observations']) {
    const n = (await db.query(`select count(*)::int n from ${t} where user_id not in (select id from users)`)).rows[0].n;
    assert.equal(n, 0, t);
  }
  assert.equal((await db.query(`select count(*)::int n from users where username='alice_1'`)).rows[0].n, 0);
  assert.deepEqual(await counts('b'), bBefore);
  await fails(req('POST', '/api/auth/login', { body: { username: 'alice_1', password: 'same-password-1' } }), 401);
});
