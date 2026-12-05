import test from 'node:test';
import assert from 'node:assert/strict';
import { SleepPlayer } from '../docs/goyo/player.js';
import { OfflineStore } from '../docs/goyo/offline.js';
import fs from 'node:fs/promises';
import vm from 'node:vm';

class FakeAudio extends EventTarget {
  constructor() { super(); this.currentTime = 0; this.duration = 90; this.paused = true; this.ended = false; this.src = ''; }
  load() { this.currentTime = 0; this.ended = false; }
  play() { this.paused = false; this.ended = false; this.dispatchEvent(new Event('playing')); return Promise.resolve(); }
  pause() { const changed = !this.paused; this.paused = true; if (changed) this.dispatchEvent(new Event('pause')); }
  finish() { this.currentTime = this.duration; this.ended = true; this.paused = true; this.dispatchEvent(new Event('ended')); }
}
const tracks = Array.from({ length: 7 }, (_, i) => ({
  id: `goyo-${i}`, title: `노래 ${i}`, src: `assets/audio/goyo-${i}.mp3`, duration: 90, bytes: 1024,
}));
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('shuffle plays only the supplied queue, no duplicates in a cycle', async () => {
  const player = new SleepPlayer({ audio: new FakeAudio() });
  await player.playQueue(tracks.slice(1, 6), tracks[3].id, { shuffle: true, repeat: 'off' });
  const heard = [player.track.id];
  for (let i = 0; i < 4; i++) { await player.next(); heard.push(player.track.id); }
  assert.equal(heard[0], tracks[3].id);
  assert.equal(new Set(heard).size, 5);
  assert.deepEqual(new Set(heard), new Set(tracks.slice(1, 6).map(t => t.id)));
  assert.equal(await player.next(), false);
  assert.equal(player.state, 'paused');
  player.destroy();
});

test('repeat all reshuffles without immediate last-to-first duplicate', async () => {
  const player = new SleepPlayer({ audio: new FakeAudio() });
  await player.playQueue(tracks.slice(0, 2), null, { shuffle: true, repeat: 'all' });
  await player.next();
  const last = player.track.id;
  await player.next();
  assert.notEqual(player.track.id, last);
  player.destroy();
});

test('shuffle toggle retains already-played tracks and does not add outside tracks', async () => {
  const player = new SleepPlayer({ audio: new FakeAudio() });
  await player.playQueue(tracks.slice(0, 4), tracks[0].id, { shuffle: false });
  await player.next();
  player.setShuffle(true);
  assert.deepEqual(player.snapshot().queue.slice(0, 2).map(t => t.id), ['goyo-0', 'goyo-1']);
  player.setShuffle(false);
  assert.deepEqual(player.snapshot().queue.map(t => t.id), ['goyo-0', 'goyo-1', 'goyo-2', 'goyo-3']);
  player.destroy();
});

test('repeat one responds to ended, but explicit next moves forward', async () => {
  const audio = new FakeAudio();
  const player = new SleepPlayer({ audio });
  await player.playQueue(tracks.slice(0, 3), null, { repeat: 'one' });
  audio.finish(); await tick();
  assert.equal(player.track.id, tracks[0].id);
  assert.equal(audio.currentTime, 0);
  assert.equal(player.state, 'playing');
  await player.next();
  assert.equal(player.track.id, tracks[1].id);
  player.destroy();
});

test('rapid queue changes ignore and release a late old blob response', async () => {
  const resolves = [], released = [];
  const store = { getBlobUrl: () => new Promise(resolve => resolves.push(resolve)), releaseBlobUrl: u => released.push(u) };
  const audio = new FakeAudio();
  const player = new SleepPlayer({ audio, offlineStore: store });
  const first = player.playQueue([tracks[0]]);
  const second = player.playQueue([tracks[1]]);
  resolves[1]('blob:new'); await second;
  resolves[0]('blob:old'); await first;
  assert.equal(audio.src, 'blob:new');
  assert.equal(player.track.id, tracks[1].id);
  assert.ok(released.includes('blob:old'));
  player.destroy();
});

test('pause while cache lookup is pending does not autoplay on completion', async () => {
  let resolve;
  const audio = new FakeAudio();
  const store = { getBlobUrl: () => new Promise(r => { resolve = r; }), releaseBlobUrl: () => {} };
  const player = new SleepPlayer({ audio, offlineStore: store });
  const load = player.playQueue([tracks[0]]);
  player.pause(); resolve('blob:one'); await load;
  assert.equal(audio.paused, true);
  assert.equal(player.state, 'paused');
  player.destroy();
});

test('timer stops on wall-clock deadline after a simulated long suspension', async () => {
  let clock = 100000;
  const audio = new FakeAudio();
  const player = new SleepPlayer({ audio, now: () => clock });
  let expired = 0;
  player.addEventListener('timerend', () => expired++);
  await player.playQueue([tracks[0]]);
  player.setTimer(1, 30);
  clock += 45000;
  audio.dispatchEvent(new Event('timeupdate'));
  assert.equal(audio.volume, 0.2);
  clock += 75000;
  audio.dispatchEvent(new Event('timeupdate'));
  assert.equal(player.timer, null);
  assert.equal(audio.paused, true);
  assert.equal(expired, 1);
  player.destroy();
});

test('empty play requests report an error without pretending playback exists', async () => {
  const player = new SleepPlayer({ audio: new FakeAudio() });
  let err;
  player.addEventListener('error', e => { err = e.detail.error; });
  assert.equal(await player.playQueue([]), false);
  assert.equal(err.code, 'EMPTY_QUEUE');
  assert.equal(player.snapshot().playing, false);
  player.destroy();
});

class MemoryCache {
  constructor() { this.map = new Map(); }
  key(k) { return typeof k === 'string' ? k : k.url; }
  async keys() { return [...this.map.keys()].map(url => ({ url })); }
  async match(key) { return this.map.get(this.key(key))?.clone(); }
  async put(key, response) { this.map.set(this.key(key), response.clone()); }
  async delete(key) { return this.map.delete(this.key(key)); }
}
class MemoryStorage {
  constructor() { this.map = new Map(); }
  async open(name) { if (!this.map.has(name)) this.map.set(name, new MemoryCache()); return this.map.get(name); }
  async delete(name) { return this.map.delete(name); }
  async keys() { return [...this.map.keys()]; }
}
function mp3Response(size = 1024) {
  const bytes = new Uint8Array(size); bytes.set([0x49, 0x44, 0x33]);
  return new Response(bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
}

test('offline download stores real full files, survives new store, skips saved files', async () => {
  const cacheStorage = new MemoryStorage(); let calls = 0;
  const options = { cacheStorage, baseURL: 'https://example.com/goyo/', fetcher: async () => { calls++; return mp3Response(); } };
  const store = new OfflineStore(tracks.slice(0, 3), options);
  await store.init({ register: false });
  const result = await store.download(tracks.slice(0, 3));
  assert.equal(result.downloading, false);
  assert.equal(result.completed, 3);
  assert.equal(result.storedBytes, 3072);
  const second = new OfflineStore(tracks.slice(0, 3), options);
  await second.init({ register: false });
  assert.equal(second.has(tracks[1]), true);
  await second.download(tracks.slice(0, 3));
  assert.equal(calls, 3);
  const blobURL = await second.getBlobUrl(tracks[0]);
  assert.ok(blobURL.startsWith('blob:')); second.releaseBlobUrl(blobURL);
  await second.remove(tracks[0]);
  assert.equal(second.has(tracks[0]), false);
  store.destroy(); second.destroy();
});

test('invalid HTML and truncated MP3 are failures, never counted as saved', async () => {
  const cacheStorage = new MemoryStorage();
  const options = { cacheStorage, baseURL: 'https://example.com/goyo/', fetcher: async url => url.includes('goyo-0')
    ? new Response('<html>missing</html>', { status: 200 }) : mp3Response(500) };
  const store = new OfflineStore(tracks.slice(0, 2), options);
  await store.init({ register: false }); await store.download(tracks.slice(0, 2));
  assert.equal(store.snapshot().failed, 2);
  assert.equal(store.snapshot().storedCount, 0);
  store.destroy();
});

test('moving the install scope reuses complete saved audio without network or duplicate storage', async () => {
  const cacheStorage = new MemoryStorage();
  const originalBase = 'https://jinwoo165.github.io/ddalkkak/goyo/';
  const original = new OfflineStore(tracks.slice(0, 1), {
    cacheStorage, baseURL: originalBase, fetcher: async () => mp3Response(),
  });
  await original.init({ register: false });
  await original.download();
  const migratedTracks = [{ ...tracks[0], src: original.urlFor(tracks[0]) }];
  const moved = new OfflineStore(migratedTracks, {
    cacheStorage, baseURL: 'https://jinwoo165.github.io/goyo/', cacheName: original.cacheName,
    fetcher: async () => { assert.fail('Existing saved audio must not be downloaded again'); },
  });
  await moved.init({ register: false });
  assert.equal(moved.snapshot().storedCount, 1);
  assert.equal(moved.snapshot().storedBytes, 1024);
  assert.equal(moved.urlFor(migratedTracks[0]), original.urlFor(tracks[0]));
  await moved.download();
  const blobURL = await moved.getBlobUrl(migratedTracks[0]);
  assert.ok(blobURL.startsWith('blob:'));
  assert.equal((await cacheStorage.keys()).length, 1);
  assert.equal((await (await cacheStorage.open(original.cacheName)).keys()).length, 1);
  original.destroy(); moved.destroy();
});

test('smaller catalog files replace old downloads while a failed update keeps the old playable file', async () => {
  const cacheStorage = new MemoryStorage();
  const baseURL = 'https://example.com/goyo/';
  const oldStore = new OfflineStore(tracks.slice(0, 1), { cacheStorage, baseURL, fetcher: async () => mp3Response() });
  await oldStore.init({ register: false }); await oldStore.download();
  const smaller = [{ ...tracks[0], bytes: 768 }];
  const newStore = new OfflineStore(smaller, { cacheStorage, baseURL, fetcher: async () => { throw new Error('Disconnected'); } });
  await newStore.init({ register: false }); await newStore.download();
  assert.equal(newStore.snapshot().failed, 1);
  assert.equal(newStore.has(smaller[0]), true);
  assert.equal(newStore.snapshot().storedBytes, 1024);
  newStore.fetcher = async () => mp3Response(768);
  await newStore.download();
  assert.equal(newStore.snapshot().failed, 0);
  assert.equal(newStore.snapshot().completed, 1);
  assert.equal(newStore.snapshot().storedBytes, 768);
  const cache = await cacheStorage.open(newStore.cacheName);
  assert.equal((await cache.keys()).length, 1);
  assert.equal((await (await cache.match(newStore.urlFor(smaller[0]))).arrayBuffer()).byteLength, 768);
  oldStore.destroy(); newStore.destroy();
});

test('clear deletes only this app audio cache, preserving sibling app and shell', async () => {
  const cacheStorage = new MemoryStorage();
  await cacheStorage.open('ddalkkak-v4'); await cacheStorage.open('goyo-%2Fgoyo%2F-shell-1');
  const store = new OfflineStore(tracks, { cacheStorage, baseURL: 'https://example.com/goyo/', fetcher: async () => mp3Response() });
  await store.init({ register: false }); await store.download([tracks[0]]); await store.clear();
  assert.deepEqual(await cacheStorage.keys(), ['ddalkkak-v4', 'goyo-%2Fgoyo%2F-shell-1']);
  store.destroy();
});

test('a new music catalogue never reports or plays old cached recordings as new tracks', async () => {
  const cacheStorage = new MemoryStorage();
  const options = { cacheStorage, baseURL: 'https://example.com/goyo/', fetcher: async () => mp3Response() };
  const oldStore = new OfflineStore([tracks[0]], options);
  await oldStore.init({ register: false }); await oldStore.download();
  const replacement = { ...tracks[0], id: 'goyo2-001', src: 'assets/audio-v2/goyo2-001.mp3' };
  const newStore = new OfflineStore([replacement], options);
  await newStore.init({ register: false });
  assert.equal(newStore.snapshot().storedCount, 0);
  assert.equal(newStore.has(replacement), false);
  assert.equal(await newStore.getBlobUrl(replacement), null);
  await newStore.download();
  assert.equal(newStore.has(replacement), true);
  const cache = await cacheStorage.open(newStore.cacheName);
  assert.equal((await cache.keys()).length, 2);
  assert.ok(await cache.match(oldStore.urlFor(tracks[0])), 'Old recording stays available to the old app until intentionally removed');
  assert.ok(await cache.match(newStore.urlFor(replacement)));
  oldStore.destroy(); newStore.destroy();
});

test('cancellation preserves completed files and reports partial result', async () => {
  const cacheStorage = new MemoryStorage();
  const store = new OfflineStore(tracks, { cacheStorage, baseURL: 'https://example.com/goyo/', fetcher: async (url, { signal }) => {
    if (url.includes('goyo-0')) return mp3Response();
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('cancel', 'AbortError'))));
  } });
  await store.init({ register: false });
  store.addEventListener('progress', event => { if (event.detail.completed === 1) store.cancel(); });
  await store.download(tracks);
  assert.equal(store.snapshot().cancelled, true);
  assert.equal(store.snapshot().completed, 1);
  assert.equal(store.snapshot().failed, 0);
  assert.equal(store.has(tracks[0]), true);
  store.destroy();
});

test('SW supports exact, suffix and invalid byte ranges, scoped cache cleanup', async () => {
  const handlers = {}, cacheStorage = new MemoryStorage();
  const context = vm.createContext({ URL, Response, Headers, Request, caches: cacheStorage,
    fetch: async () => { throw new Error('offline'); },
    self: { location: { href: 'https://example.com/ddalkkak/goyo/sw.js' },
      clients: { claim: async () => {} }, addEventListener: (type, fn) => { handlers[type] = fn; }, skipWaiting: () => {} },
  });
  vm.runInContext(await fs.readFile(new URL('../docs/goyo/sw.js', import.meta.url), 'utf8'), context);
  const audioName = 'goyo-%2Fddalkkak%2Fgoyo%2F-audio-v1';
  const cache = await cacheStorage.open(audioName);
  const url = 'https://example.com/ddalkkak/goyo/assets/audio/test.mp3';
  await cache.put(url, mp3Response(1024));
  const range = async value => {
    let result;
    handlers.fetch({ request: new Request(url, { headers: { Range: value } }), respondWith: p => { result = p; } });
    return result;
  };
  const exact = await range('bytes=100-199');
  assert.equal(exact.status, 206); assert.equal((await exact.arrayBuffer()).byteLength, 100);
  assert.equal(exact.headers.get('content-range'), 'bytes 100-199/1024');
  const suffix = await range('bytes=-20');
  assert.equal(suffix.headers.get('content-range'), 'bytes 1004-1023/1024');
  assert.equal((await range('bytes=1024-')).status, 416);
  assert.equal((await range('bytes=0-9,20-29')).status, 416);
  let refresh;
  handlers.fetch({ request: new Request(url, { cache: 'reload' }), respondWith: value => { refresh = value; } });
  await assert.rejects(refresh, /offline/); // A refresh must not return an older cached file.
  await cacheStorage.open('ddalkkak-v4');
  await cacheStorage.open('goyo-%2Fddalkkak%2Fgoyo%2F-shell-old');
  await cacheStorage.open('goyo-%2Fother%2F-shell-old');
  let activation; handlers.activate({ waitUntil: p => { activation = p; } }); await activation;
  assert.ok((await cacheStorage.keys()).includes('ddalkkak-v4'));
  assert.ok((await cacheStorage.keys()).includes('goyo-%2Fother%2F-shell-old'));
  assert.ok(!(await cacheStorage.keys()).includes('goyo-%2Fddalkkak%2Fgoyo%2F-shell-old'));
});

test('offline shell keeps source documents separate from the app start page', async () => {
  const handlers = {}, cacheStorage = new MemoryStorage();
  const context = vm.createContext({ URL, Response, Headers, Request, caches: cacheStorage,
    fetch: async () => { throw new Error('offline'); },
    self: { location: { href: 'https://example.com/ddalkkak/goyo/sw.js' },
      clients: { claim: async () => {} }, addEventListener: (type, fn) => { handlers[type] = fn; }, skipWaiting: () => {} },
  });
  const source = await fs.readFile(new URL('../docs/goyo/sw.js', import.meta.url), 'utf8');
  vm.runInContext(source, context);
  const version = /SHELL_VERSION = '([^']+)'/.exec(source)[1];
  const shell = await cacheStorage.open(`goyo-%2Fddalkkak%2Fgoyo%2F-shell-${version}`);
  await shell.put('https://example.com/ddalkkak/goyo/index.html', new Response('APP'));
  await shell.put('https://example.com/ddalkkak/goyo/assets/audio-credits.md', new Response('CREDITS'));
  async function navigate(path) {
    let response;
    const request = new Request(`https://example.com/ddalkkak/goyo/${path}`);
    Object.defineProperty(request, 'mode', { value: 'navigate' });
    handlers.fetch({ request, respondWith: value => { response = value; } });
    return (await response).text();
  }
  assert.equal(await navigate('?source=installed'), 'APP');
  assert.equal(await navigate('assets/audio-credits.md'), 'CREDITS');
});

test('parent app worker leaves Goyo requests to its own worker without changing root routing', async () => {
  const handlers = {};
  const caches = new MemoryStorage();
  const context = vm.createContext({ URL, caches, fetch: async () => new Response('NETWORK'),
    location: { origin: 'https://example.com' },
    self: { location: { href: 'https://example.com/ddalkkak/sw.js' },
      addEventListener: (type, fn) => { handlers[type] = fn; }, clients: { claim: async () => {} } },
  });
  vm.runInContext(await fs.readFile(new URL('../docs/sw.js', import.meta.url), 'utf8'), context);
  let childIntercepted = false;
  handlers.fetch({ request: new Request('https://example.com/ddalkkak/goyo/'),
    respondWith: () => { childIntercepted = true; } });
  assert.equal(childIntercepted, false);
  let rootResponse;
  handlers.fetch({ request: new Request('https://example.com/ddalkkak/style.css'),
    respondWith: value => { rootResponse = value; } });
  assert.equal(await (await rootResponse).text(), 'NETWORK');
});
