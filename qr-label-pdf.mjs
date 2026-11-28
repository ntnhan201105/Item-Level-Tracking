import { expandBatch } from './stock-import.mjs';

let dependencies;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL(src, import.meta.url).href;
    script.onload = resolve;
    script.onerror = () => { script.remove(); reject(Error('Không tải được thư viện PDF. Thử tải lại.')); };
    document.head.append(script);
  });
}

export async function loadPdfDependencies() {
  if (!dependencies) {
    dependencies = (async () => {
      await Promise.all([loadScript('./vendor/jspdf.umd.min.js'), loadScript('./vendor/qrcode.js')]);
      const response = await fetch(new URL('./vendor/DejaVuSans-Bold.ttf', import.meta.url));
      if (!response.ok) throw Error('Không tải được font in tem.');
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      return { jsPDF: window.jspdf.jsPDF, qrcode: window.qrcode, font: btoa(binary) };
    })().catch(error => { dependencies = null; throw error; });
  }
  return dependencies;
}

export function pdfFilename(batch) {
  return batch.ranges.map(r => `${r.sku}_${String(r.start).padStart(4, '0')}-${String(r.end).padStart(4, '0')}`).join('_').slice(0, 180) + '_QR_A4_Print.pdf';
}

export async function buildQrPdf(batch, { jsPDF, qrcode, font }, progress = () => {}) {
  if (batch.status !== 'COMPLETE' || batch.completedCount !== batch.total) throw Error('Chỉ in QR sau khi nhập hàng hoàn tất.');
  const items = expandBatch(batch);
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true, precision: 5 });
  pdf.addFileToVFS('DejaVuSans-Bold.ttf', font);
  pdf.addFont('DejaVuSans-Bold.ttf', 'Label', 'bold');
  pdf.setFont('Label', 'bold');
  pdf.setFontSize(6.65);
  for (let index = 0; index < items.length; index++) {
    if (index > 0 && index % 50 === 0) pdf.addPage();
    const item = items[index], slot = index % 50;
    const x = 10 + (slot % 5) * 38, y = 10 + Math.floor(slot / 5) * 27.7;
    pdf.setDrawColor(175); pdf.setLineWidth(0.15); pdf.setLineDashPattern([0.6, 0.6], 0);
    pdf.rect(x, y, 38, 27.7);
    pdf.setLineDashPattern([], 0); pdf.setFillColor(0);
    const qr = qrcode(0, 'M');
    qr.addData(item.itemId, 'Byte'); qr.make();
    // The black QR square is 13.5 mm; surrounding white space exceeds four modules.
    const count = qr.getModuleCount(), size = 13.5, moduleSize = size / count;
    const left = x + (38 - size) / 2, top = y + 3.6;
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) pdf.rect(left + col * moduleSize, top + row * moduleSize, moduleSize, moduleSize, 'F');
      }
    }
    const label = `${item.itemId} | ${new Intl.NumberFormat('vi-VN').format(item.price)}đ`;
    pdf.setFontSize(6.65);
    const width = pdf.getTextWidth(label);
    if (width > 36) pdf.setFontSize(6.65 * 36 / width);
    pdf.setTextColor(0); pdf.text(label, x + 19, y + 22.7, { align: 'center' });
    if (index % 50 === 49 || index === items.length - 1) {
      progress(index + 1, items.length);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  return pdf;
}

export async function downloadQrPdf(batch, progress) {
  const pdf = await buildQrPdf(batch, await loadPdfDependencies(), progress);
  pdf.save(pdfFilename(batch));
}
