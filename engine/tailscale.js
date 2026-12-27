'use strict';
// "Secure this server": the Tailscale connection, and closing the server to everybody else.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const IMAGE = 'tailscale/tailscale:stable';
module.exports = ({ docker, Say, plain, sleep, APPS, HOST, RUN, OWN_PORT, LIST, installed, portsOf, more }) => {
  const DIR = path.join(APPS, '.tailscale'); // the same path inside and outside
  const LOCK = path.join(RUN, 'locked');
  const CONF = path.join(DIR, 'easyserver.json');
  const byId = new Map(LIST.apps.map((a) => [a.id, a]));
  const conf = () => { try { return JSON.parse(fs.readFileSync(CONF, 'utf8')); } catch { return null; } };
  const setConf = (o) => { fs.writeFileSync(CONF + '.tmp', JSON.stringify(o, null, 2), { mode: 0o600 }); fs.renameSync(CONF + '.tmp', CONF); };
  const locked = () => fs.existsSync(LOCK);
  const compose = (args, min) => docker(['compose', '--project-directory', DIR, '-p', 'es-tailscale', ...args], min);
  const ownSocket = () => fs.existsSync(path.join(HOST, 'run/tailscale/tailscaled.sock')); // Tailscale installed on the server itself

  const RUN_OUT = path.join(path.dirname(APPS), 'run');
  const yml = (own) => `# Made by EasyServer. Changes here are lost.
services:
${own ? '' : `  tailscale:
    image: ${IMAGE}
    container_name: easyserver-tailscale
    entrypoint: ["tailscaled", "--statedir=/var/lib/tailscale", "--tun=tailscale0"]
    network_mode: host
    environment: { TS_DEBUG_FIREWALL_MODE: nftables }
    devices: [/dev/net/tun]
    cap_drop: [ALL]
    cap_add: [NET_ADMIN, NET_RAW]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 256m
    restart: unless-stopped
    volumes: ["./state:/var/lib/tailscale"]
`}  guard:
    image: ${IMAGE}
    container_name: easyserver-guard
    entrypoint: ["sh", "/guard.sh"]
    network_mode: host
    read_only: true
    tmpfs: [/tmp, /run]
    cap_drop: [ALL]
    cap_add: [NET_ADMIN, NET_RAW]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 64m
    restart: unless-stopped
    volumes: ["./guard.sh:/guard.sh:ro", "./guard:/guard", "${RUN_OUT}:/run/easyserver:ro"]
`;
  const ts = (args, min = 1) => (conf().own ? docker(['run', '--rm', '--network', 'none', '-v', '/run/tailscale:/var/run/tailscale', '--entrypoint', 'tailscale', IMAGE, ...args], min) : docker(['exec', 'easyserver-tailscale', 'tailscale', ...args], min));

  let cache = { at: 0, v: null };
  async function status(age = 0) {
    if (!conf()) return { state: 'none', own: ownSocket() };
    if (cache.v && Date.now() - cache.at < age) return cache.v;
    let v;
    try {
      const s = JSON.parse(await ts(['status', '--json'])), me = s.Self || {}, on = s.BackendState === 'Running';
      const url = /^https:\/\/login\.tailscale\.com\/[\w/-]+$/.test(s.AuthURL || '') ? s.AuthURL : '';
      v = { own: conf().own, state: { Running: 'on', NeedsMachineAuth: 'approve', Stopped: 'stopped', Starting: 'starting', NoState: 'starting' }[s.BackendState] || 'signin', url,
        ip: on ? (me.TailscaleIPs || s.TailscaleIPs || []).find((x) => /^100\./.test(x)) || '' : '', name: on ? String(me.DNSName || '').split('.')[0] : '',
        online: on && me.Online !== false, expiry: on && me.KeyExpiry ? Date.parse(me.KeyExpiry) || null : null, devices: Object.values(s.Peer || {}).length };
    } catch (e) { console.error('tailscale:', e.message); v = { own: conf().own, state: 'broken' }; }
    cache = { at: Date.now(), v }; return v;
  }

  // ---------- Which ports are closed ----------
  const isOpen = (id) => { const o = (conf() || {}).open || {}; return o[id] ?? !!byId.get(id).home; };
  async function closedList() {
    const out = new Set(['site ' + OWN_PORT, ...more()]);
    for (const id of installed()) if (!isOpen(id)) for (const p of await portsOf(id)) out.add(p);
    return [...out].join('\n') + '\n';
  }
  const applied = () => { try { return fs.readFileSync(path.join(DIR, 'guard', 'applied'), 'utf8').trim(); } catch { return ''; } };
  // Resolves when the guard says that it is done, so an app never starts with an open door.
  async function fence() {
    if (!locked()) return;
    const text = await closedList(), sum = crypto.createHash('md5').update(text).digest('hex');
    if (fs.readFileSync(LOCK, 'utf8') !== text) writeLock(text);
    for (let i = 0; i < 80; i++) { if (applied() === sum) return; await sleep(250); }
    throw new Say('The guard that keeps other visitors out does not answer. Try: sudo easyserver restart');
  }
  const writeLock = (text) => { fs.writeFileSync(LOCK + '.tmp', text, { mode: 0o640 }); fs.renameSync(LOCK + '.tmp', LOCK); };

  // ---------- Connecting ----------
  let busy = '', error = '';
  async function connect() {
    const had = conf(), own = had ? had.own : ownSocket();
    if (!own && !had && os.networkInterfaces().tailscale0) throw new Say('Tailscale already runs on this server in another way, so EasyServer cannot add it.');
    if (!own && !fs.existsSync(path.join(HOST, 'dev/net/tun'))) throw new Say('This server cannot make a Tailscale connection, because /dev/net/tun is missing. On a rented or virtual server, ask for "TUN" to be switched on.');
    busy = 'Downloading Tailscale'; await docker(['pull', '--quiet', IMAGE], 20);
    busy = 'Starting Tailscale';
    fs.mkdirSync(path.join(DIR, 'guard'), { recursive: true, mode: 0o700 }); fs.mkdirSync(path.join(DIR, 'state'), { recursive: true, mode: 0o700 });
    refreshFiles(own); if (!had) setConf({ own, open: {} });
    try { await compose(['up', '-d', '--remove-orphans'], 5); } catch (e) { if (!had) { await compose(['down'], 2).catch(() => {}); fs.rmSync(CONF, { force: true }); } throw e; }
    let s; for (let i = 0; i < 40; i++) { s = await status(); if (!/starting|broken/.test(s.state)) break; await sleep(500); }
    if (/starting|broken/.test(s.state)) throw new Say('Tailscale did not start. Try again in a minute.');
    if (s.state === 'on' || s.state === 'approve') return;
    if (own) throw new Say('Tailscale is on this server, but it is not signed in. Run this on the server: sudo tailscale up');
    busy = 'Asking for a sign-in link';
    await docker(['exec', '-d', 'easyserver-tailscale', 'tailscale', 'up', '--accept-dns=false'], 1);
    for (let i = 0; i < 60; i++) { s = await status(); if (s.url || s.state === 'on') return; await sleep(500); }
    throw new Say('Tailscale gave no sign-in link. Check that the server has internet, then try again.');
  }
  function refreshFiles(own) {
    fs.writeFileSync(path.join(DIR, 'docker-compose.yml'), yml(own), { mode: 0o600 });
    fs.copyFileSync(path.join(__dirname, 'guard.sh'), path.join(DIR, 'guard.sh'));
  }
  const job = (fn) => { if (busy) throw new Say('Tailscale is already busy.'); busy = 'Working'; error = ''; fn().catch((e) => { error = plain(e); }).finally(() => { busy = ''; cache.at = 0; }); };
  const must = async () => { const s = await status(); if (s.state !== 'on') throw new Say('Tailscale is not connected yet.'); return s; };
  const choose = (open) => { const c = conf(); if (open && typeof open === 'object') c.open = Object.fromEntries(installed().map((id) => [id, open[id] === true])); setConf(c); };

  const DO = {
    connect: async () => job(connect),
    update: async () => { if (!conf()) throw new Say('Tailscale is not connected yet.'); job(async () => { busy = 'Updating Tailscale'; await docker(['pull', '--quiet', IMAGE], 20); refreshFiles(conf().own); await compose(['up', '-d', '--remove-orphans', '--force-recreate'], 5); }); },
    async lock(open) {
      await must(); choose(open);
      const was = locked();
      if (!was) writeLock('site ' + OWN_PORT + '\n');
      try { await fence(); } catch (e) { if (!was) fs.rmSync(LOCK, { force: true }); throw e; }
    },
    async unlock() { fs.rmSync(LOCK, { force: true }); },
    async disconnect() {
      if (locked()) throw new Say('Open the server again first. Then you can disconnect Tailscale.');
      if (!conf()) return;
      // A moment for the answer to reach a visitor who came through Tailscale.
      job(async () => {
        busy = 'Disconnecting'; await sleep(1500);
        if (!conf().own) await ts(['logout']).catch((e) => console.error(e.message));
        await compose(['down'], 2); fs.rmSync(DIR, { recursive: true, force: true });
      });
    },
  };
  // After an update of EasyServer, or when apps changed while the engine was away.
  async function begin() {
    if (!conf()) { if (locked()) console.error('Locked, but Tailscale is not set up. Open it with: sudo easyserver unlock'); return; }
    const old = (() => { try { return fs.readFileSync(path.join(DIR, 'guard.sh'), 'utf8'); } catch { return ''; } })();
    refreshFiles(conf().own);
    await compose(['up', '-d', '--remove-orphans'], 5);
    if (old !== fs.readFileSync(path.join(DIR, 'guard.sh'), 'utf8')) await docker(['restart', '-t', '3', 'easyserver-guard'], 1);
    await fence();
  }
  return {
    fence, begin, locked, busy: () => !!busy,
    brief: () => { if (conf() && Date.now() - cache.at > 300000) { cache.at = Date.now(); const v = cache.v; status().catch(() => { cache.v = v; }); } const v = cache.v || {}; return { locked: locked(), state: conf() ? v.state || '' : 'none', expiry: v.expiry || null }; },
    routes: {
      '/secure': async () => ({ ...(await status(1000)), busy, error, locked: locked(), apps: installed().map((id) => ({ id, open: isOpen(id) })) }),
      '/secure-do': async (b) => { if (!Object.hasOwn(DO, b.action)) throw new Say('That is not possible.'); await DO[b.action](b.open); return { ok: true }; },
    },
  };
};
