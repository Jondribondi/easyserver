// A pretend rsync: copies a folder and removes what is gone from the source. FOLDER/fail-rsync makes it fail once.
import fs from 'node:fs'; import path from 'node:path';
const [D, ...a] = process.argv.slice(2), [src, dst] = a.slice(-2), f = path.join(D, 'fail-rsync');
fs.appendFileSync(path.join(D, 'rsync.log'), a.join(' ') + '\n');
if (a.includes('--dry-run')) { console.log(`Total transferred file size: ${process.env.BIG || '1,234'} bytes`); process.exit(0); }
if (fs.existsSync(f)) { const t = fs.readFileSync(f, 'utf8'); fs.rmSync(f); console.error(t); process.exit(11); }
fs.rmSync(dst, { recursive: true, force: true }); fs.cpSync(src, dst, { recursive: true, preserveTimestamps: true });
