// 회고 집계. DB 없이 검사할 수 있도록 순수 함수로 둔다.
// tasks: [{id, status, due_date('YYYY-MM-DD'|null), estimated_minutes, deleted_at}]
// executions: [{id, task_id, actual_minutes, blocker}]
// today: 'YYYY-MM-DD' (Asia/Seoul 기준 오늘)
export function computeRetro(tasks, executions, today) {
  const live = tasks.filter(t => !t.deleted_at);
  const liveIds = new Set(live.map(t => String(t.id)));
  const execs = executions.filter(e => liveIds.has(String(e.task_id)));

  const done = live.filter(t => t.status === 'done');
  const delayed = live.filter(t => t.status !== 'done' && t.due_date && t.due_date < today);
  const blockedIds = new Set(
    execs.filter(e => typeof e.blocker === 'string' && e.blocker.trim() !== '').map(e => String(e.task_id))
  );
  const blocked = live.filter(t => blockedIds.has(String(t.id)));

  const estimated = live.reduce((s, t) => s + (Number(t.estimated_minutes) || 0), 0);
  const actual = execs.reduce((s, e) => s + (Number(e.actual_minutes) || 0), 0);

  const ids = list => list.map(x => x.id);
  return {
    unit: 'minutes',
    planned:   { value: live.length,    taskIds: ids(live) },
    done:      { value: done.length,    taskIds: ids(done) },
    delayed:   { value: delayed.length, taskIds: ids(delayed) },
    blocked:   { value: blocked.length, taskIds: ids(blocked), executionIds: ids(execs.filter(e => e.blocker && e.blocker.trim())) },
    estimatedMinutes: { value: estimated, taskIds: ids(live) },
    actualMinutes:    { value: actual,    executionIds: ids(execs) },
    diffMinutes:      { value: actual - estimated },
  };
}
