'use strict';
// Answers on the home network when a device asks for <server>.local or <app>.<server>.local (mDNS, RFC 6762).
// Phones and PCs ask this themselves, so nothing has to be set up in the router. No dependencies, no rights.
const dgram = require('dgram');
const os = require('os');

const HOST = (process.env.NAME || os.hostname()).split('.')[0].toLowerCase();
const GROUP = '224.0.0.251', PORT = 5353, TTL = 120;
const own = HOST + '.local';
// Windows and Linux only ask for names with one dot, so pihole-server.local is the main form. Apple also takes pihole.server.local.
const mine = (n) => n === own || /^[a-z0-9-]+\.$/.test(n.endsWith('.' + own) ? n.slice(0, -own.length) : '') || (n.endsWith('-' + own) && /^[a-z0-9]+$/.test(n.slice(0, -own.length - 1)));

const skip = /^(lo|docker|br-|veth|virbr|tailscale|wg|tun|vmnet)/;
const cards = () => Object.entries(os.networkInterfaces()).filter(([n]) => !skip.test(n)).flatMap(([, a]) => a).filter((a) => a.family === 'IPv4' && !a.internal);
const num = (ip) => ip.split('.').reduce((n, x) => n * 256 + Number(x), 0);
// The address of this server on the network that the question came from.
const near = (from) => cards().find((c) => ((num(c.address) & num(c.netmask)) >>> 0) === ((num(from) & num(c.netmask)) >>> 0));

function readName(b, at) {
  const out = []; let end = 0;
  for (let hops = 0; hops < 20;) {
    const n = b[at]; if (n === undefined) return null;
    if (n === 0) { return { name: out.join('.').toLowerCase(), end: end || at + 1 }; }
    if ((n & 0xc0) === 0xc0) { if (!end) end = at + 2; at = ((n & 0x3f) << 8) | b[at + 1]; hops++; continue; }
    if (n > 63 || at + 1 + n > b.length) return null;
    out.push(b.toString('utf8', at + 1, at + 1 + n)); at += n + 1;
  }
  return null;
}
const writeName = (n) => Buffer.concat([...n.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]);
const u16 = (...v) => { const b = Buffer.alloc(v.length * 2); v.forEach((x, i) => b.writeUInt16BE(x, i * 2)); return b; };
function record(name, type, data, legacy) {
  const ttl = Buffer.alloc(4); ttl.writeUInt32BE(legacy ? 10 : TTL);
  return Buffer.concat([writeName(name), u16(type, legacy ? 1 : 0x8001), ttl, u16(data.length), data]);
}
// Says "only an IPv4 address exists", so nobody waits for the other kind.
const only4 = (name) => Buffer.concat([writeName(name), Buffer.from([0, 1, 0x40])]);

function answer(b, from) {
  if (b.length < 12 || b[2] & 0xf8) return null; // an answer, or not a normal question
  let at = 12; const asked = [], legacy = from.port !== PORT;
  for (let i = 0; i < Math.min(b.readUInt16BE(4), 20); i++) {
    const q = readName(b, at); if (!q || q.end + 4 > b.length) break;
    const type = b.readUInt16BE(q.end), cls = b.readUInt16BE(q.end + 2); at = q.end + 4;
    if (mine(q.name) && [1, 28, 255].includes(type)) asked.push({ name: q.name, type, direct: !!(cls & 0x8000) });
  }
  const card = asked.length && near(from.address);
  if (!card) return null;
  const ip = Buffer.from(card.address.split('.').map(Number)), rec = [], add = [];
  for (const name of new Set(asked.map((q) => q.name))) { rec.push(record(name, 1, ip, legacy)); if (!legacy && process.env.NSEC !== '0') add.push(record(name, 47, only4(name), legacy)); }
  const head = u16(legacy ? b.readUInt16BE(0) : 0, 0x8400, legacy ? asked.length : 0, rec.length, 0, add.length);
  const again = legacy ? asked.map((q) => Buffer.concat([writeName(q.name), u16(q.type, 1)])) : [];
  return { data: Buffer.concat([head, ...again, ...rec, ...add]), direct: legacy || asked.every((q) => q.direct), card };
}
module.exports = { answer, readName, mine, own };

if (require.main === module) {
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true }), joined = new Set();
  const join = () => { for (const c of cards()) if (!joined.has(c.address)) try { s.addMembership(GROUP, c.address); joined.add(c.address); console.log(`Answering for ${own} at ${c.address}`); } catch (e) { console.error(c.address, e.message); } for (const a of joined) if (!cards().some((c) => c.address === a)) joined.delete(a); };
  s.on('error', (e) => { console.error(e.message); process.exit(1); });
  s.on('message', (b, from) => {
    let r = null; try { r = answer(b, from); } catch { /* not a real question */ }
    if (!r) return;
    if (r.direct) s.send(r.data, from.port, from.address); else { try { s.setMulticastInterface(r.card.address); } catch { return; } s.send(r.data, PORT, GROUP); }
  });
  s.bind(PORT, () => { s.setMulticastTTL(255); s.setTTL(255); join(); setInterval(join, 5000); }); // the address can come later, or change
  for (const x of ['SIGTERM', 'SIGINT']) process.on(x, () => process.exit(0));
}
