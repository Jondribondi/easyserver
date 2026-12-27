// Tests the VPN for torrents, with a pretend Docker: node test/vpn.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module';
const need = createRequire(import.meta.url), here = import.meta.dirname, make = need('../engine/vpn.js'), { readConf, readLogin } = make;
let bad = 0; const is = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok   ' : 'FAIL ', what, ok ? '' : more); };
class Say extends Error {}
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'esv-')), K = 'wOEI9rqqbDwnN8/Bpp22sVz48T71vJ4fYmFWujulwUU=', P = 'wAUaJMhAq3NFutLHIdF8AN0B5WG8RndfQKLPTEDHal0=';
const conf = (more = '', end = '193.32.127.66:51820') => `\uFEFF[Interface]\r\n# Device: Fast Fox\r\nPrivateKey = ${K}\r\nAddress = 10.64.1.2/32,fc00:bbbb::1/128\r\nDNS = 10.64.0.1\r\n${more}\r\n[Peer]\r\nPublicKey = ${P}\r\nAllowedIPs = 0.0.0.0/0,::0/0\r\nEndpoint = ${end}\r\n`;
const no = (f) => Promise.resolve().then(f).then(() => 'accepted', (e) => (e instanceof Say ? e.message : 'CRASH ' + e.stack));
const look = async (h) => { if (h === 'gone.example.com') throw new Error('ENOTFOUND'); return '9.9.9.9'; };
try {
  let o = await readConf(conf(), Say, look); is('a WireGuard file is read', o.VPN_PROVIDER === 'custom' && o.VPN_KEY === K && o.VPN_SERVER_KEY === P && o.VPN_ADDRESS === '10.64.1.2/32' && o.VPN_SERVER === '193.32.127.66' && o.VPN_SERVER_PORT === '51820' && o.VPN_SHARED_KEY === '', JSON.stringify(o));
  o = await readConf(conf('', 'nl1.example.com:443'), Say, look); is('the name of a server becomes a number', o.VPN_SERVER === '9.9.9.9' && o.VPN_SERVER_PORT === '443');
  is('a server that is gone', /cannot be found/.test(await no(() => readConf(conf('', 'gone.example.com:1'), Say, look))));
  is('something else is refused', /not a complete/.test(await no(() => readConf('client\nremote x 1194', Say))) && /not a complete/.test(await no(() => readConf('', Say))) && /key in the file/.test(await no(() => readConf(conf().replace(K, 'short'), Say))) && /Amnezia/.test(await no(() => readConf(conf('Jc = 4'), Say))) && /usable "Address"/.test(await no(() => readConf(conf().replace('10.64.1.2/32,', ''), Say))) && /Endpoint/.test(await no(() => readConf(conf('', "1.1.1.1:1' x"), Say))));
  is('two servers in one file: the first counts', (await readConf(conf() + `[Peer]\nPublicKey = ${K}\nEndpoint = 1.1.1.1:1\n`, Say)).VPN_SERVER === '193.32.127.66');
  o = readLogin({ provider: 'nordvpn', user: 'u', password: 'p$a"#', country: ' Iceland ' }, Say); is('a name and password', o.VPN_KIND === 'openvpn' && o.VPN_COUNTRY === 'Iceland' && o.VPN_PASSWORD === 'p$a"#'); is('some call a country a region', readLogin({ provider: 'private internet access', user: 'u', password: 'p' }, Say).VPN_REGION === '');
  is('bad names and passwords are refused', /provider from/.test(await no(() => readLogin({ provider: 'constructor', user: 'u', password: 'p' }, Say))) && /sign '/.test(await no(() => readLogin({ provider: 'nordvpn', user: 'u', password: "a'\nPUID=0" }, Say))) && /Fill in/.test(await no(() => readLogin({ provider: 'nordvpn', user: 'u' }, Say))) && /English/.test(await no(() => readLogin({ provider: 'nordvpn', user: 'u', password: 'p', country: 'x$(y)' }, Say))));

  // on, off, and back when it does not work
  const files = ['docker-compose.yml', '.env'], log = [], jobs = []; let edited = false, refuse = '', said = '', look2 = '';
  const readFiles = () => ({ yml: fs.readFileSync(path.join(D, files[0]), 'utf8'), env: fs.readFileSync(path.join(D, files[1]), 'utf8') }), writeFiles = (d, f) => { fs.writeFileSync(path.join(D, files[0]), f.yml); fs.writeFileSync(path.join(D, files[1]), f.env); };
  const envOf = () => Object.fromEntries(readFiles().env.split('\n').filter(Boolean).map((l) => /^(\w+)='?(.*?)'?$/.exec(l).slice(1)));
  const yml = (v) => fs.readFileSync(path.join(here, `../engine/catalog/qbittorrent${v ? '.vpn' : ''}.yml`), 'utf8'), START = "PORT='8085'\nMEDIA_PASS='secret'\n"; writeFiles(D, { yml: yml(false), env: START });
  const v = make({ Say, plain: (e) => e.message, sleep: () => new Promise(() => {}), dirOf: () => D, readFiles, writeFiles, envOf, installed: () => ['qbittorrent'], info: () => ({ port: 8085, edited }), setInfo: (id, i) => { edited = i.edited; }, byId: new Map(), busy: () => false, waitFor: async () => {}, add: (j) => jobs.push(j),
    original: () => yml(!!envOf().VPN_KIND), compose: async (id, a) => { log.push(`${a[0]} ${/gluetun/.test(readFiles().yml) ? 'vpn' : 'plain'}`); if (a[0] === 'up' && refuse && /gluetun/.test(readFiles().yml)) throw new Error('dependency failed to start: container qbittorrent-vpn is unhealthy'); }, docker: async (a) => { log.push(a.slice(0, 1).concat(a.slice(-1)).join(' ')); return a[0] === 'logs' ? said : a[0] === 'inspect' ? look2 : a[0] === 'exec' ? '5.6.7.8\n' : ''; } });
  await v.act({ conf: conf() }); await v.work(jobs.pop()); is('the VPN is switched on', v.on() && log.join() === 'pull qmcgaw/gluetun:v3,down plain,up vpn' && envOf().VPN_KEY === K && envOf().MEDIA_PASS === 'secret', log.join());
  is('qBittorrent has no network of its own', /network_mode: "service:vpn"/.test(readFiles().yml) && !/6881/.test(readFiles().yml)); is('its values are all known', [...yml(true).matchAll(/\$\{(VPN_\w+)\}/g)].every(([, k]) => k in envOf()));
  is('the VPN container belongs to the app', v.box('qbittorrent').join() === 'qbittorrent-vpn' && !v.box('sonarr').length);
  said = 'INFO [ip getter] Public IP address is 5.6.7.8 (Iceland, Capital Region, Reykjavik - source: ipinfo)'; look2 = 'healthy\n'; const s = await v.status(); is('it says where it comes out', s.on && s.ok && s.ip === '5.6.7.8' && s.country === 'Iceland' && !JSON.stringify(s).includes(K), JSON.stringify(s));
  refuse = 'x'; said = 'AUTH: Received control message: AUTH_FAILED'; await v.act({ provider: 'nordvpn', user: 'u', password: 'wrong' }); let e = await no(() => v.work(jobs.pop())); is('a wrong password brings the earlier VPN back', /did not accept/.test(e) && /earlier VPN setup is back/.test(e) && envOf().VPN_KIND === 'wireguard', e);
  refuse = ''; await v.act({ off: true }); await v.work(jobs.pop()); is('off again, and nothing of it stays', !v.on() && readFiles().env === START && readFiles().yml === yml(false), readFiles().env); is('off twice is refused', /There is no VPN/.test(await no(() => v.act({ off: true }))));
  refuse = 'x'; said = ''; await v.act({ conf: conf() }); e = await no(() => v.work(jobs.pop())); is('a dead server: everything as before', /does not answer/.test(e) && /without a VPN now, as before/.test(e) && readFiles().env === START && !e.includes(K), e);
  edited = true; is('an own setup file is not replaced', /yourself/.test(await no(() => v.act({ conf: conf() })))); edited = false; refuse = '';

  // the VPN container came back alone
  await v.act({ conf: conf() }); await v.work(jobs.pop()); const at = (a, b) => `${a}\n${b}\n`, tried = async (l) => { look2 = l; const n = log.length; await v.tend(); return log.slice(n).some((x) => x === 'restart qbittorrent'); };
  is('all fine: nothing to do', !(await tried(at('true|2026-01-01T00:00:01.5Z|', 'true|2026-01-01T00:00:09.123456789Z|')))); is('a new VPN: qBittorrent starts again', await tried(at('true|2026-01-01T02:00:00Z|', 'true|2026-01-01T00:00:09Z|')));
  is('it came too early after a restart', await tried(at('true|2026-01-01T02:00:00Z|', 'false|2026-01-01T00:00:09Z|cannot join network of a non running container'))); is('switched off stays off', !(await tried(at('false|x|', 'false|x|'))) && !(await tried(at('true|2026-01-01T02:00:00Z|', 'false|2026-01-01T00:00:09Z|'))));
} catch (e) { bad++; console.log('FAIL ', e.stack); }
fs.rmSync(D, { recursive: true, force: true }); console.log(bad ? `${bad} FAILED` : 'ALL PASSED'); process.exit(bad ? 1 : 0);
