const query = new URLSearchParams(location.search);
const menu = document.getElementById('scene-menu');
const loading = document.getElementById('loading');
const globalMenu = document.getElementById('global-menu');
const showMenu = query.get('menu') === '1' || query.toString() === '';

if (showMenu) {
  document.body.classList.add('menu-open');
  if (globalMenu) globalMenu.hidden = true;
  if (menu) menu.hidden = false;
  loading?.classList.add('hidden');
  window.__foliage = {
    sceneType: 'menu',
    ready: true,
    scenes: ['procedural', 'hero', 'cached-card-prototype'],
  };
} else {
  if (menu) menu.hidden = true;
  document.body.classList.remove('menu-open');
  loading?.classList.remove('hidden');
  if (query.get('scene') === 'cached' || query.get('world') === 'cached') {
    import('./cachedPrototypeMain.js').catch((error) => {
      console.error('Unable to load cached-card prototype:', error);
      const text = document.getElementById('loading-text');
      if (text) text.textContent = `Unable to load prototype: ${error.message}`;
    });
  } else {
    // Existing explicit world/benchmark URLs retain their original entry point.
    import('./main.js').catch((error) => {
      console.error('Unable to load Foliage scene:', error);
      const text = document.getElementById('loading-text');
      if (text) text.textContent = `Unable to load scene: ${error.message}`;
    });
  }
}
