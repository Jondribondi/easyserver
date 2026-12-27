'use strict';
// Connects the media apps to each other, through each app's own interface: Seerr asks Sonarr and Radarr, they
// search with Prowlarr, download with qBittorrent and SABnzbd, and Jellyfin or Plex shows the result.
// It can run again at any time. It only adds what is missing, and leaves an app with its own password alone.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const USER = 'admin';
const APPS = ['jellyfin', 'plex', 'qbittorrent', 'sabnzbd', 'sonarr', 'radarr', 'prowlarr', 'bazarr', 'seerr']; // also the order of the work
const KINDS = {
  sonarr: { name: 'Sonarr', port: 8989, root: '/media/series', cat: 'series', field: 'tvCategory', rename: { renameEpisodes: true } },
  radarr: { name: 'Radarr', port: 7878, root: '/media/movies', cat: 'movies', field: 'movieCategory', rename: { renameMovies: true } },
};

module.exports = ({ vpn, Say, sleep, byId, installed, info, envOf, addEnv, onHost, notEmpty, running, logs, KEPT, readJson, save, STATE, gateway, relink }) => {
  const has = (id) => installed().includes(id) && info(id).state !== 'installing';
  const mine = () => APPS.filter(has);
  const note = (o) => { const s = { ...readJson(STATE), ...o }; save(STATE, s); return s; };
  const conf = (id, f) => { try { return fs.readFileSync(onHost(`${info(id).files}/apps/${id}/config/${f}`), 'utf8'); } catch { return ''; } };
  const passOf = (id) => envOf(id).MEDIA_PASS || '';
  const plexKey = () => (/PlexOnlineToken="([\w-]+)"/.exec(has('plex') ? conf('plex', 'Library/Application Support/Plex Media Server/Preferences.xml') : '') || [])[1] || '';
  // One password for all of them, so there is only one to remember.
  function password() {
    for (const id of APPS) { const p = (info(id) && passOf(id)) || ((readJson(path.join(KEPT, id + '.json')) || {}).secrets || {}).MEDIA_PASS; if (p) return p; }
    return crypto.randomBytes(24).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 16);
  }

  async function call(id, p, { method, body, form, headers = {}, ok = [], wait = 60000 } = {}) {
    let r, t;
    try {
      r = await fetch(`http://127.0.0.1:${info(id).port}${p}`, { method: method || (body || form ? 'POST' : 'GET'), redirect: 'manual', signal: AbortSignal.timeout(wait),
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : form ? new URLSearchParams(form) : undefined });
      t = await r.text();
    } catch (e) { throw new Error(`${id} ${p.split('?')[0]}: ${(e.cause && e.cause.code) || e.name}`); }
    if (r.status >= 400 && !ok.includes(r.status)) throw Object.assign(new Error(`${id} ${p.split('?')[0]}: ${r.status} ${t.slice(0, 300)}`), { status: r.status });
    let j = null; try { j = JSON.parse(t); } catch { /* not every answer is JSON */ }
    return { s: r.status, j, t, cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
  }
  // An app that has just started makes its settings first.
  async function until(fn, seconds = 90) {
    let last;
    for (let i = 0; i < seconds / 2; i++) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(2000); }
    throw last || new Error('It took too long');
  }

  // ---------- Sonarr, Radarr and Prowlarr are built alike ----------
  const keys = {};
  function arr(id) {
    const v = id === 'prowlarr' ? 'v1' : 'v3', api = (p, body, method) => call(id, `/api/${v}/${p}`, { body, method, headers: { 'X-Api-Key': keys[id] } }).then((r) => r.j);
    // Adds a connection, or freshens the one that we added before.
    const link = async (list, implementation, name, values, more = {}) => {
      const have = (await api(list)).find((x) => x.implementation === implementation && x.fields.some((f) => /^(host|baseUrl)$/.test(f.name) && f.value === (values.host || values.baseUrl)));
      const o = have || (await api(`${list}/schema`)).find((x) => x.implementation === implementation);
      if (!o) throw new Error(`${id} does not know ${implementation}`);
      for (const f of o.fields) if (f.name in values) f.value = values[f.name];
      if (have) return api(`${list}/${have.id}?forceSave=true`, o, 'PUT');
      const { presets, ...rest } = o; for (const k of Object.keys(more)) if (/^on/.test(k) && !(k in o)) delete more[k]; // the apps differ in what they can tell
      return api(`${list}?forceSave=true`, { ...rest, enable: true, ...more, name });
    };
    return { api, link, async open(pass) {
      keys[id] = await until(() => (/<ApiKey>(\w+)<\/ApiKey>/.exec(conf(id, 'config.xml')) || [])[1]);
      const host = await until(() => api('config/host'));
      if (host.authenticationMethod === 'none' || !host.username) {
        await api('config/host', { ...host, authenticationMethod: 'forms', authenticationRequired: 'enabled', username: USER, password: pass, passwordConfirmation: pass, analyticsEnabled: false }, 'PUT');
        addEnv(id, { MEDIA_PASS: pass });
        return true;
      }
      return false;
    } };
  }
  // ---------- Picture quality ----------
  // Radarr and Sonarr take almost any size by themselves, up to 12 GB for a film in 720p. So a choice sets which
  // pictures are good enough, and also how big they may be: [liked, most] in MB for each minute.
  const SIZE = { radarr: { 720: [33, 45], 1080: [75, 125], 2160: [200, 400] }, sonarr: { 720: [20, 35], 1080: [45, 70], 2160: [130, 220] } };
  const TAKES = { 720: [720], 1080: [1080, 720], 2160: [2160, 1080] }; // the second is for when the first cannot be found
  const profileName = (q) => `EasyServer ${q === '2160' ? '4K' : q + 'p'}`;
  async function quality(id, q, sizes) {
    const { api } = arr(id), all = await api('qualityprofile'), name = profileName(q), base = structuredClone(all.find((p) => p.name === name) || all.find((p) => p.name === 'HD-1080p') || all[0]);
    const res = (i) => (i.quality || i.items[0].quality).resolution, plainOnes = (i) => !/remux|raw|br-disk/i.test(i.name || i.quality.name);
    for (const i of base.items) { i.allowed = plainOnes(i) && TAKES[q].includes(res(i)); for (const x of i.items || []) x.allowed = i.allowed; }
    const best = base.items.filter((i) => i.allowed && res(i) === Number(q)), last = best[best.length - 1]; if (!last) throw new Error(id + ' has no ' + q);
    // The cutoff is the first of the wanted size: a 1080p film is not replaced by another 1080p film again and again.
    Object.assign(base, { name, upgradeAllowed: true, cutoff: best[0].id || best[0].quality.id });
    const have = all.find((p) => p.name === name), done = have ? await api('qualityprofile/' + have.id, { ...base, id: have.id }, 'PUT') : await api('qualityprofile', { ...base, id: 0 });
    if (sizes) {
      const defs = await api('qualitydefinition');
      for (const d of defs) { const s = SIZE[id][d.quality.resolution]; if (s && !/remux|raw|br-disk/i.test(d.quality.name)) Object.assign(d, { preferredSize: s[0], maxSize: s[1], minSize: Math.min(d.minSize || 0, s[0] / 4) }); }
      await api('qualitydefinition/update', defs, 'PUT');
    }
    return done;
  }
  // Seerr decides which quality a new wish gets.
  async function seerrQuality(q) {
    if (!has('seerr') || !apiKey.seerr()) return;
    const headers = { 'X-Api-Key': apiKey.seerr() };
    for (const id of Object.keys(KINDS)) {
      if (!has(id)) continue;
      const p = (await arr(id).api('qualityprofile')).find((x) => x.name === profileName(q)); if (!p) continue;
      for (const { id: n, ...s } of (await call('seerr', '/api/v1/settings/' + id, { headers })).j) if (s.hostname === id && !s.is4k) await call('seerr', `/api/v1/settings/${id}/${n}`, { method: 'PUT', headers, body: { ...s, activeProfileId: p.id, activeProfileName: p.name, ...(id === 'sonarr' && s.activeAnimeProfileId ? { activeAnimeProfileId: p.id, activeAnimeProfileName: p.name } : {}) } });
    }
  }
  const TELL = () => ({ onDownload: true, onUpgrade: true, onRename: true, onMovieDelete: true, onMovieFileDelete: true, onSeriesDelete: true, onEpisodeFileDelete: true });
  async function library(id, pass) { // Sonarr and Radarr
    const k = KINDS[id], a = arr(id), fresh = await a.open(pass);
    if (fresh) await a.api('config/naming', { ...(await a.api('config/naming')), ...k.rename }, 'PUT');
    // A new Radarr or Sonarr gets the choice that was made before.
    const q = (readJson(STATE) || {}).quality; if (q && !(await a.api('qualityprofile')).some((p) => p.name === profileName(q))) await quality(id, q, true);
    if (!(await a.api('rootfolder')).length) await a.api('rootfolder', { path: k.root });
    if (has('qbittorrent') && passOf('qbittorrent')) await a.link('downloadclient', 'QBittorrent', 'qBittorrent', { host: 'qbittorrent', port: info('qbittorrent').port, username: USER, password: passOf('qbittorrent'), [k.field]: k.cat }, { priority: 1 });
    if (has('sabnzbd') && keys.sabnzbd) await a.link('downloadclient', 'Sabnzbd', 'SABnzbd', { host: 'sabnzbd', port: 8080, apiKey: keys.sabnzbd, username: USER, password: passOf('sabnzbd'), [k.field]: k.cat }, { priority: 1 });
    // Jellyfin also watches the folders itself, but that does not work on every disk.
    if (keys.jellyfin) await a.link('notification', 'MediaBrowser', 'Jellyfin', { host: 'jellyfin', port: 8096, apiKey: keys.jellyfin, updateLibrary: true, notify: false }, TELL());
    if (keys.plex) await a.link('notification', 'PlexServer', 'Plex', { host: await gateway(), port: 32400, useSsl: false, authToken: keys.plex, updateLibrary: true }, TELL());
  }

  const STEP = {
    async jellyfin(pass) {
      const s = await until(async () => { const x = (await call('jellyfin', '/System/Info/Public')).j; return x && x.Id && x; });
      if (s.StartupWizardCompleted === false) {
        await until(() => call('jellyfin', '/Startup/User').then(() => true)); // makes the first user
        await call('jellyfin', '/Startup/Configuration', { body: { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' } });
        await call('jellyfin', '/Startup/User', { body: { Name: USER, Password: pass } });
        await call('jellyfin', '/Startup/RemoteAccess', { body: { EnableRemoteAccess: true, EnableAutomaticPortMapping: false } });
        await call('jellyfin', '/Startup/Complete', { method: 'POST' });
        addEnv('jellyfin', { MEDIA_PASS: pass });
      }
      if (!passOf('jellyfin')) return;
      const who = 'MediaBrowser Client="EasyServer", Device="EasyServer", DeviceId="easyserver", Version="1"';
      const me = (await call('jellyfin', '/Users/AuthenticateByName', { body: { Username: USER, Pw: passOf('jellyfin') }, headers: { Authorization: who } })).j;
      const headers = { Authorization: `${who}, Token="${me.AccessToken}"` };
      const have = (await call('jellyfin', '/Library/VirtualFolders', { headers })).j;
      for (const [name, type, folder] of [['Films', 'movies', '/media/movies'], ['Series', 'tvshows', '/media/series'], ['Music', 'music', '/media/music']]) {
        notEmpty(`${info('jellyfin').files}${folder}`); // Jellyfin never watches a folder that is empty at first
        if (have.some((x) => x.CollectionType === type || (x.Locations || []).includes(folder))) continue;
        await call('jellyfin', `/Library/VirtualFolders?${new URLSearchParams({ name, collectionType: type, refreshLibrary: 'false' })}`, { body: { LibraryOptions: { EnableRealtimeMonitor: true, EnableInternetProviders: true, PathInfos: [{ Path: folder }] } }, headers });
      }
      const key = async () => ((await call('jellyfin', '/Auth/Keys', { headers })).j.Items.find((x) => x.AppName === 'EasyServer') || {}).AccessToken;
      if (!(await key())) await call('jellyfin', '/Auth/Keys?app=EasyServer', { method: 'POST', headers });
      keys.jellyfin = await key();
      await call('jellyfin', '/Sessions/Logout', { method: 'POST', headers });
    },
    // Plex belongs to an account at plex.tv. Its owner signs in once, see claim(). The folders can be made before that.
    async plex() {
      await until(async () => (await call('plex', '/identity')).s === 200, 240);
      keys.plex = plexKey(); if (!keys.plex) delete keys.plex;
      const headers = { Accept: 'application/json', ...(keys.plex ? { 'X-Plex-Token': keys.plex } : {}) };
      const have = ((await call('plex', '/library/sections', { headers })).j.MediaContainer.Directory) || [];
      for (const [name, type, agent, scanner, folder] of [['Films', 'movie', 'movie', 'Plex Movie', '/media/movies'], ['Series', 'show', 'series', 'Plex TV Series', '/media/series'], ['Music', 'artist', 'music', 'Plex Music', '/media/music']]) {
        if (have.some((x) => x.type === type)) continue;
        await call('plex', `/library/sections?${new URLSearchParams({ name, type, agent: 'tv.plex.agents.' + agent, scanner, language: 'en-US', location: folder })}`, { method: 'POST', headers });
      }
      await call('plex', '/:/prefs?FSEventLibraryUpdatesEnabled=1&FSEventLibraryPartialScanEnabled=1', { method: 'PUT', headers }); // looks by itself when a film arrives
    },
    async qbittorrent(pass) {
      const login = (password) => call('qbittorrent', '/api/v2/auth/login', { form: { username: USER, password }, ok: [401, 403] }).then((r) => r.s < 300 && !/^Fails/.test(r.t) && r.cookie);
      let Cookie = passOf('qbittorrent') && await login(passOf('qbittorrent'));
      if (!Cookie) {
        // Until somebody chooses a password, qBittorrent makes a new one at every start and writes it in its messages.
        const once = await until(async () => ([...(await logs('qbittorrent')).matchAll(/temporary password is provided for this session:\s*(\S+)/g)].pop() || [])[1], 20).catch(() => '');
        Cookie = once && await login(once);
        if (!Cookie) throw new Say('it has its own password, so it cannot be connected. Add it in Sonarr and Radarr yourself, under Settings, Download Clients.');
        await call('qbittorrent', '/api/v2/app/setPreferences', { form: { json: JSON.stringify({ web_ui_username: USER, web_ui_password: pass, save_path: '/media/downloads/torrents', auto_tmm_enabled: true }) }, headers: { Cookie } });
        addEnv('qbittorrent', { MEDIA_PASS: pass });
        Cookie = await until(() => login(pass), 20);
      }
      const have = (await call('qbittorrent', '/api/v2/torrents/categories', { headers: { Cookie } })).j || {};
      for (const { cat } of Object.values(KINDS)) if (!have[cat]) await call('qbittorrent', '/api/v2/torrents/createCategory', { form: { category: cat, savePath: '' }, headers: { Cookie } });
    },
    async sabnzbd(pass) {
      const key = await until(() => (/^api_key\s*=\s*(\w+)/m.exec(conf('sabnzbd', 'sabnzbd.ini')) || [])[1]);
      const set = (o) => call('sabnzbd', `/api?${new URLSearchParams({ mode: 'set_config', output: 'json', apikey: key, ...o })}`).then((r) => { if (r.j && r.j.status === false) throw new Error('sabnzbd: ' + r.j.error); });
      const now = (await until(() => call('sabnzbd', `/api?mode=get_config&output=json&apikey=${key}`))).j.config, misc = (keyword, value) => set({ section: 'misc', keyword, value });
      if (!now.misc.username) {
        await misc('download_dir', '/media/downloads/nzb/unfinished'); await misc('complete_dir', '/media/downloads/nzb');
        // It only answers to names it knows. Other apps call it "sabnzbd".
        const names = [].concat(now.misc.host_whitelist || []); if (!names.includes('sabnzbd')) await misc('host_whitelist', [...names, 'sabnzbd'].join(','));
        await misc('username', USER); await misc('password', pass);
        await misc('inet_exposure', '4'); // also through Tailscale, now that it has a password
        addEnv('sabnzbd', { MEDIA_PASS: pass });
      }
      const cats = (now.categories || []).map((c) => c.name);
      for (const { cat } of Object.values(KINDS)) if (!(now.categories || []).some((c) => c.name === cat && c.dir)) await set({ section: 'categories', keyword: cat, name: cat, dir: cat, pp: '', script: 'Default', priority: '-100', ...(cats.includes(cat) ? {} : { order: String(cats.length) }) });
      keys.sabnzbd = key;
    },
    sonarr: (pass) => library('sonarr', pass),
    radarr: (pass) => library('radarr', pass),
    async prowlarr(pass) {
      const a = arr('prowlarr'); await a.open(pass);
      for (const [id, k] of Object.entries(KINDS)) if (keys[id]) await a.link('applications', k.name, k.name, { baseUrl: `http://${id}:${k.port}`, prowlarrUrl: 'http://prowlarr:9696', apiKey: keys[id] }, { syncLevel: 'fullSync' });
    },
    async bazarr(pass) {
      const key = await until(() => (/^auth:\n(?:  .*\n)*?  apikey: '?(\w+)/m.exec(conf('bazarr', 'config/config.yaml')) || [])[1]);
      const headers = { 'X-API-KEY': key }, now = (await until(() => call('bazarr', '/api/system/settings', { headers }))).j;
      const form = {};
      for (const [id, k] of Object.entries(KINDS)) if (keys[id]) Object.assign(form, { [`settings-general-use_${id}`]: 'true', [`settings-${id}-ip`]: id, [`settings-${id}-port`]: String(k.port), [`settings-${id}-base_url`]: '/', [`settings-${id}-ssl`]: 'false', [`settings-${id}-apikey`]: keys[id] });
      const fresh = !now.auth.type;
      if (fresh) Object.assign(form, { 'settings-auth-type': 'form', 'settings-auth-username': USER, 'settings-auth-password': pass });
      if (!(await call('bazarr', '/api/system/languages/profiles', { headers })).j.length) Object.assign(form, {
        'languages-enabled': 'en',
        'languages-profiles': JSON.stringify([{ profileId: 1, name: 'English', cutoff: null, items: [{ id: 1, language: 'en', audio_exclude: 'False', audio_only_include: 'False', hi: 'False', forced: 'False' }], mustContain: [], mustNotContain: [], originalFormat: null, tag: null }]),
        'settings-general-serie_default_enabled': 'true', 'settings-general-serie_default_profile': '1', 'settings-general-movie_default_enabled': 'true', 'settings-general-movie_default_profile': '1',
      });
      if (Object.keys(form).length) await call('bazarr', '/api/system/settings', { form, headers });
      if (fresh) addEnv('bazarr', { MEDIA_PASS: pass });
    },
    async seerr() {
      const pub = (await until(() => call('seerr', '/api/v1/settings/public'))).j;
      const who = { username: USER, password: passOf('jellyfin') };
      const login = (more) => call('seerr', '/api/v1/auth/jellyfin', { body: { ...who, ...more } });
      // Seerr stays with the player it started with (1 is Plex), also when the other one is added later.
      const jelly = has('jellyfin') && passOf('jellyfin') && !(pub.initialized && pub.mediaServerType === 1);
      note({ seerr: jelly ? 'jellyfin' : 'plex' });
      if (!jelly && !keys.plex) { if (pub.initialized || has('plex')) return; throw new Say('open it and sign in with your own Jellyfin account. It then asks for Sonarr and Radarr.'); }
      const { cookie: Cookie } = !jelly ? await call('seerr', '/api/v1/auth/plex', { body: { authToken: keys.plex } }).catch((e) => { if (pub.initialized) return {}; throw e; }) : pub.initialized ? await login({}).catch(() => ({})) : await login({ hostname: 'jellyfin', port: 8096, useSsl: false, urlBase: '', email: `${USER}@example.com`, serverType: 2 }).catch((e) => { if (e.status === 500 || e.status === 409) return login({}); throw e; });
      if (!Cookie) return; // set up by somebody else
      const api = (p, body, method) => call('seerr', '/api/v1/' + p, { body, method, headers: { Cookie } }).then((r) => r.j);
      const side = jelly ? 'jellyfin' : 'plex';
      if (!jelly && !pub.initialized) await api('settings/plex', { name: 'Plex', machineId: (await call('plex', '/identity', { headers: { Accept: 'application/json' } })).j.MediaContainer.machineIdentifier, ip: await gateway(), port: 32400, useSsl: false });
      const libs = await api(`settings/${side}/library/sync`, undefined, 'POST').catch((e) => { if (e.status === 403) throw new Say('it belongs to an earlier Jellyfin or Plex. Remove Seerr with its files, and install it again.'); throw e; });
      if (!libs.some((l) => l.enabled)) for (const l of libs) await api(`settings/${side}/library/${l.id}`, { enabled: true }, 'PUT'); // all of them, unless somebody chose
      for (const [id, k] of Object.entries(KINDS)) {
        if (!keys[id]) continue;
        const at = { hostname: id, port: k.port, apiKey: keys[id], useSsl: false, baseUrl: '' }, have = (await api('settings/' + id)).find((x) => x.hostname === id);
        if (have) { if (have.apiKey !== at.apiKey) await api(`settings/${id}/${have.id}`, { ...have, id: undefined, apiKey: at.apiKey }, 'PUT'); continue; }
        const { profiles } = await api(`settings/${id}/test`, at), want = (readJson(STATE) || {}).quality, p = (want && profiles.find((x) => x.name === profileName(want))) || profiles.find((x) => x.name === 'HD-1080p') || profiles[0];
        await api('settings/' + id, { ...at, name: k.name, activeProfileId: p.id, activeProfileName: p.name, activeDirectory: k.root, is4k: false, isDefault: true, syncEnabled: true, preventSearch: false, tags: [], tagRequests: false,
          ...(id === 'radarr' ? { minimumAvailability: 'released' } : { enableSeasonFolders: true, seriesType: 'standard', animeSeriesType: 'anime', animeTags: [], activeLanguageProfileId: 1 }) });
      }
      if (!pub.initialized) await api('settings/initialize', undefined, 'POST');
      if (jelly && passOf('seerr') !== who.password) addEnv('seerr', { MEDIA_PASS: who.password });
    },
  };

  async function connect(job) {
    const pass = password(), wrong = [];
    for (const k of Object.keys(keys)) delete keys[k];
    for (const id of mine()) {
      const { name } = byId.get(id);
      if (!(await running(id))) { wrong.push(`${name} is switched off.`); continue; }
      job.step = `Connecting ${name}`;
      try { await STEP[id](pass); } catch (e) {
        if (!(e instanceof Say)) console.error('connect:', e.message);
        wrong.push(e instanceof Say ? `${name}: ${e.message}` : e.status === 401 && passOf(id) ? `${name}: its password was changed. Put the new one in its setup file, after MEDIA_PASS.` : `${name} is not connected yet.`);
      }
    }
    note({ linked: { apps: mine(), plex: !!keys.plex, wrong: wrong.join(' ') } });
    if (wrong.length) throw new Say(wrong.join(' '));
  }

  // ---------- The checklist ----------
  const FREE = ['embeddedsubtitles', 'yifysubtitles', 'tvsubtitles']; // these need no account
  const apiKey = { arr: (id) => (/<ApiKey>(\w+)<\/ApiKey>/.exec(conf(id, 'config.xml')) || [])[1], sab: () => (/^api_key\s*=\s*(\w+)/m.exec(conf('sabnzbd', 'sabnzbd.ini')) || [])[1], baz: () => (/^auth:\n(?:  .*\n)*?  apikey: '?(\w+)/m.exec(conf('bazarr', 'config/config.yaml')) || [])[1], seerr: () => { try { return JSON.parse(conf('seerr', 'settings.json')).main.apiKey; } catch { return ''; } } };
  const wait = 4000;
  const LOOK = { // what only the owner can do, and if it is done
    sources: async () => { const l = (await call('prowlarr', '/api/v1/indexer', { wait, headers: { 'X-Api-Key': apiKey.arr('prowlarr') } })).j.filter((x) => x.enable); return { all: l.length, usenet: l.filter((x) => x.protocol === 'usenet').length }; },
    usenet: async () => ((await call('sabnzbd', `/api?mode=get_config&output=json&apikey=${apiKey.sab()}`, { wait })).j.config.servers || []).filter((x) => Number(x.enable) && x.host).length,
    subs: async () => { const headers = { 'X-API-KEY': apiKey.baz() }, s = (await call('bazarr', '/api/system/settings', { wait, headers })).j; const p = (await call('bazarr', '/api/system/languages/profiles', { wait, headers })).j; return { sites: (s.general.enabled_providers || []).length, languages: p.length ? p[0].items.map((x) => x.language) : [] }; },
    asked: async () => (await call('seerr', '/api/v1/request/count', { wait, headers: { 'X-Api-Key': apiKey.seerr() } })).j.total,
    films: async () => (await call('radarr', '/api/v3/movie', { wait, headers: { 'X-Api-Key': apiKey.arr('radarr') } })).j.filter((x) => x.hasFile).length,
  };
  const OF = { sources: 'prowlarr', usenet: 'sabnzbd', subs: 'bazarr', asked: 'seerr', films: 'radarr' };
  let cache = { at: 0, v: null }, tried = 0;
  async function status(busy) {
    if (cache.v && Date.now() - cache.at < 3000) return { ...cache.v, busy };
    const s = readJson(STATE) || {}, l = s.linked, now = mine(), plex = !!plexKey(), v = { user: USER, pass: now.map(passOf).find(Boolean) || '', apps: Object.fromEntries(now.map((id) => [id, !!passOf(id)])), plex, skip: s.skip || {}, wrong: (l && l.wrong) || '', seerr: s.seerr || '', quality: s.quality || '' };
    v.linked = !!l && !l.wrong && now.length > 0 && now.every((id) => l.apps.includes(id)) && (!plex || l.plex);
    await Promise.all(Object.keys(LOOK).map(async (k) => { v[k] = null; if (now.includes(OF[k])) try { v[k] = await LOOK[k](); } catch { /* it is off, or still starting */ } }));
    v.nzb = v.sources && v.sources.usenet; v.sources = v.sources && v.sources.all;
    v.vpn = await vpn.status(); cache = { at: Date.now(), v };
    // Somebody signed in on the page of Plex itself: connect the others to it.
    if (plex && l && !l.plex && !busy && Date.now() - tried > 60000) { tried = Date.now(); relink(); }
    return { ...v, busy };
  }
  const DO = {
    // The code comes from plex.tv/claim, and says that this Plex belongs to that account. It works for four minutes.
    async plex({ code }) {
      if (!has('plex')) throw new Say('Plex is not installed.');
      if (typeof code !== 'string' || !/^claim-[\w-]{10,80}$/.test(code.trim())) throw new Say('That is not a code of Plex. It starts with "claim-".');
      if (!plexKey()) {
        try { await call('plex', `/myplex/claim?token=${code.trim()}`, { method: 'POST' }); await until(plexKey, 20); } catch { throw new Say('Plex did not accept the code. A code works for four minutes, so get a new one and try again.'); }
      }
      relink();
    },
    async subs({ languages }) {
      if (!has('bazarr')) throw new Say('Bazarr is not installed.');
      if (!Array.isArray(languages) || !languages.length || languages.length > 5 || !languages.every((x) => /^[a-z]{2}$/.test(x))) throw new Say('Choose a language.');
      const headers = { 'X-API-KEY': apiKey.baz() }, now = (await call('bazarr', '/api/system/settings', { headers })).j, old = (await call('bazarr', '/api/system/languages/profiles', { headers })).j;
      const one = { profileId: 1, name: 'EasyServer', cutoff: null, mustContain: [], mustNotContain: [], originalFormat: null, tag: null, items: languages.map((language, i) => ({ id: i + 1, language, audio_exclude: 'False', audio_only_include: 'False', hi: 'False', forced: 'False' })) };
      const all = (await call('bazarr', '/api/system/languages', { headers })).j.filter((x) => x.enabled).map((x) => x.code2);
      await call('bazarr', '/api/system/settings', { headers, form: [...new Set([...all, ...languages])].map((x) => ['languages-enabled', x]).concat(
        [['languages-profiles', JSON.stringify([one, ...old.filter((x) => x.profileId !== 1)])]], [...new Set([...(now.general.enabled_providers || []), ...FREE])].map((x) => ['settings-general-enabled_providers', x]),
        [['settings-general-serie_default_enabled', 'true'], ['settings-general-serie_default_profile', '1'], ['settings-general-movie_default_enabled', 'true'], ['settings-general-movie_default_profile', '1']]) });
    },
    async quality({ quality: q }) {
      if (!Object.hasOwn(TAKES, String(q))) throw new Say('Choose a quality.');
      const ids = Object.keys(KINDS).filter(has); if (!ids.length) throw new Say('Radarr and Sonarr are not installed.');
      for (const id of ids) {
        keys[id] = apiKey.arr(id);
        try { await quality(id, String(q), true); } catch (e) { console.error('quality:', e.message); throw new Say(`${byId.get(id).name} did not take the change. Is it switched on?`); }
      }
      await seerrQuality(String(q)).catch((e) => { console.error('quality:', e.message); throw new Say('Radarr and Sonarr are ready, but Seerr did not take the change. Is it switched on?'); });
      note({ quality: String(q) });
    },
    vpn: ({ vpn: b }) => vpn.act(b && typeof b === 'object' ? b : {}),
    async skip({ what, on }) { if (!['usenet', 'watch', 'vpn'].includes(what)) throw new Say('That is not possible.'); note({ skip: { ...(readJson(STATE) || {}).skip, [what]: on !== false } }); },
  };
  const act = async (b) => { if (!Object.hasOwn(DO, b.action)) throw new Say('That is not possible.'); await DO[b.action](b); cache.at = 0; };
  // Does something in Jellyfin as its owner, and signs out again.
  async function jellyfin(fn) {
    const who = 'MediaBrowser Client="EasyServer", Device="EasyServer", DeviceId="easyserver-space", Version="1"';
    const me = (await call('jellyfin', '/Users/AuthenticateByName', { body: { Username: USER, Pw: passOf('jellyfin') }, headers: { Authorization: who } })).j, headers = { Authorization: `${who}, Token="${me.AccessToken}"` };
    try { return await fn(headers); } finally { await call('jellyfin', '/Sessions/Logout', { method: 'POST', headers }).catch(() => {}); }
  }
  return { connect, status, act, USER, ids: APPS, mine, tools: { call, has, apiKey, passOf, plexKey, jellyfin } };
};
