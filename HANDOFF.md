# Brief2Quote - Handoff (2026-12-08)

Tài liệu bàn giao để tiếp tục dự án trên thiết bị khác.
Branch: `wip/live-ai-demo` (chưa merge vào `main`).

## 1. Mục tiêu

Brief2Quote là dự án portfolio cho vị trí Junior Forward Deployed Engineer - AI Solutions (Square Group).
Mục tiêu trước khi gửi CV:

1. Demo web public (GitHub Pages) mà nhà tuyển dụng tự chạy được, dùng LLM thật (Gemini 2.5 Flash Lite).
2. Workflow n8n chạy thật để quay video demo 90 giây.
3. CV và email ứng tuyển có link demo và link video.

## 2. Trạng thái

| Hạng mục | Trạng thái | Ghi chú |
|---|---|---|
| Pricing engine, renderer, 15 unit test, 6 eval local | Xong | `npm run check` exit 0. Eval local dùng extraction viết tay (`reference_extraction`), KHÔNG gọi LLM. |
| Giao diện demo end-user (`docs/`) | Xong | 1 nút "Generate quotation", 6 brief mẫu + "Paste your own brief", panel hiển thị từng bước xử lý, responsive 1440/1280/390. |
| Cloudflare Worker gọi Gemini (`worker/`) | Code xong, CHƯA chạy với key thật | JS thuần, 0 dependency. Có function calling (`lookup_rate_card`, `lookup_agency_sop`), SSE, giới hạn 4.000 ký tự, rate limit theo IP, giới hạn mỗi ngày qua KV. 11 test với Gemini giả lập. |
| Test end-to-end với Gemini thật | Chưa làm | Cần `worker/.dev.vars` có `GEMINI_API_KEY`. |
| Deploy Worker | Chưa làm | Xem `worker/DEPLOY.md`. Sau deploy phải sửa `PRODUCTION_WORKER_URL` trong `docs/demo.js` (hiện là placeholder). |
| GitHub Pages | Chưa bật | Settings → Pages → Deploy from a branch → `main` / `/docs`. Link dự kiến: https://huyle2904.github.io/n8n/ |
| Workflow n8n chạy thật | Chưa làm | Workflow 29 node viết tay, chưa từng import vào n8n thật. Gần như chắc chắn cần sửa lỗi khi import. |
| Nối Google Workspace (Drive, Gmail HITL, Docs, Sheets) | Chưa làm | Cần OAuth client trên Google Cloud. |
| Video demo 90s | Chưa làm | `docs/demo-script-90s.md` viết theo UI cũ và giả định n8n + Google Workspace chạy thật, cần viết lại. |
| CV + email ứng tuyển | Chưa cập nhật | Các file nằm ngoài repo (xem mục 6). |

## 3. Quyết định đã chốt

- Backend cho demo public: Cloudflare Worker (free plan), key Gemini để ở Secret. GitHub Pages chỉ là static.
- Model: `gemini-2.5-flash-lite`. Trước khi dùng phải kiểm tra model còn khả dụng với key (ListModels). Nếu đã bị khai tử thì chọn model Flash Lite mới nhất.
- LLM không bao giờ tính tiền. Mọi con số do `src/pricing-engine.js` tính.
- Cho phép nhà tuyển dụng dán brief riêng (tối đa 4.000 ký tự, có rate limit).
- Nếu Live AI lỗi: 6 brief mẫu hiển thị "Reference result" (extraction tham chiếu của bộ test), có ghi rõ, không giả làm kết quả live.
- Không cài đặt hay tải gì trên máy cũ. Máy mới thì tùy chọn.

## 4. Việc tiếp theo (theo thứ tự)

1. Clone và chạy kiểm tra:
   `git clone https://github.com/huyle2904/n8n.git`
   `git checkout wip/live-ai-demo`
   `npm run check` (chỉ cần Node >= 20, không có dependency).
2. Test Live AI ở máy: tạo `worker/.dev.vars` với 1 dòng `GEMINI_API_KEY=...` (đã gitignore).
   Chạy `npm run worker:dev` (Worker ở http://127.0.0.1:8787).
   Serve `docs/` (ví dụ `python -m http.server 8790 --directory docs`) rồi mở trang.
   Chạy đủ 6 brief mẫu + 1 brief tự dán. Ghi lại tool calls, độ trễ, số token, tổng VND, và so với bảng trong README.
3. Deploy Worker theo `worker/DEPLOY.md`: tạo Worker, thêm Secret `GEMINI_API_KEY`, gắn KV `QUOTA_KV`.
   Sửa `PRODUCTION_WORKER_URL` trong `docs/demo.js`.
   Kiểm tra CORS chỉ cho phép `https://huyle2904.github.io`.
4. Review, merge `wip/live-ai-demo` vào `main`, bật GitHub Pages, mở link public kiểm tra, xem CI badge có xanh không.
5. Chạy n8n thật. Các lựa chọn: n8n Cloud (dùng thử 14 ngày), tự host bằng Docker (máy mới hoặc VPS), hoặc `npx n8n` với Node 22.
   Import `workflows/brief2quote-main.json` và `workflows/brief2quote-error-handler.json`.
   Sửa generator `scripts/build-workflows.mjs` (không chỉ sửa JSON đầu ra), chuyển model sang Gemini 2.5 Flash Lite.
   Chạy `npm run eval:live` vào webhook `POST /brief2quote-eval` với `dry_run=true`.
   Lưu kết quả LLM thật vào `evals/live-results/`.
6. Nối Google Workspace theo `docs/setup-guide.md`, chạy 1 luồng hoàn chỉnh: Drive → AI → Gmail duyệt → Docs → Sheets.
7. Viết lại `docs/demo-script-90s.md` theo UI mới, rồi quay video (Loom hoặc YouTube unlisted).
8. Cập nhật CV và email ứng tuyển (mục 6), chạy lại `python build_cv_pdf.py`, mở thử tất cả link trong PDF.

## 5. Rủi ro cần nhớ

- README và CV đang mô tả workflow n8n như đã chạy end-to-end. Nếu không làm bước 5 và 6 trước khi gửi CV thì phải sửa lại câu chữ cho đúng.
- Bảng "Verified Eval Scorecard" trong README là kết quả từ extraction viết tay. Sau khi chạy LLM thật, tổng tiền có thể khác. Cập nhật bảng theo kết quả thật, không chỉnh để khớp.
- Không commit `.env`, `worker/.dev.vars`, hay bất kỳ key nào. `npm run validate` có kiểm tra secret, nhưng vẫn nên tự xem `git diff` trước khi push.

## 6. File nằm ngoài repo (trên máy cũ, `D:\temp\`)

Các file này KHÔNG được push vì chứa thông tin cá nhân (số điện thoại, email) và repo này là public:

- `build_cv_pdf.py`: sinh CV PDF. Sửa phần `CV_DATA` rồi chạy lại.
- `Le-Nhat-Huy-CV-Square-v2.pdf`: CV hiện tại.
- `square-application-kit.md`: email gửi HR, lời nhắn khi Apply trên VietnamWorks, checklist trước khi gửi.
- `brief2quote-n8n-spec.md`: spec gốc của dự án.

Chép các file này sang máy mới qua kênh riêng tư (USB, cloud drive cá nhân, hoặc một repo private).
