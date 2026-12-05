/** User-requested, durable full-file audio downloads. No accounts or server writes. */
export class OfflineStore extends EventTarget {
  constructor(tracks = [], options = {}) {
    super();
    this.baseURL = new URL(options.baseURL || './', import.meta.url);
    // A same-origin installation move can reuse Goyo's existing audio without copying it.
    this.cacheName = options.cacheName || `goyo-${encodeURIComponent(this.baseURL.pathname)}-audio-v1`;
    this.catalog = new Map(tracks.map(track => [track.id, track]));
    this.cacheStorage = options.cacheStorage ?? globalThis.caches;
    this.fetcher = options.fetcher ?? globalThis.fetch?.bind(globalThis);
    this.supported = !!this.cacheStorage && globalThis.isSecureContext !== false;
    this.ready = false;
    this.downloading = false;
    this.cancelled = false;
    this.total = 0;
    this.completed = 0;
    this.failed = 0;
    this.bytes = 0;
    this.totalBytes = 0;
    this.errors = [];
    this._stored = new Map();
    this._blobURLs = new Set();
    this._controller = null;
    this._downloadPromise = null;
    this.registration = null;
  }

  snapshot() {
    return {
      supported: this.supported, ready: this.ready, downloading: this.downloading,
      cancelled: this.cancelled, total: this.total, completed: this.completed,
      failed: this.failed, bytes: this.bytes, totalBytes: this.totalBytes,
      storedCount: this._stored.size,
      storedBytes: [...this._stored.values()].reduce((sum, value) => sum + value, 0),
      ids: this.list(), errors: this.errors.map(error => ({ ...error })),
    };
  }

  _emit(type) { this.dispatchEvent(new CustomEvent(type, { detail: this.snapshot() })); }
  _track(value) { return typeof value === 'string' ? this.catalog.get(value) : value; }
  urlFor(value) {
    const track = this._track(value);
    if (!track?.src) throw new Error('곡 정보를 찾을 수 없습니다.');
    return new URL(track.src, this.baseURL).href;
  }
  has(value) { return this._stored.has(typeof value === 'string' ? value : value?.id); }
  list() { return [...this._stored.keys()]; }

  async init({ register = true } = {}) {
    if (!this.supported) {
      this.ready = true;
      this._emit('change');
      return this.snapshot();
    }
    const cache = await this.cacheStorage.open(this.cacheName);
    const knownURLs = new Map([...this.catalog.values()].map(t => [this.urlFor(t), t]));
    const stored = new Map();
    for (const key of await cache.keys()) {
      const track = knownURLs.get(key.url);
      if (!track) continue; // Keep old audio across catalog upgrades; never clear another app.
      const response = await cache.match(key);
      if (response?.status !== 200) continue;
      const size = Number(response.headers.get('content-length'));
      if (size > 0) stored.set(track.id, size);
      else {
        const blob = await response.blob();
        if (blob.size > 0) stored.set(track.id, blob.size);
      }
    }
    this._stored = stored;
    this.ready = true;
    this._emit('change');
    if (register && globalThis.navigator?.serviceWorker) {
      try {
        this.registration = await navigator.serviceWorker.register(
          new URL('sw.js', this.baseURL).href,
          { scope: this.baseURL.pathname },
        );
      } catch (error) {
        this.errors = [{ id: null, message: `앱의 오프라인 실행을 준비하지 못했습니다. ${error.message}` }];
        this._emit('error');
      }
    }
    return this.snapshot();
  }

  async getBlobUrl(value) {
    if (!this.supported) return null;
    const track = this._track(value);
    if (!track) return null;
    const cache = await this.cacheStorage.open(this.cacheName);
    const response = await cache.match(this.urlFor(track));
    if (!response || response.status !== 200) {
      if (this._stored.delete(track.id)) this._emit('change');
      return null;
    }
    const blob = await response.blob();
    if (!blob.size) {
      this._stored.delete(track.id);
      this._emit('change');
      return null;
    }
    this._stored.set(track.id, blob.size);
    const url = URL.createObjectURL(blob);
    this._blobURLs.add(url);
    return url;
  }

  releaseBlobUrl(url) {
    if (url && this._blobURLs.delete(url)) URL.revokeObjectURL(url);
  }

  async estimate() {
    const storage = globalThis.navigator?.storage;
    const result = storage?.estimate ? await storage.estimate().catch(() => ({})) : {};
    const persisted = storage?.persisted ? await storage.persisted().catch(() => false) : false;
    return { usage: result.usage ?? null, quota: result.quota ?? null,
      persisted, appBytes: this.snapshot().storedBytes };
  }

  download(tracks = [...this.catalog.values()]) {
    if (this._downloadPromise) return this._downloadPromise;
    if (!this.supported) return Promise.reject(new Error('이 브라우저에서는 오프라인 저장을 지원하지 않습니다. Chrome 또는 Safari에서 열어 주세요.'));
    const unique = [...new Map(tracks.map(t => [t.id, t])).values()];
    this.downloading = true;
    this.cancelled = false;
    this.total = unique.length;
    this.completed = 0;
    this.failed = 0;
    this.bytes = 0;
    this.totalBytes = unique.reduce((sum, track) => sum + (Number(track.bytes) || 0), 0);
    this.errors = [];
    this._controller = new AbortController();
    this._emit('progress');
    this._downloadPromise = this._download(unique).finally(() => {
      this.downloading = false;
      this._controller = null;
      this._downloadPromise = null;
      this._emit('progress');
      this._emit('change');
    }).then(() => this.snapshot());
    return this._downloadPromise;
  }

  async _download(tracks) {
    const signal = this._controller.signal;
    const cache = await this.cacheStorage.open(this.cacheName);
    if (globalThis.navigator?.storage?.persist) navigator.storage.persist().catch(() => false);
    let cursor = 0;
    const worker = async () => {
      while (!signal.aborted && cursor < tracks.length) {
        const track = tracks[cursor++];
        try {
          const url = this.urlFor(track);
          let cached = await cache.match(url);
          let size = cached?.status === 200 ? Number(cached.headers.get('content-length')) : 0;
          if (cached?.status === 200 && !size) size = (await cached.blob()).size;
          if (!size || (Number(track.bytes) > 0 && size !== Number(track.bytes))) {
            if (!size) this._stored.delete(track.id);
            // No Range header: Cache API only accepts complete 200 responses.
            // Explicit downloads refresh the network copy; media playback may use cache.
            const response = await this.fetcher(url, { signal, cache: 'reload' });
            if (response.status !== 200) throw new Error(`음원 다운로드 실패 (${response.status})`);
            const data = await response.arrayBuffer();
            if (signal.aborted) break;
            size = data.byteLength;
            const head = new Uint8Array(data, 0, Math.min(3, size));
            const isMP3 = (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33)
              || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
            if (!isMP3 || size < 100) throw new Error('올바른 MP3 파일을 받지 못했습니다.');
            if (Number(track.bytes) > 0 && size !== Number(track.bytes)) {
              throw new Error('음원이 완전히 내려받아지지 않았습니다. 다시 저장해 주세요.');
            }
            const headers = new Headers({
              'Content-Type': 'audio/mpeg', 'Content-Length': String(size),
              'Accept-Ranges': 'bytes', 'X-Goyo-Id': track.id,
            });
            await cache.put(url, new Response(data, { status: 200, headers }));
          }
          // Success is counted only after a complete file exists in Cache Storage.
          this._stored.set(track.id, size);
          this.completed += 1;
          this.bytes += size;
          this._emit('progress');
          this._emit('change');
        } catch (error) {
          if (signal.aborted || error.name === 'AbortError') break;
          this.failed += 1;
          this.errors.push({ id: track.id, message: error.name === 'QuotaExceededError'
            ? '브라우저 저장 한도에 도달했어요. 기기 저장 공간과 사이트 데이터 설정을 확인해 주세요.'
            : error.message });
          this._emit('progress');
          this._emit('error');
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, tracks.length) }, worker));
    return this.snapshot();
  }

  cancel() {
    if (!this.downloading || this.cancelled) return;
    this.cancelled = true;
    this._controller?.abort();
    this._emit('progress');
  }

  async remove(value) {
    if (!this.supported) return false;
    if (this.downloading) { this.cancel(); await this._downloadPromise; }
    const track = this._track(value);
    if (!track) return false;
    const cache = await this.cacheStorage.open(this.cacheName);
    const deleted = await cache.delete(this.urlFor(track));
    this._stored.delete(track.id);
    this._emit('change');
    return deleted;
  }

  async clear() {
    if (!this.supported) return;
    if (this.downloading) { this.cancel(); await this._downloadPromise; }
    await this.cacheStorage.delete(this.cacheName);
    this._stored.clear();
    this._emit('change');
  }

  destroy() {
    this.cancel();
    for (const url of this._blobURLs) URL.revokeObjectURL(url);
    this._blobURLs.clear();
  }
}
