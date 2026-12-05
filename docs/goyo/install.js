/* Recovery only: an older parent app worker can return its own HTML at /goyo/.
 * That HTML requests this relative file. The normal Goyo page does not load it.
 * Claim/reload this mistaken page only; never interrupt either app's player. */
(() => {
  if (!('serviceWorker' in navigator)) return;
  const scope = new URL('./', location.href);
  const worker = new URL('sw.js', scope).href;
  let reloaded = false;
  const recover = () => {
    if (!reloaded && navigator.serviceWorker.controller?.scriptURL === worker) {
      reloaded = true;
      location.reload();
    }
  };
  navigator.serviceWorker.addEventListener('controllerchange', recover);
  navigator.serviceWorker.register(worker, { scope: scope.pathname })
    .then(recover)
    .catch(() => { document.title = '고요 · 인터넷 연결 후 다시 열어주세요'; });
})();
