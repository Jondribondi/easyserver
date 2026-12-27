'use strict';
// Sets the chosen look before the page is drawn, so it does not flash. Each device remembers its own.
// Jarvis is the standard. "auto" follows the device, and then the page has no look of its own.
window.look = (to) => {
  try { if (to) localStorage.setItem('look', to); } catch { /* private window */ }
  let now = to; try { now = now || localStorage.getItem('look'); } catch { /* same */ }
  if (!['auto', 'light', 'dark', 'jarvis'].includes(now)) now = 'jarvis';
  if (now === 'auto') delete document.documentElement.dataset.look; else document.documentElement.dataset.look = now;
  return now;
};
window.look();
