// renderer.js — runs in isolated world of arcade.makecode.com iframe
// Relays render requests from background.js to embedder.js (MAIN world).

(function () {
  'use strict';

  const pending = new Map();

  window.addEventListener('message', (event) => {
    if (!event.data) return;
    if (event.data.action === 'AIFX_RENDERER_READY') {
      try {
        chrome.runtime.sendMessage({ action: 'rendererReady' });
      } catch (e) { }
      return;
    }
    if (event.data.action !== 'AIFX_BLOCK_RENDERED') return;
    const { id, svg, width, height, isMultiLine, err } = event.data;
    if (pending.has(id)) {
      const resolver = pending.get(id);
      pending.delete(id);
      resolver({ svg, width, height, isMultiLine, err });
    }
  });

  function requestBlockRender(token) {
    return new Promise((resolve) => {
      const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve({ svg: null, err: 'timeout' });
        }
      }, 15000);

      pending.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });

      window.postMessage({
        action: 'AIFX_RENDER_BLOCK',
        id: id,
        token: token
      }, '*');
    });
  }

  let layoutEnabled = false;
  let lastReportedBottom = 0;
  let metricsRaf = 0;

  function ensureLayoutStyle() {
    if (document.getElementById('aifx-makecode-layout')) return;
    document.documentElement.classList.add('aifx-layout-disabled');
    const style = document.createElement('style');
    style.id = 'aifx-makecode-layout';
    style.textContent = `
      @media only screen and (min-width: 992px) {
        html:not(.aifx-layout-disabled) #root:not(.collapsedEditorTools):not(.fullscreensim):not(.tutorialSimFullscreen):not(.sandbox) #simulator .editor-sidebar:not(.topInstructions),
        html:not(.aifx-layout-disabled) #root:not(.collapsedEditorTools):not(.fullscreensim):not(.tutorialSimFullscreen):not(.sandbox) #downloadArea,
        html:not(.aifx-layout-disabled) #root:not(.collapsedEditorTools):not(.fullscreensim):not(.tutorialSimFullscreen):not(.sandbox):not(.miniSim) #boardview.headless-sim {
          width: var(--aifx-mc-sidebar-w, 416px) !important;
          min-width: var(--aifx-mc-sidebar-w, 416px) !important;
          max-width: var(--aifx-mc-sidebar-w, 416px) !important;
        }
        html:not(.aifx-layout-disabled) #root:not(.collapsedEditorTools):not(.fullscreensim):not(.tutorialSimFullscreen):not(.sandbox) #maineditor {
          left: var(--aifx-mc-sidebar-w, 416px) !important;
        }
        html:not(.aifx-layout-disabled) #root.tabTutorial:not(.collapsedEditorTools):not(.fullscreensim):not(.greenscreen):not(.tutorialSimSidebar) #editortools {
          width: calc(100% - var(--aifx-mc-sidebar-w, 416px)) !important;
        }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function scheduleSimMetrics() {
    if (metricsRaf) cancelAnimationFrame(metricsRaf);
    metricsRaf = requestAnimationFrame(() => {
      metricsRaf = 0;
      if (!layoutEnabled || window.innerWidth < 992) return;
      const root = document.getElementById('root');
      if (root && (root.classList.contains('fullscreensim') || root.classList.contains('collapsedEditorTools'))) return;
      const simFrame = document.querySelector('#simulator .editor-sidebar .simframe')
        || document.querySelector('#boardview.headless-sim .simframe');
      let bottomPx = 0;
      if (simFrame) {
        const rect = simFrame.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > 60) {
          // Stop just under the simulator screen (~64% down .simframe) so the drawer covers the console buttons & toolbar
          bottomPx = Math.round(rect.top + rect.height * 0.64);
        }
      } else {
        const target = document.querySelector('#simulator .editor-sidebar .simtoolbar')
          || document.querySelector('#boardview.headless-sim .simtoolbar');
        if (target) {
          const rect = target.getBoundingClientRect();
          if (rect.height > 0 && rect.bottom > 60) bottomPx = Math.round(rect.bottom);
        }
      }
      if (!bottomPx) return;
      if (bottomPx === lastReportedBottom) return;
      lastReportedBottom = bottomPx;
      try {
        chrome.runtime.sendMessage({ action: 'simMetrics', simBottomPx: bottomPx });
      } catch (e) { }
    });
  }

  function applyLayoutSync(enabled, sidebarWidthPx) {
    ensureLayoutStyle();
    layoutEnabled = !!enabled;
    if (sidebarWidthPx && sidebarWidthPx > 200) {
      document.documentElement.style.setProperty('--aifx-mc-sidebar-w', sidebarWidthPx + 'px');
    }
    if (layoutEnabled) {
      document.documentElement.classList.remove('aifx-layout-disabled');
    } else {
      document.documentElement.classList.add('aifx-layout-disabled');
    }
    lastReportedBottom = 0;
    window.postMessage({ action: 'AIFX_RESIZE_WORKSPACE' }, '*');
    scheduleSimMetrics();
    setTimeout(scheduleSimMetrics, 180);
  }

  ensureLayoutStyle();
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => scheduleSimMetrics());
    ro.observe(document.documentElement);
    const attachSimObserver = () => {
      const sim = document.getElementById('simulator') || document.getElementById('boardview');
      if (sim) {
        ro.observe(sim);
        scheduleSimMetrics();
        return true;
      }
      return false;
    };
    if (!attachSimObserver()) {
      const mo = new MutationObserver(() => {
        if (attachSimObserver()) mo.disconnect();
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request) return;
    if (request.action === 'syncLayout') {
      applyLayoutSync(request.enabled, request.sidebarWidthPx);
      sendResponse({ ok: true });
      return;
    }
    if (request.action !== 'renderToken') return;
    requestBlockRender(request.token || '')
      .then(res => sendResponse(res || { svg: null }))
      .catch(err => sendResponse({ svg: null, err: String(err) }));
    return true; // async
  });

  if (window.parent !== window) {
    try {
      chrome.runtime.sendMessage({ action: 'requestLayoutConfig' });
    } catch (e) { }
  }

  console.info('[AIFX renderer] bridge initialized');
})();
