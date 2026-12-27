'use strict';
// Names instead of numbers at home: http://<server>.local for the site and http://<app>-<server>.local for each app.
// mdns.js answers the question "who is that?" on the network. Traefik listens on port 80 and passes visitors on by name.
// Traefik gets its list from a file that is written here, so it needs no access to Docker, and no rights at all.
const fs = require('fs');
const path = require('path');

const PROXY = 'traefik:v3', NODE = 'node:22-bookworm-slim';
module.exports = ({ docker, sleep, APPS, NETWORK, OWN_PORT, onHost, byId, installed, info, original, network, portFree, readJson, save }) => {
  const DIR = path.join(APPS, '.names'), CONF = path.join(DIR, 'easyserver.json'), LIST = path.join(DIR, 'routes', 'apps.yml'); // the same path inside and outside
  const conf = () => ({ on: true, web: false, host: '', ...readJson(CONF) });
  const compose = (args, min) => docker(['compose', '--project-directory', DIR, '-p', 'es-names', ...args], min);
  function hostName() {
    let n = ''; try { n = fs.readFileSync(onHost('/etc/hostname'), 'utf8'); } catch { /* not Linux */ }
    return (process.env.TEST_NAME || n).trim().split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
  }
  const yml = (web) => `# Made by EasyServer. Changes here are lost.
services:
  names:
    image: ${NODE}
    container_name: easyserver-names
    command: ["node", "/mdns.js"]
    user: "65534:65534"
    network_mode: host
    environment: { NAME: "${conf().host}" }
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 96m
    restart: unless-stopped
    volumes: ["./mdns.js:/mdns.js:ro"]
${web ? `  traefik:
    image: ${PROXY}
    container_name: easyserver-traefik
    command:
      - --entrypoints.web.address=:8080
      - --providers.file.directory=/routes
      - --global.checknewversion=false
      - --global.sendanonymoususage=false
      - --log.level=WARN
    user: "65534:65534"
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 128m
    restart: unless-stopped
    ports: ["80:8080"]
    extra_hosts: ["host.docker.internal:host-gateway"]
    volumes: ["./routes:/routes:ro"]
    networks: [apps]
networks:
  apps: { name: ${NETWORK}, external: true }
` : ''}`;
  // JSON is also YAML.
  function routes(host) {
    const routers = {}, services = {}, middlewares = {};
    const add = (id, rule, url, pass = true) => { routers[id] = { rule, service: id, entryPoints: ['web'] }; services[id] = { loadBalancer: { servers: [{ url }], passHostHeader: pass } }; };
    const names = (n) => `Host(\`${n}-${host}.local\`) || Host(\`${n}.${host}.local\`)`;
    add('easyserver', `Host(\`${host}.local\`)`, `http://host.docker.internal:${OWN_PORT}`);
    for (const id of installed()) {
      const a = byId.get(id), inside = (/"\$\{PORT\}:(\d+)"/.exec(original(id)) || [])[1];
      if (a.web === false) continue;
      // Apps on the server's own network, or with https, are sent to their port. The name stays the same.
      if (!inside || a.web === 'https') {
        middlewares['to-' + id] = { redirectRegex: { regex: '^http://([^/:]+)(?::80)?/(.*)', replacement: `${a.web || 'http'}://\${1}:${info(id).port}/\${2}` } };
        add(id, names(id), `http://127.0.0.1:${info(id).port}`); routers[id].middlewares = ['to-' + id];
      } else add(id, names(id), `http://${id}:${inside}`, id !== 'sabnzbd'); // SABnzbd only answers to its own name
      if (a.path && a.path !== '/' && inside) {
        middlewares['start-' + id] = { redirectRegex: { regex: '^(http://[^/]+)/$', replacement: '${1}' + a.path } };
        routers['start-' + id] = { rule: `(${names(id)}) && Path(\`/\`)`, service: id, entryPoints: ['web'], middlewares: ['start-' + id] };
      }
    }
    return JSON.stringify({ http: { routers, services, ...(Object.keys(middlewares).length ? { middlewares } : {}) } }, null, 1);
  }
  const put = (f, t) => { let old = ''; try { old = fs.readFileSync(f, 'utf8'); } catch { /* new */ } if (old === t) return false; fs.writeFileSync(f + '.tmp', t, { mode: 0o644 }); fs.renameSync(f + '.tmp', f); return true; };
  function sync() { const c = conf(); if (c.on && c.web && c.host) put(LIST, routes(c.host)); }
  let error = '';
  async function start() {
    const host = hostName(); if (!host) return;
    fs.mkdirSync(path.join(DIR, 'routes'), { recursive: true, mode: 0o755 });
    const ours = (await docker(['ps', '-a', '--filter', 'name=^easyserver-traefik$', '--format', '{{.Names}}'], 1)).trim() !== '';
    const web = ours || await portFree(80); // something else may already have the normal web port. Then a name still needs the port behind it.
    save(CONF, { ...conf(), host, web });
    await network(); sync();
    const code = put(path.join(DIR, 'mdns.js'), fs.readFileSync(path.join(__dirname, 'mdns.js'), 'utf8'));
    put(path.join(DIR, 'docker-compose.yml'), yml(web));
    await compose(['up', '-d', '--remove-orphans', '--quiet-pull'], 20);
    if (code) await docker(['restart', '-t', '3', 'easyserver-names'], 1);
  }
  async function begin() {
    if (!conf().on) return;
    // At the first start there may be no internet yet.
    for (let n = 0; n < 5; n++) { try { await start(); error = ''; return; } catch (e) { error = String(e.message).trim().split('\n').pop().slice(0, 200); console.error('names:', e.message); await sleep(15000); } }
  }
  return {
    begin, sync, web: () => conf().on && conf().web,
    brief: () => { const c = conf(); return c.on && c.host ? { host: c.host, web: c.web } : null; },
    routes: {
      '/names': async () => ({ on: conf().on, host: conf().host || hostName(), web: conf().web, error }),
      '/names-set': async (b) => {
        fs.mkdirSync(DIR, { recursive: true, mode: 0o755 });
        if (b.on) { save(CONF, { ...conf(), on: true }); await start(); } else if (conf().on) {
          save(CONF, { ...conf(), on: false });
          // A moment for the answer to reach a visitor who came by name.
          sleep(1500).then(() => compose(['down'], 2)).catch((e) => console.error(e.message));
        }
        return { ok: true };
      },
    },
  };
};
