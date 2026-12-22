/*
 * app.js - tiny router.
 *   index.html          player screen (online)         #/play/CODE pre-fills the game code
 *   host.html           host dashboard (online)        sets window.NB_ENTRY = 'host'
 *   demo.html           offline demo, no database      sets window.NB_ENTRY = 'demo'
 * Demo mode never loads or touches the Supabase backend.
 */
(function (NB) {
  'use strict';
  let current = null;

  function getBackend(role) {
    const want = (window.NB_CONFIG && window.NB_CONFIG.backend) || 'supabase';
    if (want === 'supabase') {
      if (!NB.supabaseBackendFromConfig) return { error: 'The online backend (js/supabase-backend.js) is not loaded on this page.' };
      return NB.supabaseBackendFromConfig(role);
    }
    if (want === 'local' && NB.backends && NB.backends.local) return NB.backends.local;
    return { error: 'Unknown backend "' + want + '" in config.js.' };
  }

  function showMessage(root, title, text) {
    root.appendChild(NB.h('div', { class: 'p-center fatal' }, NB.h('h2', null, title), NB.h('p', { class: 'muted' }, text)));
  }

  function route() {
    if (current) { try { current.destroy(); } catch (e) { console.error(e); } current = null; }
    const root = document.getElementById('root');
    NB.clear(root);
    const hash = location.hash || '#/';
    const qs = new URLSearchParams(location.search);
    const entry = window.NB_ENTRY || '';
    const m = hash.match(/^#\/play\/([A-Za-z0-9]+)/);
    const isDemo = entry === 'demo' || (!entry && hash.startsWith('#/demo'));
    const isHost = entry === 'host' || (!entry && hash.startsWith('#/host'));
    document.body.className = isHost ? 'mode-host' : isDemo ? 'mode-demo' : 'mode-player';

    if (isDemo) {
      if (!NB.mountDemo || !window.NB_QUIZ) {
        showMessage(root, 'Demo mode is not part of the online site',
          'The demo needs the answer key, which is deliberately never published. Open demo.html from the project folder on your computer.');
        return;
      }
      current = NB.mountDemo(root);
      return;
    }
    const backend = getBackend(isHost ? 'host' : 'player');
    if (backend.error) { showMessage(root, 'Online mode is not set up yet', backend.error); return; }
    if (isHost) current = NB.createHostApp({ root, backend });
    else current = NB.createPlayerApp({ root, backend, initialCode: m ? m[1] : (qs.get('g') || qs.get('code')) });
  }

  window.addEventListener('hashchange', route);
  document.addEventListener('DOMContentLoaded', route);
})((window.NB = window.NB || {}));
