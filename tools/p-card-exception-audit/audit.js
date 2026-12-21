// P-Card Exception Audit: pure browser-side ES module port of pilot-p-card-exception-audit-01/lib/audit.js.
// Zero dependencies, zero network calls.

export const REASONS = {
  OVER_TXN_LIMIT: 'Over single-transaction limit',
  OVER_MONTHLY_LIMIT: 'Over card monthly limit',
  SPLIT_PURCHASE: 'Possible split purchase',
  MISSING_RECEIPT: 'Missing receipt past grace period',
  BLOCKED_CATEGORY: 'Blocked merchant category',
  UNEXPLAINED_OFF_DAY: 'Weekend or holiday charge with no note',
  AFTER_END_DATE: 'Charge after cardholder end date',
  DUPLICATE_CHARGE: 'Duplicate charge'
};

export function offDay(date, holidays) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return day === 0 || day === 6 || holidays.has(date);
}

export function receiptDeadline(date, days, holidays) {
  const cursor = new Date(date + 'T00:00:00Z');
  let remaining = Math.max(0, Math.floor(days));
  while (remaining > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (!offDay(cursor.toISOString().slice(0, 10), holidays)) remaining--;
  }
  return cursor.toISOString().slice(0, 10);
}

function fmtDollars(cents) {
  return (cents < 0 ? '-' : '') + '$' + (Math.abs(cents) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

export function audit(data) {
  const { policy, cardholders } = data;
  const cards = new Map(cardholders.map(card => [card.cardId, card]));
  const holidays = new Set((data.holidays || []).map(row => typeof row === 'string' ? row : row.date));
  const blocked = new Set((policy.blockedCategories || []).map(c => c.toLowerCase()));
  const groups = new Map();
  const months = new Map();
  const duplicates = new Map();
  const flags = [];

  const transactions = [...data.transactions].sort((a, b) =>
    (a.date + a.time + a.id).localeCompare(b.date + b.time + b.id, 'en')
  );

  const flag = (txn, card, reason, evidence, totalCents = null) =>
    flags.push({
      ...txn,
      cardName: card?.name || txn.cardId,
      department: card?.department || '',
      reason,
      evidence,
      totalCents
    });

  let totalSpendCents = 0;

  for (const txn of transactions) {
    const { cardId, date, time, merchant, category, cents, receipt, note } = txn;
    const card = cards.get(cardId);
    if (!card) continue;
    totalSpendCents += cents;

    const month = date.slice(0, 7);
    const monthKey = JSON.stringify([cardId, month]);
    const summary = months.get(monthKey) ?? {
      cardId,
      cardName: card.name || cardId,
      department: card.department || '',
      month,
      count: 0,
      cents: 0,
      monthlyLimit: card.monthlyLimit,
      exceptions: 0
    };
    summary.count++;
    summary.cents += cents;
    months.set(monthKey, summary);

    if (policy.transactionLimit > 0 && cents > policy.transactionLimit) {
      flag(txn, card, 'OVER_TXN_LIMIT', `${fmtDollars(cents)} exceeds ${fmtDollars(policy.transactionLimit)} transaction limit`, cents);
    }
    if (card.monthlyLimit > 0 && summary.cents > card.monthlyLimit) {
      flag(txn, card, 'OVER_MONTHLY_LIMIT', `${month} running spend ${fmtDollars(summary.cents)} exceeds ${fmtDollars(card.monthlyLimit)} monthly limit`, summary.cents);
    }
    if (!receipt && policy.asOf && date <= policy.asOf) {
      const deadline = receiptDeadline(date, policy.receiptGrace, holidays);
      if (policy.asOf > deadline) {
        flag(txn, card, 'MISSING_RECEIPT', `Receipt due ${deadline}, reviewed ${policy.asOf}`);
      }
    }
    if (category && blocked.has(category.toLowerCase())) {
      flag(txn, card, 'BLOCKED_CATEGORY', `Blocked category: ${category}`);
    }
    if (offDay(date, holidays) && !(note || '').trim()) {
      flag(txn, card, 'UNEXPLAINED_OFF_DAY', `${date} is a weekend or listed holiday and has no note`);
    }
    if (card.endDate && date > card.endDate) {
      flag(txn, card, 'AFTER_END_DATE', `Charge on ${date} is after cardholder end date ${card.endDate}`);
    }

    const groupKey = JSON.stringify([cardId, merchant.toLowerCase(), date]);
    const group = groups.get(groupKey) ?? [];
    const duplicateKey = JSON.stringify([groupKey, time, cents]);
    if (duplicates.has(duplicateKey)) {
      flag(txn, card, 'DUPLICATE_CHARGE', `Matches ${duplicates.get(duplicateKey)} on card, merchant, date, time and amount`);
    } else {
      duplicates.set(duplicateKey, txn.id);
    }
    group.push(txn);
    groups.set(groupKey, group);
  }

  const splits = [];
  if (policy.transactionLimit > 0) {
    for (const group of groups.values()) {
      const total = group.reduce((sum, txn) => sum + txn.cents, 0);
      if (group.length < 2 || total <= policy.transactionLimit) continue;
      const ids = group.map(txn => txn.id);
      splits.push({
        cardId: group[0].cardId,
        merchant: group[0].merchant,
        date: group[0].date,
        ids,
        totalCents: total
      });
      for (const txn of group) {
        const card = cards.get(txn.cardId);
        flag(txn, card, 'SPLIT_PURCHASE', `${ids.join(', ')} total ${fmtDollars(total)}, limit ${fmtDollars(policy.transactionLimit)}`, total);
      }
    }
  }

  for (const f of flags) {
    const s = months.get(JSON.stringify([f.cardId, f.date.slice(0, 7)]));
    if (s) s.exceptions++;
  }

  const flaggedTxnIds = new Set(flags.map(f => f.id));
  let flaggedSpendCents = 0;
  for (const txn of transactions) {
    if (flaggedTxnIds.has(txn.id)) flaggedSpendCents += txn.cents;
  }

  const summaries = [...months.values()].sort((a, b) =>
    (a.month + a.cardId).localeCompare(b.month + b.cardId, 'en')
  );

  return {
    flags,
    splits,
    summaries,
    totalSpendCents,
    flaggedTxnCount: flaggedTxnIds.size,
    flaggedSpendCents
  };
}
