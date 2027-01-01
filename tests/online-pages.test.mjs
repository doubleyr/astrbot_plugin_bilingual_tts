import assert from 'node:assert/strict';
import test from 'node:test';
import { createPages } from '../views/settings/online-pages.js';

const services = count => Array.from({ length: count }, (_, i) => ({ key: 's' + i }));
const voices = (...names) => names.map(voice => ({ voice }));
const keys = pages => pages.rows.map(({ service, item }) => service.key + '/' + item.voice);

test('full directories load once, filter locally and interleave across batch boundaries', async () => {
  const items = Array.from({ length: 240 }, (_, i) => ({ voice: String(i) }));
  for (const [i, limit] of [30, 40, 48, 54, 58, 60, 60].entries()) {
    const sources = services(i + 1);
    let calls = 0;
    const pages = createPages(sources, {
      fetchPage() { calls++; return { items }; },
      accept: (service, item) => Number(item.voice) % 2 === 1,
    });
    assert.equal(calls, 0);
    await pages.more();
    assert.equal(pages.rows.length, limit);
    await pages.more();
    assert.equal(calls, sources.length);
    assert.deepEqual(keys(pages), Array.from({ length: limit * 2 }, (_, j) =>
      sources[j % sources.length].key + '/' + (2 * Math.floor(j / sources.length) + 1)));
  }
});

test('number and token cursors stay separate, retry a failed provider without replacing visible rows', async () => {
  const calls = [];
  const pages = createPages(services(2), {
    fetchPage({ key }, cursor, size) {
      calls.push([key, cursor, size]);
      if (key === 's0') return cursor.page ? { items: voices('a', 'b') } :
        { items: voices('a'), has_more: true, next_page: 2 };
      if (!cursor.page_token) return { items: voices('a'), has_more: true, next_page_token: 'x' };
      if (calls.length === 4) throw Error('offline');
      return { items: voices('c'), has_more: true, next_page_token: 'x' };
    },
  });
  await pages.more();
  assert.deepEqual(keys(pages), ['s0/a', 's1/a', 's0/b']);
  assert.equal(pages.errors.get('s1'), 'offline');
  assert.equal(pages.hasMore, true);
  await pages.more();
  assert.equal(pages.hasMore, false);
  assert.equal(pages.errors.size, 0);
  assert.deepEqual(keys(pages), ['s0/a', 's1/a', 's0/b', 's1/c']);
  assert.deepEqual(calls, [
    ['s0', {}, 20], ['s1', {}, 20], ['s0', { page: 2 }, 20],
    ['s1', { page_token: 'x' }, 20], ['s1', { page_token: 'x' }, 20],
  ]);
});

test('sparse results have a request budget and a paused search cannot publish its late page', async () => {
  let reads = 0, changes = 0, release;
  const pages = createPages(services(1), {
    fetchPage() {
      if (++reads === 4) return new Promise(resolve => { release = resolve; });
      return { items: [], has_more: true, next_page: reads + 1 };
    },
    onChange() { changes++; },
  });
  await pages.more();
  assert.equal(reads, 3);
  assert.equal(pages.hasMore, true);
  const pending = pages.more();
  assert.equal(pages.loading, true);
  pages.pause();
  assert.equal(pages.interrupted, true);
  const before = changes;
  release({ items: voices('late'), has_more: true, next_page: 5 });
  await pending;
  assert.equal(changes, before);
  assert.equal(pages.loading, false);
  assert.deepEqual(pages.rows, []);
});
