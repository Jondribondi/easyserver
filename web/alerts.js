'use strict';
// Tells the owner's phone when something is wrong, and when it is fixed again. Uses ntfy (https://ntfy.sh).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = ({ DATA, config, keep, state, Bad, SPEED }) => {
  const FILE = path.join(DATA, 'alerts.json'), MIN = 60000 / SPEED;
  const PUBLIC = 'https://ntfy.sh';
  let memory = { active: {}, seen: [], boot: 0, beat: 0, told: '', oom: null, writable: [] };
  try { memory = { ...memory, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first start */ }
  const store = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(memory), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); };
  const waiting = new Map(); // key -> first seen
  let failed = '';
  // The name of the channel is the only secret, so it is long, and easy to type on a phone.
  const newTopic = () => 'easyserver-' + Array.from({ length: 14 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[crypto.randomInt(31)]).join('');
  const conf = () => (config.alerts ||= { on: false, via: 'public', address: '', topic: newTopic(), quiet: [] });

  const own = () => { const a = state().apps.find((x) => x.id === 'ntfy'); return a ? a.port : 0; };
  function base(a) {
    if (a.via === 'public') return PUBLIC;
    if (a.via === 'other') return a.address;
    if (!own()) throw new Error('ntfy is not installed on this server any more');
    return 'http://127.0.0.1:' + own();
  }
  async function tell(message, title = config.name) {
    try {
      const a = conf();
      const r = await fetch(base(a), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: a.topic, title, message }) });
      if (!r.ok) throw new Error(r.status === 429 ? 'ntfy asks to wait, because it got too many messages' : 'ntfy answered ' + r.status);
      failed = ''; return true;
    } catch (e) { failed = e.name === 'TimeoutError' || e.message === 'fetch failed' ? 'ntfy does not answer' : e.message; return false; }
  }

  const size = (b) => (b >= 1e12 ? (b / 1024 ** 4).toFixed(1) + ' TB' : Math.round(b / 1024 ** 3 * 10) / 10 + ' GB');
  const muted = (kind) => conf().quiet.includes('kind:' + kind);
  // Things that happen once, such as wrong passwords. Kept until they are sent, and not repeated for an hour.
  const events = [], last = new Map();
  function event(kind, key, text) { if (!conf().on || muted(kind) || Date.now() - (last.get(key) || 0) < 60 * MIN) return; last.set(key, Date.now()); if (events.length < 20) events.push(text); }
  // An app that starts and stops all the time is "running" half of the time, so look at the last quarter of an hour.
  const falls = new Map();
  function unsteady(c) { const t = (falls.get(c.name) || []).filter((x) => Date.now() - x < 15 * MIN); if (c.state === 'restarting') t.push(Date.now()); if (c.state === 'exited') t.length = 0; falls.set(c.name, t); return t.length >= 4 && Date.now() - t[t.length - 1] < 5 * MIN; }
  const say = (id) => (state().sites.find((s) => s.app === id) || { name: id }).name;
  const nice = (s, name) => (s.sites.find((x) => x.app === name || x.container === name) || { name: name.replace(/^./, (c) => c.toUpperCase()) }).name;
  function problems() {
    const s = state(), out = new Map();
    const add = (kind, key, text, fixed = '', hold = 0) => { if (!muted(kind)) out.set(key, { kind, text, fixed, hold }); };
    const hot = (key, now, max) => now >= max - (memory.active[key] ? 5 : 0);
    if (s.stats) {
      for (const d of s.stats.disks) {
        const p = Math.round(100 * d.used / d.total), key = 'disk:' + d.mount, name = d.mount === '/' ? 'The system disk' : `The disk ${d.mount}`;
        const free = size(d.total - d.used);
        if (p >= 90 || (memory.active[key] && p >= 88)) add('disk', key, `${name} is ${p}% full, with ${free} left.`, `${name} has space again.`);
        if (p >= 97 || (memory.active['last:' + d.mount] && p >= 96)) add('disk', 'last:' + d.mount, `${name} has almost no space left: ${free}. Apps can stop working.`);
        if (d.files >= 95) add('disk', 'files:' + d.mount, `${name} holds almost as many files as it can. Remove small files you do not need.`, `${name} has room for files again.`);
        // Linux stops writing to a disk that gives errors.
        if (!d.readOnly) { if (!memory.writable.includes(d.mount)) { memory.writable.push(d.mount); store(); } } else if (memory.writable.includes(d.mount)) add('disk', 'locked:' + d.mount, `Nothing can be written to ${d.mount === '/' ? 'the system disk' : d.mount} any more. The disk may be failing.`, `${name} can be written to again.`, MIN);
      }
      const g = s.stats.signs || { errors: [], raid: [], hot: [] };
      for (const x of g.errors) add('disk', 'errors:' + x, `Linux found errors on the disk ${x}. Make a backup, and let the disk be checked.`);
      for (const x of g.raid) add('disk', 'raid:' + x, `The disk group ${x} has lost a disk. Your files are still there, but replace that disk soon.`, `The disk group ${x} is complete again.`);
      if (hot('hot', s.stats.cpu.temp, 90)) add('heat', 'hot', `The processor is ${Math.round(s.stats.cpu.temp)} °C. Check the fan and the dust.`, 'The processor has cooled down.', 2 * MIN);
      s.stats.gpus.forEach((x, i) => { if (hot('gpu:' + i, x.temp, 85)) add('heat', 'gpu:' + i, `The graphics card is ${Math.round(x.temp)} °C. Check its fan.`, 'The graphics card has cooled down.', 2 * MIN); });
      for (const x of g.hot) if (hot('drive:' + x.id, x.temp, x.kind === 'nvme' ? 78 : 55)) add('heat', 'drive:' + x.id, `A disk is ${Math.round(x.temp)} °C. That is too hot for ${x.kind === 'nvme' ? 'an SSD' : 'a hard disk'}.`, 'The disk has cooled down.', 5 * MIN);
      const m = s.stats.mem, full = m.total ? 100 * m.used / m.total : 0;
      // With a swap file, Linux moves things to the disk and stays just below full. The server is slow by then.
      const swapped = m.swapTotal ? 100 * m.swapUsed / m.swapTotal : 0;
      if (full >= 92 || (full >= 84 && swapped >= 25) || (memory.active.memory && full >= 80)) { const top = [...s.stats.containers].sort((a, b) => (b.mem || 0) - (a.mem || 0))[0]; add('memory', 'memory', `The memory is almost full: ${Math.round(full)}%, with ${size(m.total - m.used)} left.${top && top.mem ? ` ${nice(s, top.name)} uses the most, ${size(top.mem)}.` : ''}`, 'There is enough memory again.', 5 * MIN); }
      if (s.stats.load[2] > s.stats.cpu.cores * 1.5) add('memory', 'load', 'The server has had more work than it can do for a long time. Look at Running on the site.', 'The server can keep up again.', 15 * MIN);
      const oom = typeof g.oom === 'number'; // not known in the first seconds
      if (oom && memory.oom !== null && g.oom > memory.oom) event('memory', 'oom', 'The memory ran out, and Linux stopped a program. If this happens often, switch off an app or add memory.');
      if (oom && g.oom !== memory.oom) { memory.oom = g.oom; store(); }
      if (g.restartSince && Date.now() - g.restartSince > 3 * 864e5) add('update', 'restart', 'Linux has installed security updates that need a restart. Open Settings, then Restart.');
      // Apps need a while after a start. Apps that are switched off, or being worked on, are no problem.
      if (s.stats.uptime > 600) for (const x of s.sites) {
        const key = 'site:' + x.id;
        if (x.up) { if (!memory.seen.includes(x.id)) { memory.seen.push(x.id); store(); } continue; }
        if (x.up === false && x.state !== 'off' && memory.seen.includes(x.id) && !s.working.includes(x.app) && !conf().quiet.includes(x.id)) add('apps', key, `${x.name} does not answer.`, `${x.name} answers again.`, 3 * MIN);
      }
      for (const c of s.stats.containers) {
        const x = s.sites.find((y) => y.app === c.name || y.container === c.name), loop = unsteady(c);
        if (/^easyserver-disks$/.test(c.name) || (x && (out.has('site:' + x.id) || memory.active['site:' + x.id] || conf().quiet.includes(x.id) || s.working.includes(x.app)))) continue;
        if (loop) add('apps', 'loop:' + c.name, `${nice(s, c.name)} stops and starts again all the time.`, `${nice(s, c.name)} runs normally again.`);
        else if (/\(unhealthy\)/.test(c.status)) add('apps', 'ill:' + c.name, `${nice(s, c.name)} runs, but says that something is wrong with it.`, `${nice(s, c.name)} is healthy again.`, 10 * MIN);
      }
    }
    for (const x of s.health || []) if (x.bad) add('disk', 'smart:' + x.dev, `The disk ${x.model || x.dev}${x.model ? ` (${x.dev})` : ''} ${x.bad}.`);
    const l = s.backup && s.backup.last;
    if (s.backup && s.backup.on && l && (l.error || l.failed.length)) add('backup', 'backup', l.error ? `The backup did not work. ${l.error}` : `The backup of ${l.failed.map((x) => say(x.id)).join(', ')} did not work. ${l.failed[0].error}`, 'The backup works again.');
    const days = s.safe && s.safe.expiry ? Math.round((s.safe.expiry - Date.now()) / 864e5) : 99;
    if (days < 14) add('access', 'expiry', `Tailscale signs this server out in ${Math.max(0, days)} days. Open Settings, then Security.`);
    return out;
  }
  // No news is not the same as fixed, for example right after a start.
  function unsure(key) {
    const s = state();
    if (key === 'backup') return !s.backup;
    if (key === 'expiry') return !s.safe;
    if (key.startsWith('smart:')) return !s.health;
    if (!s.stats) return true;
    if (/^(disk|last|files|locked):/.test(key)) return !s.stats.disks.some((d) => key.endsWith(':' + d.mount)); // not connected now
    if (!key.startsWith('site:')) return false;
    const x = s.sites.find((y) => 'site:' + y.id === key);
    return s.sites.length ? !!x && x.up !== true && x.state !== 'off' && !conf().quiet.includes(x.id) : true;
  }
  const span = (ms) => { const m = Math.round(ms / 60000), h = Math.round(m / 60); return m < 90 ? `${Math.max(1, m)} minute${m > 1 ? 's' : ''}` : h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`; };
  async function started() {
    const s = state().stats; if (!s) return;
    const boot = Date.now() - s.uptime * 1000, before = memory.boot, beat = memory.beat;
    memory.beat = Date.now();
    if (!before || Math.abs(boot - before) < 120000) { if (!before) memory.boot = boot; return; }
    if (conf().on && !(await tell(`The server has started again.${beat && boot - beat > 180000 ? ` It was off for about ${span(boot - beat)}.` : ''}`))) return;
    memory.boot = boot; store();
  }
  let busy = false;
  async function watch() {
    if (busy) return;
    busy = true;
    try {
      await started();
      const list = problems(), now = Date.now(); let dirty = false;
      if (!conf().on) { waiting.clear(); events.length = 0; if (Object.keys(memory.active).length) { memory.active = {}; store(); } return; }
      for (const [key, p] of list) {
        if (memory.active[key]) { if (memory.active[key].text !== p.text) { memory.active[key].text = p.text; dirty = true; } continue; }
        if (!waiting.has(key)) waiting.set(key, now);
        if (now - waiting.get(key) < p.hold) continue;
        if (!(await tell(p.text))) continue; // tried again on the next round
        memory.active[key] = { kind: p.kind, text: p.text, fixed: p.fixed, at: now }; dirty = true;
      }
      for (const key of waiting.keys()) if (!list.has(key)) waiting.delete(key);
      for (const [key, a] of Object.entries(memory.active)) {
        if (list.has(key) || unsure(key)) continue;
        // An app that was switched off or removed is not "running normally again".
        const gone = /^(loop|ill):/.test(key) && !state().stats.containers.some((c) => key.endsWith(':' + c.name) && c.state === 'running');
        if (a.fixed && !gone && !(await tell(a.fixed))) continue;
        const x = key.startsWith('site:') && state().sites.find((y) => 'site:' + y.id === key); if (x) falls.delete(x.app || x.container); // a fresh start for an app that is fixed
        delete memory.active[key]; dirty = true;
      }
      while (events.length && await tell(events[0])) events.shift();
      const v = state().version;
      if (v && !muted('update') && memory.told !== v && await tell(`EasyServer ${v} is ready. Open the site to update.`)) { memory.told = v; dirty = true; }
      if (dirty) store();
    } catch (e) { console.error('alerts:', e.message); } finally { busy = false; }
  }
  setInterval(watch, 20000 / SPEED).unref();
  setInterval(() => { try { store(); } catch (e) { console.error('alerts:', e.message); } }, 60000).unref(); // remembers when the server was last on

  return {
    event,
    stop: () => { if (memory.beat) memory.beat = Date.now(); store(); },
    brief: () => ({ on: conf().on, failed, active: Object.values(memory.active).map((a) => a.text) }),
    view: () => { const a = conf(); return { on: a.on, via: a.via, address: a.address, topic: a.topic, quiet: a.quiet, own: own(), failed, active: Object.values(memory.active).map((x) => x.text) }; },
    async set(b) {
      const a = conf();
      if (b.action === 'off') { a.on = false; failed = ''; return keep(); }
      if (b.action === 'topic') { a.topic = newTopic(); a.on = false; return keep(); }
      if (b.action === 'quiet') { a.quiet = (Array.isArray(b.quiet) ? b.quiet : []).map(String).slice(0, 200); for (const k of Object.keys(memory.active)) if (muted(memory.active[k].kind) || a.quiet.includes(k.replace(/^site:/, ''))) delete memory.active[k]; return keep(); }
      if (b.action !== 'on') throw new Bad('Bad request.');
      if (!['public', 'own', 'other'].includes(b.via)) throw new Bad('Choose which ntfy to use.');
      let address = '';
      if (b.via === 'other') {
        address = String(b.address || '').trim(); if (address && !/^https?:\/\//i.test(address)) address = 'https://' + address;
        let u; try { u = new URL(address); } catch { throw new Bad('That address does not work. Example: https://ntfy.example.com'); }
        if (u.username || u.password) throw new Bad('Leave the name and password out of the address.');
        address = u.origin;
      }
      const was = { via: a.via, address: a.address, on: a.on };
      Object.assign(a, { via: b.via, address: address || a.address, on: true });
      if (!(await tell('This is a test. Alerts from your server arrive like this.'))) { const why = failed; Object.assign(a, was); failed = ''; throw new Bad(`The test message was not sent: ${why}.`); }
      keep();
    },
  };
};
