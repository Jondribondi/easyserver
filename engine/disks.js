'use strict';
// Asks every disk once a day how healthy it thinks it is (SMART). This needs full access to the disks,
// so it runs in a container of its own that lives for a few seconds and has no network.
const path = require('path');

module.exports = ({ docker, APPS, readJson, save, SPEED }) => {
  const FILE = path.join(APPS, '.disks.json');
  // Sleeping disks are not woken up. They are asked the next time.
  const ASK = 'smartctl --scan | while read -r dev x type rest; do case "$type" in *,*) t="-d $type";; *) t="";; esac; echo "=== $dev"; smartctl -n standby -i -H -A -j $t "$dev" < /dev/null; done; exit 0';
  function judge(j) {
    const a = Object.fromEntries((((j.ata_smart_attributes || {}).table) || []).map((x) => [x.id, (x.raw || {}).value || 0]));
    const n = j.nvme_smart_health_information_log || null, lost = Math.max(a[197] || 0, a[198] || 0);
    if (j.smart_status && j.smart_status.passed === false) return 'reports that it is failing. Copy what you need today, and replace it';
    if (n && n.critical_warning) return 'gives a serious warning. Make a backup, and plan to replace it';
    if (lost) return `has ${lost} spot${lost === 1 ? '' : 's'} that cannot be read. Make a backup, and plan to replace it`;
    if (n && n.media_errors) return `had ${n.media_errors} error${n.media_errors === 1 ? '' : 's'} while reading or writing. Make a backup, and keep an eye on it`;
    if ((a[5] || 0) >= 100) return `has replaced ${a[5]} bad spots. Make a backup, and plan to replace it`;
    if (n && n.percentage_used >= 100) return 'has reached the end of its planned life. Plan to replace it';
    return '';
  }
  let list = (readJson(FILE) || {}).list || [];
  async function look() {
    const image = (await docker(['inspect', '-f', '{{.Config.Image}}', 'easyserver-engine'])).trim();
    const out = await docker(['run', '--rm', '--name', 'easyserver-disks', '--network', 'none', '--privileged', '--entrypoint', 'sh', image, '-c', ASK], 3);
    const next = [];
    for (const t of out.split(/^=== /m).slice(1)) {
      const dev = t.split('\n')[0].trim(); let j; try { j = JSON.parse(t.slice(t.indexOf('{'))); } catch { continue; }
      const known = !!(j.smart_status || j.nvme_smart_health_information_log), before = list.find((x) => x.dev === dev);
      if (known) next.push({ dev, model: String(j.model_name || j.scsi_model_name || '').slice(0, 60), bad: judge(j) }); else if (before) next.push(before); // asleep
    }
    list = next; save(FILE, { at: Date.now(), list });
  }
  const again = () => look().catch((e) => console.error('disk health:', e.message));
  setTimeout(again, 5 * 60000 / SPEED).unref(); setInterval(again, 24 * 3600000 / SPEED).unref();
  return { list: () => list, look };
};
