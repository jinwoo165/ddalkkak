/* Every cache is scoped to this app's directory. Never delete sibling-app caches. */
const SHELL_VERSION = '2.0.2';
const SCOPE = new URL('./', self.location.href);
const AUDIO_SCOPE = SCOPE;
const PREFIX = `goyo-${encodeURIComponent(SCOPE.pathname)}`;
const SHELL_CACHE = `${PREFIX}-shell-${SHELL_VERSION}`;
const AUDIO_CACHE = `goyo-${encodeURIComponent(AUDIO_SCOPE.pathname)}-audio-v1`;
const SHELL_FILES = [
  './', 'index.html', 'style.css', 'app.js', 'player.js', 'offline.js',
  'tracks.json', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'credits.html', 'assets/audio-credits.md',
  'assets/licenses/CC-BY-4.0.txt', 'assets/licenses/CC-BY-3.0.txt', 'assets/licenses/CC-BY-2.5.txt',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL_CACHE).then(cache =>
    cache.addAll(SHELL_FILES.map(path => new Request(new URL(path, SCOPE).href, { cache: 'reload' })))));
  // A new version waits for the old player to close; do not interrupt sleep playback.
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name =>
      name.startsWith(`${PREFIX}-shell-`) && name !== SHELL_CACHE,
    ).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

async function cachedAudio(request) {
  if (request.cache === 'reload') return fetch(request);
  const cache = await caches.open(AUDIO_CACHE);
  const response = await cache.match(request.url);
  if (!response) return fetch(request);
  const range = request.headers.get('range');
  if (!range) return response;
  const bytes = await response.arrayBuffer();
  const length = bytes.byteLength;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  const unsatisfiable = () => new Response(null, { status: 416, headers: {
    'Content-Range': `bytes */${length}`, 'Accept-Ranges': 'bytes',
  } });
  if (!match || (!match[1] && !match[2])) return unsatisfiable();
  let start, end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!suffixLength) return unsatisfiable();
    start = Math.max(0, length - suffixLength);
    end = length - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), length - 1) : length - 1;
  }
  if (start >= length || start > end || start < 0) return unsatisfiable();
  return new Response(bytes.slice(start, end + 1), {
    status: 206, statusText: 'Partial Content', headers: {
      'Content-Type': response.headers.get('content-type') || 'audio/mpeg',
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${length}`, 'Accept-Ranges': 'bytes',
    },
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== SCOPE.origin) return;
  if (url.pathname.startsWith(AUDIO_SCOPE.pathname) && url.pathname.endsWith('.mp3')) {
    event.respondWith(cachedAudio(request));
    return;
  }
  if (!url.pathname.startsWith(SCOPE.pathname)) return;
  if (request.mode === 'navigate' &&
      (url.pathname === SCOPE.pathname || url.pathname === new URL('index.html', SCOPE).pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const offline = await cache.match(new URL('index.html', SCOPE).href);
      // Version-consistent shell also supports installed start_url query parameters.
      if (offline) return offline;
      return fetch(request);
    })());
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    return (await cache.match(request, { ignoreSearch: true })) || fetch(request);
  })());
});
