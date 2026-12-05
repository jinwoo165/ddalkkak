export function shuffled(values, random = Math.random) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Native media element playback; audio gain is used only for level and timer fading. */
export class SleepPlayer extends EventTarget {
  constructor({ offlineStore = null, audio = null, volume = 0.4,
    baseURL = new URL('./', import.meta.url).href, now = () => Date.now() } = {}) {
    super();
    this.audio = audio || new Audio();
    this.offlineStore = offlineStore;
    this.baseURL = baseURL;
    this._now = now;
    this.audio.preload = 'auto';
    this.audio.playsInline = true;
    this.volume = Math.max(0, Math.min(1, Number(volume) || 0));
    this.audio.volume = this.volume;
    this.shuffle = false;
    this.repeat = 'all';
    this.state = 'idle';
    this.track = null;
    this.timer = null;
    this._original = [];
    this._order = [];
    this._index = -1;
    this._token = 0;
    this._desiredPlaying = false;
    this._switching = false;
    this._sourceURL = null;
    this._blobURL = null;
    this._context = null;
    this._gain = null;
    this._source = null;
    this._lastError = null;
    this._listeners = [];
    this._bindAudio();
    this._timerInterval = setInterval(() => this._checkTimer(), 1000);
    this._timerInterval.unref?.();
    this._visibility = () => { this._checkTimer(); this._scheduleGain(); };
    globalThis.document?.addEventListener('visibilitychange', this._visibility);
    this._setupMediaSession();
  }

  snapshot() {
    const duration = Number.isFinite(this.audio.duration) && this.audio.duration > 0
      ? this.audio.duration : (Number(this.track?.duration) || 0);
    return {
      state: this.state, playing: this.state === 'playing',
      track: this.track ? { ...this.track } : null,
      queue: this._order.map(id => ({ ...this._original.find(t => t.id === id) })),
      queueIndex: this._index, currentTime: Number(this.audio.currentTime) || 0,
      duration, volume: this.volume, shuffle: this.shuffle, repeat: this.repeat,
      timer: this.timer ? { ...this.timer,
        remaining: Math.max(0, (this.timer.deadline - this._now()) / 1000) } : null,
      error: this._lastError ? { ...this._lastError } : null,
    };
  }

  _emit(type) { this.dispatchEvent(new CustomEvent(type, { detail: this.snapshot() })); }
  _setState(value) {
    if (this.state === value) return;
    this.state = value;
    this._syncMediaState();
    this._emit('state');
  }
  _listen(type, listener) {
    this.audio.addEventListener(type, listener);
    this._listeners.push([type, listener]);
  }
  _bindAudio() {
    this._listen('playing', () => {
      if (this._desiredPlaying && !this._switching) this._setState('playing');
    });
    this._listen('pause', () => {
      if (this._switching || this.audio.ended || !this.audio.paused) return;
      this._desiredPlaying = false;
      if (this.track) this._setState('paused');
    });
    this._listen('waiting', () => {
      if (this._desiredPlaying && !this._switching) this._setState('loading');
    });
    this._listen('loadedmetadata', () => {
      this._emit('duration'); this._emit('time'); this._updatePosition();
    });
    this._listen('timeupdate', () => {
      this._checkTimer(); this._emit('time'); this._updatePosition();
    });
    this._listen('ended', () => {
      if (!this._switching && this._desiredPlaying && !this._checkTimer()) {
        void this.next({ automatic: true });
      }
    });
    this._listen('error', () => {
      if (!this.track || this._switching || !this.audio.error) return;
      this._desiredPlaying = false;
      this._lastError = { code: 'MEDIA_ERROR', trackId: this.track.id,
        message: globalThis.navigator?.onLine === false
          ? '이 곡을 오프라인에서 재생할 수 없습니다. 저장한 곡을 선택해 주세요.'
          : '음원을 불러오지 못했습니다. 다시 재생하거나 다른 곡을 선택해 주세요.' };
      this._setState('error');
      this._emit('error');
    });
  }

  _ensureGraph() {
    if (!this._context) {
      const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (AudioContextClass) {
        try {
          this._context = new AudioContextClass();
          this._gain = this._context.createGain();
          this._source = this._context.createMediaElementSource(this.audio);
          this._source.connect(this._gain);
          this._gain.connect(this._context.destination);
          this.audio.volume = 1;
          this._scheduleGain();
        } catch {
          this._context?.close().catch(() => {});
          this._context = null; this._gain = null; this._source = null;
          this.audio.volume = this.volume;
        }
      }
    }
    if (this._context?.state === 'suspended') this._context.resume().catch(() => {});
  }

  async playQueue(tracks, startId = null, { shuffle = this.shuffle, repeat = this.repeat } = {}) {
    const unique = [...new Map(tracks.filter(t => t?.id && t?.src).map(t => [t.id, t])).values()];
    if (!unique.length) {
      this.pause();
      ++this._token;
      this._switching = false;
      this._original = []; this._order = []; this._index = -1;
      this.track = null;
      this.offlineStore?.releaseBlobUrl(this._blobURL);
      this._blobURL = null; this._sourceURL = null;
      this.audio.removeAttribute?.('src');
      this.audio.load();
      this._setState('idle');
      this._emit('track'); this._emit('queue'); this._emit('time');
      this._lastError = { code: 'EMPTY_QUEUE', trackId: null, message: '재생할 곡을 먼저 선택해 주세요.' };
      this._emit('error');
      return false;
    }
    this._original = unique.map(t => ({ ...t }));
    this.shuffle = !!shuffle;
    this.repeat = ['off', 'all', 'one'].includes(repeat) ? repeat : 'all';
    this._order = unique.map(t => t.id);
    const chosen = this._order.includes(startId) ? startId : null;
    if (this.shuffle) {
      this._order = chosen
        ? [chosen, ...shuffled(this._order.filter(id => id !== chosen))]
        : shuffled(this._order);
    }
    this._index = chosen ? this._order.indexOf(chosen) : 0;
    this._emit('queue'); this._emit('settings');
    return this._loadCurrent(true);
  }

  async _loadCurrent(autoplay) {
    const track = this._original.find(t => t.id === this._order[this._index]);
    if (!track) return false;
    const token = ++this._token;
    this._switching = true;
    this._desiredPlaying = autoplay;
    this.audio.pause();
    this.offlineStore?.releaseBlobUrl(this._blobURL);
    this._blobURL = null;
    this.track = track;
    this._lastError = null;
    this._setState(autoplay ? 'loading' : 'paused');
    this._emit('track'); this._emit('queue');
    this._updateMetadata();
    // Resume/create audio context while still in the original user-gesture turn.
    if (autoplay) this._ensureGraph();
    let blobURL = null;
    try { blobURL = await this.offlineStore?.getBlobUrl(track); } catch { /* network fallback */ }
    if (token !== this._token) {
      this.offlineStore?.releaseBlobUrl(blobURL);
      return false;
    }
    this._blobURL = blobURL || null;
    this._sourceURL = blobURL || new URL(track.src, this.baseURL).href;
    this.audio.src = this._sourceURL;
    this.audio.load();
    this._switching = false;
    this._emit('time');
    if (this._desiredPlaying && !this._checkTimer()) return this._playLoaded(token);
    this._setState('paused');
    return true;
  }

  async _playLoaded(token = this._token) {
    this._ensureGraph();
    this._desiredPlaying = true;
    this._lastError = null;
    this._setState('loading');
    try {
      await this.audio.play();
      if (token !== this._token || !this._desiredPlaying) return false;
      this._setState('playing');
      this._scheduleGain();
      return true;
    } catch (error) {
      if (token !== this._token || !this._desiredPlaying || error.name === 'AbortError') return false;
      this._desiredPlaying = false;
      this._lastError = { code: error.name || 'PLAY_ERROR', trackId: this.track?.id || null,
        message: error.name === 'NotAllowedError'
          ? '재생 버튼을 한 번 더 눌러 음악을 시작해 주세요.'
          : '재생을 시작하지 못했습니다. 연결 상태를 확인하거나 저장한 곡을 선택해 주세요.' };
      this._setState(error.name === 'NotAllowedError' ? 'paused' : 'error');
      this._emit('error');
      return false;
    }
  }

  async play() {
    if (!this.track) return false;
    if (this._checkTimer()) return false;
    this._desiredPlaying = true;
    if (this._switching) return true;
    if (this.audio.ended) this.seek(0);
    if (!this._sourceURL) return this._loadCurrent(true);
    return this._playLoaded();
  }

  pause() {
    this._desiredPlaying = false;
    this.audio.pause();
    if (this.track) this._setState('paused');
  }

  toggle() { return this._desiredPlaying ? this.pause() : this.play(); }

  async next({ automatic = false } = {}) {
    if (!this._order.length || this._checkTimer()) return false;
    if (automatic && this.repeat === 'one') {
      this.seek(0);
      return this._playLoaded();
    }
    if (this._index < this._order.length - 1) this._index += 1;
    else if (this.repeat === 'all') {
      const lastId = this._order[this._index];
      this._order = this.shuffle ? shuffled(this._original.map(t => t.id)) : this._original.map(t => t.id);
      if (this.shuffle && this._order.length > 1 && this._order[0] === lastId) {
        [this._order[0], this._order[1]] = [this._order[1], this._order[0]];
      }
      this._index = 0;
    } else {
      this.pause(); this._emit('queueend'); return false;
    }
    return this._loadCurrent(true);
  }

  async previous() {
    if (!this.track) return false;
    if ((Number(this.audio.currentTime) || 0) > 3) { this.seek(0); return true; }
    if (this._index > 0) this._index -= 1;
    else if (this.repeat === 'all') this._index = this._order.length - 1;
    else { this.seek(0); return true; }
    return this._loadCurrent(true);
  }

  seek(seconds) {
    if (!this.track || !Number.isFinite(Number(seconds))) return;
    const duration = this.snapshot().duration;
    try { this.audio.currentTime = Math.max(0, Math.min(duration || Infinity, Number(seconds))); }
    catch { return; }
    this._emit('time'); this._updatePosition();
  }

  setVolume(value) {
    if (!Number.isFinite(Number(value))) return;
    this.volume = Math.max(0, Math.min(1, Number(value)));
    this._scheduleGain(); this._emit('settings');
  }

  setShuffle(value) {
    this.shuffle = !!value;
    const prefix = this._order.slice(0, this._index + 1);
    const remaining = this._order.slice(this._index + 1);
    this._order = [...prefix, ...(this.shuffle ? shuffled(remaining)
      : this._original.map(t => t.id).filter(id => remaining.includes(id)))];
    this._emit('queue'); this._emit('settings');
  }

  setRepeat(value) {
    if (!['off', 'all', 'one'].includes(value)) return;
    this.repeat = value; this._emit('settings');
  }

  setTimer(minutes, fadeSeconds = 30) {
    const seconds = Number(minutes) * 60;
    if (!(seconds > 0) || !Number.isFinite(seconds)) { this.clearTimer(); return; }
    this.timer = { deadline: this._now() + seconds * 1000,
      fadeSeconds: Math.max(0, Math.min(seconds, Number(fadeSeconds) || 0)) };
    clearTimeout(this._stopTimeout);
    this._stopTimeout = setTimeout(() => this._checkTimer(), seconds * 1000);
    this._stopTimeout.unref?.();
    this._scheduleGain(); this._emit('timer');
  }

  clearTimer() {
    this.timer = null;
    clearTimeout(this._stopTimeout);
    this._scheduleGain(); this._emit('timer');
  }

  _checkTimer() {
    if (!this.timer) return false;
    if (this.timer.deadline <= this._now()) {
      this.pause();
      this.clearTimer();
      this._emit('timerend');
      return true;
    }
    if (!this._gain) this._scheduleGain();
    this._emit('timer');
    return false;
  }

  _scheduleGain() {
    const remaining = this.timer ? Math.max(0, (this.timer.deadline - this._now()) / 1000) : Infinity;
    const fade = this.timer?.fadeSeconds || 0;
    const factor = fade > 0 ? Math.min(1, remaining / fade) : 1;
    if (this._gain && this._context) {
      const now = this._context.currentTime;
      const gain = this._gain.gain;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(this.volume * factor, now);
      if (this.timer) {
        if (remaining > fade) gain.setValueAtTime(this.volume, now + remaining - fade);
        if (fade) gain.linearRampToValueAtTime(0, now + remaining);
        else gain.setValueAtTime(0, now + remaining);
      }
    } else this.audio.volume = this.volume * factor;
  }

  _setupMediaSession() {
    const media = globalThis.navigator?.mediaSession;
    if (!media) return;
    const actions = {
      play: () => void this.play(), pause: () => this.pause(),
      previoustrack: () => void this.previous(), nexttrack: () => void this.next(),
      seekto: details => this.seek(details.seekTime),
      seekbackward: details => this.seek((this.audio.currentTime || 0) - (details.seekOffset || 10)),
      seekforward: details => this.seek((this.audio.currentTime || 0) + (details.seekOffset || 10)),
      stop: () => { this.pause(); this.seek(0); },
    };
    for (const [action, handler] of Object.entries(actions)) {
      try { media.setActionHandler(action, handler); } catch { /* optional browser support */ }
    }
  }

  _updateMetadata() {
    const media = globalThis.navigator?.mediaSession;
    if (!media || !globalThis.MediaMetadata || !this.track) return;
    media.metadata = new MediaMetadata({
      title: this.track.title, artist: this.track.composer || '고요', album: '고요 셀렉션',
      artwork: [192, 512].map(size => ({
        src: new URL(`icons/icon-${size}.png`, this.baseURL).href,
        sizes: `${size}x${size}`, type: 'image/png',
      })),
    });
  }
  _syncMediaState() {
    const media = globalThis.navigator?.mediaSession;
    if (media) media.playbackState = this.state === 'playing' ? 'playing' : this.track ? 'paused' : 'none';
  }
  _updatePosition() {
    const media = globalThis.navigator?.mediaSession;
    if (!media?.setPositionState) return;
    const { duration, currentTime } = this.snapshot();
    if (!(duration > 0) || !Number.isFinite(duration)) return;
    try { media.setPositionState({ duration, playbackRate: 1,
      position: Math.max(0, Math.min(duration, currentTime)) }); } catch { /* optional */ }
  }

  destroy() {
    ++this._token;
    this.pause();
    clearInterval(this._timerInterval); clearTimeout(this._stopTimeout);
    globalThis.document?.removeEventListener('visibilitychange', this._visibility);
    for (const [type, listener] of this._listeners) this.audio.removeEventListener(type, listener);
    this.offlineStore?.releaseBlobUrl(this._blobURL);
    this._context?.close().catch(() => {});
  }
}
