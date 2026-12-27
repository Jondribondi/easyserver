'use strict';
// Packs everything of EasyServer into one file, and unpacks it on another server. Films and music are not in it.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

module.exports = (e) => {
  const { Say, plain, APPS, HOST, byId, parts, installed, info, setInfo, dirOf, onHost, docker, compose, readJson, save, setEnv, envText, original, readFiles, fresh, choosePort, makeFolder, network, lanAddress, goodFiles, connected, isOn, waitFor, fence, add, UID, GID, VERSION } = e;
  const TAR = (process.env.TAR_BIN || 'tar').split('|');
  const DATA = path.join(path.dirname(APPS), 'data'), OFF = path.join(APPS, '.moving.json'), CARD = 'easyserver-move.json';
  const win = process.platform === 'win32';
  const run = (cmd, args, ok = [0]) => new Promise((yes, no) => {
    const p = spawn(cmd[0], [...cmd.slice(1), ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = '';
    p.stdout.on('data', (d) => { out = (out + d).slice(-200000); }); p.stderr.on('data', (d) => { err = (err + d).slice(-20000); }); p.on('error', no);
    p.on('close', (c) => { if (ok.includes(c)) return yes(out); console.error(cmd[0], c, err); no(new Say(/no space left/i.test(err) ? 'The disk is full.' : /not in gzip|unexpected end|does not look like/i.test(err) ? 'This file is damaged, or it is not a file from EasyServer.' : 'The file could not be made or read: ' + err.trim().split('\n').pop().slice(0, 200))); });
  });
  const tar = (...a) => run(TAR, a, [0, 1]); // 1: a file changed while it was read
  const used = async (p) => Number((await run(['du'], ['-sk', p], [0, 1])).split(/\s/)[0]) * 1024;
  const free = async (p) => { const s = await fs.promises.statfs(p); return s.bavail * s.bsize; };
  const gb = (n) => (n < 1e9 ? '1' : Math.ceil(n / 1e9)) + ' GB';

  // Four at a time, so the apps are off for a shorter time.
  async function some(list, fn) { const l = [...list]; await Promise.all([1, 2, 3, 4].map(async () => { while (l.length) await fn(l.shift()); })); }

  // Gives the files of one owner to another. Files that belong to somebody else inside the app stay as they are.
  function takeOver(full, from, uid = UID, gid = GID) {
    if (win || from === uid || !fs.existsSync(full)) return;
    const one = (p) => { const s = fs.lstatSync(p); if (s.uid === from) fs.lchownSync(p, uid, s.gid === from || from === 0 ? gid : s.gid); if (s.isDirectory()) for (const x of fs.readdirSync(p)) one(path.join(p, x)); };
    one(full);
  }
  // The folders that an app writes to itself get the user that the app runs as.
  function claim(id, data, uid = UID, gid = GID) {
    // Somebody's own version of the setup can still run as the user of the maker. Then nothing may change.
    const as = /^\s+user: *"?\$\{PUID\}/m; if (as.test(original(id)) && !as.test(readFiles(dirOf(id)).yml)) return;
    for (const [f, who] of Object.entries(byId.get(id).own)) { const p = onHost(`${data}/${f}`); if (who === 'user' && fs.existsSync(p)) takeOver(p, fs.statSync(p).uid, uid, gid); }
  }

  async function pack(job) {
    const to = onHost(job.to), dir = path.dirname(to), part = to + '.part', ids = installed();
    if (!fs.existsSync(dir)) throw new Say('That folder does not exist.');
    if (fs.existsSync(to)) throw new Say('There is already a file with that name.');
    const stage = path.join(APPS, '.stage'); fs.rmSync(stage, { recursive: true, force: true }); fs.mkdirSync(path.join(stage, 'files'), { recursive: true, mode: 0o700 });
    const on = [];
    try {
      job.step = 'Looking how much there is';
      let need = 0; for (const id of ids) { const p = onHost(`${info(id).files}/apps/${id}`); if (!fs.existsSync(p)) throw new Say(`The folder of ${byId.get(id).name} is not there. Is its disk connected?`); need += await used(p); fs.symlinkSync(p, path.join(stage, 'files', id)); }
      if (need + 1e9 > await free(dir)) throw new Say(`There is not enough space for the file. It can need ${gb(need + 1e9)}. Choose a place on another disk.`);
      fs.symlinkSync(APPS, path.join(stage, 'apps')); fs.symlinkSync(onHost(DATA), path.join(stage, 'data'));
      for (const id of ids) if (await isOn(byId.get(id))) on.push(id);
      save(path.join(stage, CARD), { version: VERSION, at: Date.now(), uid: UID, storage: job.files, apps: ids.map((id) => ({ id, on: on.includes(id) })) });
      save(OFF, on);
      job.step = 'Switching the apps off for a moment';
      await some(on, (id) => compose(id, ['stop'], 5));
      job.step = 'Packing';
      // Not the connection of Tailscale: two servers cannot be the same one.
      fs.writeFileSync(part, '', { mode: 0o600 });
      await tar('-I', 'gzip -1', '-cf', part, '--numeric-owner', '-C', stage, CARD, ...ids.map((id) => `apps/${id}/.`), ...(fs.existsSync(path.join(APPS, '.media.json')) ? ['apps/.media.json'] : []), '--exclude=data/setup-code', '--exclude=data/./setup-code', 'data/.', ...ids.map((id) => `files/${id}/.`));
      fs.renameSync(part, to);
      if (!win) { const s = fs.statSync(dir); fs.chownSync(to, s.uid, s.gid); }
    } finally {
      fs.rmSync(part, { force: true }); fs.rmSync(stage, { recursive: true, force: true });
      if (fs.existsSync(OFF)) { job.step = 'Starting the apps again'; await back(); }
    }
  }
  async function back() { await some((readJson(OFF) || []).filter((id) => info(id)), (id) => compose(id, ['up', '-d'], 10).catch((x) => console.error(id, x.message))); fs.rmSync(OFF, { force: true }); }

  async function unpack(job) {
    const from = onHost(job.from);
    if (!fs.existsSync(from)) throw new Say('That file is not there.');
    if (installed().length) throw new Say('This server already has apps from EasyServer. Unpack the file on a server without them.');
    job.step = 'Looking at the file';
    let card; try { card = JSON.parse(await tar('-xzOf', from, '--occurrence=1', CARD)); } catch (x) { if (x instanceof Say) throw x; throw new Say('This is not a file from EasyServer.'); }
    const num = (v) => String(v).split('.').reduce((n, x) => n * 1000 + Number(x), 0);
    if (num(card.version) > num(VERSION)) throw new Say(`The file is from EasyServer ${card.version}, and this server has ${VERSION}. Update this one first.`);
    const list = (card.apps || []).filter((a) => byId.has(a.id)), files = goodFiles(card.storage) && (card.storage === '/srv/easyserver' || connected(card.storage)) ? card.storage : '/srv/easyserver';
    const names = (await docker(['ps', '-a', '--format', '{{.Names}}'])).split('\n').map((x) => x.trim());
    for (const a of list) {
      const clash = parts(byId.get(a.id)).find((p) => names.includes(p)); if (clash) throw new Say(`This server already has a container with the name ${clash}. EasyServer does not touch it.`);
      const p = onHost(`${files}/apps/${a.id}`); if (fs.existsSync(p) && fs.readdirSync(p).length) throw new Say(`There are already files in ${files}/apps/${a.id}. Move that folder away first.`);
    }
    const root = onHost(files), tmp = path.join(root, '.moving'), done = [];
    makeFolder(files, 'root'); makeFolder(`${files}/apps`, 'root');
    if (fs.statSync(from).size * 2 + 2e9 > await free(root)) throw new Say(`There is not enough space on the disk for ${files}.`);
    fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { mode: 0o700 });
    try {
      job.step = 'Unpacking'; await tar('-xzf', from, '--numeric-owner', '-p', '-C', tmp);
      const ports = new Map();
      for (const a of list) {
        const app = byId.get(a.id), was = readJson(path.join(tmp, 'apps', a.id, 'easyserver.json')), port = await choosePort(app, was.port, [...ports.values()]); ports.set(a.id, port);
        const D = `${files}/apps/${a.id}`, M = `${files}/media`, env = path.join(tmp, 'apps', a.id, '.env'), old = fs.readFileSync(env, 'utf8');
        fs.writeFileSync(env, setEnv(old, { DATA: D, MEDIA: M, PORT: port, ...(envText(old).PUID ? { PUID: UID, PGID: GID } : {}), ...(app.lan ? { LAN_IP: lanAddress() } : {}) }), { mode: 0o600 });
        save(path.join(tmp, 'apps', a.id, 'easyserver.json'), { ...was, port, files, state: 'installed' });
      }
      job.step = 'Putting everything in its place';
      for (const a of list) {
        done.push(a.id);
        const D = onHost(`${files}/apps/${a.id}`); if (fs.existsSync(D)) fs.rmdirSync(D);
        fs.renameSync(path.join(tmp, 'files', a.id), D);
        fs.cpSync(path.join(tmp, 'apps', a.id), dirOf(a.id), { recursive: true }); fresh(a.id); claim(a.id, `${files}/apps/${a.id}`);
        const app = byId.get(a.id); if (app.media) { makeFolder(`${files}/media`, 'user'); for (const m of app.media) makeFolder(`${files}/media/${m}`, 'user'); }
      }
      if (fs.existsSync(path.join(tmp, 'apps', '.media.json'))) fs.copyFileSync(path.join(tmp, 'apps', '.media.json'), path.join(APPS, '.media.json'));
      // The site: password, name, links, look and alerts.
      const data = onHost(DATA), own = fs.statSync(data), conf = path.join(tmp, 'data', 'config.json'), c = readJson(conf);
      if (c) save(conf, { ...c, storage: files });
      fs.rmSync(path.join(data, 'setup-code'), { force: true });
      for (const f of fs.readdirSync(path.join(tmp, 'data'))) { fs.rmSync(path.join(data, f), { recursive: true, force: true }); fs.cpSync(path.join(tmp, 'data', f), path.join(data, f), { recursive: true }); }
      const give = (p) => { if (win) return; fs.lchownSync(p, own.uid, own.gid); if (fs.lstatSync(p).isDirectory()) for (const x of fs.readdirSync(p)) give(path.join(p, x)); }; give(data);
    } catch (x) {
      for (const id of done) { fs.rmSync(dirOf(id), { recursive: true, force: true }); fs.rmSync(onHost(`${files}/apps/${id}`), { recursive: true, force: true }); }
      throw x;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    for (const a of list) if (a.on !== false) add({ id: a.id, action: 'land' });
  }
  // The first start on the new server.
  async function land(job) {
    const app = byId.get(job.id);
    await network(); job.step = 'Downloading'; await compose(job.id, ['pull', '--quiet'], 60);
    job.step = 'Starting'; await fence(); await compose(job.id, ['up', '-d'], 10);
    job.step = 'Waiting for its page'; await waitFor(app, info(job.id).port);
  }
  // Lets apps that ran as the person who installed EasyServer run as a user of their own.
  async function settle(job) {
    const ids = installed(), media = new Set(), on = []; let old = -1;
    for (const id of ids) if (await isOn(byId.get(id))) on.push(id);
    save(OFF, on);
    try {
      for (const id of ids) {
        const i = info(id), f = path.join(dirOf(id), '.env'), t = fs.readFileSync(f, 'utf8'), was = Number(envText(t).PUID);
        job.step = byId.get(id).name;
        if (byId.get(id).media) media.add(`${i.files}/media`);
        if (was === UID) continue;
        old = was; await compose(id, ['stop'], 5); fresh(id); claim(id, `${i.files}/apps/${id}`);
        fs.writeFileSync(f, setEnv(t, { PUID: UID, PGID: GID }), { mode: 0o600 });
      }
      job.step = 'The media folder';
      if (old > 0) for (const m of media) { takeOver(onHost(m), old); for (const d of ['', ...fs.readdirSync(onHost(m))]) { const p = path.join(onHost(m), d); if (!win && fs.lstatSync(p).isDirectory()) fs.chmodSync(p, 0o2775); } }
    } finally { job.step = 'Starting the apps again'; await back(); }
  }
  const okPath = (p) => { if (typeof p !== 'string' || !path.posix.isAbsolute(p) || p.split('/').includes('..') || p.length > 500) throw new Say('That place is not right.'); return p; };
  return { WORK: { pack, unpack, land, settle }, claim, begin: back, okPath };
};
