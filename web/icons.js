'use strict';
// Every site brings its own icon. The hub asks the site for it once, checks that it
// really is a picture, and keeps a copy. Nothing is fetched from the internet.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = (DATA) => {
  const DIR = path.join(DATA, 'icons');
  const INDEX = path.join(DIR, 'index.json');
  let index = {}; // host:port -> { v, type, at } or { at } when the site has none
  try { fs.mkdirSync(DIR, { recursive: true, mode: 0o700 }); index = JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { /* first start */ }
  const nameOf = (key) => path.join(DIR, crypto.createHash('sha256').update(key).digest('hex').slice(0, 24));
  const HOUR = 3600000;

  function get(url, max, hops = 4) {
    return new Promise((ok, no) => {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol)) return no(new Error('Not a web address'));
      const q = (u.protocol === 'https:' ? https : http).get(u, { timeout: 6000, rejectUnauthorized: false, headers: { Accept: '*/*' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, u);
          // Stay on the same machine, so a site cannot send the hub anywhere else.
          if (!hops || next.hostname !== u.hostname) return no(new Error('Redirected away'));
          return ok(get(next.href, max, hops - 1));
        }
        const parts = []; let size = 0;
        res.on('data', (d) => { size += d.length; if (size > max) q.destroy(new Error('Too large')); else parts.push(d); });
        res.on('error', no);
        res.on('end', () => ok({ status: res.statusCode, url: u.href, body: Buffer.concat(parts) }));
      });
      q.on('timeout', () => q.destroy(new Error('No answer')));
      q.on('error', no);
    });
  }
  // Look at the bytes, not at what the site calls it.
  function kind(b) {
    if (b.length < 40) return null;
    if (b.readUInt32BE(0) === 0x89504e47) return 'image/png';
    if (b.readUInt32BE(0) === 0x00000100) return 'image/x-icon';
    if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
    if (b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
    if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(b.toString('utf8', 0, 2000))) return 'image/svg+xml';
    return null;
  }
  function candidates(html, base) {
    const out = [];
    const attr = (tag, n) => { const m = new RegExp(`\\s${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? (m[1] ?? m[2] ?? m[3]).replace(/&amp;/g, '&') : ''; };
    const b = /<base\b[^>]*>/i.exec(html);
    try { if (b && attr(b[0], 'href')) base = new URL(attr(b[0], 'href'), base).href; } catch { /* keep */ }
    for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
      const rel = attr(tag, 'rel').toLowerCase(), href = attr(tag, 'href');
      if (!/icon/.test(rel) || /mask/.test(rel) || !href) continue;
      const size = Math.max(0, ...attr(tag, 'sizes').split(/\s+/).map((x) => parseInt(x, 10) || 0));
      const score = /apple/.test(rel) ? (size > 256 ? 80 : 100 + size / 10) : /\.svg(\?|$)/.test(href) ? 95 : size >= 48 ? 70 : size ? 40 + size / 10 : 30;
      try { const u = new URL(href, base); if (u.hostname === new URL(base).hostname) out.push([score, u.href]); } catch { /* skip */ }
    }
    out.sort((x, y) => y[0] - x[0]);
    return [...new Set([...out.map((x) => x[1]), new URL('/favicon.ico', base).href])].slice(0, 5);
  }
  async function find(url) {
    const page = await get(url, 3e6).catch(() => null);
    const list = page && page.status < 400 ? candidates(page.body.toString('utf8'), page.url) : [new URL('/favicon.ico', url).href];
    for (const u of list) {
      try { const r = await get(u, 400000); const type = r.status === 200 && kind(r.body); if (type) return { type, body: r.body }; } catch { /* next */ }
    }
    return null;
  }
  const busy = new Set();
  // Called for every site that answers. Does nothing while the copy is recent.
  async function want(key, url) {
    const have = index[key];
    if (busy.size > 3 || busy.has(key) || (have && Date.now() - have.at < (have.v ? 168 : 6) * HOUR)) return;
    busy.add(key);
    try {
      const got = await find(url);
      if (got) {
        fs.writeFileSync(nameOf(key), got.body, { mode: 0o600 });
        index[key] = { v: crypto.createHash('sha256').update(got.body).digest('hex').slice(0, 10), type: got.type, at: Date.now() };
      } else index[key] = { ...have, at: Date.now() };
      fs.writeFileSync(INDEX + '.tmp', JSON.stringify(index), { mode: 0o600 }); fs.renameSync(INDEX + '.tmp', INDEX);
    } catch (e) { index[key] = { ...have, at: Date.now() }; console.error('icon', key, e.message); } finally { busy.delete(key); }
  }
  return {
    want,
    forget(key) { if (Object.hasOwn(index, key)) { fs.rmSync(nameOf(key), { force: true }); delete index[key]; } },
    version: (key) => (Object.hasOwn(index, key) && index[key].v) || null,
    read(key) { if (!Object.hasOwn(index, key) || !index[key].v) return null; try { return { type: index[key].type, body: fs.readFileSync(nameOf(key)) }; } catch { delete index[key]; return null; } },
  };
};
