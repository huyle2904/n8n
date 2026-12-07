# Brief2Quote — User Guide for Account, Production & Finance Teams

> **Who is this guide for?** Account Executives, Account Managers, Production Coordinators, and Finance reviewers. **No coding or technical knowledge is required.**

---

## English Quick Start (3 Simple Steps)

### Step 1: Drop a Client Brief into Google Drive
1. Open the shared Google Drive folder **`Brief2Quote_Inbox`**.
2. Upload the client brief (supported formats: **PDF**, **TXT**, or **Google Doc** — in English or Vietnamese).
3. Wait **~1–2 minutes** while Brief2Quote reads the brief, checks our official Rate Card, and prepares a draft quotation.

### Step 2: Check Your Email (Two Possible Outcomes)
* **Outcome A — Brief is missing key details (`[Clarification Needed]`):**
  * You receive an email listing exactly which required details are missing (e.g., confirmed event date, city/venue, or finalized deliverables) along with ready-to-send clarifying questions for the client.
  * Once the client replies, upload the updated brief to `Brief2Quote_Inbox`.
* **Outcome B — Brief is complete (`[HITL Approval Required]`):**
  * The designated Approver receives a formatted cost breakdown email showing every matched Rate Card item, agency fee (10%), contingency (5%), VAT (8%), and any automatic alert banners:
    * **Blue (`RUSH TURNAROUND`):** Lead time is under 7 days → `+15%` rush surcharge automatically applied.
    * **Orange (`MANUAL PRICING REQUIRED`):** Brief includes a custom item not in our standard Rate Card (marked `CUSTOM_TBD`) — Finance/Production should attach a vendor quote before client release.
    * **Yellow (`BUDGET WARNING`):** True Rate Card cost exceeds the client's stated budget ceiling (exact VND overage shown).
    * **Purple (`DIRECTOR APPROVAL REQUIRED`):** Estimated total is `>= 200,000,000 VND`.
    * **Red (`SECURITY ALERT`):** Suspicious override text was detected inside the brief and automatically blocked; official rates were preserved.
  * Click **Approve & Publish Quotation** or **Request Revision** directly inside the email.

### Step 3: Open the Approved Quotation & Track KPIs
* Clicking **Approve** automatically creates an editable Google Doc inside **`Brief2Quote_Approved`** and emails the link to the Account team.
* Every brief is automatically logged to the **`OpsTracker`** Google Sheet (client, status, estimated VND, flags, and turnaround time) for weekly management reporting.

---

## Hướng dẫn nhanh bằng Tiếng Việt (Dành cho team Account / Production / Finance)

1. **Bước 1 — Tải Brief lên Google Drive:** Thả file Client Brief của khách hàng (PDF, TXT hoặc Google Doc — Tiếng Việt hay Tiếng Anh đều được) vào thư mục **`Brief2Quote_Inbox`**.
2. **Bước 2 — Duyệt nháp báo giá qua Gmail (Con người luôn kiểm soát đầu ra):**
   * Nếu brief thiếu thông tin bắt buộc (ngày tổ chức, địa điểm, hạng mục...), hệ thống tự gửi email liệt kê **các câu hỏi cần xác nhận lại với khách hàng**.
   * Nếu brief đủ thông tin, quản lý duyệt báo giá sẽ nhận email bảng dự toán chi tiết tính theo **Rate Card chuẩn** (tự động tính phí gấp +15% nếu dưới 7 ngày, phí quản lý 10%, dự phòng 5%, VAT 8% và gắn cảnh báo nếu vượt ngân sách hoặc có hạng mục `CUSTOM_TBD` cần báo giá riêng).
   * Bấm trực tiếp nút **Approve & Publish Quotation** (Duyệt) hoặc **Request Revision** (Yêu cầu chỉnh sửa) ngay trong Gmail.
3. **Bước 3 — Nhận file Google Docs & Theo dõi tiến độ:**
   * Sau khi duyệt, hệ thống tự xuất bản báo giá Google Docs trong thư mục **`Brief2Quote_Approved`**, gửi link về cho team Account và tự động cập nhật báo cáo KPI vào Google Sheet **`OpsTracker`**.

---

## Confidentiality & Safety Reminders
* Only upload client briefs into the approved internal `Brief2Quote_Inbox` folder (restricted to authorized agency accounts).
* AI **never** emails clients directly — every external quotation must be reviewed and approved by an authorized team member first.
* If a workflow fails, the AI Ops admin is automatically alerted and the failure is logged in `OpsTracker` with status `ERROR`.
