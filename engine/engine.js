'use strict';
// EasyServer engine: installs, updates and removes apps from the list. No dependencies.
// It opens no network port. Only the site can reach it, through a socket file. It installs apps from
// its own list, and runs a setup that the owner has edited. The site asks for the password before both.
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SOCKET = process.env.ENGINE_SOCKET || '/run/easyserver/engine.sock';
const APPS = process.env.APPS_DIR || '/opt/easyserver/apps'; // the same path inside and outside
const HOST = process.env.HOST_ROOT || '/host';
const DOCKER = (process.env.DOCKER_BIN || 'docker').split('|');
const UID = Number(process.env.ES_UID || 1000), GID = Number(process.env.ES_GID || 1000);
const OWN_PORT = Number(process.env.ES_PORT || 8800);
const SPEED = Number(process.env.TEST_SPEED || 1); // tests only
const NETWORK = 'easyserver-apps';
const LIST = JSON.parse(fs.readFileSync(path.join(__dirname, 'catalog', 'list.json'), 'utf8'));
const byId = new Map(LIST.apps.map((a) => [a.id, a]));
const parts = (a) => [...(a.parts || [a.id]), ...(vpnFor(a.id) ? [a.id + '-vpn'] : [])];
// An app that goes through a VPN has a second setup file, with the VPN in it. Its values say which one it is.
const vpnFor = (id) => fs.existsSync(path.join(__dirname, 'catalog', id + '.vpn.yml')) && !!envOf(id).VPN_KIND;
const KEPT = path.join(APPS, '.kept'); // passwords of removed apps whose files stayed
fs.mkdirSync(KEPT, { recursive: true, mode: 0o700 });

class Say extends Error {} // a message meant for the user
const sleep = (ms) => new Promise((r) => setTimeout(r, ms / SPEED));
const dirOf = (id) => path.join(APPS, id);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const save = (f, o) => { fs.writeFileSync(f + '.tmp', JSON.stringify(o, null, 2), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };
const info = (id) => readJson(path.join(dirOf(id), 'easyserver.json'));
const setInfo = (id, o) => save(path.join(dirOf(id), 'easyserver.json'), o);
const installed = () => LIST.apps.map((a) => a.id).filter((id) => info(id));
const onHost = (p) => path.join(HOST, p);
const goodFiles = (f) => typeof f === 'string' && /^\/[\w .\-/]*easyserver$/.test(f) && !f.split('/').includes('..');

function docker(args, minutes = 5, both = false) {
  return new Promise((ok, no) => {
    const p = spawn(DOCKER[0], [...DOCKER.slice(1), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out = (out + d).slice(-200000); });
    p.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
    const t = setTimeout(() => { p.kill(); no(new Say('It took too long, so it was stopped.')); }, minutes * 60000);
    p.on('error', (e) => { clearTimeout(t); no(e); });
    p.on('close', (c) => { clearTimeout(t); if (c === 0) ok(both ? { out, err } : out + (args[0] === 'logs' ? err : '')); else no(new Error(err || out || 'Docker stopped with ' + c)); });
  });
}
const compose = (id, args, minutes, both) => docker(['compose', '--project-directory', dirOf(id), '-p', 'es-' + id, ...args], minutes, both);

// Docker's words, in plain words.
function plain(e) {
  if (e instanceof Say) return e.message;
  const m = String(e.message);
  if (/no space left/i.test(m)) return 'The system disk is full.';
  if (/dependency failed to start: container \S+-vpn/.test(m)) return 'The VPN does not connect, so this app stays off. Look at the VPN step under Settings, Media server.';
  if (/toomanyrequests|rate limit/i.test(m)) return 'The download site asks to wait, because this address downloaded a lot. Try again in an hour.';
  if (/no such host|i\/o timeout|network is unreachable|connection refused|TLS handshake|temporary failure/i.test(m)) return 'The download failed. Check that the server has internet, then try again.';
  const image = /failed to resolve reference "(?:docker\.io\/)?([^"]+)"[^]*not found/i.exec(m);
  if (image) return `The image ${image[1]} does not exist. Its name or version is wrong, or the makers have moved it.`;
  if (/invalid restart policy/i.test(m)) return 'After "restart:" Docker only knows no, always, on-failure and unless-stopped.';
  if (/manifest unknown|not found: manifest|pull access denied/i.test(m)) return 'The makers have moved or removed this app. It needs an update of EasyServer.';
  if (/port is already allocated|address already in use/i.test(m)) { const p = /:(\d+)(?:\/\w+)?[^:\d]*(?:failed|: bind|already|$)/i.exec(m); return `Port ${p ? p[1] : 'number'} is already used by something else on this server.`; }
  console.error(m);
  return 'Docker gave an error: ' + m.trim().split('\n').pop().slice(0, 200);
}

// ---------- Ports and address ----------
function lanAddress() {
  if (process.env.LAN_IP) return process.env.LAN_IP;
  let dev = '';
  try { dev = (fs.readFileSync('/proc/net/route', 'utf8').split('\n').map((l) => l.split('\t')).find((f) => f[1] === '00000000') || [''])[0]; } catch { /* not Linux */ }
  const a = (os.networkInterfaces()[dev] || []).find((x) => x.family === 'IPv4');
  if (!a) throw new Say('The home network address of this server could not be found.');
  return a.address;
}
const canListen = (port) => new Promise((r) => {
  const s = net.createServer();
  s.on('error', (e) => r(e.code === 'EACCES' ? null : false));
  s.listen({ port, host: '0.0.0.0', exclusive: true }, () => s.close(() => r(true)));
});
const answers = (host, port) => new Promise((r) => {
  const c = net.connect({ host, port, timeout: 2000 });
  c.on('connect', () => { c.destroy(); r(true); }); c.on('timeout', () => { c.destroy(); r(false); }); c.on('error', () => r(false));
});
async function free(port, taken) {
  if (port === OWN_PORT || taken.has(port)) return false;
  const l = await canListen(port);
  return l === null ? !(await answers(lanAddress(), port)) : l; // low ports may not be tried, so ask instead
}
async function choosePort(app, before, more = []) {
  // Apps that are switched off still own their port.
  const taken = new Set(installed().filter((i) => i !== app.id).flatMap((i) => [info(i).port, ...(byId.get(i).also || [])]).concat(more));
  for (const p of app.also || []) if (!(await free(p, taken))) throw new Say(`${app.name} needs port ${p}, but something else on this server uses it.`);
  if (app.fixed) { if (await free(app.port, taken)) return app.port; throw new Say(`${app.name} needs port ${app.port}, but something else on this server uses it.`); }
  const all = [before, ...Array.from({ length: 30 }, (_, i) => app.port + i)].filter(Boolean);
  for (const p of all) if (!LIST.apps.some((a) => a !== app && a.fixed && a.port === p) && await free(p, taken)) return p;
  throw new Say('No free port was found.');
}
const speaks = (port) => new Promise((r) => {
  const q = http.get({ host: '127.0.0.1', port, path: '/', timeout: 5000 }, (res) => { res.resume(); r(res.statusCode < 500); q.destroy(); });
  q.on('timeout', () => q.destroy(new Error('timeout'))); q.on('error', () => r(false));
});
// Docker itself opens the port at once, so for apps without a page ask the app's own health check.
const healthy = (app) => docker(['inspect', '-f', '{{.State.Health.Status}}', app.id]).then((s) => s.trim() === 'healthy', () => false);
async function waitFor(app, port) {
  const end = Date.now() + (app.wait || 150) * 1000 / SPEED;
  while (Date.now() < end) {
    if (await (app.web === false ? healthy(app) : speaks(port))) return;
    const s = await docker(['inspect', '-f', '{{.RestartCount}}', ...parts(app)]).catch(() => '');
    if (s.split('\n').some((n) => Number(n) >= 4)) throw Object.assign(new Say(`${app.name} is installed, but it keeps stopping. Look at: sudo docker logs ${app.id}`), { stopping: true });
    await sleep(2000);
  }
  throw Object.assign(new Say(`${app.name} is installed, but its page does not answer yet. A slow server can need more time. Look again in a few minutes.`), { slow: true });
}

// ---------- Folders ----------
function makeFolder(p, owner) {
  const full = onHost(p);
  if (fs.existsSync(full)) return;
  fs.mkdirSync(full, { recursive: true, mode: 0o755 });
  if (owner !== 'root' && process.platform !== 'win32') { fs.chmodSync(full, 0o2775); fs.chownSync(full, owner === 'user' ? UID : Number(owner), owner === 'user' ? GID : Number(owner)); }
}
// Puts a hidden file in a folder of the user that has nothing in it.
function notEmpty(p) {
  const full = onHost(p); if (!fs.existsSync(full) || fs.readdirSync(full).length) return;
  fs.writeFileSync(path.join(full, '.keep'), ''); if (process.platform !== 'win32') fs.chownSync(path.join(full, '.keep'), UID, GID);
}
const quote = (v) => `'${String(v).replace(/'/g, '')}'`;
const envOf = (id) => { const o = {}; try { for (const l of fs.readFileSync(path.join(dirOf(id), '.env'), 'utf8').split('\n')) { const m = /^(\w+)='?(.*?)'?$/.exec(l); if (m) o[m[1]] = m[2]; } } catch { /* none */ } return o; };
// Adds values to the .env file of an app, or changes them.
function addEnv(id, o) {
  const f = path.join(dirOf(id), '.env'); let t = fs.readFileSync(f, 'utf8');
  for (const [k, v] of Object.entries(o)) t = t.split('\n').filter((l) => l && !l.startsWith(k + '=')).join('\n') + `\n${k}=${quote(v)}\n`;
  fs.writeFileSync(f + '.tmp', t, { mode: 0o600 }); fs.renameSync(f + '.tmp', f);
}

// ---------- Editing the setup file ----------
const FILES = ['docker-compose.yml', '.env'];
const HISTORY = 10;
const readFiles = (dir) => ({ yml: fs.readFileSync(path.join(dir, FILES[0]), 'utf8'), env: fs.readFileSync(path.join(dir, FILES[1]), 'utf8') });
const writeFiles = (dir, f) => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(dir, FILES[0]), f.yml, { mode: 0o600 }); fs.writeFileSync(path.join(dir, FILES[1]), f.env, { mode: 0o600 }); };
const original = (id) => fs.readFileSync(path.join(__dirname, 'catalog', id + (vpnFor(id) ? '.vpn.yml' : '.yml')), 'utf8');
const stamp = (f) => crypto.createHash('sha256').update(f.yml + '\0' + f.env).digest('hex').slice(0, 16);
const oldDir = (id) => path.join(dirOf(id), 'history');
const olds = (id) => { try { return fs.readdirSync(oldDir(id)).filter((x) => /^\d+$/.test(x)).sort((a, b) => b - a); } catch { return []; } };
function remember(id) {
  let at = Date.now(); while (fs.existsSync(path.join(oldDir(id), String(at)))) at++;
  writeFiles(path.join(oldDir(id), String(at)), readFiles(dirOf(id)));
  for (const x of olds(id).slice(HISTORY)) fs.rmSync(path.join(oldDir(id), x), { recursive: true, force: true });
  return String(at);
}
const envText = (t) => { const o = {}; for (const l of t.split('\n')) { const m = /^\s*(\w+)\s*=\s*(?:'([^']*)'|"([^"]*)"|(.*?))\s*$/.exec(l); if (m) o[m[1]] = m[2] ?? m[3] ?? m[4]; } return o; };

// Turns Docker's complaint into { file, line, text }.
function mistake(raw) {
  const m = String(raw).trim().split('\n').filter((l) => !/level=warning/.test(l)).join(' ');
  const y = /yaml:.*?line (\d+): (?!line)(.*)$/.exec(m);
  const at = (text, line = 0) => ({ line, text });
  if (y) {
    const line = Number(y[1]);
    if (/already defined/.test(y[2])) return at(`The word ${(/"([^"]+)"/.exec(y[2]) || [])[1] || 'here'} is there twice in the same part. Keep one of them.`, line);
    if (/tab character/.test(y[2])) return at('There is a tab at the start of this line. Use spaces.', line);
    if (/end of stream/.test(y[2])) return at('A quote mark is opened somewhere, but never closed.', 0);
    return at('This line, or the one above it, is not written correctly. Look for a missing colon, or a different number of spaces at the start than the lines around it.', line);
  }
  let x;
  if ((x = /services\.([\w-]+)\.([\w.-]+) false schema/.exec(m))) return at(`Docker does not know the word "${x[2]}" in ${x[1]}. Check the spelling.`);
  if ((x = /services\.([\w-]+)\.([\w.-]+) must be an? (\w+)/.exec(m))) return at(`"${x[2]}" in ${x[1]} needs ${{ array: 'a list, with a dash in front of each line', string: 'text', object: 'a group of lines below it', mapping: 'a group of lines below it' }[x[3]] || 'another kind of value'}.`);
  if ((x = /undefined service "?([\w-]+)/.exec(m))) return at(`Something waits for "${x[1]}", but there is no part with that name.`);
  if ((x = /undefined volume "?([\w-]+)/.exec(m))) return at(`The storage "${x[1]}" is used, but not made. Use a folder that starts with \${DATA}/ instead.`);
  if ((x = /undefined network "?([\w-]+)/.exec(m))) return at(`The network "${x[1]}" is used, but not made at the end of the file.`);
  if ((x = /service "([^"]+)" has neither an image/.exec(m))) return at(`${x[1]} has no "image" line, so Docker does not know which app to start.`);
  if ((x = /invalid (?:hostPort|containerPort|proto|IP|port)[^:]*: ?(\S*)/i.exec(m))) return at(`This is not a port number: ${x[1]}`);
  if (/empty compose file/.test(m)) return at('The file is empty.');
  return at('Docker says: ' + m.replace(/^(?:failed to parse|validating) \S+: /, '').slice(0, 300));
}
const hostPorts = (c) => Object.values(c.services || {}).flatMap((s) => (s.ports || []).flatMap((p) => { const [a, b = a] = String(p.published || '').split('-').map(Number); return a && p.protocol !== 'udp' && !/^127\./.test(p.host_ip || '') ? Array.from({ length: Math.min(b - a, 100) + 1 }, (_, i) => a + i) : []; }));
let drafts = 0; // a folder for each look, because two can happen at once
async function understand(id, f) {
  const dir = path.join(dirOf(id), `draft-${++drafts}`);
  writeFiles(dir, f);
  try { const r = await compose(id, ['-f', path.join(dir, FILES[0]), '--env-file', path.join(dir, FILES[1]), 'config', '--format', 'json'], 1, true); return { config: JSON.parse(r.out), warn: r.err }; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// Which port the page is on, also when the number was written straight into the file.
function pagePort(app, config, env) {
  const inside = (/"\$\{PORT\}:(\d+)"/.exec(original(app.id)) || [])[1];
  const p = ((config.services[app.id] || {}).ports || []).find((x) => inside ? String(x.target) === inside : String(x.published) === String(env.PORT));
  return Number((p && p.published) || (app.fixed ? app.port : env.PORT));
}
async function check(id, f) {
  const app = byId.get(id), i = must(id), now = readFiles(dirOf(id));
  const errors = [], warnings = [], bad = (text, line = 0, file = 'yml') => errors.push({ file, line, text });
  const env = envText(f.env), was = envText(now.env);
  f.env.split('\n').forEach((l, n) => { if (l.trim() && !/^\s*#/.test(l) && !/^\s*[A-Za-z_]\w*\s*=/.test(l)) bad('Write each value as NAME=value.', n + 1, 'env'); });
  if (env.DATA !== was.DATA) bad('DATA cannot be changed here. The app would lose sight of its files.', 0, 'env');
  if (!/^\d+$/.test(env.PORT || '') || +env.PORT < 1 || +env.PORT > 65535) bad('PORT must be a number from 1 to 65535.', 0, 'env');
  if (errors.length) return { errors, warnings };
  let r;
  try { r = await understand(id, f); } catch (e) { errors.push({ file: 'yml', ...mistake(e.message) }); return { errors, warnings }; }
  for (const [, v] of r.warn.matchAll(/The \\?"(\w+)\\?" variable is not set/g)) if (!errors.some((e) => e.text.includes('{' + v + '}'))) bad(`\${${v}} is used, but it has no value. Add it under Values, or write the value here.`);
  const services = r.config.services || {}, before = (await understand(id, now).catch(() => ({ config: { services: {} } }))).config;
  const names = Object.entries(services).map(([k, s]) => s.container_name || k);
  for (const p of parts(app)) if (!services[p] || services[p].container_name !== p) bad(`The part "${p}" must stay, with the line "container_name: ${p}". EasyServer finds the app by that name.`);
  if (names.some((n) => /^easyserver/.test(n))) bad('Names that start with "easyserver" are for EasyServer itself.');
  const mine = Object.values(before.services || {}).map((s) => s.container_name);
  const others = (await docker(['ps', '-a', '--format', '{{.Names}}'])).split('\n').map((x) => x.trim()).filter((n) => n && !mine.includes(n));
  for (const n of names) if (others.includes(n)) bad(`There is already a container with the name ${n} on this server.`);
  const port = pagePort(app, r.config, env), had = new Set(hostPorts(before));
  if (app.fixed && Number(env.PORT) !== i.port) bad(`${app.name} always uses port ${app.port}, so PORT cannot be changed.`, 0, 'env');
  const taken = new Set(installed().filter((x) => x !== id).flatMap((x) => [info(x).port, ...(byId.get(x).also || [])]));
  for (const p of new Set(hostPorts(r.config))) if (!had.has(p) && !(await free(p, taken))) bad(`Port ${p} is already used by something else on this server.`);
  if (errors.length) return { errors, warnings };

  const mounts = (c) => Object.values(c.services || {}).flatMap((s) => (s.volumes || []).map((v) => ({ source: v.source, target: v.target, type: v.type })));
  const next = mounts(r.config);
  for (const v of mounts(before)) if (v.type === 'bind' && String(v.source).startsWith(was.DATA + '/') && !next.some((x) => x.source === v.source && x.target === v.target)) warnings.push(`${v.source} is no longer connected in the same way. The app can look empty until you put it back. The files stay on the disk.`);
  for (const [k, s] of Object.entries(services)) {
    const o = (before.services || {})[k];
    if (o && o.image !== s.image && /postgres|mariadb|mysql|mongo/i.test(o.image)) warnings.push(`${k} is a database. Another version may not be able to read the data it has now.`);
    if (s.privileged && !(o && o.privileged)) warnings.push(`"privileged" gives ${k} full control of the server.`);
  }
  for (const v of next) if (/(^|\/)docker\.sock$/.test(v.source || '') || v.source === '/') warnings.push(`${v.source === '/' ? 'The whole disk' : 'Docker itself'} is given to this app, so it can control the whole server.`);
  return { errors, warnings: [...new Set(warnings)], port };
}
// Starts the app with the files that are in place now.
async function apply(job, app, port) {
  job.step = 'Starting';
  await safe.fence();
  await compose(app.id, ['up', '-d', '--remove-orphans'], 60);
  setInfo(app.id, { ...info(app.id), port, edited: readFiles(dirOf(app.id)).yml !== original(app.id) });
  job.step = 'Waiting for its page';
  // Look a little longer than one start, because a wrong setting often makes an app stop again and again.
  await waitFor(app, port);
}

// ---------- Secure this server ----------
// Every port of an app, for the guard. Also those that Docker does not know, of apps on the server's own network.
async function portsOf(id) {
  const app = byId.get(id), i = info(id), out = new Set([i.port, ...(app.also || []), ...(app.shut || [])].flatMap((p) => ['tcp ' + p, 'udp ' + p]));
  try {
    const { config } = await understand(id, readFiles(dirOf(id)));
    for (const s of Object.values(config.services || {})) for (const p of s.ports || []) {
      const [a, b = a] = String(p.published || '').split('-').map(Number);
      if (a && !/^127\./.test(p.host_ip || '')) for (let n = a; n <= Math.min(b, a + 200); n++) out.add(`${p.protocol === 'udp' ? 'udp' : 'tcp'} ${n}`);
    }
  } catch (e) { console.error('ports of', id, e.message); }
  return [...out].sort();
}
const safe = require('./tailscale.js')({ docker, Say, plain, sleep, APPS, HOST, RUN: process.env.RUN_DIR || path.dirname(SOCKET), OWN_PORT, LIST, installed, portsOf, more: () => (names.web() ? ['tcp 80'] : []) });

// ---------- The work ----------
const network = () => docker(['network', 'inspect', NETWORK]).catch(() => docker(['network', 'create', NETWORK]));
async function install(job) {
  const app = byId.get(job.id);
  if (info(app.id)) throw new Say(`${app.name} is already installed.`);
  const kept = readJson(path.join(KEPT, app.id + '.json'));
  const files = kept && fs.existsSync(onHost(`${kept.files}/apps/${app.id}`)) ? kept.files : job.files;
  const DATA = `${files}/apps/${app.id}`, MEDIA = `${files}/media`;
  const old = fs.existsSync(onHost(DATA)) && fs.readdirSync(onHost(DATA)).length > 0;
  const secrets = old && kept ? kept.secrets : {};
  if (old && (app.secrets || []).some((s) => !secrets[s])) throw new Say(`There are older files of ${app.name} in ${DATA}, and their password is not known. Move that folder away first.`);

  job.step = 'Checking';
  const names = (await docker(['ps', '-a', '--format', '{{.Names}}'])).split('\n').map((x) => x.trim());
  const clash = parts(app).find((p) => names.includes(p));
  if (clash) throw new Say(`This server already has a container with the name ${clash}. EasyServer does not touch it.`);
  const st = await fs.promises.statfs(onHost('/'));
  const need = app.down * 3 + 1000, have = Math.round(st.bavail * st.bsize / 1e6);
  if (have < need) throw new Say(`${app.name} needs about ${Math.ceil(need / 1000)} GB on the system disk, but only ${Math.floor(have / 1000)} GB is free.`);
  const port = await choosePort(app, kept && kept.port);
  const env = { PORT: port, PUID: UID, PGID: GID, TZ: job.timezone, DATA, MEDIA };
  if (app.lan) env.LAN_IP = lanAddress();
  if (old && secrets.MEDIA_PASS) env.MEDIA_PASS = secrets.MEDIA_PASS;
  for (const s of app.secrets || []) env[s] = secrets[s] || crypto.randomBytes(24).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 20);

  const dir = dirOf(app.id);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(__dirname, 'catalog', app.id + '.yml'), path.join(dir, 'docker-compose.yml'));
    fs.writeFileSync(path.join(dir, '.env'), Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join('\n') + '\n', { mode: 0o600 });
    setInfo(app.id, { id: app.id, port, files, had: old, state: 'installing' });
    makeFolder(DATA, 'root');
    for (const [f, who] of Object.entries(app.own)) makeFolder(`${DATA}/${f}`, who);
    if (app.media) { makeFolder(MEDIA, 'user'); for (const f of app.media) makeFolder(`${MEDIA}/${f}`, 'user'); }
    await network();
    job.step = 'Downloading';
    await compose(app.id, ['pull', '--quiet'], 60);
    job.step = 'Starting';
    await safe.fence();
    await compose(app.id, ['up', '-d'], 10);
  } catch (e) { await undo(app.id); throw e; }
  setInfo(app.id, { id: app.id, port, files, state: 'installed' }); done(app.id);
  fs.rmSync(path.join(KEPT, app.id + '.json'), { force: true });
  job.step = 'Waiting for its page';
  await waitFor(app, port);
}
const folderOf = (i) => {
  // The only place where files are deleted, so the path is checked again.
  if (!byId.has(i.id) || !goodFiles(i.files)) throw new Say('The folder of this app is not as expected, so nothing was deleted.');
  return onHost(`${i.files}/apps/${i.id}`);
};
// A failed first install leaves nothing behind. Files that were there before always stay.
async function undo(id) {
  const i = info(id);
  await compose(id, ['down', '--timeout', '20']).catch(() => {});
  if (i && !i.had) fs.rmSync(folderOf(i), { recursive: true, force: true });
  else if (i) keep(id, i);
  fs.rmSync(dirOf(id), { recursive: true, force: true });
}
function keep(id, i) {
  const env = envOf(id);
  save(path.join(KEPT, id + '.json'), { files: i.files, port: i.port, secrets: Object.fromEntries([...(byId.get(id).secrets || []), ...(env.MEDIA_PASS ? ['MEDIA_PASS'] : [])].map((s) => [s, env[s]])) });
}
const must = (id) => { const i = info(id); if (!i) throw new Say('This app is not installed.'); return i; };
// The newest setup of an app, unless the owner changed it.
const fresh = (id) => { if (!info(id).edited) fs.writeFileSync(path.join(dirOf(id), 'docker-compose.yml'), original(id), { mode: 0o600 }); };
// When each app got its newest version, so the site can say that it is time again.
const DONE = path.join(APPS, '.updated.json');
const done = (id) => save(DONE, { ...readJson(DONE), [id]: Date.now() });
const doneAt = (id) => (readJson(DONE) || {})[id] || Math.round(fs.statSync(path.join(dirOf(id), 'easyserver.json')).mtimeMs);
const WORK = {
  install,
  async edit(job) {
    const app = byId.get(job.id), i = must(job.id), dir = dirOf(job.id), back = remember(job.id);
    writeFiles(dir, job.files);
    try { await apply(job, app, job.port); } catch (e) {
      if (e.slow) throw e; // it runs, so the change may be fine
      const why = e.stopping ? `${app.name} kept stopping with the new setup.` : plain(e);
      job.step = 'Putting the earlier setup back';
      writeFiles(dir, readFiles(path.join(oldDir(job.id), back)));
      fs.rmSync(path.join(oldDir(job.id), back), { recursive: true, force: true });
      setInfo(job.id, i);
      try { await compose(job.id, ['up', '-d', '--remove-orphans'], 10); } catch (x) { throw new Say(`${why} The earlier setup is back, but the app did not start: ${plain(x)}`); }
      throw new Say(`The change did not work, so the earlier setup is back. ${why}`);
    }
  },
  async undo(job) {
    const app = byId.get(job.id); must(job.id);
    const last = olds(job.id)[0];
    if (!last) throw new Say('There is no earlier setup.');
    const from = path.join(oldDir(job.id), last), f = readFiles(from);
    if (vpnFor(job.id) && !envText(f.env).VPN_KIND) throw new Say('The earlier setup has no VPN. Switch the VPN off first, under Settings, Media server.');
    const { config } = await understand(job.id, f);
    writeFiles(dirOf(job.id), f); fs.rmSync(from, { recursive: true, force: true });
    await apply(job, app, pagePort(app, config, envText(f.env)));
  },
  async update(job) {
    const app = byId.get(job.id), i = must(job.id);
    const ids = async () => new Set((await docker(['inspect', '-f', '{{.Image}}', ...parts(app)]).catch(() => '')).split('\n').filter(Boolean));
    const before = await ids(), ran = await docker(['inspect', '-f', '{{.Config.User}}', app.id]).catch(() => '');
    fresh(job.id);
    job.step = 'Downloading'; await compose(job.id, ['pull', '--quiet'], 60);
    // An app that ran as root before, or as a user of its maker, and does not need that any more.
    const me = envOf(job.id); if (/^\s+user: *"?\$\{PUID\}/m.test(readFiles(dirOf(job.id)).yml) && ran.trim() !== `${me.PUID}:${me.PGID}`) { job.step = 'Starting'; await compose(job.id, ['stop'], 5); moving.claim(job.id, `${i.files}/apps/${job.id}`, Number(me.PUID), Number(me.PGID)); }
    job.step = 'Starting'; await compose(job.id, ['up', '-d', '--remove-orphans'], 10);
    const now = await ids();
    for (const x of before) if (!now.has(x)) await docker(['rmi', x]).catch(() => {}); // stays when something else uses it
    done(job.id);
    job.step = 'Waiting for its page'; await waitFor(app, i.port);
  },
  async start(job) { const i = must(job.id); job.step = 'Starting'; await compose(job.id, ['up', '-d'], 10); await waitFor(byId.get(job.id), i.port); },
  async stop(job) { must(job.id); job.step = 'Stopping'; await compose(job.id, ['stop'], 5); },
  async remove(job) {
    const i = must(job.id);
    job.step = 'Removing';
    await compose(job.id, ['down', '--rmi', 'all'], 5).catch(() => compose(job.id, ['down'], 5)); // a shared image may stay
    if (job.wipe) fs.rmSync(folderOf(i), { recursive: true, force: true }); else keep(job.id, i);
    fs.rmSync(dirOf(job.id), { recursive: true, force: true });
  },
};

const backup = require('./backup.js')({ Say, plain, sleep, APPS, LIST, byId, parts, installed, info, setInfo, dirOf, onHost, docker, compose, readJson, save, readFiles, writeFiles, remember, understand, pagePort, envText, apply, choosePort, makeFolder, network, undo, lanAddress, UID, GID, SPEED, claim: (...a) => moving.claim(...a) });
Object.assign(WORK, backup.WORK);
const moving = require('./move.js')({ Say, plain, APPS, HOST, byId, parts, installed, info, setInfo, dirOf, onHost, docker, compose, readJson, save, setEnv: backup.setEnv, envText, original, readFiles, fresh, choosePort, makeFolder, network, lanAddress, goodFiles, connected: backup.connected, isOn: backup.isOn, waitFor, fence: () => safe.fence(), add: (j) => add(j), UID, GID, VERSION: process.env.ES_VERSION || '0.0.0' });
Object.assign(WORK, moving.WORK);
const names = require('./names.js')({ docker, sleep, APPS, NETWORK, OWN_PORT, onHost, byId, installed, info, original, network, portFree: (p) => free(p, new Set()), readJson, save });

const vpn = require('./vpn.js')({ Say, plain, sleep, docker, compose, installed, info, setInfo, envOf, dirOf, readFiles, writeFiles, original, waitFor, byId, add: (j) => { add(j); work(); }, busy: () => updating() || jobs.some((j) => (j.id === 'qbittorrent' || j.id === ALL || j.id === MOVE) && /waiting|working/.test(j.state)) });

// The media apps, connected to each other. Runs after one of them is installed or put back.
const media = require('./media.js')({ vpn, Say, sleep, byId, installed, info, envOf, addEnv, onHost, notEmpty, KEPT, readJson, save, STATE: path.join(APPS, '.media.json'), relink: () => { relink(); work(); },
  // Plex runs on the server's own network. Other apps reach it at this address, which stays the same.
  gateway: async () => (await docker(['network', 'inspect', NETWORK, '-f', '{{(index .IPAM.Config 0).Gateway}}'], 1)).trim(),
  running: (id) => docker(['inspect', '-f', '{{.State.Running}}', id], 1).then((s) => s.trim() === 'true', () => false), logs: (id) => docker(['logs', '--tail', '2000', id], 1) });
WORK.connect = media.connect;
WORK.vpn = vpn.work;
const space = require('./space.js')({ Say, onHost, installed, info, byId, media, notEmpty });
WORK.clean = space.clean;

const health = require('./disks.js')({ docker, APPS, readJson, save, SPEED });

// ---------- One thing at a time ----------
const ALL = '_backup', LINK = '_media', MOVE = '_move', SPACE = '_space'; // the jobs that copy every app, connect the media apps, and pack or unpack everything
let jobs = [];
let working = false;
async function work() {
  if (working) return;
  working = true;
  for (let job; (job = jobs.find((j) => j.state === 'waiting'));) {
    job.state = 'working';
    try { await WORK[job.action](job); job.state = 'done'; } catch (e) { job.state = 'failed'; job.error = plain(e); }
    await safe.fence().catch((e) => console.error(e.message)); // ports that are not used any more
    try { names.sync(); } catch (e) { console.error(e.message); }
    job.step = ''; job.at = Date.now();
  }
  working = false;
}
function add(j) {
  if (jobs.some((x) => x.id === j.id && /waiting|working/.test(x.state))) throw new Say(j.id === ALL ? 'A backup is already running.' : /^_/.test(j.id) ? 'EasyServer is already busy with that.' : `${byId.get(j.id).name} is already busy.`);
  jobs = jobs.filter((x) => x.id !== j.id);
  jobs.push({ state: 'waiting', step: '', error: '', ...j });
}
// Last in the row, and once is enough.
function relink() { if (media.mine().length || jobs.some((j) => media.ids.includes(j.id))) { jobs = jobs.filter((j) => j.id !== LINK || j.state === 'working'); jobs.push({ id: LINK, action: 'connect', state: 'waiting', step: '', error: '' }); } }
const idOk = (id) => { if (typeof id !== 'string' || !byId.has(id)) throw new Say('That app is not in the list.'); return id; };

const filesIn = (b) => {
  const f = { yml: b.yml, env: b.env };
  for (const k of ['yml', 'env']) {
    if (typeof f[k] !== 'string' || f[k].length > 60000) throw new Say('The file is too long.');
    f[k] = f[k].replace(/\r\n?/g, '\n').replace(/\n*$/, '\n');
  }
  return f;
};

// ---------- The Update button ----------
const RUN = process.env.RUN_DIR || path.dirname(SOCKET), UPDATE = path.join(RUN, 'update.json');
const updating = () => { const u = readJson(UPDATE); return !!u && u.state === 'working' && Date.now() / 1000 - u.at < 1200; };
const notNow = () => { if (updating()) throw new Say('EasyServer is updating itself. Wait until that is done.'); };

// Every night. Not right after a start, when the apps still need the disk.
setInterval(() => {
  if (updating() || !backup.due() || jobs.some((j) => j.id === ALL && /waiting|working/.test(j.state))) return;
  backup.taken(); add({ id: ALL, action: 'backup' }); work();
}, 60000 / SPEED).unref();

// ---------- After the server was off ----------
// Docker can be faster than the router that gives this server its address (always on Debian). An app that wants
// that address, like Pi-hole, then fails to start and Docker does not try again. So we do, for the first ten minutes.
const BOOT = Number(process.env.BOOT_MINUTES || 10) * 60;
async function wake() {
  const mine = (await docker(['ps', '-a', '--filter', 'status=exited', '--filter', 'status=created', '--format', '{{.ID}} {{.Label "com.docker.compose.project"}}'], 1)).split('\n').map((l) => l.trim().split(' ')).filter(([, p]) => p && p.startsWith('es-') && installed().includes(p.slice(3)));
  for (const [id, p] of mine) {
    if (jobs.some((j) => (j.id === p.slice(3) || j.id === ALL) && /waiting|working/.test(j.state))) continue;
    if (!/cannot assign requested address/i.test(await docker(['inspect', '-f', '{{.State.Error}}', id], 1))) continue;
    await docker(['start', id], 2).then(() => console.log(`${p.slice(3)} is started again: the server has its address now`), () => {}); // no address yet: the next round tries again
  }
}
// The same race has a second result: an app that starts before the network is told "ask this server itself for names",
// where nobody answers. It then runs, but finds nothing on the internet until it is started again. So we do that too.
const RESOLV = process.env.HOST_RESOLV ? [process.env.HOST_RESOLV] : ['etc/resolv.conf', 'run/systemd/resolve/resolv.conf'].map(onHost);
const nameServers = (t) => [...t.matchAll(/^nameserver\s+(\S+)/gm)].map((m) => m[1]).filter((a) => a !== '127.0.0.11').concat([...(/ExtServers: \[(.*)\]/.exec(t) || ['', ''])[1].matchAll(/([\da-f.:]+)\)/gi)].map((m) => m[1]));
const serverKnows = () => RESOLV.some((f) => { try { return nameServers(fs.readFileSync(f, 'utf8')).some((a) => !/^(127\.|::1$)/.test(a)); } catch { return false; } });
// Docker before version 25 does not write down where it asks (no ExtServers): then there is nothing to judge.
const lost = (t) => !/Overrides: \[[^\]]*nameservers/.test(t) && !(/^nameserver 127\.0\.0\.11$/m.test(t) && !/ExtServers/.test(t)) && nameServers(t).every((a) => a === '127.0.0.1' || a === '::1');
const checked = new Set();
async function reconnect() {
  if (updating() || !serverKnows()) return;
  const rows = (await docker(['ps', '--filter', 'status=running', '--format', '{{.ID}} {{.Names}} {{.Label "com.docker.compose.project"}}'], 1)).split('\n').map((l) => l.trim().split(' '));
  for (const [id, name, p] of rows) {
    const app = p && p.startsWith('es-') && installed().includes(p.slice(3)) ? p.slice(3) : null;
    if ((!app && !['easyserver', 'easyserver-tailscale'].includes(name)) || checked.has(id)) continue;
    if (app && vpnFor(app)) continue; // it asks for names through the VPN
    if (app && jobs.some((j) => (j.id === app || j.id === ALL) && /waiting|working/.test(j.state))) continue;
    const t = await docker(['cp', id + ':/etc/resolv.conf', '-'], 1).then((x) => x.replace(/\0+/g, '\n'), () => null);
    if (t === null) continue; // it is just starting or stopping: the next round looks again
    if (lost(t)) { await docker(['restart', id], 3); console.log(`${name} is started again: it can find the internet now`); }
    checked.add(id); // once is enough
  }
}
async function waking() {
  while (os.uptime() < BOOT) { for (const f of [wake, reconnect]) await f().catch((e) => console.error(e.message)); await sleep(5000); }
}

// ---------- Restarting the server ----------
// The engine only leaves a note. A small unit of the system reads it, takes it away and restarts the server.
async function restart() {
  notNow();
  if (working || safe.busy()) throw new Say('Wait until the apps are ready, or the backup is done. Then restart.');
  const wish = path.join(RUN, 'restart-wanted');
  fs.writeFileSync(wish, String(Math.floor(Date.now() / 1000)));
  for (let i = 0; i < 40; i++) { if (!fs.existsSync(wish)) return { ok: true }; await new Promise((r) => setTimeout(r, 200)); }
  fs.rmSync(wish, { force: true });
  throw new Say('The Restart button does not work on this server. Run this on the server: sudo reboot');
}

const ROUTES = {
  '/restart': restart,
  // Plex keeps its key in its own settings, so nobody has to look for it.
  '/plex-key': async () => {
    const i = must('plex'); let t = '';
    try { t = fs.readFileSync(onHost(`${i.files}/apps/plex/config/Library/Application Support/Plex Media Server/Preferences.xml`), 'utf8'); } catch { /* not started yet */ }
    const m = /PlexOnlineToken="([\w-]+)"/.exec(t);
    if (!m) throw new Say('Plex is not signed in yet. Open Plex, sign in there, and try again.');
    return { key: m[1] };
  },
  '/backup': backup.list,
  '/backup-set': async (b) => { if (!/^[\w+\-/]{1,60}$/.test(b.timezone || '')) throw new Say('The time zone is not right.'); backup.set(b); return { ok: true }; },
  '/backup-run': async () => {
    notNow(); backup.ready();
    if (!installed().length) throw new Say('There are no apps to copy yet.');
    add({ id: ALL, action: 'backup' }); work(); return { ok: true };
  },
  '/restore': async (b) => {
    notNow(); idOk(b.id); backup.canRestore(b.id, b.copy);
    if (!goodFiles(b.files)) throw new Say('The folder for app files is not right. Choose the disk again in Settings.');
    add({ id: b.id, action: 'restore', copy: b.copy, files: b.files }); if (media.ids.includes(b.id)) relink(); work(); return { ok: true };
  },
  '/update': async () => {
    notNow();
    if (working || safe.busy()) throw new Say('Wait until the apps are ready. Then press Update again.');
    if (!fs.existsSync(onHost('/etc/systemd/system/easyserver-update.path'))) throw new Say('The Update button does not work on this server. Run this on the server: sudo easyserver update');
    save(UPDATE, { state: 'working', at: Math.floor(Date.now() / 1000), text: '' }); fs.chmodSync(UPDATE, 0o644);
    fs.writeFileSync(path.join(RUN, 'update-wanted'), '');
    return { ok: true };
  },
  '/update-seen': async () => { if (!updating()) fs.rmSync(UPDATE, { force: true }); return { ok: true }; },
  ...safe.routes,
  ...names.routes,
  '/move': async (b) => {
    notNow(); if (!['pack', 'unpack', 'settle'].includes(b.action)) throw new Say('That is not possible.');
    if (jobs.some((j) => /waiting|working/.test(j.state))) throw new Say('Wait until the apps are ready, or the backup is done. Then try again.');
    const file = b.action === 'settle' ? '' : moving.okPath(b.file);
    jobs = jobs.filter((j) => j.state !== 'failed');
    add({ id: MOVE, action: b.action, to: file, from: file, files: goodFiles(b.files) ? b.files : '/srv/easyserver' }); work(); return { ok: true };
  },
  '/move-state': async () => ({ jobs: jobs.filter((j) => j.id === MOVE || j.action === 'land').map((j) => ({ name: j.id === MOVE ? '' : byId.get(j.id).name, state: j.state, step: j.step, error: j.error })) }),
  '/status': async () => {
    // A finished install stays until the user has seen how to sign in.
    jobs = jobs.filter((j) => j.state !== 'done' || (/install|edit|restore/.test(j.action) && info(j.id)) || (j.action === 'land' && Date.now() - j.at < 20000) || j.action === 'connect' || Date.now() - j.at < 20000);
    return { health: health.list(), backup: backup.brief(jobs.find((j) => j.id === ALL && /waiting|working/.test(j.state))), safe: safe.brief(), names: names.brief(), apps: installed().map((id) => { const i = info(id); return { id, port: i.port, edited: !!i.edited, at: doneAt(id), folder: `${i.files}/apps/${id}`, media: byId.get(id).media ? `${i.files}/media` : '' }; }), kept: fs.readdirSync(KEPT).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)), jobs: jobs.filter((j) => j.id !== ALL).map(({ id, action, state, step, error, freed }) => ({ id, action, state, step, error, freed })) };
  },
  '/install': async (b) => {
    notNow();
    if (!Array.isArray(b.ids) || !b.ids.length) throw new Say('Choose at least one app.');
    if (!goodFiles(b.files)) throw new Say('The folder for app files is not right. Choose the disk again in Settings.');
    if (!/^[\w+\-/]{1,60}$/.test(b.timezone || '')) throw new Say('The time zone is not right.');
    const ids = [...new Set(b.ids)].map(idOk);
    for (const id of ids) {
      const a = byId.get(id);
      if (info(id)) throw new Say(`${a.name} is already installed.`);
      if (a.agree && !(b.agree || []).includes(id)) throw new Say(`${a.name} needs your agreement first.`);
    }
    for (const id of ids) add({ id, action: 'install', files: b.files, timezone: b.timezone });
    if (ids.some((id) => media.ids.includes(id))) relink();
    work(); return { ok: true };
  },
  '/do': async (b) => {
    notNow(); idOk(b.id);
    if (!['update', 'start', 'stop', 'remove', 'undo'].includes(b.action)) throw new Say('That is not possible.');
    must(b.id); add({ id: b.id, action: b.action, wipe: b.wipe === true }); work(); return { ok: true };
  },
  // One after the other. An app that is off stays off, and Pi-hole is last, because the server may need it to find the others.
  '/update-all': async () => {
    notNow(); const ids = [];
    for (const id of installed()) if (!jobs.some((j) => (j.id === id || j.id === ALL || j.id === MOVE) && /waiting|working/.test(j.state)) && await backup.isOn(byId.get(id))) ids.push(id);
    if (!ids.length) throw new Say('There is nothing to update right now.');
    for (const id of ids.sort((a, b) => (a === 'pihole') - (b === 'pihole'))) add({ id, action: 'update' });
    work(); return { count: ids.length };
  },
  '/space': async (b) => {
    if (!b.items) return space.view();
    notNow(); add({ id: SPACE, action: 'clean', items: space.choose(b.items) }); work(); return { ok: true };
  },
  '/media': async (b) => {
    if (b.action) { notNow(); await media.act(b); return { ok: true }; }
    return media.status(jobs.some((j) => j.id === LINK && /waiting|working/.test(j.state)));
  },
  '/connect': async () => { notNow(); if (!media.mine().length) throw new Say('There are no media apps yet.'); relink(); work(); return { ok: true }; },
  '/open': async (b) => {
    const id = idOk(b.id); must(id);
    const f = readFiles(dirOf(id));
    return { ...f, base: stamp(f), original: original(id), parts: parts(byId.get(id)), history: olds(id).map((at) => ({ at: Number(at), ...readFiles(path.join(oldDir(id), at)) })) };
  },
  '/check': async (b) => check(idOk(b.id), filesIn(b)),
  '/edit': async (b) => {
    notNow();
    const id = idOk(b.id), f = filesIn(b); must(id);
    if (b.base !== stamp(readFiles(dirOf(id)))) throw new Say('The file was changed in another window. Close the editor and open it again.');
    const r = await check(id, f);
    if (r.errors.length) throw new Say(r.errors[0].text);
    add({ id, action: 'edit', files: f, port: r.port }); work(); return { ok: true };
  },
  '/dismiss': async (b) => { jobs = jobs.filter((j) => (j.id !== b.id && !(b.id === LINK && j.state === 'done' && media.ids.includes(j.id))) || /waiting|working/.test(j.state)); return { ok: true }; },
  '/first': async (b) => {
    const a = byId.get(idOk(b.id)); must(a.id);
    const ours = envOf(a.id).MEDIA_PASS;
    if (ours) return { user: media.USER, pass: ours, text: a.ready, media: true };
    let pass = a.fixedPass || (a.pass && envOf(a.id)[a.pass]) || '';
    if (a.log) { const m = [...(await docker(['logs', '--tail', '2000', a.id]).catch(() => '')).matchAll(new RegExp(a.log, 'g'))].pop(); pass = m ? m[1] : ''; }
    return { user: pass ? a.user || '' : '', pass, text: a.first, media: media.ids.includes(a.id) };
  },
};
if (process.platform !== 'win32') fs.rmSync(SOCKET, { force: true });
const server = http.createServer((req, res) => {
  let b = '';
  req.setEncoding('utf8');
  req.on('data', (d) => { b += d; if (b.length > 300000) req.destroy(); });
  req.on('end', async () => {
    const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (!Object.hasOwn(ROUTES, req.url)) return send(404, { error: 'Not found' });
    try { send(200, await ROUTES[req.url](b ? JSON.parse(b) : {})); } catch (e) { if (!(e instanceof Say)) console.error(e); send(e instanceof Say ? 400 : 500, { error: e instanceof Say ? e.message : 'Something went wrong in the engine.' }); }
  });
});
(async () => {
  // The server was switched off in the middle of an install: clean up, so it can be tried again.
  for (const id of installed()) {
    for (const n of fs.readdirSync(dirOf(id))) if (/^draft(-\d+)?$/.test(n)) fs.rmSync(path.join(dirOf(id), n), { recursive: true, force: true });
    if (info(id).state !== 'installing') continue;
    await undo(id).catch((e) => console.error(id, e.message));
    jobs.push({ id, action: 'install', state: 'failed', step: '', error: 'The installation was interrupted. Try again.' });
  }
  server.listen(SOCKET, () => { if (process.platform !== 'win32') fs.chmodSync(SOCKET, 0o660); console.log('Engine is ready'); });
  safe.begin().catch((e) => console.error(e.message));
  if (!process.env.NO_NAMES) names.begin().then(() => safe.fence()).catch((e) => console.error(e.message));
  moving.begin().catch((e) => console.error(e.message));
  backup.begin().catch((e) => console.error(e.message));
  waking(); vpn.begin();
})();
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
