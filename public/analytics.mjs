export function inventoryAnalytics(d, date) {
  const stock = Array.isArray(d.stock) ? d.stock : [],
    audit = Array.isArray(d.audit) ? d.audit : [];
  const delta = b =>
    Math.round((Date.parse(b.expiry + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / 86400000);
  const qty = b => (Number.isFinite(b.quantity) && b.quantity >= 0 ? b.quantity : 0);
  const available = stock.filter(b => b.status === 'active' && b.approved && delta(b) >= 0);
  const buckets = [
    { label: 'منتهية', count: 0 },
    { label: '0–30 يومًا', count: 0 },
    { label: '31–60 يومًا', count: 0 },
    { label: '61–90 يومًا', count: 0 },
    { label: 'أكثر من 90 يومًا', count: 0 },
  ];
  for (const b of stock) {
    const x = delta(b);
    if (!Number.isFinite(x)) continue;
    buckets[x < 0 ? 0 : x <= 30 ? 1 : x <= 60 ? 2 : x <= 90 ? 3 : 4].count += qty(b);
  }
  const days = Array.from({ length: 7 }, (_, i) => {
    const x = new Date(date + 'T12:00:00Z');
    x.setUTCDate(x.getUTCDate() - 6 + i);
    return { date: x.toISOString().slice(0, 10), received: 0, dispensed: 0 };
  });
  const byDay = new Map(days.map(x => [x.date, x]));
  const dt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  for (const a of audit) {
    if (!a.at) continue;
    const t = new Date(a.at);
    if (Number.isNaN(+t)) continue;
    const row = byDay.get(dt.format(t));
    if (!row) continue;
    const q = Number(a.quantity);
    if (!Number.isSafeInteger(q) || q < 1) continue;
    if (a.event === 'RECEIVE') row.received += q;
    if (a.event === 'DISPENSE') row.dispensed += q;
  }
  return {
    total: stock.reduce((n, b) => n + qty(b), 0),
    available: available.reduce((n, b) => n + qty(b), 0),
    expiring: available.filter(b => delta(b) <= 30).reduce((n, b) => n + qty(b), 0),
    riskProducts: new Set(stock.filter(b => b.lasa || b.highAlert).map(b => b.productId)).size,
    buckets,
    days,
    attention: stock
      .filter(b => qty(b) > 0 && delta(b) <= 30)
      .map(b => ({ ...b, days: delta(b) }))
      .sort((a, b) => a.days - b.days)
      .slice(0, 12),
    fefo: audit.filter(a => a.event === 'FEFO_BLOCK').length,
    check1: audit.filter(a => a.event === 'CHECK_1').length,
    check2: audit.filter(a => a.event === 'CHECK_2').length,
  };
}
