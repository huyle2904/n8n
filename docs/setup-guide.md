# Admin & Deployment Setup Guide

Follow this 15-minute checklist to deploy `Brief2Quote` locally (or on an internal agency server) with live Google Workspace + Gmail Human-in-the-Loop approvals.

---

## 1. Prerequisites
* **Docker Desktop** (or Docker Engine + Compose v2)
* **Node.js 20+** (for running local tests & evals)
* An **Anthropic API key** (or **Google Gemini API key**)
* A **Google Workspace / Gmail account** with access to Google Cloud Console

---

## 2. Configure Google Cloud OAuth2 (5 minutes)
1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a project (e.g., `brief2quote-agency`).
2. Enable these 4 APIs under **APIs & Services → Library**:
   * **Google Drive API**
   * **Google Sheets API**
   * **Google Docs API**
   * **Gmail API**
3. Under **OAuth consent screen**, choose **External** (or **Internal** for Google Workspace orgs) and add your test Gmail address as a Test User.
4. Under **Credentials → Create Credentials → OAuth client ID → Web application**:
   * Authorized redirect URI: `http://localhost:5678/rest/oauth2-credential/callback`
   * *(If using a public tunnel/domain for production HITL, also add `https://<your-tunnel-domain>/rest/oauth2-credential/callback`.)*
5. Copy your **Client ID** and **Client Secret**.

---

## 3. Prepare Google Workspace Assets (3 minutes)
1. In **Google Drive**, create two folders:
   * `Brief2Quote_Inbox` → copy its Folder ID from the URL (`.../folders/<ID>`).
   * `Brief2Quote_Approved` → copy its Folder ID.
2. In **Google Sheets**:
   * Create a sheet named **`Brief2Quote Rate Card`** and import `data/rate-card.csv` → copy its Spreadsheet ID.
   * Create a sheet named **`Brief2Quote Ops Tracker`**, rename the first tab to **`OpsTracker`**, and import `data/ops-tracker-headers.csv` as Row 1 → copy its Spreadsheet ID.

---

## 4. Launch Self-Hosted n8n (2 minutes)
```bash
cp .env.example .env
# Edit .env with your Folder IDs, Sheet IDs, Approver Email, and random N8N_ENCRYPTION_KEY
docker compose up -d
```

### Enable Public HTTPS Callback for Gmail HITL Approval Buttons
Gmail's **Send and Wait for Approval** buttons call back into n8n's webhook URL. For local testing without deploying to a VPS, spin up the bundled Cloudflare quick tunnel:
```bash
docker compose --profile tunnel up -d
docker logs brief2quote-tunnel 2>&1 | grep trycloudflare.com
```
Copy the printed `https://xxxx.trycloudflare.com/` URL into `N8N_WEBHOOK_URL` in `.env`, then restart n8n:
```bash
docker compose up -d n8n
```

---

## 5. Import Workflows & Connect Credentials (5 minutes)
1. Open `http://localhost:5678` and create your local n8n owner account.
2. Create 4 credentials under **Credentials**:
   * **Anthropic API** (paste `ANTHROPIC_API_KEY`) — *to switch to Google Gemini instead, replace the `Anthropic Claude Chat Model` sub-node with `@n8n/n8n-nodes-langchain.lmChatGoogleGemini` (`models/gemini-2.5-flash`)*.
   * **Google Drive OAuth2**
   * **Google Sheets OAuth2**
   * **Gmail OAuth2**
3. Import both workflow files via **Workflows → Import from File**:
   * `workflows/brief2quote-main.json`
   * `workflows/brief2quote-error-handler.json`
4. Open **`Brief2Quote — Agency Brief-to-Quotation AI Workflow`**, bind your 4 credentials to the highlighted nodes, open **Workflow Settings → Error Workflow**, select **`Brief2Quote — Error Monitoring & Ops Alerting`**, and click **Save & Active**.

---

## 6. Verify Live End-to-End Execution
1. Run the automated 6-scenario live eval suite against your running n8n Webhook (`dry_run: true` — safe, sends zero emails):
   ```bash
   npm run eval:live
   ```
2. Run a real **Production Smoke Test**: upload `data/sample-briefs/01_complete_brand_activation.txt` (or a PDF copy) into `Brief2Quote_Inbox` on Google Drive → inspect the Gmail approval preview → click **Approve & Publish Quotation** → verify the formatted Google Doc in `Brief2Quote_Approved` and new KPI row in `OpsTracker`.

---

## 7. Updating Pricing Logic or Rate Card
Never hand-edit JS strings inside `workflows/brief2quote-main.json`. Always update the source files (`data/rate-card.csv`, `data/agency-sop.json`, `src/pricing-engine.js`, or `src/quotation-renderer.js`), then run:
```bash
npm run build:workflows
npm run check
```
This keeps `src/`, `data/`, and `workflows/*.json` 100% synchronized and CI-verified.
