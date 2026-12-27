'use strict';
// EasyServer agent: read-only numbers about this server. No dependencies.
// It only ever READS, and it opens no network port: the site talks to it through a socket file.
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const SOCKET = process.env.AGENT_SOCKET || '/run/easyserver/agent.sock';
const PROC = process.env.PROC_ROOT || '/proc';
const SYS = process.env.SYS_ROOT || '/sys';
const HOST = process.env.HOST_ROOT || '/host';
const DOCKER = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const SMI = process.env.NVIDIA_SMI || 'nvidia-smi';
const HZ = 100;
const PAGE = 4096;

const state = {
  host: os.hostname(), timezone: '', os: '', kernel: '', uptime: 0, load: [0, 0, 0],
  cpu: { pct: 0, cores: 0, model: '', temp: null },
  mem: { total: 0, used: 0, swapTotal: 0, swapUsed: 0 },
  net: { rx: 0, tx: 0 }, disks: [], gpus: [], gpuProcs: [], procs: [],
  containers: [], dockerError: null, at: 0,
  signs: { oom: null, errors: [], raid: [], hot: [], restartSince: 0 },
};

const read = (p) => fsp.readFile(p, 'utf8');
const quiet = (p) => read(p).catch(() => '');

// ---------- CPU, memory, network ----------
let prevCpu = null;
let prevNet = null;

async function sampleCore() {
  const [stat, meminfo, loadavg, uptime, netdev] = await Promise.all(
    ['stat', 'meminfo', 'loadavg', 'uptime', 'net/dev'].map((f) => quiet(path.join(PROC, f))));

  const n = (stat.split('\n')[0] || '').trim().split(/\s+/).slice(1, 9).map(Number);
  if (n.length >= 5) {
    const total = n.reduce((a, b) => a + b, 0);
    const idle = n[3] + n[4];
    if (prevCpu && total > prevCpu.total) {
      state.cpu.pct = clamp(100 * (1 - (idle - prevCpu.idle) / (total - prevCpu.total)));
    }
    prevCpu = { total, idle };
  }
  state.cpu.cores = (stat.match(/^cpu\d+/gm) || []).length || 1;

  const m = {};
  for (const line of meminfo.split('\n')) {
    const x = /^(\w+):\s+(\d+)/.exec(line);
    if (x) m[x[1]] = Number(x[2]) * 1024;
  }
  state.mem = {
    total: m.MemTotal || 0, used: (m.MemTotal || 0) - (m.MemAvailable || 0),
    swapTotal: m.SwapTotal || 0, swapUsed: (m.SwapTotal || 0) - (m.SwapFree || 0),
  };
  state.load = loadavg.split(' ').slice(0, 3).map(Number);
  state.uptime = Number(uptime.split(' ')[0]) || 0;

  // Physical-looking interfaces only, so container traffic is not counted twice.
  let rx = 0, tx = 0;
  for (const line of netdev.split('\n').slice(2)) {
    const x = /^\s*([^:]+):\s*(.*)$/.exec(line);
    if (!x || !/^(en|eth|wl|ww)/.test(x[1])) continue;
    const f = x[2].trim().split(/\s+/).map(Number);
    rx += f[0]; tx += f[8];
  }
  const t = Date.now();
  if (prevNet && t > prevNet.t) {
    const s = (t - prevNet.t) / 1000;
    state.net = { rx: Math.max(0, (rx - prevNet.rx) / s), tx: Math.max(0, (tx - prevNet.tx) / s) };
  }
  prevNet = { rx, tx, t };
}

async function sampleTemp() {
  let hottest = null;
  for (const d of await fsp.readdir(path.join(SYS, 'class/hwmon')).catch(() => [])) {
    const dir = path.join(SYS, 'class/hwmon', d);
    if (!/coretemp|k10temp|zenpower/.test(await quiet(path.join(dir, 'name')))) continue;
    for (const f of await fsp.readdir(dir).catch(() => [])) {
      if (!/^temp\d+_input$/.test(f)) continue;
      const c = Number(await quiet(path.join(dir, f))) / 1000;
      if (c > 0 && c < 150) hottest = Math.max(hottest || 0, c);
    }
  }
  state.cpu.temp = hottest;
}

// ---------- Signs of trouble ----------
async function sampleSigns() {
  const s = { oom: null, errors: [], raid: [], hot: [], restartSince: 0 };
  const oom = /^oom_kill (\d+)/m.exec(await quiet(path.join(PROC, 'vmstat'))); if (oom) s.oom = Number(oom[1]); // programs that Linux stopped
  for (const d of await fsp.readdir(path.join(SYS, 'fs/ext4')).catch(() => [])) if (Number(await quiet(path.join(SYS, 'fs/ext4', d, 'errors_count'))) > 0) s.errors.push(d);
  // Linux RAID: [2/1] [U_] means that one of two disks is gone.
  for (const m of (await quiet(path.join(PROC, 'mdstat'))).matchAll(/^(md\S*) : [^\n]*\n[^\n]*\[(\d+)\/(\d+)\]/gm)) if (Number(m[3]) < Number(m[2])) s.raid.push(m[1]);
  for (const p of await fsp.readdir(path.join(PROC, 'spl/kstat/zfs')).catch(() => [])) { const t = (await quiet(path.join(PROC, 'spl/kstat/zfs', p, 'state'))).trim(); if (t && t !== 'ONLINE') s.raid.push(p); }
  for (const d of await fsp.readdir(path.join(SYS, 'class/hwmon')).catch(() => [])) {
    const kind = (await quiet(path.join(SYS, 'class/hwmon', d, 'name'))).trim(), c = Number(await quiet(path.join(SYS, 'class/hwmon', d, 'temp1_input'))) / 1000;
    if (/^(nvme|drivetemp)$/.test(kind) && c > 0 && c < 150) s.hot.push({ id: d, kind, temp: c });
  }
  const r = await fsp.stat(path.join(HOST, 'run/reboot-required')).catch(() => null); if (r) s.restartSince = r.mtimeMs;
  state.signs = s;
}

async function sampleStatic() {
  const cpuinfo = await quiet(path.join(PROC, 'cpuinfo'));
  state.cpu.model = ((/model name\s*:\s*(.+)/.exec(cpuinfo) || [])[1] || '').replace(/\((R|TM)\)|CPU|@.*$/g, '').replace(/\s+/g, ' ').trim();
  const rel = await quiet(path.join(HOST, 'etc/os-release')) || await quiet(path.join(HOST, 'usr/lib/os-release'));
  state.os = (/PRETTY_NAME="?([^"\n]+)/.exec(rel) || [])[1] || '';
  // Debian 13 has no /etc/timezone any more, only this link.
  const zone = await fsp.readlink(path.join(HOST, 'etc/localtime')).catch(() => '');
  state.timezone = zone.split('zoneinfo/')[1] || (await quiet(path.join(HOST, 'etc/timezone'))).trim();
  state.kernel = (await quiet(path.join(PROC, 'sys/kernel/osrelease'))).trim();
}

// ---------- Processes ----------
let prevProcs = new Map();
let prevProcsAt = 0;
const INTERPRETER = /^(python[\d.]*|node|java|perl|ruby|bash|sh)$/;

async function sampleProcs() {
  const at = Date.now();
  const pids = (await fsp.readdir(PROC).catch(() => [])).filter((x) => /^\d+$/.test(x));
  const next = new Map();
  const list = [];
  const elapsed = (at - prevProcsAt) / 1000;
  for (const pid of pids) {
    const s = await quiet(path.join(PROC, pid, 'stat'));
    const end = s.lastIndexOf(')');
    if (end < 0) continue;
    const f = s.slice(end + 2).split(' ');
    const rss = Number(f[21]) * PAGE;
    if (!rss) continue; // kernel thread
    const ticks = Number(f[11]) + Number(f[12]);
    const key = pid + ':' + f[19];
    next.set(key, ticks);
    const before = prevProcs.get(key);
    const cpu = before === undefined ? 0 : clamp(100 * (ticks - before) / HZ / elapsed / (state.cpu.cores || 1));
    list.push({ pid: Number(pid), name: s.slice(s.indexOf('(') + 1, end), cpu, mem: rss });
  }
  prevProcs = next; prevProcsAt = at;

  const top = new Set([
    ...[...list].sort((a, b) => b.cpu - a.cpu).slice(0, 25),
    ...[...list].sort((a, b) => b.mem - a.mem).slice(0, 25),
  ]);
  for (const p of top) {
    // "python3" says little, so add the script's file name. Other arguments are
    // left out on purpose: command lines often contain passwords and keys.
    if (!INTERPRETER.test(p.name)) continue;
    const args = (await quiet(path.join(PROC, String(p.pid), 'cmdline'))).split('\0').slice(1);
    const script = args.find((a) => /\.(py|js|mjs|cjs|jar|pl|rb|sh)$/.test(a) && !a.startsWith('-'));
    if (script) p.name += ' ' + path.posix.basename(script);
  }
  state.procs = [...top];
  state.procCount = list.length;
}

// ---------- Disks ----------
const SKIP_FS = /^(proc|sysfs|tmpfs|devtmpfs|devpts|cgroup2?|overlay|squashfs|nsfs|mqueue|debugfs|tracefs|securityfs|pstore|bpf|autofs|configfs|fusectl|hugetlbfs|binfmt_misc|ramfs|efivarfs|rpc_pipefs|fuse\.(gvfsd-fuse|portal|lxcfs|snapfuse))$/;
const pendingFs = new Set();

async function sampleDisks() {
  const text = await quiet(path.join(PROC, 'self/mounts'));
  // The whole disk is lent read-only to this container, so look at the disk's own setting instead.
  const locked = new Set((await quiet(path.join(PROC, 'self/mountinfo'))).split('\n').map((l) => l.split(' - ')).filter((x) => x[1] && x[1].split(' ').pop().split(',').includes('ro')).map((x) => x[0].split(' ')[4]));
  const seen = new Set();
  const out = [];
  for (const line of text.split('\n')) {
    const [dev, rawMount, type] = line.split(' ');
    if (!rawMount || SKIP_FS.test(type)) continue;
    const mount = rawMount.replace(/\\040/g, ' ');
    if (mount !== '/host' && !mount.startsWith('/host/')) continue;
    const shown = mount.slice(5) || '/';
    if (seen.has(dev) || /^\/(boot|snap|var\/lib\/docker|run)(\/|$)/.test(shown)) continue;
    seen.add(dev);
    if (pendingFs.has(shown)) continue; // a dead network mount must not pile up calls
    pendingFs.add(shown);
    const call = fsp.statfs(path.join(HOST, shown)).finally(() => pendingFs.delete(shown));
    call.catch(() => {});
    const s = await Promise.race([call, sleep(2000)]).catch(() => null);
    if (!s || !s.blocks) continue;
    out.push({ mount: shown, type, readOnly: locked.has(rawMount), total: s.blocks * s.bsize, used: (s.blocks - s.bfree) * s.bsize, files: s.files ? 100 * (1 - s.ffree / s.files) : null });
  }
  state.disks = out;
}

// ---------- NVIDIA GPU ----------
let gpuMissing = 0;
const smi = (args) => new Promise((ok, no) =>
  execFile(SMI, args, { timeout: 5000 }, (e, out) => (e ? no(e) : ok(out))));
const num = (x) => (x === undefined || x === '' || isNaN(Number(x)) ? null : Number(x));

async function sampleGpu() {
  if (gpuMissing > Date.now()) return;
  try {
    const out = await smi(['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit,fan.speed', '--format=csv,noheader,nounits']);
    state.gpus = out.trim().split('\n').filter(Boolean).map((l) => {
      const c = l.split(',').map((x) => x.trim());
      return { name: c[0].replace(/^NVIDIA /, ''), pct: num(c[1]), memUsed: num(c[2]) * 1048576, memTotal: num(c[3]) * 1048576, temp: num(c[4]), power: num(c[5]), powerMax: num(c[6]), fan: num(c[7]) };
    });
    const apps = await smi(['--query-compute-apps=pid,process_name,used_memory', '--format=csv,noheader,nounits']).catch(() => '');
    state.gpuProcs = apps.trim().split('\n').filter(Boolean).map((l) => {
      const c = l.split(',').map((x) => x.trim());
      return { pid: Number(c[0]), name: path.posix.basename(c[1] || ''), mem: (num(c[2]) || 0) * 1048576 };
    });
  } catch {
    state.gpus = []; state.gpuProcs = [];
    gpuMissing = Date.now() + 60000; // no GPU or driver trouble: look again in a minute
  }
}

// ---------- Docker ----------
const docker = (url) => new Promise((ok, no) => {
  const req = http.get({ socketPath: DOCKER, path: url, headers: { Host: 'docker' }, timeout: 8000 }, (res) => {
    let b = '';
    res.setEncoding('utf8');
    res.on('data', (d) => { b += d; });
    res.on('end', () => {
      if (res.statusCode !== 200) return no(new Error('Docker answered ' + res.statusCode));
      try { ok(JSON.parse(b)); } catch (e) { no(e); }
    });
  });
  req.on('timeout', () => req.destroy(new Error('Docker timed out')));
  req.on('error', no);
});
const prevStats = new Map();

async function sampleDocker() {
  let list;
  try { list = await docker('/containers/json?all=1'); } catch (e) {
    state.containers = []; state.dockerError = e.code === 'ENOENT' ? 'Docker is not installed' : e.message;
    return;
  }
  state.dockerError = null;
  const alive = new Set();
  const containers = await Promise.all(list.map(async (c) => {
    const o = {
      id: c.Id.slice(0, 12), name: (c.Names[0] || c.Id.slice(0, 12)).replace(/^\//, ''),
      image: c.Image.replace(/@sha256.*/, ''), state: c.State, status: c.Status,
      project: (c.Labels || {})['com.docker.compose.project'] || '',
      hostNet: (c.HostConfig || {}).NetworkMode === 'host', cpu: null, mem: null,
      ports: uniquePorts(c.Ports || []),
    };
    if (c.State !== 'running') return o;
    alive.add(c.Id);
    try {
      const s = await docker(`/containers/${c.Id}/stats?stream=false&one-shot=true`);
      const used = ((s.cpu_stats || {}).cpu_usage || {}).total_usage || 0;
      const t = Date.now();
      const p = prevStats.get(c.Id);
      if (p && t > p.t) o.cpu = clamp((used - p.used) / 1e6 / (t - p.t) / (state.cpu.cores || 1) * 100);
      prevStats.set(c.Id, { used, t });
      const ms = s.memory_stats || {};
      const cache = (ms.stats || {}).inactive_file || (ms.stats || {}).total_inactive_file || 0;
      if (ms.usage) o.mem = ms.usage - cache;
    } catch { /* container stopped in between */ }
    return o;
  }));
  for (const id of prevStats.keys()) if (!alive.has(id)) prevStats.delete(id);
  state.containers = containers;
}

function uniquePorts(ports) {
  const m = new Map();
  for (const p of ports) {
    if (!p.PublicPort) continue;
    // Published on 127.0.0.1 only: not reachable from another machine.
    const local = /^(127\.|::1$)/.test(p.IP || '');
    const k = p.PublicPort + p.Type;
    if (!m.has(k) || !local) m.set(k, { public: p.PublicPort, private: p.PrivatePort, type: p.Type, local });
  }
  return [...m.values()].sort((a, b) => a.public - b.public);
}

// ---------- Scheduling ----------
const clamp = (x) => Math.min(100, Math.max(0, x || 0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastLive = 0;

// Quick updates while somebody has the page open, a slow pulse otherwise.
async function loop(fn, fast, slow) {
  for (;;) {
    await fn().catch((e) => console.error(fn.name, e.message));
    state.at = Date.now();
    const start = Date.now();
    do await sleep(Math.min(fast, 1000));
    while (Date.now() - start < (Date.now() - lastLive < 15000 ? fast : slow));
  }
}

if (process.platform !== 'win32') fs.rmSync(SOCKET, { force: true }); // left over from the last run
http.createServer((req, res) => {
  const send = (code, body) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const url = new URL(req.url, 'http://x');
  if (req.method !== 'GET' || url.pathname !== '/stats') return send(404, { error: 'Not found' });
  if (url.searchParams.has('live')) lastLive = Date.now();
  send(200, state);
}).listen(SOCKET, () => {
  // The folder belongs to the group of the site, so the site can use the socket and others cannot.
  if (process.platform !== 'win32') fs.chmodSync(SOCKET, 0o660);
  console.log('Agent is ready');
});

sampleStatic();
loop(sampleCore, 2000, 15000);
loop(sampleGpu, 2000, 15000);
loop(sampleProcs, 4000, 30000);
loop(sampleDocker, 5000, 30000);
loop(sampleTemp, 5000, 30000);
loop(sampleDisks, 30000, 60000);
loop(sampleSigns, 10000, 30000);
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
