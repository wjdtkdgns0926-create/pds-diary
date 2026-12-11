// 실제 Postgres에 붙여 API 동작을 확인한다. TEST_DATABASE_URL이 없으면 건너뛴다.
// 예: TEST_DATABASE_URL=postgres://pds:pds@localhost/pds_test npm test
// 과제 6의 다이어리 검사들은 계정 A로 로그인한 상태에서 그대로 돌린다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import '../lib/db.js';
import { handle } from '../lib/app.js';
import { TABLES } from './tables.mjs';

const URL_ = process.env.TEST_DATABASE_URL;
const skip = !URL_ && 'TEST_DATABASE_URL 없음';
let db;
const today = '2026-12-10';
let cookieA;
const jsonHeaders = (cookie, extra = {}) => ({ 'content-type': 'application/json', host: 'localhost', ...(cookie ? { cookie } : {}), ...extra });
const call = (method, path, body, headers) => handle(db, { method, path, body, headers: jsonHeaders(cookieA, headers), query: {} }, { today, secure: false });
const callQ = (path, query) => handle(db, { method: 'GET', path, query, headers: jsonHeaders(cookieA) }, { today, secure: false });
const cookieOf = res => res.headers['Set-Cookie'].split(';')[0];

before(async () => {
  if (skip) return;
  db = new pg.Pool({ connectionString: URL_ });
  await db.query(`drop table if exists ${TABLES} cascade`);
  const s = await handle(db, { method: 'POST', path: '/api/auth/signup', body: { username: 'diary_a', password: 'test-pass-a1' }, headers: jsonHeaders() }, { today, secure: false });
  cookieA = cookieOf(s);
});
after(async () => { if (db) await db.end(); });

const planBody = { title: 'ALEPH 과제 6', period_start: '2026-12-09', period_end: '2026-12-10', priority: 1,
  success_criteria: '통과 기준 충족 후 제출', estimated_minutes: 540 };

let planId, taskIds = [];

test('C04~C08 계획 저장, 수정해도 최초 계획 보존', { skip }, async () => {
  const c = await call('POST', '/api/plans', planBody);
  assert.equal(c.status, 201);
  planId = c.body.id;
  const u = await call('PUT', `/api/plans/${planId}`, { ...planBody, estimated_minutes: 600, title: 'ALEPH 과제 6 (수정)' });
  assert.equal(u.body.id, planId);            // ID 유지
  assert.equal(u.body.version, 2);
  const g = await call('GET', `/api/plans/${planId}`);
  assert.equal(g.body.revisions.length, 2);
  assert.equal(g.body.revisions[0].snapshot.title, 'ALEPH 과제 6');
  assert.equal(g.body.revisions[0].snapshot.estimated_minutes, 540);
  assert.equal(g.body.revisions[0].snapshot.period_start, '2026-12-09');
  assert.equal(g.body.plan.estimated_minutes, 600);
});

test('잘못된 입력은 400', { skip }, async () => {
  await assert.rejects(call('POST', '/api/plans', { ...planBody, period_end: '2026-12-01' }), e => e.status === 400);
  await assert.rejects(call('POST', '/api/plans', { ...planBody, priority: 7 }), e => e.status === 400);
});

test('C09~C17 할 일 생성·수정·완료·완료 취소·삭제, 마감일·우선순위·태그·예상 시간', { skip }, async () => {
  const specs = [
    ['퇴실 리추얼', '2026-12-09', 2, ['리추얼'], 10],
    ['입실 리추얼', '2026-12-10', 2, ['리추얼'], 10],
    ['다이어리 구현', '2026-12-10', 1, ['과제', '구현'], 300],
    ['데이터 점검', '2026-12-10', 1, ['과제'], 60],
    ['제출', '2026-12-11', 1, ['과제'], 30],
  ];
  for (const [title, due_date, priority, tags, estimated_minutes] of specs) {
    const r = await call('POST', `/api/plans/${planId}/tasks`, { title, due_date, priority, tags, estimated_minutes });
    assert.equal(r.status, 201);
    taskIds.push(r.body.id);
  }
  const t = (await call('GET', `/api/tasks/${taskIds[2]}`)).body;
  assert.equal(t.due_date, '2026-12-10');
  assert.equal(t.priority, 1);
  assert.deepEqual(t.tags, ['과제', '구현']);
  assert.equal(t.estimated_minutes, 300);
  const t3 = (await call('GET', `/api/tasks/${taskIds[3]}`)).body;
  const u = await call('PUT', `/api/tasks/${taskIds[3]}`, { ...t3, title: '데이터 입력·점검', tags: '과제,점검' });
  assert.equal(u.body.estimated_minutes, 60);
  assert.equal(u.body.title, '데이터 입력·점검');
  assert.deepEqual(u.body.tags, ['과제', '점검']);

  const extra = await call('POST', `/api/plans/${planId}/tasks`, { title: '지울 일', priority: 3, estimated_minutes: 5 });
  await call('DELETE', `/api/tasks/${extra.body.id}`);
  await assert.rejects(call('GET', `/api/tasks/${extra.body.id}`), e => e.status === 404);
});

test('C18~C20 검색·필터·정렬, 같은 값이면 등록 번호 순', { skip }, async () => {
  const s = await callQ(`/api/plans/${planId}/tasks`, { q: '리추얼' });
  assert.equal(s.body.tasks.length, 2);
  const f = await callQ(`/api/plans/${planId}/tasks`, { tag: '과제', priority: '1' });
  assert.equal(f.body.tasks.length, 3);
  const so = await callQ(`/api/plans/${planId}/tasks`, { sort: 'priority', dir: 'asc' });
  assert.deepEqual(so.body.tasks.map(x => x.id), [taskIds[2], taskIds[3], taskIds[4], taskIds[0], taskIds[1]]);
  assert.match(so.body.sort.label, /우선순위 오름차순/);
  const again = await callQ(`/api/plans/${planId}/tasks`, { sort: 'priority', dir: 'asc' });
  assert.deepEqual(again.body.tasks.map(x => x.id), so.body.tasks.map(x => x.id));
});

test('C21·C22 완료를 두 번 눌러도 완료 기록 1건, 회고 완료 수 1 증가', { skip }, async () => {
  const before_ = (await call('GET', `/api/plans/${planId}/retro`)).body.metrics.done.value;
  const key = 'key-' + Date.now();
  const [a, b] = await Promise.all([
    call('POST', `/api/tasks/${taskIds[0]}/complete`, {}, { 'idempotency-key': key }),
    call('POST', `/api/tasks/${taskIds[0]}/complete`, {}, { 'idempotency-key': key }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  // 키가 달라도(새로고침 후 다시 누름) 활성 완료 기록은 하나뿐
  const c = await call('POST', `/api/tasks/${taskIds[0]}/complete`, {}, { 'idempotency-key': key + '-other' });
  assert.equal(c.status, 200);
  const rows = (await db.query('select * from task_completions where task_id=$1', [taskIds[0]])).rows;
  assert.equal(rows.length, 1);
  const after_ = (await call('GET', `/api/plans/${planId}/retro`)).body.metrics.done.value;
  assert.equal(after_ - before_, 1);
});

test('C12 완료 취소 후 다시 완료', { skip }, async () => {
  const r = await call('POST', `/api/tasks/${taskIds[0]}/reopen`);
  assert.equal(r.body.status, 'open');
  const c = await call('POST', `/api/tasks/${taskIds[0]}/complete`, {}, { 'idempotency-key': 'key-again-123' });
  assert.equal(c.status, 201);
  const active = (await db.query('select * from task_completions where task_id=$1 and cancelled_at is null', [taskIds[0]])).rows;
  assert.equal(active.length, 1);
});

test('C23~C27 실행 기록 저장, 계획 값은 그대로', { skip }, async () => {
  const before_ = (await call('GET', `/api/tasks/${taskIds[0]}`)).body;
  const e = await call('POST', `/api/tasks/${taskIds[0]}/executions`, {
    started_at: '2026-12-09T18:00:00+09:00', ended_at: '2026-12-09T18:15:00+09:00', blocker: '시간이 부족함' });
  assert.equal(e.status, 201);
  assert.equal(new Date(e.body.started_at).toISOString(), '2026-12-09T09:00:00.000Z');
  assert.equal(new Date(e.body.ended_at).toISOString(), '2026-12-09T09:15:00.000Z');
  assert.equal(e.body.actual_minutes, 15);
  assert.equal(e.body.blocker, '시간이 부족함');
  const after_ = (await call('GET', `/api/tasks/${taskIds[0]}`)).body;
  assert.equal(after_.estimated_minutes, before_.estimated_minutes);
  assert.equal(after_.title, before_.title);
  await assert.rejects(call('POST', `/api/tasks/${taskIds[0]}/executions`, {
    started_at: '2026-12-09T18:00:00', ended_at: '2026-12-09T18:15:00+09:00' }), e => e.status === 400);
  await call('POST', `/api/tasks/${taskIds[2]}/executions`, {
    started_at: '2026-12-09T16:00:00+09:00', ended_at: '2026-12-09T19:00:00+09:00', actual_minutes: 170 });
});

test('C28~C32·C83 회고 집계가 원본과 일치하고 근거 id를 준다', { skip }, async () => {
  const r = (await call('GET', `/api/plans/${planId}/retro`)).body;
  const m = r.metrics;
  assert.equal(m.planned.value, 5);
  assert.equal(m.done.value, 1);
  assert.equal(m.delayed.value, 0);     // 12/9 마감 일은 완료됨
  assert.equal(m.blocked.value, 1);
  assert.deepEqual(m.blocked.taskIds, [taskIds[0]]);
  assert.equal(m.estimatedMinutes.value, 10 + 10 + 300 + 60 + 30);
  assert.equal(m.actualMinutes.value, 15 + 170);
  assert.equal(m.diffMinutes.value, 185 - 410);
  assert.equal(m.actualMinutes.executionIds.length, 2);
});

test('C33 회고 개선점이 다음 계획에 반영', { skip }, async () => {
  const rt = await call('POST', `/api/plans/${planId}/retros`, { improvement: '리추얼 예상 시간을 15분으로 잡는다' });
  assert.equal(rt.status, 201);
  const next = await call('POST', '/api/plans', { ...planBody, title: '다음 계획', applied_retro_id: rt.body.id });
  const g = (await call('GET', `/api/plans/${next.body.id}`)).body;
  assert.equal(g.appliedRetro.improvement, '리추얼 예상 시간을 15분으로 잡는다');
  assert.equal(g.revisions[0].snapshot.applied_retro_id, rt.body.id);
});

test('C57 스크립트 문자열은 바꾸지 않고 그대로 저장(표시는 화면에서 텍스트로)', { skip }, async () => {
  const s = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const r = await call('POST', `/api/plans/${planId}/tasks`, { title: s, priority: 3, estimated_minutes: 0 });
  assert.equal(r.body.title, s);
  await call('DELETE', `/api/tasks/${r.body.id}`);
});

test('C36 내보내기 파일 하나에 모든 표가 들어 있다', { skip }, async () => {
  const x = await call('GET', '/api/export');
  assert.match(x.headers['Content-Disposition'], /attachment; filename="pds-diary-export-2026-12-10.json"/);
  for (const t of ['plans', 'plan_revisions', 'tasks', 'task_completions', 'executions', 'execution_revisions', 'retros', 'day_retros']) {
    assert.ok(Array.isArray(x.body.data[t]), t);
  }
  assert.ok(x.body.data.executions.length >= 2);
});

test('달력: 기간 안의 할 일·실행 기록 수·날짜 회고 표시', { skip }, async () => {
  const c = (await callQ('/api/calendar', { from: '2026-12-01', to: '2026-12-31' })).body;
  assert.equal(c.tasks.length, 5);
  assert.ok(c.tasks.every(t => t.plan_title));
  const d9 = c.execDays.find(x => x.day === '2026-12-09');
  assert.equal(d9.count, 2);                 // 18:00 KST, 16:00 KST 두 기록 모두 12/9
  await assert.rejects(callQ('/api/calendar', { from: '2026-12-01', to: '2027-03-01' }), e => e.status === 400);
});

test('날짜별 화면: 그날 마감 할 일 집계, 회고 입력 후 수정', { skip }, async () => {
  const d = (await call('GET', '/api/days/2026-12-10')).body;
  assert.equal(d.tasks.length, 3);
  assert.equal(d.metrics.planned.value, 3);
  assert.equal(d.plans.length, 2);
  await assert.rejects(call('PUT', '/api/days/2026-12-10/retro', { good: '', bad: '' }), e => e.status === 400);
  const a = await call('PUT', '/api/days/2026-12-10/retro', { good: '리추얼을 지킴', bad: '', next_action: '' });
  assert.equal(a.body.version, 1);
  const b = await call('PUT', '/api/days/2026-12-10/retro', { good: '리추얼을 지킴', bad: '구현이 늦어짐', next_action: '' });
  assert.equal(b.body.version, 2);
  assert.equal(b.body.bad, '구현이 늦어짐');
  const again = (await call('GET', '/api/days/2026-12-10')).body;
  assert.equal(again.retro.bad, '구현이 늦어짐');
});

test('계획 삭제: 시작 전 계획은 바로, 시작한 계획은 이름 확인 필요', { skip }, async () => {
  const future = await call('POST', '/api/plans', { ...planBody, title: '다음 주 계획', period_start: '2026-12-14', period_end: '2026-12-18' });
  const ft = await call('POST', `/api/plans/${future.body.id}/tasks`, { title: '미래 할 일', priority: 2, estimated_minutes: 10 });
  const d = await call('DELETE', `/api/plans/${future.body.id}`, {});
  assert.equal(d.body.started, false);
  assert.equal(d.body.hiddenTasks, 1);
  await assert.rejects(call('GET', `/api/plans/${future.body.id}`), e => e.status === 404);
  await assert.rejects(call('GET', `/api/tasks/${ft.body.id}`), e => e.status === 404);
  assert.ok(!(await call('GET', '/api/plans')).body.some(p => p.id === future.body.id));

  const started = await call('POST', '/api/plans', { ...planBody, title: '진행 중 계획' });
  await assert.rejects(call('DELETE', `/api/plans/${started.body.id}`, {}), e => e.status === 409);
  await assert.rejects(call('DELETE', `/api/plans/${started.body.id}`, { confirm_title: '진행중 계획' }), e => e.status === 409);
  const ok = await call('DELETE', `/api/plans/${started.body.id}`, { confirm_title: '진행 중 계획' });
  assert.equal(ok.body.started, true);
  const x = await call('GET', '/api/export');
  assert.ok(x.body.data.plans.find(p => p.id === started.body.id).deleted_at);
});

test('실행 기록: 시작=종료 실수는 거절, 수정하면 이전 값이 이력에 남음', { skip }, async () => {
  const p = await call('POST', '/api/plans', { ...planBody, title: '실행 수정 계획' });
  const t = await call('POST', `/api/plans/${p.body.id}/tasks`, { title: '리추얼', priority: 2, estimated_minutes: 30 });
  await assert.rejects(call('POST', `/api/tasks/${t.body.id}/executions`, {
    started_at: '2026-12-09T17:29:00+09:00', ended_at: '2026-12-09T17:29:00+09:00', actual_minutes: 30 }), e => e.status === 400);
  const ex = await call('POST', `/api/tasks/${t.body.id}/executions`, {
    started_at: '2026-12-09T17:29:00+09:00', ended_at: '2026-12-09T17:29:00+09:00', actual_minutes: 0 });
  const u = await call('PUT', `/api/executions/${ex.body.id}`, {
    started_at: '2026-12-09T17:00:00+09:00', ended_at: '2026-12-09T17:29:00+09:00', blocker: '조금 어려움', note: '' });
  assert.equal(u.body.actual_minutes, 29);
  assert.equal(u.body.version, 2);
  const revs = (await call('GET', `/api/executions/${ex.body.id}/revisions`)).body;
  assert.equal(revs.length, 1);
  assert.equal(new Date(revs[0].snapshot.started_at).toISOString(), '2026-12-09T08:29:00.000Z');
  const task = (await call('GET', `/api/tasks/${t.body.id}`)).body;
  assert.equal(task.estimated_minutes, 30);   // 계획 값은 그대로
});

test('실행 기록 삭제: 집계·목록에서 빠지고 내보내기에는 남음', { skip }, async () => {
  const p = await call('POST', '/api/plans', { ...planBody, title: '중복 정리 계획' });
  const t = await call('POST', `/api/plans/${p.body.id}/tasks`, { title: '구축', due_date: '2026-12-09', priority: 1, estimated_minutes: 60 });
  const a = await call('POST', `/api/tasks/${t.body.id}/executions`, { started_at: '2026-12-09T16:00:00+09:00', ended_at: '2026-12-09T16:50:00+09:00' });
  const b = await call('POST', `/api/tasks/${t.body.id}/executions`, { started_at: '2026-12-09T16:00:00+09:00', ended_at: '2026-12-09T16:50:00+09:00' });
  assert.equal((await call('GET', `/api/plans/${p.body.id}/retro`)).body.metrics.actualMinutes.value, 100);
  await call('DELETE', `/api/executions/${b.body.id}`);
  assert.equal((await call('GET', `/api/plans/${p.body.id}/retro`)).body.metrics.actualMinutes.value, 50);
  assert.equal((await call('GET', `/api/tasks/${t.body.id}/executions`)).body.length, 1);
  await assert.rejects(call('PUT', `/api/executions/${b.body.id}`, { started_at: '2026-12-09T16:00:00+09:00', ended_at: '2026-12-09T16:10:00+09:00' }), e => e.status === 404);
  const x = await call('GET', '/api/export');
  assert.ok(x.body.data.executions.find(e => e.id === b.body.id).deleted_at);
});

test('C33 기존 계획을 수정해 개선점 반영(이력에 남음), 자기 회고는 거절', { skip }, async () => {
  const a = await call('POST', '/api/plans', { ...planBody, title: '이번 계획' });
  const rt = await call('POST', `/api/plans/${a.body.id}/retros`, { improvement: '점검은 예상 시간을 3배로 잡는다' });
  await assert.rejects(call('PUT', `/api/plans/${a.body.id}`, { ...planBody, title: '이번 계획', applied_retro_id: rt.body.id }), e => e.status === 400);
  const n = await call('POST', '/api/plans', { ...planBody, title: '12월 공부하기', period_start: '2026-12-11', period_end: '2026-12-31' });
  const u = await call('PUT', `/api/plans/${n.body.id}`, { ...planBody, title: '12월 공부하기', period_start: '2026-12-11', period_end: '2026-12-31', applied_retro_id: rt.body.id });
  assert.equal(u.body.applied_retro_id, rt.body.id);
  const g = (await call('GET', `/api/plans/${n.body.id}`)).body;
  assert.equal(g.appliedRetro.improvement, '점검은 예상 시간을 3배로 잡는다');
  assert.equal(g.revisions[0].snapshot.applied_retro_id, null);
  assert.equal(g.revisions[1].snapshot.applied_retro_id, rt.body.id);
  const keep = await call('PUT', `/api/plans/${n.body.id}`, { ...planBody, title: '12월 공부하기', period_start: '2026-12-11', period_end: '2026-12-31' });
  assert.equal(keep.body.applied_retro_id, rt.body.id);   // 보내지 않으면 유지
});
