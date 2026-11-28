# Nhập hàng và PDF QR trên web

Mở **📦 NHẬP HÀNG / IN QR** sau khi đăng nhập. Thêm tối đa 20 SKU,
nhập tên, giá VND, số lượng và tiền tố ID tùy chọn. SKU hiện có được điền
tên/giá từ danh sách sản phẩm. Muốn thay đổi tên/giá hiện có, chọn ô cập nhật;
điều này ảnh hưởng các lần checkout tiếp theo, không đổi giá trong đơn cũ.

**Xem trước** đọc sản phẩm và counter, không ghi dữ liệu. **Xác nhận nhập**
giữ dải số bằng transaction và tạo item theo nhóm 100. Dải ID khi xác nhận có
thể khác preview nếu có người khác nhập hàng trước. Không ghi đè item đã tồn tại.
Counter không tồn tại bắt đầu ở 0001; không giảm counter sau một đợt nhập lỗi.

Sau khi hoàn tất, PDF được tải với ID thật và giá được lưu trong đợt nhập.
PDF A4 dọc, lề 10 mm, 5 cột × 10 hàng, tem 38 × 27,7 mm, QR vector có vùng
trắng 4 module và chỉ chứa ITEM_ID. Font DejaVu Sans Bold nhúng, dòng ID và
giá có chữ đ. Nhiều SKU in liên tục; không có tiêu đề, số trang hay logo.
In **Actual size / 100%**, không chọn Fit to page.

## Cấu hình quyền một lần

Trang web chỉ dùng Firebase Auth của người đăng nhập. Không đưa
serviceAccountKey.json lên hosting hoặc vào JavaScript.

1. Lấy UID người quản lý trong Firebase Console → Authentication → Users.
2. Chạy trên máy quản trị (xem trước trước khi cấp quyền):

   ```powershell
   python grant_import_admin.py --uid YOUR_ADMIN_UID --service-account serviceAccountKey.json
   python grant_import_admin.py --uid YOUR_ADMIN_UID --service-account serviceAccountKey.json --commit
   ```

3. Ghép các rule trong `firestore.import.rules.example` vào Security Rules
   hiện có và publish bằng Firebase Console. Giữ các rule seller checkout /
   restock hiện tại. Không thay toàn bộ rules bằng đoạn ví dụ này. Các rule
   hiện có cho phép seller sửa products/counters/import_batches cũng cần được
   thu hẹp, vì các allow rule được kết hợp theo OR.
   `firestore.rules` là bản hoàn chỉnh cho cấu hình seller UID hiện tại đã gửi
   trong cuộc trò chuyện. Nếu rules trên Console vẫn đúng cấu hình đó, có thể
   dán toàn bộ file này rồi Publish. Rule `get` của `import_batches` phải cho
   phép admin đọc document chưa tồn tại để transaction tạo đợt mới hoạt động;
   không dùng `resource.data.createdBy` làm điều kiện duy nhất cho thao tác get.
4. Tải lại trang web để tự động lấy token và quyền mới.

Quyền dùng custom claim `inventoryAdmin: true` (cũng hỗ trợ `admin: true`).
Ẩn/khóa nút chỉ là UI; Security Rules mới là nơi thực thi quyền thực sự.
Không có thay đổi quyền hay publish rules tự động khi thêm tính năng này.

## Tiếp tục và tải lại

- ID đợt nhập được lưu trên trình duyệt trước lần ghi đầu tiên; counter và
  bản ghi `import_batches/{batchId}` được tạo cùng transaction.
- Nếu mất mạng / đóng tab, đăng nhập cùng tài khoản rồi bấm **Tiếp tục**.
  Mỗi nhóm item và tiến độ được ghi atomically nên không tạo trùng khi retry.
- **Lịch sử nhập / tải lại PDF** tải tối đa 100 đợt thuộc tài khoản hiện tại,
  sắp xếp theo thời gian trong các đợt đã lấy. Có thể tiếp tục đợt chưa hoàn
  tất trên máy khác hoặc tải lại PDF của đợt hoàn tất. Không quét collection items.
- Nếu ID đã tồn tại do counter cũ không đúng hoặc tiền tố dùng chung, script
  dừng trước khi ghi đè và giữ tiến độ. Quản trị viên cần kiểm tra xung đột;
  không giảm counter hoặc xóa item đang bán để bỏ qua lỗi.
- Lỗi PDF không thay đổi kết quả nhập. Dùng nút tải lại PDF, không nhập lại.
- SKU dài được thu nhỏ chữ để nằm trong một dòng tem. Trước khi in số lượng
  lớn, kiểm tra bản PDF xem mã dài có đủ dễ đọc không.

## File cần đưa lên hosting

Giữ cùng thư mục: `index.html`, `stock-import.mjs`, `stock-import-ui.mjs`,
`qr-label-pdf.mjs` và thư mục `vendor/`. Tính năng dùng ES modules nên cần
mở qua HTTP/HTTPS, giống ứng dụng Firebase hiện tại.

Các thư viện PDF/QR và font được lưu trong repo, không tải từ CDN lúc xuất PDF:
jsPDF 3.0.4 (MIT), qrcode-generator 1.4.4 (MIT), DejaVu Sans Bold
(license trong vendor). Không cần chạy Python để nhập hàng hoặc tải PDF từ web.

## Kiểm tra local

```powershell
node --test test_qr_lookup.cjs test_stock_import.mjs test_qr_pdf.mjs
```

Các test mô phỏng Firestore; không ghi dữ liệu production.

`test_import_rules.mjs` kiểm tra thêm với Firestore Emulator thật tại
`127.0.0.1:8787`, project `demo-item-pos` (không dùng project production).
Cần cài `@firebase/rules-unit-testing@4.0.1` và `firebase@11.10.0` cho Node.
Test tái hiện rule cũ từ chối đọc batch chưa có, rồi kiểm tra rule mới cho
phép nhập/tiếp tục, tải lịch sử đúng chủ và từ chối tài khoản không có quyền.
