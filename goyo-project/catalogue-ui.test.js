import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = (await fs.readFile(new URL('../docs/goyo/app.js', import.meta.url), 'utf8'))
  .replace(/^import .*;\n/gm, '').replace(/\ninit\(\);\s*$/, '\n');
const freshTracks = [
  { id: 'goyo2-001', title: 'Evening & Moon', composer: 'Composer <One>', genre: 'jazz', description: 'A soft evening', duration: 120, bytes: 2000000 },
  { id: 'goyo2-002', title: 'Quiet Room', composer: 'Composer Two', genre: 'ambient', description: 'A quiet room', duration: 150, bytes: 3000000 },
];
const oldLists = {
  version: 1,
  favorites: ['goyo-001', 'goyo-002'],
  playlists: [{ id: 'pl-night', name: '우리 집의 밤', ids: ['goyo-002', 'goyo-001'] }],
  last: { id: 'goyo-002', time: 23.5, ids: ['goyo-002', 'goyo-001'] },
  volume: .3, repeat: 'one', shuffle: true,
};
const plain = value => JSON.parse(JSON.stringify(value));
function harness(initial = {}) {
  const elements = new Map(), storage = new Map([['goyo.settings.v1', JSON.stringify(initial)]]);
  const element = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '', innerHTML: '', hidden: false, open: false,
      classList: { toggle() {} }, setAttribute() {}, addEventListener() {},
    });
    return elements.get(id);
  };
  const context = vm.createContext({ console, input: null,
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    document: { getElementById: element, querySelectorAll: () => [], activeElement: {} },
    setTimeout: () => 1, clearTimeout() {},
  });
  vm.runInContext(source, context);
  const run = (script, input) => { context.input = input; return vm.runInContext(script, context); };
  run('tracks=input;byId=new Map(tracks.map(t=>[t.id,t]));store={has:()=>false};', freshTracks);
  const migrateSaved = () => run(`const migrated=migrateCollection(saved,byId);
    favorites=new Set(migrated.favorites);playlists=migrated.playlists;resumePending=migrated.last;catalogueArchives=migrated.archives;persist();`);
  return { run, element, storage, context, migrateSaved };
}

test('catalogue replacement preserves favorites, named playlist order and last playback before clearing absent IDs', () => {
  const h = harness(oldLists); h.migrateSaved();
  const persisted = JSON.parse(h.storage.get('goyo.settings.v1'));
  assert.deepEqual(persisted.favorites, []);
  assert.deepEqual(persisted.playlists, [{ id: 'pl-night', name: '우리 집의 밤', ids: [] }]);
  assert.equal(persisted.last, null);
  assert.equal(persisted.catalogueArchives.length, 1);
  assert.deepEqual(persisted.catalogueArchives[0].favorites, oldLists.favorites);
  assert.deepEqual(persisted.catalogueArchives[0].playlists, oldLists.playlists);
  assert.deepEqual(persisted.catalogueArchives[0].last, oldLists.last);
  assert.equal(persisted.volume, .3);
  assert.equal(persisted.repeat, 'one');
  assert.equal(persisted.shuffle, true);
  assert.match(h.element('catalogueNotice').textContent, /이전 목록은 백업에 보관/);
  assert.equal(h.element('catalogueNotice').hidden, false);
});

test('empty current lists and later reloads retain the archive without making duplicate snapshots', () => {
  const h = harness(oldLists); h.migrateSaved();
  h.run('favorites.clear();playlists=[];resumePending=null;persist();');
  const empty = JSON.parse(h.storage.get('goyo.settings.v1'));
  const reloaded = harness(empty); reloaded.migrateSaved();
  const backup = plain(reloaded.run('createBackup()'));
  assert.equal(backup.version, 2);
  assert.deepEqual(backup.favorites, []);
  assert.deepEqual(backup.playlists, []);
  assert.equal(backup.catalogueArchives.length, 1);
  assert.deepEqual(backup.catalogueArchives, empty.catalogueArchives);
  assert.deepEqual(backup.catalogueArchives[0].last, oldLists.last);
});

test('an old version 1 backup is accepted and never matched to replacement songs by position', () => {
  const h = harness();
  const incoming = plain(h.run('prepareBackup(input)', { app: 'goyo', version: 1, favorites: oldLists.favorites, playlists: oldLists.playlists }));
  assert.equal(incoming.hasMissing, true);
  assert.deepEqual(incoming.favorites, []);
  assert.deepEqual(incoming.playlists[0].ids, []);
  assert.deepEqual(incoming.archives[0].favorites, oldLists.favorites);
  assert.equal(incoming.restoreLast, false, 'Legacy list-only imports leave current resume state alone');
  assert.throws(() => h.run('prepareBackup(input)', { app: 'other', version: 1, favorites: [], playlists: [] }), /목록 파일/);
});

test('version 2 import merges device archives and backed up archives even when all current lists are empty', () => {
  const h = harness(oldLists); h.migrateSaved();
  const deviceArchive = plain(h.run('catalogueArchives[0]'));
  const another = { catalogue: 'older-selection', favorites: ['older-9'], playlists: [], last: null, archivedAt: '2020-01-01T00:00:00.000Z' };
  const imported = { app: 'goyo', version: 2, catalogue: 'goyo-selection-v2', favorites: [], playlists: [], last: null, catalogueArchives: [deviceArchive, another] };
  const result = plain(h.run('prepareBackup(input)', imported));
  assert.equal(result.archives.length, 2);
  assert.deepEqual(result.archives[0], deviceArchive);
  assert.deepEqual(result.archives[1], another);
  h.run('catalogueArchives=input;', result.archives);
  assert.equal(h.run('prepareBackup(input).archives.length', imported), 2, 'Repeated import does not duplicate preserved lists');
  assert.equal(h.run('prepareBackup(input).archives.length', { ...imported, catalogueArchives: [] }), 2, 'Empty archive arrays never erase device archives');
});

test('a partially changed catalogue keeps known songs and archives the full original mixed queue', () => {
  const h = harness({
    catalogue: 'mixed', favorites: ['goyo-001', 'goyo2-001'],
    playlists: [{ id: 'mixed', name: '이어 듣기', ids: ['goyo2-002', 'goyo-002', 'goyo2-001'] }],
    last: { id: 'goyo2-001', time: 12, ids: ['goyo-002', 'goyo2-001', 'goyo2-002'] },
  });
  h.migrateSaved();
  const result = JSON.parse(h.storage.get('goyo.settings.v1'));
  assert.deepEqual(result.favorites, ['goyo2-001']);
  assert.deepEqual(result.playlists[0].ids, ['goyo2-002', 'goyo2-001']);
  assert.deepEqual(result.last, { id: 'goyo2-001', time: 12, ids: ['goyo2-001', 'goyo2-002'] });
  assert.deepEqual(result.catalogueArchives[0].last.ids, ['goyo-002', 'goyo2-001', 'goyo2-002']);
});

test('storage failure leaves the original saved data intact and the previous list available for file export', () => {
  const h = harness(oldLists), previous = h.storage.get('goyo.settings.v1');
  h.context.localStorage.setItem = () => { throw new Error('Quota exceeded'); };
  h.migrateSaved();
  assert.equal(h.storage.get('goyo.settings.v1'), previous);
  assert.match(h.element('catalogueNotice').textContent, /저장하지 못했어요/);
  assert.deepEqual(plain(h.run('createBackup().catalogueArchives[0].last')), oldLists.last);
});

test('download counts and sizes come from the loaded catalogue', () => {
  const h = harness();
  const state = { storedCount: 0, storedBytes: 0, downloading: false, total: 0, completed: 0, failed: 0, errors: [], bytes: 0, supported: true };
  h.run('renderOffline(input)', state);
  assert.equal(h.element('teaserSize').textContent, '2곡 전체 약 5.0 MB');
  assert.equal(h.element('downloadAll').textContent, '2곡 모두 저장');
  h.run('renderOffline(input)', { ...state, storedCount: 2, storedBytes: 5000000 });
  assert.equal(h.element('teaserSize').textContent, '2곡 저장 완료 · 5.0 MB');
  assert.equal(h.element('downloadAll').disabled, true);
});

test('composer can be searched and is safely rendered in songs, the player and the night screen', () => {
  const h = harness();
  h.run("search='composer <one>';");
  assert.deepEqual(plain(h.run('getVisibleTracks().map(t=>t.id)')), ['goyo2-001']);
  h.run('renderTracks();');
  assert.match(h.element('trackList').innerHTML, /Composer &lt;One&gt;/);
  assert.doesNotMatch(h.element('trackList').innerHTML, /Composer <One>/);
  h.run('renderPlayer(input)', { track: freshTracks[0], queue: [freshTracks[0]], queueIndex: 0, state: 'paused', playing: false, shuffle: false, repeat: 'all', volume: .4, duration: 120, currentTime: 0, timer: null });
  assert.equal(h.element('nowMeta').textContent, 'Composer <One> · 잔잔한 재즈');
  assert.equal(h.element('nightMeta').textContent, 'Composer <One> · 잔잔한 재즈');
});
