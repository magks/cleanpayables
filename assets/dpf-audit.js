export const defaults = { prefixes: ['INV', '#'], nearDays: 3 };
export const reasons = ['EXACT_DUP', 'NUMBER_VARIANT', 'VENDOR_ALIAS', 'NEAR_AMOUNT_DATE'];
export const metric = 'On 60 synthetic vendors and 1,200 paid invoices with 14 planted duplicate payments, all 14 are flagged with the correct reason, 0 legitimate payments are flagged, and the at-risk total matches the answer key to the cent, in factory sim (≥0.80, holdout ≥0.75).';

const compact = value => value.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
const zeros = value => value.replace(/^0+(?=.)/u, '');
const day = 86_400_000;

export function normalize(value, prefixes = defaults.prefixes) {
  let number = zeros(compact(value));
  const ordered = prefixes.map(compact).filter(Boolean).sort((a, b) => b.length - a.length);
  const prefix = ordered.find(candidate => number.startsWith(candidate) && number.length > candidate.length);
  if (prefix) number = number.slice(prefix.length);
  return zeros(number);
}

function onCadence(first, second, cadence) {
  const elapsed = (Date.parse(second) - Date.parse(first)) / day;
  if (elapsed <= 0) return false;
  if (cadence === 'weekly') return elapsed % 7 === 0;
  const [year, month, date] = first.split('-').map(Number);
  const [nextYear, nextMonth, nextDate] = second.split('-').map(Number);
  const months = (nextYear - year) * 12 + nextMonth - month;
  const interval = { monthly: 1, quarterly: 3, yearly: 12 }[cadence];
  const monthEnd = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  return months > 0 && months % interval === 0 && nextDate === Math.min(date, monthEnd);
}

function match(original, payment, nearDays) {
  if (original.normalized === payment.normalized) {
    if (original.invoiceNumber === payment.invoiceNumber) return 'EXACT_DUP';
    if (original.vendorId === payment.vendorId) return 'NUMBER_VARIANT';
    return 'VENDOR_ALIAS';
  }
  const elapsed = Math.abs(Date.parse(original.invoiceDate) - Date.parse(payment.invoiceDate)) / day;
  if (elapsed <= nearDays) return 'NEAR_AMOUNT_DATE';
}

export function audit(data) {
  const payees = new Map();
  const vendorPayee = new Map();
  for (const vendor of [...data.vendors].sort((a, b) => a.id.localeCompare(b.id, 'en'))) {
    const identity = JSON.stringify([vendor.remitId, vendor.taxLast4]);
    if (!payees.has(identity)) payees.set(identity, vendor);
    vendorPayee.set(vendor.id, payees.get(identity));
  }
  const rules = data.rules ?? defaults;
  const credits = new Map();
  const key = (vendorId, number) => JSON.stringify([vendorId, number]);
  for (const credit of data.credits) {
    const reference = key(credit.vendorId, normalize(credit.invoiceNumber, rules.prefixes));
    credits.set(reference, (credits.get(reference) ?? 0) + credit.amountCents);
  }
  const excluded = [];
  const buckets = new Map();
  const chronological = [...data.payments].sort((a, b) =>
    a.paymentDate.localeCompare(b.paymentDate) || a.id.localeCompare(b.id, 'en'));
  for (const payment of chronological) {
    const normalized = normalize(payment.invoiceNumber, rules.prefixes);
    const reference = key(payment.vendorId, normalized);
    const credit = credits.get(reference) ?? 0;
    let reason;
    if (payment.status !== 'paid') reason = payment.status.toUpperCase();
    else if (credit >= payment.amountCents) {
      reason = 'CREDIT_OFFSET';
      credits.set(reference, credit - payment.amountCents);
    }
    if (reason) {
      excluded.push({ payment, reason });
      continue;
    }
    const payee = vendorPayee.get(payment.vendorId);
    const bucket = key(payee.id, payment.amountCents);
    if (!buckets.has(bucket)) buckets.set(bucket, []);
    buckets.get(bucket).push({ ...payment, normalized, payee });
  }

  const flags = [];
  const groups = [];
  const totals = new Map();
  for (const payments of buckets.values()) {
    // A repeated invoice number is still eligible for review on a schedule.
    const recurring = new Set();
    const schedules = data.schedules.filter(schedule =>
      vendorPayee.get(schedule.vendorId).id === payments[0].payee.id &&
      schedule.amountCents === payments[0].amountCents);
    for (let i = 0; i < payments.length && schedules.length; i++) {
      const first = payments[i];
      for (const second of payments.slice(i + 1)) {
        if (first.normalized !== second.normalized && schedules.some(schedule =>
          onCadence(first.invoiceDate, second.invoiceDate, schedule.cadence))) {
          recurring.add(first.id);
          recurring.add(second.id);
        }
      }
    }
    const originals = [];
    for (const payment of payments) {
      if (recurring.has(payment.id) && !payments.some(other =>
        other.id !== payment.id && other.normalized === payment.normalized)) {
        excluded.push({ payment, reason: 'RECURRING_CADENCE' });
        continue;
      }
      let best;
      for (const group of originals) {
        const reason = match(group.original, payment, rules.nearDays);
        if (reason && (!best || reasons.indexOf(reason) < reasons.indexOf(best.reason))) {
          best = { group, reason };
        }
      }
      if (!best) {
        originals.push({ original: payment, flags: [] });
        continue;
      }
      const flag = { original: best.group.original, payment, reason: best.reason, amountCents: payment.amountCents };
      best.group.flags.push(flag);
      flags.push(flag);
      const { payee } = payment;
      const total = totals.get(payee.id) ?? { payee, count: 0, amountCents: 0 };
      total.count++;
      total.amountCents += payment.amountCents;
      totals.set(payee.id, total);
    }
    groups.push(...originals.filter(group => group.flags.length));
  }
  return {
    groups, flags, excluded, totals: [...totals.values()],
    amountCents: flags.reduce((sum, flag) => sum + flag.amountCents, 0)
  };
}

export function measure(result, key) {
  const expected = new Map(key?.duplicates.map(row => [row.id, row.reason]));
  const correct = result.flags.filter(flag => expected.get(flag.payment.id) === flag.reason).length;
  const legitimate = result.flags.filter(flag => !expected.has(flag.payment.id)).length;
  const target = key?.amountCents ?? null;
  return {
    correct, legitimate, target, amountCents: result.amountCents,
    pass: expected.size === 14 && correct === 14 && legitimate === 0 && result.amountCents === target
  };
}
