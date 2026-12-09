// Plan-Do-See 다이어리 화면.
// 보안 규칙: 사용자가 입력한 값은 항상 textContent / value로만 넣는다(innerHTML 사용 금지 → 스크립트가 실행되지 않음).
'use strict';

const $app = document.getElementById('app');
const TZ = 'Asia/Seoul';

// ── 작은 도우미 ────────────────────────────────────────
function el(tag, attrs, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else if (k in n && k !== 'list') n[k] = v;
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}
const text = s => document.createTextNode(String(s ?? ''));

async function api(method, path, body, headers = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  let data = null;
  try { data = await res.json(); } catch { /* 빈 응답 */ }
  if (!res.ok) throw new Error((data && data.error) || `요청 실패 (${res.status})`);
  return data;
}

const fmtDateTime = iso => iso ? new Intl.DateTimeFormat('ko-KR', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '';
const fmtMin = n => `${Number(n) || 0}분`;
const PRI = { 1: '높음', 2: '보통', 3: '낮음' };
const priLabel = p => `${p} (${PRI[p] || ''})`;

// datetime-local 값('2026-12-09T18:00')을 한국 시간으로 해석해 시간대가 붙은 문자열로 만든다.
const kstInputToIso = v => v ? `${v}:00+09:00` : '';
const nowKstInput = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
};

function newKey() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

function formData(form) {
  const o = {};
  for (const [k, v] of new FormData(form).entries()) o[k] = typeof v === 'string' ? v : '';
  return o;
}

function msg(kind, s) { return el('p', { class: kind, role: kind === 'error' ? 'alert' : 'status' }, s); }

function withErrors(form, fn) {
  return async ev => {
    ev.preventDefault();
    const box = form.querySelector('.form-msg') || form.appendChild(el('div', { class: 'form-msg' }));
    box.replaceChildren();
    const btns = form.querySelectorAll('button');
    btns.forEach(b => (b.disabled = true));
    try { await fn(formData(form)); }
    catch (e) { box.replaceChildren(msg('error', e.message)); }
    finally { btns.forEach(b => (b.disabled = false)); }
  };
}

function field(labelText, input) { return el('label', {}, el('span', {}, labelText), input); }
function priSelect(name, value = 2) {
  return el('select', { name, required: true }, [1, 2, 3].map(p => el('option', { value: p, selected: Number(value) === p }, priLabel(p))));
}

// ── 라우팅 ─────────────────────────────────────────────
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, qs] = raw.split('?');
  return { parts: pathPart.split('/').filter(Boolean), q: new URLSearchParams(qs || '') };
}

async function render() {
  const { parts, q } = parseHash();
  try {
    if (parts[0] === 'plan' && parts[1]) await renderPlan(parts[1], q);
    else if (parts[0] === 'retro' && parts[1]) await renderRetro(parts[1], parts[2]);
    else if (parts[0] === 'task' && parts[1]) await renderTask(parts[1]);
    else await renderHome(q);
  } catch (e) {
    $app.replaceChildren(msg('error', e.message), el('p', {}, el('a', { href: '#/' }, '처음으로')));
  }
}
window.addEventListener('hashchange', render);

// ── 첫 화면: 계획 목록 + 새 계획 ───────────────────────
async function renderHome(q) {
  const [plans, retros] = await Promise.all([api('GET', '/api/plans'), api('GET', '/api/retros')]);
  const applyId = q.get('apply') || '';

  const list = plans.length
    ? el('table', {},
        el('thead', {}, el('tr', {}, ['번호', '계획', '기간', '우선순위', '예상 시간', '할 일(완료/전체)', '수정 횟수'].map(h => el('th', {}, h)))),
        el('tbody', {}, plans.map(p => el('tr', {},
          el('td', {}, p.id),
          el('td', {}, el('a', { href: `#/plan/${p.id}` }, p.title)),
          el('td', {}, `${p.period_start} ~ ${p.period_end}`),
          el('td', {}, priLabel(p.priority)),
          el('td', {}, fmtMin(p.estimated_minutes)),
          el('td', {}, `${p.done_count} / ${p.task_count}`),
          el('td', {}, `${p.version - 1}회`)))))
    : el('p', { class: 'muted' }, '아직 계획이 없습니다. 아래에서 실제로 진행 중인 계획을 등록하세요.');

  const form = el('form', { class: 'card', id: 'new-plan' },
    el('h3', {}, '새 계획 등록'),
    planFields({}),
    field('반영할 개선점', el('select', { name: 'applied_retro_id' },
      el('option', { value: '' }, '(없음)'),
      retros.map(r => el('option', { value: r.id, selected: String(r.id) === applyId }, `#${r.id} ${r.plan_title}: ${r.improvement}`)))),
    el('button', { class: 'primary', type: 'submit' }, '계획 저장'));
  form.addEventListener('submit', withErrors(form, async d => {
    const p = await api('POST', '/api/plans', planBody(d, { applied_retro_id: d.applied_retro_id || null }));
    location.hash = `#/plan/${p.id}`;
  }));

  $app.replaceChildren(el('h1', {}, '계획'), list, form);
  if (applyId) form.scrollIntoView();
}

function planFields(p) {
  return [
    field('계획 이름', el('input', { type: 'text', name: 'title', required: true, maxLength: 200, value: p.title || '' })),
    field('시작일', el('input', { type: 'date', name: 'period_start', required: true, value: p.period_start || '' })),
    field('종료일', el('input', { type: 'date', name: 'period_end', required: true, value: p.period_end || '' })),
    field('우선순위', priSelect('priority', p.priority || 2)),
    field('성공 기준', el('textarea', { name: 'success_criteria', required: true, maxLength: 1000, value: p.success_criteria || '' })),
    field('예상 시간(분)', el('input', { type: 'number', name: 'estimated_minutes', required: true, min: 0, step: 1, value: p.estimated_minutes ?? '' })),
  ];
}
function planBody(d, extra = {}) {
  return { title: d.title, period_start: d.period_start, period_end: d.period_end, priority: Number(d.priority),
    success_criteria: d.success_criteria, estimated_minutes: Number(d.estimated_minutes), ...extra };
}

// ── 계획 상세: 계획·수정 이력·할 일 ─────────────────────
async function renderPlan(id, q) {
  const { plan, revisions, appliedRetro } = await api('GET', `/api/plans/${encodeURIComponent(id)}`);
  const filters = { q: q.get('q') || '', status: q.get('status') || '', tag: q.get('tag') || '', priority: q.get('priority') || '',
    sort: q.get('sort') || 'due_date', dir: q.get('dir') || 'asc' };
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const { tasks, sort } = await api('GET', `/api/plans/${plan.id}/tasks?${qs}`);
  const focus = q.get('focus');

  const info = el('section', { class: 'card' },
    el('table', {}, el('tbody', {},
      [['기간', `${plan.period_start} ~ ${plan.period_end}`], ['우선순위', priLabel(plan.priority)],
       ['성공 기준', plan.success_criteria], ['예상 시간', fmtMin(plan.estimated_minutes)],
       ['현재 버전', `${plan.version} (최초 저장 ${fmtDateTime(plan.created_at)}, 마지막 수정 ${fmtDateTime(plan.updated_at)})`]]
        .map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, v))),
      appliedRetro && el('tr', {}, el('th', {}, '반영한 개선점'),
        el('td', {}, `${appliedRetro.improvement} `, el('a', { href: `#/retro/${appliedRetro.plan_id}` }, `(출처: ${appliedRetro.plan_title} 회고)`))))),
    el('p', {}, el('a', { href: `#/retro/${plan.id}` }, '→ 이 계획의 회고 보기')));

  const editForm = el('form', { class: 'card' }, el('h3', {}, '계획 수정 (수정 전 내용은 이력에 그대로 남습니다)'), planFields(plan),
    el('button', { type: 'submit' }, '수정 저장'));
  editForm.addEventListener('submit', withErrors(editForm, async d => {
    await api('PUT', `/api/plans/${plan.id}`, planBody(d));
    await render();
  }));
  const editBox = el('details', {}, el('summary', {}, '계획 수정하기'), editForm);

  const history = el('details', { open: revisions.length > 1 }, el('summary', {}, `수정 이력 (${revisions.length}개 버전, 1번이 최초 계획)`),
    el('table', {}, el('thead', {}, el('tr', {}, ['버전', '저장 시각', '이름', '기간', '우선순위', '성공 기준', '예상 시간'].map(h => el('th', {}, h)))),
      el('tbody', {}, revisions.map(r => el('tr', {},
        el('td', {}, r.version === 1 ? '1 (최초)' : r.version), el('td', {}, fmtDateTime(r.saved_at)),
        el('td', {}, r.snapshot.title), el('td', {}, `${r.snapshot.period_start} ~ ${r.snapshot.period_end}`),
        el('td', {}, priLabel(r.snapshot.priority)), el('td', {}, r.snapshot.success_criteria), el('td', {}, fmtMin(r.snapshot.estimated_minutes)))))));

  // 검색·필터·정렬
  const ctl = el('form', { class: 'card', id: 'task-filter' },
    el('h3', {}, '검색 · 필터 · 정렬'),
    field('검색어', el('input', { type: 'search', name: 'q', value: filters.q, placeholder: '이름·메모에서 찾기' })),
    field('상태', el('select', { name: 'status' }, [['', '전체'], ['open', '진행 중'], ['done', '완료']].map(([v, t]) => el('option', { value: v, selected: filters.status === v }, t)))),
    field('태그', el('input', { type: 'text', name: 'tag', value: filters.tag, placeholder: '예: 리추얼' })),
    field('우선순위', el('select', { name: 'priority' }, el('option', { value: '' }, '전체'), [1, 2, 3].map(p => el('option', { value: p, selected: filters.priority === String(p) }, priLabel(p))))),
    field('정렬', el('select', { name: 'sort' }, [['due_date', '마감일'], ['priority', '우선순위'], ['created_at', '등록 순서'], ['estimated_minutes', '예상 시간'], ['title', '이름']]
      .map(([v, t]) => el('option', { value: v, selected: filters.sort === v }, t)))),
    field('방향', el('select', { name: 'dir' }, [['asc', '오름차순'], ['desc', '내림차순']].map(([v, t]) => el('option', { value: v, selected: filters.dir === v }, t)))),
    el('button', { type: 'submit' }, '적용'), ' ', el('a', { href: `#/plan/${plan.id}` }, '초기화'));
  ctl.addEventListener('submit', ev => {
    ev.preventDefault();
    const d = formData(ctl);
    const s = new URLSearchParams(Object.entries(d).filter(([, v]) => v)).toString();
    location.hash = `#/plan/${plan.id}?${s}`;
  });

  const sortLine = el('p', {}, el('span', { class: 'sort-label', id: 'sort-label' }, `정렬 기준: ${sort.label}`), ' ',
    el('span', { class: 'muted' }, `${tasks.length}개 표시`));

  const table = el('table', { id: 'task-table' },
    el('thead', {}, el('tr', {}, ['번호', '할 일', '마감일', '우선순위', '태그', '예상', '상태', ''].map(h => el('th', {}, h)))),
    el('tbody', {}, tasks.map(t => taskRow(t, focus))));

  const addForm = el('form', { class: 'card', id: 'new-task' }, el('h3', {}, '할 일 추가'), taskFields({}),
    el('button', { class: 'primary', type: 'submit' }, '할 일 저장'));
  addForm.addEventListener('submit', withErrors(addForm, async d => {
    await api('POST', `/api/plans/${plan.id}/tasks`, taskBody(d));
    await render();
  }));

  $app.replaceChildren(el('h1', {}, plan.title), info, editBox, history,
    el('h2', {}, '할 일'), ctl, sortLine, tasks.length ? table : el('p', { class: 'muted' }, '조건에 맞는 할 일이 없습니다.'), addForm);
  if (focus) document.getElementById(`task-${focus}`)?.scrollIntoView({ block: 'center' });
}

function taskFields(t) {
  return [
    field('할 일', el('input', { type: 'text', name: 'title', required: true, maxLength: 200, value: t.title || '' })),
    field('메모', el('textarea', { name: 'note', maxLength: 2000, value: t.note || '' })),
    field('마감일', el('input', { type: 'date', name: 'due_date', value: t.due_date || '' })),
    field('우선순위', priSelect('priority', t.priority || 2)),
    field('태그 (쉼표로 구분)', el('input', { type: 'text', name: 'tags', value: (t.tags || []).join(', ') })),
    field('예상 시간(분)', el('input', { type: 'number', name: 'estimated_minutes', required: true, min: 0, step: 1, value: t.estimated_minutes ?? '' })),
  ];
}
function taskBody(d) {
  return { title: d.title, note: d.note, due_date: d.due_date || null, priority: Number(d.priority), tags: d.tags,
    estimated_minutes: Number(d.estimated_minutes) };
}

function completeButton(t, after) {
  // 버튼을 그릴 때 요청 키를 한 번 만든다. 두 번 눌러도 같은 키가 가므로 서버가 한 번만 저장한다.
  const key = newKey();
  const btn = el('button', { type: 'button', class: 'primary', 'data-action': 'complete' }, '완료');
  btn.addEventListener('click', async () => {
    try { await api('POST', `/api/tasks/${t.id}/complete`, {}, { 'Idempotency-Key': key }); await after(); }
    catch (e) { alertBox(btn, e.message); }
  });
  return btn;
}
function alertBox(near, s) { near.after(msg('error', s)); }

function taskRow(t, focus) {
  const reload = () => render();
  const actions = el('div', { class: 'row-actions' },
    t.status === 'done'
      ? el('button', { type: 'button', onclick: async () => { await api('POST', `/api/tasks/${t.id}/reopen`); reload(); } }, '완료 취소')
      : completeButton(t, reload),
    el('a', { href: `#/task/${t.id}` }, '실행 기록·수정'),
    el('button', { type: 'button', class: 'danger', onclick: async () => {
      if (!confirm(`"${t.title}" 할 일을 삭제할까요? (회고 집계에서 빠집니다)`)) return;
      await api('DELETE', `/api/tasks/${t.id}`); reload();
    } }, '삭제'));
  return el('tr', { id: `task-${t.id}`, class: [t.status === 'done' ? 'done-row' : '', String(t.id) === focus ? 'highlight' : ''].join(' ') },
    el('td', {}, t.id),
    el('td', {}, el('span', { class: 'title' }, t.title), t.note ? el('div', { class: 'muted' }, t.note) : null),
    el('td', {}, t.due_date || '-'),
    el('td', {}, priLabel(t.priority)),
    el('td', {}, (t.tags || []).map(g => el('span', { class: 'tag' }, g))),
    el('td', {}, fmtMin(t.estimated_minutes)),
    el('td', {}, t.status === 'done' ? '완료' : '진행 중'),
    el('td', {}, actions));
}

// ── 할 일 상세: 수정 + 실행 기록 ───────────────────────
async function renderTask(id) {
  const t = await api('GET', `/api/tasks/${encodeURIComponent(id)}`);
  const execs = await api('GET', `/api/tasks/${t.id}/executions`);

  const editForm = el('form', { class: 'card' }, el('h3', {}, '할 일 수정'), taskFields(t), el('button', { type: 'submit' }, '수정 저장'));
  editForm.addEventListener('submit', withErrors(editForm, async d => { await api('PUT', `/api/tasks/${t.id}`, taskBody(d)); await render(); }));

  const now = nowKstInput();
  const execForm = el('form', { class: 'card', id: 'new-execution' }, el('h3', {}, '실행 기록 남기기 (계획 값은 바뀌지 않습니다)'),
    field('시작 시각 (한국 시간)', el('input', { type: 'datetime-local', name: 'started_at', required: true, value: now })),
    field('종료 시각 (한국 시간)', el('input', { type: 'datetime-local', name: 'ended_at', required: true, value: now })),
    field('실제 소요 시간(분)', el('input', { type: 'number', name: 'actual_minutes', min: 0, step: 1, placeholder: '비우면 종료−시작으로 계산' })),
    field('막힘 사유', el('textarea', { name: 'blocker', maxLength: 1000, placeholder: '없으면 비워 두세요' })),
    field('메모', el('textarea', { name: 'note', maxLength: 2000 })),
    el('button', { class: 'primary', type: 'submit' }, '실행 기록 저장'));
  execForm.addEventListener('submit', withErrors(execForm, async d => {
    await api('POST', `/api/tasks/${t.id}/executions`, {
      started_at: kstInputToIso(d.started_at), ended_at: kstInputToIso(d.ended_at),
      actual_minutes: d.actual_minutes === '' ? null : Number(d.actual_minutes), blocker: d.blocker, note: d.note });
    await render();
  }));

  const total = execs.reduce((s, e) => s + e.actual_minutes, 0);
  $app.replaceChildren(
    el('p', {}, el('a', { href: `#/plan/${t.plan_id}?focus=${t.id}` }, '← 계획으로')),
    el('h1', {}, `할 일 #${t.id}: `, text(t.title)),
    el('p', {}, `상태: ${t.status === 'done' ? '완료' : '진행 중'} · 마감일 ${t.due_date || '-'} · 우선순위 ${priLabel(t.priority)} · 예상 ${fmtMin(t.estimated_minutes)} · 실제 합계 ${fmtMin(total)}`),
    el('h2', {}, `실행 기록 (${execs.length}개)`),
    execs.length
      ? el('table', { id: 'exec-table' }, el('thead', {}, el('tr', {}, ['번호', '시작', '종료', '실제 시간', '막힘 사유', '메모'].map(h => el('th', {}, h)))),
          el('tbody', {}, execs.map(e => el('tr', { id: `exec-${e.id}` }, el('td', {}, e.id), el('td', {}, fmtDateTime(e.started_at)),
            el('td', {}, fmtDateTime(e.ended_at)), el('td', {}, fmtMin(e.actual_minutes)), el('td', {}, e.blocker || '-'), el('td', {}, e.note || '')))))
      : el('p', { class: 'muted' }, '아직 실행 기록이 없습니다.'),
    execForm, el('details', {}, el('summary', {}, '할 일 수정하기'), editForm));
}

// ── 회고 ───────────────────────────────────────────────
const METRICS = [
  ['planned', '계획 수', '삭제되지 않은 할 일', m => m.planned.value],
  ['done', '완료 수', '현재 완료 상태인 할 일', m => m.done.value],
  ['delayed', '지연 수', '미완료 + 마감일이 오늘(한국)보다 앞섬', m => m.delayed.value],
  ['blocked', '막힘 수', '막힘 사유가 기록된 할 일', m => m.blocked.value],
  ['estimated', '예상 시간', '할 일 예상 시간 합계', m => fmtMin(m.estimatedMinutes.value)],
  ['actual', '실제 시간', '실행 기록 실제 시간 합계', m => fmtMin(m.actualMinutes.value)],
  ['diff', '차이', '실제 − 예상', m => `${m.diffMinutes.value > 0 ? '+' : ''}${fmtMin(m.diffMinutes.value)}`],
];

async function renderRetro(planId, metricKey) {
  const r = await api('GET', `/api/plans/${encodeURIComponent(planId)}/retro`);
  const m = r.metrics;
  const cards = el('div', { class: 'metrics' }, METRICS.map(([k, label, desc, val]) =>
    el('a', { class: `metric ${k === metricKey ? 'active' : ''}`, href: `#/retro/${r.plan.id}/${k}`, id: `metric-${k}` },
      el('span', { class: 'muted' }, label), el('span', { class: 'num' }, val(m)), el('span', { class: 'muted' }, desc))));

  const taskById = new Map(r.tasks.map(t => [String(t.id), t]));
  const execsOf = id => r.executions.filter(e => String(e.task_id) === String(id));
  const evidence = metricKey ? evidenceFor(metricKey, m, taskById, r.executions, execsOf) : el('p', { class: 'muted' }, '위의 값을 누르면 그 값을 만든 기록이 여기에 나옵니다.');

  const form = el('form', { class: 'card', id: 'new-retro' }, el('h3', {}, '개선점 한 줄 정하기'),
    field('다음 계획에 반영할 개선점', el('input', { type: 'text', name: 'improvement', required: true, maxLength: 300 })),
    el('button', { class: 'primary', type: 'submit' }, '개선점 저장'));
  form.addEventListener('submit', withErrors(form, async d => { await api('POST', `/api/plans/${r.plan.id}/retros`, d); await render(); }));

  const retroList = r.retros.length
    ? el('ul', {}, r.retros.map(x => {
        const applied = r.appliedIn.filter(p => String(p.applied_retro_id) === String(x.id));
        return el('li', {}, `#${x.id} ${fmtDateTime(x.created_at)} — `, text(x.improvement), ' ',
          applied.length
            ? el('span', {}, '→ 반영됨: ', applied.map(p => el('a', { href: `#/plan/${p.id}` }, p.title)))
            : el('a', { href: `#/?apply=${x.id}` }, '→ 이 개선점으로 다음 계획 만들기'));
      }))
    : el('p', { class: 'muted' }, '아직 정한 개선점이 없습니다.');

  $app.replaceChildren(
    el('p', {}, el('a', { href: `#/plan/${r.plan.id}` }, '← 계획으로')),
    el('h1', {}, '회고: ', text(r.plan.title)),
    el('p', { class: 'muted' }, `기준일(오늘, 한국): ${r.today} · 집계는 매번 원본 할 일·실행 기록에서 다시 계산합니다.`),
    cards, el('h2', {}, '근거 기록'), evidence, el('h2', {}, '개선점'), retroList, form);
  if (metricKey) document.getElementById('evidence')?.scrollIntoView({ block: 'start' });
}

function evidenceFor(key, m, taskById, executions, execsOf) {
  const taskTable = ids => ids.length
    ? el('table', {}, el('thead', {}, el('tr', {}, ['할 일', '상태', '마감일', '예상', '실행 기록'].map(h => el('th', {}, h)))),
        el('tbody', {}, ids.map(id => { const t = taskById.get(String(id)); return el('tr', {},
          el('td', {}, el('a', { href: `#/task/${t.id}` }, `#${t.id} `, text(t.title))), el('td', {}, t.status === 'done' ? '완료' : '진행 중'),
          el('td', {}, t.due_date || '-'), el('td', {}, fmtMin(t.estimated_minutes)), el('td', {}, `${execsOf(t.id).length}개`)); })))
    : el('p', { class: 'muted' }, '해당하는 기록이 없습니다 (값 0).');
  const execTable = list => list.length
    ? el('table', {}, el('thead', {}, el('tr', {}, ['실행 기록', '할 일', '시작', '실제 시간', '막힘 사유'].map(h => el('th', {}, h)))),
        el('tbody', {}, list.map(e => { const t = taskById.get(String(e.task_id)); return el('tr', {},
          el('td', {}, el('a', { href: `#/task/${e.task_id}` }, `#${e.id}`)), el('td', {}, t ? t.title : '(삭제된 할 일)'),
          el('td', {}, fmtDateTime(e.started_at)), el('td', {}, fmtMin(e.actual_minutes)), el('td', {}, e.blocker || '-')); })))
    : el('p', { class: 'muted' }, '해당하는 실행 기록이 없습니다 (값 0).');
  const pick = ids => executions.filter(e => ids.map(String).includes(String(e.id)));

  let body;
  switch (key) {
    case 'planned': body = taskTable(m.planned.taskIds); break;
    case 'done': body = taskTable(m.done.taskIds); break;
    case 'delayed': body = taskTable(m.delayed.taskIds); break;
    case 'blocked': body = [taskTable(m.blocked.taskIds), execTable(pick(m.blocked.executionIds))]; break;
    case 'estimated': body = taskTable(m.estimatedMinutes.taskIds); break;
    case 'actual': body = execTable(pick(m.actualMinutes.executionIds)); break;
    case 'diff': body = [el('p', {}, `실제 ${fmtMin(m.actualMinutes.value)} − 예상 ${fmtMin(m.estimatedMinutes.value)} = ${fmtMin(m.diffMinutes.value)}`),
      el('h3', {}, '예상 시간의 근거'), taskTable(m.estimatedMinutes.taskIds), el('h3', {}, '실제 시간의 근거'), execTable(pick(m.actualMinutes.executionIds))]; break;
    default: body = el('p', {}, '알 수 없는 항목입니다.');
  }
  const label = (METRICS.find(x => x[0] === key) || [])[1] || key;
  return el('section', { class: 'card', id: 'evidence' }, el('h3', {}, `「${label}」의 근거`), body);
}

render();
