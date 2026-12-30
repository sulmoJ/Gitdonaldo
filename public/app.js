'use strict';

const LANE_W = 18, ROW_H = 28, PAD = 14, NODE_R = 5;
// Width of the branch/tag column drawn to the left of the graph.
const REFCOL_W = 168;
const LANE_COLORS = [
  '#46a6ff', '#6ee7b7', '#f0b457', '#f0768b', '#b98cf0',
  '#4fd1c5', '#f6ad55', '#a0aec0', '#63b3ed', '#9ae6b4',
];
const STASH_COLOR = '#b98cf0';
const laneColor = (i) => LANE_COLORS[((i % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length];

const $ = (id) => document.getElementById(id);
const state = {
  repo: null, commits: [], refs: [], selected: null,
  status: null, aheadBehind: null, opState: null, stashes: [], workOpen: true, busy: false,
};

// Desktop bridge exposed by electron/preload.js; undefined in browser mode.
const desktop = window.gitdonaldo;
// Per-launch API token (desktop mode passes it in the page URL).
const API_TOKEN = new URL(location.href).searchParams.get('token');

function authHeaders(extra = {}) {
  return API_TOKEN ? { ...extra, 'x-gitdonaldo-token': API_TOKEN } : extra;
}
function apiUrl(ep, params = {}) {
  const u = new URL(ep, location.origin);
  const repo = activeTab().path;
  if (repo) u.searchParams.set('repo', repo);
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) for (const x of v) u.searchParams.append(k, x);
    else u.searchParams.set(k, v);
  }
  return u;
}
function api(ep, params = {}) {
  return fetch(apiUrl(ep, params), { headers: authHeaders() }).then((r) => r.json());
}
/** POST a write. Resolves { status, body } and never throws on HTTP errors. */
async function post(ep, body = {}) {
  try {
    const r = await fetch(apiUrl(ep), {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  } catch (e) {
    return { status: 0, body: { error: `서버에 연결하지 못했습니다: ${e.message}`, code: 'NETWORK' } };
  }
}

function shortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString('ko-KR', sameYear
    ? { month: '2-digit', day: '2-digit' }
    : { year: '2-digit', month: '2-digit', day: '2-digit' })
    + ' ' + d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function layout(commits) {
  const index = new Map(commits.map((c, i) => [c.hash, i]));
  const lanes = [];
  const rows = [];
  let maxLane = 0;

  const firstFree = () => {
    for (let k = 0; k < lanes.length; k++) if (lanes[k] == null) return k;
    lanes.push(null);
    return lanes.length - 1;
  };

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    let myLane = lanes.indexOf(c.hash);
    if (myLane === -1) myLane = firstFree();
    lanes[myLane] = null;

    const parents = c.parents.filter((p) => index.has(p));
    if (parents.length > 0) {
      const p0 = parents[0];
      let p0lane = lanes.indexOf(p0);
      if (p0lane === -1) { lanes[myLane] = p0; p0lane = myLane; }
      for (let j = 1; j < parents.length; j++) {
        const pj = parents[j];
        let pl = lanes.indexOf(pj);
        if (pl === -1) { pl = firstFree(); lanes[pl] = pj; }
      }
    }

    maxLane = Math.max(maxLane, lanes.length, myLane + 1);
    rows.push({ commit: c, lane: myLane });
  }
  return { rows, laneCount: Math.max(1, maxLane) };
}

/**
 * Rows of the graph: the loaded commits plus two kinds of rows that are not history.
 *   wip   : uncommitted changes, on top, hanging off HEAD
 *   stash : right above the commit it was made on, so it stays put whatever is checked out
 * These carry `kind` and `base` (the commit they belong to); `hash` is only a key for layout().
 */
function graphItems({ commits, status, stashes, repo }) {
  const byBase = new Map();
  for (const s of stashes) {
    if (!byBase.has(s.base)) byBase.set(s.base, []);
    byBase.get(s.base).push({ kind: 'stash', hash: `stash:${s.hash}`, base: s.base, parents: [s.base], stash: s });
  }
  const items = commits.flatMap((c) => [...(byBase.get(c.hash) || []), c]);
  if (status.count) items.unshift({ kind: 'wip', hash: 'wip', base: repo.head, parents: repo.head ? [repo.head] : [] });
  return items;
}
/** Is this row inside the focus set? WIP and stash rows follow their base commit. */
const isLit = (focus, c) => focus.has(c.kind ? c.base : c.hash);

const laneX = (k) => PAD + k * LANE_W;

/** focus: Set of commit hashes to keep bright (null = no focus, everything bright). */
function drawGraph(rows, laneCount, refHashes = new Set(), focus = null) {
  const svg = $('graph');
  const dim = (on) => (focus && on ? ' class="dim"' : '');
  const width = PAD * 2 + laneCount * LANE_W;
  const height = rows.length * ROW_H + ROW_H;
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.style.width = width + 'px';

  const yOf = (i) => i * ROW_H + ROW_H / 2;
  const posByHash = new Map(rows.map((r, i) => [r.commit.hash, { i, lane: r.lane }]));
  let out = '';

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const x1 = laneX(r.lane), y1 = yOf(i);
    for (const ph of r.commit.parents) {
      const pp = posByHash.get(ph);
      if (!pp) continue;
      const x2 = laneX(pp.lane), y2 = yOf(pp.i);
      const color = r.commit.kind === 'stash' ? STASH_COLOR : laneColor(Math.max(r.lane, pp.lane));
      const d = dim(!(focus && isLit(focus, r.commit) && focus.has(ph))) + (r.commit.kind ? ' stroke-dasharray="4 3"' : '');
      if (x1 === x2) {
        out += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="2"${d}/>`;
      } else {
        const my = y1 + ROW_H * 0.5;
        out += `<path d="M${x1},${y1} C${x1},${my} ${x2},${y2 - ROW_H * 0.5} ${x2},${y2}" fill="none" stroke="${color}" stroke-width="2"${d}/>`;
      }
    }
  }

  // Dashed connector from the ref column to the node of every commit that has refs.
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r.commit.kind && !refHashes.has(r.commit.hash)) continue;
    out += `<line x1="0" y1="${yOf(i)}" x2="${laneX(r.lane) - NODE_R - 2}" y2="${yOf(i)}" stroke="${laneColor(r.lane)}" stroke-opacity=".45" stroke-width="1" stroke-dasharray="2 3"${dim(focus && !isLit(focus, r.commit))}/>`;
  }

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const x = laneX(r.lane), y = yOf(i), d = dim(focus && !isLit(focus, r.commit));
    if (r.commit.kind === 'wip') {
      out += `<circle cx="${x}" cy="${y}" r="${NODE_R + 1}" fill="#15171c" stroke="${laneColor(r.lane)}" stroke-width="2" stroke-dasharray="3 2"${d}/>`;
    } else if (r.commit.kind === 'stash') {
      out += `<rect x="${x - NODE_R}" y="${y - NODE_R}" width="${NODE_R * 2}" height="${NODE_R * 2}" rx="2" fill="#15171c" stroke="${STASH_COLOR}" stroke-width="2" stroke-dasharray="3 2"${d}/>`;
    } else {
      out += `<circle cx="${x}" cy="${y}" r="${NODE_R}" fill="${laneColor(r.lane)}" stroke="#15171c" stroke-width="2"${d}/>`;
    }
  }
  svg.innerHTML = out;
  $('refColSplit').style.height = Math.max(height, $('graphScroll').clientHeight) + 'px';
  return width;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ---- toasts ------------------------------------------------------------------------------

function toast(message, kind = 'ok', details) {
  const t = el('div', `toast ${kind}`);
  t.appendChild(el('div', 'toast-msg', message));
  if (details) t.appendChild(el('pre', 'toast-details', details));
  t.title = '클릭하면 닫힙니다';
  t.addEventListener('click', () => t.remove());
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), kind === 'error' ? 10000 : 3500);
}

// ---- modal: confirm & prompt -------------------------------------------------------------

let closeModal = null;

/**
 * Generic dialog. fields: [{ name, label, type: 'text'|'textarea'|'checkbox', value, placeholder }].
 * Resolves the field values (plus `confirmText`) or null when cancelled.
 */
function openDialog({ title, message, details, fields = [], okLabel = '확인', danger = false, typed = false, checkbox = null }) {
  if (closeModal) closeModal(null);
  const modal = $('modal');
  modal.innerHTML = '';
  modal.classList.toggle('danger', danger);
  modal.appendChild(el('h3', null, title));
  if (message) modal.appendChild(el('p', 'modal-msg', message));
  if (details && details.length) modal.appendChild(el('pre', 'modal-details', details.join('\n')));

  const inputs = {};
  for (const f of fields) {
    const wrap = el('label', f.type === 'checkbox' ? 'chk' : 'field');
    let input;
    if (f.type === 'checkbox') {
      input = el('input'); input.type = 'checkbox'; input.checked = Boolean(f.value);
      wrap.appendChild(input); wrap.appendChild(document.createTextNode(' ' + f.label));
    } else {
      wrap.appendChild(el('span', 'field-label', f.label));
      input = el(f.type === 'textarea' ? 'textarea' : 'input');
      if (f.type !== 'textarea') input.type = 'text';
      input.value = f.value || '';
      input.placeholder = f.placeholder || '';
      input.spellcheck = false;
      wrap.appendChild(input);
    }
    inputs[f.name] = input;
    modal.appendChild(wrap);
  }

  let typedInput = null, ackInput = null;
  if (checkbox) {
    const wrap = el('label', 'chk warn');
    ackInput = el('input'); ackInput.type = 'checkbox';
    wrap.appendChild(ackInput); wrap.appendChild(document.createTextNode(' ' + checkbox));
    modal.appendChild(wrap);
  }
  if (typed) {
    const wrap = el('label', 'field');
    wrap.appendChild(el('span', 'field-label', '계속하려면 CONFIRM 을 입력하세요'));
    typedInput = el('input'); typedInput.type = 'text'; typedInput.placeholder = 'CONFIRM'; typedInput.spellcheck = false;
    typedInput.id = 'confirmTextInput';
    wrap.appendChild(typedInput);
    modal.appendChild(wrap);
  }

  const actions = el('div', 'modal-actions');
  const cancel = el('button', 'btn', '취소');
  const ok = el('button', `btn ${danger ? 'danger' : 'primary'}`, okLabel);
  ok.id = 'modalOkBtn';
  actions.appendChild(cancel); actions.appendChild(ok);
  modal.appendChild(actions);

  const refresh = () => {
    ok.disabled = Boolean((typedInput && typedInput.value !== 'CONFIRM') || (ackInput && !ackInput.checked));
  };
  if (typedInput) typedInput.addEventListener('input', refresh);
  if (ackInput) ackInput.addEventListener('change', refresh);
  refresh();

  $('modalRoot').hidden = false;
  (typedInput || Object.values(inputs).find((i) => i.type !== 'checkbox') || ok).focus();

  return new Promise((resolve) => {
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); finish(null); }
      if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && !ok.disabled) { e.preventDefault(); submit(); }
    };
    function finish(v) {
      $('modalRoot').hidden = true;
      modal.innerHTML = '';
      document.removeEventListener('keydown', onKey, true);
      closeModal = null;
      resolve(v);
    }
    function submit() {
      const values = {};
      for (const [k, i] of Object.entries(inputs)) values[k] = i.type === 'checkbox' ? i.checked : i.value;
      if (typedInput) values.confirmText = typedInput.value;
      if (ackInput) values.acknowledged = ackInput.checked;
      finish(values);
    }
    closeModal = finish;
    cancel.addEventListener('click', () => finish(null));
    ok.addEventListener('click', submit);
    document.addEventListener('keydown', onKey, true);
  });
}

/** Dialog for a server-issued 428 CONFIRM_REQUIRED. */
function confirmDialog(c) {
  return openDialog({
    title: c.title,
    message: c.message,
    details: c.details,
    okLabel: c.action || '확인',
    danger: true,
    typed: Boolean(c.typed),
    checkbox: c.checkbox || null,
  });
}

// ---- write runner ------------------------------------------------------------------------

function setBusy(on, label) {
  state.busy = on;
  document.body.classList.toggle('busy', on);
  $('sbRight').textContent = on ? `⏳ ${label}…` : 'Gitdonaldo';
}

/**
 * Run a write endpoint: handles the two-step confirmation, shows a toast, then reloads
 * everything (sync B1: full re-query instead of applying the snapshot incrementally).
 */
async function runWrite(ep, body, { label, success, button } = {}) {
  if (state.busy) { toast('다른 작업이 진행 중입니다.', 'warn'); return null; }
  setBusy(true, label || ep.replace('/api/', ''));
  if (button) button.classList.add('spinning');
  try {
    let res = await post(ep, body);
    if (res.status === 428 && res.body.code === 'CONFIRM_REQUIRED') {
      setBusy(false);
      if (button) button.classList.remove('spinning');
      const ans = await confirmDialog(res.body.confirm);
      if (!ans) return null;
      setBusy(true, label || ep);
      if (button) button.classList.add('spinning');
      const second = { ...body, confirmToken: res.body.confirmToken };
      if (ans.confirmText != null) second.confirmText = ans.confirmText;
      if (ans.acknowledged) second.acknowledgeForce = true;
      res = await post(ep, second);
    }
    const b = res.body || {};
    if (b.ok) {
      if (success) toast(typeof success === 'function' ? success(b.result) : success, 'ok');
      await load();
      return b;
    }
    const detail = b.problems ? null : (b.stderr || (b.files ? b.files.join('\n') : null));
    toast(b.error || `실패 (${res.status})`, b.code === 'CONFLICT' ? 'warn' : 'error', detail);
    if (['CONFLICT', 'OP_IN_PROGRESS', 'CONFIRM_INVALID', 'PUSH_REJECTED'].includes(b.code)) await load();
    return null;
  } finally {
    if (button) button.classList.remove('spinning');
    setBusy(false);
  }
}

// ---- context menu ------------------------------------------------------------------------

/** items: [{ label, action, danger, disabled } | '-'] */
function openMenu(x, y, items) {
  const menu = $('ctxMenu');
  menu.innerHTML = '';
  for (const it of items) {
    if (it === '-') { menu.appendChild(el('div', 'ctx-sep')); continue; }
    if (it.header) { menu.appendChild(el('div', 'ctx-head', it.header)); continue; }
    const b = el('button', `ctx-item${it.danger ? ' danger' : ''}`, it.label);
    b.disabled = Boolean(it.disabled);
    b.setAttribute('role', 'menuitem');
    b.addEventListener('click', () => { hideMenu(); it.action(); });
    menu.appendChild(b);
  }
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - r.width - 6) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - r.height - 6) + 'px';
}
function hideMenu() { $('ctxMenu').hidden = true; }
document.addEventListener('click', (e) => { if (!$('ctxMenu').contains(e.target)) hideMenu(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('ctxMenu').hidden) hideMenu();
  else if (state.focusRef && !closeModal) clearFocus();
});
window.addEventListener('blur', hideMenu);

const currentBranch = () => (state.repo && state.repo.currentBranch !== '(detached)' ? state.repo.currentBranch : null);

async function promptBranch(start, startLabel) {
  const v = await openDialog({
    title: `새 브랜치 (${startLabel})`,
    fields: [
      { name: 'name', label: '브랜치 이름', placeholder: 'feature/…' },
      { name: 'checkout', label: '만든 뒤 체크아웃', type: 'checkbox', value: true },
    ],
    okLabel: '만들기',
  });
  if (!v || !v.name.trim()) return;
  runWrite('/api/branch', { name: v.name.trim(), start, checkout: v.checkout }, { label: 'branch', success: `브랜치 ${v.name.trim()} 생성` });
}

async function promptTag(target, targetLabel) {
  const v = await openDialog({
    title: `새 태그 (${targetLabel})`,
    fields: [
      { name: 'name', label: '태그 이름', placeholder: 'v1.0.0' },
      { name: 'message', label: '메시지 (입력하면 주석 태그)', type: 'textarea' },
    ],
    okLabel: '만들기',
  });
  if (!v || !v.name.trim()) return;
  runWrite('/api/tag', { name: v.name.trim(), target, message: v.message }, { label: 'tag', success: `태그 ${v.name.trim()} 생성` });
}

function mergeInto(ref) {
  const cur = currentBranch() || 'HEAD';
  runWrite('/api/merge', { ref }, {
    label: 'merge',
    success: (r) => (r.upToDate ? '이미 최신입니다' : `${ref} → ${cur} 머지 완료${r.fastForward ? ' (fast-forward)' : ''}`),
  });
}

function checkout(ref, opts = {}) {
  runWrite('/api/checkout', { ref, ...opts }, {
    label: 'checkout',
    success: (r) => (r.detached ? `${r.detached.slice(0, 7)} 체크아웃 (detached HEAD)` : `${r.branch} 체크아웃`),
  });
}

function refMenu(e, r) {
  e.preventDefault();
  const cur = currentBranch();
  if (r.type === 'local') {
    openMenu(e.clientX, e.clientY, [
      { header: r.short },
      { label: '체크아웃', disabled: r.isHead, action: () => checkout(r.short) },
      { label: `${cur || 'HEAD'}에 머지`, disabled: r.isHead, action: () => mergeInto(r.short) },
      '-',
      { label: '여기서 새 브랜치…', action: () => promptBranch(r.short, r.short) },
      { label: '여기에 태그…', action: () => promptTag(r.short, r.short) },
      '-',
      { label: '브랜치 삭제…', danger: true, disabled: r.isHead, action: () => runWrite('/api/branch/delete', { name: r.short }, { label: 'branch delete', success: `브랜치 ${r.short} 삭제` }) },
    ]);
  } else if (r.type === 'remote') {
    openMenu(e.clientX, e.clientY, [
      { header: r.short },
      { label: '체크아웃 (로컬 추적 브랜치)', action: () => checkout(r.short) },
      { label: `${cur || 'HEAD'}에 머지`, action: () => mergeInto(r.short) },
      '-',
      { label: '여기서 새 브랜치…', action: () => promptBranch(r.short, r.short) },
    ]);
  } else {
    openMenu(e.clientX, e.clientY, [
      { header: `🏷 ${r.short}` },
      { label: '체크아웃 (detached)', action: () => checkout(r.short, { detach: true }) },
      { label: '여기서 새 브랜치…', action: () => promptBranch(r.short, r.short) },
      '-',
      { label: '태그 삭제…', danger: true, action: () => runWrite('/api/tag/delete', { name: r.short }, { label: 'tag delete', success: `태그 ${r.short} 삭제` }) },
    ]);
  }
}

function commitMenu(e, c) {
  e.preventDefault();
  const short = c.hash.slice(0, 7);
  const cur = currentBranch() || 'HEAD';
  const reset = (mode) => runWrite('/api/reset', { target: c.hash, mode }, { label: `reset --${mode}`, success: `${cur}을(를) ${short}(으)로 reset --${mode}` });
  openMenu(e.clientX, e.clientY, [
    { header: `${short} ${c.subject.slice(0, 40)}` },
    { label: '여기서 새 브랜치…', action: () => promptBranch(c.hash, short) },
    { label: '체크아웃 (detached)', action: () => checkout(c.hash, { detach: true }) },
    { label: '여기에 태그…', action: () => promptTag(c.hash, short) },
    '-',
    { label: `${cur}에 cherry-pick`, action: () => runWrite('/api/cherry-pick', { hash: c.hash }, { label: 'cherry-pick', success: `${short} cherry-pick 완료` }) },
    { label: '커밋 되돌리기 (revert)', action: () => runWrite('/api/revert', { hash: c.hash }, { label: 'revert', success: `${short} revert 커밋 생성` }) },
    '-',
    { label: `${cur}을(를) 여기로 reset — soft`, action: () => reset('soft') },
    { label: `${cur}을(를) 여기로 reset — mixed`, action: () => reset('mixed') },
    { label: `${cur}을(를) 여기로 reset — hard…`, danger: true, action: () => reset('hard') },
  ]);
}

const stashTitle = (s) => s.message.replace(/^On [^:]+: /, '');

/** Apply and pop act on whatever is checked out now, not on the branch the stash came from. */
function stashMenu(e, s) {
  e.preventDefault();
  const cur = currentBranch() || 'HEAD';
  // Sent by hash: indexes shift when another stash is added or dropped outside the app.
  const run = (op, success) => runWrite(`/api/stash/${op}`, { hash: s.hash }, { label: `stash ${op}`, success });
  openMenu(e.clientX, e.clientY, [
    { header: `${s.ref} ${stashTitle(s)}` },
    { label: `${cur}에 적용 (apply) — stash 유지`, action: () => run('apply', `${s.ref}을(를) ${cur}에 적용`) },
    { label: `${cur}에 꺼내기 (pop) — stash 삭제`, action: () => run('pop', `${s.ref}을(를) ${cur}에 꺼냈습니다`) },
    '-',
    { label: '삭제 (drop)…', danger: true, action: () => run('drop', `${s.ref} 삭제`) },
  ]);
}

function wipMenu(e) {
  e.preventDefault();
  const { files } = state.status;
  openMenu(e.clientX, e.clientY, [
    { header: `커밋하지 않은 변경 ${files.length}개` },
    { label: 'Stash…', action: promptStash },
    '-',
    { label: '모두 스테이징', disabled: !files.some((f) => f.unstaged), action: stageAll },
    { label: '모두 내리기', disabled: !files.some((f) => f.staged), action: unstageAll },
  ]);
}

const stageAll = () => runWrite('/api/stage', { all: true }, { label: 'stage' });
const unstageAll = () => runWrite('/api/unstage', { all: true }, { label: 'unstage' });

/** What the server will do (opStashPush): a partly staged tree stashes the staged part only. */
async function promptStash() {
  const files = state.status ? state.status.files : [];
  const staged = files.filter((f) => f.staged);
  const partial = staged.length > 0 && files.some((f) => f.unstaged);
  const v = await openDialog({
    title: partial ? `스테이징한 변경만 stash (${staged.length}개)` : `변경 사항 모두 stash (${files.length}개)`,
    message: partial
      ? '스테이징한 변경만 stash에 들어가고, 스테이징하지 않은 변경은 작업 트리에 그대로 남습니다.'
      : '새 파일을 포함한 모든 변경이 stash에 들어가고 작업 트리가 깨끗해집니다.',
    details: (partial ? staged : files).slice(0, 100).map((f) => f.path),
    fields: [{ name: 'message', label: '메시지 (선택)' }],
    okLabel: 'Stash',
  });
  if (v) {
    runWrite('/api/stash', { message: v.message }, {
      label: 'stash',
      success: (r) => (r.mode === 'staged' ? `스테이징한 변경 ${r.count}개를 stash에 저장했습니다` : `변경 ${r.count}개를 모두 stash에 저장했습니다`),
    });
  }
}

// ---- drag & drop between refs ----------------------------------------------------------

/** origin/HEAD is a symref duplicate of the remote default branch: hidden everywhere. */
const isListedRef = (r) => !(r.type === 'remote' && /\/HEAD$/.test(r.refname));
const refOid = (r) => r.target || r.oid;
let dragRef = null;

/**
 * Is commit `a` an ancestor of (or equal to) commit `b`? Walks the loaded history only:
 * returns null when either commit is outside it (unknown).
 */
function isAncestorLoaded(a, b) {
  const parents = new Map(state.commits.map((c) => [c.hash, c.parents]));
  if (!parents.has(a) || !parents.has(b)) return null;
  const seen = new Set([b]);
  const stack = [b];
  while (stack.length) {
    const h = stack.pop();
    if (h === a) return true;
    for (const p of parents.get(h) || []) if (!seen.has(p) && parents.has(p)) { seen.add(p); stack.push(p); }
  }
  return false;
}

function makeRefDraggable(node, ref) {
  node.draggable = true;
  node.dataset.refname = ref.refname;
  node.addEventListener('dragstart', (e) => {
    dragRef = ref;
    hideMenu();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', ref.short);
    document.body.classList.add('ref-dragging');
  });
  node.addEventListener('dragend', () => {
    dragRef = null;
    document.body.classList.remove('ref-dragging');
    document.querySelectorAll('.drop-over, .drag-open').forEach((n) => n.classList.remove('drop-over', 'drag-open'));
  });
  const accepts = () => dragRef && dragRef.refname !== ref.refname;
  node.addEventListener('dragover', (e) => {
    if (!accepts()) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    node.classList.add('drop-over');
  });
  node.addEventListener('dragleave', () => node.classList.remove('drop-over'));
  node.addEventListener('drop', (e) => {
    node.classList.remove('drop-over');
    if (!accepts()) return;
    e.preventDefault();
    e.stopPropagation();
    const src = dragRef;
    dragRef = null;
    openMenu(e.clientX, e.clientY, dropMenu(src, ref));
  });
}

/**
 * A ref cell with several refs shows only the first chip until hovered, but :hover does not
 * update during an HTML5 drag. Keep the cell expanded while a ref is dragged anywhere over it
 * (including the floating panel), so the hidden chips can be dropped on. dragover keeps firing
 * while the pointer is inside, so the cell closes shortly after the pointer leaves or drops.
 */
function keepOpenWhileDragging(col) {
  let timer = null;
  const close = () => { clearTimeout(timer); timer = null; col.classList.remove('drag-open'); };
  col.addEventListener('dragover', () => {
    if (!dragRef) return;
    col.classList.add('drag-open');
    clearTimeout(timer);
    timer = setTimeout(close, 250);
  });
  col.addEventListener('drop', close);
}

const refLabel = (r) => (r.type === 'tag' ? `🏷 ${r.short}` : r.short);

function mergeRefInto(src, dst, opts = {}) {
  runWrite('/api/merge', { ref: src.refname, into: dst.short, ...opts }, {
    label: 'merge',
    success: (r) => (r.upToDate ? `${dst.short}은(는) 이미 ${src.short}을(를) 포함합니다`
      : `${src.short} → ${dst.short} ${r.fastForward ? 'fast-forward' : '머지'} 완료${r.switched ? ` · ${dst.short}(으)로 전환` : ''}`),
  });
}

function rebaseRefOnto(branch, onto) {
  runWrite('/api/rebase', { branch: branch.short, onto: onto.refname }, {
    label: 'rebase',
    success: (r) => (r.upToDate ? `${branch.short}은(는) 이미 ${onto.short} 위에 있습니다` : `${branch.short}을(를) ${onto.short} 위로 리베이스 (${r.rewritten}개 커밋)`),
  });
}

/** Actions that relate two refs: `src` was dragged and dropped on `dst`. */
function dropMenu(src, dst) {
  const cur = currentBranch();
  const items = [{ header: `${refLabel(src)}  →  ${refLabel(dst)}` }];

  const mergeItems = (from, into) => {
    if (into.type !== 'local') return [];
    const same = refOid(from) === refOid(into);
    const contained = same || isAncestorLoaded(refOid(from), refOid(into)) === true;
    const canFF = !same && isAncestorLoaded(refOid(into), refOid(from)) === true;
    const via = into.short === cur || canFF ? '' : ` (${into.short} 체크아웃)`;
    if (contained) return [{ label: `${from.short}을(를) ${into.short}에 머지 — 이미 포함됨`, disabled: true, action: () => {} }];
    const out = [];
    if (canFF) out.push({ label: `${into.short}을(를) ${from.short}(으)로 fast-forward`, action: () => mergeRefInto(from, into, { ffOnly: true }) });
    out.push({
      label: canFF ? `${from.short}을(를) ${into.short}에 머지 (merge commit${into.short === cur ? '' : `, ${into.short} 체크아웃`})` : `${from.short}을(를) ${into.short}에 머지${via}`,
      action: () => mergeRefInto(from, into, canFF ? { noFF: true } : {}),
    });
    return out;
  };
  const rebaseItems = (branch, onto) => {
    if (branch.type !== 'local') return [];
    const done = isAncestorLoaded(refOid(onto), refOid(branch)) === true;
    const via = branch.short === cur ? '' : ` (${branch.short} 체크아웃)`;
    return [{
      label: `${branch.short}을(를) ${onto.short} 위로 리베이스${done ? ' — 이미 위에 있음' : via}`,
      disabled: done,
      action: () => rebaseRefOnto(branch, onto),
    }];
  };

  const forward = [...mergeItems(src, dst), ...rebaseItems(src, dst)];
  const reverse = [...mergeItems(dst, src), ...rebaseItems(dst, src)];
  items.push(...forward);
  if (forward.length && reverse.length) items.push('-');
  items.push(...reverse);
  if (!forward.length && !reverse.length) {
    items.push({ label: '로컬 브랜치가 하나는 있어야 머지·리베이스할 수 있습니다', disabled: true, action: () => {} });
  }
  return items;
}

// ---- branch focus: dim everything not reachable from the selected ref ---------------------

/** Commits reachable from the focused ref within the loaded history, or null when no focus. */
function focusSet() {
  const ref = state.focusRef && state.refs.find((r) => r.refname === state.focusRef);
  if (!ref) return null;
  const parents = new Map(state.commits.map((c) => [c.hash, c.parents]));
  const start = ref.target || ref.oid;
  if (!parents.has(start)) return null;
  const seen = new Set([start]);
  const stack = [start];
  while (stack.length) {
    for (const p of parents.get(stack.pop()) || []) if (parents.has(p) && !seen.has(p)) { seen.add(p); stack.push(p); }
  }
  return seen;
}

/** Re-apply focus to rows, graph, ref chips and the focus bar. redraw=false when load() just drew the graph. */
function applyFocus(redraw = true) {
  const set = focusSet();
  if (redraw && state.graph) drawGraph(state.graph.rows, state.graph.laneCount, state.graph.refHashes, set);
  $('graphpane').classList.toggle('focusing', Boolean(set));
  const rows = state.graph ? state.graph.rows : [];
  document.querySelectorAll('#commitList li').forEach((li, i) => li.classList.toggle('dim', Boolean(set) && !isLit(set, rows[i].commit)));
  for (const n of document.querySelectorAll('[data-refname]')) n.classList.toggle('focused', Boolean(set) && n.dataset.refname === state.focusRef);
  const bar = $('focusBar');
  bar.hidden = !set;
  if (set) {
    const ref = state.refs.find((r) => r.refname === state.focusRef);
    $('focusText').textContent = `${ref.type === 'tag' ? '🏷 ' : ''}${ref.short} 기준 강조 · 커밋 ${set.size}개 (불러온 ${state.commits.length}개 중)`;
  }
}

function toggleFocus(ref) {
  state.focusRef = state.focusRef === ref.refname ? null : ref.refname;
  applyFocus();
}

function clearFocus() {
  state.focusRef = null;
  applyFocus();
}

// ---- commit list & detail ----------------------------------------------------------------

function refsByCommit(refs) {
  const m = new Map();
  for (const ref of refs) {
    const oid = ref.target || ref.oid;
    if (!m.has(oid)) m.set(oid, []);
    m.get(oid).push(ref);
  }
  return m;
}

const REF_ORDER = { local: 1, remote: 2, tag: 3 };
const refRank = (r) => (r.isHead ? 0 : REF_ORDER[r.type] || 9);

function refChip(ref) {
  const chip = el('span', 'c-chip ' + (ref.isHead ? 'head' : ref.type), ref.type === 'tag' ? '🏷 ' + ref.short : ref.short);
  chip.title = `${ref.refname}\n드래그해서 다른 브랜치/태그에 놓기 · 더블클릭: 체크아웃 · 우클릭: 메뉴`;
  chip.addEventListener('contextmenu', (e) => { e.stopPropagation(); refMenu(e, ref); });
  chip.addEventListener('click', () => toggleFocus(ref)); // bubbles on to the row: selects the commit too
  chip.addEventListener('dblclick', (e) => { e.stopPropagation(); if (ref.type !== 'tag' && !ref.isHead) checkout(ref.short); });
  makeRefDraggable(chip, ref);
  return chip;
}

function renderList(rows, graphWidth, refs) {
  const ul = $('commitList');
  const rmap = refsByCommit(visibleRefs(refs));
  ul.innerHTML = '';
  for (let i = 0; i < rows.length; i++) {
    const c = rows[i].commit;
    if (c.kind) { ul.appendChild(extraRow(c, graphWidth)); continue; }
    const li = document.createElement('li');
    li.dataset.key = c.hash;
    li.dataset.hash = c.hash;
    li.style.height = ROW_H + 'px';
    if (state.repo && c.hash === state.repo.head) li.classList.add('is-head');

    // Branch/tag column (left of the graph). First ref shown, the rest on hover.
    const here = (rmap.get(c.hash) || []).slice().sort((a, b) => refRank(a) - refRank(b));
    const col = el('span', 'c-refcol');
    if (here.length > 1) keepOpenWhileDragging(col);
    if (here.length) {
      const chips = el('span', 'c-refs');
      here.forEach((ref, k) => {
        const chip = refChip(ref);
        if (k > 0) chip.classList.add('extra');
        chips.appendChild(chip);
      });
      if (here.length > 1) {
        const more = el('span', 'c-more', `+${here.length - 1}`);
        more.title = here.slice(1).map((r) => r.short).join('\n');
        chips.appendChild(more);
      }
      col.appendChild(chips);
    }
    li.appendChild(col);

    const spacer = el('span', 'c-spacer');
    spacer.style.width = graphWidth + 'px';
    li.appendChild(spacer);

    li.appendChild(el('span', 'c-subject', c.subject));
    li.appendChild(el('span', 'c-author', c.author));
    li.appendChild(el('span', 'c-date', shortDate(c.date)));
    li.appendChild(el('span', 'c-hash', c.hash.slice(0, 7)));

    li.addEventListener('click', () => selectCommit(c.hash));
    li.addEventListener('contextmenu', (e) => commitMenu(e, c));
    ul.appendChild(li);
  }
}

/** Row for uncommitted changes or a stash (see graphItems). */
function extraRow(c, graphWidth) {
  const s = c.stash;
  const li = el('li', `extra-row ${c.kind}`);
  li.dataset.key = c.hash;
  li.style.height = ROW_H + 'px';
  const col = el('span', 'c-refcol');
  const chips = el('span', 'c-refs');
  chips.appendChild(el('span', `c-chip ${c.kind}`, s ? s.ref : `✎ ${currentBranch() || 'HEAD'}`));
  col.appendChild(chips);
  li.appendChild(col);
  const spacer = el('span', 'c-spacer');
  spacer.style.width = graphWidth + 'px';
  li.appendChild(spacer);
  const { files } = state.status;
  const nStaged = files.filter((f) => f.staged).length;
  li.appendChild(el('span', 'c-subject', s ? stashTitle(s)
    : `커밋하지 않은 변경 ${files.length}개${nStaged ? ` · 스테이징 ${nStaged}개` : ''}`));
  li.appendChild(el('span', 'c-author'));
  li.appendChild(el('span', 'c-date', s ? shortDate(s.date) : ''));
  li.appendChild(el('span', 'c-hash', s ? s.hash.slice(0, 7) : ''));
  li.title = s ? `${s.message}\n클릭: 변경 내용 · 우클릭: apply / pop / drop` : '클릭: diff와 파일별 스테이징 · 우클릭: stash';
  li.addEventListener('click', () => (s ? selectStash(s) : selectWip()));
  li.addEventListener('contextmenu', (e) => (s ? stashMenu(e, s) : wipMenu(e)));
  return li;
}

const rowOf = (key) => document.querySelector(`#commitList li[data-key="${key}"]`);

let detailSeq = 0;
/** Mark `key` (commit hash, "wip" or "stash:<hash>") as the selection. Returns the token that later responses check. */
function beginSelect(key) {
  document.querySelectorAll('#commitList li.selected').forEach((e) => e.classList.remove('selected'));
  rowOf(key)?.classList.add('selected');
  if (state.selected !== key) { openFiles.clear(); diffCache.clear(); }
  state.selected = key;
  $('layout').classList.toggle('diff-open', key === 'wip' || key.startsWith('stash:'));
  return ++detailSeq;
}

/** Show whatever a selection key stands for. Returns false when it no longer exists. */
function selectKey(key) {
  if (key === 'wip') {
    if (!state.status || !state.status.count) return false;
    showWip();
  } else if (key.startsWith('stash:')) {
    const s = state.stashes.find((x) => `stash:${x.hash}` === key);
    if (!s) return false;
    selectStash(s);
  } else {
    if (!rowOf(key)) return false;
    selectCommit(key);
  }
  return true;
}

// ---- detail panel: file diffs of the uncommitted changes or of a stash ---------------------

const openFiles = new Map(); // path -> expanded? Remembered while the same row stays selected.
const diffCache = new Map(); // query string -> last response, shown until the fresh one arrives.
const AUTO_OPEN = 8; // files expanded at first; the rest load their diff when opened

function renderPatch(box, d) {
  box.innerHTML = '';
  if (d.error) { box.appendChild(el('div', 'error', d.error)); return; }
  if (d.gone) { box.appendChild(el('div', 'diff-note', '파일이 그 사이 바뀌었습니다. 새로고침하세요.')); return; }
  const lines = d.patch.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const first = lines.findIndex((l) => l.startsWith('@@'));
  if (first < 0) {
    const meta = lines.filter((l) => /^(old mode|new mode|new file|deleted file|rename|similarity|Binary)/.test(l));
    box.appendChild(el('div', 'diff-note', lines.some((l) => l.startsWith('Binary files')) ? '바이너리 파일' : (meta.join('\n') || '내용 변경 없음')));
    return;
  }
  const pre = el('div', 'diff-lines');
  let nCols = 1, oldNo = 0, newNo = 0;
  for (const l of lines.slice(first)) {
    const h = /^(@@+) -(\d+)\S* .*?\+(\d+)/.exec(l);
    let cls = '', no = '';
    if (h) {
      nCols = h[1].length - 1; // conflicts give a combined diff: one marker column per side
      oldNo = Number(h[2]); newNo = Number(h[3]);
      cls = 'hunk';
    } else if (l[0] !== '\\') {
      const mark = l.slice(0, nCols);
      if (mark.includes('-')) { cls = 'del'; if (nCols === 1) no = oldNo; oldNo++; }
      else {
        if (mark.includes('+')) cls = 'add'; else oldNo++;
        no = newNo++;
      }
    }
    const row = el('div', `dl ${cls}`);
    row.appendChild(el('span', 'dl-no', String(no)));
    row.appendChild(el('span', 'dl-text', l));
    pre.appendChild(row);
  }
  box.appendChild(pre);
  if (d.truncated) box.appendChild(el('div', 'diff-note', '파일이 커서 앞부분만 표시합니다.'));
}

/** f: { path, origPath, code, conflicted, check, sections: [{ label, query }] }. check is an optional checkbox node. */
function fileCard(f, seq) {
  if (!openFiles.has(f.path)) openFiles.set(f.path, [...openFiles.values()].filter(Boolean).length < AUTO_OPEN);
  const card = el('section', 'fcard');
  card.dataset.path = f.path;
  const head = el('div', 'fcard-head');
  if (f.check) head.appendChild(f.check);
  const toggle = el('button', 'fcard-toggle');
  toggle.type = 'button';
  toggle.appendChild(el('span', 'caret'));
  toggle.appendChild(el('span', `xy xy-${f.conflicted ? 'U' : f.code === '?' ? 'N' : f.code}`, f.conflicted ? '!' : XY_LABEL[f.code] || f.code));
  toggle.appendChild(el('span', 'fcard-name', (f.origPath ? `${f.origPath} → ` : '') + f.path));
  head.appendChild(toggle);
  card.appendChild(head);
  const body = el('div', 'fcard-body');
  card.appendChild(body);

  let loaded = false;
  const sync = () => {
    const open = openFiles.get(f.path);
    card.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    body.hidden = !open;
    if (!open || loaded) return;
    loaded = true;
    for (const s of f.sections) {
      if (s.label) body.appendChild(el('div', 'diff-label', s.label));
      const box = el('div', 'diff-box');
      body.appendChild(box);
      const key = JSON.stringify(s.query);
      if (diffCache.has(key)) renderPatch(box, diffCache.get(key));
      else box.appendChild(el('div', 'diff-note', '불러오는 중…'));
      api('/api/diff', s.query).catch((e) => ({ error: e.message })).then((d) => {
        if (seq !== detailSeq) return;
        diffCache.set(key, d);
        renderPatch(box, d);
      });
    }
  };
  toggle.addEventListener('click', () => { openFiles.set(f.path, !openFiles.get(f.path)); sync(); });
  sync();
  return card;
}

function detailButton(label, onClick, disabled = false) {
  const b = el('button', 'btn small', label);
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}

function showDetail(nodes) {
  $('detailEmpty').hidden = true;
  const body = $('detailBody');
  body.hidden = false;
  body.replaceChildren(...nodes);
}

const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Uncommitted changes: every file with its diff and a checkbox that stages or unstages it. */
function showWip() {
  const seq = beginSelect('wip');
  const scroll = $('detail').scrollTop;
  const { files } = state.status;
  const nStaged = files.filter((f) => f.staged).length;
  const bar = el('div', 'detail-actions');
  bar.append(
    detailButton('모두 스테이징', stageAll, !files.some((f) => f.unstaged)),
    detailButton('모두 내리기', unstageAll, !nStaged),
    detailButton('Stash…', promptStash),
  );
  // Sorted by path so that a file keeps its place when it moves between staged and unstaged.
  const cards = [...files].sort(byPath).map((f) => {
    const check = el('input', 'stage-check');
    check.type = 'checkbox';
    check.checked = f.staged && !f.unstaged;
    check.indeterminate = f.staged && f.unstaged;
    check.title = f.conflicted ? '해결됨으로 표시 (스테이징)' : check.checked ? '스테이징 취소' : check.indeterminate ? '나머지 변경도 스테이징' : '스테이징';
    check.setAttribute('aria-label', `${f.path} 스테이징`);
    check.addEventListener('change', async () => {
      const paths = check.checked || !f.origPath ? [f.path] : [f.path, f.origPath];
      const ok = await runWrite(check.checked ? '/api/stage' : '/api/unstage', { paths }, { label: check.checked ? 'stage' : 'unstage' });
      if (!ok && state.selected === 'wip' && state.status) showWip(); // refused: put the checkbox back
    });
    const both = f.staged && f.unstaged;
    const sections = [];
    if (f.staged) sections.push({ label: both ? '스테이징됨' : '', query: { path: f.path, staged: 1, ...(f.origPath ? { orig: f.origPath } : {}) } });
    if (f.unstaged) sections.push({ label: both ? '스테이징 안 됨' : '', query: { path: f.path, ...(f.untracked ? { untracked: 1 } : {}) } });
    return fileCard({ ...f, code: f.staged ? f.xy[0] : f.untracked ? '?' : f.xy[1], check, sections }, seq);
  });
  showDetail([
    el('h2', null, '커밋하지 않은 변경'),
    el('div', 'detail-sub', `${currentBranch() || 'detached HEAD'} · 파일 ${files.length}개 · 스테이징 ${nStaged}개`),
    bar, ...cards,
  ]);
  $('detail').scrollTop = scroll;
}

/** Click on the row: show it at once, and reload if the files changed since the last load. */
async function selectWip() {
  $('detail').scrollTop = 0;
  showWip();
  const seq = detailSeq;
  const fresh = await api('/api/status').catch(() => null);
  if (seq !== detailSeq || !fresh || fresh.error || state.busy) return;
  if (JSON.stringify(fresh) !== JSON.stringify(state.status)) load();
}

async function selectStash(s) {
  const seq = beginSelect(`stash:${s.hash}`);
  const d = await api('/api/stash-files', { hash: s.hash }).catch((e) => ({ error: e.message }));
  if (seq !== detailSeq) return;
  const bar = el('div', 'detail-actions');
  bar.appendChild(detailButton('적용 / 꺼내기 ▾', (e) => {
    e.stopPropagation();
    stashMenu(e, state.stashes.find((x) => x.hash === s.hash) || s); // its stash@{n} may have moved since
  }));
  showDetail([
    el('h2', null, stashTitle(s)),
    el('div', 'detail-sub', `${s.message.match(/^(?:WIP on|On) ([^:]+):/)?.[1] || 'stash'} · ${new Date(s.date).toLocaleString('ko-KR')} · 기준 커밋 ${s.base.slice(0, 7)}`),
    bar,
    ...(d.error ? [el('div', 'error', d.error)] : [...d.files].sort(byPath).map((f) => fileCard({
      ...f,
      sections: [{ query: { path: f.path, stash: s.hash, ...(f.untracked ? { untracked: 1 } : {}), ...(f.origPath ? { orig: f.origPath } : {}) } }],
    }, seq))),
  ]);
  $('detail').scrollTop = 0;
}

async function selectCommit(hash) {
  const seq = beginSelect(hash);
  const d = await api('/api/commit', { hash });
  if (seq !== detailSeq) return; // a later click won
  $('detailEmpty').hidden = true;
  const body = $('detailBody');
  body.hidden = false;
  if (d.error) { body.innerHTML = `<div class="error">${escapeHtml(d.error)}</div>`; return; }
  body.innerHTML = `
    <h2>${escapeHtml(d.subject)}</h2>
    <div class="kv">
      <span class="k">commit</span><span class="v mono">${d.hash}</span>
      <span class="k">parents</span><span class="v mono">${d.parents.map((p) => p.slice(0, 7)).join(', ') || '(root)'}</span>
      <span class="k">author</span><span class="v">${escapeHtml(d.author)} &lt;${escapeHtml(d.email)}&gt;</span>
      <span class="k">date</span><span class="v">${new Date(d.authorDate).toLocaleString('ko-KR')}</span>
    </div>
    ${d.body ? `<div class="body-text">${escapeHtml(d.body)}</div>` : ''}
    <div class="stat">${escapeHtml(d.stat || '(no file stats)')}</div>`;
}

function clearDetail() {
  state.selected = null;
  detailSeq++; // drop responses still in flight
  $('layout').classList.remove('diff-open');
  $('detailBody').hidden = true;
  $('detailBody').innerHTML = '';
  $('detailEmpty').hidden = false;
}

// ---- hidden refs: branches/tags/folders left out of the graph --------------------------------

// Per repo path: list of hidden patterns, each a full refname or a folder "refs/<kind>/<dir>/*".
const HIDDEN_KEY = 'gitdonaldo.hiddenRefs';
const hiddenStore = (() => {
  try { return JSON.parse(localStorage.getItem(HIDDEN_KEY)) || {}; } catch { return {}; }
})();
const hiddenFor = (path) => (path && Array.isArray(hiddenStore[path]) ? hiddenStore[path] : []);
const hiddenList = () => hiddenFor(activeTab().path);
function saveHidden(list) {
  const path = activeTab().path;
  if (!path) return;
  if (list.length) hiddenStore[path] = list; else delete hiddenStore[path];
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hiddenStore)); } catch { /* storage unavailable */ }
}
const patternHides = (p, refname) => (p.endsWith('*') ? refname.startsWith(p.slice(0, -1)) : p === refname);
const isHiddenRef = (r, list = hiddenList()) => list.some((p) => patternHides(p, r.refname));
const visibleRefs = (refs) => refs.filter((r) => isListedRef(r) && !isHiddenRef(r));
const REF_PREFIX = { local: 'refs/heads/', remote: 'refs/remotes/', tag: 'refs/tags/' };
/** A target is a refname, or a folder prefix ending in "/" (e.g. "refs/heads/feature/"). */
const inTarget = (t, refname) => (t.endsWith('/') ? refname.startsWith(t) : refname === t);

function setRefsHidden(target, hide) {
  // Drop patterns inside the target: the new rule (or its absence) replaces them.
  let list = hiddenList().filter((p) => !inTarget(target, p.endsWith('*') ? p.slice(0, -1) : p));
  if (hide) {
    list.push(target.endsWith('/') ? target + '*' : target);
  } else {
    // A hidden parent folder still covers the target: spell that folder out ref by ref, minus the target.
    for (const p of list.filter((x) => x.endsWith('*') && target.startsWith(x.slice(0, -1)))) {
      list = list.filter((x) => x !== p);
      for (const r of state.refs) {
        if (isListedRef(r) && patternHides(p, r.refname) && !inTarget(target, r.refname)) list.push(r.refname);
      }
    }
  }
  applyHidden([...new Set(list)]);
}

function applyHidden(list) {
  saveHidden(list);
  if (state.focusRef && isHiddenRef({ refname: state.focusRef })) state.focusRef = null;
  renderRefs(state.refs);
  load();
}

/** Show every ref again (the "모두 보이기" link next to the hidden count). */
const showAllRefs = () => applyHidden([]);

const EYE_SVG = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2.2" fill="currentColor"/></svg>';
const EYE_OFF_SVG = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 13.5l11-11" stroke="currentColor" stroke-width="1.4"/></svg>';

/** Eye toggle for a sidebar row. hidden: true / false / 'some' (folder partly hidden). */
function eyeButton(hidden, what, onToggle) {
  const b = el('button', `eye${hidden === true ? ' off' : ''}${hidden === 'some' ? ' some' : ''}`);
  b.type = 'button';
  b.innerHTML = hidden === true ? EYE_OFF_SVG : EYE_SVG;
  const label = hidden === true ? `${what} 그래프에 보이기` : `${what} 그래프에서 숨기기`;
  b.title = label + (hidden === 'some' ? ' (일부 숨김)' : '');
  b.setAttribute('aria-label', label);
  b.setAttribute('aria-pressed', String(hidden === true));
  b.draggable = false;
  b.addEventListener('click', (e) => { e.stopPropagation(); onToggle(); });
  b.addEventListener('dblclick', (e) => e.stopPropagation());
  b.addEventListener('mousedown', (e) => e.stopPropagation());
  // Inside a section header (role=button): Enter/Space must not also fold the section.
  b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
  return b;
}

// ---- sidebar -----------------------------------------------------------------------------

// Expanded/collapsed state of sidebar sections and branch folders, kept per viewer.
// Keys: "sec:<local|remote|tag|stash>" and "dir:<type>:<folder path>". Missing = default.
const SIDEBAR_KEY = 'gitdonaldo.sidebar.expanded';
const sidebarOpen = (() => {
  try { return JSON.parse(localStorage.getItem(SIDEBAR_KEY)) || {}; } catch { return {}; }
})();
function setOpen(key, open) {
  sidebarOpen[key] = open;
  try { localStorage.setItem(SIDEBAR_KEY, JSON.stringify(sidebarOpen)); } catch { /* storage unavailable */ }
}
/** Sections start collapsed; a folder starts open only if it holds the current branch. */
const isOpen = (key, fallback = false) => (key in sidebarOpen ? sidebarOpen[key] : fallback);

function applySection(sec) {
  const node = document.querySelector(`.sec[data-sec="${sec}"]`);
  const open = isOpen(`sec:${sec}`);
  node.classList.toggle('collapsed', !open);
  node.querySelector('.sec-toggle').setAttribute('aria-expanded', String(open));
}

/** While dragging a ref, hovering a closed section/folder for a moment opens it. */
function springOpen(node, open) {
  let timer = null;
  node.addEventListener('dragover', (e) => {
    if (!dragRef) return;
    e.preventDefault();
    if (!timer) timer = setTimeout(open, 600);
  });
  const cancel = () => { clearTimeout(timer); timer = null; };
  node.addEventListener('dragleave', cancel);
  node.addEventListener('drop', cancel);
}

for (const node of document.querySelectorAll('.sec')) {
  const sec = node.dataset.sec;
  const head = node.querySelector('.sec-toggle');
  const toggle = () => { setOpen(`sec:${sec}`, !isOpen(`sec:${sec}`)); applySection(sec); };
  head.addEventListener('click', toggle);
  head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  springOpen(head, () => { if (!isOpen(`sec:${sec}`)) toggle(); });
  applySection(sec);
}

/** Split refs into a folder tree on "/". Remote refs naturally group under their remote. */
function refTree(refs) {
  const root = { dirs: new Map(), leaves: [] };
  for (const r of refs) {
    const parts = r.short.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join('/');
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { name: parts[i], path, dirs: new Map(), leaves: [], refs: [], count: 0, hasHead: false });
      node = node.dirs.get(parts[i]);
      node.count++;
      node.refs.push(r);
      if (r.isHead) node.hasHead = true;
    }
    node.leaves.push({ ref: r, name: parts[parts.length - 1] });
  }
  return root;
}

function refRow(r, name, depth) {
  const li = el('li', 'ref');
  li.style.paddingLeft = `${8 + depth * 14}px`;
  if (r.isHead) li.classList.add('head');
  const hidden = isHiddenRef(r);
  if (hidden) li.classList.add('hidden-ref');
  li.appendChild(el('span', `dot ${r.type === 'tag' ? 'tag' : (r.isHead ? 'head' : 'branch')}`));
  li.appendChild(el('span', 'label', name));
  if (r.isHead && state.aheadBehind && !state.aheadBehind.noUpstream) {
    const { ahead, behind } = state.aheadBehind;
    if (ahead || behind) li.appendChild(el('span', 'ab', `${ahead ? '↑' + ahead : ''}${behind ? '↓' + behind : ''}`));
  }
  li.appendChild(el('span', 'mini', (r.target || r.oid).slice(0, 7)));
  li.appendChild(eyeButton(hidden, r.short, () => setRefsHidden(r.refname, !hidden)));
  li.title = r.refname + (r.upstream ? ` → ${r.upstream}` : '') + '\n더블클릭: 체크아웃 · 우클릭: 메뉴 · 드래그: 다른 ref에 놓아 머지/리베이스';
  makeRefDraggable(li, r);
  li.addEventListener('click', () => {
    const target = r.target || r.oid;
    if (isHiddenRef(r)) { toast(`${r.short}은(는) 숨긴 ref입니다. 눈 아이콘으로 다시 보이게 할 수 있습니다.`, 'warn'); return; }
    const row = document.querySelector(`#commitList li[data-hash="${target}"]`);
    if (!row) { toast(`${r.short}의 커밋은 불러온 ${state.commits.length}개 밖에 있습니다.`, 'warn'); return; }
    toggleFocus(r);
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.click();
  });
  li.addEventListener('dblclick', () => { if (r.type !== 'tag' && !r.isHead) checkout(r.short); });
  li.addEventListener('contextmenu', (e) => refMenu(e, r));
  return li;
}

function renderTree(ul, node, type, depth) {
  const dirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const d of dirs) {
    const key = `dir:${type}:${d.path}`;
    const open = isOpen(key, d.hasHead);
    const li = el('li', `folder${open ? ' open' : ''}${d.hasHead ? ' has-head' : ''}`);
    li.style.paddingLeft = `${8 + depth * 14}px`;
    li.dataset.path = d.path;
    li.setAttribute('aria-expanded', String(open));
    li.appendChild(el('span', 'caret', '▸'));
    li.appendChild(el('span', 'folder-icon', open ? '📂' : '📁'));
    li.appendChild(el('span', 'label', d.name));
    li.appendChild(el('span', 'mini', String(d.count)));
    const nHidden = d.refs.filter((r) => isHiddenRef(r)).length;
    const hidden = nHidden === d.refs.length ? true : (nHidden ? 'some' : false);
    if (hidden === true) li.classList.add('hidden-ref');
    li.appendChild(eyeButton(hidden, `${d.path}/`, () => setRefsHidden(`${REF_PREFIX[type]}${d.path}/`, hidden !== true)));
    li.title = `${d.path}/ — ${d.count}개` + (nHidden ? ` (숨김 ${nHidden}개)` : '');
    const toggle = () => { setOpen(key, !isOpen(key, d.hasHead)); renderRefs(state.refs); };
    li.addEventListener('click', toggle);
    springOpen(li, () => { if (!isOpen(key, d.hasHead)) toggle(); });
    ul.appendChild(li);
    if (open) renderTree(ul, d, type, depth + 1);
  }
  for (const { ref, name } of node.leaves) ul.appendChild(refRow(ref, type === 'tag' ? ref.short : name, depth));
}

function renderRefs(refs) {
  const groups = { local: [], remote: [], tag: [] };
  for (const r of refs) {
    if (!isListedRef(r)) continue;
    groups[r.type]?.push(r);
  }
  const fill = (ulId, countId, arr, type) => {
    const ul = $(ulId); ul.innerHTML = '';
    $(countId).textContent = arr.length;
    sectionEye(type, arr);
    // Tags stay flat (names like v1.0 rarely use "/"); branches fold on "/".
    renderTree(ul, type === 'tag' ? { dirs: new Map(), leaves: arr.map((r) => ({ ref: r, name: r.short })) } : refTree(arr), type, 0);
  };
  fill('localRefs', 'localCount', groups.local, 'local');
  fill('remoteRefs', 'remoteCount', groups.remote, 'remote');
  fill('tagRefs', 'tagCount', groups.tag, 'tag');
}

const SECTION_NAME = { local: 'LOCAL 브랜치 전체', remote: 'REMOTE 브랜치 전체', tag: '태그 전체' };

/** Eye toggle in a LOCAL/REMOTE/TAGS header: hides or shows every ref of that section at once. */
function sectionEye(type, refs) {
  const head = document.querySelector(`.sec[data-sec="${type}"] > .sec-toggle`);
  head.querySelector('.eye')?.remove();
  head.classList.remove('hidden-ref');
  if (!refs.length) return;
  const nHidden = refs.filter((r) => isHiddenRef(r)).length;
  const hidden = nHidden === refs.length ? true : (nHidden ? 'some' : false);
  if (hidden === true) head.classList.add('hidden-ref');
  const b = eyeButton(hidden, SECTION_NAME[type], () => setRefsHidden(REF_PREFIX[type], hidden !== true));
  if (nHidden) b.title += ` · 숨김 ${nHidden}/${refs.length}개`;
  head.appendChild(b);
}

function renderStashes(stashes) {
  const ul = $('stashList');
  ul.innerHTML = '';
  $('stashCount').textContent = stashes.length;
  for (const s of stashes) {
    const li = document.createElement('li');
    li.appendChild(el('span', 'dot stash'));
    li.appendChild(el('span', 'label', stashTitle(s)));
    li.appendChild(el('span', 'mini', `{${s.index}}`));
    li.title = `${s.ref}: ${s.message}\n클릭: 변경 내용 · 우클릭: apply / pop / drop`;
    li.addEventListener('contextmenu', (e) => stashMenu(e, s));
    li.addEventListener('click', () => {
      selectStash(s);
      rowOf(`stash:${s.hash}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    ul.appendChild(li);
  }
}

function renderStatusSummary(status) {
  const n = status.count;
  $('status').innerHTML = n > 0
    ? `<span class="dirty">● ${n} change${n > 1 ? 's' : ''}</span>`
    : '<span class="clean">✓ clean</span>';
}

// ---- working area ------------------------------------------------------------------------

const XY_LABEL = { M: 'M', A: 'A', D: 'D', R: 'R', C: 'C', U: '!', '?': '+', T: 'T' };

function fileRow(f, side) {
  const li = el('li', f.conflicted ? 'conflicted' : '');
  const code = f.conflicted ? '!' : side === 'staged' ? f.xy[0] : (f.untracked ? '?' : f.xy[1]);
  li.appendChild(el('span', `xy xy-${f.conflicted ? 'U' : code === '?' ? 'N' : code}`, XY_LABEL[code] || code));
  const name = el('span', 'fname', f.path);
  name.title = (f.origPath ? `${f.origPath} → ` : '') + f.path + (f.conflicted ? '\n충돌: 해결한 뒤 스테이징하세요' : '');
  li.appendChild(name);
  const acts = el('span', 'facts');
  if (side === 'unstaged') {
    if (!f.conflicted) {
      const d = el('button', 'icon danger-text', '↺');
      d.title = '변경 버리기';
      d.addEventListener('click', (e) => { e.stopPropagation(); runWrite('/api/discard', { paths: [f.path] }, { label: 'discard', success: `${f.path} 변경 버림` }); });
      acts.appendChild(d);
    }
    const s = el('button', 'icon', '+');
    s.title = f.conflicted ? '해결됨으로 표시 (스테이징)' : '스테이징';
    s.addEventListener('click', (e) => { e.stopPropagation(); runWrite('/api/stage', { paths: [f.path] }, { label: 'stage' }); });
    acts.appendChild(s);
    li.addEventListener('dblclick', () => runWrite('/api/stage', { paths: [f.path] }, { label: 'stage' }));
  } else {
    const u = el('button', 'icon', '−');
    u.title = '스테이징 취소';
    const paths = f.origPath ? [f.path, f.origPath] : [f.path];
    u.addEventListener('click', (e) => { e.stopPropagation(); runWrite('/api/unstage', { paths }, { label: 'unstage' }); });
    acts.appendChild(u);
    li.addEventListener('dblclick', () => runWrite('/api/unstage', { paths }, { label: 'unstage' }));
  }
  li.appendChild(acts);
  return li;
}

function renderWorkArea() {
  const st = state.status;
  $('workArea').hidden = !state.workOpen || !st;
  $('workSplit').hidden = $('workArea').hidden;
  if (!st) return;
  const unstaged = st.files.filter((f) => f.unstaged);
  const staged = st.files.filter((f) => f.staged);
  const fill = (ulId, list, side, emptyMsg) => {
    const ul = $(ulId);
    ul.innerHTML = '';
    if (!list.length) ul.appendChild(el('li', 'empty-row', emptyMsg));
    for (const f of list) ul.appendChild(fileRow(f, side));
  };
  fill('unstagedList', unstaged, 'unstaged', '변경 없음');
  fill('stagedList', staged, 'staged', '스테이징된 파일 없음');
  $('unstagedCount').textContent = unstaged.length;
  $('stagedCount').textContent = staged.length;
  $('stageAllBtn').disabled = !unstaged.length;
  $('discardAllBtn').disabled = !unstaged.some((f) => !f.conflicted);
  $('unstageAllBtn').disabled = !staged.length;
  const op = state.opState && state.opState.op;
  $('commitBtn').textContent = op === 'merge' ? 'Commit (머지 완료)' : `Commit${staged.length ? ` (${staged.length})` : ''}`;
  $('waSummary').textContent = st.branchLine ? `· ${st.branchLine}` : '';
}

function renderOpBanner() {
  const s = state.opState;
  const banner = $('opBanner');
  if (!s || !s.op) { banner.hidden = true; return; }
  banner.hidden = false;
  const n = s.conflicts.length;
  $('opText').textContent = `⚠ ${s.op} 진행 중 — ` + (n
    ? `충돌 ${n}개: ${s.conflicts.slice(0, 4).join(', ')}${n > 4 ? ' …' : ''}. 해결 후 스테이징하고 계속하세요.`
    : '충돌이 모두 해결됐습니다. 계속을 눌러 마무리하세요.');
  $('opContinueBtn').disabled = n > 0;
}

function renderRemoteBar() {
  const ab = state.aheadBehind;
  $('remotebar').hidden = !state.repo;
  if (!ab) return;
  const setBadge = (id, n, ch) => { $(id).hidden = !n; $(id).textContent = `${ch}${n}`; };
  setBadge('aheadBadge', ab.ahead, '↑');
  setBadge('behindBadge', ab.behind, '↓');
  $('pullBtn').disabled = Boolean(ab.noUpstream);
  $('pullBtn').title = ab.noUpstream ? 'upstream이 없어 pull 할 수 없습니다' : `${ab.upstream}에서 pull`;
  $('pushBtn').title = ab.noUpstream ? 'upstream을 설정하며 push (git push -u)' : `${ab.upstream}(으)로 push`;
}

// ---- repo tabs ---------------------------------------------------------------------------

/**
 * Each tab is one repo. Only the active tab is loaded; switching re-queries the server (it is
 * stateless) and restores what the tab was showing: selected commit, branch focus, scroll,
 * working-area toggle and the unfinished commit message.
 *   path  : repo path sent as ?repo= ('' = server default in browser mode)
 *   blank : a new browser-mode tab that waits for a path instead of loading the server default
 *   ui    : saved view state while the tab is in the background
 */
const TABS_KEY = 'gitdonaldo.tabs';
const tabs = { list: [], active: 0 };
let tabSeq = 0;
const makeTab = (path = '', extra = {}) => ({ id: ++tabSeq, path, name: '', dirty: 0, error: false, blank: false, ui: null, ...extra });
const activeTab = () => tabs.list[tabs.active];
const baseName = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop();

function initTabs() {
  const url = new URL(location.href);
  const fromUrl = [...new Set(url.searchParams.getAll('repo').filter(Boolean))];
  let paths = [], active = 0;
  if (desktop) {
    // The main process passes the saved tabs in the window URL.
    paths = fromUrl;
    active = Number(url.searchParams.get('active')) || 0;
  } else {
    try {
      const saved = JSON.parse(localStorage.getItem(TABS_KEY)) || {};
      if (Array.isArray(saved.paths)) paths = saved.paths.filter((p) => typeof p === 'string' && p);
      active = Number(saved.active) || 0;
    } catch { /* storage unavailable */ }
    // ?repo= in the page URL opens (or focuses) that repo on top of the saved tabs.
    fromUrl.forEach((p, k) => {
      let i = paths.indexOf(p);
      if (i < 0) { paths.push(p); i = paths.length - 1; }
      if (k === 0) active = i;
    });
  }
  tabs.list = (paths.length ? paths : ['']).map((p) => makeTab(p));
  tabs.active = Math.min(Math.max(0, active), tabs.list.length - 1);
  $('repoInput').value = activeTab().path;
}

function saveTabs() {
  const open = tabs.list.filter((t) => t.path && !t.error);
  const active = Math.max(0, open.indexOf(activeTab()));
  if (desktop) { desktop.rememberTabs(open.map((t) => t.path), active); return; }
  try { localStorage.setItem(TABS_KEY, JSON.stringify({ paths: open.map((t) => t.path), active })); } catch { /* storage unavailable */ }
}

function captureUi(t) {
  t.ui = {
    selected: state.selected, focusRef: state.focusRef, workOpen: state.workOpen,
    scrollTop: $('graphScroll').scrollTop,
    msg: $('commitMsg').value, coAuthors: $('coAuthors').value, amend: $('amendChk').checked,
  };
}

function restoreUi(t) {
  const u = t.ui || {};
  state.focusRef = u.focusRef || null;
  state.workOpen = u.workOpen !== undefined ? u.workOpen : true;
  $('commitMsg').value = u.msg || '';
  $('coAuthors').value = u.coAuthors || '';
  $('amendChk').checked = Boolean(u.amend);
}

/** Show the active tab: drop the previous repo's view, restore this tab's and load it. */
function enterTab() {
  hideMenu();
  if (closeModal) closeModal(null);
  resetView();
  restoreUi(activeTab());
  $('repoinfo').textContent = 'loading…';
  $('repoInput').value = activeTab().path;
  renderTabs();
  saveTabs();
  load({ restore: true });
}

function switchTab(i) {
  if (i === tabs.active || !tabs.list[i]) return;
  if (state.busy) { toast('작업이 끝난 뒤 탭을 바꿀 수 있습니다.', 'warn'); return; }
  captureUi(activeTab());
  tabs.active = i;
  enterTab();
}

function closeTab(i) {
  if (!tabs.list[i]) return;
  const wasActive = i === tabs.active;
  if (wasActive && state.busy) { toast('작업이 끝난 뒤 탭을 닫을 수 있습니다.', 'warn'); return; }
  tabs.list.splice(i, 1);
  if (!tabs.list.length) tabs.list.push(makeTab('', { blank: !desktop }));
  if (wasActive) {
    tabs.active = Math.min(i, tabs.list.length - 1);
    enterTab();
  } else {
    if (i < tabs.active) tabs.active--;
    renderTabs();
    saveTabs();
  }
}

/** Open a repo: focus its tab if already open, reuse an empty active tab, or add a new tab. */
function openRepo(path) {
  const existing = tabs.list.findIndex((t) => t.path === path);
  if (existing === tabs.active) { load(); return; }
  if (existing >= 0) { switchTab(existing); return; }
  if (state.busy) { toast('작업이 끝난 뒤 레포를 열 수 있습니다.', 'warn'); return; }
  const cur = activeTab();
  if (!cur.path) {
    Object.assign(cur, { path, name: '', ui: null, error: false, blank: false });
  } else {
    captureUi(cur);
    tabs.list.splice(tabs.active + 1, 0, makeTab(path));
    tabs.active++;
  }
  enterTab();
}

function newTab() {
  if (desktop) { openRepoDialog(); return; }
  if (state.busy) { toast('작업이 끝난 뒤 탭을 열 수 있습니다.', 'warn'); return; }
  captureUi(activeTab());
  tabs.list.push(makeTab('', { blank: true }));
  tabs.active = tabs.list.length - 1;
  enterTab();
  $('repoInput').focus();
}

/**
 * The server resolves a subdirectory to the repo's top level. If that turns out to be a repo
 * another tab already shows, drop the duplicate and switch to the existing tab.
 */
function dedupeActiveTab() {
  const cur = activeTab();
  const other = tabs.list.findIndex((t) => t !== cur && t.path === cur.path);
  if (other < 0) return false;
  const keep = tabs.list[other];
  tabs.list.splice(tabs.active, 1);
  tabs.active = tabs.list.indexOf(keep);
  toast(`${cur.name || baseName(cur.path)}은(는) 이미 열려 있어 그 탭으로 이동했습니다.`, 'warn');
  enterTab();
  return true;
}

let dragTabFrom = null;
function moveTab(from, to) {
  if (from === to || from + 1 === to) return;
  const act = activeTab();
  const [t] = tabs.list.splice(from, 1);
  tabs.list.splice(to > from ? to - 1 : to, 0, t);
  tabs.active = tabs.list.indexOf(act);
  renderTabs();
  saveTabs();
}

function renderTabs() {
  const box = $('tabList');
  box.innerHTML = '';
  tabs.list.forEach((t, i) => {
    const on = i === tabs.active;
    const label = t.name || (t.path ? baseName(t.path) : (desktop || t.blank ? '새 탭' : '기본 레포'));
    const tab = el('div', `tab${on ? ' active' : ''}${t.error ? ' error' : ''}`);
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(on));
    tab.dataset.path = t.path;
    tab.title = (t.path || label) + (i < 9 ? `\nCtrl/Cmd+${i + 1}` : '') + '\n가운데 클릭: 닫기 · 드래그: 순서 바꾸기';
    if (t.dirty && !t.error) {
      const dot = el('span', 'tab-dirty');
      dot.title = `변경 ${t.dirty}개 (마지막으로 불러온 시점)`;
      tab.appendChild(dot);
    }
    tab.appendChild(el('span', 'tab-label', label));
    const x = el('button', 'tab-close', '×');
    x.title = '탭 닫기';
    x.addEventListener('click', (e) => { e.stopPropagation(); closeTab(i); });
    tab.appendChild(x);
    tab.addEventListener('click', () => switchTab(i));
    tab.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(i); } });

    tab.draggable = true;
    tab.addEventListener('dragstart', (e) => {
      dragTabFrom = i;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', t.path || label);
    });
    tab.addEventListener('dragend', () => {
      dragTabFrom = null;
      box.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
    });
    const after = (e) => { const r = tab.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
    tab.addEventListener('dragover', (e) => {
      if (dragTabFrom == null) return;
      e.preventDefault();
      const a = after(e);
      tab.classList.toggle('drop-after', a);
      tab.classList.toggle('drop-before', !a);
    });
    tab.addEventListener('dragleave', () => tab.classList.remove('drop-before', 'drop-after'));
    tab.addEventListener('drop', (e) => {
      if (dragTabFrom == null) return;
      e.preventDefault();
      tab.classList.remove('drop-before', 'drop-after');
      moveTab(dragTabFrom, i + (after(e) ? 1 : 0));
    });
    box.appendChild(tab);
  });
  const act = box.children[tabs.active];
  if (act) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

$('newTabBtn').addEventListener('click', newTab);
$('newTabBtn').title = desktop ? '레포 열기 (새 탭)' : '새 탭';
$('tabList').addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { $('tabList').scrollLeft += e.deltaY; e.preventDefault(); }
}, { passive: false });

// Ctrl+Tab / Ctrl+Shift+Tab (also Ctrl+PageDown/PageUp) cycle tabs; Ctrl/Cmd+1…8 pick one, 9 = last.
document.addEventListener('keydown', (e) => {
  if (closeModal || tabs.list.length < 2) return;
  const n = tabs.list.length;
  let to = null;
  if (e.ctrlKey && (e.key === 'Tab' || e.key === 'PageDown' || e.key === 'PageUp')) {
    const back = e.key === 'PageUp' || (e.key === 'Tab' && e.shiftKey);
    to = (tabs.active + (back ? n - 1 : 1)) % n;
  } else if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
    to = e.key === '9' ? n - 1 : Number(e.key) - 1;
    if (to >= n) return;
  }
  if (to == null) return;
  e.preventDefault();
  switchTab(to);
});

// ---- load --------------------------------------------------------------------------------

function hiddenNote(refs) {
  const n = refs.filter((r) => isListedRef(r) && isHiddenRef(r)).length;
  return n ? ` · <span class="hint" title="사이드바의 눈 아이콘으로 다시 보이게 할 수 있습니다">ref ${n}개 숨김</span>`
    + ' <button type="button" class="linkbtn" data-act="show-all-refs" title="숨긴 브랜치·태그를 모두 그래프에 다시 보이기">모두 보이기</button>' : '';
}

let loadSeq = 0;
/** restore: re-apply the active tab's saved selection and scroll position (tab switch). */
async function load({ restore = false } = {}) {
  const tab = activeTab();
  const seq = ++loadSeq;
  if (!tab.path && (desktop || tab.blank)) {
    resetView();
    $('repoinfo').innerHTML = desktop
      ? '<span class="hint">📂 열기 버튼으로 git 저장소 폴더를 선택하세요</span>'
      : '<span class="hint">repo 경로를 입력하세요</span>';
    $('sbLeft').textContent = '—';
    renderTabs();
    return;
  }
  try {
    const [repo, refs, commits, status, aheadBehind, opState, stashes] = await Promise.all([
      api('/api/repo'), api('/api/refs'), api('/api/commits', { limit: 400, hide: hiddenList() }), api('/api/status'),
      api('/api/ahead-behind'), api('/api/op-state'), api('/api/stashes'),
    ]);
    if (seq !== loadSeq) return; // another tab (or a newer reload) took over meanwhile
    if (repo.error) throw new Error(repo.error);
    if (commits.error) throw new Error(commits.error);
    Object.assign(tab, { path: repo.path, name: repo.name, dirty: status.count || 0, error: false, blank: false });
    if (dedupeActiveTab()) return;
    const repoChanged = !state.repo || state.repo.path !== repo.path;
    Object.assign(state, { repo, refs, commits, status, aheadBehind, opState, stashes });

    $('repoinfo').innerHTML = `<b>${escapeHtml(repo.name)}</b> · on <b>${escapeHtml(repo.currentBranch)}</b> · ${commits.length} commits loaded${hiddenNote(refs)}`;
    $('repoinfo').querySelector('[data-act="show-all-refs"]')?.addEventListener('click', showAllRefs);
    $('repoInput').value = repo.path;

    renderStatusSummary(status);
    const { rows, laneCount } = layout(graphItems(state));
    const refHashes = new Set(visibleRefs(refs).map((r) => r.target || r.oid));
    state.graph = { rows, laneCount, refHashes };
    if (state.focusRef && !visibleRefs(refs).some((r) => r.refname === state.focusRef)) state.focusRef = null;
    const gw = drawGraph(rows, laneCount, refHashes, focusSet());
    renderList(rows, gw, refs);
    renderRefs(refs);
    applyFocus(false);
    renderStashes(stashes);
    renderWorkArea();
    renderOpBanner();
    renderRemoteBar();

    // Commits and stashes never change, so their panel stays as it is; uncommitted changes do.
    if (repoChanged || !state.selected || (state.selected !== 'wip' && !rowOf(state.selected))) clearDetail();
    else if (state.selected === 'wip') { if (!selectKey('wip')) clearDetail(); }
    else rowOf(state.selected).classList.add('selected');
    if (restore && tab.ui) {
      $('graphScroll').scrollTop = tab.ui.scrollTop || 0;
      if (tab.ui.selected) selectKey(tab.ui.selected);
    }
    $('sbLeft').textContent = repo.path;
    renderTabs();
    saveTabs();
  } catch (e) {
    if (seq !== loadSeq) return;
    tab.error = e.message !== 'no repo selected';
    resetView();
    $('repoinfo').innerHTML = e.message === 'no repo selected'
      ? '<span class="hint">repo 경로를 입력하세요</span>'
      : `<span class="error">${escapeHtml(e.message)}</span>`;
    renderTabs();
    saveTabs();
  }
}

/** Empty every repo-specific view (error, blank tab, or before showing another tab). */
function resetView() {
  Object.assign(state, { repo: null, commits: [], refs: [], graph: null, status: null, opState: null, aheadBehind: null, stashes: [] });
  $('commitList').innerHTML = '';
  $('graph').innerHTML = '';
  state.focusRef = null;
  applyFocus(false);
  for (const id of ['localRefs', 'remoteRefs', 'tagRefs', 'stashList']) $(id).innerHTML = '';
  for (const id of ['localCount', 'remoteCount', 'tagCount', 'stashCount']) $(id).textContent = '0';
  $('status').textContent = '—';
  clearDetail();
  renderWorkArea();
  renderOpBanner();
  $('remotebar').hidden = true;
}

// ---- wiring ------------------------------------------------------------------------------

// ---- resizable panes ---------------------------------------------------------------------

/**
 * Each splitter drives one CSS variable (px). `sign` is +1 when dragging right/down grows the
 * pane, -1 when it shrinks it. Bounds may depend on the current layout, so they are functions.
 */
const PANE_KEY = 'gitdonaldo.panes';
const layoutW = () => $('layout').clientWidth;
const SPLITS = {
  sidebar: { v: '--sidebar-w', axis: 'x', sign: 1, el: () => $('sidebar'), min: () => 150, max: () => Math.min(520, layoutW() - $('detail').offsetWidth - 320) },
  detail: { v: '--detail-w', axis: 'x', sign: -1, el: () => $('detail'), min: () => 200, max: () => Math.min(720, layoutW() - $('sidebar').offsetWidth - 320) },
  refcol: { v: '--refcol-w', axis: 'x', sign: 1, el: () => document.querySelector('.c-refcol') || { offsetWidth: REFCOL_W }, min: () => 60, max: () => 420 },
  work: { v: '--work-h', axis: 'y', sign: -1, el: () => $('workArea'), min: () => 120, max: () => $('graphpane').clientHeight - 80 },
  waLeft: { v: '--wa-left-w', axis: 'x', sign: 1, el: () => document.querySelector('.wa-col'), min: () => 150,
    max: () => document.querySelector('.wa-grid').clientWidth - document.querySelector('.wa-commit').offsetWidth - 150 },
  waCommit: { v: '--wa-commit-w', axis: 'x', sign: -1, el: () => document.querySelector('.wa-commit'), min: () => 180,
    max: () => document.querySelector('.wa-grid').clientWidth - document.querySelector('.wa-col').offsetWidth - 150 },
};
const paneSizes = (() => { try { return JSON.parse(localStorage.getItem(PANE_KEY)) || {}; } catch { return {}; } })();
const savePanes = () => { try { localStorage.setItem(PANE_KEY, JSON.stringify(paneSizes)); } catch { /* storage unavailable */ } };
const rootStyle = document.documentElement.style;
for (const [name, px] of Object.entries(paneSizes)) if (SPLITS[name] && Number.isFinite(px)) rootStyle.setProperty(SPLITS[name].v, px + 'px');

for (const handle of document.querySelectorAll('.splitter[data-split]')) {
  const name = handle.dataset.split;
  const sp = SPLITS[name];
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const start = sp.axis === 'x' ? e.clientX : e.clientY;
    const target = sp.el();
    const base = sp.axis === 'x' ? target.offsetWidth : target.offsetHeight;
    const min = sp.min(), max = Math.max(min, sp.max());
    handle.classList.add('active');
    document.body.classList.add('resizing', sp.axis === 'x' ? 'col-resize' : 'row-resize');
    let size = base;
    const move = (ev) => {
      const d = (sp.axis === 'x' ? ev.clientX : ev.clientY) - start;
      size = Math.round(Math.min(max, Math.max(min, base + sp.sign * d)));
      rootStyle.setProperty(sp.v, size + 'px');
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      handle.classList.remove('active');
      document.body.classList.remove('resizing', 'col-resize', 'row-resize');
      if (size !== base) { paneSizes[name] = size; savePanes(); }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', () => {
    rootStyle.removeProperty(sp.v);
    delete paneSizes[name];
    savePanes();
  });
}

// Scrollbars stay faint until hovered; show them while a container is scrolling (style.css).
const scrollTimers = new WeakMap();
document.addEventListener('scroll', (e) => {
  const t = e.target === document ? document.documentElement : e.target;
  if (!(t instanceof Element)) return;
  t.classList.add('scrolling');
  clearTimeout(scrollTimers.get(t));
  scrollTimers.set(t, setTimeout(() => t.classList.remove('scrolling'), 900));
}, true);
// Chromium does not repaint a custom scrollbar when only :hover changes, so hover is a class too.
for (const id of ['graphScroll', 'sidebar', 'detail', 'unstagedList', 'stagedList']) {
  const n = $(id);
  n.addEventListener('mouseenter', () => n.classList.add('sb-hover'));
  n.addEventListener('mouseleave', () => n.classList.remove('sb-hover'));
}

$('refreshBtn').addEventListener('click', () => load());
$('focusClearBtn').addEventListener('click', clearFocus);
async function openRepoDialog() {
  const picked = await desktop.selectRepo();
  if (picked) openRepo(picked);
}
if (desktop) {
  $('openBtn').hidden = false;
  $('openBtn').title = '폴더 열기 (새 탭)';
  $('openBtn').addEventListener('click', openRepoDialog);
  desktop.onOpenRepoRequest(openRepoDialog);
  desktop.onCloseTabRequest(() => closeTab(tabs.active));
}
$('repoInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const v = e.target.value.trim();
  const other = v ? tabs.list.findIndex((t, k) => k !== tabs.active && t.path === v) : -1;
  if (other >= 0) { switchTab(other); return; }
  if (state.busy) { toast('작업이 끝난 뒤 레포를 바꿀 수 있습니다.', 'warn'); return; }
  Object.assign(activeTab(), { path: v, name: '', ui: null, error: false, blank: false });
  load();
});

$('status').addEventListener('click', () => { state.workOpen = !state.workOpen; renderWorkArea(); });
$('waCloseBtn').addEventListener('click', () => { state.workOpen = false; renderWorkArea(); });

$('stageAllBtn').addEventListener('click', stageAll);
$('unstageAllBtn').addEventListener('click', unstageAll);
$('discardAllBtn').addEventListener('click', () => runWrite('/api/discard', { all: true }, { label: 'discard', success: '작업 트리 변경을 버렸습니다' }));

async function doCommit() {
  const message = $('commitMsg').value;
  const res = await runWrite('/api/commit', {
    message,
    amend: $('amendChk').checked,
    coAuthors: $('coAuthors').value.trim() || undefined,
  }, { label: 'commit', success: (r) => `커밋 ${r.hash.slice(0, 7)} 생성`, button: $('commitBtn') });
  if (res) { $('commitMsg').value = ''; $('amendChk').checked = false; }
}
$('commitBtn').addEventListener('click', doCommit);
$('commitMsg').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doCommit(); }
});
$('amendChk').addEventListener('change', async () => {
  if (!$('amendChk').checked || $('commitMsg').value.trim() || !state.repo || !state.repo.head) return;
  const d = await api('/api/commit', { hash: state.repo.head });
  if (!d.error) $('commitMsg').value = d.subject + (d.body ? `\n\n${d.body.trim()}` : '');
});

$('stashBtn').addEventListener('click', promptStash);

$('opContinueBtn').addEventListener('click', () => runWrite('/api/op/continue', {}, { label: 'continue', success: (r) => `${r.continued} 완료` }));
$('opAbortBtn').addEventListener('click', async () => {
  const op = state.opState && state.opState.op;
  const ok = await openDialog({ title: `${op} 중단`, message: `${op} 이전 상태로 되돌립니다. 충돌 해결 중이던 내용은 사라집니다.`, okLabel: '중단', danger: true });
  if (ok) runWrite('/api/op/abort', {}, { label: 'abort', success: (r) => `${r.aborted} 중단됨` });
});

$('fetchBtn').addEventListener('click', () => runWrite('/api/fetch', { all: true }, { label: 'fetch', success: 'fetch 완료', button: $('fetchBtn') }));
$('pullBtn').addEventListener('click', () => runWrite('/api/pull', {}, { label: 'pull', success: 'pull 완료', button: $('pullBtn') }));
const push = (extra = {}) => runWrite('/api/push', extra, {
  label: 'push', button: $('pushBtn'),
  success: (r) => `${r.remote}/${r.branch}(으)로 push${r.force ? ` (${r.force === 'lease' ? '--force-with-lease' : '--force'})` : ''}${r.setUpstream ? ' · upstream 설정' : ''}`,
});
$('pushBtn').addEventListener('click', () => push());
$('pushMoreBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  const r = e.currentTarget.getBoundingClientRect();
  openMenu(r.left, r.bottom + 4, [
    { label: 'Push', action: () => push() },
    '-',
    { label: 'Force push (--force-with-lease)…', danger: true, action: () => push({ force: 'lease' }) },
    { label: 'Force push (--force)…', danger: true, action: () => push({ force: 'force' }) },
  ]);
});

initTabs();
renderTabs();
load({ restore: true });
