// Firestore operations are injected so the same import/resume logic can be tested offline.
const CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
export const CHUNK_SIZE = 100;

export function validateRows(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20) throw Error('Nhập từ 1 đến 20 dòng sản phẩm.');
  const skus = new Set(), prefixes = new Set();
  const rows = input.map(row => {
    const sku = String(row.sku || '').trim().toUpperCase();
    const prefix = String(row.prefix || sku).trim().toUpperCase();
    const name = String(row.name || '').trim();
    const price = Number(row.price), quantity = Number(row.quantity);
    if (!CODE.test(sku) || !CODE.test(prefix)) throw Error('SKU / tiền tố chỉ gồm chữ A–Z, số, dấu - và _, tối đa 40 ký tự.');
    if (skus.has(sku) || prefixes.has(prefix)) throw Error('Mỗi SKU và tiền tố chỉ được xuất hiện một lần.');
    if (!name || name.length > 120) throw Error(`Tên sản phẩm ${sku} cần từ 1 đến 120 ký tự.`);
    if (!Number.isSafeInteger(price) || price < 1 || price > 1000000000) throw Error(`Giá ${sku} phải là số nguyên VND lớn hơn 0.`);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 5000) throw Error(`Số lượng ${sku} phải từ 1 đến 5.000.`);
    skus.add(sku); prefixes.add(prefix);
    return { sku, prefix, name, price, quantity, updateProduct: row.updateProduct === true };
  });
  if (rows.reduce((sum, row) => sum + row.quantity, 0) > 10000) throw Error('Tối đa 10.000 item mỗi đợt nhập.');
  return rows;
}

export function formatId(prefix, number) { return `${prefix}-${String(number).padStart(4, '0')}`; }

export function makeRanges(rows, products, counters) {
  return rows.map((row, index) => {
    const product = products[index], counter = counters[index];
    const start = counter?.nextNumber ?? 1;
    if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(start + row.quantity)) throw Error(`Counter ${row.prefix} không hợp lệ.`);
    if (counter?.sku && counter.sku !== row.sku) throw Error(`Tiền tố ${row.prefix} đã thuộc SKU ${counter.sku}.`);
    let name = row.name, price = row.price;
    if (product && !row.updateProduct) {
      name = product.name ?? product.productName ?? product.PRODUCT_NAME ?? row.sku;
      price = Number(product.price ?? product.PRICE);
      if (name !== row.name || price !== row.price) throw Error(`Tên/giá ${row.sku} đã đổi. Xem trước lại hoặc chọn cập nhật sản phẩm.`);
    }
    return { ...row, name, price, start, end: start + row.quantity - 1 };
  });
}

export function expandBatch(batch) {
  const output = [], seen = new Set();
  for (const range of batch.ranges) {
    if (range.end - range.start + 1 !== range.quantity) throw Error('Khoảng ID của đợt nhập không hợp lệ.');
    for (let number = range.start; number <= range.end; number++) {
      const itemId = formatId(range.prefix, number);
      if (seen.has(itemId)) throw Error(`Trùng ID ${itemId}.`);
      seen.add(itemId);
      output.push({ itemId, sku: range.sku, price: range.price, productName: range.name });
    }
  }
  if (output.length !== batch.total) throw Error('Số lượng item không khớp đợt nhập.');
  return output;
}

export function createImportService(api) {
  const { db, doc, getDoc, runTransaction, serverTimestamp } = api;
  const ref = (collection, id) => doc(db, collection, id);
  const value = snap => snap.exists() ? snap.data() : null;
  const checkOwner = (batch, user) => {
    if (batch.createdBy !== user.uid) throw Error('Đợt nhập không thuộc tài khoản hiện tại.');
    return batch;
  };
  return {
    async preview(input) {
      const rows = validateRows(input);
      const products = await Promise.all(rows.map(row => getDoc(ref('products', row.sku)).then(value)));
      const counters = await Promise.all(rows.map(row => getDoc(ref('counters', row.prefix)).then(value)));
      return makeRanges(rows, products, counters);
    },
    async load(id, user) {
      const batch = value(await getDoc(ref('import_batches', id)));
      return batch && checkOwner(batch, user);
    },
    async reserve(id, input, user) {
      const rows = validateRows(input);
      return runTransaction(db, async tx => {
        const batchRef = ref('import_batches', id);
        const existing = value(await tx.get(batchRef));
        if (existing) {
          checkOwner(existing, user);
          // Firestore may return map keys in a different order; compare canonical rows.
          if (JSON.stringify(validateRows(existing.requestRows)) !== JSON.stringify(rows)) throw Error('Mã đợt nhập đã dùng cho dữ liệu khác.');
          return existing;
        }
        const products = [], counters = [];
        for (const row of rows) {
          products.push(value(await tx.get(ref('products', row.sku))));
          counters.push(value(await tx.get(ref('counters', row.prefix))));
        }
        const ranges = makeRanges(rows, products, counters);
        const batch = { batchId: id, requestRows: rows, ranges, total: rows.reduce((n, row) => n + row.quantity, 0),
          completedCount: 0, status: 'IMPORTING', createdBy: user.uid, createdEmail: user.email || '' };
        ranges.forEach((range, index) => {
          tx.set(ref('counters', range.prefix), { nextNumber: range.end + 1, sku: range.sku, updatedAt: serverTimestamp() }, { merge: true });
          if (!products[index] || range.updateProduct) {
            tx.set(ref('products', range.sku), { sku: range.sku, name: range.name, price: range.price, updatedAt: serverTimestamp() }, { merge: true });
          }
        });
        tx.set(batchRef, { ...batch, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        return batch;
      });
    },
    async nextChunk(id, user) {
      return runTransaction(db, async tx => {
        const batchRef = ref('import_batches', id);
        const batch = value(await tx.get(batchRef));
        if (!batch) throw Error('Không tìm thấy đợt nhập.');
        checkOwner(batch, user);
        if (batch.status === 'COMPLETE') return batch;
        if (batch.status !== 'IMPORTING') throw Error('Trạng thái đợt nhập không hợp lệ.');
        const all = expandBatch(batch);
        if (!Number.isSafeInteger(batch.completedCount) || batch.completedCount < 0 || batch.completedCount >= batch.total) throw Error('Tiến độ đợt nhập không hợp lệ.');
        const chunk = all.slice(batch.completedCount, batch.completedCount + CHUNK_SIZE);
        for (const item of chunk) {
          if ((await tx.get(ref('items', item.itemId))).exists()) {
            throw Error(`ID ${item.itemId} đã tồn tại. Đã dừng để tránh ghi đè; giữ đợt nhập này để kiểm tra counter.`);
          }
        }
        for (const item of chunk) {
          tx.set(ref('items', item.itemId), {
            itemId: item.itemId, sku: item.sku, status: 'IN_STOCK', orderId: null,
            soldAt: null, soldBy: null, soldDeviceId: null, restockedAt: null,
            restockedBy: null, restockedDeviceId: null, restockReason: null,
            lastOrderId: null, lastSoldAt: null, lastSoldBy: null, lastSoldDeviceId: null,
            batchId: id, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
          });
        }
        const completedCount = batch.completedCount + chunk.length;
        const status = completedCount === batch.total ? 'COMPLETE' : 'IMPORTING';
        tx.update(batchRef, { completedCount, status, updatedAt: serverTimestamp(),
          ...(status === 'COMPLETE' ? { completedAt: serverTimestamp() } : {}) });
        return { ...batch, completedCount, status };
      });
    }
  };
}
