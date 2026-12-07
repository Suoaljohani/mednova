// Inventory operations page (?admin=1&view=operations): period reports with CSV export,
// stocktake counting, batch recalls and reorder levels.
import { parseScan, today } from './core.mjs';
import { packs } from './sound.mjs';

const TABS = [
  ['report', 'التقارير'],
  ['count', 'الجرد'],
  ['recall', 'سحب التشغيلات'],
  ['par', 'حد إعادة الطلب'],
];
const STATUS = { active: 'متاحة', held: 'محجوزة', recalled: 'مسحوبة' };
const shift = (date, n) => {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
// Arabic count of batches: "تشغيلة واحدة", "3 تشغيلات", "11 تشغيلة".
const batches = n =>
  n === 1
    ? 'تشغيلة واحدة'
    : n === 2
      ? 'تشغيلتان'
      : `${n} ${n >= 3 && n <= 10 ? 'تشغيلات' : 'تشغيلة'}`;
const when = at => new Date(at).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh' });

/** CSV for spreadsheets: UTF-8 BOM for Arabic, quoted cells, no formula injection. */
export function toCsv(header, rows) {
  const cell = v => {
    let t = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return '"' + t.replace(/"/g, '""') + '"';
  };
  return '﻿' + [header, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function mountOperations({ app, api, esc, icon, toast, staticDemo, onAuth, place }) {
  const base = staticDemo ? '?demo=1&admin=1' : '?admin=1';
  let tab = new URLSearchParams(location.search).get('tab') || 'report';
  if (!TABS.some(([k]) => k === tab)) tab = 'report';
  let data = null,
    report = null,
    period = { from: today().slice(0, 8) + '01', to: today() };
  // Stocktake entries survive reloads: batchId -> { counted, expected }.
  const counts = new Map(),
    recount = new Set();
  let countFilter = '';
  const el = id => document.getElementById(id);

  async function load() {
    try {
      data = await api('list');
    } catch (e) {
      if (e.code === 'AUTH') return onAuth();
      app.innerHTML = `<section class="stage"><div class="stage-inner"><h1>تعذر التحميل</h1><p>${esc(e.message)}</p></div></section>`;
      return;
    }
    // A count entered against a balance that has since changed must be redone.
    for (const [id, c] of counts) {
      const b = data.stock.find(x => x.id === id);
      if (!b || b.quantity !== c.expected) {
        counts.delete(id);
        recount.add(id);
      }
    }
    draw();
  }

  const products = () => {
    const m = new Map();
    for (const b of data.stock) if (!m.has(b.productId)) m.set(b.productId, b);
    return [...m.values()].sort((a, b) => a.nameAr.localeCompare(b.nameAr));
  };

  function draw() {
    app.setAttribute('aria-busy', 'false');
    const low = data.lowStock.length;
    app.innerHTML = `<div class="ops-wrap"><header class="analytics-header"><div><span class="eyebrow">عمليات المخزون</span><h1>الجرد والسحب والتقارير.</h1><p>كل تعديل يُسجَّل في سجل العمليات مع السبب.${staticDemo ? ' بيانات تجريبية محفوظة على هذا الجهاز.' : ''}</p></div><div class="admin-actions"><a class="secondary" href="${base}">${icon('arrow')} إدارة المخزون</a></div></header>${low ? `<div class="ops-alert" role="status">${icon('alert')} ${low === 1 ? 'صنف واحد' : low === 2 ? 'صنفان' : low <= 10 ? low + ' أصناف' : low + ' صنفاً'} عند حد إعادة الطلب أو أقل · <button type="button" data-tab="par">عرض</button></div>` : ''}<nav class="ops-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${k === tab}">${l}</button>`).join('')}</nav><div id="ops-panel"></div></div>`;
    app.querySelectorAll('[data-tab]').forEach(
      b =>
        (b.onclick = () => {
          tab = b.dataset.tab;
          const u = new URL(location.href);
          u.searchParams.set('tab', tab);
          history.replaceState(null, '', u);
          draw();
        }),
    );
    ({ report: drawReport, count: drawCount, recall: drawRecall, par: drawPar })[tab]();
  }

  // ---------- Reports ----------
  function drawReport() {
    const t = today();
    const quick = [
      ['اليوم', t, t],
      ['7 أيام', shift(t, -6), t],
      ['30 يوماً', shift(t, -29), t],
      ['هذا الشهر', t.slice(0, 8) + '01', t],
    ];
    el('ops-panel').innerHTML =
      `<section class="stage"><div class="stage-inner"><form id="report-form" class="ops-period"><div class="field"><label for="from">من</label><input id="from" name="from" type="date" dir="ltr" required value="${esc(period.from)}" max="${esc(t)}"></div><div class="field"><label for="to">إلى</label><input id="to" name="to" type="date" dir="ltr" required value="${esc(period.to)}" max="${esc(t)}"></div><button class="primary">${icon('check')} عرض التقرير</button><div class="ops-quick">${quick.map(([l, f, to]) => `<button type="button" class="secondary" data-from="${f}" data-to="${to}">${l}</button>`).join('')}</div></form><div class="form-error" id="report-error" role="alert"></div></div></section><div id="report-body">${report ? reportBody(report) : ''}</div>`;
    const run = async () => {
      el('report-error').textContent = '';
      try {
        report = await api('report', period);
        el('report-body').innerHTML = reportBody(report);
        bindReport();
      } catch (e) {
        el('report-error').textContent = e.message;
      }
    };
    el('report-form').onsubmit = e => {
      e.preventDefault();
      period = { from: e.target.from.value, to: e.target.to.value };
      run();
    };
    app.querySelectorAll('[data-from]').forEach(
      b =>
        (b.onclick = () => {
          period = { from: b.dataset.from, to: b.dataset.to };
          el('from').value = period.from;
          el('to').value = period.to;
          run();
        }),
    );
    if (report) bindReport();
    else run();
  }
  const table = (head, rows, empty) =>
    `<div class="table-wrap"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.join('') : `<tr><td colspan="${head.length}">${empty}</td></tr>`}</tbody></table></div>`;
  const stat = (label, value, cls = '') =>
    `<div class="ops-stat ${cls}"><span>${label}</span><b>${esc(value)}</b></div>`;
  function reportBody(r) {
    const tr = cells => `<tr>${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
    return `<section class="stage report-sheet"><div class="stage-inner"><div class="report-head"><div><span class="eyebrow">تقرير الفترة</span><h2 dir="ltr">${esc(r.from)} → ${esc(r.to)}</h2><p class="fine">أُعدّ ${esc(when(r.generatedAt))} · توقيت الرياض</p></div><div class="admin-actions"><button type="button" class="secondary" id="csv-dispense">${icon('box')} سجل الإخراج CSV</button><button type="button" class="secondary" id="csv-count">${icon('box')} فروقات الجرد CSV</button><button type="button" class="secondary" id="print">طباعة</button></div></div>${r.truncated ? '<p class="form-error">الفترة تحتوي أحداثاً أكثر من الحد المقروء؛ التقرير غير مكتمل. اختر فترة أقصر.</p>' : ''}<div class="ops-stats">${stat('عبوات مصروفة', r.dispensed)}${stat('عبوات مستلمة', r.received)}${stat('جرد مسجل', r.counts)}${stat('فروقات جرد', r.adjustments.length, r.adjustments.length ? 'warn' : '')}${stat('محاولات صرف تشغيلة مسحوبة', r.recallBlocks.length, r.recallBlocks.length ? 'stop' : '')}${stat('تنبيهات FEFO', r.fefoBlocks)}</div><div class="report-grid"><div><h3>الإخراج حسب القسم</h3>${table(
      ['القسم', 'عبوات'],
      r.byDepartment.map(x => tr([esc(x.name), esc(x.count)])),
      'لا يوجد إخراج في الفترة.',
    )}</div><div><h3>حسب الموظف</h3>${table(
      ['الموظف', 'صرف', 'تحقق مستقل'],
      r.byStaff.map(x => tr([esc(x.name), esc(x.dispensed), esc(x.verified)])),
      'لا يوجد.',
    )}</div><div><h3>أكثر الأدوية صرفاً</h3>${table(
      ['الدواء', 'عبوات'],
      r.byProduct.slice(0, 10).map(x => tr([esc(x.name), esc(x.count)])),
      'لا يوجد.',
    )}</div><div><h3>عند حد إعادة الطلب أو أقل · الآن</h3>${table(
      ['الدواء', 'المتاح', 'الحد'],
      r.lowStock.map(x =>
        tr([
          esc(x.nameAr) + ` <small dir="ltr">${esc(x.strength)}</small>`,
          esc(x.available),
          esc(x.min),
        ]),
      ),
      'لا توجد أصناف منخفضة.',
    )}</div></div><h3>ينتهي خلال 90 يوماً · الآن</h3>${table(
      ['الدواء', 'التشغيلة', 'الصلاحية', 'الكمية'],
      r.expiring.map(x =>
        tr([
          esc(x.name),
          `<span dir="ltr">${esc(x.lot)}</span>`,
          `<span dir="ltr" class="${x.expired ? 'is-stop' : ''}">${esc(x.expiry)}</span>${x.expired ? ' · منتهية' : ''}`,
          esc(x.quantity),
        ]),
      ),
      'لا شيء خلال 90 يوماً.',
    )}<h3>فروقات الجرد</h3>${table(
      ['الوقت', 'الدواء', 'التشغيلة', 'النظام', 'المعدود', 'الفرق', 'السبب', 'العادّ'],
      r.adjustments.map(x =>
        tr([
          `<span dir="ltr">${esc(when(x.at))}</span>`,
          esc(x.name),
          `<span dir="ltr">${esc(x.lot)}</span>`,
          esc(x.expected),
          esc(x.counted),
          `<b dir="ltr" class="${x.variance < 0 ? 'is-stop' : 'is-ok'}">${x.variance > 0 ? '+' : ''}${esc(x.variance)}</b>`,
          esc(x.reason),
          esc(x.countedBy),
        ]),
      ),
      'لا توجد فروقات في الفترة.',
    )}<h3>السحب</h3>${table(
      ['الوقت', 'الإجراء', 'الدواء', 'التشغيلة', 'السبب', 'المرجع', 'الكمية'],
      r.recalls.map(x =>
        tr([
          `<span dir="ltr">${esc(when(x.at))}</span>`,
          x.lifted ? 'إلغاء سحب' : '<b class="is-stop">سحب</b>',
          esc(x.name),
          `<span dir="ltr">${esc(x.lot)}</span>`,
          esc(x.reason),
          esc(x.reference),
          esc(x.quantity ?? '—'),
        ]),
      ),
      'لا يوجد سحب في الفترة.',
    )}${
      r.recallBlocks.length
        ? `<h3 class="is-stop">محاولات صرف تشغيلات مسحوبة</h3>${table(
            ['الوقت', 'الدواء', 'التشغيلة', 'الموظف'],
            r.recallBlocks.map(x =>
              tr([
                `<span dir="ltr">${esc(when(x.at))}</span>`,
                esc(x.name),
                `<span dir="ltr">${esc(x.lot)}</span>`,
                esc(x.staff),
              ]),
            ),
            '',
          )}`
        : ''
    }<h3>مخزون محجور (مسحوب) · الآن</h3>${table(
      ['الدواء', 'التشغيلة', 'الكمية', 'السبب'],
      r.quarantined.map(x =>
        tr([esc(x.name), `<span dir="ltr">${esc(x.lot)}</span>`, esc(x.quantity), esc(x.reason)]),
      ),
      'لا يوجد.',
    )}<p class="fine">الأرقام من سجل العمليات للفترة المختارة. عدد الأحداث المسجلة لا يعني عدد الأخطاء التي تم منعها.</p></div></section>`;
  }
  function bindReport() {
    const r = report;
    el('csv-dispense').onclick = () =>
      download(
        `mednova-dispense-${r.from}_${r.to}.csv`,
        toCsv(
          ['الوقت', 'الدواء', 'التشغيلة', 'القسم', 'المشغّل', 'المراجع', 'رقم الإيصال'],
          r.dispenseRows.map(x => [
            when(x.at),
            x.name,
            x.lot,
            x.department,
            x.operator,
            x.verifier,
            x.receipt,
          ]),
        ),
      );
    el('csv-count').onclick = () =>
      download(
        `mednova-stocktake-${r.from}_${r.to}.csv`,
        toCsv(
          ['الوقت', 'الدواء', 'التشغيلة', 'النظام', 'المعدود', 'الفرق', 'السبب', 'العادّ'],
          r.adjustments.map(x => [
            when(x.at),
            x.name,
            x.lot,
            x.expected,
            x.counted,
            x.variance,
            x.reason,
            x.countedBy,
          ]),
        ),
      );
    el('print').onclick = () => print();
  }

  // ---------- Stocktake ----------
  function drawCount() {
    // Counts are per location: the server accepts only batches stored here.
    const loc = data.stock.filter(b => b.location === place);
    el('ops-panel').innerHTML =
      `<section class="stage"><div class="stage-inner"><span class="eyebrow">جرد فعلي</span><h2>عدّ العبوات على الرف</h2><p class="notice">اكتب العدد الفعلي لكل تشغيلة تعدّها، أو امسح ملصقها للانتقال إليها. التشغيلات التي تتركها فارغة لا تتغير. إذا تغير الرصيد أثناء العد (إخراج أو استلام) يُطلب إعادة عد تلك التشغيلة.</p><form class="manual intake-scan" id="count-scan"><span class="picon">${icon('scan')}</span><input id="count-raw" placeholder="امسح ملصق التشغيلة أو ابحث بالاسم" autocomplete="off" aria-label="بحث أو مسح" value="${esc(countFilter)}"><button>انتقال</button></form><div class="table-wrap"><table class="count-table"><thead><tr><th>الدواء</th><th>التشغيلة</th><th>الصلاحية</th><th>الحالة</th><th>رصيد النظام</th><th>العدد الفعلي</th><th>الفرق</th></tr></thead><tbody>${loc
        .map(b => {
          const c = counts.get(b.id);
          return `<tr data-row="${esc(b.id)}" data-search="${esc((b.nameAr + ' ' + b.name + ' ' + b.lot + ' ' + b.code).toLowerCase())}" class="${recount.has(b.id) ? 'recount' : ''}"><td>${esc(b.nameAr)} <small dir="ltr">${esc(b.strength)}</small>${recount.has(b.id) ? '<br><small class="is-stop">تغير الرصيد · أعد العد</small>' : ''}</td><td dir="ltr">${esc(b.lot)}</td><td dir="ltr">${esc(b.expiry)}</td><td>${STATUS[b.status]}</td><td>${esc(b.quantity)}</td><td><input class="count-input" type="number" min="0" max="1000000" step="1" inputmode="numeric" data-count="${esc(b.id)}" data-expected="${esc(b.quantity)}" aria-label="العدد الفعلي ${esc(b.nameAr)} ${esc(b.lot)}" value="${c ? esc(c.counted) : ''}"></td><td class="variance" data-variance="${esc(b.id)}"></td></tr>`;
        })
        .join(
          '',
        )}</tbody></table></div><form id="count-form" class="admin-form"><div class="form-grid"><div class="field"><label for="counted-by">من قام بالعد</label><input id="counted-by" name="countedBy" required maxlength="80"></div><div class="field"><label for="count-reason">سبب الفروقات (إلزامي إن وُجدت)</label><input id="count-reason" name="reason" maxlength="200" placeholder="مثال: عبوة تالفة، خطأ استلام"></div></div><p class="fine" id="count-summary"></p><div class="form-error" id="count-error" role="alert"></div><div class="admin-actions"><button class="primary" style="flex:none">${icon('check')} حفظ الجرد</button><button type="button" class="secondary" id="count-clear">مسح الإدخالات</button></div></form></div></section>`;
    const summary = () => {
      let lines = 0,
        diff = 0,
        net = 0;
      for (const [id, c] of counts) {
        lines++;
        const v = c.counted - c.expected;
        if (v) diff++;
        net += v;
        const cell = app.querySelector(`[data-variance="${CSS.escape(id)}"]`);
        if (cell)
          cell.innerHTML = v
            ? `<b dir="ltr" class="${v < 0 ? 'is-stop' : 'is-ok'}">${v > 0 ? '+' : ''}${v}</b>`
            : '<span class="is-ok">مطابق</span>';
      }
      el('count-summary').textContent = lines
        ? `المعدود: ${batches(lines)} · بفروقات: ${diff} · الصافي ${net > 0 ? '+' : ''}${net}`
        : 'لم تُدخل أي أعداد بعد.';
    };
    const filter = () => {
      const q = countFilter.trim().toLowerCase();
      app.querySelectorAll('[data-row]').forEach(r => {
        r.hidden = !!q && !r.dataset.search.includes(q);
      });
    };
    app.querySelectorAll('[data-count]').forEach(input => {
      input.oninput = () => {
        const id = input.dataset.count;
        recount.delete(id);
        const n = input.value === '' ? null : Number(input.value);
        if (n === null || !Number.isSafeInteger(n) || n < 0) {
          counts.delete(id);
          const cell = app.querySelector(`[data-variance="${CSS.escape(id)}"]`);
          if (cell) cell.textContent = '';
        } else counts.set(id, { counted: n, expected: Number(input.dataset.expected) });
        summary();
      };
    });
    el('count-raw').oninput = e => {
      countFilter = e.target.value;
      filter();
    };
    el('count-scan').onsubmit = e => {
      e.preventDefault();
      const raw = el('count-raw').value;
      let b = null;
      try {
        const s = parseScan(raw);
        b =
          data.stock.find(x =>
            s.kind === 'internal'
              ? x.code === s.code
              : x.gtin === s.gtin && (!s.lot || x.lot === s.lot),
          ) || null;
      } catch {}
      if (!b) return filter();
      countFilter = '';
      el('count-raw').value = '';
      filter();
      const input = app.querySelector(`[data-count="${CSS.escape(b.id)}"]`);
      input.scrollIntoView({ block: 'center' });
      input.focus();
    };
    el('count-clear').onclick = () => {
      counts.clear();
      recount.clear();
      drawCount();
    };
    el('count-form').onsubmit = async e => {
      e.preventDefault();
      if (!counts.size) {
        el('count-error').textContent = 'أدخل العدد الفعلي لتشغيلة واحدة على الأقل.';
        return;
      }
      const f = e.target;
      try {
        const r = await api('stocktake', {
          countedBy: f.countedBy.value,
          reason: f.reason.value,
          items: [...counts].map(([batchId, c]) => ({ batchId, ...c })),
        });
        counts.clear();
        recount.clear();
        toast(`تم حفظ الجرد · ${batches(r.lines)} · تعديلات: ${r.adjusted}`);
        await load();
      } catch (err) {
        el('count-error').textContent = err.message;
        if (err.code === 'CHANGED') {
          const kept = { by: f.countedBy.value, reason: f.reason.value };
          await load();
          el('counted-by').value = kept.by;
          el('count-reason').value = kept.reason;
          el('count-error').textContent = err.message;
        }
      }
    };
    filter();
    summary();
  }

  // ---------- Recall ----------
  function drawRecall() {
    const list = products();
    const recalled = data.stock.filter(b => b.status === 'recalled');
    const groups = new Map();
    for (const b of recalled) {
      const k = b.productId + '|' + b.lot;
      if (!groups.has(k)) groups.set(k, { ...b, quantity: 0, places: [] });
      groups.get(k).quantity += b.quantity;
      groups.get(k).places.push(b.location);
    }
    el('ops-panel').innerHTML =
      `<section class="stage"><div class="stage-inner"><span class="eyebrow">سحب تشغيلة</span><h2>إيقاف تشغيلة من الاستخدام</h2><p class="notice">يوقف السحب جميع عبوات رقم التشغيلة هذا في كل المواقع فوراً. أي مسح لاحق لها يُرفض ويُسجَّل.</p><form id="recall-form" class="admin-form"><div class="form-grid"><div class="field"><label for="recall-product">الصنف</label><select id="recall-product" name="productId" required><option value="">اختر الصنف</option>${list.map(b => `<option value="${esc(b.productId)}">${esc(b.nameAr)} · ${esc(b.strength)}</option>`).join('')}</select></div><div class="field"><label for="recall-lot">رقم التشغيلة</label><select id="recall-lot" name="lot" required disabled><option value="">اختر الصنف أولاً</option></select></div><div class="field"><label for="recall-reason">السبب</label><input id="recall-reason" name="reason" required maxlength="200" placeholder="مثال: إشعار سحب من المورد"></div><div class="field"><label for="recall-ref">المرجع (اختياري)</label><input id="recall-ref" name="reference" maxlength="80" dir="ltr" placeholder="SFDA / supplier ref."></div></div><label class="inline-check"><input type="checkbox" id="recall-confirm" required> تأكدت من الصنف ورقم التشغيلة</label><p class="fine" id="recall-impact"></p><div class="form-error" id="recall-error" role="alert"></div><div class="admin-actions"><button class="primary danger" style="flex:none">${icon('alert')} سحب التشغيلة</button></div></form></div></section><section class="stage"><div class="stage-inner"><h2>التشغيلات المسحوبة <span class="tag">${groups.size}</span></h2>${
        groups.size
          ? [...groups.values()]
              .map(
                g =>
                  `<article class="recall-card"><div><b>${esc(g.nameAr)}</b> <small dir="ltr">${esc(g.strength)} · ${esc(g.lot)}</small><p>${esc(g.recall?.reason || '')}${g.recall?.reference ? ` · <span dir="ltr">${esc(g.recall.reference)}</span>` : ''}</p><small>${g.recall?.at ? esc(when(g.recall.at)) + ' · ' : ''}محجور: ${esc(packs(g.quantity))} · ${esc(g.places.join('، '))}</small></div><form class="inline-form lift-form" data-product="${esc(g.productId)}" data-lot="${esc(g.lot)}"><input name="reason" required maxlength="200" placeholder="سبب إلغاء السحب" aria-label="سبب إلغاء السحب"><button class="secondary">إلغاء السحب</button></form></article>`,
              )
              .join('') +
            '<p class="fine">عند إلغاء السحب تعود التشغيلة "محجوزة"، ثم تفرج عنها الصيدلية من نموذج التشغيلة بعد المراجعة.</p>'
          : '<p class="fine">لا توجد تشغيلات مسحوبة.</p>'
      }</div></section>`;
    const product = el('recall-product'),
      lot = el('recall-lot');
    const impact = () => {
      const rows = data.stock.filter(
        b => b.productId === product.value && b.lot === lot.value && b.status !== 'recalled',
      );
      el('recall-impact').textContent = rows.length
        ? `سيوقف ${batches(rows.length)} · ${packs(rows.reduce((n, b) => n + b.quantity, 0))}.`
        : '';
    };
    product.onchange = () => {
      const lots = [
        ...new Map(
          data.stock.filter(b => b.productId === product.value).map(b => [b.lot, b]),
        ).values(),
      ];
      lot.disabled = !lots.length;
      lot.innerHTML =
        '<option value="">اختر التشغيلة</option>' +
        lots
          .map(
            b =>
              `<option value="${esc(b.lot)}" ${b.status === 'recalled' ? 'disabled' : ''}>${esc(b.lot)} · ${esc(b.expiry)}${b.status === 'recalled' ? ' · مسحوبة' : ''}</option>`,
          )
          .join('');
      impact();
    };
    lot.onchange = impact;
    el('recall-form').onsubmit = async e => {
      e.preventDefault();
      const f = e.target;
      try {
        const r = await api('recall', {
          productId: f.productId.value,
          lot: f.lot.value,
          reason: f.reason.value,
          reference: f.reference.value,
        });
        toast(`تم سحب التشغيلة · محجور: ${packs(r.quantity)}`);
        await load();
      } catch (err) {
        el('recall-error').textContent = err.message;
      }
    };
    app.querySelectorAll('.lift-form').forEach(
      f =>
        (f.onsubmit = async e => {
          e.preventDefault();
          try {
            await api('recall-lift', {
              productId: f.dataset.product,
              lot: f.dataset.lot,
              reason: f.reason.value,
            });
            toast('أُلغي السحب · التشغيلة محجوزة بانتظار المراجعة');
            await load();
          } catch (err) {
            toast(err.message, true);
          }
        }),
    );
  }

  // ---------- Reorder levels ----------
  function drawPar() {
    const rows = products().map(b => {
      const level = data.par.find(x => x.productId === b.productId && x.location === place);
      const low = data.lowStock.find(x => x.productId === b.productId);
      const available = data.stock
        .filter(
          x =>
            x.productId === b.productId &&
            x.location === place &&
            x.approved &&
            x.status === 'active' &&
            x.expiry >= today(),
        )
        .reduce((n, x) => n + x.quantity, 0);
      return { b, level, low, available };
    });
    rows.sort((x, y) => !!y.low - !!x.low || x.b.nameAr.localeCompare(y.b.nameAr));
    el('ops-panel').innerHTML =
      `<section class="stage"><div class="stage-inner"><span class="eyebrow">حد إعادة الطلب</span><h2>متى نطلب مخزوناً جديداً؟</h2><p class="notice">عندما يصل الرصيد المتاح للصرف (معتمد، غير محجوز، غير منتهٍ) إلى الحد أو أقل، يظهر الصنف في التنبيهات وتنبّه محطة المسح بعد الإخراج. اترك الحد 0 لإيقافه.</p><div class="table-wrap"><table><thead><tr><th>الصنف</th><th>المتاح الآن</th><th>الحد</th><th>الحالة</th><th></th></tr></thead><tbody>${rows
        .map(
          ({ b, level, low, available }) =>
            `<tr class="${low ? 'is-low' : ''}"><td>${esc(b.nameAr)} <small dir="ltr">${esc(b.strength)}</small></td><td>${esc(available)}</td><td><input type="number" class="count-input" min="0" max="100000" step="1" inputmode="numeric" data-par="${esc(b.productId)}" value="${esc(level?.min ?? 0)}" aria-label="حد إعادة الطلب ${esc(b.nameAr)}"></td><td>${!level ? '<span class="fine">بلا حد</span>' : low ? `<b class="is-stop">${icon('alert')} اطلب الآن</b>` : '<span class="is-ok">كافٍ</span>'}</td><td><button type="button" data-save-par="${esc(b.productId)}">حفظ</button></td></tr>`,
        )
        .join('')}</tbody></table></div></div></section>`;
    app.querySelectorAll('[data-save-par]').forEach(
      btn =>
        (btn.onclick = async () => {
          const id = btn.dataset.savePar;
          const input = app.querySelector(`[data-par="${CSS.escape(id)}"]`);
          try {
            await api('par-save', { productId: id, min: Number(input.value) });
            toast('تم حفظ حد إعادة الطلب');
            await load();
          } catch (err) {
            toast(err.message, true);
          }
        }),
    );
  }

  await load();
}
