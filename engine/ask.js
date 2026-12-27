'use strict';
// For the "easyserver" command: gives the engine a big job, and says what happens until it is done.
const http = require('http');
const ask = (url, body) => new Promise((ok, no) => {
  const q = http.request({ socketPath: process.env.ENGINE_SOCKET || '/run/easyserver/engine.sock', path: url, method: 'POST' }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => { const j = JSON.parse(t); if (r.statusCode === 200) ok(j); else no(new Error(j.error)); }); });
  q.on('error', () => no(new Error('The engine of EasyServer does not answer. Try: sudo easyserver restart'))); q.end(JSON.stringify(body || {}));
});
(async () => {
  const [, , action, file, files] = process.argv;
  await ask('/move', { action, file, files });
  let last = '', bad = [];
  for (;;) {
    const jobs = (await ask('/move-state')).jobs, now = jobs.find((j) => j.state === 'working');
    const text = now ? (now.name ? now.name + ': ' : '') + (now.step || 'Working') : ''; if (text && text !== last) console.log('  ' + text); if (text) last = text;
    bad = jobs.filter((j) => j.state === 'failed');
    if (!jobs.some((j) => /waiting|working/.test(j.state))) break;
    await new Promise((r) => setTimeout(r, 700));
  }
  for (const j of bad) console.error(`\n${j.name ? j.name + ': ' : ''}${j.error}`);
  process.exit(bad.some((j) => !j.name) ? 1 : bad.length ? 3 : 0);
})().catch((e) => { console.error(e.message); process.exit(1); });
