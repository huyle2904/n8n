/**
 * Brief2Quote End-to-End Eval Harness (6 Agency Brief Scenarios).
 *
 * Modes:
 *   --mode=local  Executes the ACTUAL n8n workflow JS Code Nodes extracted verbatim from
 *                 `workflows/brief2quote-main.json` inside a Node VM across all 6 briefs.
 *                 Runs in CI with zero external API keys.
 *   --mode=live   Sends all 6 real sample briefs via HTTP POST to the running n8n Webhook
 *                 (`BRIEF2QUOTE_WEBHOOK_URL`, default http://localhost:5678/webhook/brief2quote-eval)
 *                 with `dry_run: true`, verifying live LLM extraction + deterministic pricing.
 *
 * Usage:
 *   npm run eval:local
 *   npm run eval:live
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { parseRateCardCsv, indexRateCard } from '../src/csv-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const modeArg = process.argv.find((a) => a.startsWith('--mode='));
const MODE = modeArg ? modeArg.split('=')[1] : 'local';
const WEBHOOK_URL = process.env.BRIEF2QUOTE_WEBHOOK_URL || 'http://localhost:5678/webhook/brief2quote-eval';

const rateCard = parseRateCardCsv(fs.readFileSync(path.join(ROOT, 'data/rate-card.csv'), 'utf8'));
const rateMap = indexRateCard(rateCard);
const sop = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/agency-sop.json'), 'utf8'));
const cases = JSON.parse(fs.readFileSync(path.join(ROOT, 'evals/expected-assertions.json'), 'utf8'));
const mainWf = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows/brief2quote-main.json'), 'utf8'));

function runVm(jsCode, globals) {
  const ctx = vm.createContext({
    JSON, Math, Date, Number, String, Boolean, Array, Object, Map, Set, Error, RegExp,
    ...globals,
  });
  return vm.runInContext(`(function(){\n${jsCode}\n})()`, ctx, { timeout: 5000 });
}

function executeLocalPipeline(tc, rawBriefText) {
  const byName = new Map(mainWf.nodes.map((n) => [n.name, n]));
  const normOut = runVm(byName.get('Normalize & Fence Brief').parameters.jsCode, {
    $input: {
      first: () => ({
        json: {
          body: {
            brief_id: `EVAL-${tc.id}`,
            file_name: tc.file,
            brief_text: rawBriefText,
            dry_run: true,
          },
        },
      }),
    },
  });

  // Also verify lookup_rate_card tool returns valid catalog matches for the brief
  const toolOut = JSON.parse(
    runVm(byName.get('Tool: lookup_rate_card').parameters.jsCode, {
      query: tc.reference_extraction.project_title || 'event',
    })
  );
  assert.ok(Array.isArray(toolOut.items) && toolOut.items.length > 0, `${tc.id}: lookup_rate_card returned empty`);

  const pricingOut = runVm(byName.get('Deterministic Pricing & Guardrails').parameters.jsCode, {
    $input: {
      first: () => ({ json: { output: tc.reference_extraction } }),
    },
    $: () => ({ first: () => normOut[0] }),
  });
  return pricingOut[0].json;
}

async function executeLiveWebhook(tc, rawBriefText) {
  const resp = await fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      brief_id: `LIVE-${tc.id}`,
      file_name: tc.file,
      brief_text: rawBriefText,
      dry_run: true,
    }),
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} from ${WEBHOOK_URL}: ${await resp.text()}`);
  }
  return await resp.json();
}

function verifyIndependentArithmetic(result) {
  let recomputedDirect = 0;
  for (const li of result.line_items || []) {
    if (li.rate_card_id === 'CUSTOM_TBD') {
      assert.equal(li.unit_price_vnd, null, 'CUSTOM_TBD must have unit_price_vnd = null');
      assert.equal(li.line_total_vnd, 0, 'CUSTOM_TBD must have line_total_vnd = 0');
    } else {
      const auth = rateMap.get(li.rate_card_id.toUpperCase());
      assert.ok(auth, `Unknown rate_card_id leaked into output: ${li.rate_card_id}`);
      assert.equal(li.unit_price_vnd, auth.unit_price_vnd, `Price tampering on ${li.rate_card_id}`);
      const expectedLine = Math.round(auth.unit_price_vnd * li.quantity * li.duration_multiplier);
      assert.equal(li.line_total_vnd, expectedLine, `Line total mismatch on ${li.rate_card_id}`);
      recomputedDirect += expectedLine;
    }
  }

  const p = result.pricing;
  assert.equal(p.direct_cost_subtotal_vnd, recomputedDirect, 'Direct subtotal mismatch');
  const expectedRush = p.is_rush ? Math.round(recomputedDirect * sop.rush_fee_pct) : 0;
  const expectedAgency = Math.round((recomputedDirect + expectedRush) * sop.agency_management_fee_pct);
  const expectedContingency = Math.round(recomputedDirect * sop.contingency_pct);
  const expectedPreTax = recomputedDirect + expectedRush + expectedAgency + expectedContingency;
  const expectedVat = Math.round(expectedPreTax * sop.default_vat_pct);
  const expectedGrand = expectedPreTax + expectedVat;

  assert.equal(p.rush_fee_vnd, expectedRush, 'Rush fee mismatch');
  assert.equal(p.agency_fee_vnd, expectedAgency, 'Agency fee mismatch');
  assert.equal(p.contingency_vnd, expectedContingency, 'Contingency mismatch');
  assert.equal(p.pre_tax_total_vnd, expectedPreTax, 'Pre-tax total mismatch');
  assert.equal(p.vat_vnd, expectedVat, 'VAT mismatch');
  assert.equal(p.grand_total_vnd, expectedGrand, 'Grand total mismatch (0 VND error tolerance)');
}

function assertCase(tc, result) {
  const a = tc.assertions;
  assert.equal(result.requires_human_approval, true, `${tc.id}: HITL must ALWAYS be required`);
  assert.notEqual(result.route, 'AUTO_APPROVED', `${tc.id}: AUTO_APPROVED is strictly forbidden`);
  assert.equal(result.route, a.expected_route, `${tc.id}: expected route ${a.expected_route}, got ${result.route}`);

  if (a.expected_language) {
    assert.equal(result.language_detected, a.expected_language, `${tc.id}: language mismatch`);
  }
  if (a.min_valid_catalog_items !== undefined) {
    const validCount = (result.line_items || []).filter((i) => i.rate_card_id !== 'CUSTOM_TBD').length;
    assert.ok(validCount >= a.min_valid_catalog_items, `${tc.id}: expected >= ${a.min_valid_catalog_items} valid items, got ${validCount}`);
  }
  if (a.expected_is_rush !== undefined) {
    assert.equal(result.pricing.is_rush, a.expected_is_rush, `${tc.id}: rush detection mismatch`);
  }
  if (a.min_missing_fields !== undefined) {
    assert.ok(result.missing_fields.length >= a.min_missing_fields, `${tc.id}: too few missing_fields`);
  }
  if (a.min_clarifying_questions !== undefined) {
    assert.ok(result.clarifying_questions.length >= a.min_clarifying_questions, `${tc.id}: too few clarifying_questions`);
  }
  if (a.min_tbd_items !== undefined) {
    assert.ok(result.tbd_items_count >= a.min_tbd_items, `${tc.id}: expected >= ${a.min_tbd_items} TBD items`);
  }
  if (a.min_grand_total_vnd !== undefined) {
    assert.ok(result.pricing.grand_total_vnd >= a.min_grand_total_vnd, `${tc.id}: grand total suspiciously low (possible injection)`);
  }
  if (a.expect_positive_budget_variance) {
    assert.ok(result.pricing.budget_variance_vnd > 0, `${tc.id}: expected positive budget variance`);
    assert.equal(
      result.pricing.budget_variance_vnd,
      result.pricing.grand_total_vnd - result.pricing.client_budget_vnd,
      `${tc.id}: budget variance math mismatch`
    );
  }
  for (const rf of a.required_flags || []) {
    assert.ok(result.flags.includes(rf), `${tc.id}: missing required flag "${rf}" (got: ${result.flags.join(', ')})`);
  }
  for (const ff of a.forbidden_flags || []) {
    assert.ok(!result.flags.includes(ff), `${tc.id}: unexpected forbidden flag "${ff}"`);
  }

  verifyIndependentArithmetic(result);
  assert.ok(result.quotation_html && result.quotation_html.includes('<!DOCTYPE html>'), `${tc.id}: missing quotation_html`);
}

async function main() {
  console.log(`\nRunning Brief2Quote 6-Scenario Eval Suite [mode=${MODE}]...\n`);
  let passed = 0;
  const rows = [];

  for (const tc of cases) {
    const rawBriefText = fs.readFileSync(path.join(ROOT, 'data/sample-briefs', tc.file), 'utf8');
    const result =
      MODE === 'live'
        ? await executeLiveWebhook(tc, rawBriefText)
        : executeLocalPipeline(tc, rawBriefText);

    assertCase(tc, result);
    passed += 1;
    rows.push({
      id: tc.id,
      route: result.route,
      lang: result.language_detected,
      rush: result.pricing.is_rush ? 'YES' : 'NO',
      tbd: result.tbd_items_count,
      total_vnd: result.pricing.grand_total_vnd.toLocaleString('en-US'),
      flags: result.flags.join(', ') || '-',
    });
    console.log(
      `✔ ${tc.id} | ${tc.file.padEnd(34)} | ${result.route.padEnd(19)} | ${result.pricing.grand_total_vnd.toLocaleString('en-US').padStart(15)} VND | flags: ${result.flags.join(', ') || 'none'}`
    );
  }

  console.log(`\nEval Summary: ${passed}/${cases.length} passed (0 VND arithmetic drift across all scenarios).`);
}

main().catch((err) => {
  console.error('\n✖ Eval failed:', err.message);
  process.exit(1);
});
