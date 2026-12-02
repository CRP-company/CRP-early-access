import { describe, it, expect } from "vitest";
import {
  getDaysInMonth,
  addMonthsClamped,
  getDueOccurrencesForDefinition,
  generateRecurringOccurrences,
  computeNextScheduledDate,
  getDueRecurringExpensePromotions,
} from "../src/recurring-engine.js";

describe("Recurring Transaction Engine", () => {
  it("accurately computes days in month including leap years", () => {
    expect(getDaysInMonth(2026, 2)).toBe(28); // Not leap
    expect(getDaysInMonth(2024, 2)).toBe(29); // Leap year
    expect(getDaysInMonth(2028, 2)).toBe(29); // Leap year
    expect(getDaysInMonth(2026, 1)).toBe(31);
    expect(getDaysInMonth(2026, 4)).toBe(30);
  });

  it("handles month-end clamping (e.g. Jan 31 -> Feb 28 -> Mar 31)", () => {
    const jan31 = new Date("2026-01-31T00:00:00Z");
    const feb = addMonthsClamped(jan31, 1, 31);
    expect(feb.toISOString().split("T")[0]).toBe("2026-02-28");

    const mar = addMonthsClamped(jan31, 2, 31);
    expect(mar.toISOString().split("T")[0]).toBe("2026-03-31");

    const apr = addMonthsClamped(jan31, 3, 31);
    expect(apr.toISOString().split("T")[0]).toBe("2026-04-30");
  });

  it("generates monthly occurrences up to horizon date", () => {
    const rec = {
      id: "rec_firebase",
      type: "expense",
      description: "Firebase Subscription",
      amount: 150,
      currency: "ILS",
      amountILS: 150,
      frequency: "monthly",
      startDate: "2026-08-01",
      status: "active",
    };

    const occurrences = getDueOccurrencesForDefinition(rec, "2026-11-01");
    // Should have Aug, Sep, Oct, Nov = 4 occurrences
    expect(occurrences).toHaveLength(4);
    expect(occurrences[0].periodKey).toBe("2026-08");
    expect(occurrences[0].occurrenceId).toBe("occ_rec_firebase_2026-08");
    expect(occurrences[3].periodKey).toBe("2026-11");
    expect(occurrences[3].occurrenceId).toBe("occ_rec_firebase_2026-11");
  });

  it("generates weekly, quarterly, and annual occurrences properly", () => {
    // Weekly
    const recWeekly = {
      id: "rec_weekly",
      type: "revenue",
      frequency: "weekly",
      startDate: "2026-11-01",
      status: "active",
    };
    const weeklyOccs = getDueOccurrencesForDefinition(recWeekly, "2026-11-16");
    // 2026-11-01, 2026-11-08, 2026-11-15 = 3
    expect(weeklyOccs).toHaveLength(3);

    // Quarterly
    const recQ = {
      id: "rec_q",
      type: "expense",
      frequency: "quarterly",
      startDate: "2026-01-01",
      status: "active",
    };
    const qOccs = getDueOccurrencesForDefinition(recQ, "2026-07-01");
    // Q1, Q2, Q3 = 3
    expect(qOccs).toHaveLength(3);
    expect(qOccs[0].periodKey).toBe("2026-Q1");
    expect(qOccs[1].periodKey).toBe("2026-Q2");
    expect(qOccs[2].periodKey).toBe("2026-Q3");

    // Annual
    const recAnnual = {
      id: "rec_annual",
      type: "expense",
      frequency: "annually",
      startDate: "2024-05-10",
      status: "active",
    };
    const annOccs = getDueOccurrencesForDefinition(recAnnual, "2026-06-01");
    // 2024, 2025, 2026 = 3
    expect(annOccs).toHaveLength(3);
    expect(annOccs[0].periodKey).toBe("2024");
    expect(annOccs[2].periodKey).toBe("2026");
  });

  it("respects paused and ended statuses (generates zero occurrences)", () => {
    const paused = {
      id: "rec_p",
      startDate: "2026-01-01",
      frequency: "monthly",
      status: "paused",
    };
    expect(getDueOccurrencesForDefinition(paused, "2026-11-01")).toHaveLength(0);

    const ended = {
      id: "rec_e",
      startDate: "2026-01-01",
      frequency: "monthly",
      status: "ended",
    };
    expect(getDueOccurrencesForDefinition(ended, "2026-11-01")).toHaveLength(0);
  });

  it("respects optional endDate", () => {
    const rec = {
      id: "rec_term",
      frequency: "monthly",
      startDate: "2026-01-01",
      endDate: "2026-03-15",
      status: "active",
    };
    const occs = getDueOccurrencesForDefinition(rec, "2026-12-31");
    // Jan, Feb, Mar = 3
    expect(occs).toHaveLength(3);
    expect(occs[2].periodKey).toBe("2026-03");
  });

  it("generates transactions idempotently without duplicates", () => {
    const recs = [
      {
        id: "rec_hosting",
        type: "expense",
        description: "Cloudflare Workers Paid",
        amount: 20,
        currency: "USD",
        exchangeRate: 3.65,
        amountILS: 73,
        frequency: "monthly",
        startDate: "2026-09-01",
        status: "active",
      },
    ];

    const horizon = "2026-11-05";

    // First run
    const batch1 = generateRecurringOccurrences(recs, [], horizon);
    // Sep, Oct, Nov = 3
    expect(batch1).toHaveLength(3);
    expect(batch1[0].id).toBe("occ_rec_hosting_2026-09");
    expect(batch1[0].status).toBe("paid"); // Due recurring expenses auto-recognize as paid
    expect(batch1[0].autoRecognized).toBe(true);
    expect(batch1[0].rateConfirmed).toBe(true);

    // Second run with existing transactions
    const batch2 = generateRecurringOccurrences(recs, batch1, horizon);
    expect(batch2).toHaveLength(0); // Strictly zero duplicates!
  });

  it("supports daily and yearly frequencies alongside weekly, monthly, quarterly, and annually", () => {
    const dailyRec = {
      id: "rec_daily",
      type: "expense",
      description: "Daily Proxy",
      amount: 5,
      currency: "ILS",
      amountILS: 5,
      frequency: "daily",
      startDate: "2026-12-01",
      status: "active",
    };
    const dailyOccs = getDueOccurrencesForDefinition(dailyRec, "2026-12-03");
    expect(dailyOccs).toHaveLength(3);
    expect(dailyOccs.map((o) => o.dueDate)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);

    const yearlyRec = {
      id: "rec_yearly",
      type: "expense",
      description: "Domain Renewal",
      amount: 60,
      currency: "ILS",
      amountILS: 60,
      frequency: "yearly",
      startDate: "2025-12-02",
      status: "active",
    };
    const yearlyOccs = getDueOccurrencesForDefinition(yearlyRec, "2026-12-02");
    expect(yearlyOccs).toHaveLength(2);
    expect(yearlyOccs.map((o) => o.periodKey)).toEqual(["2025", "2026"]);
  });

  it("auto-recognizes due recurring expenses on their scheduled date and advances nextDate accurately", () => {
    const shopifyRule = {
      id: "rec_shopify_fee",
      type: "expense",
      description: "Shopify",
      amount: 16,
      currency: "ILS",
      exchangeRate: 1.0,
      amountILS: 16,
      frequency: "monthly",
      category: "Software",
      startDate: "2026-12-02",
      status: "active",
    };

    // Before scheduled date (2026-12-01): nothing due, nextDate is 2026-12-02
    expect(generateRecurringOccurrences([shopifyRule], [], "2026-12-01")).toHaveLength(0);
    expect(computeNextScheduledDate(shopifyRule, "2026-12-01", [])).toBe("2026-12-02");

    // On scheduled date (2026-12-02): generates paid expense and advances nextDate to 2027-01-02
    const decBatch = generateRecurringOccurrences([shopifyRule], [], "2026-12-02");
    expect(decBatch).toHaveLength(1);
    expect(decBatch[0]).toMatchObject({
      id: "occ_rec_shopify_fee_2026-12",
      type: "expense",
      amount: 16,
      amountILS: 16,
      status: "paid",
      transactionDate: "2026-12-02",
      recurringId: "rec_shopify_fee",
      source: "recurring",
    });
    expect(computeNextScheduledDate(shopifyRule, "2026-12-02", decBatch)).toBe("2027-01-02");

    // Running again later in December produces 0 duplicates
    expect(generateRecurringOccurrences([shopifyRule], decBatch, "2026-12-20")).toHaveLength(0);

    // Next month (2027-01-02): generates January occurrence and advances nextDate to 2027-02-02
    const janBatch = generateRecurringOccurrences([shopifyRule], decBatch, "2027-01-02");
    expect(janBatch).toHaveLength(1);
    expect(janBatch[0]).toMatchObject({
      id: "occ_rec_shopify_fee_2027-01",
      amountILS: 16,
      status: "paid",
      transactionDate: "2027-01-02",
    });
    expect(computeNextScheduledDate(shopifyRule, "2027-01-02", [...decBatch, ...janBatch])).toBe(
      "2027-02-02",
    );
  });

  it("keeps recurring revenue as pending while promoting stuck due recurring expenses", () => {
    const revRule = {
      id: "rec_rev",
      type: "revenue",
      description: "Retainer",
      amount: 500,
      currency: "ILS",
      amountILS: 500,
      frequency: "monthly",
      startDate: "2026-12-02",
      status: "active",
    };
    const revBatch = generateRecurringOccurrences([revRule], [], "2026-12-02");
    expect(revBatch).toHaveLength(1);
    expect(revBatch[0].status).toBe("pending");

    const existingTxs = [
      {
        id: "occ_rec_1_2026-12",
        source: "recurring",
        type: "expense",
        status: "pending",
        amountILS: 16,
        transactionDate: "2026-12-02",
      },
      {
        id: "occ_rec_voided_2026-12",
        source: "recurring",
        type: "expense",
        status: "cancelled",
        amountILS: 16,
        transactionDate: "2026-12-02",
      },
      {
        id: "occ_rec_manual_2026-12",
        source: "recurring",
        type: "expense",
        status: "pending",
        amountILS: 16,
        transactionDate: "2026-12-02",
        updatedBy: "owner@crp.com",
      },
    ];
    const promotions = getDueRecurringExpensePromotions(existingTxs, "2026-12-02");
    expect(promotions.map((t) => t.id)).toEqual(["occ_rec_1_2026-12"]);
  });
});

