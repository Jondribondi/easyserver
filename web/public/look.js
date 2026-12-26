'use strict';
// Sets the chosen look before the page is drawn, so it does not flash. Each device remembers its own.
window.look = (to) => {
  try { if (to === 'auto') localStorage.removeItem('look'); else if (to) localStorage.setItem('look', to); } catch { /* private window */ }
  let now = to; try { now = now || localStorage.getItem('look'); } catch { /* same */ }
  if (['light', 'dark', 'jarvis'].includes(now)) document.documentElement.dataset.look = now; else { delete document.documentElement.dataset.look; now = 'auto'; }
  return now;
};
window.look();
