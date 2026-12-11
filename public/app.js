// Plan-Do-See 다이어리 화면.
// 보안 규칙: 사용자가 입력한 값은 항상 textContent / value로만 넣는다(innerHTML 사용 금지 → 스크립트가 실행되지 않음).
'use strict';

const $appEl = document.getElementById('app');
// null·false 값은 화면에 넣지 않는다("null" 글자가 보이는 것 방지).
const clean = xs => xs.flat().filter(x => x !== null && x !== undefined && x !== false);
const $app = { replaceChildren: (...xs) => $appEl.replaceChildren(...clean(xs)) };

// 달력 화면 틀: 왼쪽 달력 + 오른쪽에서 미끄러져 나오는 날짜 패널.
// 틀은 한 번 만들고 내용만 바꾸므로, 패널이 열린 상태에서 다시 그려도 애니메이션이 반복되지 않는다.
function calendarShell() {
  let layout = document.getElementById('layout');
  if (!layout) {
    layout = el('div', { id: 'layout', class: 'layout' },
      el('div', { id: 'cal-pane', class: 'cal-pane' },
        el('div', { id: 'cal-body' }),
        el('section', { id: 'plan-sheet', class: 'plan-sheet', 'aria-label': '계획 패널' })),
      el('aside', { id: 'side-panel', class: 'side-panel', 'aria-label': '날짜 패널' }));
    $appEl.replaceChildren(layout);
  }
  return {
    layout,
    pane: { replaceChildren: (...xs) => document.getElementById('cal-body').replaceChildren(...clean(xs)) },
    panel: { replaceChildren: (...xs) => document.getElementById('side-panel').replaceChildren(...clean(xs)) },
    sheet: { replaceChildren: (...xs) => document.getElementById('plan-sheet').replaceChildren(...clean(xs)) },
  };
}
// 계획 패널: 달력이 위로 좁아지고 아래에서 계획 패널이 올라온다.
function setSheetOpen(open) {
  const layout = document.getElementById('layout');
  if (!layout) return;
  if (open && !layout.classList.contains('plan-open')) {
    requestAnimationFrame(() => requestAnimationFrame(() => layout.classList.add('plan-open')));
    // 줄어든 달력이 화면 위쪽에 오고 그 아래로 계획 패널이 보이도록 부드럽게 이동
    setTimeout(() => document.querySelector('#cal-body .cal-head')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 420);
  } else if (!open) {
    layout.classList.remove('plan-open');
  }
}
function setPanelOpen(open) {
  const layout = document.getElementById('layout');
  if (!layout) return;
  if (open && !layout.classList.contains('open')) {
    // 닫힌 상태를 한 번 그린 뒤 열어야 미끄러지는 전환이 보인다.
    requestAnimationFrame(() => requestAnimationFrame(() => layout.classList.add('open')));
  } else if (!open) {
    layout.classList.remove('open');
  }
}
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
  for (const c of children.flat(Infinity)) {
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
  // 로그인이 풀렸으면(로그아웃·만료·비밀번호 변경) 로그인 화면으로 보낸다.
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    me = null;
    updateHeader();
    if (!location.hash.startsWith('#/login')) location.hash = '#/login';
  }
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

// 눌렀다는 것이 보이도록: 누르는 순간 색이 바뀌고(:active), 처리 중에는 노란 '처리 중' 상태,
// 끝나면 화면 아래에 초록(성공) 또는 빨강(실패) 알림이 잠깐 뜬다.
function toast(text_, kind = 'ok') {
  let box = document.getElementById('toasts');
  if (!box) { box = el('div', { id: 'toasts', class: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
  const t = el('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, kind === 'ok' ? '✓ ' : '! ', text_);
  box.append(t);
  setTimeout(() => t.classList.add('hide'), 2200);
  setTimeout(() => t.remove(), 2700);
}
async function busy(btn, fn, okText) {
  if (!btn || btn.classList.contains('is-busy')) return;
  const label = btn.textContent;
  btn.classList.add('is-busy'); btn.disabled = true; btn.setAttribute('aria-busy', 'true');
  btn.textContent = '처리 중…';
  try {
    await fn();
    if (okText) toast(okText, 'ok');
    btn.classList.remove('is-busy'); btn.classList.add('is-ok'); btn.textContent = '✓ ' + label;
  } catch (e) {
    btn.classList.remove('is-busy'); btn.classList.add('is-error'); btn.textContent = label;
    toast(e.message, 'error');
    setTimeout(() => btn.classList.remove('is-error'), 900);
    throw e;
  } finally {
    btn.disabled = false; btn.removeAttribute('aria-busy');
    setTimeout(() => { if (btn.isConnected) { btn.classList.remove('is-ok'); btn.textContent = label; } }, 1200);
  }
}

function withErrors(form, fn, okText = '저장했어요') {
  return async ev => {
    ev.preventDefault();
    const box = form.querySelector('.form-msg') || form.appendChild(el('div', { class: 'form-msg' }));
    box.replaceChildren();
    const btn = ev.submitter || form.querySelector('button[type=submit]');
    try { await busy(btn, () => fn(formData(form)), okText); }
    catch (e) { box.replaceChildren(msg('error', e.message)); }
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

// ── 로그인 상태 ────────────────────────────────────────
let me = null;          // { user, session } — 서버의 /api/auth/me 응답
function updateHeader() {
  const nav = document.getElementById('main-nav');
  const box = document.getElementById('user-box');
  nav.hidden = !me;
  box.hidden = !me;
  if (!me) { box.replaceChildren(); return; }
  const out = el('button', { type: 'button', id: 'logout-btn' }, '로그아웃');
  out.addEventListener('click', () => busy(out, logout).catch(() => {}));
  box.replaceChildren(el('a', { href: '#/account', class: 'chip', id: 'whoami' }, `👤 ${me.user.username}`), out);
}
async function logout() {
  await api('POST', '/api/auth/logout', {});
  me = null;
  updateHeader();
  location.hash = '#/login';
}

async function render() {
  const { parts, q } = parseHash();
  if (!me) {
    try { me = await api('GET', '/api/auth/me'); } catch { me = null; }
    updateHeader();
  }
  if (!me) { renderLogin(parts[1] === 'signup'); return; }
  if (parts[0] === 'login') { location.hash = '#/'; return; }
  try {
    if (parts[0] === 'observe') await renderObserve();
    else if (parts[0] === 'account') await renderAccount();
    else if (parts[0] === 'plan' && parts[1]) await renderPlan(parts[1], q);
    else if (parts[0] === 'retro' && parts[1]) await renderRetro(parts[1], parts[2]);
    else if (parts[0] === 'task' && parts[1]) await renderTask(parts[1]);
    else if (parts[0] === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(parts[1] || '')) { await renderCalendar(parts[1].slice(0, 7), q, parts[1]); setSheetOpen(false); await renderDay(parts[1], parts[2]); }
    else if (parts[0] === 'plans') await renderHome(q);
    else if (parts[0] === 'plan-new') { await renderCalendar(q.get('month'), q, null); setPanelOpen(false); await renderPlanSheet(null, q.get('apply'), q.get('month')); }
    else if (parts[0] === 'plan-sheet' && parts[1]) {
      const g = await api('GET', `/api/plans/${encodeURIComponent(parts[1])}`);
      const month = q.get('month') || g.plan.period_start.slice(0, 7);
      await renderCalendar(month, q, null, g.plan); setPanelOpen(false); await renderPlanSheet(g, null, month);
    }
    else { await renderCalendar(parts[0] === 'cal' ? parts[1] : null, q, null); setPanelOpen(false); setSheetOpen(false); }
  } catch (e) {
    $app.replaceChildren(msg('error', e.message), el('p', {}, el('a', { href: '#/' }, '처음으로')));
  }
}
window.addEventListener('hashchange', render);

// 새 버전 알림: 페이지를 연 뒤 새로 배포되면, 열려 있던 화면은 예전 코드로 계속 돌기 때문에 새로고침을 권한다.
let loadedVersion = null, lastVersionCheck = 0;
async function checkVersion() {
  if (Date.now() - lastVersionCheck < 60000) return;
  lastVersionCheck = Date.now();
  try {
    const h = await fetch('/api/health', { cache: 'no-store' }).then(r => r.json());
    if (!h.version) return;
    if (!loadedVersion) { loadedVersion = h.version; return; }
    if (h.version !== loadedVersion && !document.getElementById('update-bar')) {
      const bar = el('div', { id: 'update-bar', class: 'update-bar', role: 'status' },
        '새 버전이 배포됐어요. 새로고침하면 바뀐 기능을 쓸 수 있어요. ',
        el('button', { type: 'button', class: 'primary', onclick: () => location.reload() }, '새로고침'));
      document.body.prepend(bar);
    }
  } catch { /* 알림은 보조 기능이라 실패해도 무시 */ }
}
window.addEventListener('hashchange', checkVersion);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkVersion(); });
setInterval(checkVersion, 120000);
checkVersion();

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

  $app.replaceChildren(el('h1', {}, '계획 목록'), list, form);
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
  const editBox = el('details', {}, el('summary', {}, '계획 수정하기'), editForm,
    el('section', { class: 'card' }, el('h3', {}, '계획 삭제'), planDeleteBox(plan, async () => { location.hash = '#/'; })));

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
  const btn = el('button', { type: 'button', class: 'ok-btn', 'data-action': 'complete' }, '완료');
  btn.addEventListener('click', () => busy(btn, async () => {
    await api('POST', `/api/tasks/${t.id}/complete`, {}, { 'Idempotency-Key': key });
    await after();
  }, `"${t.title}" 완료`).catch(() => {}));
  return btn;
}
function reopenButton(t, after) {
  const btn = el('button', { type: 'button', 'data-action': 'reopen' }, '완료 취소');
  btn.addEventListener('click', () => busy(btn, async () => { await api('POST', `/api/tasks/${t.id}/reopen`); await after(); }, '완료를 취소했어요').catch(() => {}));
  return btn;
}

// 앞으로 할(아직 하지 않은) 일은 바로 지우고, 지난 일·완료한 일은 회고 숫자가 바뀐다는 점을 한 번 더 알린다.
function deleteButton(t, after) {
  const btn = el('button', { type: 'button', class: 'danger', 'data-action': 'delete' }, '삭제');
  btn.addEventListener('click', () => {
    const past = t.due_date && t.due_date < todayKST();
    const warn = t.status === 'done' || past
      ? `"${t.title}"은(는) ${t.status === 'done' ? '이미 완료한' : '마감일이 지난'} 일입니다.\n삭제하면 회고의 계획·완료·지연 수에서 빠집니다. 그래도 삭제할까요?`
      : `아직 하지 않은 "${t.title}" 할 일을 삭제할까요?`;
    if (!confirm(warn)) return;
    busy(btn, async () => { await api('DELETE', `/api/tasks/${t.id}`); await after(); }, '삭제했어요').catch(() => {});
  });
  return btn;
}
const todayKST = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

function taskRow(t, focus) {
  const reload = () => render();
  const actions = el('div', { class: 'row-actions' },
    t.status === 'done'
      ? reopenButton(t, reload)
      : completeButton(t, reload),
    el('a', { href: `#/task/${t.id}` }, '실행 기록·수정'),
    deleteButton(t, reload));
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
    el('p', {}, el('a', { href: `#/plan/${t.plan_id}?focus=${t.id}` }, '← 계획으로'),
      t.due_date ? [' · ', el('a', { href: `#/day/${t.due_date}` }, `← ${t.due_date} 날짜로`)] : null),
    el('h1', {}, `할 일 #${t.id}: `, text(t.title)),
    el('p', {}, `상태: ${t.status === 'done' ? '완료' : '진행 중'} · 마감일 ${t.due_date || '-'} · 우선순위 ${priLabel(t.priority)} · 예상 ${fmtMin(t.estimated_minutes)} · 실제 합계 ${fmtMin(total)}`),
    el('h2', {}, `실행 기록 (${execs.length}개)`),
    execs.length
      ? el('ul', { class: 'item-list', id: 'exec-table' }, execs.map(e => execItem({ ...e, task_title: t.title }, kstDate(e.started_at), true)))
      : el('p', { class: 'empty' }, '아직 실행 기록이 없습니다.'),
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
            : el('a', { href: `#/plan-new?apply=${x.id}` }, '→ 이 개선점으로 다음 계획 만들기'));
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

// ── 달력 (첫 화면) ─────────────────────────────────────
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = ymd => new Date(ymd + 'T00:00:00Z').getUTCDay();
const statusClass = (t, today) => t.status === 'done' ? 'st-done' : (t.due_date && t.due_date < today ? 'st-late' : 'st-open');
const monthShift = (ym, n) => { const d = new Date(ym + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

async function renderCalendar(month, q, selectedDay, selectedPlan) {
  const shell = calendarShell();
  const today = todayKST();
  const ym = /^\d{4}-\d{2}$/.test(month || '') ? month : today.slice(0, 7);
  const first = `${ym}-01`;
  const prevMonth = monthShift(ym, -1);
  const nextMonth = monthShift(ym, 1);
  const lastDay = addDays(`${nextMonth}-01`, -1);
  const gridStart = addDays(first, -weekday(first));
  const gridEnd = addDays(lastDay, 6 - weekday(lastDay));
  const c = await api('GET', `/api/calendar?from=${gridStart}&to=${gridEnd}`);

  const byDay = new Map();
  for (const t of c.tasks) { if (!byDay.has(t.due_date)) byDay.set(t.due_date, []); byDay.get(t.due_date).push(t); }
  const execBy = new Map(c.execDays.map(x => [x.day, x]));
  const retroBy = new Set(c.dayRetros.map(x => x.retro_date));

  const cells = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) {
    const tasks = byDay.get(d) || [];
    const ex = execBy.get(d);
    const inPlan = c.plans.some(p => p.period_start <= d && d <= p.period_end);
    const inSel = selectedPlan && selectedPlan.period_start <= d && d <= selectedPlan.period_end;
    cells.push(el('a', { href: `#/day/${d}`, id: `cal-${d}`,
      class: ['cal-cell', d.slice(0, 7) !== ym ? 'other-month' : '', d === today ? 'today' : '', d === selectedDay ? 'selected' : '', inSel ? 'plan-sel' : '', inPlan ? 'in-plan' : '', weekday(d) === 0 ? 'sun' : '', weekday(d) === 6 ? 'sat' : ''].join(' ') },
      el('span', { class: 'cal-date' }, Number(d.slice(8))),
      tasks.slice(0, 4).map(t => el('span', { class: `cal-task ${statusClass(t, today)}` }, t.status === 'done' ? '✓ ' : '', text(t.title))),
      tasks.length > 4 ? el('span', { class: 'muted' }, `+${tasks.length - 4}개`) : null,
      (ex || retroBy.has(d)) ? el('span', { class: 'cal-meta' }, ex ? `기록 ${ex.count}` : '', ex && retroBy.has(d) ? ' · ' : '', retroBy.has(d) ? '회고 ✎' : '') : null));
  }

  const planChips = c.plans.length
    ? el('p', { class: 'plan-chips' }, '이 달의 계획: ', c.plans.map(p => el('a', { class: `chip ${selectedPlan && String(selectedPlan.id) === String(p.id) ? 'chip-on' : ''}`, href: `#/plan-sheet/${p.id}?month=${ym}`, title: '눌러서 계획 보기·수정·삭제' }, text(p.title), ` (${p.period_start.slice(5)}~${p.period_end.slice(5)})`)))
    : el('p', { class: 'muted' }, '이 달에 걸친 계획이 없습니다. 위의 "＋ 새 계획"으로 먼저 계획을 만들어 주세요.');

  const undated = c.undated.length
    ? el('section', { class: 'card' }, el('h3', {}, '마감일 없는 할 일'),
        el('ul', {}, c.undated.map(t => el('li', {}, el('a', { href: `#/task/${t.id}` }, text(t.title)), el('span', { class: 'muted' }, ` · ${t.plan_title}`)))))
    : null;

  shell.pane.replaceChildren(
    el('div', { class: 'cal-head' },
      el('a', { href: `#/cal/${prevMonth}`, class: 'btn' }, '◀ 이전 달'),
      el('h1', {}, `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`),
      el('a', { href: `#/cal/${nextMonth}`, class: 'btn' }, '다음 달 ▶'),
      el('a', { href: `#/cal/${today.slice(0, 7)}`, class: 'btn' }, '오늘'),
      el('a', { href: `#/plan-new?month=${ym}`, class: 'btn primary new-plan-btn', id: 'new-plan-btn' }, '＋ 새 계획')),
    planChips,
    el('p', { class: 'muted' }, '날짜 칸을 누르면 그날의 할 일 추가·완료·삭제, 실행 기록, 회고를 입력하고 고칠 수 있습니다. ',
      el('span', { class: 'cal-task st-open' }, '할 예정'), ' ', el('span', { class: 'cal-task st-done' }, '✓ 완료'), ' ', el('span', { class: 'cal-task st-late' }, '마감 지남')),
    el('div', { class: 'cal-grid' }, WD.map((w, i) => el('div', { class: `cal-wd ${i === 0 ? 'sun' : ''} ${i === 6 ? 'sat' : ''}` }, w)), cells),
    undated);
}

// ── 실행 기록 시각 입력: 시작 + 걸린 시간 → 종료 자동 계산 ──
const hm = iso => fmtDateTime(iso).slice(-5);
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toHM = n => { n = ((n % 1440) + 1440) % 1440; return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };
const nowHM = () => nowKstInput().slice(11, 16);

function execTimeFields(v) {
  return [
    field('시작 시각', el('input', { type: 'time', name: 'start', required: true, value: v.start || '' })),
    field('걸린 시간(분)', el('input', { type: 'number', name: 'actual_minutes', min: 0, step: 1, required: true, value: v.minutes ?? '', placeholder: '예: 30' })),
    field('종료 시각 (자동 계산, 고쳐도 됨)', el('input', { type: 'time', name: 'end', required: true, value: v.end || '' })),
    el('div', { class: 'time-help' },
      el('button', { type: 'button', 'data-now': 'end' }, '방금 끝났어요 (종료 = 지금)'),
      el('span', { class: 'muted time-preview' }, '')),
  ];
}
function wireExecTimes(form, date) {
  const st = form.querySelector('[name=start]'), en = form.querySelector('[name=end]'), mi = form.querySelector('[name=actual_minutes]');
  const preview = form.querySelector('.time-preview');
  const show = () => {
    if (st.value && en.value) {
      const diff = toMin(en.value) - toMin(st.value);
      preview.textContent = diff > 0 ? `${st.value} → ${en.value} (${diff}분)` : (diff === 0 ? '⚠ 시작과 종료가 같아요' : '⚠ 종료가 시작보다 빨라요');
      preview.classList.toggle('warn', diff <= 0);
    } else preview.textContent = '';
  };
  const fromStartMin = () => { if (st.value && mi.value !== '') en.value = toHM(toMin(st.value) + Number(mi.value)); show(); };
  const fromEnd = () => {
    if (st.value && en.value) mi.value = Math.max(0, toMin(en.value) - toMin(st.value));
    else if (en.value && mi.value !== '') st.value = toHM(toMin(en.value) - Number(mi.value));
    show();
  };
  st.addEventListener('input', fromStartMin);
  mi.addEventListener('input', fromStartMin);
  en.addEventListener('input', fromEnd);
  form.querySelector('[data-now=end]').addEventListener('click', () => { en.value = nowHM(); fromEnd(); });
  form.addEventListener('submit', ev => {
    if (st.value && en.value && toMin(en.value) <= toMin(st.value) && Number(mi.value) > 0) {
      ev.preventDefault(); ev.stopImmediatePropagation();
      toast('시작 시각과 종료 시각을 확인해 주세요', 'error');
      st.focus();
    }
  }, true);
  show();
}
function execBody(x, date) {
  return { started_at: kstInputToIso(`${date}T${x.start}`), ended_at: kstInputToIso(`${date}T${x.end}`),
    actual_minutes: x.actual_minutes === '' ? null : Number(x.actual_minutes), blocker: x.blocker, note: x.note };
}

const kstDate = iso => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso));
function execItem(e, date, showDate = false) {
  const li = el('li', { class: 'item', id: `exec-${e.id}` },
    el('div', { class: 'item-main' },
      el('span', { class: 'time' }, showDate ? `${date.slice(5).replace('-', '/')} ` : '', `${hm(e.started_at)}–${hm(e.ended_at)}`),
      el('a', { href: `#/task/${e.task_id}`, class: 'title' }, e.task_title),
      el('span', { class: 'item-status' }, fmtMin(e.actual_minutes), e.version > 1 ? ` · 수정 ${e.version - 1}회` : '')),
    e.blocker ? el('div', { class: 'blocker' }, '막힘: ', text(e.blocker)) : null,
    e.note ? el('div', { class: 'muted' }, e.note) : null);
  const editBtn = el('button', { type: 'button', 'data-action': 'edit-exec' }, '수정');
  editBtn.addEventListener('click', () => {
    if (li.querySelector('form')) { li.querySelector('form').remove(); return; }
    const f = el('form', { class: 'card inline-edit' }, el('h3', {}, '실행 기록 수정 (고치기 전 값은 이력에 남아요)'),
      execTimeFields({ start: hm(e.started_at), end: hm(e.ended_at), minutes: e.actual_minutes }),
      field('막힘 사유', el('input', { type: 'text', name: 'blocker', maxLength: 1000, value: e.blocker || '' })),
      field('메모', el('input', { type: 'text', name: 'note', maxLength: 2000, value: e.note || '' })),
      el('button', { class: 'primary', type: 'submit' }, '수정 저장'));
    wireExecTimes(f, date);
    f.addEventListener('submit', withErrors(f, async x => {
      await api('PUT', `/api/executions/${e.id}`, execBody(x, date));
      await render();
    }, '실행 기록을 수정했어요'));
    li.append(f);
    f.querySelector('[name=start]').focus();
  });
  const delBtn = el('button', { type: 'button', class: 'danger', 'data-action': 'delete-exec' }, '삭제');
  delBtn.addEventListener('click', () => {
    if (!confirm(`${hm(e.started_at)}–${hm(e.ended_at)} "${e.task_title}" 실행 기록을 삭제할까요?\n회고의 실제 시간에서 빠집니다. (잘못 넣은 중복 기록 정리용)`)) return;
    busy(delBtn, async () => { await api('DELETE', `/api/executions/${e.id}`); await render(); }, '실행 기록을 삭제했어요').catch(() => {});
  });
  li.append(el('div', { class: 'row-actions' }, editBtn, delBtn));
  return li;
}

// ── 계획 패널 (아래에서 올라옴) ────────────────────────
function planState(plan, today) {
  if (plan.period_start > today) return { key: 'future', label: '시작 전' };
  if (plan.period_end < today) return { key: 'past', label: '지난 계획' };
  return { key: 'active', label: '진행 중' };
}

// 시작 전 계획은 확인 한 번으로 삭제, 이미 시작했거나 지난 계획은 이름을 똑같이 입력해야 삭제(서버도 같은 규칙).
function planDeleteBox(plan, afterDelete) {
  const st = planState(plan, todayKST());
  if (st.key === 'future') {
    const btn = el('button', { type: 'button', class: 'danger', id: 'plan-delete' }, '계획 삭제');
    btn.addEventListener('click', () => {
      if (!confirm(`아직 시작하지 않은 계획 "${plan.title}"을(를) 삭제할까요?\n이 계획에 속한 할 일도 함께 숨겨집니다.`)) return;
      busy(btn, async () => { await api('DELETE', `/api/plans/${plan.id}`, {}); await afterDelete(); }, '계획을 삭제했어요').catch(() => {});
    });
    return el('div', { class: 'delete-box' }, el('p', { class: 'muted' }, '아직 시작하지 않은 계획이라 바로 삭제할 수 있어요.'), btn);
  }
  const input = el('input', { type: 'text', id: 'plan-delete-confirm', placeholder: plan.title, autocomplete: 'off' });
  const btn = el('button', { type: 'button', class: 'danger', id: 'plan-delete', disabled: true }, '이름 확인 후 삭제');
  input.addEventListener('input', () => { btn.disabled = input.value.trim() !== plan.title; });
  btn.addEventListener('click', () => busy(btn, async () => {
    await api('DELETE', `/api/plans/${plan.id}`, { confirm_title: input.value });
    await afterDelete();
  }, '계획을 삭제했어요').catch(() => {}));
  return el('div', { class: 'delete-box locked' },
    el('p', {}, `🔒 ${st.label}인 계획은 실제 기록(할 일·실행 기록·회고)이 걸려 있어 쉽게 지울 수 없어요.`),
    el('p', { class: 'muted' }, '정말 지우려면 아래에 계획 이름을 똑같이 입력하세요. 삭제하면 이 계획의 할 일도 회고 집계에서 빠집니다.'),
    field('계획 이름 입력', input), btn);
}

async function renderPlanSheet(g, applyId, month) {
  const shell = calendarShell();
  const today = todayKST();
  const closeHref = `#/cal/${month || today.slice(0, 7)}`;
  const head = (title, badge) => el('div', { class: 'sheet-head' },
    el('span', { class: 'sheet-grip', 'aria-hidden': 'true' }),
    el('h2', {}, title, badge),
    el('a', { href: closeHref, class: 'btn icon close', title: '닫기', 'aria-label': '계획 패널 닫기' }, '✕'));

  if (!g) {
    const retros = await api('GET', '/api/retros');
    const form = el('form', { class: 'card', id: 'new-plan' },
      el('h3', {}, '새 계획 등록'),
      planFields({ period_start: today, period_end: today }),
      field('반영할 개선점', el('select', { name: 'applied_retro_id' },
        el('option', { value: '' }, '(없음)'),
        retros.map(r => el('option', { value: r.id, selected: String(r.id) === String(applyId) }, `#${r.id} ${r.plan_title}: ${r.improvement}`)))),
      el('button', { class: 'primary', type: 'submit' }, '계획 저장'));
    form.addEventListener('submit', withErrors(form, async d => {
      const p = await api('POST', '/api/plans', planBody(d, { applied_retro_id: d.applied_retro_id || null }));
      location.hash = `#/plan-sheet/${p.id}`;
    }, '계획을 저장했어요'));
    shell.sheet.replaceChildren(head('새 계획', null), form);
    setSheetOpen(true);
    return;
  }

  const { plan, revisions, appliedRetro } = g;
  const st = planState(plan, today);
  const { tasks } = await api('GET', `/api/plans/${plan.id}/tasks`);
  const done = tasks.filter(t => t.status === 'done').length;

  const otherRetros = (await api('GET', '/api/retros')).filter(r => String(r.plan_id) !== String(plan.id));
  const editForm = el('form', { class: 'card', id: 'edit-plan' }, el('h3', {}, '계획 수정 (수정 전 내용은 이력에 남아요)'), planFields(plan),
    field('반영할 개선점 (다른 계획의 회고)', el('select', { name: 'applied_retro_id' },
      el('option', { value: '' }, '(없음)'),
      otherRetros.map(r => el('option', { value: r.id, selected: String(r.id) === String(plan.applied_retro_id) }, `#${r.id} ${r.plan_title}: ${r.improvement}`)))),
    el('button', { class: 'primary', type: 'submit' }, '수정 저장'));
  editForm.addEventListener('submit', withErrors(editForm, async d => {
    await api('PUT', `/api/plans/${plan.id}`, planBody(d, { applied_retro_id: d.applied_retro_id || null }));
    await render();
  }, '계획을 수정했어요'));

  const summary = el('div', { class: 'item-meta sheet-summary' },
    el('span', { class: 'chip' }, `기간 ${plan.period_start} ~ ${plan.period_end}`),
    el('span', { class: 'chip' }, `우선 ${priLabel(plan.priority)}`),
    el('span', { class: 'chip' }, `예상 ${fmtMin(plan.estimated_minutes)}`),
    el('span', { class: 'chip' }, `할 일 ${done}/${tasks.length} 완료`),
    el('span', { class: 'chip' }, `버전 ${plan.version}`),
    appliedRetro ? el('span', { class: 'chip chip-on' }, '반영한 개선점: ', text(appliedRetro.improvement)) : null);

  const side = el('div', { class: 'sheet-side' },
    el('section', { class: 'card' }, el('h3', {}, '성공 기준'), el('p', {}, plan.success_criteria),
      appliedRetro ? el('p', { class: 'muted' }, '반영한 개선점: ', text(appliedRetro.improvement)) : null,
      el('div', { class: 'row-actions' },
        el('a', { href: `#/plan/${plan.id}` }, '할 일 목록·검색·정렬'),
        el('a', { href: `#/retro/${plan.id}` }, '계획 회고'))),
    el('section', { class: 'card' }, el('h3', {}, `수정 이력 (${revisions.length}개 버전)`),
      el('ol', { class: 'rev-list' }, revisions.map(r => el('li', {},
        el('strong', {}, r.version === 1 ? '최초' : `v${r.version}`), ` ${fmtDateTime(r.saved_at)} · `,
        text(r.snapshot.title), ` · ${r.snapshot.period_start.slice(5)}~${r.snapshot.period_end.slice(5)} · ${fmtMin(r.snapshot.estimated_minutes)}`,
        r.snapshot.applied_retro_id ? el('span', { class: 'chip chip-on' }, `개선점 #${r.snapshot.applied_retro_id} 반영`) : null)))),
    el('section', { class: 'card' }, el('h3', {}, '계획 삭제'),
      planDeleteBox(plan, async () => { location.hash = closeHref; })));

  shell.sheet.replaceChildren(
    head(plan.title, el('span', { class: `state-badge st-${st.key}` }, st.label)),
    summary,
    el('div', { class: 'sheet-grid' }, editForm, side));
  setSheetOpen(true);
}

// ── 날짜 화면: 할 일 · 실행 기록 · 그날의 회고 ──────────
async function renderDay(day, metricKey) {
  const d = await api('GET', `/api/days/${encodeURIComponent(day)}`);
  const shell = calendarShell();
  const date = d.date;
  const reload = () => render();
  const label = `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 (${WD[weekday(date)]})`;
  const isPast = date < d.today;

  // 좁은 패널에 맞게 할 일은 표 대신 카드 목록으로 보여 준다.
  const taskList = d.tasks.length
    ? el('ul', { class: 'item-list', id: 'day-tasks' }, d.tasks.map(t => el('li', { id: `task-${t.id}`, class: `item ${statusClass(t, d.today)}-item` },
        el('div', { class: 'item-main' },
          el('span', { class: `dot ${statusClass(t, d.today)}` }),
          el('span', { class: 'title' }, t.title),
          el('span', { class: 'item-status' }, t.status === 'done' ? '완료' : (isPast ? '마감 지남' : '할 예정'))),
        t.note ? el('div', { class: 'muted' }, t.note) : null,
        el('div', { class: 'item-meta' },
          el('a', { href: `#/plan/${t.plan_id}?focus=${t.id}`, class: 'chip' }, t.plan_title),
          el('span', { class: 'chip' }, `우선 ${priLabel(t.priority)}`),
          el('span', { class: 'chip' }, `예상 ${fmtMin(t.estimated_minutes)}`),
          (t.tags || []).map(g => el('span', { class: 'tag' }, g))),
        el('div', { class: 'row-actions' },
          t.status === 'done'
            ? reopenButton(t, reload)
            : completeButton(t, reload),
          el('a', { href: `#/task/${t.id}`, class: 'btn' }, '수정·기록 보기'),
          deleteButton(t, reload)))))
    : el('p', { class: 'empty' }, '이 날짜에 마감인 할 일이 없습니다.');

  const defaultPlan = d.plans[0]?.id;
  let addForm;
  if (d.allPlans.length) {
    addForm = el('form', { class: 'card', id: 'day-new-task' }, el('h3', {}, `${label}에 할 일 추가`),
      field('계획', el('select', { name: 'plan_id', required: true }, d.allPlans.map(p =>
        el('option', { value: p.id, selected: String(p.id) === String(defaultPlan) }, `${p.title} (${p.period_start.slice(5)}~${p.period_end.slice(5)})`)))),
      field('할 일', el('input', { type: 'text', name: 'title', required: true, maxLength: 200 })),
      field('메모', el('input', { type: 'text', name: 'note', maxLength: 2000 })),
      field('우선순위', priSelect('priority', 2)),
      field('태그 (쉼표로 구분)', el('input', { type: 'text', name: 'tags' })),
      field('예상 시간(분)', el('input', { type: 'number', name: 'estimated_minutes', required: true, min: 0, step: 1 })),
      el('p', { class: 'muted hint', id: 'last-actual-hint' }, '할 일 이름을 적으면, 같은 이름 할 일의 지난번 실제 시간을 여기 보여 줍니다.'),
      el('button', { class: 'primary', type: 'submit' }, '할 일 저장'));
    wireLastActual(addForm);
    addForm.addEventListener('submit', withErrors(addForm, async x => {
      await api('POST', `/api/plans/${x.plan_id}/tasks`, taskBody({ ...x, due_date: date }));
      await render();
    }, '할 일을 저장했어요'));
  } else {
    addForm = el('p', {}, '먼저 ', el('a', { href: '#/' }, '달력 아래 "새 계획 등록"'), '에서 계획을 만들어 주세요.');
  }

  let execForm = null;
  if (d.tasks.length) {
    execForm = el('form', { class: 'card', id: 'day-new-execution' }, el('h3', {}, '실행 기록 남기기 (한국 시간)'),
      field('할 일', el('select', { name: 'task_id', required: true }, d.tasks.map(t => el('option', { value: t.id }, t.title)))),
      execTimeFields({}),
      field('막힘 사유', el('input', { type: 'text', name: 'blocker', maxLength: 1000, placeholder: '없으면 비워 두세요' })),
      field('메모', el('input', { type: 'text', name: 'note', maxLength: 2000 })),
      el('button', { class: 'primary', type: 'submit' }, '실행 기록 저장'));
    wireExecTimes(execForm, date);
    execForm.addEventListener('submit', withErrors(execForm, async x => {
      await api('POST', `/api/tasks/${x.task_id}/executions`, execBody(x, date));
      await render();
    }, '실행 기록을 저장했어요'));
  }
  const execList = d.executionsThatDay.length
    ? el('ul', { class: 'item-list', id: 'day-execs' }, d.executionsThatDay.map(e => execItem(e, date)))
    : el('p', { class: 'empty' }, '이 날짜에 시작한 실행 기록이 없습니다.');

  const m = d.metrics;
  const cards = el('div', { class: 'metrics' }, METRICS.map(([k, name, desc, val]) =>
    el('a', { class: `metric ${k === metricKey ? 'active' : ''}`, href: `#/day/${date}/${k}`, id: `metric-${k}` },
      el('span', { class: 'muted' }, name), el('span', { class: 'num' }, val(m)), el('span', { class: 'muted' }, desc))));
  const taskById = new Map(d.tasks.map(t => [String(t.id), t]));
  const execsOf = id => d.executionsOfTasks.filter(e => String(e.task_id) === String(id));
  const evidence = metricKey ? evidenceFor(metricKey, m, taskById, d.executionsOfTasks, execsOf)
    : el('p', { class: 'muted' }, '숫자를 누르면 그 값을 만든 기록이 나옵니다.');

  const r = d.retro || {};
  const retroForm = el('form', { class: 'card', id: 'day-retro' },
    el('h3', {}, d.retro ? `회고 수정 (저장 ${r.version}회, 마지막 ${fmtDateTime(r.updated_at)})` : '회고 쓰기'),
    field('잘된 점', el('textarea', { name: 'good', maxLength: 2000, value: r.good || '' })),
    field('아쉬운 점', el('textarea', { name: 'bad', maxLength: 2000, value: r.bad || '' })),
    field('다음에 바꿀 점', el('textarea', { name: 'next_action', maxLength: 2000, value: r.next_action || '' })),
    el('button', { class: 'primary', type: 'submit' }, d.retro ? '회고 수정 저장' : '회고 저장'));
  retroForm.addEventListener('submit', withErrors(retroForm, async x => {
    await api('PUT', `/api/days/${date}/retro`, x);
    await render();
  }, '회고를 저장했어요'));

  let imp = null;
  if (d.plans.length) {
    const p = d.plans[0];
    imp = el('form', { class: 'card', id: 'day-improvement' }, el('h3', {}, '개선점 한 줄 → 다음 계획에 반영 (계획: ', text(p.title), ')'),
      d.improvements.length ? el('ul', {}, d.improvements.map(x => el('li', {}, `#${x.id} `, text(x.improvement), ' ',
        el('a', { href: `#/plan-new?apply=${x.id}` }, '→ 이 개선점으로 다음 계획 만들기')))) : null,
      field('개선점', el('input', { type: 'text', name: 'improvement', required: true, maxLength: 300 })),
      el('button', { type: 'submit' }, '개선점 저장'), ' ', el('a', { href: `#/retro/${p.id}` }, '계획 전체 회고 보기'));
    imp.addEventListener('submit', withErrors(imp, async x => { await api('POST', `/api/plans/${p.id}/retros`, x); await render(); }));
  }

  shell.panel.replaceChildren(
    el('div', { class: 'panel-head' },
      el('a', { href: `#/day/${addDays(date, -1)}`, class: 'btn icon', title: '전날', 'aria-label': '전날' }, '◀'),
      el('h1', {}, label, date === d.today ? el('span', { class: 'today-badge' }, '오늘') : null),
      el('a', { href: `#/day/${addDays(date, 1)}`, class: 'btn icon', title: '다음날', 'aria-label': '다음날' }, '▶'),
      el('a', { href: `#/cal/${date.slice(0, 7)}`, class: 'btn icon close', title: '닫기', 'aria-label': '패널 닫기' }, '✕')),
    el('h2', {}, '할 일 (Plan)'), taskList, addForm,
    el('h2', {}, '실행 기록 (Do)'), execList, execForm,
    el('h2', {}, '이 날의 회고 (See)'),
    el('p', { class: 'muted' }, `이 날짜가 마감인 할 일과 그 실행 기록으로 집계합니다. 기준일(오늘, 한국): ${d.today}`),
    cards, evidence, retroForm, imp);
  setPanelOpen(true);
  if (metricKey) document.getElementById('evidence')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// ── 로그인 · 회원가입 ─────────────────────────────────
function renderLogin(signupFirst) {
  const loginForm = el('form', { class: 'card auth-card', id: 'login-form' }, el('h3', {}, '로그인'),
    field('아이디', el('input', { type: 'text', name: 'username', required: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: false })),
    field('비밀번호', el('input', { type: 'password', name: 'password', required: true, autocomplete: 'current-password' })),
    el('button', { class: 'primary', type: 'submit' }, '로그인'));
  loginForm.addEventListener('submit', withErrors(loginForm, async x => {
    await api('POST', '/api/auth/login', { username: x.username, password: x.password });
    me = await api('GET', '/api/auth/me');
    updateHeader();
    location.hash = '#/';
  }, '로그인했어요'));

  const signupForm = el('form', { class: 'card auth-card', id: 'signup-form' }, el('h3', {}, '회원가입'),
    field('아이디 (영문 소문자·숫자·밑줄 3~30자)', el('input', { type: 'text', name: 'username', required: true, minLength: 3, maxLength: 30, pattern: '[A-Za-z0-9_]{3,30}', autocomplete: 'username', autocapitalize: 'none', spellcheck: false })),
    field('비밀번호 (8자 이상)', el('input', { type: 'password', name: 'password', required: true, minLength: 8, maxLength: 64, autocomplete: 'new-password' })),
    field('비밀번호 확인', el('input', { type: 'password', name: 'password2', required: true, minLength: 8, maxLength: 64, autocomplete: 'new-password' })),
    el('button', { class: 'primary', type: 'submit' }, '가입하고 시작하기'));
  signupForm.addEventListener('submit', withErrors(signupForm, async x => {
    if (x.password !== x.password2) throw new Error('비밀번호 확인이 같지 않습니다');
    await api('POST', '/api/auth/signup', { username: x.username, password: x.password });
    me = await api('GET', '/api/auth/me');
    updateHeader();
    location.hash = '#/';
  }, '가입했어요'));

  $app.replaceChildren(
    el('section', { class: 'login-page' },
      el('h1', {}, '로그인'),
      el('p', { class: 'notice', id: 'login-notice' }, '로그인한 사람만 자기 기록을 볼 수 있습니다. 다른 사람의 기록은 보이지 않습니다'),
      el('div', { class: 'auth-grid' }, signupFirst ? [signupForm, loginForm] : [loginForm, signupForm]),
      el('p', { class: 'muted' }, '비밀번호는 서버에 그대로 저장하지 않고 되돌릴 수 없는 값(bcrypt)으로 바꿔 저장합니다. 로그인은 7일 동안 유지됩니다.')));
  loginForm.querySelector('input[name=username]').focus();
}

// ── 내 계정 ────────────────────────────────────────────
async function renderAccount() {
  me = await api('GET', '/api/auth/me');
  const s = me.session;
  const pwForm = el('form', { class: 'card', id: 'password-form' }, el('h3', {}, '비밀번호 바꾸기'),
    field('지금 비밀번호', el('input', { type: 'password', name: 'current_password', required: true, autocomplete: 'current-password' })),
    field('새 비밀번호 (8자 이상)', el('input', { type: 'password', name: 'new_password', required: true, minLength: 8, maxLength: 64, autocomplete: 'new-password' })),
    field('새 비밀번호 확인', el('input', { type: 'password', name: 'new_password2', required: true, minLength: 8, maxLength: 64, autocomplete: 'new-password' })),
    el('p', { class: 'muted' }, '바꾸면 다른 기기·브라우저의 로그인은 모두 풀리고, 이 브라우저만 새로 로그인된 상태로 남습니다.'),
    el('button', { class: 'primary', type: 'submit' }, '비밀번호 바꾸기'));
  pwForm.addEventListener('submit', withErrors(pwForm, async x => {
    if (x.new_password !== x.new_password2) throw new Error('새 비밀번호 확인이 같지 않습니다');
    const r = await api('POST', '/api/auth/password', { current_password: x.current_password, new_password: x.new_password });
    toast(`다른 로그인 ${Math.max(0, r.revokedSessions - 1)}개를 끊었어요`);
    await render();
  }, '비밀번호를 바꿨어요'));

  const delForm = el('form', { class: 'card danger-card', id: 'delete-account-form' }, el('h3', {}, '계정 삭제'),
    el('p', {}, '계정을 지우면 이 계정의 계획·할 일·실행 기록·회고·5일 관찰 기록이 ', el('strong', {}, '모두 지워지고 되살릴 수 없습니다'), '. 필요하면 먼저 ',
      el('a', { href: '/api/export', download: true }, '내 데이터 전체 내보내기'), '로 파일을 받아 두세요.'),
    field('확인을 위해 아이디를 그대로 입력', el('input', { type: 'text', name: 'confirm_username', required: true, autocomplete: 'off', autocapitalize: 'none' })),
    field('비밀번호', el('input', { type: 'password', name: 'password', required: true, autocomplete: 'current-password' })),
    el('button', { class: 'danger', type: 'submit' }, '계정과 내 자료 모두 지우기'));
  delForm.addEventListener('submit', withErrors(delForm, async x => {
    await api('POST', '/api/account/delete', x);
    me = null;
    updateHeader();
    location.hash = '#/login';
  }, '계정과 자료를 모두 지웠어요'));

  $app.replaceChildren(
    el('h1', {}, '내 계정'),
    el('section', { class: 'card' },
      el('dl', { class: 'facts' },
        el('dt', {}, '아이디'), el('dd', {}, me.user.username),
        el('dt', {}, '이번 로그인 시작'), el('dd', {}, fmtDateTime(s.created_at)),
        el('dt', {}, '로그인 만료'), el('dd', {}, `${fmtDateTime(s.expires_at)} (로그인한 때부터 ${s.valid_days}일, 연장 없음)`))),
    el('p', {}, el('a', { href: '/api/export', download: true, class: 'btn' }, '내 데이터 전체 내보내기 (JSON 파일 하나)')),
    pwForm, delForm);
}

// ── 5일 관찰 ───────────────────────────────────────────
const STATUS = { ok: '정상', missing: '결측(값 없음)', outlier: '이상값(평균에서 뺌)' };
const PHASE = { before: '규칙 변경 전', after: '규칙 변경 후' };

async function renderObserve() {
  const o = await api('GET', '/api/observation');
  const D = o.defaults;
  if (!o.observation) {
    const fixed = [['지표', D.metric_name], ['단위', D.unit], ['계산 규칙', D.calc_rule], ['결측값', D.missing_rule], ['중복값', D.duplicate_rule],
      ['이상값', D.outlier_rule], ['반올림', D.rounding_rule], ['주 시작 요일', D.week_start]];
    const form = el('form', { class: 'card', id: 'observe-setup' }, el('h3', {}, '1일차: 관찰 설정 (한 번만 저장할 수 있어요)'),
      field('답하려는 질문 한 문장', el('textarea', { name: 'question', required: true, maxLength: 300, value: D.question })),
      field('지금 쓰는 계획 규칙 (2일차까지 이대로)', el('textarea', { name: 'plan_rule', required: true, maxLength: 300, value: D.plan_rule })),
      el('dl', { class: 'facts wide' }, fixed.map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', required: true, name: 'agree' }), el('span', {}, '저장하면 질문·지표·단위·계산 규칙을 바꿀 수 없다는 것을 확인했어요')),
      el('button', { class: 'primary', type: 'submit' }, '관찰 설정 저장'));
    form.addEventListener('submit', withErrors(form, async x => {
      await api('POST', '/api/observation', { question: x.question, plan_rule: x.plan_rule });
      await render();
    }, '관찰 설정을 저장했어요'));
    $app.replaceChildren(el('h1', {}, '5일 관찰'),
      el('p', {}, '서로 다른 날짜 5일 동안 다이어리를 쓰면서 지표 하나를 기록합니다. 2일차 기록 뒤, 3일차 기록 앞에 계획 규칙을 한 번만 바꾸고 전후를 비교합니다.'),
      form);
    return;
  }

  const ob = o.observation;
  const rc = o.ruleChange;
  const recs = o.records;
  const n = recs.length;
  const nextStep = n >= o.limits.maxDays ? '5일 기록을 모두 남겼어요. 아래 비교를 확인하세요.'
    : (n === o.limits.ruleChangeAfterDays && !rc) ? '2일차까지 기록했어요. 3일차 기록 전에 아래에서 계획 규칙을 바꾸세요.'
    : `다음은 ${n + 1}일차 기록입니다. 그날 할 일과 실행 기록을 다 넣은 뒤 저장하세요.`;

  const settings = el('section', { class: 'card', id: 'observe-settings' }, el('h3', {}, `1일차에 정한 것 (${fmtDateTime(ob.created_at)} 저장, 바꿀 수 없음)`),
    el('dl', { class: 'facts wide' },
      [['질문', ob.question], ['지표', ob.metric_name], ['단위', ob.unit], ['계산 규칙', ob.calc_rule], ['처음 계획 규칙', ob.plan_rule],
       ['결측값', ob.missing_rule], ['중복값', ob.duplicate_rule], ['이상값', ob.outlier_rule], ['반올림', ob.rounding_rule], ['주 시작 요일', ob.week_start]]
        .map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])));

  const ruleRow = rc ? el('tr', { class: 'rule-row', id: 'rule-change-row' }, el('td', { colSpan: 9 },
    el('strong', {}, `계획 규칙 변경 · ${fmtDateTime(rc.changed_at)}`), el('br'),
    '이전: ', text(rc.old_rule), el('br'), '이후: ', text(rc.new_rule), el('br'), '이유: ', text(rc.reason))) : null;
  const rows = [];
  recs.forEach((r, i) => {
    if (rc && r.phase === 'after' && (i === 0 || recs[i - 1].phase === 'before')) rows.push(ruleRow);
    rows.push(el('tr', { class: r.status !== 'ok' ? 'excluded-row' : '' },
      el('td', {}, `${i + 1}일차`),
      el('td', {}, el('a', { href: `#/day/${r.record_date}` }, `${r.record_date} (${WD[weekday(r.record_date)]})`)),
      el('td', {}, `${r.week} 주`),
      el('td', {}, PHASE[r.phase]),
      el('td', { class: 'num-cell' }, `${r.actual_minutes}`),
      el('td', { class: 'num-cell' }, `${r.estimated_minutes}`),
      el('td', { class: 'num-cell strong' }, r.value === null ? '—' : `${r.value}%`),
      el('td', {}, STATUS[r.status]),
      el('td', { class: 'muted' }, `할 일 #${r.task_ids.join(', #') || '없음'} / 실행 #${r.execution_ids.join(', #') || '없음'}`,
        el('br'), `저장 ${r.version}회 · ${fmtDateTime(r.updated_at)}`)));
  });
  if (rc && !recs.some(r => r.phase === 'after')) rows.push(ruleRow);
  const table = n ? el('table', { id: 'observe-records' },
    el('thead', {}, el('tr', {}, ['일차', '날짜 (한국)', '주 (월요일 시작)', '구간', '실제 합(분)', '예상 합(분)', '값', '상태', '근거'].map(h => el('th', {}, h)))),
    el('tbody', {}, rows)) : el('p', { class: 'empty' }, '아직 기록이 없습니다.');

  const pv = o.preview;
  const saveForm = n < o.limits.maxDays || recs.some(r => r.record_date === o.today) ? el('form', { class: 'card', id: 'observe-save' },
    el('h3', {}, '오늘 기록 남기기'),
    el('p', { class: 'muted' }, `오늘(${o.today}) 다이어리 기록으로 계산한 값: `,
      el('strong', {}, pv.valueTenths === null ? '결측(조건에 맞는 할 일 없음)' : `${pv.value}% = 실제 ${pv.actual}분 ÷ 예상 ${pv.estimated}분 × 100`),
      pv.status === 'outlier' ? ' — 이상값 범위' : ''),
    field('날짜 (오늘 또는 지난 날짜)', el('input', { type: 'date', name: 'date', value: o.today, max: o.today, required: true })),
    field('메모 (선택)', el('input', { type: 'text', name: 'note', maxLength: 500 })),
    el('p', { class: 'muted' }, '값은 직접 넣지 않고, 그 날짜의 할 일·실행 기록으로 서버가 계산합니다. 같은 날짜를 다시 저장하면 그 줄을 다시 계산합니다(이전 값은 이력에 남음).'),
    el('button', { class: 'primary', type: 'submit' }, '이 날짜 기록 저장')) : null;
  if (saveForm) saveForm.addEventListener('submit', withErrors(saveForm, async x => {
    await api('POST', '/api/observation/records', { date: x.date, note: x.note });
    await render();
  }, '관찰 기록을 저장했어요'));

  let ruleForm = null;
  if (!rc && n === o.limits.ruleChangeAfterDays) {
    ruleForm = el('form', { class: 'card', id: 'observe-rule-change' }, el('h3', {}, '계획 규칙 바꾸기 (한 번만, 3일차 기록 전)'),
      el('p', {}, '지금 규칙: ', text(ob.plan_rule)),
      field('바뀐 계획 규칙', el('textarea', { name: 'new_rule', required: true, maxLength: 300, value: D.new_rule })),
      field('바꾸는 이유', el('textarea', { name: 'reason', required: true, maxLength: 500, placeholder: '1·2일차 기록에서 본 것을 바탕으로 적어 주세요' })),
      el('button', { class: 'primary', type: 'submit' }, '규칙 바꾸기 저장'));
    ruleForm.addEventListener('submit', withErrors(ruleForm, async x => {
      await api('POST', '/api/observation/rule-change', { new_rule: x.new_rule, reason: x.reason });
      await render();
    }, '계획 규칙을 바꿨어요'));
  }

  const S = o.summary;
  const sumRow = (name, p) => el('tr', {},
    el('td', {}, name), el('td', { class: 'num-cell' }, `${p.days}일`), el('td', { class: 'num-cell' }, `${p.counted}일 (뺀 날 ${p.excluded}일)`),
    el('td', { class: 'num-cell' }, p.sum ? `${p.sum}%` : '—'), el('td', { class: 'num-cell strong' }, p.avg ? `${p.avg}%` : '—'),
    el('td', { class: 'muted' }, p.handCalc), el('td', { class: 'num-cell' }, `${p.actualMinutes} / ${p.estimatedMinutes}`));
  const compare = el('section', { class: 'card', id: 'observe-compare' }, el('h3', {}, '규칙 변경 전후 비교 (같은 지표·같은 단위·같은 계산 규칙)'),
    el('table', {},
      el('thead', {}, el('tr', {}, ['구간', '기록', '평균에 넣은 날', '값 합계', '평균', '손 계산', '실제/예상 합(분)'].map(h => el('th', {}, h)))),
      el('tbody', {}, sumRow('규칙 변경 전 (1~2일차)', S.before), sumRow('규칙 변경 후 (3~5일차)', S.after))),
    el('p', {}, '평균 변화(후 − 전): ', el('strong', {}, S.diff ? `${S.diff}%p` : '아직 비교할 수 없음'),
      S.beforeGap && S.afterGap ? ` · 100%와의 거리: 전 ${S.beforeGap}%p → 후 ${S.afterGap}%p (작을수록 예상이 실제에 가까움)` : ''));

  $app.replaceChildren(el('h1', {}, '5일 관찰'),
    el('p', { class: 'progress-line' }, el('strong', {}, `${n} / ${o.limits.maxDays}일 기록`), ' · ', nextStep),
    settings, el('h2', {}, '날짜별 기록'), table, saveForm, ruleForm, el('h2', {}, '비교'), compare);
}

// 바뀐 규칙: "같은 종류 할 일의 지난번 실제 시간을 보고 예상 시간을 적는다" → 이름을 적으면 지난번 실제 시간을 보여 준다.
function wireLastActual(form) {
  const input = form.querySelector('input[name=title]');
  const hint = form.querySelector('#last-actual-hint');
  if (!input || !hint) return;
  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const title = input.value.trim();
      if (!title) { hint.textContent = '할 일 이름을 적으면, 같은 이름 할 일의 지난번 실제 시간을 여기 보여 줍니다.'; return; }
      try {
        const { last } = await api('GET', `/api/tasks/last-actual?title=${encodeURIComponent(title)}`);
        hint.textContent = last
          ? `지난번 "${last.title}" (${last.due_date || '마감일 없음'}): 예상 ${last.estimated_minutes}분 → 실제 ${last.actual_minutes}분`
          : '같은 이름으로 실행 기록이 남은 할 일이 아직 없습니다.';
      } catch { /* 참고용이라 실패해도 무시 */ }
    }, 300);
  });
}

render();
