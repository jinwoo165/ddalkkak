import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('../docs/', import.meta.url);
const base = 'https://jinwoo165.github.io/ddalkkak/';
async function manifest(relative) {
  const data = JSON.parse(await readFile(new URL(relative, root), 'utf8'));
  const url = new URL(relative, base);
  const start = new URL(data.start_url, url);
  // Manifest id resolves against the start URL ORIGIN, not the manifest directory.
  const id = new URL(data.id, `${start.origin}/`); id.hash = '';
  return { data, url, start, id, scope: new URL(data.scope, url) };
}

test('Goyo has a distinct install identity while the existing Ddalkkak identity is retained', async () => {
  const keyboard = await manifest('manifest.webmanifest');
  const sleep = await manifest('goyo/manifest.webmanifest');
  assert.equal(keyboard.id.href, 'https://jinwoo165.github.io/');
  assert.equal(sleep.id.href, `${base}goyo/`);
  assert.notEqual(sleep.id.href, keyboard.id.href);
  assert.equal(sleep.scope.href, `${base}goyo/`);
  assert.ok(sleep.start.href.startsWith(sleep.scope.href));
});

test('both installed apps point to different icon files and different icon images', async () => {
  const keyboard = await manifest('manifest.webmanifest');
  const sleep = await manifest('goyo/manifest.webmanifest');
  for (const size of ['192x192', '512x512']) {
    const a = keyboard.data.icons.find(icon => icon.sizes === size);
    const b = sleep.data.icons.find(icon => icon.sizes === size);
    assert.notEqual(new URL(a.src, keyboard.url).href, new URL(b.src, sleep.url).href);
    const ah = createHash('sha256').update(await readFile(new URL(a.src, root))).digest('hex');
    const bh = createHash('sha256').update(await readFile(new URL(`goyo/${b.src}`, root))).digest('hex');
    assert.notEqual(ah, bh);
  }
});
