/**
 * Recurring Transaction Engine for CRP Admin.
 *
 * Handles:
 * - Deterministic period key generation (daily, weekly, monthly, quarterly, annually/yearly)
 * - Leap years and month-end dates (e.g. Jan 31 -> Feb 28/29 -> Mar 31)
 * - Idempotency (never generates duplicate occurrences for the same period)
 * - Asia/Jerusalem calendar handling
 * - MRR-equivalent normalization in ILS:
 *     - Daily: amount * 365 / 12
 *     - Weekly: amount * 52 / 12
 *     - Monthly: amount
 *     - Quarterly: amount / 3
 *     - Annually / Yearly: amount / 12
 * - Automatic recognition of due routine recurring expenses as "paid" on their scheduled date.
 * - Next scheduled date advancement (`computeNextScheduledDate`).
 */

export const TIMEZONE = "Asia/Jerusalem";

/**
 * Get YYYY-MM-DD in Asia/Jerusalem timezone.
 * @param {Date} [now]
 * @returns {string}
 */
export function getJerusalemDateString(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value || String(now.getUTCFullYear());
  const month =
    parts.find((p) => p.type === "month")?.value || String(now.getUTCMonth() + 1).padStart(2, "0");
  const day =
    parts.find((p) => p.type === "day")?.value || String(now.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Resolve a Date, string ("YYYY-MM-DD" / ISO), or nullish input to a canonical "YYYY-MM-DD" string.
 * @param {Date|string|null|undefined} input
 * @returns {string}
 */
export function resolveDateString(input) {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}/.test(input.trim())) {
    return input.trim().slice(0, 10);
  }
  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    return getJerusalemDateString(input);
  }
  return getJerusalemDateString(new Date());
}

/**
 * Normalize recurring frequency aliases (e.g. yearly -> annually).
 * @param {string} frequency
 * @returns {string}
 */
export function normalizeFrequency(frequency) {
  const freq = String(frequency || "monthly").trim().toLowerCase();
  return freq === "yearly" ? "annually" : freq;
}

/**
 * Calculate the Monthly Recurring Revenue / Expense (MRR) equivalent in ILS for a recurring definition.
 * @param {number} amountILS
 * @param {string} frequency "daily" | "weekly" | "monthly" | "quarterly" | "annually" | "yearly"
 * @returns {number}
 */
export function calculateMRREquivalent(amountILS, frequency) {
  const amount = Number(amountILS) || 0;
  const freq = normalizeFrequency(frequency);

  switch (freq) {
    case "daily":
      return Math.round(((amount * 365) / 12 + Number.EPSILON) * 100) / 100;
    case "weekly":
      return Math.round(((amount * 52) / 12 + Number.EPSILON) * 100) / 100;
    case "monthly":
      return Math.round((amount + Number.EPSILON) * 100) / 100;
    case "quarterly":
      return Math.round((amount / 3 + Number.EPSILON) * 100) / 100;
    case "annually":
      return Math.round((amount / 12 + Number.EPSILON) * 100) / 100;
    default:
      return amount;
  }
}

/**
 * Get days in a specific year and month (1-indexed month: 1=Jan, 12=Dec).
 * Properly accounts for leap years.
 */
export function getDaysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Format a UTC Date object to YYYY-MM-DD.
 */
function toDateString(d) {
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Add calendar months to a date preserving the day of month or pinning to month-end.
 * e.g. 2026-01-31 + 1 month => 2026-02-28 (or 29 in leap year).
 */
export function addMonthsClamped(baseDate, monthsToAdd, targetDay) {
  const y = baseDate.getUTCFullYear();
  const m = baseDate.getUTCMonth() + monthsToAdd; // 0-indexed
  const newYear = y + Math.floor(m / 12);
  const newMonth = ((m % 12) + 12) % 12; // 0-indexed

  const daysInNewMonth = getDaysInMonth(newYear, newMonth + 1);
  const day = Math.min(targetDay || baseDate.getUTCDate(), daysInNewMonth);

  return new Date(Date.UTC(newYear, newMonth, day));
}

/**
 * Format a single scheduled occurrence metadata from a Date and normalized frequency.
 */
function buildOccurrenceMeta(recurringId, currDate, freq) {
  const dateStr = toDateString(currDate);
  const year = currDate.getUTCFullYear();
  const month = String(currDate.getUTCMonth() + 1).padStart(2, "0");

  let periodKey = `${year}-${month}`;
  if (freq === "daily") {
    periodKey = `D_${dateStr}`;
  } else if (freq === "weekly") {
    periodKey = `W_${dateStr}`;
  } else if (freq === "quarterly") {
    const q = Math.floor(currDate.getUTCMonth() / 3) + 1;
    periodKey = `${year}-Q${q}`;
  } else if (freq === "annually") {
    periodKey = `${year}`;
  }

  return {
    periodKey,
    dueDate: dateStr,
    occurrenceId: `occ_${recurringId}_${periodKey}`,
  };
}

/**
 * Build an idempotency lookup set from existing transactions or a Set of IDs.
 */
export function buildExistingOccurrenceSet(existingTransactions = []) {
  if (existingTransactions instanceof Set) {
    return new Set(existingTransactions);
  }

  const existingSet = new Set();
  for (const t of existingTransactions || []) {
    if (!t) continue;
    if (t.id) existingSet.add(t.id);
    if (t.occurrenceId) existingSet.add(t.occurrenceId);
    const noteMatch = t.notes && String(t.notes).match(/occ_[a-zA-Z0-9_-]+/)?.[0];
    if (noteMatch) existingSet.add(noteMatch);

    const txDate = String(t.transactionDate || t.date || "").slice(0, 10);
    if (t.recurringId && txDate) {
      existingSet.add(`recurring_date:${t.recurringId}:${txDate}`);
      if (txDate.length >= 7) {
        existingSet.add(`recurring_month:${t.recurringId}:${txDate.slice(0, 7)}`);
      }
    }
  }
  return existingSet;
}

function hasOccurrenceBeenGenerated(existingSet, recId, occ, freq) {
  if (existingSet.has(occ.occurrenceId)) return true;
  if (existingSet.has(`recurring_date:${recId}:${occ.dueDate}`)) return true;
  if (freq === "monthly" && existingSet.has(`recurring_month:${recId}:${occ.periodKey}`)) return true;
  return false;
}

/**
 * Generate period keys and due dates for a recurring definition between its startDate
 * and a given horizonDate (inclusive).
 *
 * @param {object} recurring
 * @param {string} recurring.id
 * @param {string} recurring.frequency "daily" | "weekly" | "monthly" | "quarterly" | "annually" | "yearly"
 * @param {string} recurring.startDate "YYYY-MM-DD"
 * @param {string|null} [recurring.endDate] "YYYY-MM-DD"
 * @param {string} [recurring.status] "active" | "paused" | "ended"
 * @param {Date|string} horizonDate End boundary for occurrences to generate
 * @returns {Array<{periodKey: string, dueDate: string, occurrenceId: string}>}
 */
export function getDueOccurrencesForDefinition(recurring, horizonDate) {
  if (recurring.status === "paused" || recurring.status === "ended") {
    return [];
  }

  const startStr = resolveDateString(recurring.startDate || recurring.nextDate);
  const start = new Date(`${startStr}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) return [];

  const horizonStr = resolveDateString(horizonDate);
  const horizon = new Date(`${horizonStr}T23:59:59Z`);

  const endStr = recurring.endDate ? resolveDateString(recurring.endDate) : null;
  const endLimit = endStr ? new Date(`${endStr}T23:59:59Z`) : null;
  const effectiveEnd = endLimit && endLimit < horizon ? endLimit : horizon;

  if (start > effectiveEnd) return [];

  const occurrences = [];
  const freq = normalizeFrequency(recurring.frequency);
  const originalDay = start.getUTCDate();

  if (freq === "daily" || freq === "weekly") {
    const stepDays = freq === "daily" ? 1 : 7;
    let curr = new Date(start.getTime());
    while (curr <= effectiveEnd) {
      occurrences.push(buildOccurrenceMeta(recurring.id, curr, freq));
      curr = new Date(curr.getTime() + stepDays * 24 * 60 * 60 * 1000);
    }
  } else if (freq === "monthly" || freq === "quarterly" || freq === "annually") {
    const stepMonths = freq === "monthly" ? 1 : freq === "quarterly" ? 3 : 12;
    let monthOffset = 0;

    while (true) {
      const curr = addMonthsClamped(start, monthOffset, originalDay);
      if (curr > effectiveEnd) break;

      occurrences.push(buildOccurrenceMeta(recurring.id, curr, freq));
      monthOffset += stepMonths;
    }
  }

  return occurrences;
}

/**
 * Compute the next scheduled date for a recurring rule relative to `referenceDate`.
 * If `existingTransactions` is provided, skips occurrences already generated so an active rule
 * returns today's date if due & not yet generated, and advances to the next cycle once generated.
 *
 * @param {object} recurring
 * @param {Date|string} [referenceDate]
 * @param {Array<object>|Set<string>} [existingTransactions]
 * @returns {string|null} "YYYY-MM-DD" or null if ended / past endDate
 */
export function computeNextScheduledDate(
  recurring,
  referenceDate = new Date(),
  existingTransactions = null,
) {
  if (!recurring) return null;
  if (recurring.status === "ended") return null;
  if (recurring.status === "paused") {
    return recurring.nextDate || recurring.startDate || null;
  }

  const startStr = resolveDateString(recurring.startDate || recurring.nextDate);
  const start = new Date(`${startStr}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) return null;

  const refDateStr = resolveDateString(referenceDate);
  const endStr = recurring.endDate ? resolveDateString(recurring.endDate) : null;
  const freq = normalizeFrequency(recurring.frequency);
  const originalDay = start.getUTCDate();
  const existingSet = existingTransactions ? buildExistingOccurrenceSet(existingTransactions) : null;

  const MAX_ITERATIONS = 5000;
  const isEligibleNext = (occ) => {
    if (occ.dueDate > refDateStr) return true;
    if (existingSet && occ.dueDate === refDateStr) {
      return !hasOccurrenceBeenGenerated(existingSet, recurring.id, occ, freq);
    }
    return false;
  };

  if (freq === "daily" || freq === "weekly") {
    const stepDays = freq === "daily" ? 1 : 7;
    let curr = new Date(start.getTime());
    for (let i = 0; i < MAX_ITERATIONS; i += 1) {
      const occ = buildOccurrenceMeta(recurring.id, curr, freq);
      if (endStr && occ.dueDate > endStr) return null;
      if (isEligibleNext(occ)) return occ.dueDate;
      curr = new Date(curr.getTime() + stepDays * 24 * 60 * 60 * 1000);
    }
  } else if (freq === "monthly" || freq === "quarterly" || freq === "annually") {
    const stepMonths = freq === "monthly" ? 1 : freq === "quarterly" ? 3 : 12;
    let monthOffset = 0;

    for (let i = 0; i < MAX_ITERATIONS; i += 1) {
      const curr = addMonthsClamped(start, monthOffset, originalDay);
      const occ = buildOccurrenceMeta(recurring.id, curr, freq);
      if (endStr && occ.dueDate > endStr) return null;
      if (isEligibleNext(occ)) return occ.dueDate;
      monthOffset += stepMonths;
    }
  }

  return null;
}

/**
 * Generate transactions for all active recurring definitions up to horizonDate, skipping any
 * occurrence that already exists in existingTransactions or existingIds.
 *
 * Routine recurring expenses whose scheduled date has arrived (dueDate <= todayDateStr) are
 * automatically recognized with status `"paid"` so they immediately count toward Recognized Expenses
 * and Net Profit without manual confirmation.
 *
 * @param {Array<object>} recurringDefinitions
 * @param {Array<object>|Set<string>} existingTransactions Array of transactions or Set of IDs
 * @param {Date|string} [horizonDate] defaults to today (Asia/Jerusalem)
 * @param {{today?: Date|string}} [options]
 * @returns {Array<object>} New transaction objects to create
 */
export function generateRecurringOccurrences(
  recurringDefinitions,
  existingTransactions = [],
  horizonDate = new Date(),
  options = {},
) {
  const existingSet = buildExistingOccurrenceSet(existingTransactions);
  const horizonDateStr = resolveDateString(horizonDate);
  const todayDateStr = options.today ? resolveDateString(options.today) : horizonDateStr;

  const newTransactions = [];
  const nowIso = new Date().toISOString();

  for (const rec of recurringDefinitions || []) {
    if (rec.status !== "active") continue;

    const freq = normalizeFrequency(rec.frequency);
    const occurrences = getDueOccurrencesForDefinition(rec, horizonDateStr);

    const currency = String(rec.currency || "ILS").toUpperCase();
    const numericAmount = Number(rec.amount) || 0;
    const amountILS =
      rec.amountILS != null
        ? Number(rec.amountILS)
        : currency === "ILS"
          ? numericAmount
          : null;
    const rateConfirmed =
      currency === "ILS" ? true : rec.rateConfirmed !== false && amountILS != null;
    const rateSource =
      rec.rateSource || (currency === "ILS" ? "base_currency" : rateConfirmed ? "explicit" : "unconfirmed");

    for (const occ of occurrences) {
      if (hasOccurrenceBeenGenerated(existingSet, rec.id, occ, freq)) {
        continue; // Already generated — strictly idempotent
      }

      const isDueNow = occ.dueDate <= todayDateStr;
      let initialStatus;
      if (isDueNow) {
        // Routine recurring expenses are recognized automatically on their scheduled date.
        initialStatus = rec.type === "expense" && rateConfirmed && amountILS != null ? "paid" : "pending";
      } else {
        initialStatus = "scheduled";
      }

      newTransactions.push({
        id: occ.occurrenceId,
        type: rec.type, // 'revenue' or 'expense'
        description: `${rec.description} (${occ.periodKey})`,
        amount: numericAmount,
        currency,
        exchangeRate: rec.exchangeRate || 1.0,
        rateSource,
        rateConfirmed,
        amountILS,
        originalGrossAmount: numericAmount,
        originalGrossAmountILS: amountILS,
        totalRefunded: 0,
        totalRefundedILS: 0,
        netAmount: numericAmount,
        netAmountILS: amountILS,
        category: rec.category || "Other",
        source: "recurring",
        status: initialStatus,
        transactionDate: occ.dueDate,
        notes: `Generated occurrence ${occ.occurrenceId} from recurring rule "${rec.description}".`,
        recurringId: rec.id,
        periodKey: occ.periodKey,
        autoRecognized: initialStatus === "paid",
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      existingSet.add(occ.occurrenceId);
      existingSet.add(`recurring_date:${rec.id}:${occ.dueDate}`);
      if (freq === "monthly") {
        existingSet.add(`recurring_month:${rec.id}:${occ.periodKey}`);
      }
    }
  }

  return newTransactions;
}

/**
 * Identify existing recurring expense transactions that were left "scheduled" or unmodified
 * system-generated "pending" when their scheduled date has now arrived (<= todayDateStr).
 *
 * @param {Array<object>} existingTransactions
 * @param {Date|string} [todayDate]
 * @returns {Array<object>} Transactions that should be promoted to status "paid"
 */
export function getDueRecurringExpensePromotions(existingTransactions = [], todayDate = new Date()) {
  const todayDateStr = resolveDateString(todayDate);
  const toPromote = [];

  for (const t of existingTransactions || []) {
    if (!t || t.source !== "recurring" || t.type !== "expense") continue;
    const txDate = String(t.transactionDate || t.date || "").slice(0, 10);
    if (!txDate || txDate > todayDateStr) continue;

    const currency = String(t.currency || "ILS").toUpperCase();
    const hasConfirmedAmount =
      currency === "ILS"
        ? t.amountILS != null || t.amount != null
        : t.amountILS != null && t.rateConfirmed !== false;
    if (!hasConfirmedAmount) continue;

    if (t.status === "scheduled" || (t.status === "pending" && !t.updatedBy)) {
      toPromote.push(t);
    }
  }

  return toPromote;
}
