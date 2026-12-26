// Tests the Settings page with a pretend server: node test/settings.mjs backup, phone (alerts, now playing, restart) or signs (warnings about the server)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import cp from 'node:child_process';
const here = import.meta.dirname, D = fs.mkdtempSync(path.join(os.tmpdir(), 'ess-')), PART = process.argv[2] || 'backup', two = ['backup', 'phone', 'signs'].indexOf(PART), PORT = 18860 + two, data = path.join(D, 'data'), PW = 'three green boats'; fs.mkdirSync(data);
// The engine asks the disks soon after its start, so the pretend disks have to be there first.
if (PART === 'signs') fs.writeFileSync(path.join(D, 'smart.txt'), [['/dev/sda', { model_name: 'Old Disk', smart_status: { passed: true }, ata_smart_attributes: { table: [{ id: 5, raw: { value: 3 } }, { id: 197, raw: { value: 8 } }] } }], ['/dev/sdb', { model_name: 'Good Disk', smart_status: { passed: true }, ata_smart_attributes: { table: [{ id: 5, raw: { value: 3 } }, { id: 197, raw: { value: 0 } }] } }], ['/dev/sdc', { model_name: 'Virtual' }], ['/dev/nvme0', { model_name: 'Dying SSD', smart_status: { passed: false }, nvme_smart_health_information_log: { critical_warning: 4 } }]].map(([d, j]) => `=== ${d}\n${JSON.stringify(j)}`).join('\n'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); let bad = 0, cookie = '';
const is = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok   ' : 'FAIL ', what, ok ? '' : more); };
const ask = async (p, method = 'GET', body) => { const r = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method, headers: { 'X-EasyServer': '1', Cookie: cookie }, body: body && JSON.stringify(body) }); const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]; const b = await r.text(); return { s: r.status, b, j: JSON.parse(b) }; };
const until = async (fn, s = 20) => { for (let i = 0; i < s * 5; i++) { const v = await fn(); if (v) return v; await wait(200); } return null; };
const env = { ...process.env, TEST_SPEED: '20', PULL_MS: '50', SHIFT: String(500 + 10 * two) };
const fake = cp.spawn(process.execPath, [path.join(here, 'fake.mjs'), D, 'empty'], { stdio: ['ignore', 'ignore', 'inherit'], env });
while (!fs.existsSync(D + '/agent-socket')) await wait(100);
fs.writeFileSync(path.join(data, 'setup-code'), 'ABCD-2345\n');
let web; const start = () => { web = cp.spawn(process.execPath, [path.join(here, '../web/server.js')], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...env, ES_PORT: PORT, ES_BIND: '127.0.0.1', ES_DATA: data, LOCK_FILE: D + '/run/locked', UPDATE_FILE: D + '/run/update.json', ES_VERSION: '0.6.0', AGENT_SOCKET: fs.readFileSync(D + '/agent-socket', 'utf8'), ENGINE_SOCKET: fs.readFileSync(D + '/engine-socket', 'utf8') } }); };
start();
// A pretend phone service, and pretend apps with something going on.
const got = []; let deaf = false, playing = true, logins = 0;
const body = (q) => new Promise((r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => r(b)); });
const other = http.createServer(async (q, s) => {
  const b = await body(q), u = q.url;
  if (u === '/' && q.method === 'POST') { if (deaf) { s.statusCode = 500; return s.end(); } got.push(JSON.parse(b)); return s.end('{}'); }
  if (u.startsWith('/jf/Sessions')) { if (!/Token="good"/.test(q.headers.authorization)) { s.statusCode = 401; return s.end(); } return s.end(JSON.stringify(playing ? [{ UserName: 'Anna', DeviceName: 'TV', NowPlayingItem: { Name: 'Part <1>', SeriesName: 'Boats', RunTimeTicks: 200 }, PlayState: { PositionTicks: 50 } }, { UserName: 'Idle' }] : [])); }
  if (u === '/qb/api/v2/auth/login') { logins++; if (b !== 'username=me&password=pa%26ss') return s.end('Fails.'); s.setHeader('Set-Cookie', 'SID=abc; HttpOnly'); return s.end('Ok.'); }
  if (u.startsWith('/qb/api/v2/torrents')) { if (q.headers.cookie !== 'SID=abc') { s.statusCode = 403; return s.end(); } return s.end(JSON.stringify([{ name: 'linux.iso', progress: 0.4, dlspeed: 2e6, eta: 600, state: 'downloading' }])); }
  if (u.startsWith('/tr/transmission/rpc')) { if (q.headers['x-transmission-session-id'] !== '77') { s.statusCode = 409; s.setHeader('X-Transmission-Session-Id', '77'); return s.end(); } return s.end(JSON.stringify({ arguments: { torrents: [{ name: 'a', status: 4, percentDone: 0.5, rateDownload: 1, eta: 9 }, { name: 'b', status: 6 }] } })); }
  if (u.startsWith('/sab/api')) return s.end(JSON.stringify(u.includes('apikey=k1') ? { queue: { kbpersec: '100', slots: [{ filename: 'c', percentage: '10', timeleft: '0:01:00' }] } } : { status: false, error: 'API Key Incorrect' }));
  if (u.startsWith('/px/status')) return s.end(JSON.stringify({ MediaContainer: { Metadata: q.headers['x-plex-token'] === 'px1' ? [{ title: 'Film', User: { title: 'Bo' }, Player: { title: 'Phone', state: 'paused' }, duration: 100, viewOffset: 10 }] : [] } }));
  s.statusCode = 404; s.end('no');
}).listen(18866 + two, '127.0.0.1');
const at = 'http://127.0.0.1:' + (18866 + two), cli = () => JSON.parse(fs.readFileSync(D + '/cli.json', 'utf8')).containers;
const state = async () => (await ask('state')).j, done = (id) => until(async () => { const j = (await state()).jobs.find((x) => x.id === id); return !j || /done|failed/.test(j.state) ? j || { state: 'gone' } : null; });
const media = path.join(D, 'host/mnt/media'), app = (id) => path.join(D, 'host/srv/easyserver/apps', id), box = path.join(media, 'easyserver-backup'), F = '/mnt/media/easyserver-backup';
const back = (o) => ask('backup', 'POST', { action: 'set', folder: F, on: true, hour: 3, keep: 2, ...o }), run = async () => { const was = ((await state()).backup.last || {}).at; const r = await ask('backup', 'POST', { action: 'run' }); if (r.s !== 200) return r; return until(async () => { const b = (await state()).backup; return !b.busy && b.last && b.last.at !== was ? b.last : null; }); };
try {
  await until(async () => { try { return (await ask('code', 'POST', { code: 'ABCD2345' })).j.disks.length === 2; } catch { return false; } });
  for (const [m, p] of [['GET', 'backup'], ['POST', 'backup'], ['POST', 'restart'], ['GET', 'alerts'], ['POST', 'alerts'], ['POST', 'connect']]) is(`${m} ${p} needs a sign-in`, (await ask(p, m, m === 'POST' ? {} : undefined)).s === 401);
  await ask('finish', 'POST', { code: 'ABCD2345', password: PW, name: 'Húsið', timezone: 'Atlantic/Reykjavik', storage: '/srv/easyserver' });
  await until(async () => (await state()).engine);

  const conf = D + '/apps/.backup.json'; let r;
  if (PART === 'backup') {
  // Backup
  r = await ask('backup', 'POST', { action: 'run' }); is('no backup without a disk', r.s === 400 && /Choose a disk/.test(r.b), r.b);
  is('a strange folder is refused', (await back({ folder: '/etc/easyserver-backup' })).s === 400 && (await back({ folder: '/mnt/media/../../etc/easyserver-backup' })).s === 400);
  is('a strange time is refused', (await back({ hour: 25 })).s === 400 && (await back({ keep: 0 })).s === 400);
  r = await back(); is('the backup can be set', r.s === 200, r.b); r = await ask('backup', 'POST', { action: 'run' }); is('nothing to copy yet', /no apps/.test(r.b), r.b);
  await ask('install', 'POST', { ids: ['uptimekuma', 'nodered'], password: PW }); await done('uptimekuma'); is('two apps for the test', (await done('nodered')).state === 'done');
  fs.writeFileSync(app('uptimekuma') + '/data/note', 'one'); fs.writeFileSync(D + '/docker.log', '');
  r = await run(); is('a backup works', r && r.done.length === 2 && !r.failed.length && !r.error, JSON.stringify(r));
  let list = (await ask('backup')).j; const c1 = list.copies.find((c) => c.id === 'uptimekuma').copies; is('the copies are listed', c1.length === 1 && list.there && list.copies.length === 2, JSON.stringify(list));
  const f1 = path.join(box, 'uptimekuma', c1[0].name); is('the files and the setup are inside', fs.readFileSync(f1 + '/files/data/note', 'utf8') === 'one' && fs.existsSync(f1 + '/setup/docker-compose.yml') && fs.existsSync(f1 + '/setup/.env'));
  const log = fs.readFileSync(D + '/docker.log', 'utf8').split('\n').filter((l) => /uptimekuma (stop|up)/.test(l)); is('the app was off during the last part, and is on again', log.length === 2 && / stop$/.test(log[0]) && / up -d$/.test(log[1]) && cli().every((c) => c.State === 'running'), log.join('|'));
  await ask('app/nodered', 'POST', { action: 'stop' }); await done('nodered'); fs.writeFileSync(app('uptimekuma') + '/data/note', 'two'); await run(); is('an app that is off stays off', cli().find((c) => c.name === 'nodered').State === 'exited');
  is('unchanged files are shared with the copy before', fs.readFileSync(D + '/rsync.log', 'utf8').includes('--link-dest=' + path.join(box, 'uptimekuma', c1[0].name, 'files')));
  fs.writeFileSync(D + '/fail-rsync', 'rsync: write failed: No space left on device (28)'); r = await run(); is('a full disk is told, the other app is still copied', r.failed.length === 1 && /not enough space on the backup disk/.test(r.failed[0].error) && r.done.length === 1, JSON.stringify(r)); is('and nothing stays switched off', cli().find((c) => c.name === 'uptimekuma').State === 'running');
  const info = D + '/proc/self/mountinfo', mounts = fs.readFileSync(info, 'utf8'); fs.writeFileSync(info, mounts.split('\n')[0] + '\n'); r = await ask('backup', 'POST', { action: 'run' }); is('a disk that is not connected is never filled', /not connected/.test(r.b), r.b); is('and the page knows', (await ask('backup')).j.there === false); fs.writeFileSync(info, mounts);
  await run(); await run(); list = (await ask('backup')).j.copies.find((c) => c.id === 'uptimekuma').copies; is('only the chosen number of copies stays', list.length === 2 && fs.readdirSync(path.join(box, 'uptimekuma')).filter((x) => !x.startsWith('.')).length === 2, JSON.stringify(list));

  // Restore
  const put = (o) => ask('backup', 'POST', { action: 'restore', id: 'uptimekuma', copy: list[1].name, password: PW, ...o });
  is('restoring needs the password', (await put({ password: 'no' })).s === 403); is('only real copies', (await put({ copy: '../../..' })).s === 400 && (await put({ id: 'constructor' })).s === 400);
  fs.writeFileSync(app('uptimekuma') + '/data/note', 'broken'); fs.writeFileSync(app('uptimekuma') + '/data/new', 'x');
  r = await put(); is('restore starts', r.s === 200, r.b); r = await done('uptimekuma'); is('restore works', r.state === 'done', JSON.stringify(r));
  is('the old files are back', fs.readFileSync(app('uptimekuma') + '/data/note', 'utf8') === 'two' && !fs.existsSync(app('uptimekuma') + '/data/new')); is('the app runs', cli().find((c) => c.name === 'uptimekuma').State === 'running');
  list = (await ask('backup')).j.copies.find((c) => c.id === 'uptimekuma').copies; is('how it was is copied first', fs.readFileSync(path.join(box, 'uptimekuma', list[0].name, 'files/data/note'), 'utf8') === 'broken');
  await ask('app/uptimekuma', 'POST', { action: 'remove', wipe: true, password: PW }); await until(async () => !(await state()).sites.some((s) => s.app === 'uptimekuma')); is('the app and its files are gone', !fs.existsSync(app('uptimekuma')));
  r = await put({ copy: list[0].name }); r = await done('uptimekuma'); is('a removed app comes back', r.state === 'done' && fs.readFileSync(app('uptimekuma') + '/data/note', 'utf8') === 'broken' && fs.readFileSync(D + '/apps/uptimekuma/.env', 'utf8').includes("DATA='/srv/easyserver/apps/uptimekuma'"), JSON.stringify(r)); await ask('job/uptimekuma', 'DELETE');
  await ask('app/nodered', 'POST', { action: 'remove', password: PW }); await until(async () => !(await state()).sites.some((s) => s.app === 'nodered')); fs.writeFileSync(app('nodered') + '/data/mine', 'x'); const nr = (await ask('backup')).j.copies.find((c) => c.id === 'nodered').copies[0].name;
  await put({ id: 'nodered', copy: nr }); r = await done('nodered'); is('files that stayed are never written over', r.state === 'failed' && /still files/.test(r.error) && fs.existsSync(app('nodered') + '/data/mine') && !fs.existsSync(D + '/apps/nodered'), JSON.stringify(r)); await ask('job/nodered', 'DELETE');

  // Every night
  const was = (await state()).backup.last.at; await wait(3500); is('no backup before its time', (await state()).backup.last.at === was);
  const c = JSON.parse(fs.readFileSync(conf, 'utf8')); fs.writeFileSync(conf, JSON.stringify({ ...c, slot: '2020-01-01' })); is('a missed night is made up for', !!(await until(async () => (await state()).backup.last.at !== was)));
  await until(async () => !(await state()).backup.busy); const l2 = (await state()).backup.last.at; await wait(3500); is('but only once', (await state()).backup.last.at === l2);
  const s = JSON.parse(fs.readFileSync(D + '/cli.json', 'utf8')); s.containers.forEach((x) => { x.State = 'exited'; }); fs.writeFileSync(D + '/cli.json', JSON.stringify(s)); fs.writeFileSync(conf, JSON.stringify({ ...JSON.parse(fs.readFileSync(conf, 'utf8')), stopped: 'uptimekuma' })); fs.writeFileSync(D + '/restart-engine', '');
  is('a server that went down during a copy starts the app again', !!(await until(() => cli().find((x) => x.name === 'uptimekuma').State === 'running')) && !!(await until(() => JSON.parse(fs.readFileSync(conf, 'utf8')).stopped === '')));
  } else if (PART === 'signs') {
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(D, f)), { recursive: true }); fs.writeFileSync(path.join(D, f), t); }, count = (re) => got.filter((g) => re.test(g.message)).length;
  const msg = (re) => until(async () => { await state(); return count(re); }, 60), all = async (l) => { const r = await Promise.all(l.map(([, re]) => msg(re))); l.forEach(([w], i) => is(w, !!r[i], JSON.stringify(got.map((g) => g.message)))); };
  const mem = (free) => put('proc/meminfo', `MemTotal: 16318000 kB\nMemAvailable: ${free} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`);
  put('proc/vmstat', 'nr_free 5\noom_kill 3\n'); put('sys/class/hwmon/hwmon0/name', 'nvme\n'); put('sys/class/hwmon/hwmon0/temp1_input', '45000'); put('sys/class/hwmon/hwmon1/name', 'coretemp\n'); put('sys/class/hwmon/hwmon1/temp1_input', '50000');
  put('proc/mdstat', 'Personalities : [raid1]\nmd0 : active raid1 sda1[0] sdb1[1]\n      976 blocks super 1.2 [2/2] [UU]\n\nunused devices: <none>\n'); put('sys/fs/ext4/sda2/errors_count', '0\n');
  await until(async () => ((await state()).stats || {}).signs && (await state()).stats.signs.oom === 3, 40);
  is('alerts are switched on', (await ask('alerts', 'POST', { action: 'on', via: 'other', address: at })).s === 200);
  await all([['a disk with bad spots', /Old Disk \(\/dev\/sda\) has 8 spots that cannot be read/], ['a disk that says it is failing', /Dying SSD .* reports that it is failing/]]); is('healthy and unknown disks give no alarm', !count(/Good Disk|Virtual/) && got.length === 3, JSON.stringify(got));
  mem(600000); put('proc/vmstat', 'oom_kill 4\n'); put('sys/class/hwmon/hwmon0/temp1_input', '82000'); put('sys/class/hwmon/hwmon1/temp1_input', '96000'); put('proc/loadavg', '9 9 9 1/300 1'); put('sys/fs/ext4/sda2/errors_count', '2\n'); put('proc/mdstat', 'Personalities : [raid1]\nmd0 : active raid1 sda1[0]\n      976 blocks super 1.2 [2/1] [U_]\n'); put('host/run/reboot-required', ''); fs.utimesSync(D + '/host/run/reboot-required', 1e9, 1e9);
  for (let i = 0; i < 5; i++) await ask('login', 'POST', { password: 'guess' });
  await all([['low memory', /memory is almost full: 96%, with 0\.6 GB left/], ['memory ran out', /Linux stopped a program/], ['a hot disk', /disk is 82 °C.*an SSD/], ['a hot processor', /processor is 96 °C/], ['errors on a disk', /errors on the disk sda2/], ['a RAID that lost a disk', /md0 has lost a disk/], ['a waiting restart', /security updates that need a restart/], ['wrong passwords', /wrong password five times, from 127/], ['too much work', /more work than it can do/]]);
  const n = got.length; put('sys/class/hwmon/hwmon1/temp1_input', '87000'); for (let i = 0; i < 9; i++) { await state(); await wait(1000); } is('nothing is said twice, also not when it swings a little', got.length === n, JSON.stringify(got.slice(n)));
  is('the page shows what is wrong now', (await ask('alerts')).j.active.length >= 9);
  await ask('alerts', 'POST', { action: 'quiet', quiet: ['kind:heat'] }); mem(9800000); put('proc/mdstat', 'md0 : active raid1 sda1[0] sdb1[1]\n      976 blocks [2/2] [UU]\n'); put('proc/loadavg', '0 0 0 1/300 1');
  await all([['enough memory again', /enough memory again/], ['the RAID is complete again', /md0 is complete again/], ['it can keep up again', /keep up again/]]); put('proc/meminfo', 'MemTotal: 16318000 kB\nMemAvailable: 1950000 kB\nSwapTotal: 4000000 kB\nSwapFree: 2000000 kB\n'); is('low memory on a server with a swap file', !!(await msg(/memory is almost full: 88%/)), JSON.stringify(got.slice(n)));
  is('a kind that is switched off is silent', !count(/cooled down/) && !(await ask('alerts')).j.active.some((t) => /°C/.test(t)));
  } else {
  await ask('install', 'POST', { ids: ['uptimekuma'], password: PW }); await done('uptimekuma'); await back(); is('a backup for the alerts', !(await run()).error); await until(async () => (await state()).sites.some((x) => x.app === 'uptimekuma' && x.up));

  // Alerts
  const al = (o) => ask('alerts', 'POST', { action: 'on', via: 'other', address: at, ...o }); let a = (await ask('alerts')).j; is('alerts are off at first, with a long name ready', !a.on && /^easyserver-[a-z2-9]{14}$/.test(a.topic) && !got.length);
  is('bad addresses are refused', (await al({ address: 'ftp://x' })).s === 400 && (await al({ address: 'http://a:b@x' })).s === 400 && (await al({ via: 'own' })).s === 400); deaf = true; r = await al(); is('it stays off when the test fails', r.s === 400 && /not sent/.test(r.b) && !(await ask('alerts')).j.on, r.b); deaf = false;
  r = await al(); is('switching on sends a test', r.s === 200 && got.length === 1 && got[0].topic === a.topic && got[0].title === 'Húsið' && /test/.test(got[0].message), JSON.stringify(got));
  const kill = (st) => { const x = JSON.parse(fs.readFileSync(D + '/cli.json', 'utf8')); x.containers.find((y) => y.name === 'uptimekuma').State = st; fs.writeFileSync(D + '/cli.json', JSON.stringify(x)); }, msg = (re) => until(async () => { await state(); return got.some((g) => re.test(g.message)); }, 40);
  deaf = true; kill('restarting'); await until(async () => (await state()).alerts.failed, 30); is('a message that was not sent is shown', !!(await state()).alerts.failed); deaf = false; is('a broken app gives an alert, also later', await msg(/^Uptime Kuma does not answer/), JSON.stringify(got)); kill('running'); is('and a message when it is fixed', await msg(/^Uptime Kuma answers again/), JSON.stringify(got));
  got.length = 0; fs.writeFileSync(D + '/hang', ''); is('an app that hangs gives an alert too', await msg(/^Uptime Kuma does not answer/), JSON.stringify(got)); fs.rmSync(D + '/hang'); is('and is fixed again', await msg(/^Uptime Kuma answers again/), JSON.stringify(got));
  const n = got.length; await ask('app/uptimekuma', 'POST', { action: 'stop' }); await done('uptimekuma'); for (let i = 0; i < 12; i++) { await state(); await wait(1000); } is('switching off yourself is no alarm', got.length === n, JSON.stringify(got.slice(n)));
  const cf = JSON.parse(fs.readFileSync(conf, 'utf8')); fs.writeFileSync(conf, JSON.stringify({ ...cf, last: { ...cf.last, error: 'The backup disk is not connected.' } })); is('a failed backup gives an alert', await msg(/^The backup did not work\. The backup disk/));
  web.kill(); await wait(400); const mem = data + '/alerts.json', m = JSON.parse(fs.readFileSync(mem, 'utf8')); fs.writeFileSync(mem, JSON.stringify({ ...m, boot: 1000, beat: Date.now() - 273600e3 - 2 * 3600e3 })); start(); await until(async () => { try { return (await state()).engine; } catch { return false; } });
  is('after a restart it says how long the server was off', await msg(/^The server has started again\. It was off for about 2 hours/), JSON.stringify(got)); is('no alarm twice', got.filter((g) => /^The backup did not/.test(g.message)).length === 1);
  await ask('alerts', 'POST', { action: 'off' }); is('alerts can be switched off', !(await state()).alerts.on); await ask('alerts', 'POST', { action: 'topic' }); is('the name can be changed', (await ask('alerts')).j.topic !== a.topic);

  // Now playing and downloads
  const con = (type, more) => ask('connect', 'POST', { type, url: at + '/' + { jellyfin: 'jf', qbittorrent: 'qb', transmission: 'tr', sabnzbd: 'sab', plex: 'px' }[type], ...more });
  is('a wrong key is refused', /not right/.test((await con('jellyfin', { key: 'bad' })).b) && /not right/.test((await con('qbittorrent', { user: 'me', key: 'x' })).b) && /not right/.test((await con('sabnzbd', { key: 'x' })).b)); is('unknown apps are refused', (await con('constructor')).s === 400); r = await ask('connect', 'POST', { type: 'plex' }); is('an app that is not here needs an address', /type its address/.test(r.b), r.b);
  const all = [await con('jellyfin', { key: 'good' }), await con('qbittorrent', { user: 'me', key: 'pa&ss' }), await con('transmission'), await con('sabnzbd', { key: 'k1' }), await con('plex', { key: 'px1' })]; is('five apps connect', all.every((x) => x.s === 200), all.map((x) => x.b).join()); is('not twice', (await con('jellyfin', { key: 'good' })).s === 400);
  let st = await ask('state'); const it = st.j.now.items; is('it shows who plays what', it.some((x) => x.app === 'Jellyfin' && x.title === 'Boats: Part <1>' && x.who === 'Anna' && x.pct === 25) && it.some((x) => x.app === 'Plex' && x.paused) && it.filter((x) => x.app === 'Jellyfin').length === 1, JSON.stringify(it)); is('and the downloads', it.filter((x) => x.kind === 'load').length === 3 && it.some((x) => x.app === 'qBittorrent' && x.pct === 40 && x.left === 600));
  is('keys never reach the page', !/good|pa&ss|px1|"k1"/.test(st.b)); is('one sign-in at qBittorrent is enough', logins === 2, logins); playing = false; is('it goes away when it stops', !!(await until(async () => !(await state()).now.items.some((x) => x.app === 'Jellyfin'), 15)));
  await ask('connect/' + (await state()).now.apps[0].id, 'DELETE'); is('disconnect', (await state()).now.apps.length === 4);

  // Restart
  const wish = D + '/run/restart-wanted'; is('a restart needs the password', (await ask('restart', 'POST', { password: 'no' })).s === 403 && !fs.existsSync(wish)); r = await ask('restart', 'POST', { password: PW }); is('without the server part it says what to do', /sudo reboot/.test(r.b) && !fs.existsSync(wish), r.b);
  let told = ''; const unit = setInterval(() => { try { told = fs.readFileSync(wish, 'utf8'); if (told) fs.rmSync(wish); } catch { /* not yet */ } }, 50); r = await ask('restart', 'POST', { password: PW }); clearInterval(unit); is('the button asks the server to restart', r.s === 200 && Math.abs(Number(told) - Date.now() / 1000) < 10, r.b + told);
  }
} catch (e) { bad++; console.log('FAIL ', e.stack); }
other.close(); web.kill(); fs.writeFileSync(D + '/stop', ''); await wait(700); fs.rmSync(D, { recursive: true, force: true });
console.log(bad ? `${bad} FAILED` : 'ALL PASSED'); process.exit(bad ? 1 : 0);
