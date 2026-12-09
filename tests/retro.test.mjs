// 회고 계산식 검사 (C28~C32). DB 없이 실행된다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeRetro } from '../lib/retro.js';

const T = (id, o = {}) => ({ id, status: 'open', due_date: null, estimated_minutes: 0, deleted_at: null, ...o });
const E = (id, task_id, actual_minutes, blocker = '') => ({ id, task_id, actual_minutes, blocker });
const today = '2026-12-10';

test('C28 계획 수 = 삭제되지 않은 할 일 수', () => {
  const r = computeRetro([T(1), T(2), T(3, { deleted_at: '2026-12-09T00:00:00Z' })], [], today);
  assert.equal(r.planned.value, 2);
  assert.deepEqual(r.planned.taskIds, [1, 2]);
});

test('C29 완료 수 = 현재 완료 상태인 할 일 수 (삭제된 완료는 제외)', () => {
  const r = computeRetro([T(1, { status: 'done' }), T(2), T(3, { status: 'done', deleted_at: 'x' })], [], today);
  assert.equal(r.done.value, 1);
});

test('C30 지연 수 = 미완료이면서 마감일이 오늘보다 앞선 할 일, 완료한 일은 제외', () => {
  const r = computeRetro([
    T(1, { due_date: '2026-12-09' }),                  // 지연
    T(2, { due_date: '2026-12-10' }),                  // 오늘 마감: 지연 아님
    T(3, { due_date: '2026-12-08', status: 'done' }),  // 완료: 지연 아님
    T(4, { due_date: null }),                          // 마감 없음
  ], [], today);
  assert.equal(r.delayed.value, 1);
  assert.deepEqual(r.delayed.taskIds, [1]);
});

test('C31 막힘 수 = 막힘 사유가 하나 이상 기록된 할 일 수 (같은 할 일 여러 번은 1)', () => {
  const r = computeRetro([T(1), T(2), T(3)], [E(10, 1, 5, '자료 없음'), E(11, 1, 5, '또 막힘'), E(12, 2, 5, '   '), E(13, 3, 5)], today);
  assert.equal(r.blocked.value, 1);
  assert.deepEqual(r.blocked.taskIds, [1]);
});

test('C32 예상·실제·차이(분), 대상 데이터가 없으면 0', () => {
  const r = computeRetro([T(1, { estimated_minutes: 30 }), T(2, { estimated_minutes: 10 })], [E(10, 1, 25), E(11, 2, 20)], today);
  assert.equal(r.estimatedMinutes.value, 40);
  assert.equal(r.actualMinutes.value, 45);
  assert.equal(r.diffMinutes.value, 5);
  const empty = computeRetro([], [], today);
  assert.deepEqual([empty.planned.value, empty.estimatedMinutes.value, empty.actualMinutes.value, empty.diffMinutes.value], [0, 0, 0, 0]);
});

test('삭제된 할 일의 실행 기록은 실제 시간에 넣지 않는다', () => {
  const r = computeRetro([T(1, { estimated_minutes: 10 }), T(2, { deleted_at: 'x', estimated_minutes: 50 })], [E(10, 1, 7), E(11, 2, 99)], today);
  assert.equal(r.actualMinutes.value, 7);
  assert.equal(r.estimatedMinutes.value, 10);
});
