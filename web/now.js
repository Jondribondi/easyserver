'use strict';
// What is playing and downloading. It only asks while somebody looks at the site. The keys never leave this part.
const crypto = require('crypto');

module.exports = ({ config, keep, portOf, Bad }) => {
  config.apps ||= [];
  const NAMES = { jellyfin: 'Jellyfin', plex: 'Plex', qbittorrent: 'qBittorrent', transmission: 'Transmission', sabnzbd: 'SABnzbd' };
  const cut = (x) => String(x || '').slice(0, 160);
  class Wrong extends Error {} // a wrong key: asking again does not help, and some apps then shut us out
  const at = (a) => { if (a.url) return a.url; const p = portOf(a.type); if (!p) throw new Error('It is not installed on this server any more'); return 'http://127.0.0.1:' + p; };
  async function web(a, path, o = {}) {
    let r;
    try { r = await fetch(at(a) + path, { redirect: 'manual', signal: AbortSignal.timeout(6000), ...o }); } catch (e) { throw new Error(e.name === 'TimeoutError' || e.message === 'fetch failed' ? 'It does not answer' : e.message); }
    const body = await r.text(); if (body.length > 5e6) throw new Error('Its answer is too long');
    return { status: r.status, headers: r.headers, body };
  }
  const need = (r) => {
    if (r.status === 401 || r.status === 403) throw new Wrong('The key or password is not right');
    if (r.status !== 200) throw new Error('It answered ' + r.status);
    try { return JSON.parse(r.body); } catch { throw new Error('Something else answered at this address'); }
  };
  const basic = (a) => (a.user || a.key ? { Authorization: 'Basic ' + Buffer.from(`${a.user}:${a.key}`).toString('base64') } : {});
  const tokens = new Map(); // app -> cookie or session number
  const READ = {
    async jellyfin(a) {
      const j = need(await web(a, '/Sessions?activeWithinSeconds=300', { headers: { Authorization: `MediaBrowser Token="${a.key}"` } }));
      return j.filter((x) => x.NowPlayingItem).map((x) => { const i = x.NowPlayingItem, p = x.PlayState || {}; return { kind: 'play', title: cut(i.SeriesName ? `${i.SeriesName}: ${i.Name}` : i.Name), who: cut(x.UserName), where: cut(x.DeviceName), paused: !!p.IsPaused, pct: i.RunTimeTicks ? 100 * (p.PositionTicks || 0) / i.RunTimeTicks : null }; });
    },
    async plex(a) {
      const j = need(await web(a, '/status/sessions', { headers: { Accept: 'application/json', 'X-Plex-Token': a.key } }));
      return ((j.MediaContainer || {}).Metadata || []).map((m) => ({ kind: 'play', title: cut(m.grandparentTitle ? `${m.grandparentTitle}: ${m.title}` : m.title), who: cut((m.User || {}).title), where: cut((m.Player || {}).title), paused: (m.Player || {}).state === 'paused', pct: m.duration ? 100 * (m.viewOffset || 0) / m.duration : null }));
    },
    async qbittorrent(a) {
      const ask = () => web(a, '/api/v2/torrents/info?filter=downloading', { headers: { Cookie: tokens.get(a) || '' } });
      let r = tokens.has(a) ? await ask() : { status: 403 };
      if (r.status === 403 || r.status === 401) {
        const l = await web(a, '/api/v2/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: at(a) }, body: new URLSearchParams({ username: a.user, password: a.key }).toString() });
        if (l.status === 403) throw new Wrong('qBittorrent refuses for now, after too many wrong passwords. Wait an hour, or restart qBittorrent');
        const c = l.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ');
        if (l.status >= 300 && l.status !== 401) throw new Error('It answered ' + l.status);
        if (l.status === 401 || /fail/i.test(l.body) || !c) throw new Wrong('The name or password is not right');
        tokens.set(a, c); r = await ask();
      }
      return need(r).map((t) => ({ kind: 'load', title: cut(t.name), pct: 100 * t.progress, speed: t.dlspeed, left: t.eta > 0 && t.eta < 8640000 ? t.eta : null, paused: /^(paused|stopped)/.test(t.state) }));
    },
    async transmission(a) {
      const ask = () => web(a, '/transmission/rpc', { method: 'POST', headers: { ...basic(a), 'Content-Type': 'application/json', 'X-Transmission-Session-Id': tokens.get(a) || '' }, body: JSON.stringify({ method: 'torrent-get', arguments: { fields: ['name', 'status', 'percentDone', 'rateDownload', 'eta'] } }) });
      let r = await ask();
      if (r.status === 409) { tokens.set(a, r.headers.get('x-transmission-session-id')); r = await ask(); }
      return ((need(r).arguments || {}).torrents || []).filter((t) => t.status === 4).map((t) => ({ kind: 'load', title: cut(t.name), pct: 100 * t.percentDone, speed: t.rateDownload, left: t.eta > 0 ? t.eta : null }));
    },
    async sabnzbd(a) {
      const j = need(await web(a, `/api?mode=queue&output=json&limit=20&apikey=${encodeURIComponent(a.key)}`));
      if (!j.queue) throw new Wrong('The key is not right');
      return (j.queue.slots || []).map((x, i) => { const t = String(x.timeleft || '').split(':').map(Number); return { kind: 'load', title: cut(x.filename), pct: Number(x.percentage), speed: i === 0 ? Number(j.queue.kbpersec) * 1024 : null, left: t.length === 3 ? t[0] * 3600 + t[1] * 60 + t[2] : null }; });
    },
  };
  const seen = new Map(); // id -> { items, error, stop }
  let asked = 0;
  async function read() {
    if (Date.now() - asked < 8000) return;
    asked = Date.now();
    await Promise.all(config.apps.map(async (a) => {
      if ((seen.get(a.id) || {}).stop) return;
      try { seen.set(a.id, { items: (await READ[a.type](a)).slice(0, 20), error: '' }); } catch (e) { seen.set(a.id, { items: [], error: e.message, stop: e instanceof Wrong }); }
    }));
  }
  return {
    types: NAMES,
    view: () => {
      read().catch((e) => console.error('now:', e.message));
      return { apps: config.apps.map((a) => ({ id: a.id, type: a.type, name: NAMES[a.type], url: a.url, error: (seen.get(a.id) || {}).error || '' })), items: config.apps.flatMap((a) => ((seen.get(a.id) || {}).items || []).map((x) => ({ ...x, app: NAMES[a.type] }))) };
    },
    async add(b, plexKey) {
      if (!Object.hasOwn(READ, b.type)) throw new Bad('Choose an app.');
      const word = (v, n) => { const s = String(v ?? '').trim(); if (s.length > n) throw new Bad('That is too long.'); return s; };
      const a = { id: crypto.randomBytes(6).toString('hex'), type: b.type, url: '', user: word(b.user, 100), key: word(b.key, 300) };
      const raw = word(b.url, 300);
      if (raw) {
        try { const u = new URL(/^https?:\/\//i.test(raw) ? raw : 'http://' + raw); if (u.username || u.password) throw 0; a.url = (u.origin + u.pathname).replace(/\/+$/, ''); } catch { throw new Bad('That address does not work. Example: 192.168.1.20:8096'); }
      } else if (!portOf(a.type)) throw new Bad(`${NAMES[a.type]} is not installed from the list, so type its address.`);
      if (config.apps.some((x) => x.type === a.type && x.url === a.url)) throw new Bad('That one is already connected.');
      if (a.type === 'plex' && !a.key && !a.url) a.key = await plexKey();
      try { seen.set(a.id, { items: (await READ[a.type](a)).slice(0, 20), error: '' }); } catch (e) { throw new Bad(`${NAMES[a.type]} was not connected. ${e.message}.`); }
      config.apps.push(a); keep();
    },
    remove(id) { config.apps = config.apps.filter((a) => a.id !== id); seen.delete(id); keep(); },
  };
};
