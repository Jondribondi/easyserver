'use strict';
// Disk space: which films and series are the biggest, and if somebody watched them, so the owner can delete some.
// The list comes from the folders themselves, so films that no app knows are in it too.
const fs = require('fs');
const path = require('path');

const KIND = { movies: { app: 'radarr', list: 'movie', type: 'movie', find: 'tmdbId' }, series: { app: 'sonarr', list: 'series', type: 'tv', find: 'tvdbId' } };
const VIDEO = /\.(mkv|mp4|m4v|avi|mov|wmv|ts|m2ts|mpg|mpeg|webm|iso)$/i;
const wait = 20000;

module.exports = ({ Say, onHost, installed, info, byId, media, notEmpty }) => {
  const { call, has, apiKey, passOf, plexKey, jellyfin } = media.tools;
  const root = () => { const id = installed().find((x) => (byId.get(x).media || []).some((m) => /^(movies|series)$/.test(m) || m === 'downloads')); return id ? `${info(id).files}/media` : ''; };
  // Every file below a folder. Links are never followed.
  async function files(dir) {
    const out = [];
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...await files(p)); else if (e.isFile()) { const s = await fs.promises.lstat(p).catch(() => null); if (s) out.push({ p, size: s.size, node: `${s.dev}:${s.ino}`, links: s.nlink, at: s.mtimeMs }); }
    }
    return out;
  }
  async function read(kind) {
    const dir = onHost(`${root()}/${kind}`), out = [];
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith('.') || (!e.isDirectory() && !(e.isFile() && VIDEO.test(e.name)))) continue;
      const p = path.join(dir, e.name), f = e.isDirectory() ? await files(p) : [{ p, ...(await fs.promises.lstat(p).then((s) => ({ size: s.size, at: s.mtimeMs, links: s.nlink, node: `${s.dev}:${s.ino}` }))) }];
      const size = f.reduce((n, x) => n + x.size, 0); if (size < 1e6) continue; // an empty folder that waits for a film
      out.push({ kind, name: e.name, size, at: Math.max(...f.map((x) => x.at)), files: f });
    }
    return out;
  }
  // /media/movies/NAME/... is how every app calls it.
  const part = (p) => { const m = /^\/media\/(movies|series)\/([^/]+)/.exec(String(p || '')); return m ? `${m[1]}/${m[2]}` : ''; };
  const arr = (id, p, o = {}) => call(id, '/api/v3/' + p, { wait, ...o, headers: { 'X-Api-Key': apiKey.arr(id) } }).then((r) => r.j);
  async function known(kind) { // what Radarr or Sonarr says about each folder
    const k = KIND[kind], out = new Map(); if (!has(k.app)) return out;
    for (const x of await arr(k.app, k.list)) { const at = part(x.path + '/'); if (at) out.set(at, x); }
    return out;
  }
  // Who watched what: "movies/NAME" -> { people, last }. A series counts when every episode here was seen.
  async function seen() {
    const out = new Map(), add = (rows, who) => {
      const by = new Map(); for (const r of rows) { const at = part(r.path); if (!at) continue; const x = by.get(at) || { all: true, last: 0 }; x.all = x.all && r.seen; x.last = Math.max(x.last, r.last || 0); by.set(at, x); }
      for (const [at, x] of by) { const o = out.get(at) || { people: [], last: 0 }; if (x.all) { o.people.push(who); } o.last = Math.max(o.last, x.last); out.set(at, o); }
    };
    let asked = false;
    if (has('jellyfin') && passOf('jellyfin')) await jellyfin(async (headers) => {
      for (const u of (await call('jellyfin', '/Users', { wait, headers })).j) {
        const r = (await call('jellyfin', `/Items?${new URLSearchParams({ userId: u.Id, recursive: 'true', includeItemTypes: 'Movie,Episode', fields: 'Path', enableUserData: 'true', enableImages: 'false' })}`, { wait: 60000, headers })).j;
        add(r.Items.map((i) => ({ path: i.Path, seen: !!(i.UserData && i.UserData.Played), last: Date.parse((i.UserData || {}).LastPlayedDate) || 0 })), u.Name);
      }
      asked = true;
    }).catch((e) => console.error('space:', e.message));
    if (has('plex') && plexKey()) try {
      const headers = { Accept: 'application/json', 'X-Plex-Token': plexKey() };
      for (const d of (await call('plex', '/library/sections', { wait, headers })).j.MediaContainer.Directory || []) {
        if (!/^(movie|show)$/.test(d.type)) continue;
        const r = (await call('plex', `/library/sections/${encodeURIComponent(d.key)}/all?type=${d.type === 'show' ? 4 : 1}`, { wait: 60000, headers })).j.MediaContainer.Metadata || [];
        add(r.flatMap((i) => (i.Media || []).flatMap((m) => (m.Part || []).map((p) => ({ path: p.file, seen: i.viewCount > 0, last: (i.lastViewedAt || 0) * 1000 })))), 'Plex');
      }
      asked = true;
    } catch (e) { console.error('space:', e.message); }
    return { asked, out };
  }

  let cache = null, running = null;
  async function look() {
    const at = root(); if (!at) return { none: true, items: [] };
    const st = await fs.promises.statfs(onHost(at)).catch(() => null);
    const [m, s, watched, km, ks] = await Promise.all([read('movies'), read('series'), seen(), ...['movies', 'series'].map((k) => known(k).catch(() => new Map()))]);
    const items = [...m, ...s].map((x) => {
      const k = `${x.kind}/${x.name}`, w = watched.out.get(k) || { people: [], last: 0 }, a = (x.kind === 'movies' ? km : ks).get(k);
      return { kind: x.kind, name: x.name, title: a ? a.title + (a.year && !a.title.includes(`(${a.year})`) ? ` (${a.year})` : '') : x.name.replace(VIDEO, ''), size: x.size, at: Math.round(x.at), people: w.people, last: w.last };
    }).sort((a, b) => b.size - a.size);
    return { disk: st ? { total: st.blocks * st.bsize, free: st.bavail * st.bsize } : null, items, watch: watched.asked };
  }
  async function view() {
    if (cache && Date.now() - cache.at < 20000) return cache.v;
    running = running || look().then((v) => { cache = { at: Date.now(), v }; return v; }).finally(() => { running = null; });
    return running;
  }

  // ---------- Deleting ----------
  const DOWN = 'downloads';
  async function clean(job) {
    const base = root(), wrong = []; let freed = 0;
    if (!base) throw new Say('There is no folder with films.');
    // A finished torrent is the same file under a second name. The space is only free when both are gone.
    const twins = new Map(); for (const f of await files(onHost(`${base}/${DOWN}`))) twins.set(f.node, [...(twins.get(f.node) || []), f.p]);
    let torrents = [], Cookie = '';
    if (has('qbittorrent') && passOf('qbittorrent')) try {
      Cookie = (await call('qbittorrent', '/api/v2/auth/login', { wait, form: { username: media.USER, password: passOf('qbittorrent') } })).cookie;
      torrents = (await call('qbittorrent', '/api/v2/torrents/info', { wait, headers: { Cookie } })).j || [];
    } catch (e) { console.error('space:', e.message); throw new Say('qBittorrent does not answer, so nothing was deleted. Switch it on first, because it holds a second copy.'); }
    for (const [n, w] of job.items.entries()) {
      job.step = `Deleting ${n + 1} of ${job.items.length}`;
      const x = (await read(w.kind)).find((i) => i.name === w.name); if (!x) continue; // gone already
      const at = `${x.kind}/${x.name}`, k = KIND[x.kind], full = onHost(`${base}/${at}`);
      try {
        let a = null, hashes = [];
        if (has(k.app)) {
          // Without this Radarr would see that the film is missing, and download it again.
          try { a = (await known(x.kind)).get(at); } catch { throw new Say(`${byId.get(k.app).name} does not answer. Switch it on first, or it downloads this again.`); }
          if (a) {
            hashes = (await arr(k.app, `history/${k.list}?${k.list}Id=${a.id}`).catch(() => [])).map((h) => String(h.downloadId || '').toLowerCase()).filter(Boolean);
            await arr(k.app, `${k.list}/${a.id}?deleteFiles=true&${x.kind === 'movies' ? 'addImportExclusion' : 'addImportListExclusion'}=false`, { method: 'DELETE' });
          }
        }
        const others = x.files.flatMap((f) => twins.get(f.node) || []), inside = others.map((p) => '/media/' + path.relative(onHost(base), p).split(path.sep).join('/'));
        const mine = torrents.filter((t) => hashes.includes(String(t.hash).toLowerCase()) || inside.some((p) => t.content_path && t.content_path !== t.save_path && (p === t.content_path || p.startsWith(t.content_path + '/'))));
        if (mine.length) await call('qbittorrent', '/api/v2/torrents/delete', { wait, headers: { Cookie }, form: { hashes: mine.map((t) => t.hash).join('|'), deleteFiles: 'true' } });
        const s = fs.lstatSync(full, { throwIfNoEntry: false }); if (s && !s.isSymbolicLink()) fs.rmSync(full, { recursive: true, force: true });
        for (const p of others) { fs.rmSync(p, { force: true }); try { if (path.dirname(p) !== onHost(`${base}/${DOWN}`) && !/^(torrents|nzb|movies|series)$/.test(path.basename(path.dirname(p)))) fs.rmdirSync(path.dirname(p)); } catch { /* something else is in it */ } }
        freed += x.size;
        if (a) await forget(k, a).catch((e) => console.error('space:', e.message));
      } catch (e) { console.error('space:', e.message); wrong.push(`${x.name}: ${e instanceof Say ? e.message : 'could not be deleted.'}`); }
    }
    for (const kind of Object.keys(KIND)) notEmpty(`${base}/${kind}`);
    await refreshPlayers(); cache = null; job.freed = freed;
    if (wrong.length) throw new Say(wrong.slice(0, 3).join(' '));
  }
  // So that somebody can ask for it again in Seerr.
  async function forget(k, a) {
    if (!has('seerr') || !a.tmdbId || !apiKey.seerr()) return;
    const headers = { 'X-Api-Key': apiKey.seerr() }, r = (await call('seerr', `/api/v1/${k.type}/${a.tmdbId}`, { wait, headers })).j;
    if (r.mediaInfo && r.mediaInfo.id) await call('seerr', `/api/v1/media/${r.mediaInfo.id}`, { wait, headers, method: 'DELETE' });
  }
  async function refreshPlayers() {
    if (has('jellyfin') && passOf('jellyfin')) await jellyfin((headers) => call('jellyfin', '/Library/Refresh', { wait, method: 'POST', headers })).catch(() => {});
    if (has('plex') && plexKey()) await call('plex', '/library/sections/all/refresh', { wait, headers: { 'X-Plex-Token': plexKey() } }).catch(() => {});
  }
  function choose(list) {
    if (!Array.isArray(list) || !list.length || list.length > 200) throw new Say('Choose what to delete.');
    return list.map((x) => {
      if (!x || !Object.hasOwn(KIND, x.kind) || typeof x.name !== 'string' || !x.name || x.name.length > 255 || /[/\\\0]/.test(x.name) || x.name.startsWith('.')) throw new Say('That is not a film or series.');
      return { kind: x.kind, name: x.name };
    });
  }
  return { view, clean, choose };
};
