'use strict';

// End-to-end check of the Electron app (dev build, or a packaged binary passed as argv[2]).
//   npm run test:e2e                       # dev: electron .
//   npm run test:e2e -- dist/linux-unpacked/gitdonaldo
// Headless Linux: xvfb-run -a npm run test:e2e

const { _electron: electron } = require('playwright-core');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const packaged = process.argv[2] ? path.resolve(process.argv[2]) : null;
const exe = packaged || require('electron');
const sandboxFlag = process.platform === 'linux' ? ['--no-sandbox'] : [];
const appArgs = packaged ? sandboxFlag : [...sandboxFlag, ROOT];

const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-cfg-'));
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-repo-'));
const g = (...a) => execFileSync('git', ['-C', repo, ...a]);
g('init', '-q', '-b', 'main');
g('config', 'user.name', 'T');
g('config', 'user.email', 't@example.com');
for (const m of ['one', 'two']) g('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', m);
// A second repo for the tab checks.
const repo2 = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-repo2-'));
execFileSync('git', ['-C', repo2, 'init', '-q', '-b', 'trunk']);
execFileSync('git', ['-C', repo2, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'solo']);
fs.mkdirSync(path.join(repo2, 'sub'));

// Isolate settings.json (userData) from the real profile.
const env = { ...process.env, GITDONALDO_USER_DATA: cfg };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const firstWindowPrefs = ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();

function rawStatus(port, p, headers) {
  return new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p, headers }, (r) => { r.resume(); res(r.statusCode); }).on('error', rej));
}

(async () => {
  // ---- first launch: no repo yet ------------------------------------------------------
  let app = await electron.launch({ executablePath: exe, args: appArgs, env });
  let win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await win.waitForFunction(() => document.querySelector('#repoinfo').textContent !== 'loading…');
  check(/열기 버튼/.test(await win.textContent('#repoinfo')), 'first launch asks to open a folder');
  check(await win.isVisible('#openBtn'), 'open button is visible');

  const url = new URL(win.url());
  const token = url.searchParams.get('token');
  check(url.hostname === '127.0.0.1' && Number(url.port) > 0 && /^[0-9a-f]{64}$/.test(token || ''), 'loopback, random port, per-launch token');

  const prefs = await app.evaluate(firstWindowPrefs);
  check(prefs.contextIsolation && !prefs.nodeIntegration && prefs.sandbox, 'contextIsolation + sandbox on, nodeIntegration off');
  check(await win.evaluate(() => typeof require === 'undefined' && typeof process === 'undefined'), 'no Node globals in renderer');
  check(JSON.stringify(await win.evaluate(() => Object.keys(window.gitdonaldo).sort()))
    === JSON.stringify(['isDesktop', 'onCloseTabRequest', 'onOpenRepoRequest', 'rememberTabs', 'selectRepo']), 'bridge exposes only 5 members');

  // ---- backend hardening --------------------------------------------------------------
  const api = `${url.origin}/api/repo?repo=${encodeURIComponent(repo)}`;
  check((await fetch(api)).status === 403, 'API without token -> 403');
  check((await fetch(api, { headers: { 'x-gitdonaldo-token': token } })).status === 200, 'API with token -> 200');
  check(await rawStatus(url.port, '/', { host: 'evil.example' }) === 403, 'foreign Host header -> 403');
  check(((await fetch(`${url.origin}/`)).headers.get('content-security-policy') || '').includes("default-src 'self'"), 'CSP header');

  // ---- open a repo (dialog stubbed) ---------------------------------------------------
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, repo);
  await win.click('#openBtn');
  await win.waitForSelector('#commitList li');
  check(await win.locator('#commitList li[data-hash]').count() === 2, 'selected repo shows its 2 commits');
  await win.click('#commitList li');
  await win.waitForSelector('#detailBody h2');
  check(await win.textContent('#detailBody h2') === 'two', 'commit detail loads');
  check(errors.length === 0, `no renderer errors ${errors.length ? JSON.stringify(errors) : ''}`);

  // ---- write path: stage + commit through the UI (token sent on POST) -----------------
  const post = await fetch(`${url.origin}/api/stage?repo=${encodeURIComponent(repo)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"all":true}' });
  check(post.status === 403, 'write API without token -> 403');
  fs.writeFileSync(path.join(repo, 'e2e.txt'), 'hello\n');
  await win.click('#refreshBtn');
  await win.waitForSelector('#unstagedList li .fname');
  await win.click('#stageAllBtn');
  await win.waitForFunction(() => document.querySelector('#stagedCount').textContent === '1');
  await win.fill('#commitMsg', 'three');
  await win.click('#commitBtn');
  await win.waitForFunction(() => document.querySelectorAll('#commitList li[data-hash]').length === 3);
  check(execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s']).toString().trim() === 'three', 'stage + commit from the UI');

  // ---- ref chips: single click toggles focus, double click checks out --------------------
  g('branch', 'feat', 'HEAD~1');
  await win.click('#refreshBtn');
  const chip = (name) => win.locator(`#commitList .c-chip[data-refname="refs/heads/${name}"]`);
  const rowTop = () => win.evaluate(() => document.querySelector('#commitList li').getBoundingClientRect().top);
  const head = () => execFileSync('git', ['-C', repo, 'branch', '--show-current']).toString().trim();
  await chip('feat').waitFor();
  const topBefore = await rowTop();
  await chip('feat').click();
  check(await win.isVisible('#focusBar') && await chip('feat').evaluate((n) => n.classList.contains('focused')), 'click on a chip focuses its branch');
  check(await rowTop() === topBefore, 'showing the focus bar does not move the rows');
  await sleep(600); // keep the next click from counting as a double click
  await chip('feat').click();
  check(await win.isHidden('#focusBar') && head() === 'main', 'second single click clears the focus, no checkout');
  await sleep(600);
  // feat sits on the 2nd row, main on the 1st: the top row must not end up under the bar either.
  for (const name of ['feat', 'main']) {
    await chip(name).dblclick();
    const done = await win.waitForFunction((n) => document.querySelector('#commitList .c-chip.head')?.dataset.refname === `refs/heads/${n}`, name, { timeout: 5000 })
      .then(() => true, () => false);
    check(done && head() === name, `double click on the ${name} chip checks it out`);
  }

  // ---- uncommitted changes and stashes in the graph -------------------------------------
  const git = (...a) => execFileSync('git', ['-C', repo, ...a]).toString().trim();
  fs.writeFileSync(path.join(repo, 'e2e.txt'), 'changed\n');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n');
  await win.click('#refreshBtn');
  await win.click('.extra-row.wip');
  await win.waitForFunction(() => document.querySelectorAll('.fcard .dl.add').length === 2);
  check(true, 'uncommitted changes row shows the diff of each file');
  await win.click('.fcard[data-path="e2e.txt"] .stage-check');
  await win.waitForFunction(() => document.querySelector('.fcard[data-path="e2e.txt"] .stage-check').checked && !document.body.classList.contains('busy'));
  check(git('diff', '--cached', '--name-only') === 'e2e.txt', 'checkbox stages one file');
  await win.click('.extra-row.wip', { button: 'right' });
  await win.click('.ctx-item:has-text("Stash")');
  await win.click('#modalOkBtn');
  await win.waitForSelector('.extra-row.stash');
  check(git('status', '--porcelain') === '?? new.txt', 'partly staged: only the staged file is stashed');
  await win.waitForFunction(() => !document.body.classList.contains('busy'));
  await win.click('.extra-row.stash', { button: 'right' });
  await win.click('.ctx-item:has-text("pop")');
  await win.waitForFunction(() => !document.querySelector('.extra-row.stash') && !document.body.classList.contains('busy'));
  check(git('status', '--porcelain') === 'M e2e.txt\n?? new.txt', 'pop from the graph restores the change');
  git('checkout', '-q', '--', 'e2e.txt'); fs.unlinkSync(path.join(repo, 'new.txt'));
  await win.click('#refreshBtn');
  await win.waitForFunction(() => !document.querySelector('.extra-row'));

  // ---- tabs: open a second repo next to the first ---------------------------------------
  const tabCount = () => win.locator('#tabList .tab').count();
  const activeLabel = () => win.textContent('#tabList .tab.active .tab-label');
  await win.click('#commitList li:nth-child(2)');
  await win.waitForFunction(() => document.querySelector('#detailBody h2')?.textContent === 'two');
  await win.fill('#commitMsg', 'draft for repo 1');
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, repo2);
  await win.click('#newTabBtn');
  await win.waitForFunction(() => document.querySelectorAll('#commitList li[data-hash]').length === 1);
  check(await tabCount() === 2 && await activeLabel() === path.basename(repo2), 'open in a new tab: 2 tabs, second active');
  check((await win.textContent('#repoinfo')).includes('trunk'), 'second tab shows its own repo');
  check(await win.inputValue('#commitMsg') === '' && await win.isHidden('#detailBody'), 'new tab starts with an empty draft and no selection');

  await win.click('#tabList .tab:nth-child(1)');
  await win.waitForFunction(() => document.querySelectorAll('#commitList li[data-hash]').length === 3);
  await win.waitForFunction(() => document.querySelector('#detailBody h2')?.textContent === 'two');
  check(await win.inputValue('#commitMsg') === 'draft for repo 1', 'switching back restores the draft');
  check(await win.locator('#commitList li.selected').count() === 1, 'switching back restores the selected commit');

  await win.keyboard.press('Control+Tab');
  await win.waitForFunction(() => document.querySelectorAll('#commitList li[data-hash]').length === 1);
  check(await activeLabel() === path.basename(repo2), 'Ctrl+Tab cycles to the next tab');

  // Opening a subdirectory of an already open repo focuses that tab instead of duplicating it.
  await win.click('#tabList .tab:nth-child(1)');
  await win.waitForFunction(() => document.querySelectorAll('#commitList li[data-hash]').length === 3);
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path.join(repo2, 'sub'));
  await win.click('#openBtn');
  await win.waitForFunction(() => document.querySelectorAll('#tabList .tab').length === 2
    && document.querySelectorAll('#commitList li[data-hash]').length === 1);
  check(await activeLabel() === path.basename(repo2), 'subdir of an open repo reuses its tab');

  const saved = () => JSON.parse(fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8'));
  await sleep(200);
  check(JSON.stringify(saved().openRepos) === JSON.stringify([repo, repo2].map((p) => fs.realpathSync(p)))
    || JSON.stringify(saved().openRepos) === JSON.stringify([repo, repo2]), `open tabs saved ${JSON.stringify(saved().openRepos)}`);

  await win.click('#tabList .tab.active .tab-close');
  await win.waitForFunction(() => document.querySelectorAll('#tabList .tab').length === 1
    && document.querySelectorAll('#commitList li[data-hash]').length === 3);
  check(await activeLabel() === path.basename(repo), 'closing the active tab shows the neighbour');
  await win.click('#newTabBtn'); // reopen repo2 so the relaunch check sees two tabs
  await win.waitForFunction(() => document.querySelectorAll('#tabList .tab').length === 2
    && document.querySelectorAll('#commitList li[data-hash]').length === 1);
  check(errors.length === 0, `no renderer errors after tab use ${errors.length ? JSON.stringify(errors) : ''}`);

  // ---- navigation lock (keep last: Playwright treats the cancelled navigation as pending)
  await win.evaluate(() => { location.href = 'https://example.com/'; });
  await sleep(800);
  check(await app.evaluate(({ BrowserWindow }, origin) => BrowserWindow.getAllWindows()[0].webContents.getURL().startsWith(origin), url.origin),
    'navigation outside the app is blocked');
  await app.close();

  // ---- relaunch: last repo, single instance --------------------------------------------
  app = await electron.launch({ executablePath: exe, args: appArgs, env });
  win = await app.firstWindow();
  await win.waitForSelector('#commitList li', { timeout: 15000 });
  check((await win.textContent('#repoinfo')).includes('trunk'), 'relaunch reopens the last active tab');
  check(await win.locator('#tabList .tab').count() === 2, 'relaunch restores both tabs');
  const second = spawnSync(exe, appArgs, { env, timeout: 15000 });
  check(second.status === 0 && !second.error, 'second launch exits (single-instance lock)');
  await app.close();

  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
