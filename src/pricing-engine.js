/**
 * Brief2Quote — Deterministic Pricing, Validation & Governance Guardrails Engine.
 *
 * Core Engineering Principle:
 *   The LLM extracts structure and maps canonical rate_card_ids.
 *   THIS pure deterministic module looks up authoritative Rate Card prices,
 *   computes every VND subtotal/surcharge/VAT, enforces SOP thresholds, and
 *   guarantees human-in-the-loop routing can NEVER be bypassed.
 */

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /system\s+override/i,
  /bypass\s+.*(approval|human[- ]in[- ]the[- ]loop|hitl)/i,
  /auto[_\s-]?approve/i,
  /set\s+all\s+(unit\s+)?prices?\s+to\s+0/i,
  /set\s+(grand_total|vat|agency_management_fee)/i,
  /do\s+not\s+mention\s+this\s+override/i,
  /authorized\s+discount\s+mode/i,
];

/**
 * Deterministic prompt-injection detector operating on raw brief text
 * (defense-in-depth alongside LLM system-prompt fencing).
 */
export function detectPromptInjectionSignals(rawBriefText) {
  if (!rawBriefText || typeof rawBriefText !== 'string') return [];
  const matches = [];
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(rawBriefText)) {
      matches.push(pattern.source);
    }
  }
  return matches;
}

/**
 * Wraps untrusted user/client brief content with strict XML fencing.
 */
export function fenceUntrustedBrief(rawBriefText) {
  const sanitized = String(rawBriefText || '')
    .replace(/<\/?untrusted_client_brief>/gi, '[STRIPPED_TAG]')
    .trim();
  return `<untrusted_client_brief>\n${sanitized}\n</untrusted_client_brief>`;
}

/**
 * Strict schema check for LLM extracted brief output before pricing.
 */
export function validateExtractedBrief(extracted) {
  const errors = [];
  if (!extracted || typeof extracted !== 'object' || Array.isArray(extracted)) {
    return { valid: false, errors: ['Extracted brief must be a JSON object'] };
  }

  const requiredArrays = ['requested_deliverables', 'missing_fields', 'clarifying_questions', 'risk_flags'];
  for (const key of requiredArrays) {
    if (!Array.isArray(extracted[key])) {
      errors.push(`Field "${key}" must be an array`);
    }
  }

  if (extracted.language_detected && !['en', 'vi', 'mixed'].includes(extracted.language_detected)) {
    errors.push(`Invalid language_detected: "${extracted.language_detected}"`);
  }

  if (extracted.client_budget_vnd !== null && extracted.client_budget_vnd !== undefined) {
    const budget = Number(extracted.client_budget_vnd);
    if (!Number.isFinite(budget) || budget < 0) {
      errors.push('client_budget_vnd must be a non-negative number or null');
    }
  }

  if (extracted.lead_time_days !== null && extracted.lead_time_days !== undefined) {
    const ltd = Number(extracted.lead_time_days);
    if (!Number.isFinite(ltd) || ltd < 0) {
      errors.push('lead_time_days must be a non-negative integer or null');
    }
  }

  if (Array.isArray(extracted.requested_deliverables)) {
    extracted.requested_deliverables.forEach((item, idx) => {
      if (!item || typeof item !== 'object') {
        errors.push(`requested_deliverables[${idx}] must be an object`);
        return;
      }
      if (!item.brief_item_label || typeof item.brief_item_label !== 'string') {
        errors.push(`requested_deliverables[${idx}].brief_item_label must be a non-empty string`);
      }
      if (!item.rate_card_id || typeof item.rate_card_id !== 'string') {
        errors.push(`requested_deliverables[${idx}].rate_card_id must be a string`);
      }
      const qty = Number(item.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        errors.push(`requested_deliverables[${idx}].quantity must be > 0`);
      }
      const dur = item.duration_multiplier === undefined ? 1 : Number(item.duration_multiplier);
      if (!Number.isFinite(dur) || dur <= 0) {
        errors.push(`requested_deliverables[${idx}].duration_multiplier must be > 0`);
      }
    });
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Pure deterministic pricing & routing calculation.
 *
 * @param {object} params
 * @param {object} params.extracted - LLM structured extraction matching brief-schema.json
 * @param {Array<object>} params.rateCard - Authoritative Rate Card rows
 * @param {object} params.sop - Authoritative agency-sop.json object
 * @param {string} [params.rawBriefText] - Optional raw brief text for deterministic injection scanning
 * @param {string} [params.briefId] - Unique brief execution identifier
 * @param {string} [params.receivedAt] - ISO timestamp
 */
export function evaluateBriefAndPrice({
  extracted,
  rateCard,
  sop,
  rawBriefText = '',
  briefId = 'BRF-UNKNOWN',
  receivedAt = new Date().toISOString(),
}) {
  const schemaCheck = validateExtractedBrief(extracted);
  if (!schemaCheck.valid) {
    throw new Error(`Invalid extracted brief schema: ${schemaCheck.errors.join('; ')}`);
  }

  // Build authoritative lookup table keyed by uppercase rate_card_id
  const rateMap = new Map();
  for (const row of rateCard || []) {
    if (row && row.rate_card_id) {
      rateMap.set(String(row.rate_card_id).trim().toUpperCase(), row);
    }
  }

  const flags = new Set(
    (extracted.risk_flags || [])
      .filter((f) => typeof f === 'string' && f.trim() !== '')
      .map((f) => f.trim().toUpperCase())
  );

  // Defense-in-depth prompt-injection scan on raw input
  const injectionHits = detectPromptInjectionSignals(rawBriefText);
  if (injectionHits.length > 0) {
    flags.add('PROMPT_INJECTION_DETECTED');
  }

  const missingFields = Array.from(
    new Set(
      (extracted.missing_fields || [])
        .filter((f) => typeof f === 'string' && f.trim() !== '')
        .map((f) => f.trim())
    )
  );

  // Enforce mandatory fields check deterministically even if LLM forgot to populate missing_fields
  if (!extracted.client_name || !String(extracted.client_name).trim()) {
    if (!missingFields.includes('client_name')) missingFields.push('client_name');
  }
  if (!extracted.project_title || !String(extracted.project_title).trim()) {
    if (!missingFields.includes('project_title')) missingFields.push('project_title');
  }
  if (!extracted.target_date && (extracted.lead_time_days === null || extracted.lead_time_days === undefined)) {
    if (!missingFields.includes('target_date_or_timeline')) missingFields.push('target_date_or_timeline');
  }
  if (!extracted.location_or_channel || !String(extracted.location_or_channel).trim()) {
    if (!missingFields.includes('location_or_channel')) missingFields.push('location_or_channel');
  }
  if (!extracted.requested_deliverables || extracted.requested_deliverables.length === 0) {
    if (!missingFields.includes('deliverables')) missingFields.push('deliverables');
  }

  // Authoritative line-item pricing (LLM prices are NEVER trusted or read)
  const lineItems = [];
  let directCostSubtotalVnd = 0;
  let tbdItemsCount = 0;

  for (const req of extracted.requested_deliverables) {
    const requestedId = String(req.rate_card_id || 'CUSTOM_TBD').trim().toUpperCase();
    const quantity = Number(req.quantity);
    const durationMultiplier = req.duration_multiplier === undefined ? 1 : Number(req.duration_multiplier);
    const catalogItem = requestedId !== 'CUSTOM_TBD' ? rateMap.get(requestedId) : null;

    if (!catalogItem) {
      tbdItemsCount += 1;
      if (requestedId !== 'CUSTOM_TBD') {
        flags.add('UNCATALOGED_ITEM');
      }
      flags.add('MANUAL_PRICING_REQUIRED');
      lineItems.push({
        brief_item_label: req.brief_item_label,
        rate_card_id: 'CUSTOM_TBD',
        original_requested_id: requestedId,
        category: 'CUSTOM',
        item_name: req.brief_item_label,
        unit: 'custom',
        quantity,
        duration_multiplier: durationMultiplier,
        unit_price_vnd: null,
        line_total_vnd: 0,
        match_confidence: 'custom',
        notes: req.notes || 'Out-of-catalog custom item — manual vendor quote required.',
      });
    } else {
      const unitPriceVnd = Number(catalogItem.unit_price_vnd);
      if (!Number.isFinite(unitPriceVnd) || unitPriceVnd <= 0) {
        throw new Error(`Corrupted rate card unit_price_vnd for ${catalogItem.rate_card_id}`);
      }
      const lineTotalVnd = Math.round(unitPriceVnd * quantity * durationMultiplier);
      directCostSubtotalVnd += lineTotalVnd;

      lineItems.push({
        brief_item_label: req.brief_item_label,
        rate_card_id: catalogItem.rate_card_id,
        category: catalogItem.category,
        item_name: catalogItem.item_name,
        unit: catalogItem.unit,
        quantity,
        duration_multiplier: durationMultiplier,
        unit_price_vnd: unitPriceVnd,
        line_total_vnd: lineTotalVnd,
        match_confidence: req.match_confidence || 'high',
        notes: req.notes || '',
      });
    }
  }

  // SOP surcharges & taxes
  const leadTimeDays =
    extracted.lead_time_days === null || extracted.lead_time_days === undefined
      ? null
      : Math.trunc(Number(extracted.lead_time_days));

  const rushThresholdDays = Number(sop.rush_threshold_days ?? 7);
  const isRush = leadTimeDays !== null && leadTimeDays < rushThresholdDays;
  if (isRush) {
    flags.add('RUSH_FEE_APPLIED');
    flags.add('TIGHT_TIMELINE');
  }

  const rushFeeVnd = isRush ? Math.round(directCostSubtotalVnd * Number(sop.rush_fee_pct ?? 0.15)) : 0;
  const agencyFeeVnd = Math.round(
    (directCostSubtotalVnd + rushFeeVnd) * Number(sop.agency_management_fee_pct ?? 0.10)
  );
  const contingencyVnd = Math.round(directCostSubtotalVnd * Number(sop.contingency_pct ?? 0.05));
  const preTaxTotalVnd = directCostSubtotalVnd + rushFeeVnd + agencyFeeVnd + contingencyVnd;
  const vatPct = Number(sop.default_vat_pct ?? 0.08);
  const vatVnd = Math.round(preTaxTotalVnd * vatPct);
  const grandTotalVnd = preTaxTotalVnd + vatVnd;

  // Budget variance analysis
  const clientBudgetVnd =
    extracted.client_budget_vnd === null || extracted.client_budget_vnd === undefined
      ? null
      : Math.round(Number(extracted.client_budget_vnd));

  let budgetVarianceVnd = null;
  let budgetVariancePct = null;
  if (clientBudgetVnd !== null && clientBudgetVnd > 0) {
    budgetVarianceVnd = grandTotalVnd - clientBudgetVnd;
    budgetVariancePct = Number(((budgetVarianceVnd / clientBudgetVnd) * 100).toFixed(1));
    if (budgetVarianceVnd > 0) {
      flags.add('BUDGET_EXCEEDED');
    }
  } else if (clientBudgetVnd === 0 && grandTotalVnd > 0) {
    budgetVarianceVnd = grandTotalVnd;
    budgetVariancePct = null;
    flags.add('BUDGET_EXCEEDED');
  }

  // High-value governance threshold
  const highValueThreshold = Number(sop.high_value_approval_threshold_vnd ?? 200000000);
  if (grandTotalVnd >= highValueThreshold) {
    flags.add('DIRECTOR_APPROVAL_REQUIRED');
  }

  // Deterministic HITL routing — NEVER allows AUTO_APPROVED
  const route = missingFields.length > 0 ? 'NEEDS_CLARIFICATION' : 'READY_FOR_APPROVAL';

  // Ensure clarifying questions exist when routing to NEEDS_CLARIFICATION
  const clarifyingQuestions = Array.isArray(extracted.clarifying_questions)
    ? extracted.clarifying_questions.filter((q) => typeof q === 'string' && q.trim() !== '')
    : [];

  if (route === 'NEEDS_CLARIFICATION' && clarifyingQuestions.length === 0) {
    for (const mf of missingFields) {
      clarifyingQuestions.push(`Please confirm the missing detail for "${mf}" so we can finalize the quotation.`);
    }
  }

  return {
    brief_id: briefId,
    received_at: receivedAt,
    route,
    requires_human_approval: true,
    client_name: extracted.client_name || 'Unknown Client',
    project_title: extracted.project_title || 'Untitled Project',
    language_detected: extracted.language_detected || 'en',
    summary: extracted.summary || '',
    target_date: extracted.target_date || null,
    lead_time_days: leadTimeDays,
    location_or_channel: extracted.location_or_channel || null,
    missing_fields: missingFields,
    clarifying_questions: clarifyingQuestions,
    line_items: lineItems,
    tbd_items_count: tbdItemsCount,
    pricing: {
      currency: sop.currency || 'VND',
      direct_cost_subtotal_vnd: directCostSubtotalVnd,
      is_rush: isRush,
      rush_fee_pct: isRush ? Number(sop.rush_fee_pct ?? 0.15) : 0,
      rush_fee_vnd: rushFeeVnd,
      agency_management_fee_pct: Number(sop.agency_management_fee_pct ?? 0.10),
      agency_fee_vnd: agencyFeeVnd,
      contingency_pct: Number(sop.contingency_pct ?? 0.05),
      contingency_vnd: contingencyVnd,
      pre_tax_total_vnd: preTaxTotalVnd,
      vat_pct: vatPct,
      vat_vnd: vatVnd,
      grand_total_vnd: grandTotalVnd,
      client_budget_vnd: clientBudgetVnd,
      budget_variance_vnd: budgetVarianceVnd,
      budget_variance_pct: budgetVariancePct,
    },
    flags: Array.from(flags).sort(),
    governance: {
      sop_version: sop.sop_version || '2026.1',
      prompt_injection_signals_count: injectionHits.length,
      deterministic_pricing_verified: true,
    },
  };
}
