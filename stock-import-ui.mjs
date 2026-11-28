import { createImportService, validateRows, formatId } from './stock-import.mjs';
import { downloadQrPdf } from './qr-label-pdf.mjs';

export function initializeStockImport({ auth, api, getProducts, escapeHtml, showError, showSuccess, stopScanner, isPosBusy }) {
  const $ = id => document.getElementById(id);
  const service = createImportService(api);
  let user = null, admin = false, busy = false, preview = null, pending = null;
  const key = uid => `item-pos-import:${api.db.app.options.projectId}:${uid}`;
  const activeSession = owner => {
    if (!admin || user?.uid !== owner.uid || auth.currentUser?.uid !== owner.uid) throw Error('Phiên đăng nhập đã thay đổi. Vui lòng đăng nhập lại.');
  };
  function setControls() {
    $('importControls').disabled = busy || !admin;
    $('importHistoryControls').disabled = busy || !admin;
    $('commitImportBtn').disabled = !preview || !!pending;
    $('commitImportBtn').classList.toggle('hidden', !preview || !!pending || !admin);
    $('previewImportBtn').disabled = !!pending;
    $('addImportRowBtn').disabled = !!pending;
    $('importRows').querySelectorAll('input, button').forEach(input => { input.disabled = busy || !admin || !!pending; });
    $('resumeImportBtn').classList.toggle('hidden', !pending);
    $('importPending').textContent = pending ? `Đợt đang chờ: ${pending.batchId}. Bấm tiếp tục để kiểm tra và hoàn tất; không tạo lại đợt mới.` : '';
  }
  function invalidate() { preview = null; $('importPreview').replaceChildren(); setControls(); }
  function input(row, field) { return row.querySelector(`[data-field="${field}"]`); }
  function updateProductOption(row) {
    const sku = input(row, 'sku').value.trim().toUpperCase();
    const product = getProducts().get(sku);
    const changed = !!product && (
      input(row, 'name').value.trim() !== product.productName
      || Number(input(row, 'price').value) !== Number(product.price)
    );
    input(row, 'updateProduct').closest('label').classList.toggle('hidden', !changed);
    if (!changed) input(row, 'updateProduct').checked = false;
  }
  function addRow() {
    if ($('importRows').children.length >= 20) return showError('Tối đa 20 dòng mỗi đợt nhập.');
    const row = document.createElement('div');
    row.className = 'import-row';
    row.innerHTML = `
      <div class="import-grid">
        <label>SKU<input data-field="sku" list="importSkuOptions" maxlength="40" placeholder="PIN1" autocomplete="off"></label>
        <label>Số lượng<input data-field="quantity" type="number" min="1" max="5000" step="1" value="1"></label>
        <label class="import-wide">Tên sản phẩm<input data-field="name" maxlength="120" placeholder="Tên sản phẩm"></label>
        <label>Giá bán (VND)<input data-field="price" type="number" min="1" max="1000000000" step="1" placeholder="35000"></label>
        <label>Tiền tố ID (tùy chọn)<input data-field="prefix" maxlength="40" placeholder="Mặc định theo SKU" autocomplete="off"></label>
      </div>
      <label class="import-check hidden"><input data-field="updateProduct" type="checkbox"> Cập nhật tên / giá sản phẩm hiện có cho các lần bán sau</label>
      <button type="button" class="secondary import-remove">Xóa dòng</button>`;
    input(row, 'sku').addEventListener('change', () => {
      const sku = input(row, 'sku').value.trim().toUpperCase();
      input(row, 'sku').value = sku;
      const product = getProducts().get(sku);
      if (product) {
        input(row, 'name').value = product.productName;
        input(row, 'price').value = product.price;
      }
      input(row, 'updateProduct').checked = false;
      updateProductOption(row);
      invalidate();
    });
    row.addEventListener('input', () => { updateProductOption(row); invalidate(); });
    row.querySelector('.import-remove').addEventListener('click', () => { row.remove(); invalidate(); });
    $('importRows').append(row);
    invalidate();
  }
  function rowsFromForm() {
    return validateRows([...$('importRows').children].map(row => ({
      sku: input(row, 'sku').value, quantity: input(row, 'quantity').value,
      name: input(row, 'name').value, price: input(row, 'price').value,
      prefix: input(row, 'prefix').value, updateProduct: input(row, 'updateProduct').checked
    })));
  }
  function renderRanges(ranges, heading) {
    $('importPreview').innerHTML = `<strong>${escapeHtml(heading)}</strong>` + ranges.map(range =>
      `<div class="import-range"><b>${escapeHtml(range.sku)}</b> · ${range.quantity} tem · ${range.price.toLocaleString('vi-VN')}đ<br>
      ${escapeHtml(formatId(range.prefix, range.start))} → ${escapeHtml(formatId(range.prefix, range.end))}</div>`).join('');
  }
  async function run(action) {
    if (busy) return;
    if (!admin || !user) return showError('Cần tài khoản có quyền nhập hàng.');
    busy = true; setControls();
    try { await action(user); }
    catch (error) {
      console.error('Stock import', error);
      const message = error.code === 'permission-denied'
        ? 'Firestore từ chối thao tác nhập hàng. Tải lại trang để cập nhật quyền; nếu vẫn lỗi, Publish bản firestore.rules mới (cho phép đọc đợt nhập chưa tồn tại).'
        : error.message || String(error);
      $('importProgress').textContent = `❌ ${message}${pending ? ' Đợt nhập được giữ lại; có thể bấm tiếp tục.' : ''}`;
      showError(escapeHtml(message), 7000);
    } finally { busy = false; setControls(); }
  }
  async function pdf(batch, owner) {
    activeSession(owner);
    $('importProgress').textContent = '⏳ Đang tạo PDF QR...';
    await downloadQrPdf(batch, (done, total) => { $('importProgress').textContent = `Đang tạo PDF: ${done}/${total} tem`; });
    $('importProgress').textContent = `✅ PDF gồm ${batch.total} tem / ${Math.ceil(batch.total / 50)} trang. In A4 dọc, kích thước thực 100%.`;
  }
  function completedCard(batch) {
    const card = document.createElement('div'); card.className = 'import-result';
    const title = document.createElement('strong'); title.textContent = `${batch.batchId} · ${batch.completedCount}/${batch.total} item`;
    const detail = document.createElement('div'); detail.className = 'meta';
    detail.textContent = batch.ranges.map(range => `${formatId(range.prefix, range.start)} → ${formatId(range.prefix, range.end)}`).join(' · ');
    const button = document.createElement('button'); button.className = 'secondary';
    button.textContent = batch.status === 'COMPLETE' ? '📄 Tải PDF QR' : 'Tiếp tục đợt nhập';
    button.addEventListener('click', () => run(async owner => {
      if (batch.status === 'COMPLETE') {
        const fresh = await service.load(batch.batchId, owner);
        if (!fresh) throw Error('Không tìm thấy đợt nhập.');
        await pdf(fresh, owner);
      } else {
        if (pending && pending.batchId !== batch.batchId) throw Error('Hãy hoàn tất đợt đang chờ trước.');
        pending = { batchId: batch.batchId, rows: batch.requestRows };
        localStorage.setItem(key(owner.uid), JSON.stringify(pending));
        await executePending(owner);
      }
    }));
    card.append(title, detail, button);
    return card;
  }
  async function executePending(owner) {
    activeSession(owner);
    setControls();
    $('importProgress').textContent = '⏳ Đang kiểm tra và giữ dải ID...';
    let batch = await service.reserve(pending.batchId, pending.rows, owner);
    renderRanges(batch.ranges, 'Dải ID thực tế của đợt nhập');
    while (batch.status !== 'COMPLETE') {
      activeSession(owner);
      $('importProgress').textContent = `⏳ Đã nhập ${batch.completedCount}/${batch.total} item. Có thể tiếp tục nếu kết nối bị gián đoạn.`;
      batch = await service.nextChunk(batch.batchId, owner);
    }
    activeSession(owner);
    pending = null; preview = null;
    localStorage.removeItem(key(owner.uid));
    $('importResults').prepend(completedCard(batch));
    $('importProgress').textContent = `✅ Nhập thành công ${batch.total} item. Có thể tải lại PDF từ lịch sử.`;
    showSuccess(`✅ Đã nhập ${batch.total} item vào kho.`, 4000);
    // PDF failure cannot roll back the import or cause it to be run again.
    await pdf(batch, owner);
  }
  $('addImportRowBtn').addEventListener('click', addRow);
  $('previewImportBtn').addEventListener('click', () => run(async owner => {
    invalidate();
    const rows = rowsFromForm();
    $('importProgress').textContent = '⏳ Đang đọc sản phẩm và counter...';
    const ranges = await service.preview(rows);
    activeSession(owner);
    preview = { rows, ranges };
    renderRanges(ranges, 'Dự kiến — ID chưa được giữ chỗ');
    $('importProgress').textContent = `Tổng ${ranges.reduce((n, r) => n + r.quantity, 0)} tem. Xác nhận sẽ giữ dải ID thực tế; dải có thể đổi nếu có đợt nhập khác.`;
  }));
  $('commitImportBtn').addEventListener('click', () => run(async owner => {
    if (!preview || pending) return;
    const quantity = preview.rows.reduce((n, row) => n + row.quantity, 0);
    const updates = preview.rows.filter(row => row.updateProduct).map(row => row.sku);
    if (!window.confirm(`Nhập ${quantity} item vào kho?${updates.length ? '\nCập nhật tên / giá: ' + updates.join(', ') : ''}`)) return;
    pending = { batchId: `WEB-${crypto.randomUUID()}`, rows: preview.rows };
    // Persist before the first write: retry always uses this same batch ID.
    localStorage.setItem(key(owner.uid), JSON.stringify(pending));
    await executePending(owner);
  }));
  $('resumeImportBtn').addEventListener('click', () => run(executePending));
  $('refreshImportHistory').addEventListener('click', () => run(async owner => {
    const { getDocs, query, collection, where, limit } = api;
    const snapshot = await getDocs(query(collection(api.db, 'import_batches'), where('createdBy', '==', owner.uid), limit(100)));
    activeSession(owner);
    const batches = snapshot.docs.map(snap => snap.data()).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    $('importResults').replaceChildren(...batches.map(completedCard));
    if (!batches.length) $('importResults').textContent = 'Chưa có đợt nhập từ trang web.';
  }));
  $('openImportBtn').addEventListener('click', async () => {
    if (isPosBusy()) return showError('Đợi thao tác hiện tại hoàn tất trước khi nhập hàng.');
    await stopScanner();
    $('stockImportPanel').open = !$('stockImportPanel').open;
    if ($('stockImportPanel').open) $('stockImportPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  async function setUser(nextUser) {
    user = nextUser; admin = false; preview = null; pending = null;
    $('importPreview').replaceChildren(); $('importResults').replaceChildren();
    $('importProgress').textContent = ''; $('importAccessNote').textContent = 'Đang kiểm tra quyền nhập hàng...';
    setControls();
    if (!nextUser) return;
    try {
      const token = await nextUser.getIdTokenResult(true);
      if (auth.currentUser?.uid !== nextUser.uid || user !== nextUser) return;
      admin = token.claims.admin === true || token.claims.inventoryAdmin === true;
      $('importAccessNote').textContent = admin ? 'Đã có quyền nhập hàng.' : 'Chỉ admin được nhập hàng. Cần cấu hình quyền một lần theo IMPORT_SETUP.md, sau đó tải lại trang.';
      if (admin) {
        const saved = localStorage.getItem(key(nextUser.uid));
        if (saved) {
          const draft = JSON.parse(saved);
          if (!/^WEB-[A-Za-z0-9-]+$/.test(draft.batchId)) throw Error('Mã đợt nhập lưu trên máy không hợp lệ.');
          pending = { batchId: draft.batchId, rows: validateRows(draft.rows) };
        }
        if (!$('importRows').children.length) addRow();
      }
    } catch (error) { $('importAccessNote').textContent = error.message; }
    setControls();
  }
  return {
    setUser,
    isBusy: () => busy,
    updateProducts() {
      $('importSkuOptions').replaceChildren(...[...getProducts().keys()].sort().map(sku => {
        const option = document.createElement('option'); option.value = sku; return option;
      }));
      $('importRows').querySelectorAll('.import-row').forEach(updateProductOption);
      if (preview) invalidate();
    }
  };
}
