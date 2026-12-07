/**
 * Generates deterministic, import-ready n8n workflow JSON files from single-source-of-truth
 * modules in `src/` and datasets in `data/`.
 *
 * Run: npm run build:workflows
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRateCardCsv } from '../src/csv-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function stripEsmExports(sourceCode) {
  return sourceCode
    .replace(/^export\s+function\s+/gm, 'function ')
    .replace(/^export\s+const\s+/gm, 'const ')
    .replace(/^export\s+default\s+/gm, '');
}

export function generateWorkflows() {
  const rateCardCsv = fs.readFileSync(path.join(ROOT, 'data/rate-card.csv'), 'utf8');
  const rateCard = parseRateCardCsv(rateCardCsv);
  const sop = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/agency-sop.json'), 'utf8'));
  const systemPrompt = fs.readFileSync(path.join(ROOT, 'src/prompts/system-prompt.md'), 'utf8').trim();
  const briefSchema = fs.readFileSync(path.join(ROOT, 'src/prompts/brief-schema.json'), 'utf8').trim();
  const pricingSource = stripEsmExports(fs.readFileSync(path.join(ROOT, 'src/pricing-engine.js'), 'utf8'));
  const rendererSource = stripEsmExports(fs.readFileSync(path.join(ROOT, 'src/quotation-renderer.js'), 'utf8'));

  // Public catalog view exposed to the LLM lookup tool (omits unit_price_vnd so LLM never tries to do math)
  const rateCardToolCatalog = rateCard.map(({ rate_card_id, category, item_name, unit, description, keywords }) => ({
    rate_card_id,
    category,
    item_name,
    unit,
    description,
    keywords,
  }));

  const lookupRateCardToolJs = `// Authoritative agency Rate Card lookup tool (read-only; pricing computed deterministically downstream)
const CATALOG = ${JSON.stringify(rateCardToolCatalog)};
const q = String(typeof query === 'string' ? query : JSON.stringify(query || '')).toLowerCase().trim();
if (!q || q === 'all' || q === '*') {
  return JSON.stringify({ count: CATALOG.length, items: CATALOG.map(({ keywords, ...rest }) => rest) });
}
const terms = q.split(/[\\s,;/]+/).filter((t) => t.length >= 2);
const scored = CATALOG.map((item) => {
  const hay = [item.rate_card_id, item.category, item.item_name, item.description, item.keywords].join(' ').toLowerCase();
  let score = 0;
  for (const t of terms) {
    if (hay.includes(t)) score += 1;
  }
  return { item, score };
}).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);

const results = (scored.length > 0 ? scored.slice(0, 12).map((x) => x.item) : CATALOG).map(({ keywords, ...rest }) => rest);
return JSON.stringify({ query: q, matches_found: scored.length, items: results });`;

  const lookupSopToolJs = `// Authoritative agency SOP lookup tool
const SOP = ${JSON.stringify(sop)};
return JSON.stringify(SOP);`;

  const normalizeFenceJs = `// Normalize incoming payload from either Google Drive Trigger or Eval Webhook Trigger
const item = $input.first().json || {};
const body = item.body && typeof item.body === 'object' ? item.body : item;
const rawText = String(body.brief_text || body.text || item.text || item.data || '').trim();
const fileName = String(body.file_name || item.name || 'webhook-brief.txt');
const dryRun = Boolean(body.dry_run === true || body.dry_run === 'true');
const now = new Date();
const briefId = String(body.brief_id || ('BRF-' + now.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)));
const sanitized = rawText.replace(/<\\/?untrusted_client_brief>/gi, '[STRIPPED_TAG]');
const fencedBrief = '<untrusted_client_brief>\\n' + sanitized + '\\n</untrusted_client_brief>';

return [{
  json: {
    brief_id: briefId,
    file_name: fileName,
    received_at: now.toISOString(),
    start_ms: Date.now(),
    dry_run: dryRun,
    raw_brief_text: rawText,
    fenced_brief: fencedBrief,
  }
}];`;

  const pricingAndRenderNodeJs = `// Synced automatically from src/pricing-engine.js & src/quotation-renderer.js via scripts/build-workflows.mjs
const AUTHORITATIVE_RATE_CARD = ${JSON.stringify(rateCard)};
const AUTHORITATIVE_SOP = ${JSON.stringify(sop)};

${pricingSource}

${rendererSource}

const agentOutput = $input.first().json || {};
const ctx = $('Normalize & Fence Brief').first().json || {};

let extracted = agentOutput.output || agentOutput;
if (typeof extracted === 'string') {
  extracted = JSON.parse(extracted);
}

const priced = evaluateBriefAndPrice({
  extracted,
  rateCard: AUTHORITATIVE_RATE_CARD,
  sop: AUTHORITATIVE_SOP,
  rawBriefText: ctx.raw_brief_text || '',
  briefId: ctx.brief_id || 'BRF-UNKNOWN',
  receivedAt: ctx.received_at || new Date().toISOString(),
});

const quotationHtml = renderQuotationHtml(priced);
const clarificationHtml = renderClarificationEmailHtml(priced);
const turnaroundSeconds = ctx.start_ms ? Math.max(0, Math.round((Date.now() - Number(ctx.start_ms)) / 1000)) : 0;

return [{
  json: {
    ...priced,
    dry_run: Boolean(ctx.dry_run),
    file_name: ctx.file_name || 'brief.txt',
    start_ms: ctx.start_ms || Date.now(),
    turnaround_seconds: turnaroundSeconds,
    quotation_html: quotationHtml,
    clarification_html: clarificationHtml,
  }
}];`;

  const mainWorkflow = {
    name: 'Brief2Quote — Agency Brief-to-Quotation AI Workflow',
    nodes: [
      // Visual canvas sticky notes
      {
        parameters: {
          content: '## 1. Intake & Text Extraction\nWatches **Brief2Quote_Inbox** on Google Drive (PDF/DOCX/TXT/GDoc) or accepts **POST /webhook/brief2quote-eval** for automated evals (`dry_run: true`).',
          height: 440,
          width: 780,
          color: 5,
        },
        id: 'note-01-intake',
        name: 'Sticky Note — Intake',
        type: 'n8n-nodes-base.stickyNote',
        typeVersion: 1,
        position: [-40, 60],
      },
      {
        parameters: {
          content: '## 2. AI Scoping Agent (Tool Calling + Schema)\nUses **Claude / Gemini** + `lookup_rate_card` + `lookup_agency_sop` + **Structured Output Parser**. Brief is XML-fenced; LLM never computes money.',
          height: 500,
          width: 580,
          color: 6,
        },
        id: 'note-02-agent',
        name: 'Sticky Note — AI Agent',
        type: 'n8n-nodes-base.stickyNote',
        typeVersion: 1,
        position: [780, 60],
      },
      {
        parameters: {
          content: '## 3. Deterministic Pricing & Guardrails\nPure JS Code Node synced from `src/pricing-engine.js`: authoritative Rate Card lookup, Rush (+15%), Agency (+10%), Contingency (+5%), VAT (+8%), prompt-injection check & safe HTML rendering.',
          height: 440,
          width: 440,
          color: 4,
        },
        id: 'note-03-pricing',
        name: 'Sticky Note — Pricing Engine',
        type: 'n8n-nodes-base.stickyNote',
        typeVersion: 1,
        position: [1400, 60],
      },
      {
        parameters: {
          content: '## 4. Human-in-the-Loop Approval & Publishing\nIncomplete briefs route to Clarification email. Complete briefs pause at **Gmail Send & Wait Approval** before generating a Google Doc quotation and logging KPIs to Google Sheets.',
          height: 620,
          width: 980,
          color: 3,
        },
        id: 'note-04-hitl',
        name: 'Sticky Note — HITL & Ops Tracker',
        type: 'n8n-nodes-base.stickyNote',
        typeVersion: 1,
        position: [1880, 0],
      },

      // Stage 1: Triggers & Extraction
      {
        parameters: {
          pollTimes: { item: [{ mode: 'everyMinute' }] },
          triggerOn: 'specificFolder',
          folderToWatch: {
            __rl: true,
            mode: 'id',
            value: '={{ $env.GDRIVE_INBOX_FOLDER_ID }}',
          },
          event: 'fileCreated',
          options: {},
        },
        id: 'node-gdrive-trigger',
        name: 'Google Drive Inbox Trigger',
        type: 'n8n-nodes-base.googleDriveTrigger',
        typeVersion: 1,
        position: [0, 180],
        credentials: {
          googleDriveOAuth2Api: {
            id: 'REPLACE_WITH_GDRIVE_CREDENTIAL_ID',
            name: 'Google Drive OAuth2',
          },
        },
      },
      {
        parameters: {
          operation: 'download',
          fileId: {
            __rl: true,
            mode: 'id',
            value: '={{ $json.id }}',
          },
          options: {
            googleFileConversion: {
              conversion: {
                docsToFormat: 'text/plain',
              },
            },
          },
        },
        id: 'node-gdrive-download',
        name: 'Download Brief File',
        type: 'n8n-nodes-base.googleDrive',
        typeVersion: 3,
        position: [200, 180],
        credentials: {
          googleDriveOAuth2Api: {
            id: 'REPLACE_WITH_GDRIVE_CREDENTIAL_ID',
            name: 'Google Drive OAuth2',
          },
        },
      },
      {
        parameters: {
          conditions: {
            options: { caseSensitive: false, leftValue: '', typeValidation: 'loose' },
            conditions: [
              {
                id: 'cond-is-pdf',
                leftValue: '={{ $json.mimeType || $binary?.data?.mimeType || "" }}',
                rightValue: 'pdf',
                operator: { type: 'string', operation: 'contains' },
              },
            ],
            combinator: 'and',
          },
          options: {},
        },
        id: 'node-if-pdf',
        name: 'Is PDF File?',
        type: 'n8n-nodes-base.if',
        typeVersion: 2.2,
        position: [380, 180],
      },
      {
        parameters: {
          operation: 'pdf',
          binaryPropertyName: 'data',
          options: {},
        },
        id: 'node-extract-pdf',
        name: 'Extract PDF Text',
        type: 'n8n-nodes-base.extractFromFile',
        typeVersion: 1,
        position: [560, 120],
      },
      {
        parameters: {
          operation: 'text',
          binaryPropertyName: 'data',
          destinationKey: 'text',
          options: {},
        },
        id: 'node-extract-text',
        name: 'Extract Plain Text',
        type: 'n8n-nodes-base.extractFromFile',
        typeVersion: 1,
        position: [560, 260],
      },
      {
        parameters: {
          httpMethod: 'POST',
          path: 'brief2quote-eval',
          responseMode: 'responseNode',
          options: {},
        },
        id: 'node-webhook-eval',
        name: 'Webhook Eval Trigger',
        type: 'n8n-nodes-base.webhook',
        typeVersion: 2,
        webhookId: 'brief2quote-eval-webhook',
        position: [380, 380],
      },
      {
        parameters: {
          jsCode: normalizeFenceJs,
        },
        id: 'node-normalize-fence',
        name: 'Normalize & Fence Brief',
        type: 'n8n-nodes-base.code',
        typeVersion: 2,
        position: [820, 220],
      },

      // Stage 2: AI Scoping Agent + Sub-nodes
      {
        parameters: {
          promptType: 'define',
          text: '={{ $json.fenced_brief }}',
          hasOutputParser: true,
          options: {
            systemMessage: systemPrompt,
            maxIterations: 8,
          },
        },
        id: 'node-ai-agent',
        name: 'Brief Scoping AI Agent',
        type: '@n8n/n8n-nodes-langchain.agent',
        typeVersion: 1.8,
        position: [1060, 220],
      },
      {
        parameters: {
          model: {
            __rl: true,
            mode: 'id',
            value: 'claude-sonnet-4-5',
          },
          options: {
            temperature: 0.1,
            maxTokens: 4096,
          },
        },
        id: 'node-anthropic-model',
        name: 'Anthropic Claude Chat Model',
        type: '@n8n/n8n-nodes-langchain.lmChatAnthropic',
        typeVersion: 1.3,
        position: [860, 440],
        credentials: {
          anthropicApi: {
            id: 'REPLACE_WITH_ANTHROPIC_CREDENTIAL_ID',
            name: 'Anthropic API',
          },
        },
      },
      {
        parameters: {
          name: 'lookup_rate_card',
          description: 'Search the authoritative agency Rate Card catalog by keywords or category (EVENT, ACTIVATION, PRODUCTION, DIGITAL, CREATIVE, or "all"). Returns canonical rate_card_id, item_name, unit, and description. Always use returned rate_card_id values.',
          jsCode: lookupRateCardToolJs,
        },
        id: 'node-tool-rate-card',
        name: 'Tool: lookup_rate_card',
        type: '@n8n/n8n-nodes-langchain.toolCode',
        typeVersion: 1.3,
        position: [1020, 440],
      },
      {
        parameters: {
          name: 'lookup_agency_sop',
          description: 'Retrieve the official agency Standard Operating Procedures (SOP): mandatory brief fields, rush threshold rules, scoping guidelines, and confidentiality policy.',
          jsCode: lookupSopToolJs,
        },
        id: 'node-tool-sop',
        name: 'Tool: lookup_agency_sop',
        type: '@n8n/n8n-nodes-langchain.toolCode',
        typeVersion: 1.3,
        position: [1160, 440],
      },
      {
        parameters: {
          schemaType: 'manual',
          inputSchema: briefSchema,
        },
        id: 'node-output-parser',
        name: 'Structured Output Parser',
        type: '@n8n/n8n-nodes-langchain.outputParserStructured',
        typeVersion: 1.3,
        position: [1300, 440],
      },

      // Stage 3: Deterministic Pricing & Guardrails
      {
        parameters: {
          jsCode: pricingAndRenderNodeJs,
        },
        id: 'node-pricing-engine',
        name: 'Deterministic Pricing & Guardrails',
        type: 'n8n-nodes-base.code',
        typeVersion: 2,
        position: [1460, 220],
      },
      {
        parameters: {
          conditions: {
            options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
            conditions: [
              {
                id: 'cond-dry-run',
                leftValue: '={{ $json.dry_run }}',
                rightValue: true,
                operator: { type: 'boolean', operation: 'true', singleValue: true },
              },
            ],
            combinator: 'and',
          },
          options: {},
        },
        id: 'node-if-dry-run',
        name: 'Is Dry-Run Eval?',
        type: 'n8n-nodes-base.if',
        typeVersion: 2.2,
        position: [1680, 220],
      },
      {
        parameters: {
          respondWith: 'json',
          responseBody: '={{ $json }}',
          options: { responseCode: 200 },
        },
        id: 'node-respond-eval',
        name: 'Respond to Eval Webhook',
        type: 'n8n-nodes-base.respondToWebhook',
        typeVersion: 1.1,
        position: [1920, 80],
      },

      // Stage 4 & 5: Completeness Gate, HITL Approval, Publishing & Ops Tracker
      {
        parameters: {
          conditions: {
            options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
            conditions: [
              {
                id: 'cond-brief-complete',
                leftValue: '={{ $json.route }}',
                rightValue: 'READY_FOR_APPROVAL',
                operator: { type: 'string', operation: 'equals' },
              },
            ],
            combinator: 'and',
          },
          options: {},
        },
        id: 'node-if-complete',
        name: 'Brief Complete?',
        type: 'n8n-nodes-base.if',
        typeVersion: 2.2,
        position: [1920, 280],
      },
      // Incomplete branch
      {
        parameters: {
          sendTo: '={{ $env.ACCOUNT_NOTIFY_EMAIL }}',
          subject: '=[Clarification Needed] {{ $json.client_name }} — {{ $json.project_title }} ({{ $json.brief_id }})',
          emailType: 'html',
          message: '={{ $json.clarification_html }}',
          options: {},
        },
        id: 'node-gmail-clarify',
        name: 'Send Clarification Email',
        type: 'n8n-nodes-base.gmail',
        typeVersion: 2.1,
        position: [2160, 460],
        credentials: {
          gmailOAuth2: {
            id: 'REPLACE_WITH_GMAIL_CREDENTIAL_ID',
            name: 'Gmail OAuth2',
          },
        },
      },
      {
        parameters: {
          operation: 'append',
          documentId: { __rl: true, mode: 'id', value: '={{ $env.GSHEET_OPS_TRACKER_ID }}' },
          sheetName: { __rl: true, mode: 'name', value: 'OpsTracker' },
          columns: {
            mappingMode: 'defineBelow',
            value: {
              brief_id: '={{ $("Deterministic Pricing & Guardrails").first().json.brief_id }}',
              received_at: '={{ $("Deterministic Pricing & Guardrails").first().json.received_at }}',
              client_name: '={{ $("Deterministic Pricing & Guardrails").first().json.client_name }}',
              project_title: '={{ $("Deterministic Pricing & Guardrails").first().json.project_title }}',
              language: '={{ $("Deterministic Pricing & Guardrails").first().json.language_detected }}',
              route_status: 'NEEDS_CLARIFICATION',
              missing_fields_count: '={{ $("Deterministic Pricing & Guardrails").first().json.missing_fields.length }}',
              tbd_items_count: '={{ $("Deterministic Pricing & Guardrails").first().json.tbd_items_count }}',
              is_rush: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.is_rush }}',
              client_budget_vnd: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.client_budget_vnd ?? "" }}',
              grand_total_vnd: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.grand_total_vnd }}',
              budget_variance_vnd: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.budget_variance_vnd ?? "" }}',
              flags: '={{ $("Deterministic Pricing & Guardrails").first().json.flags.join(", ") }}',
              reviewer_decision: 'PENDING_CLIENT_INFO',
              reviewer_notes: '',
              turnaround_seconds: '={{ $("Deterministic Pricing & Guardrails").first().json.turnaround_seconds }}',
              quotation_doc_url: '',
            },
          },
          options: {},
        },
        id: 'node-sheets-log-clarify',
        name: 'Log Clarification to Ops Tracker',
        type: 'n8n-nodes-base.googleSheets',
        typeVersion: 4.5,
        position: [2400, 460],
        credentials: {
          googleSheetsOAuth2Api: {
            id: 'REPLACE_WITH_GSHEETS_CREDENTIAL_ID',
            name: 'Google Sheets OAuth2',
          },
        },
      },

      // Complete branch -> Gmail HITL Send & Wait
      {
        parameters: {
          operation: 'sendAndWait',
          sendTo: '={{ $env.APPROVER_EMAIL }}',
          subject: '=[HITL Approval Required] {{ $json.client_name }} — {{ $json.project_title }} ({{ $json.pricing.grand_total_vnd.toLocaleString("en-US") }} VND)',
          message: '={{ $json.quotation_html }}',
          approvalOptions: {
            values: {
              approvalType: 'double',
              approveLabel: 'Approve & Publish Quotation',
              disapproveLabel: 'Request Revision',
            },
          },
          options: {},
        },
        id: 'node-gmail-hitl',
        name: 'Gmail HITL Approval',
        type: 'n8n-nodes-base.gmail',
        typeVersion: 2.1,
        webhookId: 'brief2quote-hitl-approval-webhook',
        position: [2160, 200],
        credentials: {
          gmailOAuth2: {
            id: 'REPLACE_WITH_GMAIL_CREDENTIAL_ID',
            name: 'Gmail OAuth2',
          },
        },
      },
      {
        parameters: {
          conditions: {
            options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
            conditions: [
              {
                id: 'cond-approved',
                leftValue: '={{ $json.data?.approved === true || $json.approved === true }}',
                rightValue: true,
                operator: { type: 'boolean', operation: 'true', singleValue: true },
              },
            ],
            combinator: 'and',
          },
          options: {},
        },
        id: 'node-if-approved',
        name: 'Approved by Human?',
        type: 'n8n-nodes-base.if',
        typeVersion: 2.2,
        position: [2360, 200],
      },
      {
        parameters: {
          operation: 'createFromText',
          content: '={{ $("Deterministic Pricing & Guardrails").first().json.quotation_html }}',
          name: '={{ "Quotation_" + $("Deterministic Pricing & Guardrails").first().json.brief_id + "_" + $("Deterministic Pricing & Guardrails").first().json.client_name + ".html" }}',
          driveId: { __rl: true, mode: 'list', value: 'My Drive' },
          folderId: { __rl: true, mode: 'id', value: '={{ $env.GDRIVE_APPROVED_FOLDER_ID }}' },
          options: {
            convertToGoogleDocument: true,
          },
        },
        id: 'node-gdrive-publish',
        name: 'Publish Quotation Google Doc',
        type: 'n8n-nodes-base.googleDrive',
        typeVersion: 3,
        position: [2580, 100],
        credentials: {
          googleDriveOAuth2Api: {
            id: 'REPLACE_WITH_GDRIVE_CREDENTIAL_ID',
            name: 'Google Drive OAuth2',
          },
        },
      },
      {
        parameters: {
          sendTo: '={{ $env.ACCOUNT_NOTIFY_EMAIL }}',
          subject: '=[Approved Quotation Ready] {{ $("Deterministic Pricing & Guardrails").first().json.client_name }} — {{ $("Deterministic Pricing & Guardrails").first().json.project_title }}',
          emailType: 'html',
          message: '=<p>The draft quotation for <strong>{{ $("Deterministic Pricing & Guardrails").first().json.project_title }}</strong> ({{ $("Deterministic Pricing & Guardrails").first().json.brief_id }}) has been <strong>APPROVED</strong>.</p><p><strong>Estimated Total:</strong> {{ $("Deterministic Pricing & Guardrails").first().json.pricing.grand_total_vnd.toLocaleString("en-US") }} VND</p><p><strong>Google Doc Link:</strong> <a href="{{ $json.webViewLink || ("https://docs.google.com/document/d/" + $json.id) }}">Open Approved Quotation</a></p>',
          options: {},
        },
        id: 'node-gmail-approved',
        name: 'Notify Account Team (Approved)',
        type: 'n8n-nodes-base.gmail',
        typeVersion: 2.1,
        position: [2780, 100],
        credentials: {
          gmailOAuth2: {
            id: 'REPLACE_WITH_GMAIL_CREDENTIAL_ID',
            name: 'Gmail OAuth2',
          },
        },
      },
      {
        parameters: {
          operation: 'append',
          documentId: { __rl: true, mode: 'id', value: '={{ $env.GSHEET_OPS_TRACKER_ID }}' },
          sheetName: { __rl: true, mode: 'name', value: 'OpsTracker' },
          columns: {
            mappingMode: 'defineBelow',
            value: {
              brief_id: '={{ $("Deterministic Pricing & Guardrails").first().json.brief_id }}',
              received_at: '={{ $("Deterministic Pricing & Guardrails").first().json.received_at }}',
              client_name: '={{ $("Deterministic Pricing & Guardrails").first().json.client_name }}',
              project_title: '={{ $("Deterministic Pricing & Guardrails").first().json.project_title }}',
              language: '={{ $("Deterministic Pricing & Guardrails").first().json.language_detected }}',
              route_status: 'APPROVED',
              missing_fields_count: '={{ $("Deterministic Pricing & Guardrails").first().json.missing_fields.length }}',
              tbd_items_count: '={{ $("Deterministic Pricing & Guardrails").first().json.tbd_items_count }}',
              is_rush: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.is_rush }}',
              client_budget_vnd: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.client_budget_vnd ?? "" }}',
              grand_total_vnd: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.grand_total_vnd }}',
              budget_variance_vnd: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.budget_variance_vnd ?? "" }}',
              flags: '={{ $("Deterministic Pricing & Guardrails").first().json.flags.join(", ") }}',
              reviewer_decision: 'APPROVED',
              reviewer_notes: 'Approved via Gmail HITL',
              turnaround_seconds: '={{ Math.max(0, Math.round((Date.now() - Number($("Deterministic Pricing & Guardrails").first().json.start_ms)) / 1000)) }}',
              quotation_doc_url: '={{ $("Publish Quotation Google Doc").first().json.webViewLink || ("https://docs.google.com/document/d/" + $("Publish Quotation Google Doc").first().json.id) }}',
            },
          },
          options: {},
        },
        id: 'node-sheets-log-approved',
        name: 'Log Approved to Ops Tracker',
        type: 'n8n-nodes-base.googleSheets',
        typeVersion: 4.5,
        position: [2980, 100],
        credentials: {
          googleSheetsOAuth2Api: {
            id: 'REPLACE_WITH_GSHEETS_CREDENTIAL_ID',
            name: 'Google Sheets OAuth2',
          },
        },
      },
      {
        parameters: {
          sendTo: '={{ $env.ACCOUNT_NOTIFY_EMAIL }}',
          subject: '=[Revision Requested] {{ $("Deterministic Pricing & Guardrails").first().json.client_name }} — {{ $("Deterministic Pricing & Guardrails").first().json.project_title }}',
          emailType: 'html',
          message: '=<p>The approver requested revisions on draft quotation <strong>{{ $("Deterministic Pricing & Guardrails").first().json.brief_id }}</strong> ({{ $("Deterministic Pricing & Guardrails").first().json.project_title }}).</p><p><strong>Flags to check:</strong> {{ $("Deterministic Pricing & Guardrails").first().json.flags.join(", ") || "None" }}</p><p>Please review scope/custom TBD items and re-submit the updated brief to <strong>Brief2Quote_Inbox</strong>.</p>',
          options: {},
        },
        id: 'node-gmail-revision',
        name: 'Notify Account Team (Revision)',
        type: 'n8n-nodes-base.gmail',
        typeVersion: 2.1,
        position: [2580, 300],
        credentials: {
          gmailOAuth2: {
            id: 'REPLACE_WITH_GMAIL_CREDENTIAL_ID',
            name: 'Gmail OAuth2',
          },
        },
      },
      {
        parameters: {
          operation: 'append',
          documentId: { __rl: true, mode: 'id', value: '={{ $env.GSHEET_OPS_TRACKER_ID }}' },
          sheetName: { __rl: true, mode: 'name', value: 'OpsTracker' },
          columns: {
            mappingMode: 'defineBelow',
            value: {
              brief_id: '={{ $("Deterministic Pricing & Guardrails").first().json.brief_id }}',
              received_at: '={{ $("Deterministic Pricing & Guardrails").first().json.received_at }}',
              client_name: '={{ $("Deterministic Pricing & Guardrails").first().json.client_name }}',
              project_title: '={{ $("Deterministic Pricing & Guardrails").first().json.project_title }}',
              language: '={{ $("Deterministic Pricing & Guardrails").first().json.language_detected }}',
              route_status: 'REVISION_REQUESTED',
              missing_fields_count: '={{ $("Deterministic Pricing & Guardrails").first().json.missing_fields.length }}',
              tbd_items_count: '={{ $("Deterministic Pricing & Guardrails").first().json.tbd_items_count }}',
              is_rush: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.is_rush }}',
              client_budget_vnd: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.client_budget_vnd ?? "" }}',
              grand_total_vnd: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.grand_total_vnd }}',
              budget_variance_vnd: '={{ $("Deterministic Pricing & Guardrails").first().json.pricing.budget_variance_vnd ?? "" }}',
              flags: '={{ $("Deterministic Pricing & Guardrails").first().json.flags.join(", ") }}',
              reviewer_decision: 'REVISION_REQUESTED',
              reviewer_notes: 'Declined via Gmail HITL — needs scope/price revision',
              turnaround_seconds: '={{ Math.max(0, Math.round((Date.now() - Number($("Deterministic Pricing & Guardrails").first().json.start_ms)) / 1000)) }}',
              quotation_doc_url: '',
            },
          },
          options: {},
        },
        id: 'node-sheets-log-revision',
        name: 'Log Revision to Ops Tracker',
        type: 'n8n-nodes-base.googleSheets',
        typeVersion: 4.5,
        position: [2780, 300],
        credentials: {
          googleSheetsOAuth2Api: {
            id: 'REPLACE_WITH_GSHEETS_CREDENTIAL_ID',
            name: 'Google Sheets OAuth2',
          },
        },
      },
    ],
    connections: {
      'Google Drive Inbox Trigger': {
        main: [[{ node: 'Download Brief File', type: 'main', index: 0 }]],
      },
      'Download Brief File': {
        main: [[{ node: 'Is PDF File?', type: 'main', index: 0 }]],
      },
      'Is PDF File?': {
        main: [
          [{ node: 'Extract PDF Text', type: 'main', index: 0 }],
          [{ node: 'Extract Plain Text', type: 'main', index: 0 }],
        ],
      },
      'Extract PDF Text': {
        main: [[{ node: 'Normalize & Fence Brief', type: 'main', index: 0 }]],
      },
      'Extract Plain Text': {
        main: [[{ node: 'Normalize & Fence Brief', type: 'main', index: 0 }]],
      },
      'Webhook Eval Trigger': {
        main: [[{ node: 'Normalize & Fence Brief', type: 'main', index: 0 }]],
      },
      'Normalize & Fence Brief': {
        main: [[{ node: 'Brief Scoping AI Agent', type: 'main', index: 0 }]],
      },
      'Anthropic Claude Chat Model': {
        ai_languageModel: [[{ node: 'Brief Scoping AI Agent', type: 'ai_languageModel', index: 0 }]],
      },
      'Tool: lookup_rate_card': {
        ai_tool: [[{ node: 'Brief Scoping AI Agent', type: 'ai_tool', index: 0 }]],
      },
      'Tool: lookup_agency_sop': {
        ai_tool: [[{ node: 'Brief Scoping AI Agent', type: 'ai_tool', index: 0 }]],
      },
      'Structured Output Parser': {
        ai_outputParser: [[{ node: 'Brief Scoping AI Agent', type: 'ai_outputParser', index: 0 }]],
      },
      'Brief Scoping AI Agent': {
        main: [[{ node: 'Deterministic Pricing & Guardrails', type: 'main', index: 0 }]],
      },
      'Deterministic Pricing & Guardrails': {
        main: [[{ node: 'Is Dry-Run Eval?', type: 'main', index: 0 }]],
      },
      'Is Dry-Run Eval?': {
        main: [
          [{ node: 'Respond to Eval Webhook', type: 'main', index: 0 }],
          [{ node: 'Brief Complete?', type: 'main', index: 0 }],
        ],
      },
      'Brief Complete?': {
        main: [
          [{ node: 'Gmail HITL Approval', type: 'main', index: 0 }],
          [{ node: 'Send Clarification Email', type: 'main', index: 0 }],
        ],
      },
      'Send Clarification Email': {
        main: [[{ node: 'Log Clarification to Ops Tracker', type: 'main', index: 0 }]],
      },
      'Gmail HITL Approval': {
        main: [[{ node: 'Approved by Human?', type: 'main', index: 0 }]],
      },
      'Approved by Human?': {
        main: [
          [{ node: 'Publish Quotation Google Doc', type: 'main', index: 0 }],
          [{ node: 'Notify Account Team (Revision)', type: 'main', index: 0 }],
        ],
      },
      'Publish Quotation Google Doc': {
        main: [[{ node: 'Notify Account Team (Approved)', type: 'main', index: 0 }]],
      },
      'Notify Account Team (Approved)': {
        main: [[{ node: 'Log Approved to Ops Tracker', type: 'main', index: 0 }]],
      },
      'Notify Account Team (Revision)': {
        main: [[{ node: 'Log Revision to Ops Tracker', type: 'main', index: 0 }]],
      },
    },
    active: false,
    settings: {
      executionOrder: 'v1',
      saveManualExecutions: true,
      callerPolicy: 'workflowsFromSameOwner',
      timezone: 'Asia/Ho_Chi_Minh',
    },
    meta: {
      templateCredsSetupCompleted: false,
    },
    tags: [
      { name: 'brief2quote' },
      { name: 'ai-agent' },
      { name: 'hitl' },
    ],
  };

  const errorHandlerWorkflow = {
    name: 'Brief2Quote — Error Monitoring & Ops Alerting',
    nodes: [
      {
        parameters: {},
        id: 'node-error-trigger',
        name: 'Error Trigger',
        type: 'n8n-nodes-base.errorTrigger',
        typeVersion: 1,
        position: [0, 200],
      },
      {
        parameters: {
          jsCode: `// Format redacted error telemetry without leaking confidential brief payloads
const err = $input.first().json || {};
const execution = err.execution || {};
const workflow = err.workflow || {};
const rawMsg = String(execution.error?.message || err.message || 'Unknown workflow error').slice(0, 400);
return [{
  json: {
    brief_id: 'ERR-' + String(execution.id || Date.now()),
    received_at: new Date().toISOString(),
    workflow_name: String(workflow.name || 'Brief2Quote'),
    execution_id: String(execution.id || 'unknown'),
    failed_node: String(execution.lastNodeExecuted || 'unknown'),
    error_message: rawMsg,
    execution_url: String(execution.url || ''),
  }
}];`,
        },
        id: 'node-format-error',
        name: 'Format Error Telemetry',
        type: 'n8n-nodes-base.code',
        typeVersion: 2,
        position: [240, 200],
      },
      {
        parameters: {
          operation: 'append',
          documentId: { __rl: true, mode: 'id', value: '={{ $env.GSHEET_OPS_TRACKER_ID }}' },
          sheetName: { __rl: true, mode: 'name', value: 'OpsTracker' },
          columns: {
            mappingMode: 'defineBelow',
            value: {
              brief_id: '={{ $json.brief_id }}',
              received_at: '={{ $json.received_at }}',
              client_name: 'SYSTEM_ERROR',
              project_title: '={{ $json.workflow_name + " (" + $json.failed_node + ")" }}',
              language: 'en',
              route_status: 'ERROR',
              missing_fields_count: 0,
              tbd_items_count: 0,
              is_rush: false,
              client_budget_vnd: '',
              grand_total_vnd: 0,
              budget_variance_vnd: '',
              flags: 'WORKFLOW_EXECUTION_ERROR',
              reviewer_decision: 'ERROR',
              reviewer_notes: '={{ $json.error_message }}',
              turnaround_seconds: 0,
              quotation_doc_url: '={{ $json.execution_url }}',
            },
          },
          options: {},
        },
        id: 'node-sheets-log-error',
        name: 'Log Error to Ops Tracker',
        type: 'n8n-nodes-base.googleSheets',
        typeVersion: 4.5,
        position: [480, 120],
        credentials: {
          googleSheetsOAuth2Api: {
            id: 'REPLACE_WITH_GSHEETS_CREDENTIAL_ID',
            name: 'Google Sheets OAuth2',
          },
        },
      },
      {
        parameters: {
          sendTo: '={{ $env.ADMIN_ALERT_EMAIL }}',
          subject: '=[ALERT] Brief2Quote Workflow Failed at {{ $json.failed_node }}',
          emailType: 'html',
          message: '=<p><strong>Workflow:</strong> {{ $json.workflow_name }}</p><p><strong>Execution ID:</strong> {{ $json.execution_id }}</p><p><strong>Failed Node:</strong> {{ $json.failed_node }}</p><p><strong>Error:</strong> <code>{{ $json.error_message }}</code></p>',
          options: {},
        },
        id: 'node-gmail-alert-admin',
        name: 'Alert AI Ops Admin',
        type: 'n8n-nodes-base.gmail',
        typeVersion: 2.1,
        position: [480, 280],
        credentials: {
          gmailOAuth2: {
            id: 'REPLACE_WITH_GMAIL_CREDENTIAL_ID',
            name: 'Gmail OAuth2',
          },
        },
      },
    ],
    connections: {
      'Error Trigger': {
        main: [[{ node: 'Format Error Telemetry', type: 'main', index: 0 }]],
      },
      'Format Error Telemetry': {
        main: [
          [
            { node: 'Log Error to Ops Tracker', type: 'main', index: 0 },
            { node: 'Alert AI Ops Admin', type: 'main', index: 0 },
          ],
        ],
      },
    },
    active: false,
    settings: {
      executionOrder: 'v1',
      timezone: 'Asia/Ho_Chi_Minh',
    },
    meta: {
      templateCredsSetupCompleted: false,
    },
    tags: [
      { name: 'brief2quote' },
      { name: 'error-handler' },
    ],
  };

  return { mainWorkflow, errorHandlerWorkflow };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { mainWorkflow, errorHandlerWorkflow } = generateWorkflows();
  const outDir = path.join(ROOT, 'workflows');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'brief2quote-main.json'), JSON.stringify(mainWorkflow, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'brief2quote-error-handler.json'), JSON.stringify(errorHandlerWorkflow, null, 2) + '\n', 'utf8');
  console.log('Generated workflows/brief2quote-main.json (' + mainWorkflow.nodes.length + ' nodes)');
  console.log('Generated workflows/brief2quote-error-handler.json (' + errorHandlerWorkflow.nodes.length + ' nodes)');
}
