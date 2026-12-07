import { parseScan, normalizeGTIN } from './core.mjs';
const statusName = s =>
  ({ pending: 'بانتظار المراجعة', approved: 'معتمدة', withdrawn: 'مسحوبة' })[s] || 'لا توجد صورة';
const imagePath = a => '/api/asset-image/' + a.gtin + '/' + a.hash;
async function compress(file) {
  if (
    !file ||
    !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
    file.size > 12000000
  )
    throw Error('اختر JPEG أو PNG أو WebP حتى 12 MB.');
  const data = await new Promise((ok, err) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = err;
    r.readAsDataURL(file);
  });
  const im = await new Promise((ok, err) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => err(Error('تعذر قراءة الصورة.'));
    i.src = data;
  });
  if (im.width < 80 || im.height < 80 || im.width * im.height > 40000000)
    throw Error('أبعاد الصورة غير مناسبة.');
  const k = Math.min(1, 900 / Math.max(im.width, im.height)),
    c = document.createElement('canvas');
  c.width = Math.round(im.width * k);
  c.height = Math.round(im.height * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(im, 0, 0, c.width, c.height);
  let url = c.toDataURL('image/jpeg', 0.82);
  if (url.length > 780000) url = c.toDataURL('image/jpeg', 0.65);
  if (url.length > 780000) throw Error('الصورة كبيرة جداً.');
  return url;
}
export async function mountAssetLibrary({ app, api, esc, icon, staticDemo }) {
  app.setAttribute('aria-busy', 'false');
  if (staticDemo) {
    app.innerHTML =
      '<section class="stage"><div class="stage-inner"><h1>مكتبة الصور</h1><p>تتطلب المكتبة الاتصال بالخادم.</p><a href="?admin=1">الإدارة</a></div></section>';
    return;
  }
  let key = '',
    data = null,
    current = null,
    busy = false,
    previewHash = null;
  const E = esc,
    el = id => document.getElementById(id),
    status = (m, error = false) => {
      el('asset-status').textContent = m;
      el('asset-status').classList.toggle('form-error', error);
    };
  app.innerHTML = `<div class="asset-wrap"><header class="analytics-header"><div><span class="eyebrow">MEDNOVA / ASSET ENGINE</span><h1>مكتبة صور الأدوية.</h1><p>صورة مرجعية لكل GTIN بعد التحقق من المصدر والعبوة الفعلية.</p></div><a class="secondary" href="?admin=1">إدارة المخزون</a></header><div class="asset-notice">نسخة تجريبية · لا تستخدم بيانات أو صور المستشفى الفعلية قبل الاعتماد. الصور ليست بديلاً عن الملصق.</div><section class="stage"><div class="stage-inner"><span class="eyebrow">01 / LOOKUP</span><h2>امسح باركود الدواء</h2><form class="manual intake-scan" id="asset-find"><span class="picon">${icon('scan')}</span><input id="asset-raw" placeholder="GTIN / GS1 DataMatrix" dir="ltr" autocomplete="off" required aria-label="باركود المنتج"><button>بحث</button></form><div id="asset-status" role="status" class="fine"></div><div class="asset-sources"><a target="_blank" rel="noopener noreferrer" href="https://sdi.sfda.gov.sa/">SDI · الهيئة</a><a target="_blank" rel="noopener noreferrer" href="https://www.gs1.org.sa/ar/services/verified-by-gs1">Verified by GS1</a><a target="_blank" rel="noopener noreferrer" href="https://www.gs1.org.sa/ar/services/api">GS1 API</a></div><p class="fine">روابط تحقق يدوية، وليست تكاملاً آلياً أو تنزيلاً للصور.</p></div></section><section class="stage"><div class="stage-inner"><span class="eyebrow">02 / REVIEW ACCESS</span><h2>صلاحية إدارة الصور</h2><form class="asset-auth" id="asset-auth"><input id="asset-key" type="password" placeholder="رمز إدارة الصور" aria-label="رمز الإدارة" autocomplete="off" required><button class="secondary">تفعيل الصلاحية</button><button class="secondary" type="button" id="asset-lock">قفل</button></form><p class="fine" id="asset-access"></p><div id="asset-selected"></div></div></section><section class="stage"><div class="stage-inner"><h2>المكتبة المركزية <span class="tag" id="asset-count">—</span></h2><div id="asset-library" class="asset-grid"></div></div></section></div>`;
  async function refresh() {
    data = await api('asset-list', { key });
    el('asset-access').textContent = !data.configured
      ? 'رمز إدارة الصور غير مفعّل في إعدادات الخادم. القراءة فقط.'
      : data.privileged
        ? 'تم تفعيل صلاحية التعديل لهذه الصفحة.'
        : 'أدخل الرمز لرفع الصور ومراجعتها.';
    el('asset-count').textContent = String(data.assets.length);
    el('asset-library').innerHTML = data.assets.length
      ? data.assets
          .map(
            a =>
              `<article class="asset-tile"><div class="asset-thumb">${a.matched ? `<img src="${E(imagePath(a))}" alt="صورة مرجعية معتمدة" loading="lazy">` : '<span>صورة غير متاحة للعرض العام</span>'}</div><b>${E(a.identity.nameAr)}</b><small dir="ltr">${E(a.identity.strength)} · ${E(a.gtin)}</small><span class="tag">${E(statusName(a.state))}</span><button class="secondary" data-asset="${E(a.gtin)}">فتح السجل</button></article>`,
          )
          .join('')
      : '<p class="fine">لا توجد صور في المكتبة بعد. سجّل الصنف وGTIN أولاً.</p>';
    el('asset-library')
      .querySelectorAll('[data-asset]')
      .forEach(b => (b.onclick = () => lookup(b.dataset.asset)));
  }
  async function lookup(raw) {
    if (busy) return;
    try {
      const p = parseScan(raw),
        g = p.gtin || normalizeGTIN(raw);
      if (!g) throw Error('استخدم GTIN أو DataMatrix يتضمن GTIN صالحاً.');
      busy = true;
      current = await api('asset-find', { gtin: g, key });
      el('asset-raw').value = g;
      previewHash = null;
      draw();
      status(current.product ? 'تم العثور على الصنف.' : 'GTIN صحيح؛ الصنف غير مسجل. سجله أولاً.');
    } catch (e) {
      status(e.message, true);
    } finally {
      busy = false;
    }
  }
  function draw() {
    if (!current) {
      el('asset-selected').innerHTML = '';
      return;
    }
    const { product: p, asset: a, gtin: g } = current,
      priv = data?.privileged;
    el('asset-selected').innerHTML =
      `<div class="asset-detail"><span class="eyebrow">PRODUCT / ${E(g)}</span><h3>${E(p?.nameAr || 'صنف غير مسجل')}</h3><p dir="ltr">${E(p ? [p.name, p.strength, p.form].join(' · ') : g)}</p>${a ? `<div class="asset-review"><div id="asset-preview" class="asset-thumb">${current.matched ? `<img src="${E(imagePath(a))}" alt="صورة مرجعية">` : 'معاينة خاصة للمراجع'}</div><div><span class="tag">${E(statusName(a.state))}</span><p>${E(a.source_note)}</p>${a.source_url ? `<a href="${E(a.source_url)}" target="_blank" rel="noopener noreferrer">رابط المصدر</a>` : ''}${priv ? `<div class="asset-buttons"><button class="secondary" id="asset-preview-btn">معاينة الصورة</button>${a.state === 'pending' ? '<label><input id="asset-verified" type="checkbox"> راجعت مطابقة الصورة مع العبوة وGTIN والاسم والتركيز والشكل</label><button class="primary" id="asset-approve" disabled>اعتماد</button>' : ''}${a.state !== 'withdrawn' ? '<button class="secondary" id="asset-withdraw">سحب الصورة</button>' : ''}</div>` : ''}</div></div>` : ''}${p && priv && a?.state !== 'approved' ? `<form id="asset-upload"><h3>رفع صورة للمراجعة</h3><div class="fields"><div class="field"><label>صورة العبوة</label><input id="asset-file" type="file" accept="image/jpeg,image/png,image/webp" required></div><div class="field"><label>المصدر</label><select id="asset-source"><option value="physical">العبوة الفعلية</option><option value="sfda">الهيئة / SDI</option><option value="gs1">GS1</option><option value="manufacturer">الشركة المصنعة</option></select></div><div class="field"><label>رابط المصدر HTTPS</label><input id="asset-url" type="url"></div><div class="field"><label>وصف المرجع</label><input id="asset-note" required maxlength="500"></div></div><label class="checks"><input id="asset-rights" type="checkbox" required> أملك حق استخدام الصورة ولا تحتوي بيانات مرضى</label><button class="primary">رفع للمراجعة</button></form>` : p ? '' : '<a href="?admin=1" class="secondary">تسجيل الصنف</a>'}</div>`;
    const cb = el('asset-verified'),
      approve = el('asset-approve'),
      pb = el('asset-preview-btn');
    if (cb) cb.onchange = () => (approve.disabled = !(cb.checked && previewHash === a.hash));
    if (pb)
      pb.onclick = async () => {
        try {
          const v = await api('asset-preview', { gtin: g, key });
          if (v.hash !== a.hash) throw Error('تغيرت الصورة؛ أعد البحث.');
          el('asset-preview').innerHTML = '<img alt="صورة للمراجعة">';
          el('asset-preview').querySelector('img').src = 'data:image/jpeg;base64,' + v.image;
          previewHash = v.hash;
          if (approve) approve.disabled = !cb.checked;
          status('تم تحميل المعاينة.');
        } catch (e) {
          status(e.message, true);
        }
      };
    async function review(state) {
      if (busy) return;
      if (state === 'withdrawn' && !confirm('سحب الصورة من العرض؟')) return;
      busy = true;
      try {
        await api('asset-review', {
          gtin: g,
          key,
          state,
          hash: a.hash,
          verified: state === 'approved' && !!cb?.checked && previewHash === a.hash,
        });
        await refresh();
        current = await api('asset-find', { gtin: g, key });
        previewHash = null;
        draw();
        status('تم تحديث حالة الصورة.');
      } catch (e) {
        status(e.message, true);
      } finally {
        busy = false;
      }
    }
    if (approve) approve.onclick = () => review('approved');
    if (el('asset-withdraw')) el('asset-withdraw').onclick = () => review('withdrawn');
    const form = el('asset-upload');
    if (form)
      form.onsubmit = async e => {
        e.preventDefault();
        if (busy) return;
        busy = true;
        form.querySelector('button').disabled = true;
        try {
          const encoded = (await compress(el('asset-file').files[0])).split(',')[1];
          await api('asset-save', {
            gtin: g,
            key,
            image: encoded,
            sourceType: el('asset-source').value,
            sourceUrl: el('asset-url').value,
            sourceNote: el('asset-note').value,
            rights: el('asset-rights').checked,
          });
          await refresh();
          current = await api('asset-find', { gtin: g, key });
          previewHash = null;
          draw();
          status('تم الحفظ بانتظار المراجعة.');
        } catch (e) {
          status(e.message, true);
        } finally {
          busy = false;
          form.querySelector('button').disabled = false;
        }
      };
  }
  el('asset-find').onsubmit = e => {
    e.preventDefault();
    lookup(el('asset-raw').value);
  };
  el('asset-raw').addEventListener('keydown', e => {
    if (e.ctrlKey && e.key === ']') {
      e.preventDefault();
      e.target.value += '\x1d';
    }
  });
  el('asset-auth').onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    key = el('asset-key').value;
    el('asset-key').value = '';
    try {
      await refresh();
      if (current) {
        current = await api('asset-find', { gtin: current.gtin, key });
        previewHash = null;
        draw();
      }
      status('تم التحقق من الصلاحية.');
    } catch (e) {
      key = '';
      current = null;
      draw();
      await refresh().catch(() => {});
      status(e.message, true);
    } finally {
      busy = false;
    }
  };
  el('asset-lock').onclick = async () => {
    if (busy) return;
    key = '';
    current = null;
    previewHash = null;
    draw();
    try {
      await refresh();
      status('تم قفل الصلاحية.');
    } catch (e) {
      status(e.message, true);
    }
  };
  try {
    await refresh();
    el('asset-raw').focus({ preventScroll: true });
  } catch (e) {
    status(e.message, true);
  }
}
