'use strict';
// EasyServer: the website of a home server. No dependencies.
// This part has no rights on the server. It reads numbers from the agent and keeps its own settings.
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.ES_PORT || 8800);
const BIND = process.env.ES_BIND || '0.0.0.0'; // IPv4 only: home routers do not hide IPv6 devices from the internet
const DATA = process.env.ES_DATA || '/data';
const SOCKET = process.env.AGENT_SOCKET || '/run/easyserver/agent.sock';
const ENGINE = process.env.ENGINE_SOCKET || '/run/easyserver/engine.sock';
const LIST = JSON.parse(fs.readFileSync(process.env.CATALOG || path.join(__dirname, '../engine/catalog/list.json'), 'utf8'));
const inList = new Map(LIST.apps.map((a) => [a.id, a]));
const partsOf = (a) => a.parts || [a.id];
const VERSION = process.env.ES_VERSION || 'dev';
const PUBLIC = path.join(__dirname, 'public');
const CONFIG = path.join(DATA, 'config.json');
const AUTH = path.join(DATA, 'auth.json');
const CODE = path.join(DATA, 'setup-code');
const SESSION_DAYS = 30;
const OWN = /^easyserver(-|$)/;

const readJson = (f, or) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return or; throw e; } };
const save = (file, obj) => {
  fs.writeFileSync(file + '.tmp', JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
};
let auth = readJson(AUTH, null);
const config = { name: '', timezone: '', storage: '', links: [], hidden: [], ...readJson(CONFIG, {}) };
const icons = require('./icons.js')(DATA);

class Bad extends Error { constructor(m, code = 400) { super(m); this.code = code; } }
const text = (v, label, max, required) => {
  const s = String(v ?? '').trim();
  if (required && !s) throw new Bad(`${label} is missing.`);
  if (s.length > max) throw new Bad(`${label} is too long.`);
  return s;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Who may visit ----------
// Home networks, Tailscale and this machine itself. Everybody else is refused, also when
// somebody opens the port in the router by mistake.
const isHome = (raw) => {
  const ip = String(raw || '').replace(/^::ffff:/, '');
  if (ip === '::1') return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return /^(f[cd]|fe[89ab])/i.test(ip) && net.isIPv6(ip);
};
// A public web name that points here is a tunnel, a proxy, or a trick by another website.
const HOSTNAME = os.hostname().toLowerCase();
const goodHost = (h) => {
  let name;
  try { name = new URL('http://' + h).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return false; }
  if (net.isIP(name)) return isHome(name);
  return !name.includes('.') || name === HOSTNAME || /\.(local|lan|home|internal|localdomain|localhost|fritz\.box|home\.arpa|ts\.net)$/.test(name);
};
const isTail = (raw) => { const [a, b] = String(raw || '').replace(/^::ffff:/, '').split('.').map(Number); return a === 100 && b >= 64 && b <= 127; };
const isSelf = (raw) => /^(::1$|(::ffff:)?127\.)/.test(String(raw || ''));
// The engine makes this file when the owner locks the server. `sudo easyserver unlock` takes it away.
const LOCK = process.env.LOCK_FILE || path.join(path.dirname(SOCKET), 'locked');
const locked = () => fs.existsSync(LOCK);
function refused(req) {
  if (!isHome(req.socket.remoteAddress)) return true;
  if (!goodHost(req.headers.host || '')) return true;
  const via = [req.headers['x-forwarded-for'], req.headers['cf-connecting-ip'], req.headers['x-real-ip']].filter(Boolean).join(',').split(',').map((x) => x.trim()).filter(Boolean);
  return via.some((ip) => !isHome(ip));
}

// ---------- Numbers from the agent ----------
const live = { online: null, stats: null, history: [], busy: false };
let lastViewer = 0;
const watched = () => Date.now() - lastViewer < 15000;

const askAgent = () => new Promise((ok, no) => {
  const req = http.get({ socketPath: SOCKET, path: watched() ? '/stats?live' : '/stats', timeout: 4000 }, (res) => {
    let b = '';
    res.setEncoding('utf8');
    res.on('data', (d) => { b += d; if (b.length > 5e6) req.destroy(new Error('Reply too large')); });
    res.on('error', no);
    res.on('end', () => { try { if (res.statusCode !== 200) throw new Error('Agent answered ' + res.statusCode); ok(JSON.parse(b)); } catch (e) { no(e); } });
  });
  req.on('timeout', () => req.destroy(new Error('No answer')));
  req.on('error', no);
});
async function poll() {
  if (live.busy) return;
  live.busy = true;
  try {
    const s = await askAgent();
    const g = (s.gpus || [])[0];
    live.online = true; live.stats = s;
    live.history.push({ cpu: s.cpu.pct, mem: s.mem.total ? 100 * s.mem.used / s.mem.total : 0, gpu: g ? g.pct : null, rx: s.net.rx, tx: s.net.tx });
    if (live.history.length > 90) live.history.shift();
  } catch (e) {
    if (live.online !== false) console.error('agent:', e.message);
    live.online = false; live.history = [];
  } finally { live.busy = false; }
}
(async () => {
  for (;;) {
    const start = Date.now();
    poll();
    do await sleep(500); while (Date.now() - start < (watched() ? 2000 : 30000));
  }
})();

// ---------- The engine, which installs apps ----------
const askEngine = (url, body) => new Promise((ok, no) => {
  const req = http.request({ socketPath: ENGINE, path: url, method: 'POST', timeout: 60000 }, (res) => {
    let b = '';
    res.setEncoding('utf8');
    res.on('data', (d) => { b += d; });
    res.on('error', no);
    res.on('end', () => { try { const j = JSON.parse(b); if (res.statusCode === 200) ok(j); else no(new Bad(j.error || 'The engine did not answer.')); } catch (e) { no(e); } });
  });
  req.on('timeout', () => req.destroy(new Error('No answer')));
  req.on('error', () => no(new Bad('The part that installs apps does not answer. Try: sudo easyserver restart', 503)));
  req.end(JSON.stringify(body || {}));
});
// ---------- New versions ----------
// Once in a while the site asks GitHub which version is the newest. Nothing about this server is sent.
const SOURCE = process.env.ES_SOURCE || '';
const fresh = { version: '', notes: [], at: 0, failed: false };
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
async function lookForUpdate() {
  if (!SOURCE || SOURCE.includes('/OWNER/')) return;
  fresh.at = Date.now();
  try {
    const r = await fetch(SOURCE + '/latest/download/latest.json', { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('answer ' + r.status);
    const t = await r.text(); if (t.length > 20000) throw new Error('too long');
    const j = JSON.parse(t);
    if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(j.version)) throw new Error('no version');
    Object.assign(fresh, { version: j.version, notes: (Array.isArray(j.notes) ? j.notes : []).slice(0, 12).map((n) => String(n).slice(0, 300)), failed: false });
  } catch (e) { fresh.failed = true; console.error('update check:', e.message); }
}
setTimeout(lookForUpdate, 10000); setInterval(lookForUpdate, 12 * 3600e3);
const LAST = process.env.UPDATE_FILE || path.join(path.dirname(SOCKET), 'update.json');
function update() {
  let run = null; try { run = JSON.parse(fs.readFileSync(LAST, 'utf8')); } catch { /* no update going on */ }
  if (run && run.state === 'working' && Date.now() / 1000 - run.at > 1200) run = { ...run, state: 'failed', text: 'It took too long. Run this on the server: sudo easyserver update' };
  const has = !!fresh.version && /^\d+\.\d+\.\d+$/.test(VERSION) && newer(fresh.version, VERSION);
  return { available: has ? fresh.version : '', notes: has ? fresh.notes : [], known: !!fresh.version, failed: fresh.failed, run };
}
const engine = { online: null, apps: [], jobs: [], kept: [], safe: null, backup: null, health: null, at: 0 };
async function pollEngine() {
  if (Date.now() - engine.at < 1000) return;
  engine.at = Date.now();
  try {
    const s = await askEngine('/status');
    // Another app may get this port later, so its icon must not stay.
    for (const a of engine.apps) if (!s.apps.some((x) => x.id === a.id)) { const k = '127.0.0.1:' + a.port; icons.forget(k); checks.delete(k); }
    Object.assign(engine, s, { online: true });
  } catch (e) { if (engine.online !== false) console.error('engine:', e.message); engine.online = false; }
}
const containerOf = (name) => ((live.stats && live.stats.containers) || []).find((c) => c.name === name);
function appState(id) {
  const all = partsOf(inList.get(id)).map(containerOf);
  if (!live.stats) return null;
  return all.every((c) => c && c.state === 'running') ? 'on' : all.some((c) => c && /running|restarting/.test(c.state)) ? 'partly' : 'off';
}

// ---------- Which sites answer ----------
const checks = new Map(); // "host:port" -> { up, web, triedAt }
const tcp = (host, port) => new Promise((r) => {
  const c = net.connect({ host, port, timeout: 3000 });
  c.on('connect', () => { c.destroy(); r(true); });
  c.on('timeout', () => { c.destroy(); r(false); });
  c.on('error', () => r(false));
});
const FAST = Number(process.env.TEST_SPEED || 1); // tests only
const speaks = (mod, host, port, ms = 4000) => new Promise((r) => {
  const q = mod.get({ host, port, path: '/', timeout: ms, rejectUnauthorized: false }, (res) => {
    let b = '';
    res.on('data', (d) => { if (b.length < 2000) b += d; });
    res.on('error', () => r(false));
    res.on('end', () => r(!(mod === http && res.statusCode === 400 && /https|tls|ssl/i.test(b))));
    setTimeout(() => { r(true); q.destroy(); }, 4000).unref();
  });
  q.on('timeout', () => q.destroy(new Error('timeout')));
  q.on('error', () => r(false));
});
async function check(host, port) {
  const key = host + ':' + port;
  const c = checks.get(key) || { up: null, web: null, triedAt: 0 };
  checks.set(key, c);
  let up = await tcp(host, port);
  // Docker opens the port also when the app behind it hangs, so now and then ask for a real answer.
  if (up && c.web && (c.up === false || Date.now() - (c.heardAt || 0) > 60000 / FAST)) { up = await speaks(c.web === 'https' ? https : http, host, port, 12000 / FAST); if (up) c.heardAt = Date.now(); }
  c.up = up;
  if (c.up && !c.web && Date.now() - c.triedAt > 300000) {
    c.triedAt = Date.now();
    if (await speaks(http, host, port)) c.web = 'http';
    else if (await speaks(https, host, port)) c.web = 'https';
  }
  if (c.up && c.web) icons.want(key, `${c.web}://${host}:${port}/`);
}
const target = (url) => { const u = new URL(url); return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80), web: u.protocol.slice(0, -1), path: u.pathname + u.search }; };
// "here" is this server. It keeps working when the server gets another address.
const spot = (l) => { const t = target(l.url); return { ...t, here: t.host === 'here', host: t.host === 'here' ? '127.0.0.1' : t.host }; };
const ports = () => ((live.stats && live.stats.containers) || []).filter((c) => c.state === 'running' && !OWN.test(c.name))
  .flatMap((c) => c.ports.filter((p) => p.type === 'tcp' && !p.local).map((p) => ({ container: c.name, port: p.public })));
(async () => {
  for (;;) {
    await pollEngine();
    const jobs = new Map();
    for (const p of ports()) jobs.set('127.0.0.1:' + p.port, ['127.0.0.1', p.port]);
    for (const a of engine.apps) if (inList.get(a.id).web !== false) jobs.set('127.0.0.1:' + a.port, ['127.0.0.1', a.port]);
    for (const l of config.links) { const t = spot(l); jobs.set(t.host + ':' + t.port, [t.host, t.port]); }
    await Promise.all([...jobs.values()].map((j) => check(...j).catch(() => {})));
    const start = Date.now();
    do await sleep(500); while (Date.now() - start < (watched() ? 5000 : 120000));
  }
})();

const nice = (n) => n.replace(/[-_.]+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());
function sites() {
  const out = config.links.map((l) => {
    const t = spot(l), key = t.host + ':' + t.port, c = checks.get(key) || {};
    return { id: l.id, name: l.name, port: t.port, web: t.web, path: t.path, host: t.here ? null : t.host, up: c.up ?? null, icon: icons.version(key) && key, v: icons.version(key), manual: true };
  });
  const have = new Set(out.filter((x) => !x.host).map((x) => x.port)), ours = new Set();
  for (const a of engine.apps) {
    const app = inList.get(a.id), key = '127.0.0.1:' + a.port, c = checks.get(key) || {}, state = appState(a.id);
    partsOf(app).forEach((p) => ours.add(p)); have.add(a.port);
    out.push({ id: 'app-' + a.id, app: a.id, name: app.name, port: a.port, web: app.web === false ? null : c.web || 'http', path: app.path || '/', host: null, state, up: app.web === false ? state === 'on' : c.up ?? null, folder: a.folder, media: a.media, edited: a.edited, icon: icons.version(key) && key, v: icons.version(key) });
  }
  for (const p of ports()) {
    const key = '127.0.0.1:' + p.port, c = checks.get(key);
    if (!c || !c.web || ours.has(p.container) || have.has(p.port) || config.hidden.includes(p.port)) continue;
    have.add(p.port);
    out.push({ id: 'port-' + p.port, name: nice(p.container), container: p.container, port: p.port, web: c.web, path: '/', host: null, up: c.up, icon: icons.version(key) && key, v: icons.version(key) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- Alerts, now playing and downloads ----------
const keep = () => save(CONFIG, config);
const alerts = require('./alerts.js')({
  DATA, config, keep, Bad, SPEED: Number(process.env.TEST_SPEED || 1),
  state: () => {
    const u = update(), all = !!u.run && u.run.state === 'working';
    const sure = live.online && engine.online && !all;
    return { stats: live.online ? live.stats : null, sites: sure ? sites() : [], apps: engine.apps, safe: engine.safe, backup: engine.online ? engine.backup : null, health: engine.online ? engine.health : null, version: u.available, working: [...engine.jobs.filter((j) => /waiting|working/.test(j.state)).map((j) => j.id), ...(engine.backup && engine.backup.now ? [engine.backup.now] : [])] };
  },
});
const now = require('./now.js')({ config, keep, Bad, portOf: (id) => (engine.apps.find((a) => a.id === id) || {}).port });

// ---------- Where apps keep their files ----------
const MIN = 8e9; // smaller disks are start-up partitions and USB sticks
const disks = () => ((live.stats && live.stats.disks) || []).filter((d) => d.total >= MIN && !d.readOnly && !/^(vfat|exfat|iso9660|ntfs3?|fuseblk)$/.test(d.type))
  .map((d) => ({ folder: d.mount === '/' ? '/srv/easyserver' : d.mount.replace(/\/$/, '') + '/easyserver', mount: d.mount, total: d.total, free: d.total - d.used }));
function settings(b) {
  const out = { name: text(b.name, 'The name', 40, true), timezone: text(b.timezone, 'The time zone', 60, true), storage: text(b.storage, 'The disk', 300, true) };
  try { new Intl.DateTimeFormat('en', { timeZone: out.timezone }); } catch { throw new Bad('That time zone does not exist.'); }
  const ok = disks().map((d) => d.folder);
  if (out.storage !== config.storage && out.storage !== '/srv/easyserver' && !ok.includes(out.storage)) throw new Bad('That disk is not there any more. Choose another one.');
  return out;
}

// ---------- Sign in ----------
const COOKIE = 'easyserver';
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
const sign = (x) => crypto.createHmac('sha256', auth.secret).update(x).digest('hex');
const loggedIn = (req) => {
  const m = new RegExp('(?:^|; )' + COOKIE + '=(\\d+)\\.([0-9a-f]{64})').exec(req.headers.cookie || '');
  return !!m && !!auth && Number(m[1]) > Date.now() && same(m[2], sign(m[1]));
};
const session = () => { const exp = String(Date.now() + SESSION_DAYS * 864e5); return { 'Set-Cookie': `${COOKIE}=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}` }; };
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, (e, h) => (e ? no(e) : ok(h.toString('hex')))));

// Five wrong tries, then a minute of waiting, for each device and each kind of secret.
const fails = new Map();
function attempt(req, kind) {
  const key = kind + req.socket.remoteAddress;
  const f = fails.get(key) || { n: 0, until: 0 };
  if (f.until > Date.now()) throw new Bad(`Too many tries. Wait ${Math.ceil((f.until - Date.now()) / 1000)} seconds and try again.`, 429);
  f.n += 1; // counted first, so many tries at once cannot slip past
  if (f.n % 5 === 0) { f.until = Date.now() + 60000; alerts.event('access', 'password', `Somebody typed a wrong ${kind === 'code' ? 'code' : 'password'} five times, from ${String(req.socket.remoteAddress).replace('::ffff:', '')}. Was that you?`); }
  if (fails.size > 1000) fails.clear();
  fails.set(key, f);
  return () => fails.delete(key);
}
async function setPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) throw new Bad('Use at least 10 characters. Three or four random words work well.');
  if (pw.length > 200) throw new Bad('That password is too long.');
  const salt = crypto.randomBytes(16).toString('hex');
  // A new secret signs out every device.
  const next = { salt, hash: await scrypt(pw, salt), secret: crypto.randomBytes(32).toString('hex') };
  save(AUTH, next); auth = next;
}
async function checkPassword(req, pw, kind) {
  if (!auth) throw new Bad('Set up this server first.', 409);
  const good = attempt(req, kind);
  if (!same(await scrypt(String(pw || '').slice(0, 1000), auth.salt), auth.hash)) throw new Bad('That password is not right.', 403);
  good();
}
// The installer and `easyserver password` write a code that only somebody with access to the server can see.
const code = () => { try { return fs.readFileSync(CODE, 'utf8').trim(); } catch { return ''; } };
const plain = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function checkCode(req, given) {
  const want = plain(code());
  if (want.length < 8) throw new Bad('There is no code waiting. Run "sudo easyserver password" on the server to get one.', 409);
  const good = attempt(req, 'code');
  if (!same(plain(given), want)) throw new Bad('That code is not right. Check it on the server.', 403);
  good();
}

// ---------- The site's own questions ----------
// Docker and virtual machines make extra networks that visitors cannot use.
const lan = () => Object.entries(os.networkInterfaces()).filter(([n]) => !/^(docker|br-|veth|virbr|vEthernet|VMware)/.test(n)).flatMap(([, a]) => a).filter((a) => a.family === 'IPv4' && !a.internal && isHome(a.address)).map((a) => a.address);
let finishing = false;
const open = { // no sign-in needed
  'GET hello': async (req) => ({ app: 'EasyServer', version: VERSION, setup: !auth, code: !!code(), signedIn: loggedIn(req), name: loggedIn(req) ? config.name : '' }),
  'POST login': async (req, b, head) => { await checkPassword(req, b.password, 'pw'); head(session()); return { ok: true }; },
  'POST code': async (req, b) => {
    checkCode(req, b.code);
    if (auth) return { reset: true };
    if (!disks().length) await poll(); // right after the start, the disks may not be known yet
    return { reset: false, host: live.stats ? live.stats.host : os.hostname(), timezone: live.stats ? live.stats.timezone : '', disks: disks() };
  },
  'POST finish': async (req, b, head) => {
    checkCode(req, b.code);
    if (finishing) throw new Bad('Somebody is already finishing this.', 409);
    finishing = true;
    try {
      if (!auth) { const s = settings(b); await setPassword(b.password); Object.assign(config, s); save(CONFIG, config); } else await setPassword(b.password);
      fs.rmSync(CODE, { force: true }); // a code works once
    } finally { finishing = false; }
    head(session());
    return { ok: true };
  },
};
const closed = {
  'GET state': async () => {
    const wake = !watched();
    lastViewer = Date.now();
    await Promise.all([wake ? poll() : null, pollEngine()]);
    return { now: now.view(), alerts: alerts.brief(), backup: engine.backup, update: update(), safe: { ...engine.safe, locked: locked() }, names: engine.names || null, engine: engine.online, jobs: engine.jobs, later: config.later || [], appsAt: engine.apps.length ? Math.min(...engine.apps.map((a) => a.at || Date.now())) : 0, kept: engine.kept, name: config.name, timezone: config.timezone, storage: config.storage, version: VERSION, online: live.online, stats: live.online ? live.stats : null, history: live.history, sites: sites(), disks: disks(), addresses: lan(), hidden: config.hidden.length };
  },
  'GET catalog': async () => ({ ...LIST, apps: LIST.apps.map(({ id, name, group, what, mem, down, agree }) => ({ id, name, group, what, mem, down, agree })) }),
  'POST install': async (req, b) => {
    if (config.storage !== '/srv/easyserver' && !disks().some((d) => d.folder === config.storage)) throw new Bad('The disk for app files is not connected. Check it, or choose another one in Settings.');
    await checkPassword(req, b.password, 'pw');
    const r = await askEngine('/install', { ids: b.ids, agree: b.agree, files: config.storage, timezone: config.timezone });
    engine.at = 0; return r;
  },
  'POST app': async (req, b, head, id) => {
    if (b.action === 'remove') await checkPassword(req, b.password, 'pw');
    const r = await askEngine('/do', { id, action: b.action, wipe: b.wipe === true });
    engine.at = 0; return r;
  },
  'POST open': async (req, b, head, id) => { await checkPassword(req, b.password, 'pw'); return askEngine('/open', { id }); },
  'POST check': async (req, b, head, id) => { await checkPassword(req, b.password, 'pw'); return askEngine('/check', { id, yml: b.yml, env: b.env }); },
  'POST edit': async (req, b, head, id) => {
    await checkPassword(req, b.password, 'pw');
    const r = await askEngine('/edit', { id, yml: b.yml, env: b.env, base: b.base });
    engine.at = 0; return r;
  },
  'GET secure': async (req) => ({ ...(await askEngine('/secure')), here: isTail(req.socket.remoteAddress), port: PORT }),
  'POST secure': async (req, b) => {
    await checkPassword(req, b.password, 'pw');
    // Only somebody who already comes in through Tailscale can lock, so nobody shuts themself out.
    if (b.action === 'lock' && !isTail(req.socket.remoteAddress)) throw new Bad('Open this page through Tailscale first. Then you know that it works before the other way closes.');
    const r = await askEngine('/secure-do', { action: b.action, open: b.open });
    engine.at = 0; return r;
  },
  'POST update': async (req, b) => {
    if (b.action === 'look') { if (Date.now() - fresh.at > 5000) await lookForUpdate(); return update(); }
    if (b.action === 'seen') return askEngine('/update-seen');
    await checkPassword(req, b.password, 'pw');
    if (!update().available) throw new Bad('This is already the newest version.');
    return askEngine('/update');
  },
  'GET alerts': async () => alerts.view(),
  'POST alerts': async (req, b) => { await alerts.set(b); return { ok: true }; },
  'POST connect': async (req, b) => { await now.add(b, async () => (await askEngine('/plex-key')).key); return { ok: true }; },
  'DELETE connect': async (req, b, head, id) => { now.remove(id); return { ok: true }; },
  'GET backup': async () => askEngine('/backup'),
  'POST backup': async (req, b) => {
    const folder = (d) => d.folder.replace(/easyserver$/, 'easyserver-backup');
    if (b.action === 'set') {
      if (!disks().some((d) => folder(d) === b.folder)) throw new Bad('That disk is not there any more. Choose another one.');
      await askEngine('/backup-set', { on: b.on === true, folder: b.folder, hour: b.hour, keep: b.keep, timezone: config.timezone });
    } else if (b.action === 'run') await askEngine('/backup-run');
    else if (b.action === 'restore') { await checkPassword(req, b.password, 'pw'); await askEngine('/restore', { id: b.id, copy: b.copy, files: config.storage }); } else throw new Bad('Bad request.');
    engine.at = 0; return { ok: true };
  },
  'GET space': async () => askEngine('/space'),
  'POST space': async (req, b) => { await checkPassword(req, b.password, 'pw'); if (!Array.isArray(b.items)) throw new Bad('Choose what to delete.'); const r = await askEngine('/space', { items: b.items }); engine.at = 0; return r; },
  'POST updates': async () => { const r = await askEngine('/update-all'); engine.at = 0; return r; },
  'POST later': async (req, b) => { if (!['apps', 'lock', 'backup', 'alerts'].includes(b.what)) throw new Bad('Bad request.'); config.later = [...new Set([...(config.later || []), b.what])]; save(CONFIG, config); return { ok: true }; },
  'GET names': async () => askEngine('/names'),
  'POST names': async (req, b) => { await askEngine('/names-set', { on: b.on === true }); await pollEngine(); return { ok: true }; },
  'GET media': async () => askEngine('/media'),
  'POST media': async (req, b) => { if (b.action === 'vpn') await checkPassword(req, b.password, 'pw'); const r = b.action && b.action !== 'connect' ? await askEngine('/media', { action: b.action, code: b.code, languages: b.languages, what: b.what, on: b.on, vpn: b.vpn, quality: b.quality }) : await askEngine('/connect'); engine.at = 0; return r; },
  'POST restart': async (req, b) => { await checkPassword(req, b.password, 'pw'); return askEngine('/restart'); },
  'GET first': async (req, b, head, id) => askEngine('/first', { id }),
  'DELETE job': async (req, b, head, id) => { engine.at = 0; return askEngine('/dismiss', { id }); },
  'PUT settings': async (req, b) => { Object.assign(config, settings(b)); save(CONFIG, config); return { ok: true }; },
  'POST password': async (req, b, head) => { await checkPassword(req, b.old, 'pw'); await setPassword(b.password); head(session()); return { ok: true }; },
  'POST links': async (req, b) => {
    const name = text(b.name, 'The name', 40, true);
    let raw = text(b.url, 'The address', 500, true);
    if (/^:?\d{1,5}$/.test(raw)) raw = 'http://here:' + raw.replace(':', '');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = 'http://' + raw;
    let u;
    try { u = new URL(raw); } catch { throw new Bad('That address does not work. Example: 32400, or http://192.168.1.20:8080'); }
    if (!/^https?:$/.test(u.protocol)) throw new Bad('The address must start with http:// or https://.');
    if (u.username || u.password) throw new Bad('Leave the name and password out of the address.');
    if ([...lan(), 'localhost', '127.0.0.1'].includes(u.hostname)) u.hostname = 'here';
    config.links.push({ id: crypto.randomBytes(6).toString('hex'), name, url: u.href }); save(CONFIG, config);
    return { ok: true };
  },
  'DELETE links': async (req, b, head, id) => {
    const p = /^port-(\d+)$/.exec(id || '');
    if (p) config.hidden = [...new Set([...config.hidden, Number(p[1])])];
    else if (config.links.some((l) => l.id === id)) config.links = config.links.filter((l) => l.id !== id);
    else throw new Bad('That link is already gone.', 404);
    save(CONFIG, config);
    return { ok: true };
  },
  'DELETE hidden': async () => { config.hidden = []; save(CONFIG, config); return { ok: true }; },
};

// ---------- HTTP ----------
const FILES = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'], '/look.js': ['look.js', 'text/javascript; charset=utf-8'], '/settings.js': ['settings.js', 'text/javascript; charset=utf-8'], '/rings.svg': ['rings.svg', 'image/svg+xml'], '/icon.svg': ['icon.svg', 'image/svg+xml'] };
const HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const server = http.createServer((req, res) => {
  const extra = {};
  const send = (status, obj) => {
    if (res.headersSent) return;
    res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra });
    res.end(JSON.stringify(obj));
  };
  if (refused(req)) {
    res.writeHead(403, { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('This EasyServer only opens from its own home network.\nUse the address that starts with http:// and the number of the server, such as http://192.168.1.20:' + PORT + '\n');
  }
  if (locked() && !isTail(req.socket.remoteAddress) && !isSelf(req.socket.remoteAddress)) {
    res.writeHead(403, { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end('This EasyServer is locked. It only opens through Tailscale.\n\n1. Switch on Tailscale on this device.\n2. Open the Tailscale address of the server. It starts with http://100.\n\nNo way in? Run this on the server: sudo easyserver unlock\n');
  }
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return send(400, { error: 'Bad address' }); }
  if (!url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET' || !Object.hasOwn(FILES, url.pathname)) return send(404, { error: 'Not found' });
    return fs.readFile(path.join(PUBLIC, FILES[url.pathname][0]), (e, body) => {
      if (e) return send(404, { error: 'Not found' });
      res.writeHead(200, { ...HEADERS, 'Content-Type': FILES[url.pathname][1], 'Cache-Control': 'no-cache' });
      res.end(body);
    });
  }
  // Other websites cannot set this header, so they cannot act with your sign-in.
  if (req.method !== 'GET' && req.headers['x-easyserver'] !== '1') return send(403, { error: 'Not allowed' });
  const [, , kind, id] = url.pathname.split('/');
  const name = req.method + ' ' + kind;
  const job = Object.hasOwn(open, name) ? open[name] : null;
  if (!job && !loggedIn(req)) return send(401, { error: 'Please sign in.' });
  if (name === 'POST logout') { extra['Set-Cookie'] = `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`; return send(200, { ok: true }); }
  if (name === 'GET icon') {
    const i = icons.read(url.searchParams.get('site') || '');
    if (!i) return send(404, { error: 'Not found' });
    // An icon is only ever a picture, also when somebody opens it as a page.
    res.writeHead(200, { ...HEADERS, 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Content-Type': i.type, 'Cache-Control': 'private, max-age=604800' });
    return res.end(i.body);
  }
  const run = job || (Object.hasOwn(closed, name) ? closed[name] : null);
  if (!run) return send(404, { error: 'Not found' });
  let b = '';
  req.setEncoding('utf8');
  req.on('data', (d) => { b += d; if (b.length > (job ? 20000 : 300000)) req.destroy(); });
  req.on('end', async () => {
    try {
      const body = b ? JSON.parse(b) : {};
      if (!body || typeof body !== 'object') throw new Bad('Bad request.');
      send(200, await run(req, body, (h) => Object.assign(extra, h), id));
    } catch (e) {
      if (e instanceof Bad) return send(e.code, { error: e.message });
      if (e instanceof SyntaxError) return send(400, { error: 'Bad request.' });
      console.error(e); send(500, { error: 'Something went wrong on the server.' });
    }
  });
});
server.requestTimeout = 30000;
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already used by something else.` : e.message); process.exit(1); });
server.listen(PORT, BIND, () => console.log(`EasyServer ${VERSION} is listening on port ${PORT}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { try { alerts.stop(); } finally { process.exit(0); } });
