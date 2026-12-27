// Tests the list of big films and deleting them, with pretend apps: node test/space.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module';
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'essp-')); let bad = 0;
const is = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok   ' : 'FAIL ', what, ok ? '' : more); };
class Say extends Error {}
const at = (p) => path.join(D, 'media', p), there = (p) => fs.existsSync(at(p)), put = (p, mb) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), Buffer.alloc(mb * 1e6)); };
put('movies/Big (2001)/big.mkv', 9); put('movies/Small (2002)/small.mkv', 3); put('movies/Unknown/x.mkv', 4); put('movies/loose.mp4', 2); put('movies/Empty (2003)/note.nfo', 0); put('movies/.keep', 0); put('series/Show/Season 1/e1.mkv', 5); put('series/Show/Season 1/e2.mkv', 5); put('music/song.flac', 6); put('secret.txt', 2);
fs.mkdirSync(at('downloads/torrents/movies/Big.2001'), { recursive: true }); fs.linkSync(at('movies/Big (2001)/big.mkv'), at('downloads/torrents/movies/Big.2001/big.mkv')); put('downloads/torrents/movies/other.mkv', 1);
const outside = path.join(D, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'mine.txt'), Buffer.alloc(3e6)); let links = true; try { fs.symlinkSync(outside, at('movies/Linked'), 'junction'); fs.symlinkSync(outside, at('movies/Big (2001)/in'), 'junction'); } catch { links = false; }
const log = [], has = new Set(['radarr', 'sonarr', 'jellyfin', 'qbittorrent', 'seerr']), dead = new Set();
let movies = [{ id: 7, title: 'Big', year: 2001, path: '/media/movies/Big (2001)', tmdbId: 11 }, { id: 8, title: 'Small', year: 2002, path: '/media/movies/Small (2002)', tmdbId: 12 }], torrents = [{ hash: 'AAA', save_path: '/media/downloads/torrents/movies', content_path: '/media/downloads/torrents/movies/Big.2001' }, { hash: 'BBB', save_path: '/media/downloads/torrents/movies', content_path: '/media/downloads/torrents/movies' }];
const call = async (id, p, o = {}) => {
  if (dead.has(id)) throw new Error('no answer'); const m = o.method || (o.form || o.body ? 'POST' : 'GET'); if (m !== 'GET') log.push(`${id} ${m} ${p.split('?')[0]} ${o.form && o.form.hashes ? o.form.hashes : ''}`.trim());
  if (id === 'radarr') { if (m === 'DELETE') { const x = movies.find((y) => p.includes('/movie/' + y.id + '?')); fs.rmSync(path.join(D, x.path), { recursive: true }); movies = movies.filter((y) => y !== x); return { j: {} }; } return { j: p.includes('history') ? [{ downloadId: 'AAA' }] : movies }; }
  if (id === 'sonarr') return { j: [] };
  if (id === 'jellyfin') { if (p === '/Users') return { j: [{ Id: 'a', Name: 'Anna' }, { Id: 'b', Name: 'Bo' }] }; const a = p.includes('userId=a'); return { j: { Items: p.startsWith('/Items') ? [{ Path: '/media/movies/Big (2001)/big.mkv', UserData: { Played: a } }, { Path: '/media/series/Show/Season 1/e1.mkv', UserData: { Played: true } }, { Path: '/media/series/Show/Season 1/e2.mkv', UserData: { Played: a } }] : [] } }; }
  if (id === 'qbittorrent') { if (p.endsWith('login')) return { cookie: 'SID=1' }; if (p.endsWith('info')) return { j: torrents }; return { j: '' }; }
  return { j: m === 'GET' ? { mediaInfo: { id: 5 } } : {} };
};
const media = { USER: 'admin', tools: { call, has: (id) => has.has(id), apiKey: { arr: () => 'k', seerr: () => 'k' }, passOf: () => 'pw', plexKey: () => '', jellyfin: (fn) => fn({}) } }, kept = [];
const s = createRequire(import.meta.url)('../engine/space.js')({ Say, onHost: (p) => (p.startsWith(D) ? p : path.join(D, p)), installed: () => ['radarr'], info: () => ({ files: D }), byId: new Map(['radarr', 'sonarr', 'qbittorrent'].map((i) => [i, { name: i, media: ['movies'] }])), media, notEmpty: (p) => kept.push(p) });
const run = async (...l) => { const j = { items: s.choose(l.map((x) => { const [kind, ...n] = x.split('/'); return { kind, name: n.join('/') }; })) }; try { await s.clean(j); } catch (e) { j.error = e.message; } return j; };
try {
  let v = await s.view(); const by = (n) => v.items.find((x) => x.name === n);
  is('the biggest is first, and only films and series are in it', v.items.map((x) => x.name).join() === 'Show,Big (2001),Unknown,Small (2002),loose.mp4', JSON.stringify(v.items.map((x) => x.name))); is('names come from Radarr', by('Big (2001)').title === 'Big (2001)' && by('loose.mp4').title === 'loose');
  is('who watched it', by('Big (2001)').people.join() === 'Anna' && !by('Small (2002)').people.length); is('a series counts when all of it was seen', by('Show').people.join() === 'Anna'); is('the free space is known', v.disk.total > 0 && v.watch); is('no paths in the answer', !JSON.stringify(v).includes('big.mkv'));
  for (const x of [[], null, [{ kind: 'music', name: 'song.flac' }], [{ kind: '__proto__', name: 'x' }], [{ kind: 'movies', name: '..' }], [{ kind: 'movies', name: '../secret.txt' }], [{ kind: 'movies', name: 'a\\b' }], [{ kind: 'movies', name: '' }], [{ kind: 'movies', name: 5 }], [{ kind: 'movies', name: '.keep' }]]) { let no = false; try { s.choose(x); } catch (e) { no = e instanceof Say; } is(`refused: ${JSON.stringify(x)}`, no); }
  if (links) { await run('movies/Linked'); is('a link to another folder is not touched', fs.existsSync(path.join(outside, 'mine.txt')) && there('movies/Linked')); }
  dead.add('radarr'); let j = await run('movies/Small (2002)'); is('when Radarr is off, nothing is deleted', /radarr does not answer/.test(j.error) && there('movies/Small (2002)/small.mkv'), j.error); dead.clear();
  dead.add('qbittorrent'); j = await run('movies/Small (2002)'); is('when qBittorrent is off, too', /qBittorrent does not answer/.test(j.error) && there('movies/Small (2002)/small.mkv'), j.error); dead.clear();
  log.length = 0; j = await run('movies/Big (2001)'); is('a film is deleted, with its download', !j.error && !there('movies/Big (2001)') && !there('downloads/torrents/movies/Big.2001') && j.freed === 9e6, JSON.stringify(j));
  is('only its own torrent goes', log.includes('qbittorrent POST /api/v2/torrents/delete AAA'), log.join('; ')); is('Seerr forgets it, so it can be asked for again', log.includes('seerr DELETE /api/v1/media/5')); is('Jellyfin looks again', log.includes('jellyfin POST /Library/Refresh'));
  is('nothing else is gone', ['movies/Small (2002)/small.mkv', 'movies/Unknown/x.mkv', 'series/Show/Season 1/e1.mkv', 'downloads/torrents/movies/other.mkv', 'music/song.flac', 'secret.txt'].every(there) && fs.existsSync(path.join(outside, 'mine.txt'))); is('the folders are never left empty', kept.length > 0);
  j = await run('movies/Unknown', 'movies/loose.mp4', 'series/Show'); is('also what Radarr and Sonarr do not know', !j.error && j.freed === 16e6 && !there('movies/Unknown') && !there('movies/loose.mp4') && !there('series/Show'), JSON.stringify(j)); v = await s.view(); is('the list is new after it', v.items.map((x) => x.name).join() === 'Small (2002)', JSON.stringify(v.items));
  j = await run('movies/Big (2001)'); is('gone already is fine', !j.error && j.freed === 0);
} catch (e) { bad++; console.log('FAIL ', e.stack); }
fs.rmSync(D, { recursive: true, force: true }); console.log(bad ? `${bad} FAILED` : 'ALL PASSED'); process.exit(bad ? 1 : 0);
