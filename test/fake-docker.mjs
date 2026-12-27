// A pretend docker command: node fake-docker.mjs FOLDER args...  FOLDER/fail holds "pull TEXT" or "up TEXT" to make it fail.
import fs from 'node:fs'; import path from 'node:path';
const [D, ...a] = process.argv.slice(2), f = path.join(D, 'cli.json');
// Apps can be stopped and started side by side, so the commands that change something take turns.
if ((a[0] === 'compose' && /^(up|stop|down)$/.test(a[5])) || /^(start|restart|network)$/.test(a[0])) {
  const lock = f + '.lock', nap = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  for (let i = 0; ; i++) try { fs.mkdirSync(lock); break; } catch (e) { if (i > 1000) throw e; nap(); }
  process.on('exit', () => { try { fs.rmdirSync(lock); } catch { /* the test is over */ } });
}
const s = (() => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return { containers: [], networks: [] }; } })();
const save = () => { fs.writeFileSync(f + '.t', JSON.stringify(s)); for (let i = 0; ; i++) try { fs.renameSync(f + '.t', f); break; } catch (e) { if (i > 100) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); } /* Windows locks a file while it is being read */ }, wait = (ms) => new Promise((r) => setTimeout(r, ms));
fs.appendFileSync(path.join(D, 'docker.log'), a.join(' ') + '\n');
const die = (m) => { console.error(m); process.exit(1); };
const failing = (() => { try { return fs.readFileSync(path.join(D, 'fail'), 'utf8'); } catch { return ''; } })();
if (a[0] === 'exec' && a.includes('--json')) {
  // Pretend Tailscale: ts.json in the folder says what it answers.
  let t = {}; try { t = JSON.parse(fs.readFileSync(path.join(D, 'ts.json'), 'utf8')); } catch { /* not signed in */ }
  console.log(JSON.stringify({ BackendState: 'NeedsLogin', AuthURL: fs.existsSync(path.join(D, 'asked')) ? 'https://login.tailscale.com/a/test123' : '', ...t }));
} else if (a[0] === 'exec') { if (a.includes('up')) fs.writeFileSync(path.join(D, 'asked'), ''); if (a.includes('logout')) fs.rmSync(path.join(D, 'ts.json'), { force: true }); }
else if (a.includes('es-names')) { /* names.js has its own test */ }
else if (a[0] === 'compose' && a.includes('es-tailscale')) { if (a.includes('up')) fs.writeFileSync(path.join(D, 'guarding'), ''); if (a.includes('down')) fs.rmSync(path.join(D, 'guarding'), { force: true }); }
else if (a[0] === 'compose' && a.includes('config')) {
  // Understands just enough of a compose file, and copies the real messages of Docker for a few mistakes.
  const file = a[a.indexOf('-f') + 1], raw = fs.readFileSync(file, 'utf8'), env = {}; for (const l of fs.readFileSync(a[a.indexOf('--env-file') + 1], 'utf8').split('\n')) { const m = /^(\w+)='?(.*?)'?$/.exec(l); if (m) env[m[1]] = m[2]; }
  const tab = raw.split('\n').findIndex((l) => l.startsWith('\t')); if (tab >= 0) die(`failed to parse ${file}: yaml: line ${tab + 1}: found a tab character that violates indentation`);
  const y = raw.replace(/\$\{(\w+)\}/g, (_, v) => { if (!(v in env)) console.error(`time="x" level=warning msg="The \\"${v}\\" variable is not set. Defaulting to a blank string."`); return env[v] ?? ''; });
  const services = {}; let s = null;
  for (const l of y.split('\n')) { let m; if (/^\S/.test(l)) s = l.startsWith('services:') ? undefined : null; else if (s !== null && (m = /^  ([\w-]+):\s*$/.exec(l))) s = services[m[1]] = { ports: [], volumes: [] }; else if (s) { if ((m = /^    prots:/.exec(l))) die(`validating ${file}: services.${Object.keys(services).pop()}.prots false schema`); if ((m = /^    (image|container_name): (\S+)/.exec(l))) s[m[1]] = m[2]; if (/^    privileged: true/.test(l)) s.privileged = true; if ((m = /^      - "?(?:[\d.]+:)?(\d+):(\d+)(?:\/(\w+))?"?$/.exec(l))) s.ports.push({ published: m[1], target: Number(m[2]), protocol: m[3] || 'tcp' }); else if ((m = /^      - (\/[^:]+):([^:]+)/.exec(l))) s.volumes.push({ type: 'bind', source: m[1], target: m[2] }); } }
  console.log(JSON.stringify({ services }));
} else if (a[0] === 'compose') {
  const dir = a[2], act = a[5]; if (failing.startsWith(act + ' ')) { fs.rmSync(path.join(D, 'fail')); die(failing.slice(act.length + 1)); }
  const yml = fs.readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8'), crash = /^    restart: sometimes/m.test(yml), port = Number(/PORT='(\d+)'/.exec(fs.readFileSync(path.join(dir, '.env'), 'utf8'))[1]), names = [...yml.matchAll(/container_name: (\S+)/g)].map((m) => m[1]);
  if (act === 'up' && crash) die('Error response from daemon: invalid restart policy: unknown policy \'sometimes\'');
  if (act === 'pull') await wait(Number(process.env.PULL_MS || 300));
  if (act === 'up') { for (const [i, n] of names.entries()) { const c = s.containers.find((x) => x.name === n); if (c) { c.State = 'running'; if (!i) c.port = port; } else s.containers.push({ name: n, State: 'running', port: i ? 0 : port }); } save(); }
  if (act === 'stop') { for (const c of s.containers) if (names.includes(c.name)) c.State = 'exited'; save(); }
  if (act === 'down') { s.containers = s.containers.filter((c) => !names.includes(c.name)); save(); }
} else if (a[0] === 'ps' && a.includes('status=exited')) console.log(s.containers.filter((c) => c.State === 'exited').map((c) => `${c.name} es-${c.name}`).join('\n'));
else if (a[0] === 'inspect' && a[2].includes('State.Error')) console.log((s.containers.find((c) => c.name === a[3]) || {}).error || '');
else if (a[0] === 'start') { const c = s.containers.find((x) => x.name === a[1]); c.State = 'running'; delete c.error; save(); }
else if (a[0] === 'ps' && a.includes('status=running')) console.log(s.containers.filter((c) => c.State === 'running').map((c) => `${c.name} ${c.name} es-${c.name}`).join('\n'));
else if (a[0] === 'cp') { const c = s.containers.find((x) => x.name === a[1].split(':')[0]); if (!c) die('No such container'); console.log('resolv.conf\0\0ustar\0\0# Generated by Docker Engine.\n\nnameserver 127.0.0.11\noptions ndots:0\n\n# ExtServers: [' + (c.dns || 'host(192.168.1.1)') + ']\n# Overrides: []\n'); }
else if (a[0] === 'restart') { const c = s.containers.find((x) => x.name === a[1]); delete c.dns; save(); }
else if (a[0] === 'ps') console.log(['immich_server', 'jellyfin-old', ...s.containers.map((c) => c.name)].join('\n'));
else if (a[0] === 'network') { if (a[1] === 'create') { s.networks.push(a[2]); save(); } else if (!s.networks.includes(a[2])) die('no such network'); }
else if (a[0] === 'inspect' && a[2].includes('Health')) console.log('healthy');
else if (a[0] === 'inspect' && a[2].includes('Running')) console.log(a.slice(3).map((n) => String((s.containers.find((c) => c.name === n) || {}).State === 'running')).join('\n'));
else if (a[0] === 'inspect') console.log(a.slice(3).map(() => '0').join('\n'));
else if (a[0] === 'run') { try { console.log(fs.readFileSync(path.join(D, 'smart.txt'), 'utf8')); } catch { /* no disks */ } }
else if (a[0] === 'logs') console.log('The WebUI administrator password was not set. A temporary password is provided for this session: OLD1\nA temporary password is provided for this session: Tmp4Pass');
