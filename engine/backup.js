'use strict';
// Copies every app to a backup disk, and puts a copy back. Each copy is a complete folder. Files that did not
// change are shared between copies (hard links), so ten copies take little more space than one.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

module.exports = (e) => {
  const { Say, plain, sleep, APPS, LIST, byId, parts, installed, info, setInfo, dirOf, onHost, docker, compose, readJson, save, readFiles, writeFiles, remember, understand, pagePort, envText, apply, choosePort, makeFolder, network, undo, lanAddress, UID, GID, SPEED, claim } = e;
  const FILE = path.join(APPS, '.backup.json');
  const RSYNC = (process.env.RSYNC_BIN || 'rsync').split('|');
  const MOUNTS = process.env.MOUNTINFO || '/proc/self/mountinfo';
  const NAME = /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d(-\d+)?$/;
  const conf = () => ({ on: false, folder: '', hour: 3, keep: 7, timezone: 'UTC', last: null, slot: '', stopped: '', ...(readJson(FILE) || {}) });
  const set = (o) => save(FILE, { ...conf(), ...o });
  const now = { id: '', step: '' }; // the app that is being copied

  // ---------- The disk ----------
  const goodFolder = (f) => typeof f === 'string' && /^\/[\w .\-/]*\/easyserver-backup$/.test(f) && !f.split('/').includes('..');
  // A disk that is not connected leaves an empty folder. Writing there would fill the system disk.
  function connected(folder) {
    const m = path.posix.dirname(folder);
    if (m === '/srv') return true;
    try { return fs.readFileSync(MOUNTS, 'utf8').split('\n').some((l) => (l.split(' ')[4] || '').replace(/\\040/g, ' ') === '/host' + m); } catch { return false; }
  }
  function ready(c) {
    if (!goodFolder(c.folder)) throw new Say('Choose a disk for the backup first.');
    if (!connected(c.folder)) throw new Say('The backup disk is not connected.');
  }
  const spaceOn = async (p) => { const s = await fs.promises.statfs(p); return s.bavail * s.bsize; };

  function rsync(args, where) {
    return new Promise((ok, no) => {
      const p = spawn(RSYNC[0], [...RSYNC.slice(1), '-rlptgoH', '--numeric-ids', '--delete', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = '';
      p.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
      p.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
      p.on('error', no);
      p.on('close', (c) => {
        if (c === 0) return ok(out);
        if (/no space left/i.test(err)) return no(Object.assign(new Say(`There is not enough space on ${where}.`), { full: true }));
        if (/read-only file system/i.test(err)) return no(new Say(`Nothing can be written on ${where}. It may be damaged.`));
        console.error('rsync', c, err);
        no(new Say(`Some files could not be copied: ${err.trim().split('\n')[0].slice(0, 200)}`));
      });
    });
  }

  // ---------- The copies ----------
  const snaps = (folder, id) => {
    const base = path.join(onHost(folder), id);
    let all = []; try { all = fs.readdirSync(base).filter((x) => NAME.test(x)); } catch { return []; }
    return all.map((name) => ({ name, ...(readJson(path.join(base, name, 'backup.json')) || {}) })).filter((x) => x.at).sort((a, b) => b.at - a.at);
  };
  const local = (tz) => { try { return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'medium' }).format(new Date()); } catch { return new Date().toISOString().slice(0, 19).replace('T', ' '); } };
  const isOn = async (app) => /true/.test(await docker(['inspect', '-f', '{{.State.Running}}', ...parts(app)]).catch(() => ''));

  async function copy(id, say, spare) {
    const c = conf(); ready(c);
    const app = byId.get(id), i = info(id), src = onHost(`${i.files}/apps/${id}`);
    const base = path.join(onHost(c.folder), id), part = path.join(base, '.partial'), files = path.join(part, 'files');
    fs.mkdirSync(files, { recursive: true, mode: 0o700 }); fs.chmodSync(onHost(c.folder), 0o700); // there are passwords inside
    const old = snaps(c.folder, id)[0];
    const args = [...(old ? ['--link-dest=' + path.join(base, old.name, 'files')] : []), src + '/', files + '/'];
    if (!fs.existsSync(src)) throw new Say('Its folder is not there. Is the disk with the app files connected?');
    say('Looking for changes');
    const need = Number((/Total transferred file size: ([\d,.]+)/.exec(await rsync(['--dry-run', '--stats', ...args], 'the backup disk')) || [0, '0'])[1].replace(/\D/g, ''));
    if (need + 1e9 > await spaceOn(files)) throw Object.assign(new Say(`There is not enough space on the backup disk. ${app.name} needs ${Math.ceil(need / 1e9) || 1} GB more, and 1 GB must stay free.`), { full: true });
    // First while the app runs, which can take long. Then the app stops for a moment, so its database is complete.
    say('Copying');
    await rsync(args, 'the backup disk').catch((x) => { if (x.full) throw x; });
    const on = await isOn(app);
    try {
      if (on) { set({ stopped: id }); say('Switched off for a moment'); await compose(id, ['stop'], 5); }
      await rsync(args, 'the backup disk');
    } finally {
      if (on) { await compose(id, ['up', '-d'], 10).catch((x) => { throw new Say(`${app.name} did not start again after copying: ${plain(x)}`); }); set({ stopped: '' }); }
    }
    writeFiles(path.join(part, 'setup'), readFiles(dirOf(id)));
    save(path.join(part, 'backup.json'), { id, at: Date.now(), port: i.port });
    let name = local(c.timezone).replace(' ', '_').replace(/:/g, '-');
    if (fs.existsSync(path.join(base, name))) { let n = 2; while (fs.existsSync(path.join(base, `${name}-${n}`))) n++; name += '-' + n; }
    fs.renameSync(part, path.join(base, name));
    for (const x of snaps(c.folder, id).slice(c.keep)) if (x.name !== spare) fs.rmSync(path.join(base, x.name), { recursive: true, force: true });
  }

  // ---------- The work ----------
  async function backup(job) {
    const at = Date.now(), done = [], failed = []; let error = '';
    try {
      ready(conf());
      const ids = installed();
      for (const [n, id] of ids.entries()) {
        now.id = id;
        try { await copy(id, (t) => { now.step = t; job.step = `${byId.get(id).name}, ${n + 1} of ${ids.length}`; }); done.push(id); } catch (x) { failed.push({ id, error: plain(x) }); }
      }
    } catch (x) { error = plain(x); } finally { now.id = ''; now.step = ''; }
    set({ last: { at, took: Math.round((Date.now() - at) / 1000), done, failed, error } });
  }
  const setEnv = (t, o) => { for (const [k, v] of Object.entries(o)) { const l = `${k}='${String(v).replace(/'/g, '')}'`, r = new RegExp(`^\\s*${k}\\s*=.*$`, 'm'); t = r.test(t) ? t.replace(r, () => l) : t.replace(/\n*$/, '\n') + l + '\n'; } return t; };
  async function restore(job) {
    const c = conf(); ready(c);
    const id = job.id, app = byId.get(id), from = path.join(onHost(c.folder), id, job.copy), man = snaps(c.folder, id).find((x) => x.name === job.copy);
    if (!man) throw new Say('That copy is not on the backup disk any more.');
    const f = readFiles(path.join(from, 'setup')); let i = info(id);
    if (i) {
      job.step = 'Copying how it is now';
      await copy(id, () => {}, job.copy);
      const is = envText(readFiles(dirOf(id)).env), stay = {};
      for (const k of ['DATA', 'MEDIA', 'PORT', 'PUID', 'PGID', 'LAN_IP']) if (is[k] !== undefined) stay[k] = is[k];
      f.env = setEnv(f.env, stay);
      job.step = 'Putting the copy back';
      await compose(id, ['stop'], 5);
      await rsync([path.join(from, 'files') + '/', onHost(is.DATA) + '/'], 'the disk of the apps');
      remember(id); writeFiles(dirOf(id), f); claim(id, is.DATA, Number(is.PUID || UID), Number(is.PGID || GID));
    } else {
      const DATA = `${job.files}/apps/${id}`, MEDIA = `${job.files}/media`, full = onHost(DATA);
      if (fs.existsSync(full) && fs.readdirSync(full).length) throw new Say(`There are still files of ${app.name} in ${DATA}. Install ${app.name} first, and then restore. That way those files are copied before they are replaced.`);
      const names = (await docker(['ps', '-a', '--format', '{{.Names}}'])).split('\n').map((x) => x.trim()), clash = parts(app).find((p) => names.includes(p));
      if (clash) throw new Say(`This server already has a container with the name ${clash}. EasyServer does not touch it.`);
      const port = await choosePort(app, man.port);
      f.env = setEnv(f.env, { DATA, MEDIA, PORT: port, PUID: UID, PGID: GID, ...(app.lan ? { LAN_IP: lanAddress() } : {}) });
      try {
        writeFiles(dirOf(id), f);
        setInfo(id, { id, port, files: job.files, had: false, state: 'installing' });
        job.step = 'Putting the copy back';
        makeFolder(DATA, 'root'); if (app.media) { makeFolder(MEDIA, 'user'); for (const m of app.media) makeFolder(`${MEDIA}/${m}`, 'user'); }
        await rsync([path.join(from, 'files') + '/', full + '/'], 'the disk of the apps');
        claim(id, DATA); // the copy can come from another server
        await network();
        job.step = 'Downloading'; await compose(id, ['pull', '--quiet'], 60);
      } catch (x) { await undo(id); throw x; }
      setInfo(id, { id, port, files: job.files, state: 'installed' });
      fs.rmSync(path.join(APPS, '.kept', id + '.json'), { force: true });
    }
    const { config } = await understand(id, f);
    await apply(job, app, pagePort(app, config, envText(f.env)));
  }

  // ---------- Every night ----------
  // The slot is the last moment at which a backup was planned. A server that was off then makes it later.
  function slotNow(c) {
    const [day, time] = local(c.timezone).split(' ');
    return Number(time.slice(0, 2)) >= c.hour ? day : new Date(Date.parse(day) - 864e5).toISOString().slice(0, 10);
  }
  const due = () => { const c = conf(); return c.on && c.slot !== slotNow(c); };
  const taken = () => { const c = conf(); set({ slot: slotNow(c) }); };

  // The server went down while an app was switched off for its copy.
  async function begin() {
    const id = conf().stopped;
    if (!id) return;
    if (info(id)) await compose(id, ['up', '-d'], 10).catch((x) => console.error(id, x.message));
    set({ stopped: '' });
  }
  const brief = (busy) => { const c = conf(); return { on: c.on, folder: c.folder, last: c.last, busy: !!busy, step: busy ? busy.step : '', now: now.id, doing: now.step }; };
  return {
    WORK: { backup, restore }, setEnv, connected: (files) => connected(files), isOn, due, taken, begin, brief, ready: () => ready(conf()),
    canRestore: (id, name) => { const c = conf(); ready(c); if (!NAME.test(String(name)) || !snaps(c.folder, id).some((x) => x.name === name)) throw new Say('That copy is not on the backup disk any more.'); },
    set: (b) => {
      if (!goodFolder(b.folder)) throw new Say('Choose a disk for the backup.');
      const hour = Number(b.hour), keep = Number(b.keep);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Say('Choose a time.');
      if (!Number.isInteger(keep) || keep < 2 || keep > 60) throw new Say('Choose how many copies to keep.');
      if (!connected(b.folder)) throw new Say('That disk is not connected.');
      const c = { ...conf(), on: b.on === true, folder: b.folder, hour, keep, timezone: b.timezone };
      set({ on: c.on, folder: c.folder, hour, keep, timezone: c.timezone, slot: slotNow(c) }); // the first one comes tonight
    },
    list: async () => {
      const c = conf(), there = goodFolder(c.folder) && connected(c.folder);
      return { on: c.on, folder: c.folder, hour: c.hour, keep: c.keep, last: c.last, there, copies: there ? LIST.apps.map((a) => ({ id: a.id, copies: snaps(c.folder, a.id).map(({ name, at }) => ({ name, at })) })).filter((x) => x.copies.length) : [] };
    },
  };
};
