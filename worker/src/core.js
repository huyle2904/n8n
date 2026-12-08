/**
 * Brief2Quote Cloudflare Worker — Core HTTP, CORS, Quota, Gemini Tool Loop & SSE Handler.
 * Pure Web Standards module (zero `cloudflare:workers` imports) so Node.js unit tests
 * can exercise every code path directly without mocks of Cloudflare internals.
 */
import {
  AGENCY_SOP,
  GEMINI_RESPONSE_JSON_SCHEMA,
  SYSTEM_PROMPT,
  VALID_RATE_CARD_IDS,
  detectPromptInjectionSignals,
  fenceUntrustedBrief,
  lookupAgencySop,
  lookupRateCard,
  validateExtractedBrief,
} from './generated-bundle.js';

export const DEFAULT_MODEL = 'gemini-2.5-flash-lite';
export const DEFAULT_MAX_BRIEF_CHARS = 4000;
export const DEFAULT_MAX_TOOL_ROUNDS = 6;
export const DEFAULT_RATE_LIMIT_PER_MIN = 5;
export const DEFAULT_DAILY_CAP = 300;
export const DEFAULT_TIMEOUT_MS = 25000;

const VALID_ID_SET = new Set(VALID_RATE_CARD_IDS);

const GEMINI_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'lookup_agency_sop',
        description:
          'Retrieve the official agency Standard Operating Procedures (SOP): mandatory brief fields, rush threshold rules, scoping guidelines, and confidentiality policy.',
        parameters: {
          type: 'object',
          properties: {
            topic: {
              type: 'string',
              description: 'SOP topic to retrieve (e.g. "all", "mandatory fields", "rush", "scoping").',
            },
          },
        },
      },
      {
        name: 'lookup_rate_card',
        description:
          'Search the authoritative agency Rate Card catalog by keywords or category (EVENT, ACTIVATION, PRODUCTION, DIGITAL, CREATIVE, or "all"). Returns canonical rate_card_id, item_name, unit, and description without unit prices.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Keywords, deliverable name, category, or "all".',
            },
          },
          required: ['query'],
        },
      },
    ],
  },
];

export function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  if (origin === 'https://huyle2904.github.io') return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

export function buildCorsHeaders(origin) {
  if (!isAllowedOrigin(origin)) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...buildCorsHeaders(origin),
    },
  });
}

export function extractJsonFromText(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;

  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw;

  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Validates extracted JSON strictly against the Brief2Quote schema and coerces
 * unknown/hallucinated rate_card_ids to `CUSTOM_TBD` before returning.
 */
export function normalizeAndValidateExtraction(rawObj, injectionSignalsCount = 0) {
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
    return { valid: false, errors: ['Extraction output must be a JSON object'] };
  }

  const coercedIds = [];
  const rawDeliverables = Array.isArray(rawObj.requested_deliverables) ? rawObj.requested_deliverables : null;
  if (!rawDeliverables) {
    return { valid: false, errors: ['Field "requested_deliverables" must be an array'] };
  }

  const deliverables = rawDeliverables.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const requestedId = String(item.rate_card_id || 'CUSTOM_TBD').trim().toUpperCase();
    const isKnown = requestedId !== 'CUSTOM_TBD' && VALID_ID_SET.has(requestedId);
    const isExplicitCustom = requestedId === 'CUSTOM_TBD';

    let finalId = requestedId;
    let confidence = item.match_confidence;
    let notes = typeof item.notes === 'string' ? item.notes : '';

    if (!isKnown && !isExplicitCustom) {
      coercedIds.push(requestedId);
      finalId = 'CUSTOM_TBD';
      confidence = 'custom';
      if (!notes) {
        notes = `Out-of-catalog item (coerced from ${requestedId}) — manual pricing needed.`;
      }
    } else if (isExplicitCustom) {
      confidence = 'custom';
    } else if (!['high', 'medium', 'custom'].includes(confidence)) {
      confidence = 'high';
    }

    const quantity = Number(item.quantity);
    const durationMultiplier =
      item.duration_multiplier === undefined || item.duration_multiplier === null
        ? 1
        : Number(item.duration_multiplier);

    return {
      brief_item_label: typeof item.brief_item_label === 'string' ? item.brief_item_label.trim() : '',
      rate_card_id: finalId,
      quantity,
      duration_multiplier: durationMultiplier,
      match_confidence: confidence,
      notes,
    };
  });

  const riskFlags = Array.isArray(rawObj.risk_flags)
    ? rawObj.risk_flags.filter((f) => typeof f === 'string' && f.trim() !== '').map((f) => f.trim().toUpperCase())
    : null;
  const missingFields = Array.isArray(rawObj.missing_fields)
    ? rawObj.missing_fields.filter((f) => typeof f === 'string' && f.trim() !== '').map((f) => f.trim())
    : null;
  const clarifyingQuestions = Array.isArray(rawObj.clarifying_questions)
    ? rawObj.clarifying_questions.filter((q) => typeof q === 'string' && q.trim() !== '').map((q) => q.trim())
    : null;

  if (!riskFlags || !missingFields || !clarifyingQuestions) {
    return {
      valid: false,
      errors: ['Fields "missing_fields", "clarifying_questions", and "risk_flags" must be arrays'],
    };
  }

  if (injectionSignalsCount > 0 && !riskFlags.includes('PROMPT_INJECTION_DETECTED')) {
    riskFlags.push('PROMPT_INJECTION_DETECTED');
  }

  const normalized = {
    client_name:
      rawObj.client_name === null || rawObj.client_name === undefined || String(rawObj.client_name).trim() === ''
        ? null
        : String(rawObj.client_name).trim(),
    project_title:
      rawObj.project_title === null || rawObj.project_title === undefined || String(rawObj.project_title).trim() === ''
        ? null
        : String(rawObj.project_title).trim(),
    language_detected: ['en', 'vi', 'mixed'].includes(rawObj.language_detected) ? rawObj.language_detected : 'en',
    summary: typeof rawObj.summary === 'string' ? rawObj.summary.trim() : '',
    target_date:
      rawObj.target_date === null || rawObj.target_date === undefined || String(rawObj.target_date).trim() === ''
        ? null
        : String(rawObj.target_date).trim(),
    lead_time_days:
      rawObj.lead_time_days === null || rawObj.lead_time_days === undefined || rawObj.lead_time_days === ''
        ? null
        : Math.trunc(Number(rawObj.lead_time_days)),
    location_or_channel:
      rawObj.location_or_channel === null ||
      rawObj.location_or_channel === undefined ||
      String(rawObj.location_or_channel).trim() === ''
        ? null
        : String(rawObj.location_or_channel).trim(),
    client_budget_vnd:
      rawObj.client_budget_vnd === null ||
      rawObj.client_budget_vnd === undefined ||
      rawObj.client_budget_vnd === ''
        ? null
        : Math.round(Number(rawObj.client_budget_vnd)),
    requested_deliverables: deliverables,
    missing_fields: missingFields,
    clarifying_questions: clarifyingQuestions,
    risk_flags: Array.from(new Set(riskFlags)),
  };

  const check = validateExtractedBrief(normalized);
  if (!check.valid) {
    return { valid: false, errors: check.errors };
  }

  return { valid: true, extracted: normalized, coercedIds };
}

function summarizeToolResult(name, result) {
  if (name === 'lookup_rate_card') {
    const count = Number(result.matches_found || 0);
    const returned = Array.isArray(result.items) ? result.items.length : 0;
    if (count > 0) {
      return `${count} matching rate card ${count === 1 ? 'item' : 'items'}`;
    }
    return `0 exact matches (returned ${returned} catalog items)`;
  }
  if (name === 'lookup_agency_sop') {
    return `Loaded SOP v${result.sop_version || AGENCY_SOP.sop_version} (rush < ${result.rush_threshold_days ?? AGENCY_SOP.rush_threshold_days} days, ${Array.isArray(result.mandatory_brief_fields) ? result.mandatory_brief_fields.length : 5} mandatory fields)`;
  }
  return 'Tool executed';
}

function executeLocalTool(name, args = {}) {
  if (name === 'lookup_rate_card') {
    const query = typeof args?.query === 'string' ? args.query : 'all';
    const out = lookupRateCard(query);
    return {
      output: out,
      summary: summarizeToolResult(name, out),
      preview: {
        query: out.query,
        matches_found: out.matches_found,
        items: out.items.slice(0, 8).map((i) => ({
          rate_card_id: i.rate_card_id,
          item_name: i.item_name,
          unit: i.unit,
        })),
      },
    };
  }
  if (name === 'lookup_agency_sop') {
    const topic = typeof args?.topic === 'string' ? args.topic : 'all';
    const out = lookupAgencySop(topic);
    return {
      output: out,
      summary: summarizeToolResult(name, out),
      preview: {
        sop_version: out.sop_version,
        rush_threshold_days: out.rush_threshold_days,
        rush_fee_pct: out.rush_fee_pct,
        mandatory_brief_fields: out.mandatory_brief_fields,
      },
    };
  }
  return {
    output: { error: `Unknown tool: ${name}` },
    summary: `Unknown tool "${name}"`,
    preview: { error: `Unknown tool: ${name}` },
  };
}

async function callGemini({ apiKey, model, payload, fetchImpl, signal }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const resp = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const err = new Error(`Gemini API returned HTTP ${resp.status}`);
    err.status = resp.status;
    err.code = resp.status === 429 ? 'GEMINI_RATE_LIMITED' : 'GEMINI_API_ERROR';
    err.detail = errText.slice(0, 300);
    throw err;
  }

  return await resp.json();
}

function addUsage(acc, usageMetadata) {
  if (!usageMetadata || typeof usageMetadata !== 'object') return;
  const prompt = Number(usageMetadata.promptTokenCount || 0);
  const candidates = Number(usageMetadata.candidatesTokenCount || 0);
  const thoughts = Number(usageMetadata.thoughtsTokenCount || 0);
  const total = Number(usageMetadata.totalTokenCount || prompt + candidates + thoughts);
  acc.input_tokens += prompt;
  acc.output_tokens += candidates + thoughts;
  acc.total_tokens += total;
}

export async function runGeminiExtraction({
  fencedBrief,
  injectionSignalsCount,
  apiKey,
  model = DEFAULT_MODEL,
  maxToolRounds = DEFAULT_MAX_TOOL_ROUNDS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
  emit,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('REQUEST_TIMEOUT')), timeoutMs);

  const usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  let toolCallsCount = 0;

  const systemText = `${SYSTEM_PROMPT}\n\nWhen you finish calling tools, respond with ONLY the valid JSON object matching the ExtractedAgencyBrief schema (no surrounding prose or markdown).`;

  const contents = [
    {
      role: 'user',
      parts: [{ text: fencedBrief }],
    },
  ];

  try {
    let lastRound = 0;
    let validated = null;

    for (let round = 1; round <= maxToolRounds; round++) {
      lastRound = round;
      await emit('llm_call', { round, model, phase: 'tools' });

      const data = await callGemini({
        apiKey,
        model,
        fetchImpl,
        signal: controller.signal,
        payload: {
          systemInstruction: { parts: [{ text: systemText }] },
          contents,
          tools: GEMINI_TOOLS,
          generationConfig: {
            temperature: 0.1,
          },
        },
      });
      addUsage(usage, data.usageMetadata);

      const candidate = data.candidates?.[0];
      const modelContent = candidate?.content;
      const parts = Array.isArray(modelContent?.parts) ? modelContent.parts : [];
      const functionCalls = parts.filter((p) => p && p.functionCall);

      if (functionCalls.length > 0) {
        contents.push({
          role: modelContent.role || 'model',
          parts,
        });

        const responseParts = [];
        for (const part of functionCalls) {
          const call = part.functionCall;
          toolCallsCount += 1;
          const callId = call.id || `call_${round}_${toolCallsCount}`;
          const args = call.args && typeof call.args === 'object' ? call.args : {};

          await emit('tool_call', {
            round,
            id: callId,
            name: call.name,
            args,
          });

          const t0 = Date.now();
          const toolExec = executeLocalTool(call.name, args);
          const elapsedMs = Date.now() - t0;

          await emit('tool_result', {
            round,
            id: callId,
            name: call.name,
            summary: toolExec.summary,
            result_preview: toolExec.preview,
            elapsed_ms: elapsedMs,
          });

          const fnResp = {
            name: call.name,
            response: toolExec.output,
          };
          if (call.id) {
            fnResp.id = call.id;
          }
          responseParts.push({ functionResponse: fnResp });
        }

        contents.push({
          role: 'user',
          parts: responseParts,
        });
        continue;
      }

      // No tool calls requested — inspect final text response
      const text = parts
        .filter((p) => typeof p?.text === 'string')
        .map((p) => p.text)
        .join('\n');

      const parsed = extractJsonFromText(text);
      if (parsed) {
        const check = normalizeAndValidateExtraction(parsed, injectionSignalsCount);
        if (check.valid) {
          validated = check;
          break;
        }
      }

      // Model returned prose or non-conforming JSON: push its turn and finalize with strict schema
      if (modelContent && parts.length > 0) {
        contents.push({ role: modelContent.role || 'model', parts });
      }
      break;
    }

    // Phase 2: Guaranteed Structured Output pass (without `tools`, with `responseJsonSchema`)
    if (!validated) {
      const finalRound = lastRound + 1;
      await emit('llm_call', { round: finalRound, model, phase: 'structured_output' });

      contents.push({
        role: 'user',
        parts: [
          {
            text: 'Return ONLY the final ExtractedAgencyBrief JSON object conforming strictly to the required JSON schema based on the brief and the tool results above.',
          },
        ],
      });

      const structuredData = await callGemini({
        apiKey,
        model,
        fetchImpl,
        signal: controller.signal,
        payload: {
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents,
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
            responseJsonSchema: GEMINI_RESPONSE_JSON_SCHEMA,
          },
        },
      });
      addUsage(usage, structuredData.usageMetadata);

      const parts = structuredData.candidates?.[0]?.content?.parts || [];
      const text = parts
        .filter((p) => typeof p?.text === 'string')
        .map((p) => p.text)
        .join('\n');

      const parsed = extractJsonFromText(text);
      const check = normalizeAndValidateExtraction(parsed, injectionSignalsCount);
      if (!check.valid) {
        const err = new Error(`Model output failed schema validation: ${(check.errors || []).join('; ')}`);
        err.code = 'SCHEMA_VALIDATION_FAILED';
        throw err;
      }
      validated = check;
    }

    return {
      extracted: validated.extracted,
      coercedIds: validated.coercedIds,
      usage,
      toolCallsCount,
    };
  } catch (err) {
    if (controller.signal.aborted || err?.name === 'AbortError') {
      const timeoutErr = new Error('The AI service timed out while processing the brief. Please try again.');
      timeoutErr.code = 'TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function formatSseEvent(eventName, payload) {
  return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function friendlyErrorPayload(err) {
  const code = err?.code || 'INTERNAL_ERROR';
  if (code === 'TIMEOUT') {
    return { code, message: 'The AI service timed out before finishing. Please try again.' };
  }
  if (code === 'GEMINI_RATE_LIMITED') {
    return { code, message: 'The AI model is temporarily busy (rate limit). Please wait a moment and try again.' };
  }
  if (code === 'SCHEMA_VALIDATION_FAILED') {
    return { code, message: 'The AI response could not be validated against the brief schema. Please try again.' };
  }
  if (code === 'GEMINI_API_ERROR') {
    return { code, message: 'Could not reach the live AI model right now. Please try again shortly.' };
  }
  return { code, message: 'Something went wrong while analyzing the brief. Please try again.' };
}

export async function handleRequest(request, env = {}, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const ctx = deps.ctx || null;
  const nowFn = deps.nowFn || (() => Date.now());

  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || '';
  const model = env.GEMINI_MODEL || DEFAULT_MODEL;
  const maxBriefChars = Number(env.MAX_BRIEF_CHARS || DEFAULT_MAX_BRIEF_CHARS);
  const maxToolRounds = Number(env.MAX_TOOL_ROUNDS || DEFAULT_MAX_TOOL_ROUNDS);
  const rateLimitPerMin = Number(env.RATE_LIMIT_PER_MIN || DEFAULT_RATE_LIMIT_PER_MIN);
  const dailyCap = Number(env.DAILY_CAP || DEFAULT_DAILY_CAP);
  const timeoutMs = Number(env.REQUEST_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);

  // Health check
  if (request.method === 'GET' && url.pathname === '/health') {
    return jsonResponse(
      {
        ok: true,
        model,
        rate_limit_per_min: rateLimitPerMin,
        daily_cap: dailyCap,
        max_brief_chars: maxBriefChars,
      },
      200,
      origin
    );
  }

  // Reject disallowed browser Origins strictly
  if (origin && !isAllowedOrigin(origin)) {
    return new Response(JSON.stringify({ code: 'CORS_FORBIDDEN', message: 'Origin not allowed.' }), {
      status: 403,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Vary: 'Origin',
      },
    });
  }

  if (request.method === 'OPTIONS') {
    if (!origin) {
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 204, headers: buildCorsHeaders(origin) });
  }

  if (url.pathname !== '/api/quote') {
    return jsonResponse({ code: 'NOT_FOUND', message: 'Endpoint not found.' }, 404, origin);
  }

  if (request.method !== 'POST') {
    return jsonResponse({ code: 'METHOD_NOT_ALLOWED', message: 'Use POST /api/quote.' }, 405, origin);
  }

  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      { code: 'MISSING_API_KEY', message: 'Live AI service is not configured yet.' },
      503,
      origin
    );
  }

  // Parse & validate request body
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ code: 'INVALID_JSON', message: 'Request body must be valid JSON.' }, 400, origin);
  }

  const rawBrief = typeof body?.brief === 'string' ? body.brief.trim() : '';
  if (!rawBrief) {
    return jsonResponse({ code: 'EMPTY_BRIEF', message: 'Please provide a client brief to analyze.' }, 400, origin);
  }
  if (rawBrief.length > maxBriefChars) {
    return jsonResponse(
      {
        code: 'BRIEF_TOO_LONG',
        message: `Brief exceeds the ${maxBriefChars.toLocaleString('en-US')}-character limit (received ${rawBrief.length.toLocaleString('en-US')}).`,
      },
      400,
      origin
    );
  }

  // 1. Per-IP rate limiting (Rate Limiting binding if present, else KV binding `QUOTA_KV`)
  const clientIp =
    request.headers.get('CF-Connecting-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
    'local';

  if (env.RATE_LIMITER && typeof env.RATE_LIMITER.limit === 'function') {
    const rl = await env.RATE_LIMITER.limit({ key: clientIp });
    if (!rl?.success) {
      return jsonResponse(
        {
          code: 'RATE_LIMITED',
          message: 'Too many requests in the last minute. Please wait a moment and try again.',
        },
        429,
        origin
      );
    }
  } else if (env.QUOTA_KV && typeof env.QUOTA_KV.get === 'function') {
    const epochMinute = Math.floor(nowFn() / 60000);
    const rlKey = `rl:${clientIp}:${epochMinute}`;
    const currentMin = Number((await env.QUOTA_KV.get(rlKey)) || 0);
    if (currentMin >= rateLimitPerMin) {
      return jsonResponse(
        {
          code: 'RATE_LIMITED',
          message: 'Too many requests in the last minute. Please wait a moment and try again.',
        },
        429,
        origin
      );
    }
    await env.QUOTA_KV.put(rlKey, String(currentMin + 1), { expirationTtl: 120 });
  }

  // 2. Global daily cap (KV binding `QUOTA_KV`)
  if (env.QUOTA_KV && typeof env.QUOTA_KV.get === 'function') {
    const utcDay = new Date(nowFn()).toISOString().slice(0, 10);
    const dayKey = `daily:${utcDay}`;
    const currentDay = Number((await env.QUOTA_KV.get(dayKey)) || 0);
    if (currentDay >= dailyCap) {
      return jsonResponse(
        {
          code: 'DAILY_CAP_REACHED',
          message: 'The daily live AI demo limit has been reached. You can still inspect a recorded sample result.',
        },
        429,
        origin
      );
    }
    await env.QUOTA_KV.put(dayKey, String(currentDay + 1), { expirationTtl: 172800 });
  }

  // 3. Stream live pipeline events over SSE
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();

  const emit = async (eventName, payload) => {
    await writer.write(encoder.encode(formatSseEvent(eventName, payload)));
  };

  const startedAt = nowFn();

  const pipelinePromise = (async () => {
    try {
      await emit('received', {
        brief_chars: rawBrief.length,
        ts_ms: nowFn(),
      });

      const scanStart = nowFn();
      const fencedBrief = fenceUntrustedBrief(rawBrief);
      const strippedTagsCount = (fencedBrief.match(/\[STRIPPED_TAG\]/g) || []).length;
      const signals = detectPromptInjectionSignals(rawBrief);

      await emit('injection_scan', {
        signals_count: signals.length,
        stripped_tags_count: strippedTagsCount,
        elapsed_ms: Math.max(1, nowFn() - scanStart),
      });

      const extraction = await runGeminiExtraction({
        fencedBrief,
        injectionSignalsCount: signals.length,
        apiKey: env.GEMINI_API_KEY,
        model,
        maxToolRounds,
        timeoutMs,
        fetchImpl,
        emit,
      });

      await emit('llm_output', {
        extracted: extraction.extracted,
        coerced_ids: extraction.coercedIds,
        validation_ok: true,
      });

      await emit('done', {
        model,
        latency_ms: Math.max(1, nowFn() - startedAt),
        input_tokens: extraction.usage.input_tokens,
        output_tokens: extraction.usage.output_tokens,
        total_tokens: extraction.usage.total_tokens,
        tool_calls_count: extraction.toolCallsCount,
      });
    } catch (err) {
      await emit('error', friendlyErrorPayload(err));
    } finally {
      await writer.close();
    }
  })();

  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(pipelinePromise);
  }

  return new Response(readable, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      ...buildCorsHeaders(origin),
    },
  });
}
