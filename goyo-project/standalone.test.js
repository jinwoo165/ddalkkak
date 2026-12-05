import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

const repository = new URL('../', import.meta.url);
const origin = 'https://jinwoo165.github.io';

test('standalone installation is outside Ddalkkak and preserves saved music URLs', async t => {
  const output = await mkdtemp(join(tmpdir(), 'goyo-install-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  execFileSync('python3', [new URL('goyo-project/build_standalone.py', repository).pathname, '--output', output]);
  const read = path => readFile(join(output, path), 'utf8');
  const keyboard = JSON.parse(await readFile(new URL('docs/manifest.webmanifest', repository), 'utf8'));
  const sleep = JSON.parse(await read('manifest.webmanifest'));
  const keyboardScope = new URL(keyboard.scope, `${origin}/ddalkkak/manifest.webmanifest`);
  const sleepScope = new URL(sleep.scope, `${origin}/goyo/manifest.webmanifest`);
  assert.equal(sleepScope.href, `${origin}/goyo/`);
  assert.ok(!sleepScope.href.startsWith(keyboardScope.href), 'inner scope suppresses Android installation');
  assert.ok(!keyboardScope.href.startsWith(sleepScope.href));
  assert.notEqual(new URL(sleep.id, origin).href, new URL(keyboard.id, origin).href);
  assert.ok(new URL(sleep.start_url, `${origin}/goyo/manifest.webmanifest`).href.startsWith(sleepScope.href));
  const oldTracks = JSON.parse(await readFile(new URL('docs/goyo/tracks.json', repository), 'utf8'));
  const newTracks = JSON.parse(await read('tracks.json'));
  assert.equal(newTracks.length, 54);
  newTracks.forEach((track, index) => {
    assert.equal(track.src, new URL(oldTracks[index].src, `${origin}/ddalkkak/goyo/`).href);
    assert.equal(track.id, oldTracks[index].id);
  });
  const app = await read('app.js');
  assert.ok(app.includes("cacheName:'goyo-%2Fddalkkak%2Fgoyo%2F-audio-v1'"));
  assert.ok(app.includes('goyo.settings.v1'));
  assert.ok(!(await readdir(join(output, 'assets'))).includes('audio-v2'), 'do not duplicate cached media');

  const handlers = {};
  const cacheNames = [];
  const audioURL = newTracks[0].src;
  const context = vm.createContext({ URL, Response, Headers, Request,
    caches: { open: async name => { cacheNames.push(name); return { match: async url =>
      (typeof url === 'string' ? url : url.url) === audioURL ? new Response(new Uint8Array([1, 2, 3, 4])) : undefined }; } },
    fetch: async () => { throw new Error('offline'); },
    self: { location: { href: `${origin}/goyo/sw.js` },
      addEventListener: (name, fn) => { handlers[name] = fn; } },
  });
  vm.runInContext(await read('sw.js'), context);
  let response;
  handlers.fetch({ request: new Request(audioURL, { headers: { range: 'bytes=1-2' } }),
    respondWith: value => { response = value; } });
  const result = await response;
  assert.equal(result.status, 206);
  assert.deepEqual([...new Uint8Array(await result.arrayBuffer())], [2, 3]);
  assert.equal(cacheNames[0], 'goyo-%2Fddalkkak%2Fgoyo%2F-audio-v1');
  handlers.fetch({ request: new Request(`${origin}/ddalkkak/index.html`),
    respondWith: () => assert.fail('Goyo must not handle Ddalkkak navigation') });
  handlers.fetch({ request: new Request(`${origin}/ddalkkak/assets/music/firstlight.mp3`),
    respondWith: () => assert.fail('Goyo must not handle Ddalkkak music') });
});
