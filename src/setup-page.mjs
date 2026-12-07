// Served instead of the application when required settings are missing. It names the
// settings, never their values, and answers every request with 503 so nothing runs half set up.
import { setSecurityHeaders } from './http.mjs';

const esc = s =>
  String(s).replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

export function setupPage(problems) {
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MedNova · الإعداد غير مكتمل</title><style>body{font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;background:#eef4f8;color:#102a42;margin:0;padding:40px 18px}main{max-width:720px;margin:auto;background:#fff;border-radius:22px;padding:28px 30px;box-shadow:0 18px 50px -30px #123c5a88}h1{margin:0 0 8px;font-size:24px}p{line-height:1.7}ul{direction:ltr;text-align:left;background:#fff6e6;border:1px solid #f0d49b;border-radius:14px;padding:14px 34px;line-height:1.8}code{font-size:14px}.en{direction:ltr;text-align:left;color:#536a7d;border-top:1px solid #e2ebf2;margin-top:22px;padding-top:12px}</style></head><body><main><h1>MedNova متوقف: الإعداد غير مكتمل</h1><p>لا يعمل النظام قبل ضبط الإعدادات التالية في بيئة الاستضافة. لا تُعرض القيم هنا أبداً. بعد ضبطها أعد النشر.</p><ul>${problems.map(p => `<li><code>${esc(p)}</code></li>`).join('')}</ul><p>راجع قسم «التشغيل على Vercel و Neon» في ملف README.</p><p class="en">MedNova is stopped until these settings are set in the hosting environment, then redeployed. See “Going live on Vercel + Neon” in the README.</p></main></body></html>`;
  return function handle(req, res) {
    setSecurityHeaders(res);
    if (new URL(req.url, 'http://localhost').pathname.startsWith('/api/')) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, code: 'SETUP', error: 'الإعداد غير مكتمل.' }));
    }
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : html);
  };
}
