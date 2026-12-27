// Tests packing everything into one file, unpacking it on another pretend server, and the names. Linux only: node test/move.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import cp from 'node:child_process'; import { createRequire } from 'node:module';
const here = import.meta.dirname, need = createRequire(import.meta.url); let bad = 0;
const is = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok   ' : 'FAIL ', what, ok ? '' : more); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

// ---------- Names ----------
{
  const m = need('../engine/mdns.js'), D = fs.mkdtempSync(path.join(os.tmpdir(), 'esn-')), files = {};
  is('its own names are known', m.mine(m.own) && m.mine('pihole-' + m.own) && m.mine('pihole.' + m.own)); is('others are left alone', !m.mine('other.local') && !m.mine('a.b.' + m.own) && !m.mine('x' + m.own) && !m.mine('nas-other.local'));
  is('a broken question does no harm', m.answer(Buffer.from([0, 0, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0xc0, 0x0c]), { address: '192.168.1.2', port: 5353 }) === null && m.answer(Buffer.alloc(3), { address: '1.1.1.1', port: 1 }) === null);
  const list = JSON.parse(read(path.join(here, '../engine/catalog/list.json'))), byId = new Map(list.apps.map((a) => [a.id, a])), here80 = { free: true }, log = [];
  fs.mkdirSync(D + '/etc'); fs.writeFileSync(D + '/etc/hostname', 'My-Box\n');
  const make = (apps) => need('../engine/names.js')({ docker: async (a) => { log.push(a.join(' ')); return ''; }, sleep: () => wait(1), APPS: D, NETWORK: 'n', OWN_PORT: 8800, onHost: (p) => D + p, byId, installed: () => apps, info: (id) => ({ port: byId.get(id).port }), original: (id) => read(path.join(here, `../engine/catalog/${id}.yml`)), network: async () => {}, portFree: async () => here80.free,
    readJson: (f) => { try { return JSON.parse(read(f)); } catch { return null; } }, save: (f, o) => fs.writeFileSync(f, JSON.stringify(o)) });
  let n = make(['sonarr', 'homeassistant', 'pihole', 'minecraft']); await n.begin(); const r = JSON.parse(read(D + '/.names/routes/apps.yml')).http;
  is('the site and apps get a name', /Host\(`my-box.local`\)/.test(r.routers.easyserver.rule) && /`sonarr-my-box.local`/.test(r.routers.sonarr.rule) && r.services.sonarr.loadBalancer.servers[0].url === 'http://sonarr:8989', JSON.stringify(r));
  is('Home Assistant is sent to its port', r.middlewares['to-homeassistant'].redirectRegex.replacement === 'http://${1}:8123/${2}'); is('a game has no page', !r.routers.minecraft); is('an app starts at the right page', r.middlewares['start-pihole'].redirectRegex.replacement.endsWith(byId.get('pihole').path));
  is('Traefik has no rights and no Docker', /65534/.test(read(D + '/.names/docker-compose.yml')) && !/docker\.sock/.test(read(D + '/.names/docker-compose.yml')) && n.web());
  here80.free = false; n = make(['sonarr']); await n.begin(); is('a busy web port is left alone', !n.web() && !/traefik/.test(read(D + '/.names/docker-compose.yml')) && n.brief().host === 'my-box');
  await n.routes['/names-set']({ on: false }); is('names can be switched off', n.brief() === null); fs.rmSync(D, { recursive: true });
}

// ---------- Moving ----------
const box = async (name) => {
  const D = fs.mkdtempSync(path.join(os.tmpdir(), `es${name}-`)), env = { ...process.env, TEST_SPEED: '20', PULL_MS: '50', SHIFT: String(200 + (name === 'b' ? 50 : 0)), NO_NAMES: '1', ES_VERSION: '0.6.1', ES_UID: String(process.getuid()), ES_GID: String(process.getgid()) };
  cp.spawn(process.execPath, [path.join(here, 'fake.mjs'), D], { stdio: ['ignore', 'ignore', 'inherit'], env }); const sock = path.join(D, 'engine.sock'); for (let i = 0; i < 100 && !fs.existsSync(sock); i++) await wait(100);
  const ask = (url, b = {}) => new Promise((ok, no) => { const q = http.request({ socketPath: sock, path: url, method: 'POST' }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => ok({ s: r.statusCode, j: JSON.parse(t) })); }); q.on('error', no); q.end(JSON.stringify(b)); });
  const quiet = async () => { for (let i = 0; i < 200; i++) { const j = (await ask('/status')).j.jobs; if (!j.some((x) => /waiting|working/.test(x.state))) return j; await wait(100); } return []; };
  const move = async (b) => { const r = await ask('/move', b); if (r.s !== 200) return r.j.error; const j = await quiet(); return (j.find((x) => x.state === 'failed') || {}).error || ''; };
  fs.mkdirSync(D + '/host/tmp', { recursive: true }); fs.mkdirSync(path.join(D, 'host', D), { recursive: true });
  const data = path.join(D, 'host', D, 'data'); fs.mkdirSync(data); return { D, ask, quiet, move, data, state: () => JSON.parse(read(D + '/cli.json')).containers.map((c) => c.name + ':' + c.State).sort().join() };
};
let a, b, r0;
try {
  a = await box('a'); b = await box('b'); const files = '/mnt/media/easyserver', F = path.join(a.D, 'host', files, 'apps');
  r0 = await a.ask('/install', { ids: ['navidrome', 'mealie', 'nextcloud'], files, timezone: 'UTC' }); const put = await a.quiet(); is('three apps for the test', r0.s === 200 && put.length === 3 && put.every((x) => x.state === 'done'), JSON.stringify([r0.j, put]));
  fs.writeFileSync(F + '/mealie/data/recipes.db', 'pancakes'); fs.mkdirSync(F + '/navidrome/data/deep/er', { recursive: true }); fs.writeFileSync(F + '/navidrome/data/deep/er/x y', 'song'); fs.symlinkSync('recipes.db', F + '/mealie/data/link');
  fs.writeFileSync(a.data + '/config.json', JSON.stringify({ name: 'Old box', storage: files })); fs.writeFileSync(a.data + '/auth.json', '{"old":1}'); fs.writeFileSync(a.data + '/setup-code', 'NO'); fs.writeFileSync(b.data + '/auth.json', '{"new":1}');
  await a.ask('/do', { id: 'navidrome', action: 'stop' }); await a.quiet(); const before = a.state();
  let r = await a.move({ action: 'pack', file: '/nowhere/x.tar.gz', files }); is('a wrong folder is told', /folder does not exist/.test(r), r);
  r = await a.move({ action: 'pack', file: '/tmp/x.tar.gz', files }); const file = a.D + '/host/tmp/x.tar.gz';
  is('everything goes into one file', r === '' && fs.existsSync(file), r); is('only the owner can read it', (fs.statSync(file).mode & 0o777) === 0o600); is('the apps are as they were', a.state() === before, a.state());
  is('nothing is left behind', !fs.existsSync(a.D + '/apps/.stage') && !fs.existsSync(a.D + '/apps/.moving.json') && fs.readdirSync(a.D + '/host/tmp').filter((x) => x !== path.basename(a.D)).join() === 'x.tar.gz', fs.readdirSync(a.D + '/host/tmp').join());
  r = await a.move({ action: 'pack', file: '/tmp/x.tar.gz', files }); is('a file is never replaced', /already a file/.test(r), r);
  r = await a.move({ action: 'unpack', file: '/tmp/x.tar.gz' }); is('a server with apps refuses', /already has apps/.test(r), r);
  fs.writeFileSync(b.D + '/host/tmp/bad.tar.gz', 'hello'); r = await b.move({ action: 'unpack', file: '/tmp/bad.tar.gz' }); is('a strange file is refused', /damaged|not a file/.test(r), r);
  fs.writeFileSync(b.D + '/host/tmp/half.tar.gz', fs.readFileSync(file).subarray(0, fs.statSync(file).size - 400)); r = await b.move({ action: 'unpack', file: '/tmp/half.tar.gz' });
  is('half a file changes nothing', r !== '' && read(b.data + '/auth.json') === '{"new":1}' && !fs.existsSync(b.D + '/apps/mealie') && !fs.existsSync(path.join(b.D, 'host', files, '.moving')), r);
  fs.copyFileSync(file, b.D + '/host/tmp/x.tar.gz'); r = await b.move({ action: 'unpack', file: '/tmp/x.tar.gz' }); is('it unpacks on another server', r === '', r);
  const G = path.join(b.D, 'host', files, 'apps'); is('with the files of the apps', read(G + '/mealie/data/recipes.db') === 'pancakes' && read(G + '/navidrome/data/deep/er/x y') === 'song' && read(G + '/mealie/data/link') === 'pancakes');
  is('an app that was off stays off', /mealie:running/.test(b.state()) && !/navidrome:running/.test(b.state()) && /nextcloud:running/.test(b.state()), b.state());
  is('passwords come along', /DB_PASS='(\w+)'/.exec(read(a.D + '/apps/nextcloud/.env'))[1] === /DB_PASS='(\w+)'/.exec(read(b.D + '/apps/nextcloud/.env'))[1]);
  is('the site has its old password and name', read(b.data + '/auth.json') === '{"old":1}' && JSON.parse(read(b.data + '/config.json')).name === 'Old box' && !fs.existsSync(b.data + '/setup-code'));
} catch (e) { bad++; console.log('FAIL ', e.stack); }
for (const x of [a, b]) if (x) fs.writeFileSync(x.D + '/stop', ''); await wait(700); for (const x of [a, b]) if (x) fs.rmSync(x.D, { recursive: true, force: true });
console.log(bad ? `${bad} FAILED` : 'ALL PASSED'); process.exit(bad ? 1 : 0);
