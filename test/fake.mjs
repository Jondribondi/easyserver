// A pretend server for tests: Docker, two app sites and the numbers of a Linux machine.
// usage: node fake.mjs FOLDER [empty]   then stop it by making FOLDER/stop
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path'; import cp from 'node:child_process'; import crypto from 'node:crypto';
const D = path.resolve(process.argv[2]), empty = process.argv[3] === 'empty', here = import.meta.dirname, win = process.platform === 'win32';
const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(D, f)), { recursive: true }); fs.writeFileSync(path.join(D, f), t); };
const tag = path.basename(D), dock = win ? `\\\\.\\pipe\\esdock-${tag}` : path.join(D, 'docker.sock'), sock = win ? `\\\\.\\pipe\\esagent-${tag}` : path.join(D, 'agent.sock');
const SHIFT = Number(process.env.SHIFT || 0); // so two tests can run at once
let t = 0;
const numbers = () => { t++; const busy = 300 * t + 60 * (t % 5);
  put('proc/stat', `cpu  ${busy} 0 ${busy / 2} ${3000 * t} 0 0 0 0 0 0\ncpu0 1 1 1 1\ncpu1 1 1 1 1\ncpu2 1 1 1 1\ncpu3 1 1 1 1\n`);
  put('proc/net/dev', `h\nh\n  eth0: ${t * 400000} 0 0 0 0 0 0 0 ${t * 90000} 0 0 0 0 0 0 0\n`); };
numbers(); setInterval(numbers, 1000);
put('proc/meminfo', 'MemTotal: 16318000 kB\nMemAvailable: 9800000 kB\nSwapTotal: 4000000 kB\nSwapFree: 3900000 kB\n');
put('proc/uptime', '273600.5 1'); put('proc/loadavg', '0.3 0.4 0.5 1/300 1'); put('proc/cpuinfo', 'model name : Intel(R) Core(TM) i5-8500T CPU @ 2.10GHz\n'); put('proc/sys/kernel/osrelease', '6.8.0');
put('host/etc/os-release', 'PRETTY_NAME="Ubuntu 26.04 LTS"\n'); if (win) put('host/etc/timezone', 'Atlantic/Reykjavik\n'); else fs.symlinkSync('/usr/share/zoneinfo/Atlantic/Reykjavik', path.join(D, 'host/etc/localtime')); /* like Debian 13 */ fs.mkdirSync(path.join(D, 'host/mnt/media'), { recursive: true });
put('proc/self/mounts', '/dev/sda2 /host ext4 ro 0 0\n/dev/sdb1 /host/mnt/media ext4 ro 0 0\n');
put('proc/self/mountinfo', '1 0 8:2 / /host ro - ext4 /dev/sda2 rw\n2 1 8:17 / /host/mnt/media ro - ext4 /dev/sdb1 ' + (process.env.RO ? 'ro' : 'rw') + '\n');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const site = (port, own) => http.createServer((q, s) => { if (q.url === '/favicon.ico') { if (own) return s.end(png); s.statusCode = 404; return s.end(); } s.end('<title>app</title>'); }).listen(port, '127.0.0.1');
site(28096 + SHIFT, true); site(22283 + SHIFT, false);
const P = (pub, prv, IP = '0.0.0.0') => ({ PublicPort: pub, PrivatePort: prv, Type: 'tcp', IP });
const cli = path.join(D, 'cli.json'); // containers that the pretend docker command started
const up = new Map();
setInterval(() => { let c = []; try { c = JSON.parse(fs.readFileSync(cli, 'utf8')).containers; } catch { return; } const want = new Map(c.filter((x) => x.State === 'running' && x.port).map((x) => [x.port, x])); for (const [p, s] of up) if (!want.has(p)) { s.close(); s.closeAllConnections(); up.delete(p); } for (const p of want.keys()) if (!up.has(p)) up.set(p, http.createServer((q, s) => { if (fs.existsSync(D + '/hang')) return; s.statusCode = q.url === '/favicon.ico' ? 404 : 200; s.end('app'); }).listen(p, '0.0.0.0').on('error', () => {})); }, 150);
const more = () => { try { return JSON.parse(fs.readFileSync(cli, 'utf8')).containers.map((c) => ({ Id: c.name.padEnd(64, 'x'), Names: ['/' + c.name], Image: c.name, State: c.State, Status: c.State, Ports: c.port ? [P(c.port, 80)] : [], Labels: {}, HostConfig: { NetworkMode: 'bridge' } })); } catch { return []; } };
const list = empty ? [] : [[SHIFT ? 'other-app' : 'jellyfin', [P(28096 + SHIFT, 8096)]], ['immich_server', [P(22283 + SHIFT, 2283)]], ['immich_db', [P(25432, 5432, '127.0.0.1')]], ['old-test', [], 'exited'], ['easyserver', []], ['easyserver-agent', []]]
  .map(([n, Ports, State = 'running'], i) => ({ Id: String(i).repeat(64), Names: ['/' + n], Image: n, State, Status: State, Ports, Labels: {}, HostConfig: { NetworkMode: 'bridge' } }));
http.createServer((q, s) => { s.setHeader('Content-Type', 'application/json'); if (q.url.startsWith('/containers/json')) return s.end(JSON.stringify([...list, ...more()])); const i = (Number(q.url[12]) || 0) + 1; s.end(JSON.stringify({ cpu_stats: { cpu_usage: { total_usage: Date.now() * 9000 * i } }, memory_stats: { usage: 210e6 * i, stats: { inactive_file: 1e7 } } })); }).listen(dock);
const kid = cp.spawn(process.execPath, [path.join(here, '../agent/agent.js')], { stdio: 'inherit', env: { ...process.env, AGENT_SOCKET: sock, PROC_ROOT: D + '/proc', HOST_ROOT: D + '/host', SYS_ROOT: D + '/sys', DOCKER_SOCKET: dock, NVIDIA_SMI: 'no-such-program' } });
const esock = win ? `\\\\.\\pipe\\esengine-${tag}` : path.join(D, 'engine.sock');
let eng; const engine = () => { eng = cp.spawn(process.execPath, [path.join(here, '../engine/engine.js')], { stdio: 'inherit', env: { ...process.env, ENGINE_SOCKET: esock, APPS_DIR: path.join(D, 'apps'), HOST_ROOT: path.join(D, 'host'), DOCKER_BIN: `${process.execPath}|${path.join(here, 'fake-docker.mjs')}|${D}`, LAN_IP: '127.0.0.1', RSYNC_BIN: `${process.execPath}|${path.join(here, 'fake-rsync.mjs')}|${D}`, MOUNTINFO: D + '/proc/self/mountinfo', RUN_DIR: path.join(D, 'run'), NO_NAMES: '1', TEST_SPEED: process.env.TEST_SPEED || '1' } }); };
put('run/x', ''); put('host/dev/net/tun', '');
// The pretend guard: says that it closed the ports.
setInterval(() => { if (!fs.existsSync(D + '/guarding')) return; try { const f = D + '/run/locked'; fs.writeFileSync(D + '/apps/.tailscale/guard/applied', fs.existsSync(f) ? crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex') : 'open'); } catch { /* being made */ } }, 100);
engine();
put('engine-socket', esock);
put('agent-socket', sock);
setInterval(() => { if (fs.existsSync(D + '/restart-engine')) { fs.rmSync(D + '/restart-engine'); eng.kill(); setTimeout(engine, 300); }
  if (fs.existsSync(D + '/stop')) { kid.kill(); eng.kill(); process.exit(); } }, 200);
