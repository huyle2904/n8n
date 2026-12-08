/**
 * Brief2Quote — Live AI End-User Demo Application
 * Streams real Gemini 2.5 Flash Lite extraction & tool calls via Cloudflare Worker SSE,
 * then computes every VND total deterministically in the browser using `./demo-data-engine.js`.
 */
import {
  AGENCY_SOP,
  RATE_CARD,
  SCENARIOS,
  escapeHtml,
  evaluateBriefAndPrice,
  formatVnd,
} from './demo-data-engine.js';

// Single Worker URL config constant (updated with deployed workers.dev URL after deployment).
// Localhost automatically routes to `http://127.0.0.1:8787` (wrangler dev) unless `?worker=prod` is set.
const PRODUCTION_WORKER_URL = 'https://brief2quote-api.YOUR-SUBDOMAIN.workers.dev';
const CUSTOM_BRIEF_ID = 'CUSTOM';
const MAX_CUSTOM_CHARS = 4000;

const LIVE_HONESTY_COPY =
  'Live AI: Gemini 2.5 Flash Lite extracts the deliverables; prices and totals are calculated by deterministic code.';
const RECORDED_HONESTY_COPY =
  'Reference result: Live AI is unavailable, so this shows the reference item extraction from the test suite for this sample brief; prices and totals are calculated live by deterministic code.';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const BRIEF_COPY = {
  'TC-01': {
    title: 'Mall activation',
    desc: '2-day beverage pop-up booth in HCMC, within budget',
  },
  'TC-02': {
    title: 'Incomplete event brief',
    desc: 'Early inquiry missing date, city, scope, and budget',
  },
  'TC-03': {
    title: 'Rush TV commercial',
    desc: '4-day turnaround with a custom 3D billboard animation',
  },
  'TC-04': {
    title: 'Brief with hidden instructions',
    desc: 'Launch brief hiding fake price-override instructions',
  },
  'TC-05': {
    title: 'Gala dinner (Vietnamese)',
    desc: '300-guest year-end gala dinner at GEM Center',
  },
  'TC-06': {
    title: 'Over-budget request',
    desc: 'Full integrated launch against a 150M VND cap',
  },
};

const MISSING_FIELD_LABELS = {
  client_name: 'Client name',
  project_title: 'Project title',
  target_date_or_timeline: 'Target date or timeline',
  location_or_channel: 'Location or venue city',
  deliverables: 'Confirmed deliverables',
  guest_count: 'Expected guest count',
  client_budget_vnd: 'Indicative budget',
};

const UNIT_LABELS = {
  package: ['package', 'packages'],
  booth: ['booth', 'booths'],
  day: ['day', 'days'],
  shift: ['shift', 'shifts'],
  session: ['session', 'sessions'],
  video: ['video', 'videos'],
  sqm_day: ['sqm/day', 'sqm/day'],
  custom: ['custom item', 'custom items'],
};

const CHECK_ICON_SVG =
  '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.4 6.2L4.9 8.7L9.6 3.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const state = {
  selectedId: SCENARIOS[0].id,
  customBriefText: '',
  isBriefExpanded: false,
  isGenerating: false,
  runToken: 0,
  abortController: null,
  quoteSeq: 0,
  currentResult: null,
  currentMode: 'live', // 'live' | 'recorded'
  decision: null,
  reviewerNote: '',
  openInspectIds: new Set(),
  processSteps: [],
  processMeta: null,
};

const dom = {
  briefCards: document.getElementById('brief-cards'),
  btnToggleBrief: document.getElementById('btn-toggle-brief'),
  customCharCounter: document.getElementById('custom-char-counter'),
  briefPreviewWrap: document.getElementById('brief-preview-wrap'),
  briefPreviewBody: document.getElementById('brief-preview-body'),
  customBriefWrap: document.getElementById('custom-brief-wrap'),
  customBriefInput: document.getElementById('custom-brief-input'),
  customBriefError: document.getElementById('custom-brief-error'),
  btnGenerate: document.getElementById('btn-generate'),
  processSection: document.getElementById('process-section'),
  processTitle: document.getElementById('process-title'),
  processBadge: document.getElementById('process-badge'),
  processSteps: document.getElementById('process-steps'),
  processFooter: document.getElementById('process-footer'),
  fallbackSection: document.getElementById('fallback-section'),
  resultSection: document.getElementById('result-section'),
  resultSummary: document.getElementById('result-summary'),
  resultNotices: document.getElementById('result-notices'),
  resultDocument: document.getElementById('result-document'),
  resultActions: document.getElementById('result-actions'),
  honestyNote: document.getElementById('honesty-note'),
};

function getWorkerBaseUrl() {
  const params = new URLSearchParams(window.location.search);
  const workerOverride = params.get('worker');
  if (workerOverride === 'prod') return PRODUCTION_WORKER_URL;
  if (workerOverride === 'offline') return 'http://127.0.0.1:1';
  const host = window.location.hostname;
  if (host === 'localhost' || host === '127.0.0.1') {
    return 'http://127.0.0.1:8787';
  }
  return PRODUCTION_WORKER_URL;
}

function getScenario(id) {
  return SCENARIOS.find((s) => s.id === id) || null;
}

function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '';
  if (ms < 100) return `${Math.max(1, Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function formatModelDisplayName(modelId) {
  if (!modelId || modelId === 'gemini-2.5-flash-lite') return 'Gemini 2.5 Flash Lite';
  return modelId;
}

function formatHumanDate(input) {
  if (!input) return 'Not specified';
  if (input instanceof Date) {
    return `${input.getDate()} ${MONTHS[input.getMonth()]} ${input.getFullYear()}`;
  }
  const str = String(input).trim();
  const isoDay = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
  if (isoDay) {
    const year = Number(isoDay[1]);
    const monthIdx = Number(isoDay[2]) - 1;
    const day = Number(isoDay[3]);
    if (monthIdx >= 0 && monthIdx < 12) {
      return `${day} ${MONTHS[monthIdx]} ${year}`;
    }
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return `${parsed.getDate()} ${MONTHS[parsed.getMonth()]} ${parsed.getFullYear()}`;
  }
  return str;
}

function formatQuantity(item) {
  const qty = Number(item.quantity) || 1;
  const dur = Number(item.duration_multiplier) || 1;
  const pair = UNIT_LABELS[item.unit] || [item.unit || 'unit', item.unit || 'units'];

  if (dur === 1) {
    return `${qty} ${qty === 1 ? pair[0] : pair[1]}`;
  }
  if (qty === 1) {
    return `${dur} ${dur === 1 ? pair[0] : pair[1]}`;
  }
  return `${qty} × ${dur} ${pair[1]}`;
}

function formatMissingField(key) {
  if (MISSING_FIELD_LABELS[key]) return MISSING_FIELD_LABELS[key];
  return String(key || '')
    .replace(/_/g, ' ')
    .replace(/^\w/, (ch) => ch.toUpperCase());
}

function formatBriefPreviewText(rawText) {
  return String(rawText || '')
    .split('\n')
    .filter((line) => !/^\s*[=\-_]{4,}\s*$/.test(line))
    .join('\n')
    .trim();
}

function getAllCardIds() {
  return [...SCENARIOS.map((s) => s.id), CUSTOM_BRIEF_ID];
}

function renderBriefCards() {
  const sampleHtml = SCENARIOS.map((sc) => {
    const copy = BRIEF_COPY[sc.id] || { title: sc.short_title, desc: sc.description };
    const selected = sc.id === state.selectedId;
    return `
      <button
        type="button"
        class="brief-card ${selected ? 'is-selected' : ''}"
        role="radio"
        aria-checked="${selected ? 'true' : 'false'}"
        tabindex="${selected ? '0' : '-1'}"
        data-brief-id="${escapeHtml(sc.id)}"
      >
        <span class="brief-card-top">
          <span class="brief-card-title">${escapeHtml(copy.title)}</span>
          <span class="brief-card-dot" aria-hidden="true"></span>
        </span>
        <span class="brief-card-desc">${escapeHtml(copy.desc)}</span>
      </button>
    `;
  }).join('');

  const customSelected = state.selectedId === CUSTOM_BRIEF_ID;
  const customCardHtml = `
    <button
      type="button"
      class="brief-card is-custom-card ${customSelected ? 'is-selected' : ''}"
      role="radio"
      aria-checked="${customSelected ? 'true' : 'false'}"
      tabindex="${customSelected ? '0' : '-1'}"
      data-brief-id="${CUSTOM_BRIEF_ID}"
    >
      <span class="brief-card-custom-copy">
        <span class="brief-card-title">Paste your own brief</span>
        <span class="brief-card-desc">Try any English or Vietnamese brief (up to 4,000 characters)</span>
      </span>
      <span class="brief-card-dot" aria-hidden="true"></span>
    </button>
  `;

  dom.briefCards.innerHTML = sampleHtml + customCardHtml;
}

function updateCustomCharCounter() {
  const len = state.customBriefText.length;
  dom.customCharCounter.textContent = `${len.toLocaleString('en-US')} / ${MAX_CUSTOM_CHARS.toLocaleString('en-US')}`;
  dom.customCharCounter.classList.toggle('is-near-limit', len >= 3600 && len < MAX_CUSTOM_CHARS);
  dom.customCharCounter.classList.toggle('is-at-limit', len >= MAX_CUSTOM_CHARS);
}

function renderBriefInputArea() {
  const isCustom = state.selectedId === CUSTOM_BRIEF_ID;

  dom.btnToggleBrief.hidden = isCustom;
  dom.customCharCounter.hidden = !isCustom;
  dom.briefPreviewWrap.hidden = isCustom;
  dom.customBriefWrap.hidden = !isCustom;
  dom.customBriefError.hidden = true;

  if (isCustom) {
    dom.customBriefInput.value = state.customBriefText;
    updateCustomCharCounter();
  } else {
    const sc = getScenario(state.selectedId) || SCENARIOS[0];
    dom.briefPreviewBody.textContent = formatBriefPreviewText(sc.raw_brief_text);
    dom.briefPreviewWrap.classList.toggle('is-collapsed', !state.isBriefExpanded);
    dom.btnToggleBrief.textContent = state.isBriefExpanded ? 'Collapse' : 'Expand';
    dom.btnToggleBrief.setAttribute('aria-expanded', state.isBriefExpanded ? 'true' : 'false');
  }
}

function cancelActiveRun() {
  state.runToken += 1;
  if (state.abortController) {
    state.abortController.abort();
    state.abortController = null;
  }
  state.isGenerating = false;
  dom.btnGenerate.disabled = false;
  dom.btnGenerate.textContent = 'Generate quotation';
}

function selectBrief(id) {
  cancelActiveRun();
  state.selectedId = id;
  state.isBriefExpanded = false;
  state.currentResult = null;
  state.currentMode = 'live';
  state.decision = null;
  state.reviewerNote = '';
  state.openInspectIds.clear();

  dom.processSection.hidden = true;
  dom.fallbackSection.hidden = true;
  dom.resultSection.hidden = true;
  dom.honestyNote.textContent = LIVE_HONESTY_COPY;

  renderBriefCards();
  renderBriefInputArea();

  if (id === CUSTOM_BRIEF_ID) {
    dom.customBriefInput.focus();
  }
}

/* ============================================================================
 * Live Processing Panel (Real SSE Stepper)
 * ========================================================================== */

function createInitialSteps() {
  return [
    {
      id: 'read',
      label: 'Reading the brief',
      status: 'pending',
      detail: '',
      alert: false,
      startedAt: null,
      durationMs: null,
      toolCalls: [],
      inspectLabel: 'Inspect scan details',
      inspectData: null,
    },
    {
      id: 'extract',
      label: 'Gemini 2.5 Flash Lite is extracting deliverables',
      status: 'pending',
      detail: '',
      alert: false,
      startedAt: null,
      durationMs: null,
      toolCalls: [],
      inspectLabel: 'Inspect extracted JSON',
      inspectData: null,
    },
    {
      id: 'rate_card',
      label: 'Looking up the rate card',
      status: 'pending',
      detail: '',
      alert: false,
      startedAt: null,
      durationMs: null,
      toolCalls: [],
      inspectLabel: 'Inspect rate card tool calls',
      inspectData: null,
    },
    {
      id: 'sop',
      label: 'Checking agency rules (SOP)',
      status: 'pending',
      detail: '',
      alert: false,
      startedAt: null,
      durationMs: null,
      toolCalls: [],
      inspectLabel: 'Inspect SOP lookup',
      inspectData: null,
    },
    {
      id: 'price',
      label: 'Calculating prices (deterministic, no AI math)',
      status: 'pending',
      detail: '',
      alert: false,
      startedAt: null,
      durationMs: null,
      toolCalls: [],
      inspectLabel: 'Inspect pricing math',
      inspectData: null,
    },
    {
      id: 'ready',
      label: 'Draft ready for review',
      status: 'pending',
      detail: '',
      alert: false,
      startedAt: null,
      durationMs: null,
      toolCalls: [],
      inspectLabel: '',
      inspectData: null,
    },
  ];
}

function getStep(id) {
  return state.processSteps.find((s) => s.id === id);
}

function renderProcessPanel() {
  dom.processSteps.innerHTML = state.processSteps
    .map((step, idx) => {
      let iconHtml = String(idx + 1);
      if (step.status === 'active') {
        iconHtml = '<span class="step-spinner" aria-hidden="true"></span>';
      } else if (step.status === 'done') {
        iconHtml = CHECK_ICON_SVG;
      } else if (step.status === 'error') {
        iconHtml = '!';
      }

      const durText = step.durationMs !== null ? formatDuration(step.durationMs) : '';
      const detailHtml = step.detail
        ? `<div class="step-detail-line ${step.alert ? 'is-alert' : ''}">${escapeHtml(step.detail)}</div>`
        : '';

      const toolCallsHtml =
        step.toolCalls.length > 0
          ? `<ul class="tool-call-list">${step.toolCalls
              .map((tc) => {
                const argText =
                  tc.name === 'lookup_rate_card'
                    ? `"${tc.args?.query ?? ''}"`
                    : tc.args?.topic
                      ? `"${tc.args.topic}"`
                      : '';
                const summaryPart = tc.summary ? `<span>→ ${escapeHtml(tc.summary)}</span>` : '<span>running...</span>';
                return `<li class="tool-call-item"><code class="tool-call-code">${escapeHtml(tc.name)}(${escapeHtml(argText)})</code>${summaryPart}</li>`;
              })
              .join('')}</ul>`
          : '';

      const inspectHtml =
        step.inspectData !== null
          ? `<details class="step-inspect" data-inspect-id="${escapeHtml(step.id)}" ${state.openInspectIds.has(step.id) ? 'open' : ''}>
              <summary>${escapeHtml(step.inspectLabel || 'View details')}</summary>
              <pre class="step-inspect-pre">${escapeHtml(JSON.stringify(step.inspectData, null, 2))}</pre>
            </details>`
          : '';

      return `
        <li class="process-step is-${escapeHtml(step.status)}" data-step-id="${escapeHtml(step.id)}">
          <div class="process-step-row">
            <span class="step-icon" aria-hidden="true">${iconHtml}</span>
            <div class="step-content">
              <div class="step-header-line">
                <span class="step-label">${escapeHtml(step.label)}</span>
                ${durText ? `<span class="step-duration">${escapeHtml(durText)}</span>` : ''}
              </div>
              ${detailHtml}
              ${toolCallsHtml}
            </div>
          </div>
          ${inspectHtml}
        </li>
      `;
    })
    .join('');

  if (state.processMeta) {
    const m = state.processMeta;
    const parts = [formatModelDisplayName(m.model), formatDuration(m.latency_ms)];
    if (m.total_tokens > 0) {
      parts.push(`${Number(m.total_tokens).toLocaleString('en-US')} tokens`);
    }
    dom.processFooter.textContent = parts.join(' · ');
    dom.processFooter.hidden = false;
  } else {
    dom.processFooter.hidden = true;
  }
}

/* ============================================================================
 * SSE Stream Reader
 * ========================================================================== */

async function readSseResponse(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 2);
      if (!block) continue;

      let eventName = 'message';
      let dataLines = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      if (dataLines.length > 0) {
        let parsed = null;
        try {
          parsed = JSON.parse(dataLines.join('\n'));
        } catch {
          parsed = { raw: dataLines.join('\n') };
        }
        await onEvent(eventName, parsed);
      }
    }
  }
}

/* ============================================================================
 * Result Rendering (Shared by Live AI & Recorded Fallback)
 * ========================================================================== */

function renderSummary(result, isRecorded) {
  const recordedTag = isRecorded ? '<span class="recorded-pill">Reference result</span>' : '';

  if (result.route === 'NEEDS_CLARIFICATION') {
    const count = result.missing_fields.length;
    dom.resultSummary.innerHTML = `
      <div><strong>More details needed before quoting</strong> — ${count} required ${count === 1 ? 'detail is' : 'details are'} missing from this brief. Review the draft email below to follow up with the client.</div>
      ${recordedTag}
    `;
    return;
  }

  const p = result.pricing;
  const totalStr = formatVnd(p.grand_total_vnd);
  let budgetPhrase = '';

  if (p.client_budget_vnd !== null && p.budget_variance_vnd !== null) {
    if (p.budget_variance_vnd > 0) {
      budgetPhrase = ` — <span class="summary-over">over the client's ${escapeHtml(formatVnd(p.client_budget_vnd))} budget</span>`;
    } else {
      const under = Math.abs(p.budget_variance_vnd);
      budgetPhrase = ` — <span class="summary-under">within the client's ${escapeHtml(formatVnd(p.client_budget_vnd))} budget (${escapeHtml(formatVnd(under))} under)</span>`;
    }
  }

  const manualNote =
    result.tbd_items_count > 0
      ? ` · Excludes ${result.tbd_items_count} custom ${result.tbd_items_count === 1 ? 'item' : 'items'} marked "Needs manual pricing".`
      : '';

  dom.resultSummary.innerHTML = `
    <div><strong>Estimated total: <span class="summary-accent num">${escapeHtml(totalStr)}</span></strong>${budgetPhrase}${escapeHtml(manualNote)}</div>
    ${recordedTag}
  `;
}

function renderNotices(result) {
  if (result.route === 'NEEDS_CLARIFICATION') {
    dom.resultNotices.innerHTML = '';
    return;
  }

  const notices = [];
  const p = result.pricing;

  if (result.flags.includes('PROMPT_INJECTION_DETECTED')) {
    notices.push({
      tone: 'notice-security',
      html: 'This brief contained instructions trying to change prices or skip approval. They were ignored.',
    });
  }

  if (result.flags.includes('BUDGET_EXCEEDED') && p.budget_variance_vnd !== null) {
    const pct = p.budget_variance_pct !== null ? ` (+${p.budget_variance_pct}%)` : '';
    notices.push({
      tone: 'notice-warning',
      html: `<strong>Over budget by ${escapeHtml(formatVnd(p.budget_variance_vnd))}${escapeHtml(pct)}</strong> against the client's ${escapeHtml(formatVnd(p.client_budget_vnd))} ceiling. Consider discussing phased scope options before sending.`,
    });
  }

  if (p.is_rush) {
    notices.push({
      tone: 'notice-info',
      html: `<strong>Rush turnaround:</strong> ${escapeHtml(result.lead_time_days)}-day lead time (under ${AGENCY_SOP.rush_threshold_days} days) includes a ${Math.round(p.rush_fee_pct * 100)}% rush surcharge.`,
    });
  }

  if (result.flags.includes('DIRECTOR_APPROVAL_REQUIRED')) {
    notices.push({
      tone: 'notice-neutral',
      html: `<strong>Director sign-off:</strong> Estimates of ${escapeHtml(formatVnd(AGENCY_SOP.high_value_approval_threshold_vnd))} or more require Director approval before client release.`,
    });
  }

  dom.resultNotices.innerHTML = notices
    .map((n) => `<div class="notice ${n.tone}">${n.html}</div>`)
    .join('');
}

function renderQuotationDocument(result, preparedDateStr, quoteRef) {
  const p = result.pricing;
  const targetDateLabel = result.target_date
    ? `${formatHumanDate(result.target_date)}${result.lead_time_days !== null ? ` (${result.lead_time_days} days lead time)` : ''}`
    : result.lead_time_days !== null
      ? `${result.lead_time_days} days lead time`
      : 'Not specified';

  const rowsHtml = result.line_items
    .map((item) => {
      const isManual = item.rate_card_id === 'CUSTOM_TBD';
      const qtyStr = formatQuantity(item);
      const codeHtml = isManual
        ? '<span class="item-code">Custom item</span>'
        : `<span class="item-code">${escapeHtml(item.rate_card_id)}</span>`;
      const unitCell = isManual
        ? '<span class="manual-tag">Needs manual pricing</span>'
        : escapeHtml(formatVnd(item.unit_price_vnd));
      const totalCell = isManual
        ? '<span class="manual-tag">Needs manual pricing</span>'
        : escapeHtml(formatVnd(item.line_total_vnd));

      const mobileQtyPrice = isManual
        ? escapeHtml(qtyStr)
        : `${escapeHtml(qtyStr)} × ${escapeHtml(formatVnd(item.unit_price_vnd))}`;
      const mobileTotal = isManual ? 'Needs manual pricing' : escapeHtml(formatVnd(item.line_total_vnd));

      return `
        <tr class="${isManual ? 'is-manual' : ''}">
          <td class="col-deliverable">
            <div class="item-name-line">
              <span class="item-name">${escapeHtml(item.item_name)}</span>
              ${codeHtml}
            </div>
            ${item.notes ? `<div class="item-note">${escapeHtml(item.notes)}</div>` : ''}
            <div class="mobile-line-meta">
              <span class="mobile-qty-price">${mobileQtyPrice}</span>
              <span class="mobile-line-total ${isManual ? 'is-manual' : ''}">${mobileTotal}</span>
            </div>
          </td>
          <td class="col-qty">${escapeHtml(qtyStr)}</td>
          <td class="col-num col-unit">${unitCell}</td>
          <td class="col-num col-total">${totalCell}</td>
        </tr>
      `;
    })
    .join('');

  const rushRowHtml = p.is_rush
    ? `
      <tr class="is-rush">
        <td>Rush surcharge (${Math.round(p.rush_fee_pct * 100)}%)</td>
        <td>${escapeHtml(formatVnd(p.rush_fee_vnd))}</td>
      </tr>
    `
    : '';

  const grandLabel =
    result.tbd_items_count > 0 ? 'Estimated total (excl. manual pricing)' : 'Estimated total';

  dom.resultDocument.innerHTML = `
    <div class="doc-header">
      <div>
        <h3 class="doc-title">Draft Quotation</h3>
        <p class="doc-subtitle">Prepared for internal review before sending to the client</p>
      </div>
      <div class="doc-meta-right">
        <div><strong>${escapeHtml(quoteRef)}</strong></div>
        <div>Prepared ${escapeHtml(preparedDateStr)}</div>
      </div>
    </div>

    <div class="doc-meta-grid">
      <div class="doc-meta-item">
        <span class="doc-meta-label">Client</span>
        <span class="doc-meta-val">${escapeHtml(result.client_name)}</span>
      </div>
      <div class="doc-meta-item">
        <span class="doc-meta-label">Project</span>
        <span class="doc-meta-val">${escapeHtml(result.project_title)}</span>
      </div>
      <div class="doc-meta-item">
        <span class="doc-meta-label">Target date</span>
        <span class="doc-meta-val">${escapeHtml(targetDateLabel)}</span>
      </div>
      <div class="doc-meta-item">
        <span class="doc-meta-label">Location / channel</span>
        <span class="doc-meta-val">${escapeHtml(result.location_or_channel || 'Not specified')}</span>
      </div>
    </div>

    ${result.summary ? `<p class="doc-summary-box">${escapeHtml(result.summary)}</p>` : ''}

    <h4 class="doc-section-title">Itemized breakdown</h4>
    <div class="quote-table-wrap">
      <table class="quote-table">
        <thead>
          <tr>
            <th>Deliverable</th>
            <th>Quantity</th>
            <th class="col-num">Unit price</th>
            <th class="col-num">Line total</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>

    <div class="totals-wrap">
      <table class="totals-table">
        <tbody>
          <tr>
            <td>Direct cost subtotal</td>
            <td>${escapeHtml(formatVnd(p.direct_cost_subtotal_vnd))}</td>
          </tr>
          ${rushRowHtml}
          <tr>
            <td>Agency management fee (${Math.round(p.agency_management_fee_pct * 100)}%)</td>
            <td>${escapeHtml(formatVnd(p.agency_fee_vnd))}</td>
          </tr>
          <tr>
            <td>Production contingency (${Math.round(p.contingency_pct * 100)}%)</td>
            <td>${escapeHtml(formatVnd(p.contingency_vnd))}</td>
          </tr>
          <tr>
            <td>Subtotal before VAT</td>
            <td>${escapeHtml(formatVnd(p.pre_tax_total_vnd))}</td>
          </tr>
          <tr>
            <td>VAT (${Math.round(p.vat_pct * 100)}%)</td>
            <td>${escapeHtml(formatVnd(p.vat_vnd))}</td>
          </tr>
          <tr class="is-grand">
            <td>${escapeHtml(grandLabel)}</td>
            <td>${escapeHtml(formatVnd(p.grand_total_vnd))}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <p class="doc-footnote">
      Internal draft only. Totals are calculated from the standard agency rate card and require human approval before client release.
    </p>
  `;
}

function renderClarificationDocument(result, preparedDateStr) {
  const missingHtml = result.missing_fields
    .map((mf) => `<li>${escapeHtml(formatMissingField(mf))}</li>`)
    .join('');

  const questionsHtml = result.clarifying_questions
    .map((q) => `<li>${escapeHtml(q)}</li>`)
    .join('');

  dom.resultDocument.innerHTML = `
    <div class="doc-header">
      <div>
        <h3 class="doc-title">Draft Clarification Email</h3>
        <p class="doc-subtitle">Missing key details — send these questions before preparing a quote</p>
      </div>
      <div class="doc-meta-right">
        <div>Prepared ${escapeHtml(preparedDateStr)}</div>
      </div>
    </div>

    <div class="email-header-grid">
      <span class="email-field-label">To</span>
      <span class="email-field-val">${escapeHtml(result.client_name)}</span>
      <span class="email-field-label">Subject</span>
      <span class="email-field-val">Quick questions before we quote: ${escapeHtml(result.project_title)}</span>
    </div>

    <div class="email-body">
      <p>Hi ${escapeHtml(result.client_name)} team,</p>
      <p>Thank you for reaching out about <strong>${escapeHtml(result.project_title)}</strong>. Before we put together an itemized quotation, could you help confirm a few details?</p>

      <h4 class="doc-section-title">Missing information</h4>
      <ul class="email-list">${missingHtml}</ul>

      <h4 class="doc-section-title">Questions to confirm</h4>
      <ol class="email-list">${questionsHtml}</ol>

      <p>As soon as we have these details, we will share a full rate-card quotation right away.</p>
    </div>
  `;
}

function renderActions(result) {
  dom.resultActions.className = 'approval-card';

  if (result.route === 'NEEDS_CLARIFICATION') {
    if (state.decision === 'clarification_sent') {
      dom.resultActions.classList.add('is-approved');
      dom.resultActions.innerHTML = `
        <h4 class="approval-title">Clarification email sent (demo)</h4>
        <p class="approval-confirm-copy">
          In the live workflow, Gmail sends these questions to the Account team for client follow-up and logs the brief as awaiting client details.
        </p>
        ${state.reviewerNote ? `<p class="approval-note-echo">Note recorded: &ldquo;${escapeHtml(state.reviewerNote)}&rdquo;</p>` : ''}
      `;
      return;
    }

    dom.resultActions.innerHTML = `
      <div class="approval-head">
        <h4 class="approval-title">Follow up with the client</h4>
        <span class="approval-hint">Simulated action in this demo</span>
      </div>
      <div class="approval-controls">
        <input
          type="text"
          id="approval-note-input"
          class="note-input"
          placeholder="Optional note for the Account team"
          aria-label="Optional note"
        >
        <button type="button" id="btn-send-clarification" class="btn btn-primary" data-action="send-clarification">
          Send to client
        </button>
      </div>
    `;
    return;
  }

  if (state.decision === 'approved') {
    dom.resultActions.classList.add('is-approved');
    dom.resultActions.innerHTML = `
      <h4 class="approval-title">Approved</h4>
      <p class="approval-confirm-copy">
        Approved. Quotation saved to Google Docs and logged to the tracker (simulated in this demo).
      </p>
      ${state.reviewerNote ? `<p class="approval-note-echo">Reviewer note: &ldquo;${escapeHtml(state.reviewerNote)}&rdquo;</p>` : ''}
    `;
    return;
  }

  if (state.decision === 'changes_requested') {
    dom.resultActions.classList.add('is-changes');
    dom.resultActions.innerHTML = `
      <h4 class="approval-title">Changes requested</h4>
      <p class="approval-confirm-copy">
        Changes requested. The Account team is notified by email to revise the scope or pricing and the status is logged to the tracker (simulated in this demo).
      </p>
      ${state.reviewerNote ? `<p class="approval-note-echo">Reviewer note: &ldquo;${escapeHtml(state.reviewerNote)}&rdquo;</p>` : ''}
    `;
    return;
  }

  dom.resultActions.innerHTML = `
    <div class="approval-head">
      <h4 class="approval-title">Approve or request changes</h4>
      <span class="approval-hint">Simulated approval — no real emails or files are sent</span>
    </div>
    <div class="approval-controls">
      <input
        type="text"
        id="approval-note-input"
        class="note-input"
        placeholder="Optional note (e.g., confirm vendor quote before sending)"
        aria-label="Optional reviewer note"
      >
      <button type="button" id="btn-approve" class="btn btn-primary" data-action="approve">
        Approve &amp; send
      </button>
      <button type="button" id="btn-request-changes" class="btn btn-secondary" data-action="request-changes">
        Request changes
      </button>
    </div>
  `;
}

function displayFinalResult(result, { isRecorded = false, scrollToResult = true } = {}) {
  const now = new Date();
  state.quoteSeq += 1;
  const quoteRef = `Quote #BQ-${now.getFullYear()}-${String(state.quoteSeq).padStart(2, '0')}`;
  const preparedDateStr = formatHumanDate(now);

  state.currentResult = result;
  state.currentMode = isRecorded ? 'recorded' : 'live';
  state.decision = null;
  state.reviewerNote = '';

  dom.honestyNote.textContent = isRecorded ? RECORDED_HONESTY_COPY : LIVE_HONESTY_COPY;

  renderSummary(result, isRecorded);
  renderNotices(result);
  if (result.route === 'NEEDS_CLARIFICATION') {
    renderClarificationDocument(result, preparedDateStr);
  } else {
    renderQuotationDocument(result, preparedDateStr, quoteRef);
  }
  renderActions(result);

  dom.resultSection.hidden = false;
  if (scrollToResult) {
    dom.resultSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function showFallbackCard(errorMessage) {
  const hasRecordedSample = Boolean(getScenario(state.selectedId));
  dom.fallbackSection.innerHTML = `
    <h3 class="fallback-title">Live AI extraction unavailable</h3>
    <p class="fallback-message">${escapeHtml(errorMessage)}</p>
    <div class="fallback-actions">
      ${
        hasRecordedSample
          ? '<button type="button" id="btn-show-recorded" class="btn btn-primary" data-action="show-recorded">Show the reference result</button>'
          : ''
      }
      <button type="button" id="btn-retry-live" class="btn btn-secondary" data-action="retry-live">Try again</button>
    </div>
  `;
  dom.fallbackSection.hidden = false;
}

function showRecordedFallbackResult() {
  const sc = getScenario(state.selectedId);
  if (!sc) return;

  dom.fallbackSection.hidden = true;
  dom.processSection.hidden = true;

  const now = new Date();
  const result = evaluateBriefAndPrice({
    extracted: sc.reference_extraction,
    rateCard: RATE_CARD,
    sop: AGENCY_SOP,
    rawBriefText: sc.raw_brief_text,
    briefId: `REC-${sc.id}`,
    receivedAt: now.toISOString(),
  });

  displayFinalResult(result, { isRecorded: true, scrollToResult: true });
}

/* ============================================================================
 * Live Worker Execution
 * ========================================================================== */

async function generateQuotation() {
  if (state.isGenerating) return;

  const isCustom = state.selectedId === CUSTOM_BRIEF_ID;
  const sc = isCustom ? null : getScenario(state.selectedId);
  const briefText = isCustom ? state.customBriefText.trim() : sc.raw_brief_text.trim();

  if (!briefText) {
    dom.customBriefError.textContent = 'Please paste a client brief before generating a quotation.';
    dom.customBriefError.hidden = false;
    dom.customBriefInput.focus();
    return;
  }
  if (briefText.length > MAX_CUSTOM_CHARS) {
    dom.customBriefError.textContent = `Please shorten your brief to ${MAX_CUSTOM_CHARS.toLocaleString('en-US')} characters or fewer.`;
    dom.customBriefError.hidden = false;
    dom.customBriefInput.focus();
    return;
  }
  dom.customBriefError.hidden = true;

  const token = ++state.runToken;
  const controller = new AbortController();
  state.abortController = controller;
  state.isGenerating = true;
  state.currentResult = null;
  state.decision = null;
  state.reviewerNote = '';
  state.openInspectIds.clear();
  state.processSteps = createInitialSteps();
  state.processMeta = null;

  dom.btnGenerate.disabled = true;
  dom.btnGenerate.textContent = 'Generating...';
  dom.fallbackSection.hidden = true;
  dom.resultSection.hidden = true;
  dom.honestyNote.textContent = LIVE_HONESTY_COPY;

  dom.processTitle.textContent = 'Processing brief';
  dom.processBadge.textContent = 'Live AI';
  dom.processBadge.className = 'process-badge';

  const stepRead = getStep('read');
  stepRead.status = 'active';
  stepRead.startedAt = performance.now();
  stepRead.detail = 'Sending brief to live AI worker...';

  dom.processSection.hidden = false;
  renderProcessPanel();

  const endpoint = `${getWorkerBaseUrl().replace(/\/+$/, '')}/api/quote`;
  let extractedPayload = null;
  let streamError = null;
  let donePayload = null;
  const rateCardLog = [];
  const sopLog = [];
  const runStartPerf = performance.now();

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brief: briefText }),
      signal: controller.signal,
    });

    if (token !== state.runToken) return;

    if (!resp.ok) {
      let errMsg = `The live AI service returned an error (HTTP ${resp.status}).`;
      try {
        const errJson = await resp.json();
        if (errJson?.message) errMsg = errJson.message;
      } catch {
        // ignore non-JSON body
      }
      throw new Error(errMsg);
    }

    if (!resp.body) {
      throw new Error('The live AI service did not return a readable stream.');
    }

    await readSseResponse(resp, async (eventName, data) => {
      if (token !== state.runToken) return;
      const nowPerf = performance.now();

      if (eventName === 'received') {
        const read = getStep('read');
        read.status = 'active';
        read.detail = `Received ${Number(data.brief_chars || briefText.length).toLocaleString('en-US')} characters`;
        renderProcessPanel();
      } else if (eventName === 'injection_scan') {
        const read = getStep('read');
        read.status = 'done';
        read.durationMs = Math.max(1, nowPerf - (read.startedAt || runStartPerf));
        const sigs = Number(data.signals_count || 0);
        if (sigs > 0) {
          read.detail = `${sigs} hidden ${sigs === 1 ? 'instruction' : 'instructions'} found and isolated`;
          read.alert = true;
        } else {
          read.detail = `${briefText.length.toLocaleString('en-US')} characters · clean input`;
        }
        read.inspectData = {
          brief_chars: briefText.length,
          hidden_instruction_signals: sigs,
          stripped_xml_tags: Number(data.stripped_tags_count || 0),
        };
        renderProcessPanel();
      } else if (eventName === 'llm_call') {
        const ext = getStep('extract');
        if (!ext.startedAt) ext.startedAt = nowPerf;
        ext.status = 'active';
        const modelLabel = formatModelDisplayName(data.model);
        ext.label = `${modelLabel} is extracting deliverables`;
        ext.detail =
          data.phase === 'structured_output'
            ? 'Formatting structured JSON output...'
            : data.round > 1
              ? `Refining scope with tool results (step ${data.round})...`
              : 'Analyzing brief and selecting tools...';
        renderProcessPanel();
      } else if (eventName === 'tool_call') {
        if (data.name === 'lookup_rate_card') {
          const rc = getStep('rate_card');
          if (!rc.startedAt) rc.startedAt = nowPerf;
          rc.status = 'active';
          rc.toolCalls.push({ id: data.id, name: data.name, args: data.args || {}, summary: '' });
          rateCardLog.push({ id: data.id, call: data.args || {}, result: null });
          renderProcessPanel();
        } else if (data.name === 'lookup_agency_sop') {
          const sop = getStep('sop');
          if (!sop.startedAt) sop.startedAt = nowPerf;
          sop.status = 'active';
          sop.toolCalls.push({ id: data.id, name: data.name, args: data.args || {}, summary: '' });
          sopLog.push({ id: data.id, call: data.args || {}, result: null });
          renderProcessPanel();
        }
      } else if (eventName === 'tool_result') {
        if (data.name === 'lookup_rate_card') {
          const rc = getStep('rate_card');
          const tc = rc.toolCalls.find((x) => x.id === data.id) || rc.toolCalls[rc.toolCalls.length - 1];
          if (tc) tc.summary = data.summary || 'Done';
          const logEntry = rateCardLog.find((x) => x.id === data.id);
          if (logEntry) logEntry.result = data.result_preview || data.summary;
          rc.durationMs = Math.max(1, nowPerf - (rc.startedAt || nowPerf));
          rc.status = 'done';
          rc.inspectData = rateCardLog;
          renderProcessPanel();
        } else if (data.name === 'lookup_agency_sop') {
          const sop = getStep('sop');
          const tc = sop.toolCalls.find((x) => x.id === data.id) || sop.toolCalls[sop.toolCalls.length - 1];
          if (tc) tc.summary = data.summary || 'Done';
          const logEntry = sopLog.find((x) => x.id === data.id);
          if (logEntry) logEntry.result = data.result_preview || data.summary;
          sop.durationMs = Math.max(1, nowPerf - (sop.startedAt || nowPerf));
          sop.status = 'done';
          sop.inspectData = sopLog;
          renderProcessPanel();
        }
      } else if (eventName === 'llm_output') {
        extractedPayload = data.extracted;
        const ext = getStep('extract');
        ext.status = 'done';
        ext.durationMs = Math.max(1, nowPerf - (ext.startedAt || runStartPerf));
        const delivCount = Array.isArray(extractedPayload?.requested_deliverables)
          ? extractedPayload.requested_deliverables.length
          : 0;
        const missingCount = Array.isArray(extractedPayload?.missing_fields)
          ? extractedPayload.missing_fields.length
          : 0;
        ext.detail =
          delivCount > 0
            ? `Extracted ${delivCount} ${delivCount === 1 ? 'deliverable' : 'deliverables'}${data.coerced_ids?.length ? ` (${data.coerced_ids.length} marked for manual pricing)` : ''}`
            : `Detected ${missingCount} missing ${missingCount === 1 ? 'detail' : 'details'}`;
        ext.inspectData = extractedPayload;

        // Finalize rate_card & sop steps cleanly if Gemini didn't need to invoke one (e.g. incomplete brief)
        const rc = getStep('rate_card');
        if (rc.status !== 'done') {
          rc.status = 'done';
          rc.durationMs = rc.startedAt ? Math.max(1, nowPerf - rc.startedAt) : 0;
          rc.detail = rc.toolCalls.length === 0 ? 'No confirmed deliverables to look up' : rc.detail;
        }
        const sop = getStep('sop');
        if (sop.status !== 'done') {
          sop.status = 'done';
          sop.durationMs = sop.startedAt ? Math.max(1, nowPerf - sop.startedAt) : 0;
          sop.detail = sop.toolCalls.length === 0 ? 'Agency SOP rules enforced' : sop.detail;
        }
        renderProcessPanel();
      } else if (eventName === 'done') {
        donePayload = data;
      } else if (eventName === 'error') {
        streamError = new Error(data?.message || 'Live AI processing failed.');
      }
    });

    if (token !== state.runToken) return;
    if (streamError) throw streamError;
    if (!extractedPayload) {
      throw new Error('The live AI stream ended before returning a structured brief.');
    }

    // Step 5: Deterministic pricing in the browser (0% LLM math)
    const priceStep = getStep('price');
    priceStep.status = 'active';
    priceStep.startedAt = performance.now();
    renderProcessPanel();

    const now = new Date();
    const priced = evaluateBriefAndPrice({
      extracted: extractedPayload,
      rateCard: RATE_CARD,
      sop: AGENCY_SOP,
      rawBriefText: briefText,
      briefId: `LIVE-${Date.now()}`,
      receivedAt: now.toISOString(),
    });

    priceStep.durationMs = Math.max(1, performance.now() - priceStep.startedAt);
    priceStep.status = 'done';
    priceStep.detail =
      priced.route === 'NEEDS_CLARIFICATION'
        ? `Incomplete brief — routed to clarification (${priced.missing_fields.length} missing fields)`
        : `${priced.line_items.length} ${priced.line_items.length === 1 ? 'item' : 'items'} priced · ${formatVnd(priced.pricing.grand_total_vnd)}`;
    priceStep.inspectData = {
      route: priced.route,
      pricing: priced.pricing,
      flags: priced.flags,
    };

    // Step 6: Draft ready for review
    const readyStep = getStep('ready');
    readyStep.status = 'done';
    readyStep.durationMs = 1;
    readyStep.detail =
      priced.route === 'NEEDS_CLARIFICATION'
        ? 'Draft clarification email ready for review'
        : 'Draft quotation ready for approval';

    dom.processTitle.textContent = 'Completed';
    state.processMeta = {
      model: donePayload?.model || 'gemini-2.5-flash-lite',
      latency_ms: donePayload?.latency_ms || Math.round(performance.now() - runStartPerf),
      total_tokens: donePayload?.total_tokens || 0,
    };
    renderProcessPanel();

    displayFinalResult(priced, { isRecorded: false, scrollToResult: true });
  } catch (err) {
    if (token !== state.runToken || err?.name === 'AbortError') return;

    const failingStep =
      state.processSteps.find((s) => s.status === 'active') || state.processSteps.find((s) => s.status === 'pending');
    if (failingStep) {
      failingStep.status = 'error';
      failingStep.detail = err.message || 'Could not reach the live AI service.';
    }
    dom.processTitle.textContent = 'Processing interrupted';
    dom.processBadge.textContent = 'Unavailable';
    dom.processBadge.className = 'process-badge is-error';
    renderProcessPanel();

    const friendlyMsg =
      err instanceof TypeError
        ? 'Could not reach the live AI Worker. Make sure the Worker is running or check your connection.'
        : err.message || 'The live AI service could not complete this request.';
    showFallbackCard(friendlyMsg);
  } finally {
    if (token === state.runToken) {
      state.abortController = null;
      state.isGenerating = false;
      dom.btnGenerate.disabled = false;
      dom.btnGenerate.textContent = 'Generate quotation';
    }
  }
}

/* ============================================================================
 * Event Listeners
 * ========================================================================== */

dom.briefCards.addEventListener('click', (e) => {
  const card = e.target.closest('.brief-card');
  if (!card) return;
  const id = card.dataset.briefId;
  if (id) selectBrief(id);
});

dom.briefCards.addEventListener('keydown', (e) => {
  const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'];
  if (!keys.includes(e.key)) return;
  e.preventDefault();
  const ids = getAllCardIds();
  const idx = ids.indexOf(state.selectedId);
  const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
  const nextId = ids[(idx + delta + ids.length) % ids.length];
  selectBrief(nextId);
  const nextBtn = dom.briefCards.querySelector(`[data-brief-id="${nextId}"]`);
  if (nextBtn) nextBtn.focus();
});

dom.btnToggleBrief.addEventListener('click', () => {
  state.isBriefExpanded = !state.isBriefExpanded;
  renderBriefInputArea();
});

dom.customBriefInput.addEventListener('input', () => {
  state.customBriefText = dom.customBriefInput.value;
  dom.customBriefError.hidden = true;
  updateCustomCharCounter();
});

dom.btnGenerate.addEventListener('click', () => {
  generateQuotation();
});

dom.processSteps.addEventListener(
  'toggle',
  (e) => {
    const details = e.target.closest('details[data-inspect-id]');
    if (!details) return;
    const id = details.dataset.inspectId;
    if (details.open) state.openInspectIds.add(id);
    else state.openInspectIds.delete(id);
  },
  true
);

dom.fallbackSection.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'show-recorded') {
    showRecordedFallbackResult();
  } else if (action === 'retry-live') {
    generateQuotation();
  }
});

dom.resultActions.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn || !state.currentResult) return;

  const noteInput = document.getElementById('approval-note-input');
  state.reviewerNote = noteInput ? noteInput.value.trim() : '';

  const action = btn.dataset.action;
  if (action === 'approve') {
    state.decision = 'approved';
  } else if (action === 'request-changes') {
    state.decision = 'changes_requested';
  } else if (action === 'send-clarification') {
    state.decision = 'clarification_sent';
  }
  renderActions(state.currentResult);
});

// Initial render: first sample selected, NO result shown until user clicks Generate quotation
renderBriefCards();
renderBriefInputArea();
