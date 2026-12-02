#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

console.log("Admin Financial Dashboard — HTML & UI Integrity Verification\n");

const htmlPath = path.join(__dirname, "../admin/index.html");
const cssPath = path.join(__dirname, "../admin/css/admin.css");
const jsPath = path.join(__dirname, "../admin/js/financial.js");

const html = fs.readFileSync(htmlPath, "utf8");
const css = fs.readFileSync(cssPath, "utf8");
const js = fs.readFileSync(jsPath, "utf8");

let passed = 0;
function pass(msg) {
  console.log(`  PASS  ${msg}`);
  passed += 1;
}

// 1. Navigation verification
assert.ok(html.includes('id="nav-tab-early-access"'), "Missing Early Access nav tab");
assert.ok(html.includes('id="nav-tab-financial"'), "Missing Financial nav tab");
pass("Main navigation tabs present (Early Access & Financial)");

// 2. Section isolation
assert.ok(html.includes('id="section-early-access"'), "Missing section-early-access container");
assert.ok(html.includes('id="section-financial"'), "Missing section-financial container");
pass("Early Access and Financial sections properly separated and contained");

// 3. Financial subtabs
assert.ok(html.includes('id="subtab-financial-overview"'), "Missing Overview subtab");
assert.ok(html.includes('id="subtab-financial-transactions"'), "Missing Transactions subtab");
assert.ok(html.includes('id="subtab-financial-recurring"'), "Missing Recurring subtab");
assert.ok(html.includes('id="modal-recurring"'), "Missing recurring modal");
assert.ok(html.includes("<th>Next Date</th>"), "Recurring table must show Next Date column");
assert.ok(js.includes("nextDatePrimary"), "Recurring table renderer must display next scheduled date");
pass("All three financial subviews defined in sub-navigation");
pass("All three financial subviews defined in sub-navigation");

// 4. KPI Performance elements
assert.ok(html.includes('id="kpi-installs"'), "Missing Total Installs KPI");
assert.ok(html.includes('id="kpi-d7"'), "Missing D7 Retention KPI");
assert.ok(html.includes('id="kpi-d30"'), "Missing D30 Retention KPI");
assert.ok(html.includes('id="kpi-mrr"'), "Missing Active MRR KPI");
pass("Top 4 KPI performance cards verified (Installs, D7, D30, MRR)");

// 5. Financial Summary & Status pills
assert.ok(html.includes('id="summary-revenue"'), "Missing recognized revenue element");
assert.ok(html.includes('id="summary-expenses"'), "Missing recognized expenses element");
assert.ok(html.includes('id="summary-net-profit"'), "Missing recognized net profit element");
assert.ok(html.includes('id="sb-rev-paid"'), "Missing realized status element");
assert.ok(html.includes('id="sb-rev-pending"'), "Missing pending status element");
assert.ok(html.includes('id="sb-rev-scheduled"'), "Missing scheduled status element");
assert.ok(html.includes('id="sb-rev-refunded"'), "Missing refunded status element");
pass("Realized financial performance and realization status breakdown verified");

// 6. SVG Chart containers
assert.ok(html.includes('id="chart-revenue-expenses"'), "Missing Revenue vs Expenses chart");
assert.ok(html.includes('id="chart-net-profit"'), "Missing Net Profit trend chart");
assert.ok(html.includes('id="chart-installations"'), "Missing App Installations chart");
assert.ok(html.includes('id="chart-retention"'), "Missing Cohort Retention chart");
pass("All 4 interactive SVG chart containers present");

// 7. Freshness indicators
assert.ok(html.includes('id="freshness-shopify-status"'), "Missing Shopify freshness status");
assert.ok(html.includes('id="freshness-play-status"'), "Missing Google Play freshness status");
assert.ok(html.includes('id="freshness-analytics-status"'), "Missing Firebase Analytics freshness status");
pass("Data freshness indicators for Shopify, Google Play, and Firebase Analytics verified");

// 8. Modals
assert.ok(html.includes('id="modal-transaction"'), "Missing transaction modal");
assert.ok(html.includes('id="modal-recurring"'), "Missing recurring modal");
assert.ok(html.includes('id="modal-void-confirm"'), "Missing void confirmation modal");
assert.ok(html.includes('id="modal-reauth"'), "Missing step-up reauthentication modal");
pass("All 4 administrative modals verified (Transaction, Recurring, Void, Reauth)");

// 9. CSS Styling verification
assert.ok(css.includes(".nav-tabs"), "Missing .nav-tabs in CSS");
assert.ok(css.includes(".kpi-card"), "Missing .kpi-card in CSS");
assert.ok(css.includes(".chart-svg"), "Missing .chart-svg in CSS");
assert.ok(css.includes(".period-switcher"), "Missing .period-switcher in CSS");
assert.ok(css.includes("border-radius: 25px"), "User 25px border-radius must be preserved");
pass("CSS styling consistent with design system and preserves user's 25px border radius");

// 10. Shopify Integration Actions & OAuth Callback Handling
assert.ok(html.includes('id="btn-connect-shopify"'), "Missing Connect Shopify button");
assert.ok(html.includes('id="btn-sync-shopify"'), "Missing Sync Shopify button");
assert.ok(js.includes('btn-connect-shopify'), "Missing Connect Shopify event listener in financial.js");
assert.ok(js.includes('/financial/shopify/auth'), "Missing /financial/shopify/auth endpoint invocation");
assert.ok(js.includes('checkShopifyOAuthCallback'), "Missing checkShopifyOAuthCallback function");
assert.ok(js.includes('shopify') && js.includes('connected'), "Missing shopify=connected parameter handling");
pass("Shopify OAuth connect button, endpoint handler, and callback return detection verified");

// 11. Google Play Integration Actions
assert.ok(html.includes('id="btn-sync-play"'), "Missing Sync Google Play button in index.html");
assert.ok(js.includes('btn-sync-play'), "Missing Sync Google Play event listener in financial.js");
assert.ok(js.includes('/financial/play/sync'), "Missing /financial/play/sync endpoint invocation in financial.js");
pass("Google Play sync button, event listener, and endpoint invocation verified");

// 12. Transaction Modal Live Preview Scope & Invocation
(async function testTransactionModalLivePreview() {
  // Static scope check
  assert.ok(
    /export\s+function\s+updateTxPreview\s*\(/.test(js),
    "updateTxPreview must be exported at module scope, not nested inside setupEventListeners"
  );
  assert.ok(
    js.includes("updateTxPreview();"),
    "openTransactionModal must invoke updateTxPreview() on open"
  );

  // Runtime execution check in simulated DOM
  const listeners = {};
  function makeEl(extra = {}) {
    return {
      id: extra.id || "",
      value: extra.value || "",
      textContent: "",
      dataset: {},
      style: {},
      addEventListener(evt, fn) { listeners[`${this.id}:${evt}`] = fn; },
      classList: { add() {}, remove() {} },
      reset() {},
      showModal() {},
      close() {},
      ...extra,
    };
  }

  const elements = {};
  [
    "modal-transaction", "modal-tx-title", "tx-form", "tx-type", "tx-desc",
    "tx-amount", "tx-currency", "tx-rate", "tx-ils-preview", "tx-category",
    "tx-date", "tx-status", "tx-notes", "btn-add-revenue", "btn-add-expense"
  ].forEach((id) => {
    elements[id] = makeEl({ id });
  });

  globalThis.document = {
    getElementById(id) {
      if (!elements[id]) elements[id] = makeEl({ id });
      return elements[id];
    },
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
  };
  globalThis.window = {
    CRP_WORKER_URL: "",
    location: { search: "" },
    addEventListener() {},
  };
  globalThis.Event = class Event {};
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ ok: true, summary: {}, transactions: [], recurring: [] }),
  });

  const mod = await import(path.resolve(__dirname, "../admin/js/financial.js"));
  mod.initFinancial({ currentUser: { getIdToken: async () => "mock-token" } }, "https://example.com");

  // Verify openTransactionModal runs via button click without ReferenceError
  assert.doesNotThrow(() => {
    listeners["btn-add-revenue:click"]();
  }, "Clicking Add Revenue button must not throw ReferenceError: updateTxPreview is not defined");

  assert.doesNotThrow(() => {
    listeners["btn-add-expense:click"]();
  }, "Clicking Add Expense button must not throw ReferenceError: updateTxPreview is not defined");

  // Verify openTransactionModal runs for Edit Transaction
  assert.doesNotThrow(() => {
    mod.openTransactionModal("revenue", {
      id: "tx_edit_test",
      type: "revenue",
      description: "CUBY Test",
      amount: 500,
      currency: "USD",
      exchangeRate: 3.7,
      category: "Hardware",
      transactionDate: "2026-11-25",
      status: "paid",
    });
  }, "Opening transaction modal for Edit must not throw ReferenceError: updateTxPreview is not defined");
  assert.equal(elements["modal-tx-title"].textContent, "Edit Transaction");
  assert.equal(elements["tx-form"].dataset.editId, "tx_edit_test");
  assert.equal(elements["tx-ils-preview"].textContent, "Converts to ₪1,850.00 (@ 3.7 ILS/USD)");

  // Verify live preview reacts to ILS and foreign currency input
  elements["tx-currency"].value = "ILS";
  elements["tx-rate"].value = "1.0";
  elements["tx-rate"].disabled = true;
  elements["tx-amount"].value = "100";
  listeners["tx-amount:input"]();
  assert.equal(elements["tx-ils-preview"].textContent, "Converts to ₪100.00");

  elements["tx-currency"].value = "USD";
  listeners["tx-currency:change"]({ target: { value: "USD" } });
  assert.ok(
    elements["tx-ils-preview"].textContent.includes("Requires confirmed exchange rate for USD"),
    "Foreign currency without exchange rate must prompt for confirmed rate"
  );

  elements["tx-rate"].value = "3.75";
  listeners["tx-rate:input"]();
  assert.ok(
    elements["tx-ils-preview"].textContent.includes("₪375.00"),
    "Entering exchange rate must update converted ILS preview"
  );

  pass("Transaction modal live preview scoping and interactive behavior verified");

  console.log(`\nALL ${passed} UI & INTEGRITY CHECKS PASSED.`);
})().catch((err) => {
  console.error("\nTEST SUITE FAILED:\n", err);
  process.exit(1);
});


