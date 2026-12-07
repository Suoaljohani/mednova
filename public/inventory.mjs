// Inventory control: batch recalls, stocktake counts, reorder levels and period reports.
// Pure functions over the shared state, used by the server and the browser-only preview.
import { active, clean, fail, newId, today, validDate } from './core.mjs';

const riyadhDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Riyadh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export const dayOf = at => {
  const t = new Date(at);
  return Number.isNaN(+t) ? '' : riyadhDay.format(t);
};
const days = (from, to) =>
  (Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 864e5;

/** Audit events a report reads; the database store loads only these for the period. */
export const REPORT_EVENTS = [
  'DISPENSE',
  'RECEIVE',
  'STOCK_COUNT',
  'STOCKTAKE',
  'RECALL',
  'RECALL_LIFT',
  'RECALL_BLOCK',
  'FEFO_BLOCK',
];
export const MAX_REPORT_DAYS = 366;
export const MAX_COUNT_ITEMS = 500;

const productOf = (s, productId) => s.stock.find(b => b.productId === productId);
const text = (v, max) => {
  const t = clean(v);
  return t.length > max ? null : t;
};

/** Packs that can be dispensed now for one product at one location. */
export const availableQty = (s, productId, location, date = today()) =>
  s.stock
    .filter(
      b => b.productId === productId && b.location === location && b.approved && active(b, date),
    )
    .reduce((n, b) => n + b.quantity, 0);

/** Products at or below their reorder level, most urgent first. */
export function lowStock(s, date = today()) {
  return (s.par || [])
    .filter(x => x.min > 0)
    .map(x => {
      const b = productOf(s, x.productId);
      return {
        productId: x.productId,
        location: x.location,
        name: b?.name || x.productId,
        nameAr: b?.nameAr || x.productId,
        strength: b?.strength || '',
        min: x.min,
        available: availableQty(s, x.productId, x.location, date),
      };
    })
    .filter(x => x.available <= x.min)
    .sort((a, b) => a.available / a.min - b.available / b.min || a.nameAr.localeCompare(b.nameAr));
}
/** The low-stock line for a product after a dispense, or null when stock is above its level. */
export function stockNote(s, productId, location, date = today()) {
  const x = lowStock(s, date).find(l => l.productId === productId && l.location === location);
  return x ? { available: x.available, min: x.min } : null;
}

export function savePar(s, p, actor, log) {
  const productId = clean(p.productId);
  if (!productOf(s, productId)) fail('UNKNOWN', 'الصنف غير موجود في المخزون.');
  const location = clean(p.location) || actor.location;
  const min = Number(p.min);
  if (!Number.isSafeInteger(min) || min < 0 || min > 100000)
    fail('INVALID', 'حد إعادة الطلب رقم صحيح من 0 إلى 100000.');
  s.par ||= [];
  const old = s.par.find(x => x.productId === productId && x.location === location) || null;
  if (old) s.par.splice(s.par.indexOf(old), 1);
  // Zero removes the level.
  const x = min > 0 ? { productId, location, min } : null;
  if (x) s.par.push(x);
  log('PAR_SET', {
    actor: actor.id,
    productId,
    location,
    before: old?.min ?? null,
    after: min || null,
  });
  return { par: x, low: stockNote(s, productId, location) };
}

/** Recall every batch of a product with this lot, at all locations. */
export function recall(s, p, actor, log) {
  const productId = clean(p.productId),
    lot = clean(p.lot);
  const reason = text(p.reason, 200),
    reference = text(p.reference, 80);
  if (!reason || reason.length < 3) fail('INVALID', 'اكتب سبب السحب.');
  if (reference === null) fail('INVALID', 'المرجع طويل جداً.');
  const matches = s.stock.filter(b => b.productId === productId && b.lot === lot);
  if (!matches.length) fail('UNKNOWN', 'لا توجد تشغيلة بهذا الصنف ورقم التشغيلة.');
  const open = matches.filter(b => b.status !== 'recalled');
  if (!open.length) fail('INVALID', 'هذه التشغيلة مسحوبة مسبقاً.');
  const at = new Date().toISOString();
  for (const b of open) {
    b.recall = { reason, reference, at, actor: actor.id, previousStatus: b.status };
    b.status = 'recalled';
  }
  const quantity = open.reduce((n, b) => n + b.quantity, 0);
  log('RECALL', {
    actor: actor.id,
    productId,
    name: open[0].nameAr,
    lot,
    reason,
    reference,
    batchIds: open.map(b => b.id),
    quantity,
  });
  return { recalled: open.length, quantity };
}

/**
 * End a recall. The batches return to "held", never straight to "active": the pharmacy
 * releases them deliberately from the batch form after checking them.
 */
export function liftRecall(s, p, actor, log) {
  const productId = clean(p.productId),
    lot = clean(p.lot);
  const reason = text(p.reason, 200);
  if (!reason || reason.length < 3) fail('INVALID', 'اكتب سبب إلغاء السحب.');
  const matches = s.stock.filter(
    b => b.productId === productId && b.lot === lot && b.status === 'recalled',
  );
  if (!matches.length) fail('UNKNOWN', 'لا توجد تشغيلة مسحوبة بهذا الصنف ورقم التشغيلة.');
  const at = new Date().toISOString();
  for (const b of matches) {
    b.recallLifted = { ...b.recall, liftedAt: at, liftedBy: actor.id, liftReason: reason };
    delete b.recall;
    b.status = 'held';
  }
  log('RECALL_LIFT', {
    actor: actor.id,
    productId,
    name: matches[0].nameAr,
    lot,
    reason,
    batchIds: matches.map(b => b.id),
  });
  return { lifted: matches.length };
}

/**
 * Record a physical count. Each line carries the quantity the counter saw on screen when
 * they started (`expected`); if stock moved since, that line must be counted again.
 */
export function stocktake(s, p, actor, log) {
  const items = Array.isArray(p.items) ? p.items : [];
  if (!items.length || items.length > MAX_COUNT_ITEMS)
    fail('INVALID', `أدخل من 1 إلى ${MAX_COUNT_ITEMS} سطر جرد.`);
  const countedBy = text(p.countedBy, 80);
  if (!countedBy || countedBy.length < 2) fail('INVALID', 'اكتب اسم من قام بالعد.');
  const reason = text(p.reason, 200);
  if (reason === null) fail('INVALID', 'سبب الفروقات طويل جداً.');
  const seen = new Set();
  const lines = items.map(i => {
    const b = s.stock.find(x => x.id === clean(i.batchId) && x.location === actor.location);
    if (!b) fail('UNKNOWN', 'تشغيلة غير موجودة في هذا الموقع.');
    if (seen.has(b.id)) fail('INVALID', 'تكررت التشغيلة نفسها في الجرد.');
    seen.add(b.id);
    const counted = Number(i.counted),
      expected = Number(i.expected);
    if (!Number.isSafeInteger(counted) || counted < 0 || counted > 1000000)
      fail('INVALID', `العدد غير صالح للتشغيلة ${b.lot}.`);
    if (expected !== b.quantity)
      fail(
        'CHANGED',
        `تغير رصيد ${b.nameAr} (${b.lot}) أثناء الجرد من ${i.expected} إلى ${b.quantity}. أعد عد هذه التشغيلة.`,
      );
    return { b, counted, variance: counted - b.quantity };
  });
  const changed = lines.filter(l => l.variance !== 0);
  if (changed.length && (!reason || reason.length < 3))
    fail('INVALID', 'توجد فروقات؛ اكتب سببها قبل الحفظ.');
  const countId = newId();
  for (const { b, counted, variance } of changed) {
    log('STOCK_COUNT', {
      actor: actor.id,
      countId,
      batchId: b.id,
      productId: b.productId,
      name: b.nameAr,
      lot: b.lot,
      expected: b.quantity,
      counted,
      variance,
      remaining: counted,
      reason,
      countedBy,
    });
    b.quantity = counted;
  }
  const net = changed.reduce((n, l) => n + l.variance, 0);
  log('STOCKTAKE', {
    actor: actor.id,
    countId,
    lines: lines.length,
    adjusted: changed.length,
    net,
    reason: reason || null,
    countedBy,
  });
  return {
    countId,
    lines: lines.length,
    adjusted: changed.length,
    net,
    variances: changed.map(({ b, counted, variance }) => ({
      batchId: b.id,
      name: b.nameAr,
      lot: b.lot,
      counted,
      variance,
    })),
  };
}

/** Check a report period: dates in Riyadh time, from ≤ to, at most a year. */
export function reportPeriod(p) {
  const from = clean(p.from),
    to = clean(p.to);
  if (!validDate(from) || !validDate(to) || from > to) fail('INVALID', 'اختر فترة صحيحة للتقرير.');
  if (days(from, to) >= MAX_REPORT_DAYS) fail('INVALID', 'أقصى فترة للتقرير سنة واحدة.');
  return { from, to };
}

const tally = (rows, keyOf) => {
  const m = new Map();
  for (const r of rows) {
    const k = keyOf(r) || '—';
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
};

/** Period report from the audit trail plus the current stock position. */
export function buildReport(s, p, date = today()) {
  const { from, to } = reportPeriod(p);
  const events = s.audit.filter(a => {
    const d = dayOf(a.at);
    return d >= from && d <= to;
  });
  const of = name => events.filter(a => a.event === name);
  const nameOf = a => a.name || s.stock.find(b => b.id === a.batchId)?.nameAr || a.lot || '—';
  const dispenses = of('DISPENSE');
  const staff = new Map();
  for (const a of dispenses) {
    const op = a.staffName || '—';
    staff.set(op, staff.get(op) || { name: op, dispensed: 0, verified: 0 });
    staff.get(op).dispensed++;
    if (a.verifierName) {
      staff.set(
        a.verifierName,
        staff.get(a.verifierName) || {
          name: a.verifierName,
          dispensed: 0,
          verified: 0,
        },
      );
      staff.get(a.verifierName).verified++;
    }
  }
  const horizon = new Date(date + 'T12:00:00Z');
  horizon.setUTCDate(horizon.getUTCDate() + 90);
  const soon = horizon.toISOString().slice(0, 10);
  return {
    from,
    to,
    generatedAt: new Date().toISOString(),
    truncated: !!s.auditTruncated,
    dispensed: dispenses.length,
    received: of('RECEIVE').reduce((n, a) => n + (Number(a.quantity) || 0), 0),
    byDepartment: tally(dispenses, a => a.departmentName),
    byProduct: tally(dispenses, nameOf),
    byStaff: [...staff.values()].sort(
      (a, b) => b.dispensed + b.verified - a.dispensed - a.verified,
    ),
    dispenseRows: dispenses.slice(-5000).map(a => ({
      at: a.at,
      name: nameOf(a),
      lot: a.lot,
      department: a.departmentName || '',
      operator: a.staffName || '',
      verifier: a.verifierName || '',
      receipt: a.receipt,
    })),
    counts: of('STOCKTAKE').length,
    adjustments: of('STOCK_COUNT').map(a => ({
      at: a.at,
      name: a.name,
      lot: a.lot,
      expected: a.expected,
      counted: a.counted,
      variance: a.variance,
      reason: a.reason,
      countedBy: a.countedBy,
    })),
    recalls: [...of('RECALL'), ...of('RECALL_LIFT')]
      .sort((a, b) => a.at.localeCompare(b.at))
      .map(a => ({
        at: a.at,
        lifted: a.event === 'RECALL_LIFT',
        name: a.name,
        lot: a.lot,
        reason: a.reason,
        reference: a.reference || '',
        quantity: a.quantity ?? null,
      })),
    recallBlocks: of('RECALL_BLOCK').map(a => ({
      at: a.at,
      name: nameOf(a),
      lot: a.lot,
      staff: a.staffName || '',
    })),
    fefoBlocks: of('FEFO_BLOCK').length,
    lowStock: lowStock(s, date),
    expiring: s.stock
      .filter(b => b.quantity > 0 && b.status !== 'recalled' && b.expiry <= soon)
      .map(b => ({
        name: b.nameAr,
        lot: b.lot,
        expiry: b.expiry,
        quantity: b.quantity,
        expired: b.expiry < date,
      }))
      .sort((a, b) => a.expiry.localeCompare(b.expiry)),
    quarantined: s.stock
      .filter(b => b.status === 'recalled' && b.quantity > 0)
      .map(b => ({ name: b.nameAr, lot: b.lot, quantity: b.quantity, reason: b.recall?.reason })),
  };
}

/** Demo reorder levels: dextrose 10% starts below its level so the feature is visible. */
export const seedPar = () => [
  { productId: 'D10', location: 'MAIN', min: 10 },
  { productId: 'D5', location: 'MAIN', min: 6 },
  { productId: 'NS', location: 'MAIN', min: 4 },
];
