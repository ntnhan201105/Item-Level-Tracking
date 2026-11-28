import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createImportService, validateRows, expandBatch } from './stock-import.mjs';

const owner = { uid: 'admin', email: 'admin@example.test' };
const row = (overrides = {}) => ({ sku: 'PIN1', name: 'Pin 1', price: 10000, quantity: 250, ...overrides });
function harness(seed = {}) {
  const store = new Map(Object.entries(seed));
  let writes = 0;
  const snapshot = key => ({ exists: () => store.has(key), data: () => structuredClone(store.get(key)) });
  const api = {
    db: {}, doc: (_, collection, id) => `${collection}/${id}`,
    getDoc: async key => snapshot(key), serverTimestamp: () => 'server-time',
    runTransaction: async (_, action) => {
      const queued = [];
      const tx = {
        get: async key => { assert.equal(queued.length, 0, 'Reads must precede writes'); return snapshot(key); },
        set: (key, data, options) => queued.push([key, data, options?.merge]),
        update: (key, data) => { assert(store.has(key)); queued.push([key, data, true]); }
      };
      const result = await action(tx);
      queued.forEach(([key, data, merge]) => { store.set(key, merge ? { ...store.get(key), ...data } : data); writes++; });
      return result;
    }
  };
  return { service: createImportService(api), store, writes: () => writes };
}

test('preview uses real counter metadata without writes; custom prefix supported', async () => {
  const h = harness({ 'products/PIN1': { name: 'Pin 1', price: 10000 }, 'counters/CUSTOM': { nextNumber: 201 } });
  const [range] = await h.service.preview([row({ prefix: 'CUSTOM' })]);
  assert.equal(range.start, 201); assert.equal(range.end, 450); assert.equal(h.writes(), 0);
});

test('reservation is retry safe and resumed chunks never duplicate or rewrite stock', async () => {
  const h = harness();
  const first = await h.service.reserve('WEB-one', [row()], owner);
  assert.equal(first.total, 250); assert.equal(h.store.get('counters/PIN1').nextNumber, 251);
  const writes = h.writes();
  // Firestore maps don't preserve the client's property insertion order.
  h.store.get('import_batches/WEB-one').requestRows = first.requestRows.map(row => Object.fromEntries(Object.entries(row).reverse()));
  await h.service.reserve('WEB-one', [row()], owner);
  assert.equal(h.writes(), writes);
  let batch = await h.service.nextChunk('WEB-one', owner);
  assert.equal(batch.completedCount, 100);
  // Reload after interruption, then continue the same stored batch.
  batch = await h.service.load('WEB-one', owner);
  assert.equal(batch.completedCount, 100);
  batch = await h.service.nextChunk('WEB-one', owner);
  batch = await h.service.nextChunk('WEB-one', owner);
  assert.equal(batch.status, 'COMPLETE'); assert.equal(batch.completedCount, 250);
  assert.equal([...h.store.keys()].filter(key => key.startsWith('items/')).length, 250);
  const before = h.writes(); await h.service.nextChunk('WEB-one', owner); assert.equal(h.writes(), before);
});

test('a second import takes the next range rather than reusing preview IDs', async () => {
  const h = harness();
  const preview = await h.service.preview([row({ quantity: 10 })]);
  await h.service.reserve('WEB-one', [row({ quantity: 10 })], owner);
  const second = await h.service.reserve('WEB-two', [row({ quantity: 10 })], owner);
  assert.equal(preview[0].start, 1); assert.equal(second.ranges[0].start, 11);
});

test('conflicting existing item stops the entire chunk without overwriting', async () => {
  const h = harness({ 'items/PIN1-0002': { status: 'SOLD' } });
  await h.service.reserve('WEB-one', [row({ quantity: 5 })], owner);
  const writes = h.writes();
  await assert.rejects(h.service.nextChunk('WEB-one', owner), /đã tồn tại/);
  assert.equal(h.writes(), writes); assert.equal(h.store.has('items/PIN1-0001'), false);
  assert.equal(h.store.get('items/PIN1-0002').status, 'SOLD');
  assert.equal(h.store.get('import_batches/WEB-one').completedCount, 0);
});

test('existing product changes require an explicit checkbox and freeze print price', async () => {
  const h = harness({ 'products/PIN1': { name: 'Pin 1', price: 20000 } });
  await assert.rejects(h.service.reserve('WEB-no', [row()], owner), /Tên\/giá/);
  assert.equal(h.writes(), 0);
  const batch = await h.service.reserve('WEB-yes', [row({ updateProduct: true })], owner);
  assert.equal(h.store.get('products/PIN1').price, 10000);
  h.store.set('products/PIN1', { price: 99999 });
  assert.equal(expandBatch(batch)[0].price, 10000);
});

test('foreign owner and mismatched retry input are rejected', async () => {
  const h = harness();
  await h.service.reserve('WEB-one', [row()], owner);
  await assert.rejects(h.service.nextChunk('WEB-one', { uid: 'other' }), /không thuộc/);
  await assert.rejects(h.service.reserve('WEB-one', [row({ quantity: 1 })], owner), /dữ liệu khác/);
});

test('invalid rows, duplicate prefixes, counter corruption, and prefix ownership fail safely', async () => {
  for (const data of [[row({ quantity: -1 })], [row({ sku: '../x' })], [row({ price: '' })],
    [row(), row({ sku: 'PIN2', prefix: 'PIN1' })]]) assert.throws(() => validateRows(data));
  for (const counter of [{ nextNumber: 0 }, { nextNumber: '201' }, { nextNumber: 1, sku: 'OTHER' }]) {
    const h = harness({ 'counters/PIN1': counter });
    await assert.rejects(h.service.reserve('WEB-one', [row()], owner));
    assert.equal(h.writes(), 0);
  }
});
