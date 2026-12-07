# 90-Second Demo Video Script (Loom / YouTube Unlisted)

> **Goal:** Show a Hiring Manager / Digital Officer in **90 seconds flat** that you understand agency operations, n8n, Google Workspace, AI guardrails, and non-technical UX.

---

### Setup Before Recording
Have 4 browser tabs open side-by-side:
1. **Tab 1:** Google Drive (`Brief2Quote_Inbox` & `Brief2Quote_Approved`)
2. **Tab 2:** n8n Canvas (`Brief2Quote — Agency Brief-to-Quotation AI Workflow`, zoomed cleanly so all 4 colored sticky-note zones are visible)
3. **Tab 3:** Gmail Inbox (Approver account)
4. **Tab 4:** Google Sheets (`OpsTracker` tab) + Terminal showing `npm run check` passing (`15/15 unit tests`, `6/6 evals`)

---

### Timestamped Script

* **0:00 – 0:15 | Hook & Business Problem (Tab 1 — Google Drive)**
  > *"Hi, I'm Huy. In a Marcom or event agency, turning messy client briefs into accurate rate-card quotations takes hours and risks pricing errors. Here is **Brief2Quote**, an n8n + Google Workspace AI workflow I built to automate that safely. Watch what happens when an Account Executive drops a client brief PDF into Google Drive."*  
  *(Drag-and-drop `01_complete_brand_activation.pdf` or `03_rush_production_tvc.pdf` into `Brief2Quote_Inbox`.)*

* **0:15 – 0:40 | Architecture & Guardrails (Tab 2 — n8n Canvas)**
  > *"n8n picks up the brief, wraps untrusted text in XML delimiters against prompt injection, and passes it to an AI Agent with two tools: our agency Rate Card and SOP. Crucially, the LLM **never computes money** — it only maps deliverables to canonical Rate Card IDs and flags missing info or custom TBD items. A deterministic JavaScript pricing node looks up authoritative rates and calculates rush fees, management fees, contingency, and VAT with zero arithmetic error."*

* **0:40 – 1:05 | Human-in-the-Loop Approval & Output (Tab 3 → Tab 1)**
  > *"No quote ever goes out unreviewed. The workflow pauses at Gmail Send & Wait for Approval, showing the approver an itemized VND breakdown plus automatic alert banners for rush fees, over-budget caps, or custom TBD items. I click **Approve & Publish Quotation**..."*  
  *(Click Approve → switch to `Brief2Quote_Approved` and open the newly generated Google Doc quotation.)*  
  > *"...and within seconds, a clean editable Google Doc quotation lands in the Approved folder and the Account team is notified."*

* **1:05 – 1:30 | Ops KPI Tracking & Automated Evals (Tab 4 — Sheets + Terminal)**
  > *"Every run logs turnaround time, status, flags, and total value to a Google Sheets Ops Tracker for management reporting. And to prove reliability, I built 15 unit tests and a 6-scenario eval suite covering Vietnamese Gala Dinners, incomplete briefs, rush jobs, over-budget warnings, and prompt-injection attacks — all passing in CI. Thanks for watching!"*
