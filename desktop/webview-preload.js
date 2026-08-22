// Webview preload — runs inside each guest page's isolated context (does NOT
// touch the site's own scripts). Captures Ctrl+wheel so we can do browser-style
// page zoom, since the main process can't get wheel deltas from input-event.
const { ipcRenderer } = require('electron');

window.addEventListener('wheel', (e) => {
  if (e.ctrlKey) {
    e.preventDefault();
    ipcRenderer.send('nextbrowser:wheel', e.deltaY < 0 ? 1.1 : 1 / 1.1);
  }
}, { passive: false, capture: true });
