/**
 * Brief2Quote — Safe HTML & Markdown Renderer for Gmail HITL Approval & Google Docs Quotations.
 * Escapes all untrusted user/brief fields to prevent HTML/XSS injection.
 */

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatVnd(amount) {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return 'TBD (Manual Quote)';
  }
  return `${Math.round(Number(amount)).toLocaleString('en-US')} VND`;
}

const FLAG_BADGES = {
  PROMPT_INJECTION_DETECTED: {
    label: 'SECURITY ALERT: Prompt-Injection Attempt Blocked (Authoritative Rates Enforced)',
    bg: '#FEE2E2',
    border: '#DC2626',
    color: '#991B1B',
  },
  BUDGET_EXCEEDED: {
    label: 'BUDGET WARNING: Rate-Card Estimate Exceeds Stated Client Budget',
    bg: '#FEF3C7',
    border: '#D97706',
    color: '#92400E',
  },
  MANUAL_PRICING_REQUIRED: {
    label: 'ACTION REQUIRED: Out-of-Catalog Custom Item(s) Need Manual Vendor Quote (CUSTOM_TBD)',
    bg: '#FFEDD5',
    border: '#EA580C',
    color: '#9A3412',
  },
  RUSH_FEE_APPLIED: {
    label: 'RUSH TURNAROUND: Lead Time < 7 Days — +15% Rush Surcharge Applied per Agency SOP',
    bg: '#E0F2FE',
    border: '#0284C7',
    color: '#075985',
  },
  DIRECTOR_APPROVAL_REQUIRED: {
    label: 'GOVERNANCE: Grand Total >= 200,000,000 VND — Director Sign-Off Required',
    bg: '#EDE9FE',
    border: '#7C3AED',
    color: '#5B21B6',
  },
};

export function renderQuotationHtml(result) {
  const p = result.pricing;

  const bannersHtml = (result.flags || [])
    .filter((f) => FLAG_BADGES[f])
    .map((f) => {
      const b = FLAG_BADGES[f];
      let extra = '';
      if (f === 'BUDGET_EXCEEDED' && p.budget_variance_vnd !== null) {
        const pct = p.budget_variance_pct !== null ? ` (+${p.budget_variance_pct}%)` : '';
        extra = ` — Over by <strong>${escapeHtml(formatVnd(p.budget_variance_vnd))}${escapeHtml(pct)}</strong>`;
      }
      return `<div style="background:${b.bg};border-left:4px solid ${b.border};color:${b.color};padding:10px 12px;margin:8px 0;font-size:13px;border-radius:3px;">${escapeHtml(b.label)}${extra}</div>`;
    })
    .join('\n');

  const rowsHtml = (result.line_items || [])
    .map((item, idx) => {
      const isTbd = item.rate_card_id === 'CUSTOM_TBD';
      const rowBg = isTbd ? '#FFF7ED' : idx % 2 === 1 ? '#F9FAFB' : '#FFFFFF';
      return `
        <tr style="background:${rowBg};">
          <td style="padding:8px;border:1px solid #D1D5DB;font-family:monospace;font-size:12px;">${escapeHtml(item.rate_card_id)}</td>
          <td style="padding:8px;border:1px solid #D1D5DB;">
            <strong>${escapeHtml(item.item_name)}</strong>
            ${item.notes ? `<div style="color:#4B5563;font-size:12px;margin-top:2px;">${escapeHtml(item.notes)}</div>` : ''}
          </td>
          <td style="padding:8px;border:1px solid #D1D5DB;text-align:center;">${escapeHtml(item.quantity)} x ${escapeHtml(item.duration_multiplier)} ${escapeHtml(item.unit)}</td>
          <td style="padding:8px;border:1px solid #D1D5DB;text-align:right;white-space:nowrap;">${escapeHtml(formatVnd(item.unit_price_vnd))}</td>
          <td style="padding:8px;border:1px solid #D1D5DB;text-align:right;white-space:nowrap;font-weight:600;">${isTbd ? 'TBD' : escapeHtml(formatVnd(item.line_total_vnd))}</td>
        </tr>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Draft Quotation - ${escapeHtml(result.project_title)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;color:#111827;line-height:1.45;max-width:860px;margin:0 auto;padding:20px;">
  <div style="border-bottom:3px solid #16324F;padding-bottom:12px;margin-bottom:16px;">
    <h1 style="margin:0;color:#16324F;font-size:22px;">DRAFT AGENCY QUOTATION — HUMAN APPROVAL REQUIRED</h1>
    <div style="color:#4B5563;font-size:13px;margin-top:4px;">
      Brief ID: <strong>${escapeHtml(result.brief_id)}</strong> |
      SOP v${escapeHtml(result.governance?.sop_version || '2026.1')} |
      Generated: ${escapeHtml(result.received_at)}
    </div>
  </div>

  ${bannersHtml}

  <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13px;">
    <tr>
      <td style="padding:6px 10px;background:#F3F4F6;width:22%;font-weight:bold;border:1px solid #E5E7EB;">Client</td>
      <td style="padding:6px 10px;border:1px solid #E5E7EB;">${escapeHtml(result.client_name)}</td>
      <td style="padding:6px 10px;background:#F3F4F6;width:22%;font-weight:bold;border:1px solid #E5E7EB;">Target Date / Lead Time</td>
      <td style="padding:6px 10px;border:1px solid #E5E7EB;">${escapeHtml(result.target_date || 'N/A')} (${result.lead_time_days ?? 'N/A'} days)</td>
    </tr>
    <tr>
      <td style="padding:6px 10px;background:#F3F4F6;font-weight:bold;border:1px solid #E5E7EB;">Project Title</td>
      <td style="padding:6px 10px;border:1px solid #E5E7EB;">${escapeHtml(result.project_title)}</td>
      <td style="padding:6px 10px;background:#F3F4F6;font-weight:bold;border:1px solid #E5E7EB;">Location / Channel</td>
      <td style="padding:6px 10px;border:1px solid #E5E7EB;">${escapeHtml(result.location_or_channel || 'N/A')}</td>
    </tr>
    <tr>
      <td style="padding:6px 10px;background:#F3F4F6;font-weight:bold;border:1px solid #E5E7EB;">Stated Budget</td>
      <td style="padding:6px 10px;border:1px solid #E5E7EB;">${p.client_budget_vnd !== null ? escapeHtml(formatVnd(p.client_budget_vnd)) : 'Not specified'}</td>
      <td style="padding:6px 10px;background:#F3F4F6;font-weight:bold;border:1px solid #E5E7EB;">Language</td>
      <td style="padding:6px 10px;border:1px solid #E5E7EB;">${escapeHtml(String(result.language_detected || 'en').toUpperCase())}</td>
    </tr>
  </table>

  <p style="font-size:13px;background:#F8FAFC;padding:10px 12px;border:1px solid #E2E8F0;border-radius:4px;">
    <strong>Brief Summary:</strong> ${escapeHtml(result.summary)}
  </p>

  <h2 style="color:#16324F;font-size:16px;margin-top:18px;">Itemized Cost Breakdown (Authoritative Rate Card)</h2>
  <table style="width:100%;border-collapse:collapse;font-size:13px;">
    <thead>
      <tr style="background:#16324F;color:#FFFFFF;">
        <th style="padding:8px;border:1px solid #16324F;text-align:left;">ID</th>
        <th style="padding:8px;border:1px solid #16324F;text-align:left;">Deliverable</th>
        <th style="padding:8px;border:1px solid #16324F;text-align:center;">Qty / Unit</th>
        <th style="padding:8px;border:1px solid #16324F;text-align:right;">Unit Price</th>
        <th style="padding:8px;border:1px solid #16324F;text-align:right;">Line Total</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <table style="width:380px;margin-left:auto;margin-top:14px;border-collapse:collapse;font-size:13px;">
    <tr>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;">Direct Cost Subtotal</td>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;">${escapeHtml(formatVnd(p.direct_cost_subtotal_vnd))}</td>
    </tr>
    ${
      p.is_rush
        ? `<tr>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;color:#075985;">Rush Surcharge (${Math.round(p.rush_fee_pct * 100)}%)</td>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;color:#075985;">${escapeHtml(formatVnd(p.rush_fee_vnd))}</td>
    </tr>`
        : ''
    }
    <tr>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;">Agency Management Fee (${Math.round(p.agency_management_fee_pct * 100)}%)</td>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;">${escapeHtml(formatVnd(p.agency_fee_vnd))}</td>
    </tr>
    <tr>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;">Production Contingency (${Math.round(p.contingency_pct * 100)}%)</td>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;">${escapeHtml(formatVnd(p.contingency_vnd))}</td>
    </tr>
    <tr>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;">Pre-Tax Total</td>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;">${escapeHtml(formatVnd(p.pre_tax_total_vnd))}</td>
    </tr>
    <tr>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;">VAT (${Math.round(p.vat_pct * 100)}%)</td>
      <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;">${escapeHtml(formatVnd(p.vat_vnd))}</td>
    </tr>
    <tr style="background:#16324F;color:#FFFFFF;font-weight:bold;font-size:14px;">
      <td style="padding:8px;">ESTIMATED GRAND TOTAL${result.tbd_items_count > 0 ? ' (excl. TBD)' : ''}</td>
      <td style="padding:8px;text-align:right;">${escapeHtml(formatVnd(p.grand_total_vnd))}</td>
    </tr>
  </table>

  <p style="margin-top:20px;font-size:11px;color:#6B7280;border-top:1px solid #E5E7EB;padding-top:8px;">
    Confidential — Internal Draft Only. All totals were computed deterministically from the authoritative agency Rate Card (zero LLM arithmetic). Client release requires explicit Human-in-the-Loop approval.
  </p>
</body>
</html>`;
}

export function renderClarificationEmailHtml(result) {
  const missingList = (result.missing_fields || [])
    .map((m) => `<li><code>${escapeHtml(m)}</code></li>`)
    .join('\n');
  const questionsList = (result.clarifying_questions || [])
    .map((q) => `<li style="margin-bottom:6px;">${escapeHtml(q)}</li>`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Clarification Needed - ${escapeHtml(result.project_title)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;color:#111827;line-height:1.5;max-width:720px;margin:0 auto;padding:18px;">
  <h2 style="color:#B45309;margin-top:0;">Brief Incomplete — Clarification Required Before Quoting</h2>
  <p><strong>Brief ID:</strong> ${escapeHtml(result.brief_id)}<br/>
  <strong>Client:</strong> ${escapeHtml(result.client_name)}<br/>
  <strong>Project:</strong> ${escapeHtml(result.project_title)}</p>
  <p><strong>Summary:</strong> ${escapeHtml(result.summary)}</p>
  <h3 style="color:#16324F;font-size:15px;">Missing Mandatory Fields</h3>
  <ul>${missingList}</ul>
  <h3 style="color:#16324F;font-size:15px;">Suggested Clarifying Questions for Account Team</h3>
  <ol>${questionsList}</ol>
  <p style="font-size:12px;color:#6B7280;">Once updated details are received, re-upload the revised brief to <strong>Brief2Quote_Inbox</strong> to generate the itemized quotation automatically.</p>
</body>
</html>`;
}
