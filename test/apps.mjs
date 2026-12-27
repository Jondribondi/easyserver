// Tests installing and removing apps, with a pretend Docker: node test/apps.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import net from 'node:net'; import cp from 'node:child_process';
const here = import.meta.dirname, D = fs.mkdtempSync(path.join(os.tmpdir(), 'esa-')), PORT = 18820, data = path.join(D, 'data'), PW = 'three green boats'; fs.mkdirSync(data);
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); let bad = 0, cookie = '';
const is = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok   ' : 'FAIL ', what, ok ? '' : more); };
const ask = (p, method = 'GET', body) => new Promise((ok, no) => { const t = body ? JSON.stringify(body) : ''; const q = http.request({ host: '127.0.0.1', port: PORT, path: '/api/' + p, method, headers: { 'X-EasyServer': '1', Cookie: cookie, 'Content-Length': Buffer.byteLength(t) } }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => { if (r.headers['set-cookie']) cookie = r.headers['set-cookie'][0].split(';')[0]; ok({ s: r.statusCode, j: JSON.parse(b), b }); }); }); q.on('error', no); q.end(t); });
const env = { ...process.env, TEST_SPEED: '20', PULL_MS: '500', SHIFT: '100', BOOT_MINUTES: '9999999' };
const fake = cp.spawn(process.execPath, [path.join(here, 'fake.mjs'), D], { stdio: ['ignore', 'ignore', 'inherit'], env });
while (!fs.existsSync(D + '/agent-socket')) await wait(100);
fs.writeFileSync(path.join(data, 'setup-code'), 'ABCD-2345\n');
const web = cp.spawn(process.execPath, [path.join(here, '../web/server.js')], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...env, ES_PORT: PORT, ES_BIND: '127.0.0.1', ES_DATA: data, LOCK_FILE: D + '/run/locked', UPDATE_FILE: D + '/run/update.json', ES_VERSION: '0.5.0', ES_SOURCE: 'http://127.0.0.1:18829', AGENT_SOCKET: fs.readFileSync(D + '/agent-socket', 'utf8'), ENGINE_SOCKET: fs.readFileSync(D + '/engine-socket', 'utf8') } });
const job = async (id) => (await ask('state')).j.jobs.find((j) => j.id === id);
const finish = async (id) => { for (let i = 0; i < 100; i++) { const j = await job(id); if (!j || /done|failed/.test(j.state)) return j; await wait(150); } return { state: 'never finished' }; };
const install = (ids, more = {}) => ask('install', 'POST', { ids, password: PW, ...more });
const files = path.join(D, 'host/mnt/media/easyserver'), has = (p) => fs.existsSync(path.join(files, p)), dot = (id) => fs.readFileSync(path.join(D, 'apps', id, '.env'), 'utf8'), fail = (t) => fs.writeFileSync(D + '/fail', t);
let latest = '{ "version": "0.5.0", "notes": [] }'; const hub = http.createServer((q, s) => { s.statusCode = q.url === '/latest/download/latest.json' ? 200 : 404; s.end(latest); }).listen(18829, '127.0.0.1');
const block = net.createServer().listen(8096, '0.0.0.0'); block.on('error', () => {}); // somebody already uses this port
try {
  for (let i = 0; i < 50; i++) { try { await ask('hello'); break; } catch { await wait(100); } }
  // Slow machines need a moment before the disks are known and the engine answers.
  for (let i = 0; i < 100; i++) { const c = (await ask('code', 'POST', { code: 'ABCD2345' })).j; if ((c.disks || []).some((d) => d.mount === '/mnt/media')) break; await wait(200); }
  is('the list needs a sign-in', (await ask('catalog')).s === 401 && (await install(['ittools'])).s === 401);
  let r = await ask('finish', 'POST', { code: 'ABCD2345', password: PW, name: 'T', timezone: 'Atlantic/Reykjavik', storage: '/mnt/media/easyserver' }); is('setup works', r.s === 200, r.b);
  for (let i = 0; i < 100 && !(await ask('state')).j.engine; i++) await wait(200);
  r = await ask('catalog'); is('the list has apps and sets', r.j.apps.length >= 25 && r.j.sets.length === 5 && !r.b.includes('MyPassword'));
  is('install needs the password', (await install(['ittools'], { password: 'wrong' })).s === 403 && !(await job('ittools')));
  is('an unknown app is refused', (await install(['../../etc'])).s === 400 && (await install(['constructor'])).s === 400 && (await install([])).s === 400);
  is('Minecraft needs the agreement', (await install(['minecraft'])).s === 400);
  r = await install(['jellyfin', 'immich']); is('two apps start', r.s === 200, r.b); is('same app twice is refused', (await install(['immich'])).s === 400);
  await wait(300); is('one at a time', (await job('immich')).state === 'waiting');
  let j = await finish('jellyfin'); is('Jellyfin installs', j.state === 'done', JSON.stringify(j)); j = await finish('immich'); is('Immich installs', j.state === 'done', JSON.stringify(j));
  is('a busy port is skipped', /PORT='8097'/.test(dot('jellyfin')), dot('jellyfin'));
  is('folders are made on the chosen disk', has('apps/jellyfin/config') && has('media/movies') && has('apps/immich/photos'));
  const pass = /DB_PASS='(\w{20})'/.exec(dot('immich')); is('a database gets its own password', !!pass);
  is('settings go to the app', /TZ='Atlantic\/Reykjavik'/.test(dot('immich')) && /DATA='\/mnt\/media\/easyserver\/apps\/immich'/.test(dot('immich')));
  await wait(3500); await ask('state'); await wait(3500); r = await ask('state'); const s = r.j.sites.find((x) => x.app === 'jellyfin'); is('the app shows up once, switched on and answering', s && s.up && s.state === 'on' && r.j.sites.filter((x) => /jellyfin/i.test(x.name)).length === 1, JSON.stringify(r.j.sites));
  r = await install(['qbittorrent']); j = await finish('qbittorrent'); r = await ask('first/qbittorrent'); is('the temporary password is found', r.j.pass === 'Tmp4Pass' && r.j.user === 'admin', r.b + JSON.stringify(j));
  is('the ready note goes away', (await ask('job/jellyfin', 'DELETE')).s === 200 && !(await job('jellyfin')));

  fail('pull dial tcp: lookup registry: no such host'); await install(['navidrome']); j = await finish('navidrome');
  is('no internet: plain message', /has internet/.test(j.error), JSON.stringify(j)); is('no internet: nothing is left behind', !has('apps/navidrome') && !fs.existsSync(D + '/apps/navidrome') && has('media/movies'));
  fail('up Bind for 0.0.0.0:53 failed: port is already allocated'); await install(['navidrome']); j = await finish('navidrome'); is('busy port: plain message', /^Port 53 is already used/.test(j.error), j.error);
  await install(['navidrome']); is('trying again works', (await finish('navidrome')).state === 'done');
  fs.writeFileSync(D + '/cli.json', JSON.stringify({ ...JSON.parse(fs.readFileSync(D + '/cli.json')), containers: [...JSON.parse(fs.readFileSync(D + '/cli.json')).containers, { name: 'radarr', State: 'running', port: 0 }] }));
  await install(['radarr']); j = await finish('radarr'); is('an existing container is not touched', /does not touch it/.test(j.error) && JSON.parse(fs.readFileSync(D + '/cli.json')).containers.some((c) => c.name === 'radarr'), j.error);

  await ask('app/jellyfin', 'POST', { action: 'stop' }); await finish('jellyfin'); for (let i = 0; i < 40; i++) { if ((await ask('state')).j.sites.find((x) => x.app === 'jellyfin').state === 'off') break; await wait(250); }
  is('switched off shows as off', (await ask('state')).j.sites.find((x) => x.app === 'jellyfin').state === 'off');
  await ask('app/jellyfin', 'POST', { action: 'start' }); is('switch on', (await finish('jellyfin')).state === 'done'); await ask('app/jellyfin', 'POST', { action: 'update' }); is('update', (await finish('jellyfin')).state === 'done');
  { // the server was off, and Docker was faster than the network
    const f = D + '/cli.json', put = (o) => { const c = JSON.parse(fs.readFileSync(f)); Object.assign(c.containers.find((x) => x.name === 'jellyfin'), o); fs.writeFileSync(f, JSON.stringify(c)); }, on = () => JSON.parse(fs.readFileSync(f)).containers.find((x) => x.name === 'jellyfin').State === 'running';
    const before = on() ? 'running' : 'exited'; put({ State: 'exited' }); await wait(1500); is('an app that is off stays off', !on());
    put({ error: 'failed to bind host port 192.168.1.5:53/tcp: cannot assign requested address' }); for (let i = 0; i < 40 && !on(); i++) await wait(250); is('an app without an address at the start is started again', on());
    const again = () => fs.readFileSync(D + '/docker.log', 'utf8').split('\n').filter((l) => l.startsWith('restart ')), etc = path.join(D, 'host/etc'); put({ dns: 'host(127.0.0.1) host(::1)' });
    await wait(1500); is('nothing happens while the server has no internet itself', !again().length); fs.mkdirSync(etc, { recursive: true }); fs.writeFileSync(etc + '/resolv.conf', '# Generated by dhcpcd\nnameserver 192.168.1.1\n');
    for (let i = 0; i < 40 && !again().length; i++) await wait(250); await wait(1500); is('an app that cannot find the internet is started again, once, and no other app', again().join() === 'restart jellyfin' && on(), again().join()); put({ State: before });
  }
  is('other actions are refused', (await ask('app/jellyfin', 'POST', { action: 'install' })).s === 400 && (await ask('app/easyserver', 'POST', { action: 'stop' })).s === 400);
  is('remove needs the password', (await ask('app/immich', 'POST', { action: 'remove', wipe: true, password: 'no' })).s === 403 && has('apps/immich'));
  fs.writeFileSync(path.join(files, 'apps/immich/photos/cat.jpg'), 'meow'); await ask('app/immich', 'POST', { action: 'remove', password: PW }); await finish('immich');
  is('remove keeps the files', has('apps/immich/photos/cat.jpg') && !fs.existsSync(D + '/apps/immich'));
  fail('pull x: i/o timeout'); await install(['immich']); await finish('immich'); is('a failed return keeps older files', has('apps/immich/photos/cat.jpg'));
  await install(['immich']); await finish('immich'); is('it comes back with the same database password', dot('immich').includes(pass[0]) && has('apps/immich/photos/cat.jpg'));
  await ask('app/immich', 'POST', { action: 'remove', wipe: true, password: PW }); await finish('immich'); is('delete removes only its own files', !has('apps/immich') && has('apps/jellyfin/config') && has('media/movies'));

  // The editor
  const open = async (id) => (await ask('open/' + id, 'POST', { password: PW })).j, chk = async (id, f) => (await ask('check/' + id, 'POST', { password: PW, yml: f.yml, env: f.env })).j, write = (id, f) => ask('edit/' + id, 'POST', { password: PW, yml: f.yml, env: f.env, base: f.base });
  const errs = (r) => (r.errors || []).map((e) => e.text).join(' ') || r.error || '';
  is('the editor needs the password', (await ask('open/navidrome', 'POST', { password: 'no' })).s === 403 && (await ask('check/navidrome', 'POST', {})).s === 403 && (await ask('edit/navidrome', 'POST', {})).s === 403);
  let f = await open('navidrome'); is('the editor opens both files', /container_name: navidrome/.test(f.yml) && /PORT='/.test(f.env) && f.history.length === 0);
  let e = await chk('navidrome', { ...f, yml: f.yml.replace('    ports:', '\tports:') }); is('a tab is explained, with its line', e.errors[0].line === f.yml.split('\n').findIndex((l) => l === '    ports:') + 1 && /Use spaces/.test(errs(e)), JSON.stringify(e));
  is('a wrong word is explained', /"prots" in navidrome/.test(errs(await chk('navidrome', { ...f, yml: f.yml.replace('ports:', 'prots:') }))));
  is('a missing value is explained', /NOPE\} is used, but it has no value/.test(errs(await chk('navidrome', { ...f, yml: f.yml.replace('${TZ}', '${NOPE}') }))));
  is('the main part must stay', /must stay/.test(errs(await chk('navidrome', { ...f, yml: f.yml.replace('container_name: navidrome', 'container_name: music') }))));
  is('the data folder must stay', /DATA cannot/.test(errs(await chk('navidrome', { ...f, env: f.env.replace(/DATA='.*'/, "DATA='/etc'") }))));
  is('names of EasyServer are refused', /for EasyServer itself/.test(errs(await chk('navidrome', { ...f, yml: f.yml.replace('\nnetworks:\n  default', '  x:\n    image: x\n    container_name: easyserver-x\n\nnetworks:\n  default') }))));
  is('names of other containers are refused', /already a container with the name jellyfin/.test(errs(await chk('navidrome', { ...f, yml: f.yml.replace('\nnetworks:\n  default', '  x:\n    image: x\n    container_name: jellyfin\n\nnetworks:\n  default') }))));
  is('a busy port is refused', /Port 8096 is already used/.test(errs(await chk('navidrome', { ...f, env: f.env.replace(/PORT='\d+'/, "PORT='8096'") }))) && /Port 8097 is already/.test(errs(await chk('navidrome', { ...f, env: f.env.replace(/PORT='\d+'/, "PORT='8097'") }))));
  e = await chk('navidrome', { ...f, yml: f.yml.replace('      - ${DATA}/data:/data\n', '      - /var/run/docker.sock:/var/run/docker.sock\n').replace('    restart:', '    privileged: true\n    restart:') }); is('risky changes give a warning', !e.errors.length && e.warnings.length === 3, JSON.stringify(e));
  is('checking changes nothing', (await open('navidrome')).base === f.base && !fs.readdirSync(D + '/apps/navidrome').some((x) => x.startsWith('draft')));
  is('a wrong file cannot be saved', (await write('navidrome', { ...f, yml: 'x' })).s === 400);
  let g = { ...f, env: f.env.replace(/PORT='\d+'/, "PORT='4555'"), yml: f.yml + '# mine\n' }; r = await write('navidrome', g); j = await finish('navidrome'); r = await ask('state'); let s2 = r.j.sites.find((x) => x.app === 'navidrome');
  is('a change is saved, and the link moves to the new port', j.state === 'done' && s2.port === 4555 && s2.edited, JSON.stringify([j, s2])); is('two windows cannot overwrite each other', /another window/.test((await write('navidrome', { ...g, yml: g.yml + '# two\n' })).j.error));
  await ask('app/navidrome', 'POST', { action: 'update' }); await finish('navidrome'); is('an update keeps the change', /# mine/.test((await open('navidrome')).yml));
  g = await open('navidrome'); await write('navidrome', { ...g, yml: g.yml.replace('restart: unless-stopped', 'restart: sometimes') }); j = await finish('navidrome'); let h = await open('navidrome');
  is('a change that does not start is taken back', j.state === 'failed' && /earlier setup is back/.test(j.error) && h.base === g.base && h.history.length === 1 && JSON.parse(fs.readFileSync(D + '/cli.json')).containers.some((c) => c.name === 'navidrome' && c.State === 'running'), JSON.stringify(j));
  await ask('app/navidrome', 'POST', { action: 'undo' }); j = await finish('navidrome'); h = await open('navidrome'); s2 = (await ask('state')).j.sites.find((x) => x.app === 'navidrome'); is('undo brings the first setup back', h.yml === f.yml && h.env === f.env && s2.port === 4533 && !s2.edited && h.history.length === 0, JSON.stringify([j, s2]));
  is('undo without an earlier setup says so', (await ask('app/navidrome', 'POST', { action: 'undo' })).s === 200 && /no earlier/.test((await finish('navidrome')).error));

  g = await open('navidrome'); r = await Promise.all([1, 2, 3, 4].map(() => ask('check/navidrome', 'POST', { yml: g.yml, env: g.env, password: PW }))); is('four checks at once do not disturb each other', r.every((x) => x.s === 200 && !x.j.errors.length), JSON.stringify(r.map((x) => x.b).slice(0, 3))); is('and leave nothing', !fs.readdirSync(D + '/apps/navidrome').some((x) => x.startsWith('draft')));
  await install(['sonarr']); await wait(350); fs.writeFileSync(D + '/restart-engine', ''); await wait(1500); j = await finish('sonarr'); is('an interrupted install is cleaned up', /interrupted/.test((j || {}).error) && !fs.existsSync(D + '/apps/sonarr') && !has('apps/sonarr'), JSON.stringify(j));
  is('apps are known after a restart', (await ask('state')).j.sites.some((x) => x.app === 'jellyfin')); await install(['sonarr']); is('and it installs after that', (await finish('sonarr')).state === 'done');

  // Update all, disk space, and the list of things to do
  { const was = (await ask('state')).j; is('the age of the apps is known', was.appsAt > Date.now() - 3e5 && was.appsAt <= Date.now(), String(was.appsAt));
  await ask('app/sonarr', 'POST', { action: 'stop' }); await finish('sonarr'); for (let i = 0; i < 50 && (await ask('state')).j.sites.find((x) => x.app === 'sonarr').state !== 'off'; i++) await wait(200); r = await ask('updates', 'POST', {}); const st = (await ask('state')).j, run = st.sites.filter((x) => x.app && x.state !== 'off').length;
  is('all apps that are on get an update', r.s === 200 && r.j.count === run && run > 1 && !st.jobs.some((x) => x.id === 'sonarr' && x.action === 'update'), r.b + run); is('not twice at once', /nothing to update/.test((await ask('updates', 'POST', {})).b));
  let end; for (let i = 0; i < 150; i++) { end = (await ask('state')).j; if (!end.jobs.some((x) => /waiting|working/.test(x.state))) break; await wait(200); }
  is('and all are done', end.jobs.filter((x) => x.action === 'update').every((x) => x.state === 'done') && end.sites.find((x) => x.app === 'sonarr').state === 'off', JSON.stringify(end.jobs)); is('their age is new', end.apps === undefined && JSON.parse(fs.readFileSync(D + '/apps/.updated.json')).jellyfin > was.appsAt);
  for (const x of end.jobs) await ask('job/' + x.id, 'DELETE'); await ask('app/sonarr', 'POST', { action: 'start' }); await finish('sonarr');
  r = await ask('space'); is('the disk list works without films', r.s === 200 && Array.isArray(r.j.items), r.b); is('deleting needs the password', (await ask('space', 'POST', { items: [{ kind: 'movies', name: 'x' }] })).s === 403); is('no strange folder', (await ask('space', 'POST', { password: PW, items: [{ kind: 'movies', name: '../..' }] })).s === 400 && (await ask('space', 'POST', { password: PW })).s === 400);
  const film = D + '/host/srv/easyserver/media/movies/Boat (2020)'; fs.mkdirSync(film, { recursive: true }); fs.writeFileSync(film + '/boat.mkv', Buffer.alloc(3e6)); await wait(100);
  await ask('later', 'POST', { what: 'backup' }); is('a task can be skipped', (await ask('state')).j.later.join() === 'backup' && (await ask('later', 'POST', { what: 'x' })).s === 400); }

  // Secure this server
  const sec = async () => (await ask('secure')).j, doit = (action, more = {}) => ask('secure', 'POST', { action, password: PW, ...more }), LOCK = D + '/run/locked', list = () => fs.readFileSync(LOCK, 'utf8'), settle = async () => { for (let i = 0; i < 60; i++) { const x = await sec(); if (!x.busy) return x; await wait(100); } };
  const once = (action, open) => new Promise((ok) => { const q = http.request({ socketPath: fs.readFileSync(D + '/engine-socket', 'utf8'), path: '/secure-do', method: 'POST' }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => ok(b)); }); q.end(JSON.stringify({ action, open })); });
  // Windows locks a file while the pretend guard reads it. Linux does not, so only the test tries again.
  const engineDo = async (action, open) => { let b; for (let i = 0; i < 5; i++) { b = await once(action, open); if (process.platform !== 'win32' || !/went wrong/.test(b)) break; await wait(50); } return b; };
  let x = await sec(); is('nothing is connected at first', x.state === 'none' && !x.locked && !x.own, JSON.stringify(x));
  is('securing needs the password', (await ask('secure', 'POST', { action: 'connect' })).s === 403); is('an unknown step is refused', (await doit('constructor')).s === 400);
  await doit('connect'); x = await settle(); is('connecting gives a sign-in link', x.state === 'signin' && x.url === 'https://login.tailscale.com/a/test123', JSON.stringify(x));
  is('no lock before Tailscale is connected', /not connected/.test(await engineDo('lock')) && !fs.existsSync(LOCK));
  fs.writeFileSync(D + '/ts.json', JSON.stringify({ BackendState: 'Running', Self: { TailscaleIPs: ['100.100.1.2', 'fd7a::1'], DNSName: 'testbox.tail1.ts.net.', Online: true, KeyExpiry: new Date(Date.now() + 10 * 864e5).toISOString() } })); await wait(1100);
  x = await sec(); is('connected, with address and end date', x.state === 'on' && x.ip === '100.100.1.2' && x.name === 'testbox' && x.expiry > Date.now(), JSON.stringify(x));
  is('no lock from outside Tailscale', /through Tailscale first/.test((await doit('lock')).b) && !fs.existsSync(LOCK));
  fs.mkdirSync(D + '/apps/.names', { recursive: true }); fs.writeFileSync(D + '/apps/.names/easyserver.json', '{"on":true,"web":true,"host":"box"}');
  r = await engineDo('lock'); is('the names are closed too', /^tcp 80$/m.test(list()), list()); is('locking closes the site and the apps, but not Jellyfin', /ok/.test(r) && /^site 8800$/m.test(list()) && /^tcp 4533$/m.test(list()) && !/^tcp 8097$/m.test(list()), r);
  is('the site knows it is locked', (await ask('state')).j.safe.locked === true);
  await install(['syncthing']); j = await finish('syncthing'); is('a new app is closed from the start', j.state === 'done' && /^tcp 8384$/m.test(list()) && /^tcp 22000$/m.test(list()), list());
  await engineDo('lock', { syncthing: true }); is('apps for home can be changed', !/8384/.test(list()) && /^tcp 8097$/m.test(list()), list());
  is('no disconnecting while locked', /Open the server again/.test((await doit('disconnect')).b));
  fs.rmSync(D + '/guarding'); await engineDo('unlock'); fs.writeFileSync(D + '/apps/.tailscale/guard/applied', 'x'); r = await engineDo('lock'); is('no lock when the guard is silent', /does not answer/.test(r) && !fs.existsSync(LOCK), r); fs.writeFileSync(D + '/guarding', '');
  await doit('disconnect'); await wait(300); x = await settle(); is('disconnecting cleans up', x.state === 'none' && !fs.existsSync(D + '/apps/.tailscale'), JSON.stringify(x));

  // The Update button
  const upd = (b) => ask('update', 'POST', b), look = async () => { await wait(5100); return (await upd({ action: 'look' })).j; }, unit = D + '/host/etc/systemd/system/easyserver-update.path', note = D + '/run/update.json';
  let u = (await upd({ action: 'look' })).j; is('the newest version is recognised', u.known && !u.available, JSON.stringify(u)); is('no update to the same version', (await upd({ password: PW })).s === 400);
  latest = '{ "version": "0.10.1", "notes": ["<b>New</b>", 7] }'; u = await look(); is('a new version shows up, with notes', u.available === '0.10.1' && u.notes[0] === '<b>New</b>', JSON.stringify(u));
  latest = '{ "version": "1.0.0; rm" }'; u = await look(); is('a strange answer changes nothing', u.failed && u.available === '0.10.1', JSON.stringify(u));
  is('updating needs the password', (await upd({ password: 'no' })).s === 403); is('without the server part it says what to do', /sudo easyserver update/.test((await upd({ password: PW })).b));
  fs.mkdirSync(path.dirname(unit), { recursive: true }); fs.writeFileSync(unit, '');
  await install(['ittools']); is('no update while an app is being installed', /Wait until the apps/.test((await upd({ password: PW })).b)); await finish('ittools');
  r = await upd({ password: PW }); is('the button asks the server to update', r.s === 200 && fs.existsSync(D + '/run/update-wanted') && (await ask('state')).j.update.run.state === 'working', r.b);
  is('no changes while it updates', /updating itself/.test((await install(['mealie'])).b) && /updating itself/.test((await ask('app/jellyfin', 'POST', { action: 'stop' })).b));
  fs.writeFileSync(note, JSON.stringify({ state: 'failed', at: 1, text: 'It went back' })); is('a failed update is told', (await ask('state')).j.update.run.text === 'It went back'); await upd({ action: 'seen' }); is('and can be put away', !(await ask('state')).j.update.run);
} catch (e) { bad++; console.log('FAIL ', e.stack); }
block.close(); hub.close(); web.kill(); fs.writeFileSync(D + '/stop', ''); await wait(700); fs.rmSync(D, { recursive: true, force: true });
console.log(bad ? `${bad} FAILED` : 'ALL PASSED'); process.exit(bad ? 1 : 0);
