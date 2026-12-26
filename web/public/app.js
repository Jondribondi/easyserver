'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => (x == null ? '–' : Math.round(x) + '%');
function size(b) {
  if (b == null) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1000 && i < 4) { b /= 1024; i++; }
  return (b < 10 && i > 2 ? b.toFixed(1) : Math.round(b)) + ' ' + u[i];
}
function since(s) {
  const d = Math.floor(s / 86400), h = Math.floor(s / 3600), m = Math.floor(s / 60);
  const say = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return d ? say(d, 'day') : h ? say(h, 'hour') : say(m, 'minute');
}
// Changes only what is different, so typing and focus survive each refresh.
function paint(el, html) { const n = el.cloneNode(false); n.innerHTML = html; morph(el, n); }
function morph(a, b) {
  const x = [...a.childNodes], y = [...b.childNodes];
  y.forEach((n, i) => {
    const o = x[i];
    if (!o) return a.appendChild(n);
    if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName) return o.replaceWith(n);
    if (n.nodeType === 3) { if (o.data !== n.data) o.data = n.data; return; }
    for (const t of [...o.attributes]) if (!n.hasAttribute(t.name)) o.removeAttribute(t.name);
    for (const t of n.attributes) if (o.getAttribute(t.name) !== t.value) o.setAttribute(t.name, t.value);
    morph(o, n);
  });
  x.slice(y.length).forEach((n) => n.remove());
}
async function api(path, method = 'GET', body) {
  let r;
  try { r = await fetch('/api/' + path, { method, headers: { 'X-EasyServer': '1', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); } catch { throw new Error('The server does not answer. Is it switched on?'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'The server gave no clear answer.'), { status: r.status });
  return j;
}
const fields = (form) => Object.fromEntries(new FormData(form));
// Every form works the same: one press, the button waits, a problem shows inside the form.
function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = $('button.main', form), err = $('.error', form);
    err.textContent = ''; b.disabled = true;
    try { await fn(fields(form)); } catch (x) { err.textContent = x.message; } finally { b.disabled = false; }
  });
}
const zones = () => { try { return Intl.supportedValuesOf('timeZone'); } catch { return []; } };
const myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
function zoneSelect(now) {
  const all = [...new Set([...zones(), now, 'UTC'])].filter(Boolean).sort();
  return `<select name="timezone">${all.map((z) => `<option value="${esc(z)}"${z === now ? ' selected' : ''}>${esc(z.replace(/_/g, ' '))}</option>`).join('')}</select>`;
}
const diskName = (d) => (d.mount === '/' ? 'System disk' : d.mount);
function diskPicks(disks, now) {
  const list = disks.length ? disks : [{ folder: '/srv/easyserver', mount: '/', free: null }];
  const best = list.some((d) => d.folder === now) ? now : [...list].sort((a, b) => b.free - a.free)[0].folder;
  return `<fieldset><legend>Where should apps keep their files?</legend>${list.map((d) => `<label class="pick"><input type="radio" name="storage" value="${esc(d.folder)}"${d.folder === best ? ' checked' : ''}><span>${esc(diskName(d))}</span><span>${d.free == null ? '' : size(d.free) + ' free'}</span><small>${esc(d.folder)}</small></label>`).join('')}</fieldset>`;
}
const passwords = (label = 'Password') => `<label>${label}<input type="password" name="password" minlength="10" maxlength="200" autocomplete="new-password" required><small>At least 10 characters. Three or four random words work well.</small></label>
  <label>Type it again<input type="password" name="again" autocomplete="new-password" required></label>`;
const mustMatch = (f) => { if (f.password.length < 10) throw new Error('Use at least 10 characters.'); if (f.password !== f.again) throw new Error('The two passwords are not the same.'); };

// ---------- Setup and sign in ----------
let timer = null;
function gate(html) {
  clearTimeout(timer); $('#app').hidden = true; if ($('#dlg').open) $('#dlg').close();
  const g = $('#gate'); g.hidden = false;
  g.innerHTML = `<form><img src="/icon.svg" alt="" width="64" height="64">${html}</form>`;
  const first = $('input:not([type=radio])', g); if (first) first.focus();
  return $('form', g);
}
const steps = (n) => `<ol class="steps" aria-label="Step ${n} of 3">${[1, 2, 3].map((i) => `<li class="${i <= n ? 'on' : ''}"></li>`).join('')}</ol>`;

function askCode(first) {
  const f = gate(`${first ? steps(1) : ''}<h1>${first ? 'Welcome to your new server' : 'Choose a new password'}</h1>
    <p class="lead">${first ? 'Type the code that the installer shows. It proves that this server is yours.' : 'Run <code>sudo easyserver password</code> on the server. It shows a code for you to type here.'}</p>
    <label>Code<input class="code" name="code" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" required></label>
    ${first ? '<p class="hint">Can\'t find the code? Run <code>sudo easyserver code</code> on the server.</p>' : ''}
    <p class="error" role="alert"></p><div class="go"><button class="main">Continue</button>${first ? '' : '<button type="button" class="plain" data-back>Back</button>'}</div>`);
  const back = $('[data-back]', f); if (back) back.onclick = signIn;
  onSubmit(f, async ({ code }) => { const r = await api('code', 'POST', { code }); askPassword(code, r); });
}
function askPassword(code, info) {
  const f = gate(`${info.reset ? '' : steps(2)}<h1>Choose a password</h1><p class="lead">You need it every time you open this site on a new device. Use one that you don't use anywhere else.</p>
    ${passwords()}<p class="error" role="alert"></p><div class="go"><button class="main">${info.reset ? 'Save password' : 'Continue'}</button></div>`);
  onSubmit(f, async (v) => {
    mustMatch(v);
    if (!info.reset) return askRest(code, v.password, info);
    await api('finish', 'POST', { code, password: v.password }); start();
  });
}
function askRest(code, password, info) {
  const f = gate(`${steps(3)}<h1>About your server</h1><label>Name<input name="name" maxlength="40" value="${esc(info.host || 'My server')}" required></label>
    <label>Time zone${zoneSelect(myZone())}</label>${diskPicks(info.disks)}
    <p class="hint">You can change all of this later.</p><p class="error" role="alert"></p><div class="go"><button class="main">Finish setup</button></div>`);
  onSubmit(f, async (v) => { await api('finish', 'POST', { ...v, code, password }); start(); });
}
function signIn() {
  const f = gate(`<h1>EasyServer</h1><label>Password<input type="password" name="password" autocomplete="current-password" required></label>
    <p class="error" role="alert"></p><div class="go"><button class="main">Sign in</button><button type="button" class="plain" data-forgot>Forgot the password?</button></div>`);
  $('[data-forgot]', f).onclick = () => askCode(false);
  onSubmit(f, async ({ password }) => { await api('login', 'POST', { password }); start(); });
}

// ---------- The site ----------
let data = null, removing = false;
const gauge = (k, n, s, p, hot) => `<div class="gauge${hot ? ' hot' : ''}"><span class="k">${esc(k)}</span><span class="n">${n}</span>${p == null ? '' : `<div class="meter" style="--p:${Math.min(100, p).toFixed(1)}"><i style="width:${Math.min(100, p).toFixed(1)}%"></i></div>`}<span class="s">${esc(s)}</span></div>`;
function draw() {
  const s = data.stats;
  $('#brand').textContent = data.name; document.title = data.name;
  const busyNow = new Set(data.jobs.filter((j) => /waiting|working/.test(j.state)).map((j) => j.id));
  const copying = (data.backup || {}).now; if (copying) busyNow.add(copying);
  const down = data.sites.filter((x) => x.up === false && x.state !== 'off' && !busyNow.has(x.app));
  const full = ((s && s.disks) || []).filter((d) => d.used / d.total >= 0.9);
  $('#hello').textContent = !s ? 'No numbers from the server yet' : full.length ? 'A disk is almost full' : down.length ? `${down[0].name}${down.length > 1 ? ` and ${down.length - 1} more` : ''} ${down.length > 1 ? 'are' : 'is'} not answering` : `${data.name} is running well`;
  $('#line').textContent = !s ? 'Wait a moment. If this stays, run "sudo easyserver status" on the server.'
    : full.length ? `${diskName(full[0])} is ${pct(100 * full[0].used / full[0].total)} full. Apps can stop working when it has no space left.` : `On for ${since(s.uptime)}. ${s.os || 'Linux'}, ${s.cpu.cores} processor threads.`;
  let h = '';
  if (s) {
    const m = 100 * s.mem.used / (s.mem.total || 1);
    h += gauge('Processor', pct(s.cpu.pct), s.cpu.temp ? Math.round(s.cpu.temp) + ' °C' : s.cpu.model, s.cpu.pct);
    h += gauge('Memory', pct(m), `${size(s.mem.used)} of ${size(s.mem.total)}`, m, m >= 90);
    for (const g of s.gpus) h += gauge('Graphics card', pct(g.pct), `${size(g.memUsed)} of ${size(g.memTotal)} used`, g.pct);
    for (const d of s.disks) { const p = 100 * d.used / d.total; h += gauge(diskName(d), size(d.total - d.used), `free of ${size(d.total)}`, p, p >= 90); }
    h += gauge('Network', size(s.net.rx) + '/s', `coming in, ${size(s.net.tx)}/s going out`);
  }
  paint($('#gauges'), h); $('#gauges').hidden = !s;

  drawNews();
  $('#edit').hidden = !data.sites.length && !removing;
  $('#edit').textContent = removing ? 'Done' : 'Manage'; $('#edit').setAttribute('aria-pressed', removing);
  const coming = data.jobs.filter((j) => /install|restore/.test(j.action) && busyNow.has(j.id) && !data.sites.some((x) => x.app === j.id)).map((j) => ({ app: j.id, name: nameOf(j.id) }));
  const tiles = [...data.sites, ...coming].sort((a, b) => a.name.localeCompare(b.name));
  paint($('#grid'), tiles.length ? `<div class="grid">${tiles.map((a) => {
    const pic = a.icon ? `<img src="/api/icon?site=${encodeURIComponent(a.icon)}&v=${a.v}" alt="" decoding="sync">` : `<span class="letter" aria-hidden="true">${esc([...a.name][0].toUpperCase())}</span>`;
    const job = a.app && data.jobs.find((j) => j.id === a.app && busyNow.has(j.id));
    if (a.app && a.app === copying && a.up === false) return `<div class="app busy">${pic}<span>${esc(a.name)}</span><small>Being copied</small></div>`;
    if (job) return `<div class="app busy">${pic}<span>${esc(a.name)}</span><small>${esc(job.state === 'waiting' ? 'Waiting its turn' : job.step || 'Working')}</small></div>`;
    if (a.app && (removing || a.web === null || a.state === 'off')) return `<button class="app${a.state === 'off' ? ' off' : ''}" data-app="${a.app}">${pic}<span>${esc(a.name)}</span><small>${removing ? 'Manage' : a.state === 'off' ? 'Switched off' : 'Port ' + a.port}</small></button>`;
    const host = a.host ? (a.host.includes(':') ? `[${a.host}]` : a.host) : location.hostname;
    const note = a.up === false ? 'Not answering' : a.host || 'Port ' + a.port;
    return removing ? `<button class="app remove" data-del="${esc(a.id)}" data-name="${esc(a.name)}">${pic}<span>${esc(a.name)}</span><small>Remove</small></button>`
      : `<a class="app${a.up === false ? ' down' : ''}" href="${esc(`${a.web}://${host}:${a.port}${a.path}`)}" target="_blank" rel="noopener">${pic}<span>${esc(a.name)}</span><small>${esc(note)}</small></a>`;
  }).join('')}</div>` : `<div class="box empty"><h3>No apps yet</h3><p>Press Add apps to choose from the list. EasyServer installs them for you.</p></div>`);

  const c = ((s && s.containers) || []).filter((x) => !/^easyserver(-|$)/.test(x.name)).sort((a, b) => a.name.localeCompare(b.name));
  const said = (x) => (x.state === 'running' ? 'Running' : x.state === 'restarting' ? 'Keeps restarting' : x.state === 'paused' ? 'Paused' : 'Stopped');
  paint($('#table'), c.length ? `<table><thead><tr><th>Name</th><th>State</th><th class="r">Processor</th><th class="r">Memory</th></tr></thead><tbody>${c.map((x) => `<tr><td>${esc(x.name)}</td><td><span class="state${x.state === 'running' ? '' : ' off'}">${said(x)}</span></td><td class="r">${x.cpu == null ? '–' : x.cpu.toFixed(1) + '%'}</td><td class="r">${size(x.mem)}</td></tr>`).join('')}</tbody></table>`
    : `<div class="empty"><h3>${s && s.dockerError ? esc(s.dockerError) : 'Nothing yet'}</h3><p>${s && s.dockerError ? 'EasyServer cannot see the apps on this server right now.' : 'Apps in Docker show up here, with how much memory they use.'}</p></div>`);
  drawNow(); tickSettings();
}
async function refresh() {
  clearTimeout(timer);
  try { if (!catalog) catalog = await api('catalog'); const old = data && data.version; data = await api('state'); if (old && old !== data.version && !changed()) return location.reload(); $('#gate').hidden = true; const first = $('#app').hidden; $('#app').hidden = false; if (first && location.hash.startsWith('#settings')) go(); draw(); } catch (e) {
    if (e.status === 401) return start();
    if (!$('#app').hidden) { $('#hello').textContent = 'No connection to the server'; $('#line').textContent = e.message; }
  }
  timer = setTimeout(refresh, document.hidden ? 15000 : 2500);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#app').hidden) refresh(); });

$('#logout').onclick = async () => { await api('logout', 'POST').catch(() => {}); start(); };
$('#edit').onclick = () => { removing = !removing; draw(); };
$('#addLink').onclick = () => {
  const d = $('#dlg');
  d.innerHTML = `<form><h2>Add a link</h2><label>Name<input name="name" maxlength="40" placeholder="Router" required></label><label>Address<input name="url" maxlength="500" placeholder="http://192.168.1.1" autocapitalize="none" spellcheck="false" required><small>For something on this server, the port number is enough, such as 32400.</small></label>
    <p class="error" role="alert"></p><div class="go"><button class="main">Add link</button><button type="button" class="plain" data-close>Cancel</button></div></form>`;
  $('[data-close]', d).onclick = () => d.close();
  onSubmit($('form', d), async (v) => { await api('links', 'POST', v); d.close(); refresh(); });
  d.showModal();
};
$('#grid').addEventListener('click', async (e) => {
  const m = e.target.closest('[data-app]'); if (m) return manage(m.dataset.app);
  const b = e.target.closest('[data-del]'); if (!b) return;
  b.disabled = true;
  try { await api('links/' + b.dataset.del, 'DELETE'); } catch (x) { $('#line').textContent = x.message; } finally { b.disabled = false; }
  refresh();
});
// ---------- Adding apps ----------
let catalog = null;
const chosen = new Set();
const nameOf = (id) => ((catalog && catalog.apps.find((a) => a.id === id)) || { name: id }).name;
const letter = (n) => `<span class="letter" aria-hidden="true">${esc([...n][0].toUpperCase())}</span>`;
const gb = (mb) => (mb < 950 ? Math.max(50, Math.round(mb / 50) * 50) + ' MB' : (mb / 1000).toFixed(1).replace('.0', '') + ' GB');
function openStore() {
  chosen.clear(); show('store');
  const have = new Set([...data.sites.map((s) => s.app), ...data.jobs.filter((j) => /waiting|working/.test(j.state)).map((j) => j.id)]);
  $('#store').innerHTML = `<div><button class="plain back" id="back">Back</button><h1>Add apps</h1><p class="lead">Choose a ready set, or tick what you like. You can always remove an app again.</p></div>
    <section><h2>Ready sets</h2><div class="sets">${catalog.sets.map((s) => `<button class="set" data-set="${s.id}" aria-pressed="false"><b>${esc(s.name)}</b><span>${esc(s.what)}</span><small>${esc(s.apps.map(nameOf).join(', '))}</small></button>`).join('')}</div></section>
    ${catalog.groups.map((g, i) => `<section><h2>${esc(g)}</h2><div class="list">${catalog.apps.filter((a) => a.group === i).map((a) => `<label class="item${have.has(a.id) ? ' have' : ''}">${letter(a.name)}<span>${esc(a.name)}<small>${esc(a.what)}</small></span>${have.has(a.id) ? '<small>Installed</small>' : `<input type="checkbox" value="${a.id}">`}</label>`).join('')}</div></section>`).join('')}
    <div class="buy" id="buy" hidden><div><p id="sum" role="status"></p><button class="main" id="next">Continue</button></div></div>`;
  $('#back').onclick = closeStore;
  $('#next').onclick = confirmInstall;
  const boxes = () => [...document.querySelectorAll('#store input')];
  const sync = () => {
    for (const b of boxes()) b.checked = chosen.has(b.value);
    for (const s of catalog.sets) $(`[data-set="${s.id}"]`).setAttribute('aria-pressed', s.apps.some((a) => chosen.has(a)) && s.apps.every((a) => chosen.has(a) || have.has(a)));
    $('#buy').hidden = !chosen.size; if (chosen.size) $('#sum').innerHTML = totals();
  };
  $('#store').onchange = (e) => { if (e.target.checked) chosen.add(e.target.value); else chosen.delete(e.target.value); sync(); };
  for (const b of document.querySelectorAll('[data-set]')) b.onclick = () => {
    const ids = catalog.sets.find((s) => s.id === b.dataset.set).apps.filter((a) => !have.has(a)), on = b.getAttribute('aria-pressed') === 'true';
    ids.forEach((a) => (on ? chosen.delete(a) : chosen.add(a))); sync();
  };
}
// Three pages: the overview, the app list or editor, and the settings.
function show(page) { for (const p of ['front', 'store', 'set']) $('#' + p).hidden = p !== page; if (page !== 'set') leaveSettings(); scrollTo({ top: 0, behavior: 'instant' }); }
function closeStore() { $('#store').innerHTML = ''; $('#store').onchange = null; show('front'); }
function totals() {
  const list = catalog.apps.filter((a) => chosen.has(a.id)), sum = (k) => list.reduce((n, a) => n + a[k], 0);
  const free = data.stats ? (data.stats.mem.total - data.stats.mem.used) / 1e6 : Infinity;
  return `${list.length} app${list.length > 1 ? 's' : ''}. About ${gb(sum('down'))} to download and ${gb(sum('mem'))} of memory.${sum('mem') > free ? ` <span class="warn">Only ${gb(free)} of memory is free, so the server can get slow.</span>` : ''}`;
}
function confirmInstall() {
  const d = $('#dlg'), list = catalog.apps.filter((a) => chosen.has(a.id));
  d.innerHTML = `<form><h2>Install ${list.length === 1 ? esc(list[0].name) : list.length + ' apps'}?</h2><p>${list.length > 1 ? esc(list.map((a) => a.name).join(', ')) + '. ' : ''}${totals()}</p>
    ${list.filter((a) => a.agree).map((a) => `<label class="tick"><input type="checkbox" name="agree" value="${a.id}" required><span>${esc(a.agree.text)} (<a href="${esc(a.agree.url)}" target="_blank" rel="noopener noreferrer">read it</a>)</span></label>`).join('')}
    <label>Your EasyServer password<input type="password" name="password" autocomplete="current-password" required></label>
    <p class="error" role="alert"></p><div class="go"><button class="main">Install</button><button type="button" class="plain" data-close>Cancel</button></div></form>`;
  $('[data-close]', d).onclick = () => d.close();
  onSubmit($('form', d), async (v) => { await api('install', 'POST', { ids: [...chosen], password: v.password, agree: [...d.querySelectorAll('[name=agree]:checked')].map((x) => x.value) }); d.close(); closeStore(); $('#apps').scrollIntoView(); refresh(); });
  d.showModal();
}
$('#addApps').onclick = openStore;
$('.top').addEventListener('click', (e) => {
  const a = e.target.closest('a'); if (!a) return;
  if (!$('#store').hidden) { if (leaveEditor()) closeStore(); else return e.preventDefault(); }
  if (a.getAttribute('href') === location.hash) go(); // the same place again: no hashchange
});
// The address says which page is open, so the Back button and a reload work.
function go() {
  const m = /^#settings(?:\/(\w+))?$/.exec(location.hash);
  if (!$('#store').hidden) { if (!leaveEditor()) return; closeStore(); }
  if (m) return openSettings(m[1] || 'server');
  if (!$('#set').hidden) { show('front'); const t = location.hash && document.getElementById(location.hash.slice(1)); if (t) t.scrollIntoView({ behavior: 'instant' }); }
}
addEventListener('hashchange', () => { if (data) go(); });

// ---------- Editing the setup file ----------
let editor = null; // { id, file, text: {yml, env}, saved, password, ... }
const changed = () => !!editor && (editor.text.yml !== editor.saved.yml || editor.text.env !== editor.saved.env);
const leaveEditor = () => { if (changed() && !confirm('Leave without saving your changes?')) return false; editor = null; return true; };
addEventListener('beforeunload', (e) => { if (changed()) e.preventDefault(); });
function askEdit(id) {
  const d = $('#dlg');
  d.innerHTML = `<form><h2>Edit the setup of ${esc(nameOf(id))}</h2><p>This is for people who know Docker Compose, or want to learn it. EasyServer checks the file first, and you can always go back.</p>
    <label>Your EasyServer password<input type="password" name="password" autocomplete="current-password" required></label>
    <p class="error" role="alert"></p><div class="go"><button class="main">Open editor</button><button type="button" class="plain" data-close>Cancel</button></div></form>`;
  $('[data-close]', d).onclick = () => d.close();
  onSubmit($('form', d), async ({ password }) => {
    const r = await api('open/' + id, 'POST', { password });
    editor = { id, password, file: 'yml', text: { yml: r.yml, env: r.env }, saved: { yml: r.yml, env: r.env }, base: r.base, original: r.original, history: r.history };
    d.close(); openEditor();
  });
  if (!d.open) d.showModal();
}
function openEditor() {
  show('store');
  const when = (t) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  $('#store').innerHTML = `<div><button class="plain back" id="back">Back</button><h1>Setup of ${esc(nameOf(editor.id))}</h1><p class="lead">Docker reads this file to start the app. Words like <code>\${PORT}</code> get their value from the Values tab.</p></div>
    <section class="edit"><div class="bar"><div class="seg" role="group" aria-label="File"><button data-file="yml">Setup</button><button data-file="env">Values</button></div>
      <label class="old"><span>Go back to</span><select id="old"><option value="">Choose a version</option>${editor.history.map((h, i) => `<option value="${i}">Before the change of ${esc(when(h.at))}</option>`).join('')}<option value="original">How EasyServer made it</option></select></label></div>
      <div class="code-box"><pre id="nums" aria-hidden="true"></pre><textarea id="text" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off"></textarea></div>
      <p class="hint" id="tip"></p><div id="found" role="alert"></div>
      <div class="go"><button class="main" id="check">Check and save</button><button class="plain" id="reset">Undo my typing</button></div></section>`;
  const t = $('#text');
  const numbers = () => { $('#nums').textContent = Array.from({ length: t.value.split('\n').length }, (_, i) => i + 1).join('\n'); $('#nums').scrollTop = t.scrollTop; $('#check').disabled = $('#reset').disabled = !changed(); };
  const show = (file) => {
    editor.file = file; t.value = editor.text[file]; t.setAttribute('aria-label', file === 'yml' ? 'Setup file' : 'Values');
    for (const b of document.querySelectorAll('[data-file]')) b.setAttribute('aria-pressed', b.dataset.file === file);
    $('#tip').textContent = file === 'yml' ? 'The spaces at the start of a line matter. Use spaces, not tabs. The Tab key puts in two spaces; press Esc first to leave the text with Tab.' : 'One value on each line. This can hold passwords, so do not share it. Changing a password here does not change it inside an app that is already set up.';
    numbers(); t.scrollTop = 0;
  };
  let free = false;
  t.oninput = () => { editor.text[editor.file] = t.value; $('#found').innerHTML = ''; numbers(); };
  t.onscroll = () => { $('#nums').scrollTop = t.scrollTop; };
  t.onkeydown = (e) => { if (e.key === 'Escape') { free = true; return; } if (e.key === 'Tab' && !free && !e.shiftKey) { e.preventDefault(); t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end'); t.oninput(); } free = false; };
  for (const b of document.querySelectorAll('[data-file]')) b.onclick = () => show(b.dataset.file);
  $('#back').onclick = () => { if (leaveEditor()) closeStore(); };
  $('#reset').onclick = () => { editor.text = { ...editor.saved }; $('#found').innerHTML = ''; show(editor.file); };
  $('#old').onchange = (e) => {
    const v = e.target.value; if (!v) return;
    if (v === 'original') editor.text.yml = editor.original; else { const h = editor.history[Number(v)]; editor.text = { yml: h.yml, env: h.env }; }
    e.target.value = ''; show(editor.file);
    $('#found').innerHTML = `<div class="note"><div><b>${changed() ? 'That version is in the editor now' : 'That is the same as what you have now'}</b><p>${changed() ? 'Nothing is changed on the server until you press Check and save.' : ''}</p></div></div>`;
  };
  $('#check').onclick = async () => {
    const b = $('#check'); b.disabled = true; b.textContent = 'Checking'; $('#found').innerHTML = '';
    try {
      const r = await api('check/' + editor.id, 'POST', { password: editor.password, ...editor.text });
      if (r.errors.length) {
        $('#found').innerHTML = r.errors.map((x) => `<div class="note bad"><div><b>${x.file === 'env' ? 'Values' : 'Setup'}${x.line ? ', line ' + x.line : ''}</b><p>${esc(x.text)}</p></div>${x.line ? `<button data-go="${x.file}:${x.line}">Show me</button>` : ''}</div>`).join('');
        for (const g of document.querySelectorAll('[data-go]')) g.onclick = () => { const [f, n] = g.dataset.go.split(':'); show(f); jump(Number(n)); };
      } else confirmEdit(r.warnings);
    } catch (x) { $('#found').innerHTML = `<div class="note bad"><div><p>${esc(x.message)}</p></div></div>`; }
    b.textContent = 'Check and save'; b.disabled = !changed();
  };
  const jump = (n) => { const l = t.value.split('\n'), at = l.slice(0, n - 1).join('\n').length + (n > 1 ? 1 : 0); t.focus(); t.setSelectionRange(at, at + (l[n - 1] || '').length); t.scrollTop = Math.max(0, (n - 6) * parseFloat(getComputedStyle(t).lineHeight)); };
  show('yml');
}
// Only the lines that differ, with a little around them.
function difference(a, b) {
  a = a.replace(/\n$/, '').split('\n'); b = b.replace(/\n$/, '').split('\n');
  const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n || j < m) if (i < n && j < m && a[i] === b[j]) { out.push([' ', a[i]]); i++; j++; } else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) out.push(['-', a[i++]]); else out.push(['+', b[j++]]);
  const near = out.map((_, k) => out.slice(Math.max(0, k - 1), k + 2).some((x) => x[0] !== ' '));
  return out.map((x, k) => (near[k] ? `<span class="${x[0] === '+' ? 'plus' : x[0] === '-' ? 'minus' : ''}">${esc(x[0] + ' ' + x[1])}</span>` : near[k - 1] ? '<span>…</span>' : '')).join('');
}
function confirmEdit(warnings) {
  const d = $('#dlg'), part = (f, name) => (editor.text[f] === editor.saved[f] ? '' : `<h3>${name}</h3><pre class="diff" tabindex="0">${difference(editor.saved[f], editor.text[f])}</pre>`);
  d.innerHTML = `<form><h2>Save and restart ${esc(nameOf(editor.id))}?</h2><p>The file is fine. The app restarts with it. If it does not start, the earlier setup comes back by itself.</p>
    ${warnings.map((w) => `<div class="note bad"><div><b>Careful</b><p>${esc(w)}</p></div></div>`).join('')}${part('yml', 'Setup')}${part('env', 'Values')}
    <p class="error" role="alert"></p><div class="go"><button class="main">${warnings.length ? 'Save anyway' : 'Save and restart'}</button><button type="button" class="plain" data-close>Keep editing</button></div></form>`;
  $('[data-close]', d).onclick = () => d.close();
  onSubmit($('form', d), async () => {
    await api('edit/' + editor.id, 'POST', { password: editor.password, base: editor.base, ...editor.text });
    editor = null; d.close(); closeStore(); $('#apps').scrollIntoView(); refresh();
  });
  d.showModal();
}

const DID = { restore: 'put back', edit: 'changed', undo: 'put back', install: 'installed', update: 'updated', start: 'started', stop: 'stopped', remove: 'removed' };
function drawNews() {
  const z = data.safe || {}, left = z.expiry ? Math.round((z.expiry - Date.now()) / 864e5) : 99;
  const alarm = z.locked && z.state && z.state !== 'on' ? 'This server is locked, but Tailscale is not connected' : left < 22 ? `Tailscale signs this server out in ${Math.max(0, left)} days` : '';
  const u = data.update || {}, run = u.run || {};
  const up = run.state === 'working' ? '<div class="note"><div><b>EasyServer is updating</b><p>This takes a few minutes, and the site is away for a moment. Your apps keep running.</p></div></div>'
    : run.state === 'failed' ? `<div class="note bad"><div><b>EasyServer was not updated</b><p>${esc(run.text)}</p></div><button data-seen>OK</button></div>`
    : run.state === 'done' ? `<div class="note"><div><b>EasyServer is updated to ${esc(data.version)}</b></div><button data-seen>OK</button></div>`
    : u.available ? `<div class="note"><div><b>EasyServer ${esc(u.available)} is ready</b><p>You have ${esc(data.version)}.</p></div><button data-update>See what is new</button></div>` : '';
  const b = data.backup || {}, l = b.last, sick = l && (l.error || l.failed.length);
  const more = sick && !b.busy ? `<div class="note bad"><div><b>The last backup did not work</b><p>${esc(l.error || `${nameOf(l.failed[0].id)}: ${l.failed[0].error}`)}</p></div><button data-to="#settings/backup">Look</button></div>`
    : b.busy ? `<div class="note"><div><b>A backup is running</b><p>${esc(b.step || 'Starting')}. Each app is off for a moment.</p></div></div>` : '';
  paint($('#news'), up + more + (alarm ? `<div class="note bad"><div><b>${alarm}</b><p>After that you cannot reach it from outside.</p></div><button data-to="#settings/security">Fix it</button></div>` : '') + (data.engine === false ? '<div class="note bad"><div><b>Apps cannot be installed right now</b><p>The part that does this is not running. Try: sudo easyserver restart</p></div></div>' : '') + data.jobs.filter((j) => j.state === 'failed' || (j.state === 'done' && /install|edit|restore/.test(j.action))).map((j) => (j.state === 'failed'
    ? `<div class="note bad"><div><b>${esc(nameOf(j.id))} ${/^.{2,30} is installed, but/.test(j.error) ? 'needs a look' : `was not ${DID[j.action]}`}</b><p>${esc(j.error)}</p></div><button data-gone="${j.id}">OK</button></div>`
    : j.action === 'restore' ? `<div class="note"><div><b>${esc(nameOf(j.id))} is back</b><p>It runs again with the files from the backup.</p></div><button data-gone="${j.id}">OK</button></div>`
    : j.action === 'edit' ? `<div class="note"><div><b>${esc(nameOf(j.id))} runs with your changes</b></div><button data-undo="${j.id}">Undo</button><button data-gone="${j.id}">OK</button></div>`
    : `<div class="note"><div><b>${esc(nameOf(j.id))} is ready</b></div><button class="main" data-first="${j.id}">How to sign in</button><button data-gone="${j.id}">OK</button></div>`)).join(''));
}
$('#news').addEventListener('click', async (e) => {
  const to = e.target.closest('[data-to]'); if (to) { location.hash = to.dataset.to; return; }
  if (e.target.closest('[data-update]')) return askUpdate();
  if (e.target.closest('[data-seen]')) { await api('update', 'POST', { action: 'seen' }).catch(() => {}); return refresh(); }
  const f = e.target.closest('[data-first]'), g = e.target.closest('[data-gone]');
  if (f) manage(f.dataset.first);
  const u = e.target.closest('[data-undo]'); if (u) { u.disabled = true; await api('app/' + u.dataset.undo, 'POST', { action: 'undo' }).catch(() => {}); refresh(); }
  if (g) { await api('job/' + g.dataset.gone, 'DELETE').catch(() => {}); refresh(); }
});
function askUpdate() {
  const d = $('#dlg'), u = data.update;
  d.innerHTML = `<form><h2>Update EasyServer to ${esc(u.available)}?</h2>${u.notes.length ? `<ul class="notes">${u.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <p>The site is away for a moment, and your apps keep running. If the new version does not start, the earlier one comes back by itself.</p>
    <label>Your EasyServer password<input type="password" name="password" autocomplete="current-password" required></label>
    <p class="error" role="alert"></p><div class="go"><button class="main">Update</button><button type="button" class="plain" data-close>Not now</button></div></form>`;
  $('[data-close]', d).onclick = () => d.close();
  onSubmit($('form', d), async (v) => { await api('update', 'POST', { password: v.password }); d.close(); refresh(); });
  d.showModal();
}
async function manage(id) {
  const a = data.sites.find((s) => s.app === id), d = $('#dlg'); if (!a) return;
  let f; try { f = await api('first/' + id); } catch (x) { f = { text: x.message }; }
  const off = a.state === 'off', at = `${location.hostname}:${a.port}`;
  d.innerHTML = `<div class="info"><h2>${esc(a.name)}</h2><p>${esc(f.text)}</p>${f.pass || a.web === null ? `<dl class="key">${a.web === null ? `<dt>Address</dt><dd>${esc(at)}</dd>` : ''}${f.user ? `<dt>Name</dt><dd>${esc(f.user)}</dd>` : ''}${f.pass ? `<dt>Password</dt><dd>${esc(f.pass)}</dd>` : ''}</dl>` : ''}
    <p class="hint">${a.media ? `Films, music and other media go in ${esc(a.media)}. ` : ''}Its own files are in ${esc(a.folder)}.</p><p class="error" role="alert"></p>
    <div class="go">${off || a.web === null ? '' : `<a class="button" href="${esc(`${a.web}://${at}${a.path}`)}" target="_blank" rel="noopener">Open</a>`}${off ? '<button class="main" data-do="start">Switch on</button>' : '<button data-do="stop">Switch off</button>'}<button data-do="update">Update</button><button data-edit>Edit setup</button><button class="bad" data-remove>Remove</button><button class="plain" data-close>Close</button></div></div>`;
  $('[data-close]', d).onclick = () => d.close();
  for (const b of d.querySelectorAll('[data-do]')) b.onclick = async () => { b.disabled = true; try { await api('app/' + id, 'POST', { action: b.dataset.do }); d.close(); refresh(); } catch (x) { $('.error', d).textContent = x.message; b.disabled = false; } };
  $('[data-edit]', d).onclick = () => askEdit(id);
  $('[data-remove]', d).onclick = () => {
    d.innerHTML = `<form><h2>Remove ${esc(a.name)}?</h2><p>The app goes away. Its files stay, so you can install it again later and continue.${a.edited ? ' Your changes to its setup are not kept.' : ''}</p>
      <label class="tick"><input type="checkbox" name="wipe"><span>Also delete everything in ${esc(a.folder)}. This cannot be undone.</span></label>
      <label>Your EasyServer password<input type="password" name="password" autocomplete="current-password" required></label>
      <p class="error" role="alert"></p><div class="go"><button class="main">Remove</button><button type="button" class="plain" data-close>Cancel</button></div></form>`;
    $('[data-close]', d).onclick = () => d.close();
    $('[name=wipe]', d).onchange = (e) => { $('button.main', d).textContent = e.target.checked ? 'Remove and delete files' : 'Remove'; };
    onSubmit($('form', d), async (v) => { await api('app/' + id, 'POST', { action: 'remove', wipe: v.wipe === 'on', password: v.password }); d.close(); refresh(); });
  };
  if (!d.open) d.showModal();
}

async function start() {
  clearTimeout(timer); editor = null; closeStore(); removing = false; data = null;
  try {
    const h = await api('hello');
    if (h.setup) askCode(true); else if (h.signedIn) refresh(); else signIn();
  } catch (e) { const f = gate(`<h1>No connection</h1><p class="lead">${esc(e.message)}</p><div class="go"><button class="main">Try again</button></div>`); f.onsubmit = (x) => { x.preventDefault(); start(); }; }
}
