import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { buildQrPdf, pdfFilename } from './qr-label-pdf.mjs';

const sandbox = { console, TextEncoder, TextDecoder, atob, btoa, setTimeout, clearTimeout, navigator: { userAgent: 'node-test' } };
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('vendor/jspdf.umd.min.js', 'utf8'), sandbox);
vm.runInContext(fs.readFileSync('vendor/qrcode.js', 'utf8'), sandbox);
const deps = { jsPDF: sandbox.jspdf.jsPDF, qrcode: sandbox.qrcode,
  font: fs.readFileSync('vendor/DejaVuSans-Bold.ttf').toString('base64') };
const batch = { status: 'COMPLETE', completedCount: 100, total: 100, ranges: [
  { sku: 'BABYT', prefix: 'BABYT', name: 'Baby tee', price: 165000, quantity: 40, start: 61, end: 100 },
  { sku: 'THUN', prefix: 'THUN', name: 'Áo', price: 170000, quantity: 60, start: 171, end: 230 }
] };

test('real PDF generator produces two A4 pages with exact unique payloads and mixed-SKU pagination', async () => {
  const payloads = [], progress = [];
  const pdf = await buildQrPdf(batch, { ...deps, qrcode: (...args) => {
    const qr = deps.qrcode(...args), add = qr.addData;
    qr.addData = value => { payloads.push(value); add(value); }; return qr;
  } }, (done, total) => progress.push([done, total]));
  assert.equal(pdf.getNumberOfPages(), 2);
  assert(Math.abs(pdf.internal.pageSize.getWidth() - 210) < 0.01);
  assert(Math.abs(pdf.internal.pageSize.getHeight() - 297) < 0.01);
  assert.equal(payloads.length, 100); assert.equal(new Set(payloads).size, 100);
  assert.equal(payloads[0], 'BABYT-0061'); assert.equal(payloads[39], 'BABYT-0100');
  assert.equal(payloads[40], 'THUN-0171'); assert.equal(payloads[99], 'THUN-0230');
  assert.deepEqual(progress, [[50, 100], [100, 100]]);
  fs.mkdirSync('tmp/pdfs', { recursive: true });
  fs.writeFileSync('tmp/pdfs/import-label-preview.pdf', Buffer.from(pdf.output('arraybuffer')));
  assert.equal(pdfFilename(batch), 'BABYT_0061-0100_THUN_0171-0230_QR_A4_Print.pdf');
});

test('partial final page keeps fixed cells; incomplete imports cannot be printed', async () => {
  const partial = { ...batch, completedCount: 51, total: 51,
    ranges: [{ ...batch.ranges[1], quantity: 51, start: 1, end: 51 }] };
  const pdf = await buildQrPdf(partial, deps);
  assert.equal(pdf.getNumberOfPages(), 2);
  await assert.rejects(buildQrPdf({ ...batch, status: 'IMPORTING' }, deps), /hoàn tất/);
});
