'use strict';
// The Settings page. One part is open at a time, and its forms are drawn once, so typing is never lost.
const PARTS = {
  server: ['Server', drawServer], looks: ['Appearance', drawLooks], security: ['Security', drawSecurity], media: ['Media server', drawMedia], space: ['Disk space', drawSpace], names: ['Names', drawNames], alerts: ['Phone alerts', drawAlerts],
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
function leaveSettings() { clearTimeout(watching); if (kino) picked = null; kino = null; room = null; safe = null; copies = null; part = ''; }
// Runs with every refresh: the list on the side, and small live parts.
function tickSettings() {
  if (!part) return;
  const b = data.backup || {}, bad = b.last && (b.last.error || b.last.failed.length);
  const state = { security: (data.safe || {}).locked ? 'Locked' : 'Not locked', alerts: data.alerts.failed ? 'Problem' : data.alerts.on ? 'On' : 'Off', playing: data.now.apps.some((a) => a.error) ? 'Problem' : data.now.apps.length ? 'On' : 'Off', backup: b.busy ? 'Running' : bad ? 'Problem' : b.on ? 'On' : 'Off' };
  paint($('#parts'), Object.entries(PARTS).map(([id, [name]]) => `<a href="#settings/${id}"${id === part ? ' aria-current="page"' : ''}><span>${name}</span>${state[id] ? `<small${state[id] === 'Problem' ? ' class="bad"' : ''}>${state[id]}</small>` : ''}</a>`).join(''));
  const live = { playing: tickPlaying, backup: tickBackup, space: tickSpace }[part]; if (live && $('#part').firstChild) live();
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
const LOOKS = [['jarvis', 'Jarvis', 'Dark gray, with dials'], ['light', 'Light', 'Bright and green'], ['dark', 'Dark', 'Deep green, easy at night'], ['auto', 'Automatic', 'Light or dark, like this device']];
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

// ---------- Media server ----------
// A list of steps, from nothing to watching. Every step looks for itself if it is done.
let kino = null, way = 'file'; // way: how somebody signs in to a VPN
const TONGUES = ['en', 'is', 'da', 'no', 'sv', 'fi', 'de', 'nl', 'fr', 'es', 'pt', 'it', 'pl', 'cs', 'hu', 'ro', 'el', 'tr', 'ru', 'uk', 'ar', 'he', 'hi', 'ja', 'ko', 'zh'];
const tongue = (c) => { try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(c); } catch { return c; } };
async function drawMedia(p) {
  p.innerHTML = title('Media server', 'Ask for a film or series, and it comes to your TV by itself. EasyServer installs and connects the apps. Do the steps from top to bottom, and they tick themselves off.') + '<div id="mNote"></div><ol class="todo" id="mSteps"></ol><div class="go" id="mMore"></div>';
  kino = {}; picked = drawSteps; await lookMedia();
}
async function lookMedia() {
  clearTimeout(watching); if (!kino) return;
  let r; try { r = await api('media'); } catch (e) { r = { ...kino, trouble: e.message }; }
  if (!kino) return; // closed in the meantime
  kino = r; if (r.apps) drawSteps(); else paint($('#mNote'), `<div class="note bad"><div><p>${esc(r.trouble)}</p></div></div>`);
  watching = setTimeout(lookMedia, r.busy ? 2000 : 5000);
}
function drawSteps() {
  const m = kino, have = (id) => id in m.apps, site = (id) => data.sites.find((s) => s.app === id);
  const go = (id, text, main) => { const a = site(id); return a && a.web && a.state !== 'off' ? `<a class="button${main ? ' main' : ''}" href="${esc(urlOf(a))}" target="_blank" rel="noopener">${esc(text || 'Open ' + a.name)}</a>` : `<p class="hint">${esc(nameOf(id))} is switched off or still starting.</p>`; };
  const out = (url, text) => `<a class="button" href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  const player = have('plex') || have('jellyfin'), loader = have('qbittorrent') || have('sabnzbd');
  const jobs = data.jobs.filter((j) => MEDIA.includes(j.id) && j.action === 'install' && /waiting|working/.test(j.state)), now = jobs.find((j) => j.state === 'working');
  const missing = CORE.filter((id) => !have(id)), all = player && loader && !missing.length && !jobs.length;
  const who = m.seerr ? nameOf(m.seerr) : have('plex') && !have('jellyfin') ? 'Plex' : 'Jellyfin', key = m.pass ? `<dl class="key"><dt>Name</dt><dd>${esc(m.user)}</dd><dt>Password</dt><dd>${esc(m.pass)}</dd></dl>` : '';
  const later = '<p class="hint">First finish the steps above.</p>', skip = (what, text) => `<button class="plain" data-kino="skip" data-what="${what}">${text}</button>`;
  const more = [['sabnzbd', 'Add Usenet'], ['qbittorrent', 'Add torrents'], ['plex', 'Add Plex'], ['jellyfin', 'Add Jellyfin']].filter(([id]) => !have(id));
  const list = [];
  const step = (id, done, name, body) => list.push({ id, done, name, body });
  step('install', all, 'Install the apps', jobs.length ? `<p role="status">${now ? `${esc(nameOf(now.id))}: ${esc(now.step || 'starting')}. ` : ''}${jobs.length} app${jobs.length > 1 ? 's' : ''} to go. This can take ten minutes or more. You can close this page.</p>`
    : all ? `<p>${esc(Object.keys(m.apps).map(nameOf).join(', '))}.</p>${more.length ? `<p class="hint">You can add to it at any time. EasyServer connects the new app to the others.</p><div class="go">${more.map(([id, text]) => `<button data-kino="add" data-id="${id}">${text}</button>`).join('')}</div>` : ''}`
    : `${mediaChoice(have)}${missing.length ? `<p>${esc(missing.map(nameOf).join(', '))} ${missing.length > 1 ? 'are' : 'is'} installed with it.</p>` : ''}<div class="go"><button class="main" data-kino="install">Install</button></div>`);
  if (have('plex') || (!player && pick.player !== 'jellyfin')) step('plex', m.plex, 'Sign in to Plex', m.plex ? '<p>This Plex belongs to your account.</p>' : !have('plex') ? later
    : `<p>Get a code at Plex, and paste it here within four minutes. No account yet? You can make a free one there.</p><div class="go">${out('https://www.plex.tv/claim', 'Get a code')}</div><form data-form="plex"><label>Code from Plex<input name="code" placeholder="claim-..." autocomplete="off" spellcheck="false" required></label><p class="error" role="alert"></p><button class="main">Connect Plex</button></form>`);
  step('link', m.linked && !m.busy, 'Connect the apps to each other', m.busy && !jobs.length ? '<p role="status">Connecting. This takes a minute or two.</p>' : m.linked ? `<p>They know each other${key ? ', and have the same name and password' : ''}.</p>${key}`
    : !Object.keys(m.apps).length || jobs.length ? '<p>EasyServer does this by itself after installing.</p>' : `<p>${m.wrong ? esc(m.wrong) : 'Some apps are not connected yet.'}</p><div class="go"><button class="main" data-kino="connect">Connect</button></div>`);
  step('sources', m.sources > 0, 'Add search sources', !have('prowlarr') ? later : m.sources > 0 ? `<p>${m.sources} source${m.sources > 1 ? 's' : ''} in Prowlarr. Sonarr and Radarr use ${m.sources > 1 ? 'them' : 'it'} too.</p><div class="go">${go('prowlarr', 'Add more')}</div>`
    : `<p>Without a source, nothing can be found. In Prowlarr, press <b>Add Indexer</b>, choose one that you may use, and press Save.</p><div class="go">${go('prowlarr', '', true)}</div>`);
  if (have('sabnzbd') || (!loader && pick.usenet)) step('usenet', (m.usenet > 0 && m.nzb > 0) || (m.skip.usenet && !m.usenet), 'Set up Usenet', !have('sabnzbd') ? later : m.usenet > 0 && m.nzb > 0 ? `<p>SABnzbd has an account, and Prowlarr has ${m.nzb} Usenet source${m.nzb > 1 ? 's' : ''}.</p>`
    : m.usenet > 0 ? `<p>SABnzbd has an account. Now Prowlarr needs a source for Usenet, because it uses other sources than torrents do. Press <b>Add Indexer</b> and choose one with <b>usenet</b> as protocol. Most of them need an account.</p><div class="go">${go('prowlarr', '', true)}</div>`
    : `<p>${m.skip.usenet ? 'Skipped, but you can still do this. ' : ''}In SABnzbd, open <b>Config</b> (the gear), then <b>Servers</b>, and fill in the address, name and password from your provider.</p><div class="go">${go('sabnzbd', '', !m.skip.usenet)}${m.skip.usenet ? '' : skip('usenet', 'Skip')}</div>`);
  const v = m.vpn || {}, turning = data.jobs.find((j) => j.id === 'qbittorrent' && j.action === 'vpn'), turns = turning && /waiting|working/.test(turning.state);
  if (have('qbittorrent')) step('vpn', (v.on && v.ok) || (!v.on && m.skip.vpn), 'Put torrents behind a VPN', turns ? `<p role="status">${esc(turning.step || 'Waiting its turn')}. This can take two minutes.</p>`
    : `${turning && turning.state === 'failed' ? `<div class="note bad"><div><p>${esc(turning.error)}</p></div></div>` : ''}${v.on ? `<p>${v.ok ? `qBittorrent goes out through the VPN${v.ip ? `, with the address <code>${esc(v.ip)}</code>${v.country ? ` in ${esc(v.country)}` : ''}` : ''}. Others in a torrent see that address, not yours.` : '<b>The VPN is not connected right now.</b> qBittorrent has no internet until it is back, so your own address stays hidden. It tries again by itself.'}</p><div class="go"><button data-kino="vpn-form">Change</button><button class="plain" data-kino="vpn-off">Switch off</button></div>`
      : `<p>${m.skip.vpn ? 'Skipped, but you can still do this. ' : ''}Everybody in the same torrent can see your internet address. With a VPN they see another one. You need an account at a VPN provider. If the VPN stops, qBittorrent stops too, so nothing goes out without it.</p><div class="go"><button${m.skip.vpn ? '' : ' class="main"'} data-kino="vpn-form">Set up a VPN</button>${m.skip.vpn ? '' : skip('vpn', 'Skip')}</div>`}`);
  const sub = m.subs || { sites: 0, languages: [] };
  step('subs', sub.sites > 0, 'Choose subtitles', !have('bazarr') ? later : (sub.sites > 0 ? `<p>Bazarr looks for ${esc(sub.languages.map(tongue).join(' and ')) || 'subtitles'}.</p>` : '<p>Bazarr adds subtitles to every new film and episode.</p>')
    + `<form data-form="subs" class="line"><label>First choice<select name="a">${TONGUES.map((c) => `<option value="${c}"${c === (sub.languages[0] || 'en') ? ' selected' : ''}>${esc(tongue(c))}</option>`).join('')}</select></label><label>Also<select name="b"><option value="">Nothing else</option>${TONGUES.map((c) => `<option value="${c}"${c === sub.languages[1] ? ' selected' : ''}>${esc(tongue(c))}</option>`).join('')}</select></label><p class="error" role="alert"></p><button${sub.sites ? '' : ' class="main"'}>Save</button></form>
      <p class="hint">EasyServer uses sites that need no account. For more languages, make a free account at opensubtitles.com and add it in Bazarr under Settings, Providers.</p>`);
  const Q = [['720', '720p HD', 'about 4 GB for a film, 1 GB for an episode. Fine on a phone or a small TV'], ['1080', '1080p Full HD', 'about 9 GB for a film, 2 GB for an episode. Right for most TVs'], ['2160', '4K Ultra HD', 'about 24 GB for a film, 6 GB for an episode. Needs a 4K TV and a big disk']];
  step('quality', !!m.quality, 'Choose picture quality', !have('radarr') && !have('sonarr') ? later : `<form data-form="quality"><fieldset>${Q.map(([v, name, text]) => `<label class="tick"><input type="radio" name="quality" value="${v}"${v === (m.quality || '1080') ? ' checked' : ''}><span><b>${name}</b>, ${text}</span></label>`).join('')}</fieldset>
      <p class="hint">For everything you ask for from now on. Files that are much bigger are skipped. If 1080p or 4K cannot be found, one step lower is taken, and replaced when the better one comes.</p><p class="error" role="alert"></p><button${m.quality ? '' : ' class="main"'}>Save</button></form>`);
  step('ask', m.asked > 0, 'Ask for your first film', !have('seerr') || !m.linked ? later : `<p>${m.asked > 0 ? `${m.asked} asked for so far${m.films ? `, and ${m.films} film${m.films > 1 ? 's' : ''} on the server` : ''}.` : `Search for a film in Seerr and press <b>Request</b>. Sign in with ${who === 'Jellyfin' && m.apps.jellyfin ? 'Jellyfin, with the name and password above' : 'your ' + who + ' account'}.`}</p><div class="go">${go('seerr', '', !(m.asked > 0))}</div>`);
  const watch = PLAYERS.filter(have), home = (data.addresses || [])[0] || location.hostname;
  step('watch', !!m.skip.watch, 'Watch', !player ? later : `<p><b>Here, in the browser:</b> open it and press play.</p><div class="go">${watch.map((id) => go(id, '', !m.skip.watch)).join('')}</div>
    <p><b>On your TV and phone:</b> install the app. ${watch.map((id) => id === 'plex' ? 'In the Plex app, sign in with your Plex account, and your server appears by itself.' : `The Jellyfin app asks for the address of the server: <code>${esc(`http://${home}:${(site('jellyfin') || {}).port || 8096}`)}</code>.`).join(' ')}</p>
    <div class="go">${watch.map((id) => out(id === 'plex' ? 'https://www.plex.tv/apps-devices/' : 'https://jellyfin.org/downloads/clients/', `Get the ${nameOf(id)} app`)).join('')}${m.skip.watch ? '' : skip('watch', 'Done')}</div>`);
  const ol = $('#mSteps'), ids = list.map((x) => x.id).join();
  if (ol.dataset.ids !== ids) { ol.dataset.ids = ids; ol.innerHTML = list.map((x) => `<li data-step="${x.id}"></li>`).join(''); }
  // Each step is drawn alone, so a change in one does not wipe what is being typed in another.
  for (const x of list) { const li = $(`[data-step="${x.id}"]`, ol); li.className = x.done ? 'done' : ''; if (!li.contains(document.activeElement) || !/INPUT|SELECT/.test(document.activeElement.tagName) || (document.activeElement.type === 'radio' && x.id !== 'quality') || document.activeElement.type === 'checkbox') paint(li, `<div><h2>${x.name}${x.done ? '<span class="tag">Done</span>' : ''}</h2>${x.body}</div>`); }
  const left = list.filter((x) => !x.done).length;
  paint($('#mNote'), m.trouble ? `<div class="note bad"><div><p>${esc(m.trouble)}</p></div></div>` : left ? '' : '<div class="note"><div><b>Your media server is ready</b><p>From now on you only need Seerr to ask, and the TV to watch.</p></div></div>');
  paint($('#mMore'), Object.keys(m.apps).length ? `<p class="hint">Only download what you are allowed to.${have('qbittorrent') && !v.on ? ' Other people in a torrent can see your internet address.' : ''}</p>${m.linked && !m.busy ? '<button class="plain" data-kino="connect">Connect the apps again</button>' : ''}` : '');
}
function installMedia(only) {
  const have = (id) => id in kino.apps, ids = only ? [only] : mediaIds(have);
  if (!only && noLoader(have)) return paint($('#mNote'), '<div class="note bad"><div><p>Choose torrents, Usenet, or both.</p></div></div>');
  const l = catalog.apps.filter((a) => ids.includes(a.id)), sum = (k) => l.reduce((n, a) => n + a[k], 0);
  askPw(`<h2>Install ${l.length === 1 ? esc(l[0].name) : l.length + ' apps'}?</h2><p>${esc(l.map((a) => a.name).join(', '))}. About ${gb(sum('down'))} to download and ${gb(sum('mem'))} of memory.${only === 'sabnzbd' ? ' Usenet needs a paid account at a Usenet provider.' : ''}</p>`, 'Install', async (v) => {
    await api('install', 'POST', { ids, password: v.password, agree: [] });
    if (only) await api('media', 'POST', { action: 'skip', what: only === 'sabnzbd' ? 'usenet' : only === 'qbittorrent' ? 'vpn' : 'watch', on: false }).catch(() => {}); // a new app brings its step back
    await refresh(); lookMedia();
  });
}
const VPNS = [['nordvpn', 'NordVPN'], ['protonvpn', 'Proton VPN'], ['surfshark', 'Surfshark'], ['expressvpn', 'ExpressVPN'], ['private internet access', 'Private Internet Access'], ['ipvanish', 'IPVanish'], ['purevpn', 'PureVPN'], ['fastestvpn', 'FastestVPN'], ['torguard', 'TorGuard']];
function vpnForm() {
  askPw(`<h2>Set up a VPN</h2><fieldset><legend>What do you have from your provider?</legend>
    <label class="tick"><input type="radio" name="way" value="file"${way === 'file' ? ' checked' : ''}><span><b>A WireGuard file</b>. The best choice. Mullvad, Proton VPN, Surfshark, AirVPN, IVPN, Windscribe and others make one on their site</span></label>
    <label class="tick"><input type="radio" name="way" value="login"${way === 'login' ? ' checked' : ''}><span><b>A name and password</b> (OpenVPN)</span></label></fieldset>
    <div data-way="file"><label>The file<input type="file" accept=".conf,.txt,text/plain"></label><label>Or paste what is in it<textarea name="conf" rows="7" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="[Interface]&#10;PrivateKey = ..."></textarea></label><p class="hint">Make a file only for this server. The same file on two devices does not work well.</p></div>
    <div data-way="login"><label>Provider<select name="provider">${VPNS.map(([id, n]) => `<option value="${id}">${n}</option>`).join('')}</select></label><label>Name<input name="user" autocomplete="off" autocapitalize="none" spellcheck="false"></label><label>Password at the provider<input type="password" name="vpnPassword" autocomplete="off"></label><label>Country<input name="country" maxlength="60" placeholder="Netherlands"><small>In English. You can leave this empty.</small></label><p class="hint">Most providers give a separate name and password for this. Look on their site for "manual setup" or "service credentials".</p></div>
    <p class="hint">qBittorrent stops for a minute or two while this is set up. If it does not work, the earlier setup comes back.</p>`, 'Connect', async (v) => {
    if (way === 'file' && !v.conf.trim()) throw new Error('Choose the file, or paste what is in it.');
    await api('media', 'POST', { action: 'vpn', password: v.password, vpn: way === 'file' ? { conf: v.conf } : { provider: v.provider, user: v.user.trim(), password: v.vpnPassword, country: v.country } });
    await refresh(); lookMedia();
  });
  const d = $('#dlg'), show = () => { for (const x of d.querySelectorAll('div[data-way]')) x.hidden = x.dataset.way !== way; }; show();
  for (const r of d.querySelectorAll('[name=way]')) r.onchange = () => { way = r.value; show(); };
  $('[type=file]', d).onchange = async (e) => { const f = e.target.files[0]; if (f) $('[name=conf]', d).value = f.size < 10000 ? await f.text() : ''; };
}
const vpnOff = () => askPw('<h2>Switch the VPN off?</h2><p>Everybody in the same torrent can see your internet address after this. The VPN setup is forgotten.</p>', 'Switch off', async (v) => { await api('media', 'POST', { action: 'vpn', password: v.password, vpn: { off: true } }); await refresh(); lookMedia(); });
$('#set').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-kino]'); if (!b) return;
  const own = { install: () => installMedia(), add: () => installMedia(b.dataset.id), 'vpn-form': vpnForm, 'vpn-off': vpnOff }[b.dataset.kino]; if (own) return own();
  b.disabled = true; try { await api('media', 'POST', { action: b.dataset.kino, what: b.dataset.what }); await refresh(); } catch (x) { kino.trouble = x.message; drawSteps(); b.disabled = false; return; }
  lookMedia();
});
$('#set').addEventListener('submit', async (e) => {
  const f = e.target.closest('[data-form]'); if (!f) return; e.preventDefault();
  const v = Object.fromEntries(new FormData(f)), b = $('button', f), err = $('.error', f); err.textContent = ''; b.disabled = true;
  try { await api('media', 'POST', f.dataset.form === 'plex' ? { action: 'plex', code: v.code } : f.dataset.form === 'quality' ? { action: 'quality', quality: v.quality } : { action: 'subs', languages: [...new Set([v.a, v.b].filter(Boolean))] }); document.activeElement.blur(); await refresh(); await lookMedia(); } catch (x) { err.textContent = x.message; }
  b.disabled = false;
});

// ---------- Disk space ----------
// The biggest films and series, and who has seen them. What is ticked stays ticked while the list is read again.
let room = null; const ticked = new Set(); let order = 'size', only = 'all', shown = 50;
const keyOf = (x) => x.kind + '/' + x.name;
const bytes = (b) => (b >= 1e12 ? (b / 1e12).toFixed(1) + ' TB' : b >= 1e10 ? Math.round(b / 1e9) + ' GB' : b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB');
const cleaning = () => data.jobs.find((j) => j.id === '_space'), isBusy = (j) => !!j && /waiting|working/.test(j.state);
async function drawSpace(p) {
  p.innerHTML = title('Disk space', 'The biggest films and series on this server, and if somebody has watched them. Tick what can go.') + '<div id="rNote"></div><div id="rBody"><p role="status">Looking at the files. This can take a moment.</p></div>';
  room = {}; ticked.clear(); shown = 50; await lookSpace();
}
async function lookSpace() {
  let r; try { r = await api('space'); } catch (e) { r = { trouble: e.message }; }
  if (!room) return; // closed in the meantime
  room = r; if (r.items) { const now = new Set(r.items.map(keyOf)); for (const k of [...ticked]) if (!now.has(k)) ticked.delete(k); }
  listSpace(); tickSpace();
}
function listSpace() {
  const b = $('#rBody'); if (!b || !room) return;
  if (!room.items) { b.innerHTML = `<p class="error">${esc(room.trouble)}</p><div class="go"><button data-room="again">Try again</button></div>`; return; }
  const d = room.disk, all = room.items, sum = (l) => l.reduce((n, x) => n + x.size, 0), kinds = (k) => all.filter((x) => x.kind === k);
  if (room.none || !all.length) { b.innerHTML = `<div class="box empty"><h3>No films or series yet</h3><p>When there are some, the biggest ones are listed here.</p></div>`; return; }
  const list = all.filter((x) => only === 'all' || (only === 'seen' ? x.people.length : x.kind === only)).sort((a, z) => (order === 'old' ? a.at - z.at : z.size - a.size));
  const tab = (v, text, now, name) => `<option value="${v}"${v === now ? ' selected' : ''}>${text}</option>`;
  const saw = (x) => (x.people.length ? `<b class="good">Watched${x.people.length === 1 && x.people[0] === 'Plex' ? '' : ' by ' + esc(x.people.join(', '))}</b>` : room.watch ? (x.kind === 'series' ? 'not watched yet' : 'Not watched yet') : ''), day = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  b.innerHTML = `${d ? `<div class="box pad disk${d.free / d.total < 0.1 ? ' hot' : ''}"><b>${bytes(d.free)} free of ${bytes(d.total)}</b><div class="meter" style="--p:${100 - 100 * d.free / d.total}"><i style="width:${100 - 100 * d.free / d.total}%"></i></div><p>${bytes(sum(kinds('movies')))} films, ${bytes(sum(kinds('series')))} series.</p></div>` : ''}
    <div class="line pickers"><label>Show<select id="rOnly">${tab('all', 'Everything', only)}${tab('movies', 'Films', only)}${tab('series', 'Series', only)}${room.watch ? tab('seen', 'Already watched', only) : ''}</select></label><label>Sort by<select id="rOrder">${tab('size', 'Biggest first', order)}${tab('old', 'Oldest first', order)}</select></label></div>
    ${list.length ? `<div class="box rows">${list.slice(0, shown).map((x) => `<label class="row film"><input type="checkbox" value="${esc(keyOf(x))}"${ticked.has(keyOf(x)) ? ' checked' : ''}><div><b>${esc(x.title)}</b><p>${[x.kind === 'series' ? 'Series' : '', saw(x), 'added ' + day(x.at)].filter(Boolean).join(', ')}</p></div><span class="big">${bytes(x.size)}</span></label>`).join('')}</div>` : '<div class="box empty"><p>Nothing here.</p></div>'}
    ${list.length > shown ? `<div class="go"><button data-room="more">Show more</button></div>` : ''}<div class="sum" id="rSum"></div>`;
  for (const [id, set] of [['rOnly', (v) => { only = v; ticked.clear(); }], ['rOrder', (v) => { order = v; }]]) $('#' + id).onchange = (e) => { set(e.target.value); shown = 50; listSpace(); tickSpace(); };
}
function tickSpace() {
  const j = cleaning(), busy = isBusy(j); if (!room) return;
  if (room.was && !busy) { room.was = false; ticked.clear(); lookSpace(); } else room.was = busy;
  paint($('#rNote'), !j ? '' : busy ? `<div class="note"><div><b>${esc(j.step || 'Waiting its turn')}</b></div></div>` : `<div class="note${j.state === 'failed' ? ' bad' : ''}"><div>${j.state === 'failed' ? `<b>Not everything was deleted</b><p>${esc(j.error)}</p>` : `<b>${bytes(j.freed)} is free again</b>`}</div><button data-room="seen">OK</button></div>`);
  const l = (room.items || []).filter((x) => ticked.has(keyOf(x))), s = $('#rSum'); if (!s) return;
  paint(s, l.length ? `<p><b>${l.length} chosen, ${bytes(l.reduce((n, x) => n + x.size, 0))}</b></p><button class="main" data-room="delete"${busy ? ' disabled' : ''}>Delete</button><button class="plain" data-room="none">Clear</button>` : '');
}
$('#set').addEventListener('change', (e) => { if (!e.target.closest('.film')) return; if (e.target.checked) ticked.add(e.target.value); else ticked.delete(e.target.value); tickSpace(); });
$('#set').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-room]'); if (!b) return; const what = b.dataset.room;
  if (what === 'more') { shown += 100; listSpace(); return tickSpace(); }
  if (what === 'none') { ticked.clear(); listSpace(); return tickSpace(); }
  if (what === 'again') return lookSpace();
  if (what === 'seen') { await api('job/_space', 'DELETE').catch(() => {}); return refresh(); }
  const l = room.items.filter((x) => ticked.has(keyOf(x))), fresh = l.filter((x) => !x.people.length).length;
  askPw(`<h2>Delete ${l.length === 1 ? esc(l[0].title) : l.length + ' of them'}?</h2>${l.length > 1 ? `<p>${esc(l.slice(0, 6).map((x) => x.title).join(', '))}${l.length > 6 ? ` and ${l.length - 6} more` : ''}.</p>` : ''}<p>This frees up to ${bytes(l.reduce((n, x) => n + x.size, 0))}. The files are deleted for good, also from the downloads.${data.sites.some((s) => s.app === 'seerr') ? ' You can ask for them again in Seerr.' : ''}</p>${room.watch && fresh ? `<p class="warn">${l.length === 1 ? 'Nobody has watched it yet.' : fresh === l.length ? 'Nobody has watched these yet.' : `${fresh} of them ${fresh === 1 ? 'is' : 'are'} not watched yet.`}</p>` : ''}`, 'Delete for good', async (v) => {
    await api('space', 'POST', { password: v.password, items: l.map(({ kind, name }) => ({ kind, name })) }); room.was = true; await refresh();
  });
});

// ---------- Names ----------
async function drawNames(p) {
  p.innerHTML = title('Names', 'At home you can open the server and its apps by name, without a number and port.') + '<div id="nBody"></div>';
  let n; try { n = await api('names'); } catch (e) { $('#nBody', p).innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  if (part !== 'names') return;
  const end = n.web ? '' : ':', site = `http://${n.host}.local${n.web ? '' : ':' + location.port}`, apps = data.sites.filter((s) => s.app && s.web);
  $('#nBody', p).innerHTML = `<div class="box pad">
    ${n.error ? `<div class="note bad"><div><b>The names do not work yet</b><p>${esc(n.error)}</p></div></div>` : ''}
    <label class="tick"><input type="checkbox" id="nOn"${n.on ? ' checked' : ''}><span>Use names on the home network</span></label>
    ${n.on ? `<p>EasyServer: <a href="${esc(site)}">${esc(site.slice(7))}</a></p>${apps.length ? `<table><thead><tr><th>App</th><th>Name</th></tr></thead><tbody>${apps.map((s) => { const at = `${s.app}-${n.host}.local${end ? end + s.port : ''}`; return `<tr><td>${esc(s.name)}</td><td><a href="${esc(`${s.web}://${at}${s.path}`)}" target="_blank" rel="noopener">${esc(at)}</a></td></tr>`; }).join('')}</tbody></table>` : ''}
    ${n.web ? '' : '<p class="hint">Another program on this server uses the normal web port (80), so the names need a port behind them.</p>'}
    <p class="hint">When you open EasyServer by its name, the app buttons use names too. Names work at home, on Windows, Mac, iPhone and newer Android phones. Through Tailscale, and on devices that do not know such names, use the number as before.</p>` : ''}
    <p class="error" role="alert"></p></div>`;
  $('#nOn', p).onchange = async (e) => { const x = e.target; x.disabled = true; try { await api('names', 'POST', { on: x.checked }); await refresh(); drawNames(p); } catch (y) { x.disabled = false; x.checked = !x.checked; $('.error', p).textContent = y.message; } };
}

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
  $('#bBody', p).insertAdjacentHTML('beforeend', `<div class="box pad"><h2>Move to another server</h2><p>Takes your apps, their files, the settings of this site and your password along. Install EasyServer on the new server, and run this on this one:</p><pre>sudo easyserver move NAME@ADDRESS</pre><p class="hint">NAME and ADDRESS are what you use to sign in to the new server, such as anna@192.168.1.30. Or make one file to keep: <code>sudo easyserver export</code>. On another server, <code>sudo easyserver import FILE</code> puts it back.</p></div>`);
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
