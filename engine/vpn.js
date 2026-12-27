'use strict';
// Torrents through a VPN. qBittorrent then has no network of its own, only that of the VPN container next to it
// (Gluetun). When the VPN is not connected nothing gets out, so the address of the home is never shown by accident.
// The setup of the VPN is in the .env file of qBittorrent, so it goes along with a backup and a move.
const dns = require('dns');

const ID = 'qbittorrent', BOX = 'qbittorrent-vpn', IMAGE = 'qmcgaw/gluetun:v3';
const KEYS = ['PROVIDER', 'KIND', 'KEY', 'SERVER_KEY', 'SHARED_KEY', 'ADDRESS', 'SERVER', 'SERVER_PORT', 'USER', 'PASSWORD', 'COUNTRY', 'REGION'].map((k) => 'VPN_' + k);
// Providers that work with only a name and a password. The value says how they call a country.
const PROVIDERS = { nordvpn: 'COUNTRY', 'private internet access': 'REGION', protonvpn: 'COUNTRY', surfshark: 'COUNTRY', expressvpn: 'COUNTRY', ipvanish: 'COUNTRY', purevpn: 'COUNTRY', fastestvpn: 'COUNTRY', torguard: 'COUNTRY' };
const KEY = /^[A-Za-z0-9+/]{43}=$/, IP4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/;

// Reads the WireGuard file that a provider gives.
async function readConf(text, Say, look = (h) => dns.promises.lookup(h, { family: 4 }).then((r) => r.address)) {
  const o = { interface: {}, peer: {} }; let at = null, peers = 0;
  for (const l of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const s = /^\s*\[(\w+)\]/.exec(l), m = /^\s*(\w+)\s*=\s*(.*?)\s*(?:#.*)?$/.exec(l);
    if (s) { at = s[1].toLowerCase(); if (at === 'peer' && ++peers > 1) at = null; } else if (m && o[at]) { const k = m[1].toLowerCase(); o[at][k] = k in o[at] ? `${o[at][k]},${m[2]}` : m[2]; }
  }
  const { interface: i, peer: p } = o;
  if (!i.privatekey || !p.publickey || !p.endpoint) throw new Say('That is not a complete WireGuard file. It has a part [Interface] and a part [Peer]. Paste all of it.');
  if (!KEY.test(i.privatekey) || !KEY.test(p.publickey) || (p.presharedkey && !KEY.test(p.presharedkey))) throw new Say('A key in the file is not complete. Copy the file again.');
  if (i.jc) throw new Say('This file is for AmneziaWG. Choose normal WireGuard at your provider.');
  const address = (i.address || '').split(',').map((x) => x.trim()).filter((x) => IP4.test(x.split('/')[0]) && /^[\d.]+(\/([12]?\d|3[0-2]))?$/.test(x)).map((x) => (x.includes('/') ? x : x + '/32'));
  if (!address.length) throw new Say('There is no usable "Address" in the file.');
  const e = /^([\w.-]+):(\d{1,5})$/.exec(p.endpoint); if (!e || +e[2] < 1 || +e[2] > 65535) throw new Say('The "Endpoint" in the file must be a name or number with a port, such as 193.32.127.66:51820.');
  let server = e[1]; if (!IP4.test(server)) try { server = await look(server); } catch { throw new Say(`The address of the VPN server (${e[1]}) cannot be found. Make a new file at your provider.`); }
  return { VPN_PROVIDER: 'custom', VPN_KIND: 'wireguard', VPN_KEY: i.privatekey, VPN_SERVER_KEY: p.publickey, VPN_SHARED_KEY: p.presharedkey || '', VPN_ADDRESS: address.join(','), VPN_SERVER: server, VPN_SERVER_PORT: e[2] };
}
function readLogin({ provider, user, password, country = '' }, Say) {
  if (!Object.hasOwn(PROVIDERS, provider)) throw new Say('Choose your provider from the list.');
  for (const v of [user, password]) { if (typeof v !== 'string' || !v || v.length > 200) throw new Say('Fill in the name and password.'); if (/['\r\n]/.test(v)) throw new Say('A name or password with the sign \' in it cannot be used here. Choose another password at your provider.'); }
  if (typeof country !== 'string' || !/^[\p{L} .,()-]{0,60}$/u.test(country)) throw new Say('Write the country in English, such as Netherlands.');
  return { VPN_PROVIDER: provider, VPN_KIND: 'openvpn', VPN_USER: user, VPN_PASSWORD: password, ['VPN_' + PROVIDERS[provider]]: country.trim() };
}

module.exports = ({ Say, plain, sleep, docker, compose, installed, info, setInfo, envOf, dirOf, readFiles, writeFiles, original, waitFor, byId, busy, add }) => {
  const on = () => installed().includes(ID) && !!envOf(ID).VPN_KIND;
  const logs = () => docker(['logs', '--tail', '400', BOX], 1).catch(() => '');
  const without = (env) => env.split('\n').filter((l) => !KEYS.some((k) => l.startsWith(k + '='))).join('\n').replace(/\n*$/, '\n');
  // Why it does not connect, from the messages of the VPN itself.
  function reason(t, e) {
    if (/dev\/net\/tun|operation not permitted.*tun|tun.*(no such device|does not exist)/i.test(e + t)) return 'This server does not allow VPN connections. On a rented or virtual server, its owner must switch on "TUN".';
    if (/AUTH_FAILED|auth(entication)?[ -]fail|credentials/i.test(t)) return 'The provider did not accept the name and password. Many providers have a separate name and password for this, often called "service credentials" or "manual setup".';
    if (/(country|countries|region)[^\n]*(not valid|invalid|not one of|choices)|no server found/i.test(t)) return 'Your provider has no servers in that country, or calls it something else. Leave the country empty to try it.';
    if (/ERROR|unhealthy|healthcheck|timeout/i.test(e + t)) return 'The VPN server does not answer. The file or password may be old, so make a new one at your provider and try again.';
    return plain(new Error(e));
  }
  async function work(job) {
    const i = info(ID), dir = dirOf(ID), old = readFiles(dir), set = job.set, was = on(); delete job.set;
    if (!i) throw new Say('qBittorrent is not installed.');
    if (set) { job.step = 'Downloading the VPN'; await docker(['pull', '-q', IMAGE], 20); }
    job.step = set ? 'Connecting the VPN' : 'Switching the VPN off';
    try {
      await compose(ID, ['down', '--timeout', '30'], 3); // the page keeps its port, so the old one must go first
      writeFiles(dir, { yml: old.yml, env: without(old.env) + (set ? KEYS.map((k) => `${k}='${set[k] || ''}'`).join('\n') + '\n' : '') });
      writeFiles(dir, { yml: original(ID), env: readFiles(dir).env }); // which setup it is depends on the values
      await compose(ID, ['up', '-d', '--remove-orphans'], 5);
      job.step = 'Waiting for its page'; await waitFor(byId.get(ID), i.port);
      setInfo(ID, { ...i, edited: false });
    } catch (e) {
      const why = set ? reason(await logs(), String(e.message)) : plain(e); console.error('vpn:', String(e.message).slice(-300));
      job.step = 'Putting the earlier setup back';
      await compose(ID, ['down', '--timeout', '30'], 3).catch(() => {});
      writeFiles(dir, old); await compose(ID, ['up', '-d', '--remove-orphans'], 5).catch((x) => console.error('vpn back:', x.message));
      throw new Say(`${why} ${was ? 'The earlier VPN setup is back.' : 'Torrents run without a VPN now, as before.'}`);
    }
  }
  async function act(b) {
    if (!installed().includes(ID)) throw new Say('Only qBittorrent needs a VPN, and it is not installed.');
    if (info(ID).edited) throw new Say('You changed the setup file of qBittorrent yourself, and this would replace it. Choose "How EasyServer made it" in its editor first.');
    if (b.off) { if (!on()) throw new Say('There is no VPN.'); return add({ id: ID, action: 'vpn', set: null }); }
    if (typeof b.conf === 'string' && b.conf.length > 10000) throw new Say('That file is too long.');
    add({ id: ID, action: 'vpn', set: b.conf ? await readConf(b.conf, Say) : readLogin(b, Say) });
  }
  async function status() {
    if (!on()) return { on: false };
    const [health, ip, t] = await Promise.all([docker(['inspect', '-f', '{{.State.Health.Status}}', BOX], 1).catch(() => ''), docker(['exec', BOX, 'cat', '/tmp/gluetun/ip'], 1).catch(() => ''), logs()]);
    const place = [...t.matchAll(/Public IP address is (\S+) \(([^,)]+)/g)].pop();
    return { on: true, ok: health.trim() === 'healthy', ip: ip.trim().slice(0, 45), country: place && place[1] === ip.trim() ? place[2].slice(0, 60) : '' };
  }
  // When the VPN container was started again, qBittorrent still holds on to the network that is gone. After a restart
  // of the server it can also come first, and then Docker does not try again.
  async function tend() {
    if (!on() || busy()) return;
    const [a, b] = (await docker(['inspect', '-f', '{{.State.Running}}|{{.State.StartedAt}}|{{.State.Error}}', BOX, ID], 1)).trim().split('\n').map((l) => l.split('|'));
    if (!b || a[0] !== 'true') return;
    if (b[0] === 'true' ? Date.parse(b[1]) < Date.parse(a[1]) : /join network|network namespace|No such container/i.test(b[2])) { await docker(['restart', ID], 2); console.log('qBittorrent is started again: the VPN has a new connection'); }
  }
  async function begin() { for (;;) { await sleep(15000); await tend().catch((e) => console.error('vpn:', String(e.message).slice(-200))); } }
  return { on, box: (id) => (id === ID && on() ? [BOX] : []), work, act, status, begin, tend, ID };
};
Object.assign(module.exports, { readConf, readLogin, PROVIDERS });
