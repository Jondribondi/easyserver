'use strict';
// The Settings page. One part is open at a time, and its forms are drawn once, so typing is never lost.
const PARTS = {
  server: ['Server', drawServer], looks: ['Appearance', drawLooks], security: ['Security', drawSecurity], alerts: ['Phone alerts', drawAlerts],
  playing: ['Now playing and downloads', drawPlaying], backup: ['Backup', drawBackup], restart: ['Restart', drawRestart],
};
let part = '';
function openSettings(name) {
  if (!Object.hasOwn(PARTS, name)) name = 'server';
  if (part === name && !$('#set').hidden) return;
  leaveSettings(); show('set'); part = name;
  const p = $('#part'); p.innerHTML = ''; tickSettings(); p.className = name; PARTS[name][1](p);
  const on = $('#parts [aria-current]'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
}
function leaveSettings() { clearTimeout(watching); safe = null; copies = null; part = ''; }
// Runs with every refresh: the list on the side, and small live parts.
function tickSettings() {
  if (!part) return;
  const b = data.backup || {}, bad = b.last && (b.last.error || b.last.failed.length);
  const state = { security: (data.safe || {}).locked ? 'Locked' : 'Not locked', alerts: data.alerts.failed ? 'Problem' : data.alerts.on ? 'On' : 'Off', playing: data.now.apps.some((a) => a.error) ? 'Problem' : data.now.apps.length ? 'On' : 'Off', backup: b.busy ? 'Running' : bad ? 'Problem' : b.on ? 'On' : 'Off' };
  paint($('#parts'), Object.entries(PARTS).map(([id, [name]]) => `<a href="#settings/${id}"${id === part ? ' aria-current="page"' : ''}><span>${name}</span>${state[id] ? `<small${state[id] === 'Problem' ? ' class="bad"' : ''}>${state[id]}</small>` : ''}</a>`).join(''));
  const live = { playing: tickPlaying, backup: tickBackup }[part]; if (live && $('#part').firstChild) live();
}
const title = (h, lead) => `<div><h1>${h}</h1><p class="lead">${lead}</p></div>`;
const when = (at) => new Date(at).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// A dialog with one password field, for everything that asks for it.
function askPw(html, go, fn) {
  const d = $('#dlg');
  d.innerHTML = `<form>${html}<label>Your EasyServer password<input type="password" name="password" autocomplete="current-password" required></label>
    <p class="error" role="alert"></p><div class="go"><button class="main">${go}</button><button type="button" class="plain" data-close>Cancel</button></div></form>`;
  $('[data-close]', d).onclick = () => d.close();
  onSubmit($('form', d), async (v) => { await fn(v); d.close(); });
  d.showModal();
}

// ---------- Server ----------
function drawServer(p) {
  p.innerHTML = `${title('Server', 'Its name, its disk for apps, and the version of EasyServer.')}<div class="cards">
    <form id="fServer"><h2>This server</h2><label>Name<input name="name" maxlength="40" value="${esc(data.name)}" required></label><label>Time zone${zoneSelect(data.timezone)}</label>${diskPicks(data.disks, data.storage)}
      <p class="hint">Another disk is only used for new apps. Nothing is moved.</p><p class="error" role="alert"></p><p class="said" role="status"></p><button class="main">Save</button></form>
    <article><h2>EasyServer ${esc(data.version)}</h2>${data.addresses.length ? `<p>The address of this server is ${esc(data.addresses.join(' and '))}.</p>` : ''}<p class="said" id="lookSaid" role="status"></p><button type="button" id="look">Look for an update</button>${data.hidden ? '<button type="button" id="unhide">Show removed apps again</button>' : ''}</article></div>`;
  onSubmit($('#fServer'), async (v) => { await api('settings', 'PUT', v); said($('#fServer'), 'Saved'); refresh(); });
  $('#look').onclick = async (e) => {
    const b = e.currentTarget, s = $('#lookSaid'); b.disabled = true; s.textContent = '';
    try { const u = await api('update', 'POST', { action: 'look' }); data.update = u; s.textContent = u.available ? '' : u.known && !u.failed ? 'You have the newest version.' : 'The newest version could not be looked up. Try again later.'; if (u.available) askUpdate(); } catch (x) { s.textContent = x.message; }
    b.disabled = false;
  };
  const u = $('#unhide'); if (u) u.onclick = async () => { await api('hidden', 'DELETE'); u.remove(); refresh(); };
}

// ---------- Appearance ----------
const LOOKS = [['auto', 'Automatic', 'Light or dark, like this device'], ['light', 'Light', 'Bright and green'], ['dark', 'Dark', 'Deep green, easy at night'], ['jarvis', 'Jarvis', 'Dark gray, with dials']];
function drawLooks(p) {
  p.innerHTML = `${title('Appearance', 'How this site looks on this device.')}<div><fieldset class="looks">${LOOKS.map(([id, name, text]) => `<label class="lookpick"><div class="mini ${id}" aria-hidden="true"><i></i><i></i><i></i></div><span><input type="radio" name="look" value="${id}"${id === look() ? ' checked' : ''}>${name}</span><small>${text}</small></label>`).join('')}</fieldset><p class="hint">Saved on this device, so your phone can look different from your PC.</p></div>`;
  $('.looks', p).onchange = (e) => look(e.target.value);
}

// ---------- Secure this server ----------
let safe = null, watching = null;
async function drawSecurity(p) {
  p.innerHTML = '<div><h1 id="sTitle">Security</h1><p class="lead" id="sLead"></p></div><div id="sNote"></div><ol class="todo" id="sSteps"></ol><div class="go" id="sMore"></div>' + passwordForm();
  passwordReady(p); safe = { state: '' };
  await lookSecure();
}
async function lookSecure() {
  clearTimeout(watching); if (!safe) return;
  let r; try { r = await api('secure'); } catch (e) { r = { ...safe, trouble: e.message }; }
  if (!safe) return; // closed in the meantime
  safe = r; drawSecure();
  watching = setTimeout(lookSecure, r.busy || r.state === 'signin' ? 2000 : 5000);
}
const NEVER = 'https://login.tailscale.com/admin/machines';
function drawSecure() {
  const s = safe, on = s.state === 'on', at = s.ip ? `http://${s.ip}:${s.port}` : '';
  const out = (url, text, main) => `<a class="button${main ? ' main' : ''}" href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  $('#sTitle').textContent = s.locked ? 'This server is locked' : 'Security';
  $('#sLead').textContent = s.locked ? 'Only devices in your own Tailscale network can open it, at home and on the road.' : 'Now everybody on your home network can reach this site. Tailscale makes a private network of your own devices. When these steps are done, only those devices can open this site, also when you are away from home.';
  const step = (done, title, body) => `<li class="${done ? 'done' : ''}"><div><h2>${title}${done ? '<span class="tag">Done</span>' : ''}</h2>${body}</div></li>`;
  const days = s.expiry ? Math.round((s.expiry - Date.now()) / 864e5) : null;
  paint($('#sNote'), [s.trouble, s.error, s.state === 'broken' && !s.busy ? 'Tailscale does not answer on this server. Press Update Tailscale, or run "sudo easyserver restart" on the server.' : ''].filter(Boolean).map((t) => `<div class="note bad"><div><p>${esc(t)}</p></div></div>`).join(''));
  const first = s.busy ? `<p role="status">${esc(s.busy)}. This can take a minute.</p>`
    : on ? `<p>Its address in Tailscale is <code>${esc(s.ip)}</code>${s.name ? `, and its name is ${esc(s.name)}` : ''}.</p>`
    : s.state === 'approve' ? `<p>You are signed in, but Tailscale wants you to approve this server first.</p><div class="go">${out(NEVER, 'Open Tailscale', true)}</div>`
    : s.state === 'signin' && s.url ? `<p>Press the button and sign in at Tailscale. No account yet? You can make a free one there with Google, Apple or Microsoft. This page goes on by itself.</p><div class="go">${out(s.url, 'Sign in at Tailscale', true)}<button class="plain" data-safe="connect">New link</button></div>`
    : `<p>${s.own ? 'Tailscale is already on this server. EasyServer uses that one.' : 'EasyServer adds Tailscale to this server, and then you sign in to it. It is free for personal use.'}</p><div class="go"><button class="main" data-safe="connect">Connect</button></div>`;
  const steps = step(on, 'Connect this server', first)
    + step(on && s.here, 'Open it from your own device', !on ? '<p>Your phone and PC need Tailscale too.</p>' : s.here ? '<p>You came in through Tailscale just now, so it works on this device. Do the same on your other devices.</p>'
      : `<p>Install Tailscale on your phone or PC, and sign in with the same account. Then open this address there and sign in to EasyServer once more:</p><p class="address"><a href="${esc(at)}">${esc(at)}</a></p><p class="hint">Save that address as a bookmark. The browser may say "Not secure", but Tailscale encrypts everything on the way.</p><div class="go">${out('https://tailscale.com/download', 'Get Tailscale')}</div>`)
    + step(on && !s.expiry, 'Stay connected', !on ? '<p>Tailscale signs a new server out after about half a year.</p>' : !s.expiry ? '<p>Tailscale does not sign this server out.</p>'
      : `<p>${days < 0 ? 'Tailscale has signed this server out' : `Tailscale signs this server out in ${days} day${days === 1 ? '' : 's'}`}, and then you cannot reach it. To stop that, open the list of machines at Tailscale. Next to ${esc(s.name || 'this server')}, press the three dots and choose "Disable key expiry".</p><div class="go">${out(NEVER, 'Open Tailscale')}</div>`)
    + step(s.locked, 'Lock the server', s.locked ? `<p>${homeText(s.apps)}</p><div class="go"><button data-safe="home">Choose apps for home</button><button data-safe="unlock">Unlock</button></div>`
      : `<p>This closes the site and your apps for everybody who is not in your Tailscale network. You choose which apps stay open at home, for example for the TV.</p>${on && !s.here ? '<p class="hint">Open this page through Tailscale first (step 2). Then you cannot shut yourself out.</p>' : ''}<div class="go"><button class="main" data-safe="lock"${on && s.here && !s.busy ? '' : ' disabled'}>Lock</button></div>`);
  paint($('#sSteps'), steps);
  paint($('#sMore'), s.state && s.state !== 'none' && !s.busy ? `<button class="plain" data-safe="update">Update Tailscale</button>${s.locked ? '' : '<button class="plain" data-safe="disconnect">Disconnect</button>'}` : '');
}
const homeText = (apps) => { const o = apps.filter((a) => a.open).map((a) => nameOf(a.id)); return o.length ? `Also open at home without Tailscale: ${esc(o.join(', '))}. Everything else from the app list is closed.` : 'EasyServer and all apps from its list are closed for everybody else.'; };
const WHAT = {
  connect: ['Connect to Tailscale?', 'EasyServer downloads Tailscale, about 40 MB, and shows a link to sign in.', 'Connect'],
  update: ['Update Tailscale?', 'The connection drops for a few seconds.', 'Update'],
  lock: ['Lock this server?', 'After this, the site and your apps open only through Tailscale.', 'Lock'],
  home: ['Which apps stay open at home?', 'Everything else opens only through Tailscale.', 'Save'],
  unlock: ['Unlock this server?', 'The site and your apps open again for everybody on your home network. Tailscale stays connected.', 'Unlock'],
  disconnect: ['Disconnect Tailscale?', 'You can then only reach this server on your home network. If you are using Tailscale now, this page stops working.', 'Disconnect'],
};
function askSecure(what) {
  const d = $('#dlg'), [title, text, go] = WHAT[what], pick = /lock|home/.test(what) && what !== 'unlock' && safe.apps.length;
  d.innerHTML = `<form><h2>${title}</h2><p>${text}</p>
    ${pick ? `<fieldset><legend>Keep open at home, without Tailscale</legend>${safe.apps.map((a) => `<label class="tick"><input type="checkbox" name="open" value="${a.id}"${a.open ? ' checked' : ''}><span>${esc(nameOf(a.id))}${a.id === 'pihole' ? '. Your router and other devices need it' : /^(jellyfin|plex)$/.test(a.id) ? '. Most TVs cannot use Tailscale' : ''}</span></label>`).join('')}</fieldset>` : ''}
    ${what === 'lock' ? `${safe.expiry ? '<p class="warn">Step 3 is not done yet. Do it soon, or this server becomes hard to reach later.</p>' : ''}<p class="hint">Not closed: SSH, and things you installed outside EasyServer. If you ever cannot get in, run <code>sudo easyserver unlock</code> on the server.</p>` : ''}
    <label>Your EasyServer password<input type="password" name="password" autocomplete="current-password" required></label>
    <p class="error" role="alert"></p><div class="go"><button class="main">${go}</button><button type="button" class="plain" data-close>Cancel</button></div></form>`;
  $('[data-close]', d).onclick = () => d.close();
  onSubmit($('form', d), async (v) => {
    const open = Object.fromEntries([...d.querySelectorAll('[name=open]')].map((x) => [x.value, x.checked]));
    await api('secure', 'POST', { action: what === 'home' ? 'lock' : what, password: v.password, open: pick ? open : undefined });
    d.close(); lookSecure();
  });
  d.showModal();
}
$('#set').addEventListener('click', (e) => { const b = e.target.closest('[data-safe]'); if (b) askSecure(b.dataset.safe); });

// ---------- Password ----------
const passwordForm = () => `<div class="cards"><form id="fPass"><h2>Password</h2><label>Password now<input type="password" name="old" autocomplete="current-password" required></label>${passwords('New password')}<p class="hint">All other devices are signed out.</p><p class="error" role="alert"></p><p class="said" role="status"></p><button class="main">Change password</button></form>
  <article><h2>Keep it safe</h2><p>This site opens only on your home network, or through Tailscale. Visitors from the internet are refused.</p><p>Don't open its port in your router. Until the server is locked, someone on your Wi-Fi could read the password while you sign in.</p></article></div>`;
const said = (f, t) => { const p = $('.said', f); p.textContent = t; setTimeout(() => { p.textContent = ''; }, 4000); };
function passwordReady(p) { const f = $('#fPass', p); onSubmit(f, async (v) => { mustMatch(v); await api('password', 'POST', v); f.reset(); said(f, 'Password changed'); }); }

// ---------- Phone alerts ----------
const KINDS = [
  ['disk', 'Disks', 'Almost full, giving errors, or about to fail'], ['memory', 'Memory and load', 'Memory almost full, or more work than the server can do'],
  ['heat', 'Heat', 'Processor, graphics card or a disk too hot'], ['apps', 'Apps', 'Not answering, or stopping again and again'],
  ['backup', 'Backup', 'An app was not copied'], ['access', 'Access', 'Many wrong passwords, or Tailscale about to sign out'], ['update', 'Updates', 'A new EasyServer, or Linux waiting for a restart'],
];
async function drawAlerts(p) {
  p.innerHTML = title('Phone alerts', 'Your phone gets a message when something is wrong with the server, and another one when it is fixed.') + '<div id="aBody"></div>';
  let a; try { a = await api('alerts'); } catch (e) { $('#aBody', p).innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  if (part !== 'alerts') return;
  const mine = a.via === 'own' ? `http://${location.hostname}:${a.own}` : a.via === 'other' ? a.address : '';
  const via = (id, name, text, hide) => (hide ? '' : `<label class="pick"><input type="radio" name="via" value="${id}"${id === a.via ? ' checked' : ''}><span>${name}</span><span></span><small>${text}</small></label>`);
  const sites = data.sites.filter((s) => s.state !== 'off');
  $('#aBody', p).innerHTML = `${a.failed ? `<div class="note bad"><div><b>The last message was not sent</b><p>${esc(a.failed)}. EasyServer keeps trying.</p></div></div>` : ''}
    ${a.active.length ? `<div class="note bad"><div><b>Wrong right now</b>${a.active.map((t) => `<p>${esc(t)}</p>`).join('')}</div></div>` : ''}
    <ol class="todo"><li><div><h2>Get the ntfy app on your phone</h2><p>It is free, and you need no account.</p><div class="go"><a class="button" href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" target="_blank" rel="noopener">Android</a><a class="button" href="https://apps.apple.com/app/ntfy/id1625396347" target="_blank" rel="noopener">iPhone</a></div></div></li>
    <li><div><h2>Add this channel in the app</h2><p>Press the plus sign in ntfy, and type this name exactly:</p><p class="address"><b class="topic">${esc(a.topic)}</b></p>
      <p id="aServer"></p><p class="hint">Whoever knows this name can read the messages, so keep it to yourself.</p><div class="go"><button type="button" class="plain" id="aTopic">Make a new name</button></div></div></li>
    <li${a.on ? ' class="done"' : ''}><div><h2>Switch it on${a.on ? '<span class="tag">Done</span>' : ''}</h2><form id="fAlert"><fieldset><legend>Who brings the messages?</legend>
      ${via('public', 'ntfy.sh', 'The free service of the makers. Works everywhere. The messages pass through their server, with names of your apps and disks in them.')}
      ${via('own', 'ntfy on this server', 'Nothing leaves your network. The phone must be at home or on Tailscale. On an iPhone, messages can come late.', !a.own)}
      ${via('other', 'Another ntfy server', 'If you or a friend runs one.')}</fieldset>
      <label id="aOther">Its address<input name="address" maxlength="300" placeholder="https://ntfy.example.com" value="${esc(a.address)}" autocapitalize="none" spellcheck="false"></label>
      <p class="error" role="alert"></p><p class="said" role="status"></p><div class="go"><button class="main">${a.on ? 'Send a test' : 'Switch on and send a test'}</button>${a.on ? '<button type="button" id="aOff">Switch off</button>' : ''}</div></form></div></li></ol>
    <form id="fQuiet" class="box pad"><h2>Alert me about</h2><div class="ticks wide">${KINDS.map(([id, n, t]) => `<label class="tick"><input type="checkbox" value="kind:${id}"${a.quiet.includes('kind:' + id) ? '' : ' checked'}><span>${n}<small>${t}</small></span></label>`).join('')}</div>
      ${sites.length ? `<h2>These apps</h2><p class="hint">Take the tick away from things that are often off. Apps that you switch off yourself never give an alert.</p><div class="ticks">${sites.map((s) => `<label class="tick"><input type="checkbox" value="${esc(s.id)}"${a.quiet.includes(s.id) ? '' : ' checked'}><span>${esc(s.name)}</span></label>`).join('')}</div>` : ''}<p class="error" role="alert"></p><p class="said" role="status"></p><button class="main">Save</button></form>
    <p class="hint">If the whole server or your internet is off, it cannot send anything. You then get a message when it is back.</p>`;
  const f = $('#fAlert'), tell = () => {
    const v = fields(f).via; $('#aOther').hidden = v !== 'other';
    const at = v === 'own' ? `http://${location.hostname}:${a.own}` : v === 'other' ? $('[name=address]', f).value.trim() || 'the address below' : '';
    $('#aServer').innerHTML = at ? `Also tick "Use another server" there, and type <code>${esc(at)}</code>` : ''; $('#aServer').hidden = !at;
  };
  f.oninput = tell; tell();
  onSubmit(f, async (v) => { await api('alerts', 'POST', { action: 'on', via: v.via, address: v.address }); await refresh(); if (part === 'alerts') { await drawAlerts(p); said($('#fAlert'), 'Sent. Look at your phone.'); } });
  const again = (b) => async () => { await api('alerts', 'POST', b).catch(() => {}); await refresh(); if (part === 'alerts') drawAlerts(p); };
  if ($('#aOff')) $('#aOff').onclick = again({ action: 'off' });
  $('#aTopic').onclick = () => { if (confirm('Make a new name? The old one stops working, and you have to switch the alerts on again.')) again({ action: 'topic' })(); };
  onSubmit($('#fQuiet'), async () => { await api('alerts', 'POST', { action: 'quiet', quiet: [...document.querySelectorAll('#fQuiet input:not(:checked)')].map((x) => x.value) }); said($('#fQuiet'), 'Saved'); });
}

// ---------- Now playing and downloads ----------
const HOWTO = {
  jellyfin: ['Its key', 'In Jellyfin, open Dashboard, then API Keys. Press the plus sign, call it EasyServer, and copy the key.'],
  plex: ['Its key (X-Plex-Token)', 'For Plex on another server. Search for "Plex token" in the help of Plex to see where it is.'],
  qbittorrent: ['Its password', 'The name and password you use in qBittorrent. Set your own password there first, under Options, then WebUI, because the temporary one changes.', true],
  transmission: ['Its password', 'Leave both empty if Transmission asks for no password.', true],
  sabnzbd: ['Its API key', 'In SABnzbd, open Config, then General. Copy the API Key.'],
};
const TYPES = { jellyfin: 'Jellyfin', plex: 'Plex', qbittorrent: 'qBittorrent', transmission: 'Transmission', sabnzbd: 'SABnzbd' };
function drawPlaying(p) {
  p.innerHTML = `${title('Now playing and downloads', 'The overview shows who is watching, and what is being downloaded.')}<div id="pList"></div>
    <div class="cards one"><form id="fApp"><h2>Connect an app</h2><label>App<select name="type">${Object.entries(TYPES).map(([id, n]) => `<option value="${id}">${n}</option>`).join('')}</select></label><div id="pMore"></div><p class="error" role="alert"></p><p class="said" role="status"></p><button class="main">Connect</button></form></div>`;
  const f = $('#fApp'), more = () => {
    const t = $('[name=type]', f).value, here = data.sites.some((s) => s.app === t), [key, how, user] = HOWTO[t];
    const place = `<label>Its address<input name="url" maxlength="300" placeholder="${here ? 'On this server' : '192.168.1.20:' + { jellyfin: 8096, plex: 32400, qbittorrent: 8080, transmission: 9091, sabnzbd: 8080 }[t]}" autocapitalize="none" spellcheck="false"${here ? '' : ' required'}>${here ? `<small>Leave this empty for ${TYPES[t]} on this server.</small>` : ''}</label>`;
    const none = t === 'plex' && here;
    $('#pMore').innerHTML = `${none ? '<p class="hint">Plex is on this server, so EasyServer finds its key by itself. Just press Connect.</p>' : `<p class="hint">${how}</p>${place}${user ? '<label>Its user name<input name="user" maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false"></label>' : ''}<label>${key}<input name="key" type="password" maxlength="300" autocomplete="off"${t === 'transmission' ? '' : ' required'}></label>`}`;
  };
  const first = Object.keys(TYPES).find((t) => data.sites.some((s) => s.app === t) && !data.now.apps.some((a) => a.type === t)); if (first) $('[name=type]', f).value = first;
  $('[name=type]', f).onchange = more; more();
  onSubmit(f, async (v) => { await api('connect', 'POST', v); more(); said(f, 'Connected'); refresh(); });
  $('#pList').onclick = async (e) => { const b = e.target.closest('[data-off]'); if (b) { b.disabled = true; await api('connect/' + b.dataset.off, 'DELETE').catch(() => {}); refresh(); } };
  tickPlaying();
}
function tickPlaying() {
  paint($('#pList'), data.now.apps.length ? `<div class="box rows">${data.now.apps.map((a) => `<div class="row"><div><b>${esc(a.name)}</b><p class="${a.error ? 'bad' : ''}">${esc(a.error || a.url || 'On this server')}</p></div><button data-off="${esc(a.id)}">Disconnect</button></div>`).join('')}</div>` : '');
}
const left = (s) => (s < 60 ? 'less than a minute left' : `${since(s)} left`);
function drawNow() {
  const n = data.now.items; $('#now').hidden = !n.length;
  paint($('#nowList'), n.map((x) => { const p = x.pct == null ? null : Math.max(0, Math.min(100, x.pct)); return `<div class="row"><div><b>${esc(x.title || 'No name')}</b><p>${esc(x.kind === 'play' ? [x.paused ? 'Paused' : 'Playing', x.who, x.where].filter(Boolean).join(', ') : [x.paused ? 'Paused' : x.speed ? size(x.speed) + '/s' : 'Waiting', x.left ? left(x.left) : ''].filter(Boolean).join(', '))}</p>${p == null ? '' : `<div class="meter"><i style="width:${p.toFixed(1)}%"></i></div>`}</div><span class="from">${esc(x.app)}${p == null ? '' : ' ' + Math.floor(p) + '%'}</span></div>`; }).join(''));
}

// ---------- Backup ----------
let copies = null, asked = 0;
const bFolder = (d) => d.folder.replace(/easyserver$/, 'easyserver-backup');
async function drawBackup(p) {
  p.innerHTML = title('Backup', 'Copies your apps, and what you keep in them, to another disk. If something breaks, you put a copy back.') + '<div id="bNote"></div><div id="bBody"></div><div id="bCopies"></div>';
  let b; try { b = await api('backup'); } catch (e) { $('#bBody', p).innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  if (part !== 'backup') return;
  copies = b; asked = Date.now();
  const list = data.disks, best = (list.find((d) => bFolder(d) === b.folder) || [...list].sort((x, y) => (x.folder === data.storage) - (y.folder === data.storage) || y.free - x.free)[0] || {}).folder;
  const hours = Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === b.hour ? ' selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('');
  $('#bBody', p).innerHTML = `<form id="fBack" class="box pad">
    <fieldset><legend>Which disk?</legend>${list.map((d) => `<label class="pick"><input type="radio" name="folder" value="${esc(bFolder(d))}"${d.folder === best ? ' checked' : ''}><span>${esc(diskName(d))}</span><span>${size(d.free)} free</span><small>${esc(bFolder(d))}</small></label>`).join('')}</fieldset>
    <p class="note bad" id="bSame" hidden></p>
    <label class="tick"><input type="checkbox" name="on"${b.on || !b.folder ? ' checked' : ''}><span>Make a backup every night</span></label>
    <div class="two"><label>At<select name="hour">${hours}</select></label><label>Keep<select name="keep">${[3, 7, 14, 30].map((n) => `<option value="${n}"${n === b.keep ? ' selected' : ''}>${n} copies of each app</option>`).join('')}</select></label></div>
    <p class="hint">Each app is switched off for a moment while it is copied, usually a few seconds. Only files that changed take new space.</p>
    <p class="hint">Copied: the setup of each app, and everything it keeps itself, such as Nextcloud files and Immich photos. Not copied: the media folder with films and music, and things you installed outside EasyServer.</p>
    <p class="error" role="alert"></p><p class="said" role="status"></p><div class="go"><button class="main">Save</button><button type="button" id="bRun">Back up now</button></div></form>`;
  const f = $('#fBack'), same = () => { const now = fields(f).folder, one = now === bFolder({ folder: data.storage }); $('#bSame').hidden = !one; $('#bSame').textContent = `Your apps are on this disk too. A copy here helps when an app breaks, or when you delete something by mistake. It does not help when the disk itself breaks.${list.length < 2 ? ' For that, connect a second disk, format it for Linux (ext4) and mount it. It then shows up here.' : ''}`; };
  f.onchange = same; same();
  const save = async () => { const v = fields(f); if (!v.folder) throw new Error('There is no disk to choose yet. Wait a moment, and open this page again.'); await api('backup', 'POST', { action: 'set', folder: v.folder, on: v.on === 'on', hour: Number(v.hour), keep: Number(v.keep) }); };
  onSubmit(f, async () => { await save(); said(f, 'Saved'); asked = 0; refresh(); });
  $('#bRun').onclick = async (e) => { const x = e.currentTarget; x.disabled = true; $('.error', f).textContent = ''; try { await save(); await api('backup', 'POST', { action: 'run' }); await refresh(); } catch (y) { $('.error', f).textContent = y.message; } x.disabled = false; };
  $('#bCopies').onclick = (e) => { const x = e.target.closest('[data-restore]'); if (x) askRestore(x.dataset.restore); };
  tickBackup();
}
async function tickBackup() {
  if (!copies) return;
  const b = data.backup || {}, l = b.last;
  paint($('#bNote'), b.busy ? `<div class="note"><div><b>A backup is running</b><p>${esc([b.step, b.doing].filter(Boolean).join('. ') || 'Starting')}</p></div></div>`
    : !l ? '' : l.error ? `<div class="note bad"><div><b>The backup of ${esc(when(l.at))} did not work</b><p>${esc(l.error)}</p></div></div>`
    : l.failed.length ? `<div class="note bad"><div><b>${l.failed.length} of ${l.failed.length + l.done.length} apps were not copied, ${esc(when(l.at))}</b>${l.failed.map((x) => `<p>${esc(nameOf(x.id))}: ${esc(x.error)}</p>`).join('')}</div></div>`
    : `<div class="note"><div><b>The last backup worked</b><p>${esc(when(l.at))}, ${l.done.length} app${l.done.length === 1 ? '' : 's'}, in ${l.took < 90 ? l.took + ' seconds' : since(l.took)}.</p></div></div>`);
  paint($('#bCopies'), copies.folder && !copies.there ? '<div class="note bad"><div><b>The backup disk is not connected</b><p>Connect it, or choose another disk.</p></div></div>'
    : copies.copies.length ? `<h2>Copies</h2><div class="box rows">${copies.copies.map((c) => `<div class="row"><div><b>${esc(nameOf(c.id))}</b><p>${c.copies.length === 1 ? 'One copy' : c.copies.length + ' copies'}, the newest from ${esc(when(c.copies[0].at))}${data.sites.some((s) => s.app === c.id) ? '' : '. Not installed now'}</p></div><button data-restore="${esc(c.id)}">Restore</button></div>`).join('')}</div>` : '');
  if (Date.now() - asked > 5000) { asked = Date.now(); try { const n = await api('backup'); if (copies) copies = n; } catch { /* the next round */ } }
}
function askRestore(id) {
  const c = copies.copies.find((x) => x.id === id), here = data.sites.some((s) => s.app === id); if (!c) return;
  askPw(`<h2>Put ${esc(nameOf(id))} back?</h2><label>Which copy?<select name="copy">${c.copies.map((x) => `<option value="${esc(x.name)}">${esc(when(x.at))}</option>`).join('')}</select></label>
    <p>${here ? `${esc(nameOf(id))} goes back to that moment. What changed after it is gone from the app. First, EasyServer copies how it is now, so you can still go back.` : `EasyServer installs ${esc(nameOf(id))} again, with the files from that copy.`}</p>`, 'Restore',
  async (v) => { await api('backup', 'POST', { action: 'restore', id, copy: v.copy, password: v.password }); location.hash = '#apps'; refresh(); });
}

// ---------- Restart ----------
function drawRestart(p) {
  const up = data.stats && data.stats.uptime;
  p.innerHTML = `${title('Restart the server', up ? `It has been on for ${since(up)}.` : 'Switches the whole server off and on again.')}
    <div class="box pad"><p>The site and all apps are away for a few minutes, and then start again by themselves.</p>
    <p class="hint">Only do this from far away if you know that the server starts without help. Some servers stop and wait for a key press, or for a disk password.</p><div class="go"><button class="main" id="rGo">Restart the server</button></div></div>`;
  $('#rGo').onclick = () => {
    const seen = data.now.items.filter((x) => x.kind === 'play' && !x.paused);
    askPw(`<h2>Restart the server?</h2>${seen.length ? `<p class="warn">${esc(seen[0].who || 'Somebody')} is watching ${esc(seen[0].title)}${seen.length > 1 ? `, and ${seen.length - 1} more` : ''}.</p>` : ''}<p>Everything on this server stops for a few minutes.</p>`, 'Restart', async (v) => { const was = data.stats ? data.stats.uptime : Infinity; await api('restart', 'POST', { password: v.password }); waitForServer(was); });
  };
}
function waitForServer(was) {
  const f = gate('<h1>The server is restarting</h1><p class="lead" id="rSay" role="status">This page opens again by itself. It takes a few minutes.</p>'), from = Date.now();
  f.onsubmit = (e) => e.preventDefault();
  const look = async () => {
    if (!f.isConnected) return;
    try { const s = await api('state'); if (s.stats && s.stats.uptime < was) { location.hash = ''; return start(); } } catch (e) { if (e.status === 401) return start(); }
    if (Date.now() - from > 6 * 60000) $('#rSay').textContent = 'It takes longer than usual. Look at the server itself: maybe it waits for a key press.';
    setTimeout(look, 3000);
  };
  setTimeout(look, 5000);
}

start();
