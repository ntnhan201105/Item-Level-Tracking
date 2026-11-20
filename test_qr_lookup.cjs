const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync('index.html', 'utf8');
const toastCode = html.slice(html.indexOf('  function clearMessage()'), html.indexOf('  function successFeedback()'));
const lookupCode = html.slice(html.indexOf('  async function onScanSuccess('), html.indexOf('  function removeItem('));

function harness() {
  const elements = { message: { innerHTML: '' }, manualId: { value: '' }, manualBtn: {}, restockItemId: {} };
  const timers = new Map();
  let timerId = 0;
  let now = 10000;
  let reads = 0;
  let resolve, reject;
  const response = new Promise((yes, no) => { resolve = yes; reject = no; });
  const context = vm.createContext({
    $, URL, console: { error() {} }, Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    doc: (_, collection, id) => ({ collection, id }),
    getDoc: () => {
      assert.match(elements.message.innerHTML, /loading.*⏳ Đang kiểm tra hàng/);
      reads++;
      return response;
    },
    normalizeSku: x => String(x || '').trim().toUpperCase(),
    escapeHtml: x => String(x), renderCart() {}, successFeedback() {}, errorFeedback() {},
    stopScanner: async () => {},
  });
  function $(id) { return elements[id]; }
  vm.runInContext(`
    let lookupBusy = false, inventoryLoaded = true, checkoutRunning = false;
    let scannerMode = 'sale', lastScannedId = null, lastScannedAt = 0, messageTimer = null;
    const db = {}; let cart = [];
    const products = new Map([['PIN1', { productName: 'Pin', price: 10000 }]]);
    ${toastCode}
    ${lookupCode}
  `, context);
  return { context, elements, timers, reads: () => reads, resolve, reject,
    advance: ms => { now += ms; }, eval: code => vm.runInContext(code, context) };
}

function item(data = { sku: 'PIN1', status: 'IN_STOCK' }) {
  return { exists: () => data !== null, data: () => data };
}

test('loading precedes the read, remains without a timer, blocks overlapping/manual lookups, then succeeds', async () => {
  const h = harness();
  h.eval("showSuccess('old toast')");
  const pending = h.context.onScanSuccess('PIN1-0001');
  assert.equal(h.eval('lookupBusy'), true);
  assert.equal(h.timers.size, 0, 'Previous toast timer must be cancelled; loading has no expiry');
  h.advance(5000);
  await h.context.onScanSuccess('PIN1-0001');
  await h.context.onScanSuccess('PIN1-0002');
  h.elements.manualId.value = 'PIN1-0003';
  await h.context.manualLookup();
  assert.equal(h.reads(), 1);
  assert.match(h.elements.message.innerHTML, /loading/);
  h.resolve(item());
  await pending;
  assert.equal(h.eval('lookupBusy'), false);
  assert.equal(h.eval('cart.length'), 1);
  assert.match(h.elements.message.innerHTML, /success.*Đã add/);
});

test('duplicate frames during the cooldown do not re-show loading or read again', async () => {
  const h = harness();
  const pending = h.context.onScanSuccess('https://shop.test/?item=pin1-0001');
  h.resolve(item());
  await pending;
  const success = h.elements.message.innerHTML;
  await h.context.onScanSuccess('PIN1-0001');
  assert.equal(h.elements.message.innerHTML, success);
  assert.equal(h.reads(), 1);
});

for (const [label, result, expected] of [
  ['missing item', null, /Không tìm thấy/],
  ['sold item', { sku: 'PIN1', status: 'SOLD' }, /không còn IN_STOCK/],
  ['missing product', { sku: 'UNKNOWN', status: 'IN_STOCK' }, /Không tìm thấy product/],
  ['missing SKU', { status: 'IN_STOCK' }, /Không tìm thấy product/],
]) {
  test(`${label} replaces loading with an error and releases the busy flag`, async () => {
    const h = harness();
    const pending = h.context.onScanSuccess('PIN1-0001');
    h.resolve(item(result));
    await pending;
    assert.match(h.elements.message.innerHTML, /class="message error"/);
    assert.match(h.elements.message.innerHTML, expected);
    assert.equal(h.eval('cart.length'), 0);
    assert.equal(h.eval('lookupBusy'), false);
  });
}

test('Firestore rejection replaces loading and releases the busy flag', async () => {
  const h = harness();
  const pending = h.context.onScanSuccess('PIN1-0001');
  h.reject(new Error('permission denied'));
  await pending;
  assert.match(h.elements.message.innerHTML, /error.*Không đọc được/);
  assert.equal(h.eval('lookupBusy'), false);
});

test('already in cart warns without a read', async () => {
  const h = harness();
  h.eval("cart.push({ itemId: 'PIN1-0001' })");
  await h.context.onScanSuccess('PIN1-0001');
  assert.equal(h.reads(), 0);
  assert.match(h.elements.message.innerHTML, /error.*đã có trong đơn hàng/);
  assert.equal(h.eval('lookupBusy'), false);
});

test('cart duplicate introduced while awaiting is reported rather than leaving loading stuck', async () => {
  const h = harness();
  const pending = h.context.onScanSuccess('PIN1-0001');
  h.eval("cart.push({ itemId: 'PIN1-0001' })");
  h.resolve(item());
  await pending;
  assert.equal(h.eval('cart.length'), 1);
  assert.match(h.elements.message.innerHTML, /error.*đã có trong đơn hàng/);
});

test('restock scan keeps its existing success message and does not look up an item', async () => {
  const h = harness();
  h.eval("scannerMode = 'restock'");
  await h.context.onScanSuccess('PIN1-0001');
  assert.equal(h.elements.restockItemId.value, 'PIN1-0001');
  assert.match(h.elements.message.innerHTML, /success.*Đã quét/);
  assert.equal(h.reads(), 0);
  assert.equal(h.eval('lookupBusy'), false);
});
