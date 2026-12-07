# MedNova — Scan-first medication safety

واجهة عربية مبسطة لمحطة مسح الأدوية، مع تخزين مركزي في Neon PostgreSQL وسجل للحركات. المشروع مستقل وجاهز للرفع إلى GitHub. **النسخة التجريبية ليست للاستخدام السريري؛ جميع التصنيفات والكميات والتشغيلات فيها افتراضية.**

## تشغيل النسخة التجريبية

يتطلب Node.js 22.13+ وPostgreSQL. ضع DATABASE_URL في البيئة السرية للخادم فقط، ولا تضعه في المتصفح.

```sh
npm ci
npm test
node --env-file=.env server.mjs
```

افتح `http://localhost:3000`، وللإدارة `http://localhost:3000/?admin=1`. بيانات العرض تخزن في Neon ضمن نطاق تجريبي منفصل حسب البيئة (production/preview/local)، ولا تختلط ببيانات التشغيل الحقيقي. يوجد أيضاً ملف HTML مستقل للمعاينة، يتعامل مع تخزين المتصفح فقط ولا يتصل بقاعدة البيانات.

- `DEMO-NS-A`: حالة عادية.
- `DEMO-D10-A`: خطوتا تأكيد افتراضيتان لأغراض العرض؛ ليست توصية بتصنيف دواء بعينه.
- `DEMO-D5-B`: يمنع الإخراج مع وجود تشغيلة أقرب انتهاءً.
- `DEMO-D5-A`: التشغيلة الأقرب.

## قارئ الباركود

اضبط جهاز USB/Bluetooth 2D على وضع HID keyboard، لوحة المفاتيح الإنجليزية، لاحقة Enter، وتمرير FNC1/GS ASCII 29 (أو النص `<GS>` / `[GS]`). الصفحة تستقبل المسح من لوحة المفاتيح مباشرة دون التركيز في خانة أو فتح الكاميرا. أدخل الرمز يدوياً عند الحاجة. يدعم GS1 AI 01/17/10/21/11 بالشكل ذي الأقواس أو بالترميز المتصل وفق قواعد الفواصل؛ يرفض الأنماط غير المدعومة بدلاً من تخمينها. الباركود الذي يحمل GTIN فقط غير كافٍ لتحديد التشغيلة، حتى لو كان هناك صف واحد في قاعدة البيانات. لكل تشغيلة رمز داخلي فريد يبدأ `MN-` يمكن طباعته باستخدام برنامج ملصقات Code 128 معتمد في المنشأة. إدخال تاريخ الانتهاء يجب أن يطابق العبوة (ISO YYYY-MM-DD؛ في AI17 يحوّل اليوم 00 إلى آخر يوم من الشهر، والقرن 2000–2099 في هذا الإصدار). تحقق من سياسة الصلاحية المحلية.

## منطق السلامة

- مطابقة الصنف والتركيز/الشكل والتشغيلة والصلاحية والموقع، واستبعاد المحجوز والمسحوب والمنتهي وغير المعتمد وناقص الرصيد. صورة الدواء مرجعية فقط.
- LASA أو High Alert: التحقق الأول بواسطة المشغّل، ثم **تحقق مستقل من موظف ثانٍ مخوّل** يمسح بطاقته ويدخل رمزه السري؛ يرفض النظام أن يكون المراجع هو المشغّل نفسه أو موظفاً غير مخوّل بالتحقق. يعتمد ذلك على البطاقة والرمز السري وليس على التحقق الحيوي، لذا يظل الالتزام بسياسة المنشأة وعدم مشاركة الرموز ضرورياً.
- FEFO: يمنع تسجيل إخراج التشغيلة المتأخرة إذا كانت هناك تشغيلة معتمدة ومتاحة من نفس معرف الصنف وفي نفس الموقع بتاريخ أقرب. لا تجاوز تلقائياً. إذا تعذر استخدام التشغيلة الأقرب، على الصيدلية مراجعة حالتها الفعلية وتحديث المخزون بطريقة معتمدة، وليس تغيير السجل للتحايل على التحذير.
- المعاملة الذرية تعيد التحقق من الصلاحية والخطورة والرصيد وFEFO لحظة الخصم. تكرار طلب الإخراج نفسه يعيد الإيصال نفسه. التسلسل الموجود في DataMatrix يمنع التسجيل المتكرر للعبوة؛ أما الملصق الداخلي على مستوى التشغيلة فلا يحدد العبوة الفردية، لذا يلزم مسح عبوة واحدة لكل عملية مع تأكيدها.
- تعديل الكمية في الإدارة تعديل مباشر للرصيد مع سجل قبل/بعد. لا يسمح بحذف سجل الصرف من الواجهة. السجل الحالي ليس سجل تدقيقاً غير قابل للعبث على مستوى البنية التحتية.

## التشغيل الحقيقي — غير مفعل افتراضياً

تحتاج موافقة الصيدلية وسلامة المرضى وتقنية المعلومات، واختبار قبول سريري وتشغيلي، ومراجعة الأمان، قبل أي تشغيل حقيقي. لا تُدخل بيانات مرضى. لا يحل هذا النظام محل الوصفة أو نظام إدارة الدواء المعتمد أو التحقق عند الإعطاء. يظل خادم البيانات داخل شبكة مؤسسية مقيدة، مع HTTPS عبر reverse proxy، ونسخ احتياطية مجدولة ومراقبة وصلاحيات نظام التشغيل.

1. انسخ `.env.example` إلى `.env` وضع `MEDNOVA_MODE=live`، وموقع المخزون، وقاعدة PostgreSQL معتمدة منفصلة عن التجربة، وثلاثة أسرار عشوائية مختلفة عالية القوة. حدد `MEDNOVA_ORIGIN` المطابق لعنوان HTTPS الخارجي (بدون شرطة مائلة أخيرة). لا ترفع الأسرار أو ملفات البيانات إلى GitHub.
2. شغّل `node --env-file=.env server.mjs` خلف reverse proxy معتمد. بشكل افتراضي يستمع على loopback فقط. قاعدة PostgreSQL دائمة. لا تفعل التشغيل السريري على Vercel العام؛ هذا الإصدار يمنعه صراحة.
3. يهيئ المسؤول محطة المسح مرة واحدة بإدخال رمز الجهاز؛ بعد ذلك تفتح دون تسجيل دخول يومي (كوكي جهاز آمنة مدتها 180 يوماً). دخول الإدارة منفصل برمز الإدارة وجلسة مدتها 8 ساعات. تدوير سر الجلسات يلغي جميع الرموز. قبل التشغيل الموسع استبدل الرموز المشتركة بهوية مؤسسية للإدارة وإدارة فردية للأجهزة مع إمكانية إلغاء كل جهاز وتسجيل هوية الموظف عند الحاجة.
4. أدخل الأصناف والتشغيلات الفعلية وGTIN والصلاحية والرصيد وتصنيف الخطورة الذي اعتمدته الصيدلية. خصص `productId` مستقلاً لكل صنف دقيق من حيث GTIN والتركيز والشكل. يمكن إنشاء تشغيلات للصنف نفسه برمز دفعة مختلف.
5. اختبر الماسح الفعلي، FNC1، الصلاحية، انتهاء جلسة الجهاز، التزامن، وانقطاع الشبكة؛ لا تعتمد على صور العرض أو بيانات الاختبار.

### الاستضافة

Neon مربوط عبر DATABASE_URL في Vercel. عند أول طلب /api/health أو عملية مخزون، تنشأ جداول mednova_*_v1 إن لم توجد، وتضاف بيانات العرض مرة واحدة لكل نطاق demo. يتم استخدام قفل صف النطاق ومعاملة PostgreSQL واحدة لمنع السباق بين المحطات. لا توجد عودة تلقائية إلى SQLite أو ذاكرة مؤقتة عند فشل الاتصال. رابط الصحة يعرض حالة الاتصال فقط دون أسرار. لا يُرحّل أي مخزون SQLite سابق تلقائياً؛ إن وجد يلزم تصدير ومراجعة منفصلة. النسخة العامة تجريبية مشتركة؛ لا تدخل بيانات حقيقية أو بيانات مرضى. قبل التشغيل المؤسسي يلزم فصل قاعدة الإنتاج وتطبيق المصادقة الفردية وضوابط الأجهزة والتدقيق والحماية الشبكية ومراجعة مكان معالجة البيانات واعتماد الجهة.

### اختبار PostgreSQL

شغّل npm run test:db باستخدام TEST_DATABASE_URL لقاعدة اختبار منفصلة. الاختبار ينشئ نطاقاً فريداً وبيانات اصطناعية فقط؛ لا تستخدم قاعدة المستشفى.

### منع سكون الشاشة

Screen Wake Lock API مع إعادة طلب عند العودة إلى الصفحة، و زر احتياطي يظهر حالة الطلب. يعتمد على HTTPS/سياق آمن ودعم المتصفح، ولا يمنع قفل الجهاز الذي تفرضه سياسات النظام أو البطارية. اضبط الجهاز نفسه على وضع kiosk وإلغاء السكون بما يتوافق مع سياسة المنشأة.

### صور العرض

تم استخدام قصاصات مرجعية من الصور التي قدمها صاحب المشروع، دون تضمين صور الملصقات ذات الأرقام التسلسلية كاملة، وتم تمويه صورة الرف. يجب اعتماد كل صورة وربطها بالصنف الفعلي قبل أي استخدام. لا تُقرأ الصور آلياً ولا تُستخدم بديلاً عن الباركود أو الملصق.

## الاستلام الذكي — V1.2

افتح ?admin=1 وامسح باركود الدواء في بطاقة الاستلام. DataMatrix يقرأ GTIN والتشغيلة والصلاحية والتسلسل إذا كانت مشفرة. GTIN وحده يتطلب قراءة التشغيلة والصلاحية من العبوة. الصنف الجديد يتطلب تعريف الاسم والتركيز والشكل مرة واحدة، ثم تستعاد بياناته في الدفعات الجديدة. التشغيلة المعروفة تحتاج فقط كمية مضافة؛ لا تستبدل الرصيد. كل عبوة ذات تسلسل تستقبل على حدة، وتكرار الرقم يمنع تكرار الإضافة. تكرار طلب الاستلام نفسه يعيد الإيصال نفسه؛ عند خطأ الشبكة أعد المحاولة من الشاشة نفسها. جميع التغييرات تجري داخل معاملة PostgreSQL وقفل النطاق الحالي. لا يعتمد النظام التصنيف أو الاسم من رقم GTIN وحده؛ لا يوجد كتالوج خارجي مربوط. اعتماد الصيدلية مطلوب قبل الصرف. صفحة الإدارة العامة في الوضع التجريبي فقط؛ لا تدخل بيانات حقيقية.

## V2.0 — Clinical Glass / brand & motion

The supplied Alhadithah logo is rasterized from the original SVG for the navigation lockup (not redesigned). Janna LT Regular and Bold are requested through local() on workstations; their font files are proprietary and not published to the public GitHub repository. Browsers without Janna use available Arabic system fonts. To obtain identical typography everywhere, procure the webfont license and configure a licensed webfont delivery method. No external font CDN or animation library is required.

The default route opens directly to the scan station, with educational scrollytelling below it; admin remains ?admin=1. CSS view timelines are progressive enhancement, with IntersectionObserver fallback, finite scan motion and prefers-reduced-motion support. Urgent alerts have no animated entrance. No scroll hijacking. Research: https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations ; https://developer.chrome.com/docs/modern-web-guidance/guides/ui-behaviors/scroll-entry-exit-effects ; https://web.dev/articles/animations-guide ; https://web.dev/articles/prefers-reduced-motion . Clinical logic and database schema unchanged.
## V2.1 — Experience

Default / is scan-first, ?kiosk=1 enables distraction-free kiosk layout (native fullscreen requires a click and browser support), ?view=about is the independent presentation page, ?admin=1&view=analytics is read-only inventory analytics using the existing authorized list API. Charts show the most recent 100 audit events only; not a complete historical series. No estimated savings or prevented errors are presented as facts. Critical alerts remain immediate. No changes to medication safety rules, database schema or demo/live boundaries. Font policy unchanged.

## V2.2 — Asset Engine

?admin=1&view=assets: register the exact GTIN in inventory, upload a rights-cleared photo with source, review and approve. Server sanitizes JPEG and strips metadata. Approved image only appears on scan if the full product identity still matches. Withdrawal blocks subsequent image reads. No external scraping or provider API configured; official links are manual research aids. Configure MEDNOVA_ASSET_KEY (32+ random characters) in Vercel Production and redeploy to unlock write/review. Pilot storage is Neon PostgreSQL bytea, capped at 250 images and 256 KiB each; private S3 bucket not yet configured. No real hospital data/assets before approval. Demo audit records actions, not verified personnel identity.

## التطوير — Engineering foundation

| الأمر | الغرض |
|---|---|
| `npm test` | اختبارات منطق السلامة، والاستلام، والصور، وطبقة HTTP، وتطابق المخطط (دون قاعدة بيانات) |
| `npm run test:db` | اختبار PostgreSQL الحقيقي؛ يتطلب `TEST_DATABASE_URL` لقاعدة اختبار منفصلة |
| `npm run lint` | ESLint |
| `npm run format` / `format:check` | Prettier |
| `npm run build:preview` | يعيد بناء `MedNova-Preview.html` من الواجهة الحالية (esbuild)؛ أعد البناء والإيداع بعد أي تعديل في `public/` |

البنية: `server.mjs` نقطة تشغيل فقط. الإعدادات في `src/config.mjs`، والرموز الموقعة في `src/auth.mjs`، وأدوات HTTP في `src/http.mjs`، ومعالج الطلبات والصلاحيات في `src/handler.mjs`. منطق السلامة في `public/core.mjs` و`public/engine.mjs` ويُستخدم في الخادم والمتصفح معاً. الجداول تُنشأ من نصوص `SCHEMA` في `postgres-store.mjs` و`asset-store.mjs`، والملفات `db/*.sql` نسخ مطابقة يفرضها اختبار `tests/schema.test.mjs`.

GitHub Actions (`.github/workflows/ci.yml`) يشغّل عند كل push: التنسيق، وESLint، والاختبارات، واختبار PostgreSQL 16 على قاعدة مؤقتة، والتحقق من أن ملف المعاينة محدّث.

حدود معروفة: محدد المحاولات في ذاكرة العملية، وعلى الاستضافة serverless لكل نسخة عداد مستقل. لا يوجد إطار ترحيل مرقّم بعد؛ المخطط الحالي `_v1` ثابت، وأي تعديل عليه يتطلب ترحيلاً صريحاً.

## V2.3 — هوية الموظف والتحقق المستقل وجهة الصرف

- **دخول الموظف في محطة المسح:** يمسح الموظف بطاقته (Code 128 أو أي باركود يحمل رمز البطاقة، مثل `MNS-…`) ثم يدخل رمزاً سرياً من 4 إلى 8 أرقام. يُرفض الرقم المكرر أو المتسلسل. جلسة المشغّل مرتبطة بالمحطة، وتنتهي بعد 10 دقائق دون استخدام، ويحل الدخول الجديد محل السابق. كل عملية مسح وتحقق وإخراج تتطلب مشغّلاً مسجلاً.
- **قفل البطاقة:** بعد 5 رموز خاطئة تتوقف البطاقة 15 دقيقة. يُحفظ عدّاد المحاولات حتى عند رفض الطلب. تعيين رمز جديد من الإدارة يلغي القفل. على الخادم حد إضافي لمحاولات إدخال الرمز لكل عنوان.
- **التحقق المستقل:** الخطوة الثانية للأدوية عالية الخطورة أو LASA تتطلب موظفاً آخر "مخوّلاً بالتحقق" ببطاقته ورمزه.
- **القسم المستلم:** لا يُسجَّل الإخراج دون اختيار قسم نشط. يُحفظ في سجل الإخراج المشغّل والمراجع والقسم (المعرف والاسم).
- **الإدارة:** قسم "الموظفون" (إضافة، تعديل، إيقاف، إعادة تعيين الرمز، صلاحية التحقق) وقسم "الأقسام المستلمة" في `?admin=1`. لا يظهر الرمز السري أو بصمته في أي استجابة أو سجل.
- **التخزين:** الرموز مخزنة بـ scrypt مع ملح عشوائي. جدولان جديدان `mednova_staff_v1` و`mednova_departments_v1` (إصدار المخطط 2). يُنشآن تلقائياً إن لم يوجدا دون المساس بالبيانات الحالية، وتُضاف بيانات موظفين وأقسام تجريبية مرة واحدة لنطاقات العرض فقط.
- **بيانات العرض:** ممرضة `MNS-DEMO-NURSE` / 2468 (تتحقق)، صيدلي `MNS-DEMO-PHARM` / 1357 (يتحقق)، فني صيدلية `MNS-DEMO-TECH` / 9024 (لا يتحقق). أسماء افتراضية للعرض فقط.
- **حدود معروفة:** دخول الإدارة ما زال برمز مشترك، فتعديلات الإدارة لا تُنسب إلى شخص بعينه. البطاقة والرمز ليسا بديلاً عن الهوية المؤسسية (SSO) أو التحقق الحيوي. لم يُختبر ماسح بطاقات فعلي.

