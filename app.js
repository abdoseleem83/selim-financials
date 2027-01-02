/* مُولَّد تلقائيًا من src/calc.js + src/parse.js + app.src.jsx — متعدلش هنا. شغّل: npm run build */
/* دوال الحساب والتحليل — كود خالص من غير React ولا DOM.
 *
 * اتفصلت هنا عشان تبقى قابلة للاختبار: ده تطبيق بيطلع قوائم مالية وزكاة،
 * وأي غلط في الدوال دي بيطلع أرقام غلط في مستندات رسمية.
 * الاختبارات في tests/calc.test.js — شغّلها بـ npm test.
 *
 * الملف ده وحدة ES عشان الاختبارات تستوردها، وسكربت البناء بيدمجه مع
 * app.src.jsx في app.js (بيشيل كلمة export وقت البناء).
 */

const MONTH_NAMES = ["يناير", "فبراير", "مارس", "ابريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];

// تنسيق الأرقام: السالب بين قوسين زي التقارير المحاسبية
const fmt = n => {
  if (n === null || n === undefined || isNaN(n)) return "—";
  const abs = Math.abs(n);
  const s = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return n < 0 ? `(${s})` : s;
};
const DEBIT_NATURE = new Set(["asset_current", "asset_noncurrent", "sales_returns", "sales_discounts", "purchases", "cogs", "opex", "other_expense", "tax"]);

/* توحيد الإملاء العربي.
 *
 * التصنيف كله مبني على مطابقة أسماء الحسابات بتعبيرات نمطية، ودليل الحسابات
 * بيتكتب بأشكال إملائية مختلفة: "تكلفه" و"تكلفة"، "اهلاك" و"إهلاك"، "بضاعه"
 * و"بضاعة"، وأحيانًا بتشكيل أو تطويل. أي اختلاف من دول كان بيخلّي الحساب
 * يفوت كل القواعد ويقع على التخمين من طبيعة الرصيد — وده بيغيّر أرقام القوائم.
 *
 * الطريقة: بنجرّب المطابقة على النص الأصلي **و** على نسخة موحّدة من النص
 * بنمط موحّد كمان. يعني كل اللي كان بيطابق قبل كده لسه بيطابق (مجموعة أكبر
 * مش مختلفة)، وبس بنكسب أشكال الكتابة اللي كانت بتفلت.
 */
function normAr(str) {
  return String(str == null ? "" : str).replace(/[\u064B-\u0652\u0670\u0640]/g, "") // تشكيل وتطويل
  .replace(/[\u0623\u0625\u0622\u0671]/g, "\u0627") // أ إ آ ٱ ← ا
  .replace(/\u0649/g, "\u064A") // ى ← ي
  .replace(/\u0629/g, "\u0647") // ة ← ه
  .replace(/\u0624/g, "\u0648") // ؤ ← و
  .replace(/\u0626/g, "\u064A") // ئ ← ي
  .replace(/\s+/g, " ").trim();
}

// نفس التوحيد على نمط الـ regex نفسه، مع تخزين مؤقت عشان مانبنيش النمط كل مرة
const normReCache = new Map();
function normRe(re) {
  let out = normReCache.get(re);
  if (!out) {
    out = new RegExp(normAr(re.source), re.flags);
    normReCache.set(re, out);
  }
  return out;
}

// يطابق لو النص الأصلي طابق، أو لو النسخة الموحّدة طابقت النمط الموحّد
function arMatch(re, text) {
  if (re.test(text)) return true;
  return normRe(re).test(normAr(text));
}

/* v8.20: بحث عربي — «احمد» يلاقي «أحمد» و«فاطمه» تلاقي «فاطمة»، والأرقام العربية (٠١٢) تتطابق مع اللاتينية */
function arIncludes(text, q) {
  const t = String(text == null ? "" : text);
  const s = String(q == null ? "" : q).trim();
  if (!s) return true;
  if (t.includes(s)) return true;
  return normAr(normalizeDigits(t)).includes(normAr(normalizeDigits(s)));
}

/* مفتاح الحساب: الكود لو موجود، وإلا الاسم.
 * لازم يكون الكود هو الأساس عشان حسابين بنفس الاسم في فرعين مختلفين
 * مايتلغبطوش — لا في التصنيف ولا في بنود الزكاة. */
function acctKey(r) {
  if (!r) return "n:";
  return r.code ? "c:" + String(r.code).trim() : "n:" + String(r.name || "").trim();
}
function guessCategory(name = "", code = "", context = "", nature = null) {
  const n = `${name} ${context}`;
  // تكلفة البضاعة المباعة: لازم اسم الحساب نفسه هو اللي يدل على التكلفة، مش اسم أب بعيد
  // في سلسلة الأجداد — وإلا أي حساب "مشتريات" أو "مردود مشتريات" متفرّع تحت مجموعة أبوها
  // اسمها "تكلفة البضاعة المباعة" هيتصنف تكلفة بضاعة مباعة غلط بدل مشتريات/مردودات، وتختفي
  // المشتريات تمامًا من قائمة الدخل (بترجع صفر) وتتضخم تكلفة البضاعة المباعة بدل ما تتحسب
  // بالمعادلة الصحيحة (مخزون أول + مشتريات − مخزون آخر)
  if (arMatch(/تكلفة المبيعات|تكلفة البضاعة|تكلفة منتج تام/, name)) return "cogs";
  // نفس المبدأ: "مشتريات"/"مردود مشتريات" لازم تتحكم فيهم أسماء الحسابات نفسها مش أسماء
  // الأجداد — وإلا أي حساب مشتريات متفرّع تحت مجموعة أبوها فيها كلمة "بضاعة" (زي "تكلفة
  // البضاعة المباعة") هيتصنف أصل متداول غلط بسبب كلمة "بضاعة" الموجودة في اسم الأب، وتختفي
  // المشتريات من قائمة الدخل
  if (arMatch(/مردود|مرتجع/, name) && arMatch(/مشتريات|مشتري/, name)) return "purchase_returns";
  if (arMatch(/مشتريات/, name)) return "purchases";
  // حساب اسمه بيبدأ بـ«مصروف/مصاريف» هو مصروف، حتى لو فيه كلمة تانية بتوحي بأصل.
  // من غير الشرط ده، حساب زي «مصاريف- نقل وشحن بضاعه» كان بيتصنّف أصل متداول
  // بسبب كلمة «بضاعه» — وبما إن اسمه فيه «بضاعه» برضه كان بيتحسب ضمن المخزون كمان.
  // فالمبلغ كان بيتحسب مرتين: مرة بيضخّم الأصول، ومرة بينقّص تكلفة البضاعة المباعة
  // (لأنها بتتحسب بالمعادلة من المخزون) — يعني الربح بيتضخّم بضعف المبلغ بينما
  // الأصول بتتضخّم بمقداره مرة واحدة، والمركز المالي بيختل بفرق يساوي المبلغ.
  // على ميزان حقيقي (٨ شهور): ربح السنة اتضخّم 217,980.60 والمركز اختل بـ108,990.30.
  // الاستثناء: «مقدمة» (أصل) و«مستحقة» (خصم) — دول فعلاً مش مصروف الفترة.
  if (arMatch(/^\s*(مصروف|مصاريف|م\s*\/)/, name) && !arMatch(/مقدم|مستحق/, name)) return "opex";
  // نفس المشكلة مع الإهلاك: «اهلاك- سيارات» و«اهلاك- اثاث» كانوا بيتصنّفوا أصل ثابت
  // بسبب كلمة «سيارات»/«اثاث»، مع إنهم مصروف إهلاك الفترة.
  // «مجمع إهلاك» مختلف — ده مجمّع الإهلاك (أصل مقابل) وبيفضل ضمن الأصول الثابتة،
  // وهو مستثنى تلقائيًا لأن اسمه بيبدأ بـ«مجمع» مش بـ«إهلاك».
  if (arMatch(/^\s*(إهلاك|استهلاك)/, name)) return "opex";
  const rules = [[/مردودات المبيعات|مردودات مبيعات|مردود المبيعات|مردود مبيعات|مرتجع مبيعات/, "sales_returns"], [/خصم.*مبيعات|خصومات مسموح|خصم مسموح/, "sales_discounts"], [/نقد|بنك|صندوق|صناديق|خزين|خزنة|كاش|عملاء|مدين|مخزون|بضاعة|أوراق قبض|سلف|عهد/, "asset_current"], [/أصول ثابتة|عقار|آلات|أثاث|سيارات|مجمع إهلاك|مجمع اهلاك|استثمار.*طويل|شهرة/, "asset_noncurrent"], [/موردين|دائن|مصروفات مستحقة|أوراق دفع|ضريبة مستحقة|قرض قصير/, "liability_current"], [/قرض طويل|قروض طويلة|التزام طويل|مخصص.*طويل/, "liability_noncurrent"], [/رأس المال|احتياطي|أرباح مرحلة|أرباح محتجزة|جاري الشريك|حقوق الملكية|شركاء/, "equity"], [/مشتريات/, "purchases"], [/مبيعات|إيراد التشغيل|إيرادات النشاط/, "revenue"], [/مصروف|رواتب|مرتبات|إيجار|ايجار|إهلاك|اهلاك|دعاية|صيانة|كهرباء|قرطاسية|عمولات البيع|عمولات علي المبيعات|نقل وشحن|م\/ نقل|تليفون|بوفيه|نظافه|زكاه وبر|حوافز|سولار|بنزين|وقود|انتقالات|مصاريف|رسوم|تراخيص|مخالفات|غيار|كارتة الطريق|مياه|اكراميات|ادوات|مستلزمات|عمولات وفوايد/, "opex"], [/إيراد آخر|إيرادات أخرى|أرباح بيع أصل|ايراد بيع أصول|إيرادات متنوعه|إيرادات متنوعة|خصم مكتسب|بونص/, "other_income"], [/مصروف آخر|مصروفات أخرى|خسارة/, "other_expense"], [/ضريبة الدخل|ضريبة دخل/, "tax"], [/الأصول/, "asset_current"], [/الخصوم/, "liability_current"]];
  for (const [re, cat] of rules) if (arMatch(re, n)) return cat;
  // مفيش قاعدة كلمات مطابقة — مانخمّنش من أول رقم في الكود (ده بيختلف تمامًا من شركة لشركة:
  // ممكن جذر "3" يبقى مصروفات عند شركة وحقوق ملكية عند شركة تانية)، فبدل كده نخمّن من طبيعة
  // الرصيد نفسه: رصيد مدين على الأغلب مصروف، رصيد دائن على الأغلب إيراد — وده أأمن بكتير من
  // تخمين "حقوق ملكية" اللي ممكن يخفي مصروفات حقيقية من قائمة الدخل تمامًا
  if (nature === "debit") return "opex";
  if (nature === "credit") return "other_income";
  return "asset_current";
}

// تصنيف حسابات حقوق الملكية الفرعية: رأس المال / جاري الشركاء / أرباح محتجزة سنوات سابقة —
// بنبص على تعديل يدوي (bsGroup) الأول، وبعدين على اسم الحساب وسلسلة آبائه كاملة (chain)
// عشان الحسابات التحليلية الفرعية تحت "جاري الشركاء" (زي مصروفات سيارة الشريك) تاخد نفس تصنيف أبوها
function equityBucketOf(r) {
  if (r.bsGroup === "equity_capital") return "capital";
  if (r.bsGroup === "equity_partners") return "partners";
  if (r.bsGroup === "equity_retained") return "retained";
  const t = `${r.name} ${(r.chain || []).map(a => a.name).join(" ")}`;
  if (arMatch(/محتجز|مرحل|أرباح سابقة/, t)) return "retained";
  if (arMatch(/جاري|مسحوب|سحب|مدفوعات|موزع|توزيع/, t)) return "partners";
  return "capital";
}

/* هل أرباح الفترة مقفّلة على جاري الشركاء؟
 *
 * برامج الحسابات كتير بتعمل قيد إقفال/توزيع بتحوّل ربح الفترة على جاري الشركاء،
 * لكن ميزان المراجعة بيفضل شايل حركة الأرباح والخسائر زي ما هي. ساعتها الربح
 * موجود مرتين في حقوق الملكية: مرة كربح فترة، ومرة جوه رصيد جاري الشركاء —
 * وحقوق الملكية تطلع أكبر من الحقيقة بفرق = الربح بالظبط، والميزانية ما تتزنش.
 *
 * الكشف من الميزان نفسه من غير أي إعداد يدوي: حركة جاري الشركاء خلال السنة
 * (رصيد آخر المدة − رصيد أول المدة) بتتقارن بربح السنة. لو الاتنين متساويين في
 * حدود 1% (وبحد أدنى 1000 جنيه) يبقى الربح اتحوّل على الجاري ومش بنضيفه تاني.
 * بيرجّع الأرقام اللي اتقارنت عشان تتعرض للمستخدم بدل ما القرار يبقى صندوق أسود. */
function profitClosedInPartners(periodRows, equityAccountRows, ytdProfit, hasOpening) {
  const r2 = n => Math.round(n * 100) / 100;
  const partners = (equityAccountRows || []).filter(r => equityBucketOf(r) === "partners");
  const end = r2(partners.reduce((s, r) => s + r.amount, 0));
  if (!hasOpening) return { closed: false, end, open: null, move: null, tol: null };
  let open = 0;
  (periodRows || []).forEach(r => {
    if (r.category !== "equity" || equityBucketOf(r) !== "partners") return;
    open += -(r.opening || 0); // الرصيد الافتتاحي مخزّن بإشارة: موجب = مدين
  });
  open = r2(open);
  const move = r2(end - open);
  const profit = Number(ytdProfit) || 0;
  const tol = Math.min(Math.max(1000, Math.abs(profit) * 0.01), Math.abs(profit) / 2);
  const closed = Math.abs(profit) > 0 && Math.abs(move - profit) <= tol;
  return { closed, end, open, move, tol };
}

/* 9.11: جاري الشريك قبل إضافة ربح الفترة.
 *
 * برامج الحسابات كتير بتعمل قيد إقفال بيحوّل ربح السنة على جاري الشركاء. لو قرينا
 * الجاري من آخر ميزان وجمعنا عليه نصيب الشريك من الربح، الربح بيتحسب مرتين.
 * القاعدة: نلاقي الشهر اللي ربح الفترة اتضاف فيه على الجاري (حركة الجاري من الشهر
 * اللي قبله ≈ ربح السنة لحد الشهر ده) وناخد أرصدة الجاري من الشهر اللي قبله.
 * لو الإقفال حصل في أول شهر في السنة، بناخد الأرصدة الافتتاحية.
 * ولو مفيش أثر لإقفال الربح على الجاري، بنرجّع آخر ميزان زي ما هو — مفيش عدّ مزدوج
 * في الحالتين، والملاحظة في التقرير بتقول الجاري اتقرأ من فين.
 */
function partnersCurrentBeforeProfit({
  periods,
  year,
  cogsMethod
}) {
  const r2 = n => Math.round(n * 100) / 100;
  const yp = (periods || []).filter(p => p.year === year).sort((a, b) => a.month - b.month);
  if (!yp.length) return null;
  const curRowsOf = p => ((computeFigures(p.rows, 0, cogsMethod).equityAccountRows) || []).filter(r => equityBucketOf(r) === "partners");
  const sumRows = rows => r2((rows || []).reduce((s, r) => s + r.amount, 0));
  const openRowsOf = p => {
    let has = false;
    const rows = [];
    (p.rows || []).forEach(r => {
      if (r.category !== "equity" || equityBucketOf(r) !== "partners") return;
      has = true;
      rows.push({
        name: r.name,
        amount: -(r.opening || 0)
      });
    });
    return has ? rows : null;
  };
  let ytd = 0;
  let prevRows = null;
  let prevPeriod = null;
  for (let i = 0; i < yp.length; i++) {
    const p = yp[i];
    const figs = periodFigures(periods, p, 0, cogsMethod);
    ytd = r2(ytd + (figs.netProfit || 0));
    const rows = curRowsOf(p);
    const base = i === 0 ? (openRowsOf(p) ? sumRows(openRowsOf(p)) : null) : sumRows(prevRows);
    if (base !== null && Math.abs(ytd) > 0) {
      const move = r2(sumRows(rows) - base);
      const tol = Math.min(Math.max(1000, Math.abs(ytd) * 0.01), Math.abs(ytd) / 2);
      if (Math.abs(move - ytd) <= tol) {
        if (i === 0) {
          const openRows = openRowsOf(p);
          if (openRows) return {
            rows: openRows,
            mode: "opening",
            matchedPeriod: p,
            beforePeriod: null
          };
        } else return {
          rows: prevRows,
          mode: "before",
          matchedPeriod: p,
          beforePeriod: prevPeriod
        };
      }
    }
    prevRows = rows;
    prevPeriod = p;
  }
  return {
    rows: curRowsOf(yp[yp.length - 1]),
    mode: "no-close",
    matchedPeriod: null,
    beforePeriod: yp[yp.length - 1]
  };
}

// الأرقام في ملفات الإكسل العربية بتيجي بأشكال كتير: أرقام هندية (٠١٢٣ / ۰۱۲۳)،
// فواصل آلاف عربية (٬)، وسالب متكتب بين قوسين (1,234) زي تقارير المحاسبة.
// لو ما نظّفناش ده، parseFloat بيرجّع NaN والقيمة بتتحوّل صفر من غير أي تحذير — يعني بيانات ضايعة بصمت.
function normalizeDigits(str) {
  return String(str).replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0)).replace(/[\u066B]/g, ".") // الفاصلة العشرية العربية
  .replace(/[\u066C\u00A0\u2009\u202F]/g, ""); // فاصلة الآلاف العربية والمسافات غير القابلة للكسر
}
function numericFromCell(raw) {
  let s = normalizeDigits(String(raw).trim());
  let paren = false;
  // (1,234) و 1,234- و -1,234 كلهم يعني سالب
  if (/^\(.*\)$/.test(s)) {
    paren = true;
    s = s.slice(1, -1).trim();
  }
  // أرقام بمسافة كفاصل آلاف (1 234 567.50) ونمط أوروبي (1.234,50): قبل كده كانت بتتقرا 1 و1.2345 من غير أي تنبيه
  if (/^[-+]?\d{1,3}(?: \d{3})+(?:\.\d+)?-?$/.test(s)) s = s.replace(/ /g, "");else if (/^[-+]?\d{1,3}(?:\.\d{3})+,\d{1,2}-?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  s = s.replace(/,/g, "").replace(/^\+/, "");
  if (/-$/.test(s)) s = "-" + s.slice(0, -1).trim(); // السالب اللاحق (شائع في تصدير بعض البرامج)
  const v = parseFloat(s);
  if (isNaN(v)) return NaN;
  return paren ? -Math.abs(v) : v;
}
function parseAmountCell(raw) {
  if (raw === null || raw === undefined || raw === "") return {
    value: 0,
    nature: null
  };
  let s = normalizeDigits(String(raw).trim());
  let nature = null;
  // علامة Dr / Cr في آخر الرقم (500 Cr = دائن) — قبل كده كانت Cr بتتقرا مدين
  const drcr = s.match(/\s*\b(dr|cr)\.?$/i);
  if (drcr) {
    nature = drcr[1].toLowerCase() === "dr" ? "debit" : "credit";
    s = s.slice(0, drcr.index).trim();
  }
  const last = s.slice(-1);
  if (!nature && (last === "م" || last === "د")) {
    nature = last === "م" ? "debit" : "credit";
    s = s.slice(0, -1).trim();
  }
  const value = numericFromCell(s);
  if (isNaN(value)) return {
    value: 0,
    nature: null
  };
  if (nature) return {
    value: Math.abs(value),
    nature
  };
  if (value !== 0) return {
    value: Math.abs(value),
    nature: value < 0 ? "credit" : "debit"
  };
  return {
    value: 0,
    nature: null
  };
}
function cleanAccName(raw) {
  // لازم trim الأول: خلايا الإكسل بتيجي بمسافات زايدة كتير، والقوس الأخير
  // في "[1010] " مكانش بيتشال لأن ]$ مش بيطابق قبل ما المسافة تتشال —
  // فاسم الحساب كان بيفضل فيه ] تايهة ومايطابقش التصنيف المحفوظ عليه
  return String(raw ?? "").trim().replace(/^\[/, "").replace(/\]$/, "").replace(/-+\s*$/, "").trim();
}
function parseSignedNum(raw) {
  if (raw === null || raw === undefined || raw === "") return 0;
  let s = normalizeDigits(String(raw).trim());
  s = s.replace(/\s*\b(dr|cr)\.?$/i, "");
  const last = s.slice(-1);
  if (last === "م" || last === "د") s = s.slice(0, -1).trim();
  const v = numericFromCell(s);
  return isNaN(v) ? 0 : v;
}
/* 8.30: حساب مخزون = بنفس منطق الميزانية: التصنيف اليدوي، ثم الأب في الشجرة، ثم اسم الحساب */
function isInventoryRow(r) {
  if (r.category !== "asset_current" && r.category !== "asset_noncurrent") return false;
  if (r.subtype || arMatch(/متاجرة|تحويل|أول المدة/, r.name)) return false;
  if (r.bsGroup) return r.bsGroup === "inventory";
  for (const a of r.chain || []) {
    const n = a.name || "";
    if (arMatch(/مدينين|مدينون|ارصدة مدينة|أرصدة مدينة/, n) || arMatch(/^\s*(ال)?(صندوق|صناديق|خزينة|خزائن|خزنة|نقدية|نقديه|بنوك|بنك)\s*$/, n)) return false;
    if (arMatch(/^\s*(ال)?(مخزون|مخازن|بضاعة|بضائع)(\s|$)/, n)) return true;
  }
  return arMatch(/مخزون|بضاعة|بضائع/, r.name);
}

/* 8.30: استهلاك المرافق (كهرباء/مياه…) مصروف تشغيل مش إهلاك أصول */
function isDepreciationName(n) {
  return arMatch(/إهلاك|استهلاك/, n || "") && !arMatch(/استهلاك\s*(ال)?(كهربا|مياه|ماء|غاز|وقود|سولار|بنزين|تليفون|انترنت|إنترنت)/, n || "");
}

/* 8.30: ترتيب ملفات الرفع المجمع: السنة ثم اسم الشهر لو موجودين في اسم الملف */
function fileMonthKey(name) {
  const t = normAr(normalizeDigits(name));
  const m = ["يناير", "فبراير", "مارس", "ابريل", "مايو", "يونيو", "يوليو", "اغسطس", "سبتمبر", "اكتوبر", "نوفمبر", "ديسمبر"].findIndex(x => t.includes(normAr(x)));
  const y = /20\d\d/.exec(t);
  return m < 0 ? 0 : (y ? Number(y[0]) : 0) * 100 + m + 1;
}

function computeFigures(rows, openingInventory, forcedCogsMethod) {
  // للمركز المالي: نستخدم رصيد نهاية المدة (debit/credit) حسب طبيعة التصنيف
  const val = r => DEBIT_NATURE.has(r.category) ? r.debit - r.credit : r.credit - r.debit;
  // لقائمة الدخل: نستخدم صافي حركة الشهر (netDebit - netCredit) لو متوفرة، وإلا رصيد النهاية
  const mov = r => {
    if (r.netDebit === undefined && r.netCredit === undefined) return val(r);
    const nd = r.netDebit || 0,
      nc = r.netCredit || 0;
    return DEBIT_NATURE.has(r.category) ? nd - nc : nc - nd;
  };
  const byCat = cat => rows.filter(r => r.category === cat);
  const sum = cat => byCat(cat).reduce((s, r) => s + val(r), 0); // رصيد (مركز مالي)
  const sumMov = cat => byCat(cat).reduce((s, r) => s + mov(r), 0); // حركة (قائمة دخل)

  const grossSales = sumMov("revenue");
  const salesReturns = sumMov("sales_returns");
  const salesDiscounts = sumMov("sales_discounts");
  const netSales = grossSales - salesReturns - salesDiscounts;
  const returnsRatio = grossSales ? salesReturns / grossSales : 0;

  // المخزون: من حساب المخزون بالميزانية فقط — أول المدة = رصيد بداية، آخر المدة = رصيد نهاية
  // نستبعد حسابات المخزون تحت المتاجرة والتحويلات (قيود تسوية)
  const invRows = rows.filter(isInventoryRow);
  // نفس مبدأ إصلاح النقدية: حساب مخزون برصيد دائن (غير طبيعي) لازم يتخصم من الإجمالي، مش يتجمع عليه
  const closingInventory = invRows.reduce((s, r) => s + (r.debit - r.credit), 0);
  const openingInvFromAccounts = invRows.reduce((s, r) => s + (r.opening || 0), 0);
  const openInv = openingInvFromAccounts > 0 ? openingInvFromAccounts : openingInventory || 0;
  const purchases = sumMov("purchases") - sumMov("purchase_returns");
  // بعض الشركات بتسجّل تكلفة البضاعة المباعة مباشرة في حسابات مستقلة بالميزان،
  // وبعضها بتحسبها بالمعادلة (مخزون أول + مشتريات − مخزون آخر). ندعم الطريقتين:
  // لو فيه حسابات تكلفة بضاعة مباعة برصيد فعلي، نستخدمها كما هي؛ وإلا نستخدم المعادلة.
  const isCogsName = n => arMatch(/تكلفة\s*(ال)?بضاع|تكلفة\s*المبيعات/, n);
  const directCogsRows = rows.filter(r => r.category === "cogs" || isCogsName(r.name) && r.category !== "revenue" && r.category !== "sales_returns" && r.category !== "sales_discounts" && !/^(asset|liability|equity)/.test(r.category));
  const directCogs = directCogsRows.reduce((s, r) => {
    const nd = r.netDebit || 0,
      nc = r.netCredit || 0;
    // تكلفة البضاعة المباعة طبيعتها مدينة
    return s + (r.netDebit !== undefined || r.netCredit !== undefined ? nd - nc : r.debit - r.credit);
  }, 0);
  // لو الشركة محددة طريقة ثابتة (من إعدادات الشركة)، نلتزم بيها بدل الاكتشاف التلقائي —
  // ده بيمنع تذبذب الطريقة بين شهر وشهر لنفس الشركة بسبب اختلاف الحسابات المستخدمة في كل ميزان
  const useDirectCogs = forcedCogsMethod === "direct" ? true : forcedCogsMethod === "formula" ? false : Math.abs(directCogs) > 0.004;
  const cogs = useDirectCogs ? directCogs : openInv + purchases - closingInventory;
  const cogsMethod = useDirectCogs ? "direct" : "formula";
  const grossProfit = netSales - cogs;
  const grossMargin = netSales ? grossProfit / netSales : 0;

  // المصروفات: تُجمَّع حسابات الإهلاك كلها في سطر واحد بدل تفريطها
  const opexRaw = byCat("opex").filter(r => !(useDirectCogs && directCogsRows.includes(r))).map(r => ({
    code: r.code,
    name: r.name,
    amount: mov(r)
  })).filter(r => Math.abs(r.amount) > 0.004);
  const isDep = isDepreciationName;
  const depTotal = opexRaw.filter(r => isDep(r.name)).reduce((s, r) => s + r.amount, 0);
  const opexRows = opexRaw.filter(r => !isDep(r.name));
  if (Math.abs(depTotal) > 0.004) opexRows.push({
    name: "إهلاك الأصول الثابتة",
    amount: depTotal
  });
  const opex = opexRows.reduce((s, r) => s + r.amount, 0);
  const opexRatio = netSales ? opex / netSales : 0;
  const operatingProfit = grossProfit - opex;
  const operatingMargin = netSales ? operatingProfit / netSales : 0;
  const otherIncomeRows = byCat("other_income").map(r => ({
    code: r.code,
    name: r.name,
    amount: mov(r)
  })).filter(r => Math.abs(r.amount) > 0.004);
  const otherIncome = otherIncomeRows.reduce((s, r) => s + r.amount, 0);
  const otherExpense = sumMov("other_expense");
  const tax = sumMov("tax");
  const netProfit = operatingProfit + otherIncome - otherExpense - tax;
  const netMargin = netSales ? netProfit / netSales : 0;
  const oci = sumMov("oci");
  const totalComprehensive = netProfit + oci;
  const assetCurrentRows = byCat("asset_current").map(r => ({
    code: r.code,
    name: r.name,
    amount: val(r)
  })).filter(r => r.amount);
  const assetNoncurrentRows = byCat("asset_noncurrent").map(r => ({
    code: r.code,
    name: r.name,
    amount: val(r)
  })).filter(r => r.amount);
  const liabilityCurrentRows = byCat("liability_current").map(r => ({
    code: r.code,
    name: r.name,
    amount: val(r)
  })).filter(r => r.amount);
  const liabilityNoncurrentRows = byCat("liability_noncurrent").map(r => ({
    code: r.code,
    name: r.name,
    amount: val(r)
  })).filter(r => r.amount);
  const equityAccountRows = byCat("equity").map(r => ({
    code: r.code,
    name: r.name,
    amount: val(r),
    chain: r.chain,
    bsGroup: r.bsGroup
  })).filter(r => r.amount);
  const currentAssets = assetCurrentRows.reduce((s, r) => s + r.amount, 0);
  const nonCurrentAssets = assetNoncurrentRows.reduce((s, r) => s + r.amount, 0);
  const totalAssets = currentAssets + nonCurrentAssets;
  const currentLiab = liabilityCurrentRows.reduce((s, r) => s + r.amount, 0);
  const nonCurrentLiab = liabilityNoncurrentRows.reduce((s, r) => s + r.amount, 0);
  const totalLiab = currentLiab + nonCurrentLiab;
  const equityAccounts = equityAccountRows.reduce((s, r) => s + r.amount, 0);
  const totalEquity = equityAccounts + netProfit;
  const totalLiabEquity = totalLiab + totalEquity;
  const inv = /مخزون|بضاعة|بضائع/;
  const srcRows = rows;
  const chainText = r => `${r.name} ${(r.chain || []).map(a => a.name).join(" ")}`;
  // تجاوز يدوي لموضع الحساب في المركز المالي (يحدده المستخدم من زر التعديل — أو من تصنيف الأب في شاشة التصنيف)
  // فهرس يُبنى مرة واحدة بمفتاح كود الحساب (والاسم احتياطي لو الميزان من غير أكواد).
  // قبل كده كان في srcRows.find بالاسم جوّه فلاتر بتلف هي كمان على الحسابات — تعقيد تربيعي؛
  // والأهم إن المفتاح كان الاسم، فحسابين بنفس الاسم في فرعين مختلفين كانوا بياخدوا تصنيف
  // الحساب الأول وأرقامهم بتتجمّع في بند واحد غلط. الكود بيفصلهم صح.
  const keyOf = r => r && r.code ? "c:" + r.code : "n:" + (r && r.name || "");
  const byKey = new Map();
  for (let i = 0; i < srcRows.length; i++) {
    const k = keyOf(srcRows[i]);
    if (!byKey.has(k)) byKey.set(k, srcRows[i]);
  }
  const srcOf = r => byKey.get(keyOf(r));
  const ovOf = r => {
    const x = srcOf(r);
    return x && x.bsGroup ? x.bsGroup : null;
  };
  const isCashName = n => arMatch(/نقد|بنك|صندوق|صناديق|خزين|خزائن|خزنة|عهد|كاش|محفظ/, n);
  /* مجموعة الحساب من أبيه في شجرة الحسابات (الكود) مش من اسمه هو: حساب اسمه «امانات الكاش» تحت
   * «مدينين أخرى» لازم يفضل مدين — مش يروح للنقدية بسبب كلمة «كاش». بنمشي من أقرب أب لأبعد أب،
   * وأول أب اسمه مجموعة معروفة (صندوق/بنوك/مدينين/مخزون) هو اللي بيحدد. لو مفيش، بنرجع للاسم. */
  const CHAIN_GROUPS = [["debtors", /مدينين|مدينون|ارصدة مدينة|أرصدة مدينة/], ["cash", /^\s*(ال)?(صندوق|صناديق|خزينة|خزائن|خزنة|نقدية|نقديه|بنوك|بنك)\s*$/], ["inventory", /^\s*(ال)?(مخزون|مخازن|بضاعة|بضائع)(\s|$)/]];
  const chainGroupOf = r => {
    const full = srcOf(r) || r; // الصفوف المختصرة (code/name/amount) من غير chain — نرجع للصف الأصلي
    for (const anc of full.chain || []) {
      for (const [g, re] of CHAIN_GROUPS) if (arMatch(re, anc.name || "")) return g;
    }
    return null;
  };
  // ترتيب القواعد مهم: تأمين قبل مخزن (عشان "تأمين مخزن..." ميدخلش غلط في المخازن)،
  // وبنوك/خزائن قبل مخازن، وبنبص على سلسلة الآباء كمان مش بس اسم الحساب نفسه —
  // عشان الحسابات التحليلية الفرعية (زي "سولار سيارة..." تحت "جاري الشركاء") تاخد نفس مكان أبوها
  const bucketOf = r => {
    const ov = ovOf(r);
    if (ov) return ov;
    const t = chainText(r);
    const cg = chainGroupOf(r); // الأب الأول (بالكود/الشجرة) قبل اسم الحساب نفسه
    if (cg === "debtors") return arMatch(/تأمين/, t) ? "deposits" : arMatch(/سلفة|سلف/, r.name) ? "advances" : "other_debtors";
    if (cg === "inventory") return "inventory";
    if (cg === "cash") return arMatch(/بنك/, t) ? "banks" : arMatch(/عهد/, t) ? "custody" : "treasury";
    if (arMatch(/تأمين/, t)) return "deposits";
    if (arMatch(/بنك/, t)) return "banks";
    // العهد (عهدة موظف/سيارة نقدية) منفصلة عن الخزائن الفعلية — نفس طبيعة النقدية بس بند مختلف في العرض
    if (arMatch(/عهد/, t)) return "custody";
    if (arMatch(/نقد|صندوق|صناديق|خزين|خزائن|خزنة|كاش|محفظ/, t)) return "treasury";
    if (arMatch(/مخزون|بضاعة|بضائع|مخزن/, t) && !arMatch(/متاجرة|تحويل|أول المدة/, r.name)) return "inventory";
    // حساب فيه "جاري" وهو لسه مصنّف كأصل (مش حقوق ملكية) غالبًا حساب جاري شريك اتصنف غلط —
    // منحطوش في «سلف» عشان القيم بتاعته بتبقى ضخمة وبالسالب وبتشوّه البند؛ يفضل في «أرصدة مدينة أخرى» لحد ما يتصحح تصنيفه من شاشة التصنيف
    if (arMatch(/جاري/, t)) return "other_debtors";
    if (arMatch(/سلفة|سلف/, t)) return "advances";
    return "other_debtors";
  };
  const inGroup = (r, g) => {
    const ov = ovOf(r);
    if (ov) return ov === g;
    const cg = chainGroupOf(r);
    if (cg && (g === "cash" || g === "inventory")) return cg === g; // تصنيف الأب بيغلب اسم الحساب
    if (g === "cash") return isCashName(r.name);
    if (g === "inventory") return arMatch(inv, r.name) && !arMatch(/متاجرة|تحويل|أول المدة/, r.name);
    return false;
  };
  const cashRows = assetCurrentRows.filter(r => inGroup(r, "cash"));
  const cash = cashRows.reduce((s, r) => s + r.amount, 0);
  const bySubtype = st => srcRows.filter(r => r.subtype === st && !r.bsGroup);
  const sumRows = arr => arr.reduce((s, r) => s + (DEBIT_NATURE.has(r.category) ? r.debit - r.credit : r.credit - r.debit), 0);
  const customerDebt = Math.abs(sumRows(bySubtype("customer_debt")));
  const customerPrepaid = Math.abs(sumRows(bySubtype("customer_prepaid")));
  const supplierDebt = Math.abs(sumRows(bySubtype("supplier_debt")));
  const supplierPrepaid = Math.abs(sumRows(bySubtype("supplier_prepaid")));
  const openingInventoryFromTB = openingInvFromAccounts;

  // ===== الأرباح المتراكمة قبل الفترة، مقروءة من الميزان نفسه =====
  // كتير من برامج الحسابات مبتقفلش حسابات الإيراد والمصروف آخر كل فترة، فبتفضل
  // شايلة أرصدة متراكمة من فترات سابقة. النتيجة إن الأرصدة الافتتاحية للمركز
  // المالي لوحدها مش متزنة، والفرق بالظبط = الأرباح المتراكمة اللي لسه متسجّلتش
  // في حساب أرباح مرحلة. (الأصول − الخصوم − حقوق الملكية) على الأرصدة الافتتاحية
  // = الربح المتراكم لحد بداية الفترة، بحكم معادلة الميزانية نفسها.
  // لو الميزان مقفول صح، الرقم ده بيطلع صفر ومبيأثرش على حاجة.
  const BALANCE_SHEET_CATS = new Set(["asset_current", "asset_noncurrent", "liability_current", "liability_noncurrent", "equity"]);
  const bsRows = rows.filter(r => BALANCE_SHEET_CATS.has(r.category));
  // الرصيد الافتتاحي مخزّن بإشارة: موجب = مدين، سالب = دائن
  const hasOpening = bsRows.some(r => (r.opening || 0) !== 0);
  const openingRetained = round2(bsRows.reduce((s, r) => s + (r.opening || 0), 0));

  // ===== المركز المالي المجمّع (بشكل الإكسيل) — القديم: خزائن+بنوك مجمّعين، ومدينون فيها كل حاجة غير مصنّفة =====
  const cashGroup = cashRows.map(r => ({
    code: r.code,
    name: r.name,
    amount: r.amount
  })).filter(r => Math.abs(r.amount) > 0.004);
  const otherDebtorRows = assetCurrentRows.filter(r => {
    const ov = ovOf(r);
    const src = srcOf(r);
    if (src && (src.subtype === "customer_debt" || src.subtype === "supplier_prepaid")) return false;
    if (ov) return ov === "debtors";
    const cg = chainGroupOf(r);
    if (cg === "debtors") return true; // تحت «مدينين» بالشجرة = مدين، مهما كان اسمه
    if (cg === "cash" || cg === "inventory") return false;
    if (isCashName(r.name)) return false;
    if (inv.test(r.name)) return false;
    return true;
  }).map(r => ({
    code: r.code,
    name: r.name,
    amount: r.amount
  })).filter(r => Math.abs(r.amount) > 0.004);
  const debtorsGroup = otherDebtorRows.slice();

  // ===== المركز المالي التفصيلي الجديد — حسب طلب المستخدم: خزائن / بنوك / مخازن / سلف / عملاء مستحق / دفعات مقدمة موردين / تأمين / أرصدة مدينة أخرى =====
  const bucketRows = g => srcRows.filter(r => {
    if (r.category !== "asset_current") return false;
    // r هو الحساب نفسه من الميزان، فمفيش داعي لأي بحث — البحث بالاسم كان ممكن يرجّع حساب تاني بنفس الاسم
    if (r.subtype === "customer_debt" || r.subtype === "customer_prepaid" || r.subtype === "supplier_prepaid" || r.subtype === "supplier_debt") return false;
    return bucketOf(r) === g;
  }).map(r => ({
    code: r.code,
    name: r.name,
    amount: val(r)
  })).filter(r => Math.abs(r.amount) > 0.004);
  const treasuryGroup = bucketRows("treasury");
  const custodyGroup = bucketRows("custody");
  const banksGroup = bucketRows("banks");
  const inventoryGroup = bucketRows("inventory");
  const advancesGroup = bucketRows("advances");
  const depositsGroup = bucketRows("deposits");
  const otherDebtorsGroup = bucketRows("other_debtors");
  const receivablesGroup = []; // عملاء مستحق
  if (customerDebt > 0.004) receivablesGroup.push({
    name: "ذمم العملاء المدينة (مستحق على العملاء)",
    amount: customerDebt
  });
  assetCurrentRows.filter(r => {
    if (ovOf(r) !== "receivables") return false;
    const src = srcOf(r);
    if (src && (src.subtype === "customer_debt" || src.subtype === "customer_prepaid" || src.subtype === "supplier_prepaid")) return false;
    return true;
  }).forEach(r => {
    if (Math.abs(r.amount) > 0.004) receivablesGroup.push({
      name: r.name,
      amount: r.amount
    });
  });
  const supplierPrepaidGroup = []; // دفعات مقدمة موردين
  if (supplierPrepaid > 0.004) supplierPrepaidGroup.push({
    name: "دفعات مقدمة للموردين (أرصدة موردين مدينة)",
    amount: supplierPrepaid
  });
  assetCurrentRows.filter(r => {
    if (ovOf(r) !== "supplierPrepaid") return false;
    const src = srcOf(r);
    if (src && (src.subtype === "customer_debt" || src.subtype === "customer_prepaid" || src.subtype === "supplier_prepaid")) return false;
    return true;
  }).forEach(r => {
    if (Math.abs(r.amount) > 0.004) supplierPrepaidGroup.push({
      name: r.name,
      amount: r.amount
    });
  });

  // الخصوم المتداولة: موردين مستحق / دفعات مقدمة عملاء / أرصدة دائنة أخرى
  const otherCreditorRows = liabilityCurrentRows.filter(r => {
    const ov = ovOf(r);
    const src = srcOf(r);
    if (src && (src.subtype === "supplier_debt" || src.subtype === "customer_prepaid")) return false;
    if (ov) return ov === "creditors" || ov === "other_creditors";
    return true;
  }).map(r => ({
    code: r.code,
    name: r.name,
    amount: r.amount
  })).filter(r => Math.abs(r.amount) > 0.004);
  const creditorsGroup = [];
  if (supplierDebt > 0.004) creditorsGroup.push({
    name: "موردون (أرصدة دائنة — مستحق للموردين)",
    amount: supplierDebt
  });
  if (customerPrepaid > 0.004) creditorsGroup.push({
    name: "دفعات مقدمة من العملاء (أرصدة عملاء دائنة)",
    amount: customerPrepaid
  });
  otherCreditorRows.forEach(r => creditorsGroup.push(r));
  const suppliersPayableGroup = supplierDebt > 0.004 ? [{
    name: "موردون (أرصدة دائنة — مستحق للموردين)",
    amount: supplierDebt
  }] : [];
  liabilityCurrentRows.filter(r => {
    if (ovOf(r) !== "creditors") return false;
    const src = srcOf(r);
    if (src && (src.subtype === "supplier_debt" || src.subtype === "customer_prepaid")) return false;
    return true;
  }).forEach(r => {
    if (Math.abs(r.amount) > 0.004) suppliersPayableGroup.push({
      name: r.name,
      amount: r.amount
    });
  });
  const customerPrepaidGroup = customerPrepaid > 0.004 ? [{
    name: "دفعات مقدمة من العملاء (أرصدة عملاء دائنة)",
    amount: customerPrepaid
  }] : [];
  liabilityCurrentRows.filter(r => {
    if (ovOf(r) !== "customerPrepaidLiab") return false;
    const src = srcOf(r);
    if (src && (src.subtype === "supplier_debt" || src.subtype === "customer_prepaid")) return false;
    return true;
  }).forEach(r => {
    if (Math.abs(r.amount) > 0.004) customerPrepaidGroup.push({
      name: r.name,
      amount: r.amount
    });
  });
  const otherCreditorsGroup = liabilityCurrentRows.filter(r => {
    const ov = ovOf(r);
    const src = srcOf(r);
    if (src && (src.subtype === "supplier_debt" || src.subtype === "customer_prepaid")) return false;
    if (ov) return ov === "other_creditors";
    return !ov;
  }).map(r => ({
    code: r.code,
    name: r.name,
    amount: r.amount
  })).filter(r => Math.abs(r.amount) > 0.004);

  // شبكة أمان للمركز المالي: مجموع بنود الأصول المتداولة المعروضة لازم يساوي إجمالي الأصول المتداولة.
  // لو حساب (مثلاً بتصنيف يدوي لمجموعة مش معروضة هنا) دخل في الإجمالي ومظهرش كسطر، نعرضه صراحة
  // بدل ما الإجمالي يبان أكبر من مجموع السطور. بتشتغل بس لو فيه فرق؛ لو الأرقام متطابقة مفيش أي تغيير.
  {
    const shown = [treasuryGroup, custodyGroup, banksGroup, inventoryGroup, advancesGroup, depositsGroup, otherDebtorsGroup, receivablesGroup, supplierPrepaidGroup];
    const shownSum = shown.reduce((t, g) => t + g.reduce((s, r) => s + r.amount, 0), 0);
    const residual = currentAssets - shownSum;
    if (Math.abs(residual) > 0.005) {
      const shownCodes = new Set();
      shown.forEach(g => g.forEach(r => {
        if (r.code) shownCodes.add(r.code);
      }));
      const aggSub = new Set(["customer_debt", "customer_prepaid", "supplier_prepaid", "supplier_debt"]);
      const missing = assetCurrentRows.filter(r => {
        if (r.code && shownCodes.has(r.code)) return false;
        const src = srcOf(r);
        if (src && aggSub.has(src.subtype)) return false;
        const ov = ovOf(r);
        if (ov === "receivables" || ov === "supplierPrepaid") return false;
        return true;
      });
      const missingSum = missing.reduce((s, r) => s + r.amount, 0);
      if (missing.length && Math.abs(missingSum - residual) < 0.01) {
        missing.forEach(r => otherDebtorsGroup.push({
          code: r.code,
          name: r.name,
          amount: r.amount
        }));
      } else {
        otherDebtorsGroup.push({
          name: "أصول متداولة غير مبوّبة (للمراجعة)",
          amount: residual
        });
      }
    }
  }
  const balanceGroups = {
    // مجموعات قديمة (متبقية للتوافق مع وحدة الزكاة وأي حسابات أخرى تعتمد عليها)
    cash: {
      title: "أولاً: النقدية والخزائن",
      rows: cashGroup,
      total: cashGroup.reduce((s, r) => s + r.amount, 0)
    },
    debtors: {
      title: "المدينون",
      rows: debtorsGroup,
      total: debtorsGroup.reduce((s, r) => s + r.amount, 0)
    },
    // المجموعات التفصيلية الجديدة لعرض المركز المالي
    treasury: {
      title: "أولاً: خزائن",
      rows: treasuryGroup,
      total: treasuryGroup.reduce((s, r) => s + r.amount, 0)
    },
    custody: {
      title: "ثانياً: العهد",
      rows: custodyGroup,
      total: custodyGroup.reduce((s, r) => s + r.amount, 0)
    },
    banks: {
      title: "ثالثاً: بنوك",
      rows: banksGroup,
      total: banksGroup.reduce((s, r) => s + r.amount, 0)
    },
    receivables: {
      title: "رابعاً: عملاء مستحق",
      rows: receivablesGroup,
      total: receivablesGroup.reduce((s, r) => s + r.amount, 0)
    },
    supplierPrepaid: {
      title: "خامساً: دفعات مقدمة موردين",
      rows: supplierPrepaidGroup,
      total: supplierPrepaidGroup.reduce((s, r) => s + r.amount, 0)
    },
    inventory: {
      title: "سادساً: مخازن",
      rows: inventoryGroup,
      total: inventoryGroup.reduce((s, r) => s + r.amount, 0)
    },
    advances: {
      title: "سابعاً: سلف",
      rows: advancesGroup,
      total: advancesGroup.reduce((s, r) => s + r.amount, 0)
    },
    deposits: {
      title: "ثامناً: تأمين",
      rows: depositsGroup,
      total: depositsGroup.reduce((s, r) => s + r.amount, 0)
    },
    otherDebtors: {
      title: "تاسعاً: أرصدة مدينة أخرى",
      rows: otherDebtorsGroup,
      total: otherDebtorsGroup.reduce((s, r) => s + r.amount, 0)
    },
    noncurrent: {
      title: "أصول ثابتة",
      rows: [{
        name: "صافي الأصول الثابتة (بعد مجمع الإهلاك)",
        amount: nonCurrentAssets
      }].filter(r => Math.abs(r.amount) > 0.004),
      total: nonCurrentAssets,
      detailRows: assetNoncurrentRows
    },
    creditors: {
      title: "الخصوم المتداولة",
      rows: creditorsGroup,
      total: creditorsGroup.reduce((s, r) => s + r.amount, 0)
    },
    suppliersPayable: {
      title: "أولاً: موردين مستحق",
      rows: suppliersPayableGroup,
      total: suppliersPayableGroup.reduce((s, r) => s + r.amount, 0)
    },
    customerPrepaidLiab: {
      title: "ثانياً: دفعات مقدمة عملاء",
      rows: customerPrepaidGroup,
      total: customerPrepaidGroup.reduce((s, r) => s + r.amount, 0)
    },
    otherCreditors: {
      title: "ثالثاً: أرصدة دائنة أخرى",
      rows: otherCreditorsGroup,
      total: otherCreditorsGroup.reduce((s, r) => s + r.amount, 0)
    }
  };
  return {
    val,
    byCat,
    sum,
    grossSales,
    salesReturns,
    salesDiscounts,
    netSales,
    returnsRatio,
    openInv,
    purchases,
    closingInventory,
    cogs,
    cogsMethod,
    grossProfit,
    grossMargin,
    opexRows,
    opex,
    opexRatio,
    operatingProfit,
    operatingMargin,
    otherIncomeRows,
    otherIncome,
    otherExpense,
    tax,
    netProfit,
    netMargin,
    oci,
    totalComprehensive,
    assetCurrentRows,
    assetNoncurrentRows,
    liabilityCurrentRows,
    liabilityNoncurrentRows,
    equityAccountRows,
    currentAssets,
    nonCurrentAssets,
    totalAssets,
    currentLiab,
    nonCurrentLiab,
    totalLiab,
    equityAccounts,
    totalEquity,
    totalLiabEquity,
    inventory: closingInventory,
    openingInventoryFromTB,
    balanceDiff: totalAssets - totalLiabEquity,
    openingRetained,
    hasOpening,
    cash,
    customerDebt,
    supplierPrepaid,
    customerPrepaid,
    supplierDebt,
    balanceGroups
  };
}
function mergeFigures(list) {
  // list: array of computeFigures() results for multiple periods, aggregated for annual view
  const sumKey = k => list.reduce((s, f) => s + (f[k] || 0), 0);
  // التجميع السنوي بمفتاح الكود (والاسم احتياطي) — قبل كده كان بالاسم فقط، فمصروفان
  // مختلفان بنفس الاسم في فرعين كانوا بيتجمّعوا في سطر واحد على مدار السنة
  const mergeRows = key => {
    const map = new Map();
    list.forEach(f => (f[key] || []).forEach(r => {
      const k = r.code ? "c:" + r.code : "n:" + r.name;
      const cur = map.get(k);
      if (cur) cur.amount += r.amount;else map.set(k, {
        code: r.code,
        name: r.name,
        amount: r.amount
      });
    }));
    return Array.from(map.values());
  };
  const grossSales = sumKey("grossSales");
  const salesReturns = sumKey("salesReturns");
  const salesDiscounts = sumKey("salesDiscounts");
  const netSales = grossSales - salesReturns - salesDiscounts;
  const returnsRatio = grossSales ? salesReturns / grossSales : 0;
  const purchases = sumKey("purchases");
  const openInv = list.length ? list[0].openInv : 0;
  const closingInventory = list.length ? list[list.length - 1].closingInventory : 0;
  // لو الشهور بتستخدم تكلفة بضاعة مباعة مباشرة من الميزان، نجمعها زي ما هي بدل إعادة حسابها بالمعادلة
  const usesDirect = list.some(f => f.cogsMethod === "direct");
  const cogs = usesDirect ? sumKey("cogs") : openInv + purchases - closingInventory;
  const cogsMethod = usesDirect ? "direct" : "formula";
  // لو بعض الشهور استخدمت التكلفة المباشرة من الميزان وبعضها المعادلة، الإجمالي
  // السنوي بيبقى خليط من الطريقتين — رقم مش قابل للمقارنة ولا للاعتماد عليه.
  // بنطلّع تحذير عشان الواجهة توضّحه بدل ما يعدّي كأنه رقم سليم.
  // العلاج: تثبيت الطريقة من إعدادات الشركة (cogsMethod).
  const mixedCogsMethods = list.length > 1 && usesDirect && list.some(f => f.cogsMethod === "formula");
  const cogsMethodMonths = mixedCogsMethods ? {
    direct: list.filter(f => f.cogsMethod === "direct").length,
    formula: list.filter(f => f.cogsMethod === "formula").length
  } : null;
  const grossProfit = netSales - cogs;
  const grossMargin = netSales ? grossProfit / netSales : 0;
  const opexRows = mergeRows("opexRows");
  const opex = sumKey("opex");
  const opexRatio = netSales ? opex / netSales : 0;
  const operatingProfit = grossProfit - opex;
  const operatingMargin = netSales ? operatingProfit / netSales : 0;
  const otherIncomeRows = mergeRows("otherIncomeRows");
  const otherIncome = sumKey("otherIncome");
  const otherExpense = sumKey("otherExpense");
  const tax = sumKey("tax");
  const netProfit = operatingProfit + otherIncome - otherExpense - tax;
  const netMargin = netSales ? netProfit / netSales : 0;
  const oci = sumKey("oci");
  const totalComprehensive = netProfit + oci;
  const last = list[list.length - 1] || {};
  return {
    grossSales,
    salesReturns,
    salesDiscounts,
    netSales,
    returnsRatio,
    openInv,
    purchases,
    closingInventory,
    cogs,
    cogsMethod,
    mixedCogsMethods,
    cogsMethodMonths,
    grossProfit,
    grossMargin,
    opexRows,
    opex,
    opexRatio,
    operatingProfit,
    operatingMargin,
    otherIncomeRows,
    otherIncome,
    otherExpense,
    tax,
    netProfit,
    netMargin,
    oci,
    totalComprehensive,
    currentAssets: last.currentAssets || 0,
    nonCurrentAssets: last.nonCurrentAssets || 0,
    totalAssets: last.totalAssets || 0,
    currentLiab: last.currentLiab || 0,
    nonCurrentLiab: last.nonCurrentLiab || 0,
    totalLiab: last.totalLiab || 0,
    equityAccounts: last.equityAccounts || 0,
    totalEquity: (last.equityAccounts || 0) + netProfit,
    balanceDiff: last.balanceDiff || 0
  };
}

/* حساب أرقام فترة واحدة بشكل صحيح:
   - لو الميزان "تراكمي من بداية السنة" (الوضع الافتراضي في برامج الحسابات): أرقام قائمة الدخل
     للشهر = التراكمي الحالي − التراكمي للفترة السابقة في نفس السنة، والمركز المالي من الميزان الحالي مباشرة.
   - لو الميزان "حركة الشهر فقط": الأرقام تؤخذ كما هي. */
function periodFigures(sortedPeriods, period, yearOpeningInv, forcedCogsMethod) {
  const fCurr = computeFigures(period.rows, 0, forcedCogsMethod);
  const samePrev = sortedPeriods.filter(p => p.year === period.year && p.month < period.month).pop();

  // مخزون أول المدة: الأولوية للرصيد الافتتاحي المستخرج من الميزان نفسه، وإلا رصيد نهاية الشهر السابق
  let monthOpenInv;
  let openingWarning = null;
  if (fCurr.openingInventoryFromTB && fCurr.openingInventoryFromTB > 0) {
    monthOpenInv = fCurr.openingInventoryFromTB;
    if (samePrev) {
      const prevClosing = computeFigures(samePrev.rows, 0, forcedCogsMethod).closingInventory;
      if (Math.abs(prevClosing - monthOpenInv) > 1) {
        openingWarning = `تنبيه: رصيد مخزون آخر ${MONTH_NAMES[samePrev.month - 1]} (${fmt(prevClosing)}) لا يطابق رصيد افتتاح ${MONTH_NAMES[period.month - 1]} (${fmt(monthOpenInv)}) — فرق ${fmt(prevClosing - monthOpenInv)}. راجع الميزان.`;
      }
    }
  } else {
    monthOpenInv = samePrev ? computeFigures(samePrev.rows, 0, forcedCogsMethod).closingInventory : yearOpeningInv || period.openingInventory || 0;
  }

  // كل شهر يُرفع منفصلاً وأرقام قائمة الدخل من صافي الحركة = رقم الشهر مباشرة (بدون طرح)
  // لو الشركة بتسجّل تكلفة البضاعة المباعة مباشرة بالميزان، منعيدش حسابها بالمعادلة
  const cogs = fCurr.cogsMethod === "direct" ? fCurr.cogs : monthOpenInv + fCurr.purchases - fCurr.closingInventory;
  const grossProfit = fCurr.netSales - cogs;
  const operatingProfit = grossProfit - fCurr.opex;
  const netProfit = operatingProfit + fCurr.otherIncome - fCurr.otherExpense - fCurr.tax;
  return {
    ...fCurr,
    openInv: monthOpenInv,
    cogs,
    grossProfit,
    openingWarning,
    grossMargin: fCurr.netSales ? grossProfit / fCurr.netSales : 0,
    operatingProfit,
    operatingMargin: fCurr.netSales ? operatingProfit / fCurr.netSales : 0,
    netProfit,
    netMargin: fCurr.netSales ? netProfit / fCurr.netSales : 0,
    totalComprehensive: netProfit + fCurr.oci
  };
}

/* الأرقام السنوية = مجموع الفترات الشهرية (كل شهر مرفوع منفصلاً) */
function yearFigures(sortedPeriods, year, yearOpeningInv, forcedCogsMethod) {
  const ps = sortedPeriods.filter(p => p.year === year);
  if (!ps.length) return null;
  return mergeFigures(ps.map(p => periodFigures(sortedPeriods, p, yearOpeningInv, forcedCogsMethod)));
}
function round2(n) {
  return Math.round(n * 100) / 100;
}

/* حركة الأصول الثابتة خلال سنة: رصيد أول + إضافات − استبعادات = رصيد آخر.
 *
 * كل شهر بيترفع ميزانه منفصل، فالإضافات = مجموع حركة المدين للشهور، والاستبعادات = مجموع
 * حركة الدائن. رصيد الأول من «رصيد بداية» الميزان لو موجود، وإلا بيتحسب (آخر − حركة).
 * لو الميزان مفيهوش أعمدة حركة، بنستنتج الحركة من فرق الأرصدة بين الشهور.
 * مجمع الإهلاك بيتعرض موجب (رصيد دائن): «إهلاك الفترة» = حركة الدائن.
 * أي فرق بين (أول + حركة) والآخر بيتعرض في عمود «فروقات» بدل ما يتخفي. */
const ACC_DEP_RE = /مجمع\s*(ال)?(إهلاك|اهلاك|استهلاك|إستهلاك)|(إهلاك|اهلاك|استهلاك)\s*مجمع/;
function isAccDepName(name) {
  return arMatch(ACC_DEP_RE, name || "");
}
function fixedAssetsMovement(periods) {
  const ps = (periods || []).slice().sort((a, b) => a.year - b.year || a.month - b.month);
  const accs = new Map();
  const depExp = new Map();
  let depExpense = 0;
  ps.forEach(p => {
    const rows = p.rows || [];
    const hasOpening = rows.some(r => (r.opening || 0) !== 0);
    const hasMov = rows.some(r => (r.netDebit || 0) !== 0 || (r.netCredit || 0) !== 0);
    rows.forEach(r => {
      if (r.category === "opex" && isDepreciationName(r.name) && !isAccDepName(r.name)) {
        const v = (r.netDebit || 0) - (r.netCredit || 0);
        depExpense += v;
        const ek = acctKey(r);
        const e = depExp.get(ek) || {
          name: r.name,
          amount: 0
        };
        e.amount += v;
        depExp.set(ek, e);
      }
    });
    const seen = new Set();
    rows.filter(r => r.category === "asset_noncurrent").forEach(r => {
      const k = acctKey(r);
      seen.add(k);
      const close = (r.debit || 0) - (r.credit || 0);
      let a = accs.get(k);
      const nd = r.netDebit || 0,
        nc = r.netCredit || 0;
      if (!a) {
        const open = hasOpening ? r.opening || 0 : hasMov ? close - (nd - nc) : close;
        a = {
          name: r.name,
          code: r.code,
          isAcc: isAccDepName(r.name),
          open,
          dr: 0,
          cr: 0,
          close,
          last: open
        };
        accs.set(k, a);
      }
      if (hasMov) {
        a.dr += nd;
        a.cr += nc;
      } else {
        const d = close - a.last;
        if (d > 0) a.dr += d;else a.cr -= d;
      }
      a.close = close;
      a.last = close;
      a.lastSeen = p.id;
    });
    // حساب اختفى من ميزان لاحق = رصيده بقى صفر
    accs.forEach((a, k) => {
      if (!seen.has(k)) {
        if (!hasMov && a.last) {
          if (a.last > 0) a.cr += a.last;else a.dr -= a.last;
        }
        a.close = 0;
        a.last = 0;
      }
    });
  });
  const lastId = ps.length ? ps[ps.length - 1].id : null;
  const mk = a => {
    const s = a.isAcc ? -1 : 1;
    const open = round2(s * a.open),
      add = round2(a.isAcc ? a.cr : a.dr),
      ded = round2(a.isAcc ? a.dr : a.cr);
    const close = round2(a.lastSeen === lastId ? s * a.close : 0);
    return {
      code: a.code,
      name: a.name,
      open,
      add,
      ded,
      close,
      diff: round2(close - (open + add - ded))
    };
  };
  const items = [...accs.values()].map(a => ({
    isAcc: a.isAcc,
    ...mk(a)
  })).filter(x => x.open || x.add || x.ded || x.close);
  const cost = items.filter(x => !x.isAcc),
    acc = items.filter(x => x.isAcc);
  const all = items;
  // ربط كل أصل بمجمع إهلاكه بالاسم → نسبة إهلاك سنوية تقريبية + تنبيه لو المجمع أكبر من التكلفة
  const dkey = n => normAr(n || "").replace(/مجمع|اهلاك|استهلاك|الاهلاك|الاستهلاك/g, " ").replace(/\s+/g, " ").trim();
  const months = new Set(ps.map(p => p.month)).size || 1;
  const warnings = [];
  cost.forEach(c => {
    const k = dkey(c.name);
    const m = k ? acc.filter(a => {
      const ak = dkey(a.name);
      return ak && (ak === k || ak.includes(k) || k.includes(ak));
    }) : [];
    if (m.length === 1 && c.close > 0) {
      c.rate = round2(m[0].add * (12 / months) / c.close * 100);
      if (m[0].close > c.close + 1) warnings.push(`مجمع الإهلاك «${m[0].name}» (${fmt(m[0].close)}) أكبر من تكلفة الأصل «${c.name}» (${fmt(c.close)}) — راجع الإهلاك أو الاستبعاد.`);
    } else c.rate = null;
  });
  /* إهلاك متسجّل بالصافي مع الحركة: لو الميزان بيعرض حركة الحساب صافي (مدين − دائن) فالإهلاك الشهري
     بيتخصم من «الإضافات» ومش بيظهر كدائن. بنسترجعه من مصروف الإهلاك: لو اسم مصروف الإهلاك بيطابق أصل
     واحد بالظبط بنحوّله لعمود الإهلاك بتاعه، وأي باقي مش متوزّع بيظهر في سطر مستقل — والرصيد الأخير
     ما بيتغيّرش (إضافات أكبر + إهلاك أكبر بنفس القيمة). */
  const akey = n => normAr(n || "").replace(/مصروفات|مصروف|اهلاك|استهلاك|اصول|ثابتة|[-–—:()]/g, " ").replace(/(^|\s)ال/g, " ").replace(/\s+/g, " ").trim();
  depExp.forEach(e => {
    if (e.amount <= 0.004) return;
    const k = akey(e.name);
    if (!k) return;
    const exact = cost.filter(c => akey(c.name) === k);
    const part = exact.length ? exact : cost.filter(c => {
      const ck = akey(c.name);
      return ck && (ck.includes(k) || k.includes(ck));
    });
    if (part.length !== 1) return;
    const c = part[0];
    const hidden = round2(e.amount - c.ded);
    if (hidden > 0.004) {
      c.add = round2(c.add + hidden);
      c.ded = round2(c.ded + hidden);
      c.hiddenDep = hidden;
    }
  });
  const dedAfter = cost.reduce((a, c) => a + c.ded, 0);
  const rest = round2(depExpense - dedAfter);
  if (rest > 1 && cost.length) cost.push({
    name: "إهلاك مسجّل بالصافي مع الإضافات (غير موزّع على أصل بعينه)",
    open: 0,
    add: rest,
    ded: rest,
    close: 0,
    diff: 0,
    synthetic: true,
    rate: null
  });
  const sum = (arr, k) => round2(arr.reduce((s, r) => s + r[k], 0));
  const tot = arr => ({
    open: sum(arr, "open"),
    add: sum(arr, "add"),
    ded: sum(arr, "ded"),
    close: sum(arr, "close"),
    diff: sum(arr, "diff")
  });
  const tc = tot(cost),
    ta = tot(acc);
  return {
    cost,
    acc,
    totalCost: tc,
    totalAcc: ta,
    netBook: {
      open: round2(tc.open - ta.open),
      close: round2(tc.close - ta.close)
    },
    depExpense: round2(depExpense),
    warnings,
    hasDiff: [...cost, ...acc].some(r => Math.abs(r.diff) > 1),
    empty: !all.length
  };
}

/* قراءة ملفات الإكسل وحساب الزكاة — كود خالص من غير React ولا DOM.
 *
 * ده المكان اللي البيانات بتدخل منه للتطبيق: أي غلط هنا معناه أرقام غلط في
 * كل القوائم بعد كده، من غير أي مؤشر إن فيه حاجة حصلت.
 * الاختبارات في tests/parse.test.js و tests/zakat.test.js.
 */

// معرّفات المستندات في Firestore: Math.random بـ8 محارف مش مضمونة التفرّد،
// وتصادم واحد معناه فترة بتكتب فوق فترة تانية. crypto.randomUUID أقوى بكتير،
// والبديل بيستخدم getRandomValues (مدعوم في كل المتصفحات اللي بيشتغل عليها التطبيق).
const uid = () => {
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      const b = crypto.getRandomValues(new Uint8Array(16));
      return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
    }
  } catch (e) {}
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
};
function detectFlatColumns(rows) {
  const isOpening = c => /افتتاح|أول المدة|اول المدة|بداية/.test(c);
  const isClosing = c => /نهائي|نهاية|آخر المدة|اخر المدة|ختامي/.test(c);
  for (let r = 0; r < Math.min(rows.length, 8); r++) {
    const row = rows[r].map(c => String(c ?? "").trim());
    let code = -1,
      name = -1,
      debit = -1,
      credit = -1;
    let openingDebit = -1,
      openingCredit = -1,
      closingDebit = -1,
      closingCredit = -1;
    // صيغة مختصرة/إنجليزية شائعة في تصدير برامج الحسابات:
    // p_d/p_c = رصيد افتتاحي، m_d/m_c = حركة الفترة، c_d/c_c = رصيد نهائي
    row.forEach((cell, i) => {
      const k = cell.toLowerCase();
      if (/^account_?code$/.test(k) || /^acc_?code$/.test(k)) code = i;
      if (/^account_?name$/.test(k) || /^acc_?name$/.test(k)) name = i;
      if (k === "p_d") openingDebit = i;
      if (k === "p_c") openingCredit = i;
      if (k === "m_d") debit = i;
      if (k === "m_c") credit = i;
      if (k === "c_d") closingDebit = i;
      if (k === "c_c") closingCredit = i;
    });
    if (name !== -1 && (debit !== -1 || closingDebit !== -1)) {
      return {
        headerRow: r,
        code,
        name,
        debit,
        credit,
        openingDebit,
        openingCredit,
        closingDebit,
        closingCredit
      };
    }
    row.forEach((cell, i) => {
      if (code === -1 && /كود|رقم/.test(cell)) code = i;
      if (name === -1 && /اسم|بيان/.test(cell)) name = i;
      const hasDebit = /مدين/.test(cell),
        hasCredit = /دائن/.test(cell);
      if (hasDebit && isOpening(cell)) {
        if (openingDebit === -1) openingDebit = i;
        return;
      }
      if (hasCredit && isOpening(cell)) {
        if (openingCredit === -1) openingCredit = i;
        return;
      }
      if (hasDebit && isClosing(cell)) {
        if (closingDebit === -1) closingDebit = i;
        return;
      }
      if (hasCredit && isClosing(cell)) {
        if (closingCredit === -1) closingCredit = i;
        return;
      }
      // حركة الفترة: عمود مدين/دائن عادي (مش افتتاحي ولا نهائي)
      if (debit === -1 && hasDebit) debit = i;
      if (credit === -1 && hasCredit) credit = i;
    });
    if (name !== -1 && (debit !== -1 || credit !== -1 || closingDebit !== -1 || closingCredit !== -1)) {
      return {
        headerRow: r,
        code,
        name,
        debit,
        credit,
        openingDebit,
        openingCredit,
        closingDebit,
        closingCredit
      };
    }
  }
  return null;
}
function detectTreeColumns(rows) {
  for (let r = 0; r < Math.min(rows.length, 40); r++) {
    const row = rows[r].map(c => String(c ?? ""));
    let code = -1,
      name = -1,
      ending = -1,
      opening = -1,
      netDebit = -1,
      netCredit = -1,
      netSigned = -1;
    row.forEach((cell, i) => {
      if (name === -1 && /اسم الحساب/.test(cell)) name = i;
      if (code === -1 && /رقم الحساب/.test(cell)) code = i;
      if (ending === -1 && /رصيد نهاية/.test(cell)) ending = i;
      if (opening === -1 && /رصيد بداية/.test(cell)) opening = i;
      if (!/صافي الحركة|^\s*الحركة\s*$/.test(cell)) return;
      // نفس البرنامج المحاسبي بيصدّر الحركة بصيغتين: عمودين منفصلين
      // (صافي الحركة - مدين / صافي الحركة - دائن)، أو عمود واحد بإشارة
      // (موجب = مدين، سالب = دائن). لازم ندعم الاتنين — لو مدعمناش العمود
      // الواحد، التطبيق بيفضل من غير أي حركة وبيرجع لأرصدة النهاية
      // التراكمية، فقائمة الدخل بتطلع مبيعات ومصروفات السنة كلها
      // بدل الشهر، من غير أي رسالة خطأ.
      if (/مدين/.test(cell)) {
        if (netDebit === -1) netDebit = i;
      } else if (/دائن/.test(cell)) {
        if (netCredit === -1) netCredit = i;
      } else if (netSigned === -1) netSigned = i;
    });
    if (name !== -1 && ending !== -1) return {
      headerRow: r,
      code,
      name,
      ending,
      opening,
      netDebit,
      netCredit,
      netSigned
    };
  }
  return null;
}
function buildTreeRows(rawRows, h) {
  // اقرأ كل الصفوف مع الكود والاسم والأرصدة (افتتاحي/حركة/نهائي)
  const all = [];
  for (let r = h.headerRow + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row) continue;
    const nameRaw = h.name >= 0 ? row[h.name] : "";
    if (nameRaw === undefined || nameRaw === "") continue;
    let code = String((h.code >= 0 ? row[h.code] : "") ?? "").trim();
    if (!code || code === "nan") continue;
    const name = cleanAccName(nameRaw);
    const closing = parseAmountCell(row[h.ending]);
    const opening = h.opening >= 0 ? parseAmountCell(row[h.opening]) : {
      value: 0,
      nature: null
    };
    let netDebit = 0,
      netCredit = 0;
    if (h.netDebit >= 0) netDebit = parseSignedNum(row[h.netDebit]);
    if (h.netCredit >= 0) netCredit = parseSignedNum(row[h.netCredit]);
    // عمود حركة واحد بإشارة: موجب = حركة مدينة، سالب = حركة دائنة
    if (h.netSigned >= 0 && h.netDebit < 0 && h.netCredit < 0) {
      const v = parseSignedNum(row[h.netSigned]);
      if (v > 0) netDebit = v;else if (v < 0) netCredit = -v;
    }
    all.push({
      code,
      name,
      closingValue: closing.value,
      closingNature: closing.nature,
      openingValue: opening.value,
      openingNature: opening.nature,
      netDebit,
      netCredit
    });
  }

  // بعض الملفات بتكتب الجذر برقم واحد ("1") والأبناء بصيغة من رقمين ("0101")،
  // فبنكمّل صفر عشان العلاقة تبان. بس في ملفات تانية الجذر "1" وأبناؤه "11" و"1101" —
  // وهناك إكمال الصفر بيكسر العلاقة: "01" مش بادئة لـ "11"، فالحساب التجميعي
  // بيتحسب ورقة ورصيده بيتجمع مرتين مع أبنائه.
  // فبنكمّل الصفر بس لما يكون هو اللي بيوصّل الحساب بأبنائه فعلاً.
  const rawCodes = new Set(all.map(a => a.code));
  const hasChildren = c => {
    for (const o of rawCodes) if (o !== c && o.length > c.length && o.startsWith(c)) return true;
    return false;
  };
  all.forEach(a => {
    if (/^\d$/.test(a.code) && !hasChildren(a.code) && hasChildren("0" + a.code)) {
      a.code = "0" + a.code;
    }
  });
  const nameByCode = {};
  all.forEach(a => {
    nameByCode[a.code] = a.name;
  });
  const codeSet = new Set(all.map(a => a.code));
  // بعض الشركات بتستخدم ترقيم بـ"/" (1/1/1) وبعضها بيستخدم ترقيم متلاصق بالبادئة الرقمية
  // (1 ثم 11 ثم 1101 ثم 11010001، من غير أي فاصل) — نكتشف صيغة الملف تلقائيًا ونتعامل مع الاثنين
  const usesSlash = all.some(a => a.code.includes("/"));
  const isLeaf = usesSlash ? code => !all.some(a => a.code !== code && a.code.startsWith(code + "/")) : code => !all.some(a => a.code !== code && a.code.length > code.length && a.code.startsWith(code));
  const parentChain = usesSlash ? code => {
    const parts = code.split("/");
    const chain = [];
    for (let i = parts.length - 1; i >= 1; i--) {
      const anc = parts.slice(0, i).join("/");
      if (nameByCode[anc]) chain.push({
        code: anc,
        name: nameByCode[anc]
      });
    }
    return chain; // من الأقرب للأبعد
  } : code => {
    const chain = [];
    for (let len = code.length - 1; len > 0; len--) {
      const anc = code.slice(0, len);
      if (anc !== code && codeSet.has(anc) && nameByCode[anc]) chain.push({
        code: anc,
        name: nameByCode[anc]
      });
    }
    return chain; // من الأقرب للأبعد
  };
  // المستوى الحقيقي = طول سلسلة الآباء الموجودين فعليًا في الملف (مش عدد خانات الكود) —
  // كده شغالة صح مع الصيغتين حتى لو في قفزات في عدد الخانات بين مستوى وتاني
  const depthOf = code => parentChain(code).length + 1;

  // الأوراق فقط (التفاصيل النهائية) هي اللي فيها الأرقام الحقيقية — تفادي الازدواج
  const leaves = [];
  all.forEach(a => {
    if (!isLeaf(a.code)) return;
    if (!a.closingValue && !a.netDebit && !a.netCredit && !a.openingValue) return;
    const chain = parentChain(a.code);
    // نوع الرصيد النهائي: من suffix (م/د) أو من الحركة
    let nature = a.closingNature;
    if (!nature) {
      const netMove = a.netDebit - a.netCredit;
      const openSigned = a.openingNature === "credit" ? -a.openingValue : a.openingValue;
      nature = openSigned + netMove >= 0 ? "debit" : "credit";
    }
    leaves.push({
      code: a.code,
      name: a.name,
      chain,
      // الحساب الأب المباشر اللي المستخدم هيصنّفه (level chosen elsewhere)
      closingValue: a.closingValue,
      nature,
      opening: a.openingNature === "credit" ? -a.openingValue : a.openingValue,
      netDebit: a.netDebit,
      netCredit: a.netCredit
    });
  });

  // قائمة الحسابات "الأب" القابلة للتصنيف (كل المستويات ماعدا الأوراق)، مع رصيدها المجمّع من الأوراق
  const parentCodes = [...new Set(all.map(a => a.code).filter(c => !isLeaf(c)))];
  const parents = parentCodes.map(code => {
    const kids = leaves.filter(l => l.chain.some(a => a.code === code));
    const debitSum = kids.filter(k => k.nature === "debit").reduce((s, k) => s + k.closingValue, 0);
    const creditSum = kids.filter(k => k.nature === "credit").reduce((s, k) => s + k.closingValue, 0);
    return {
      code,
      name: nameByCode[code],
      depth: depthOf(code),
      leafCount: kids.length,
      debitSum,
      creditSum,
      chain: parentChain(code)
    };
  }).filter(p => p.leafCount > 0);
  // الحسابات التفصيلية النهائية (الأوراق) نفسها كمان بتظهر كعناصر قابلة للتصنيف في أعمق مستوى بتاعها —
  // عشان تقدر تصنّف حساب معيّن بنفسه مباشرة (استثناء عن تصنيف أبوه العام) لو محتاج تحكم أدق
  const leafItems = leaves.map(l => ({
    code: l.code,
    name: l.name,
    depth: l.chain.length + 1,
    leafCount: 1,
    debitSum: l.nature === "debit" ? l.closingValue : 0,
    creditSum: l.nature === "credit" ? l.closingValue : 0,
    chain: l.chain,
    isLeafItem: true
  }));
  const allClassifiable = [...parents, ...leafItems];
  return {
    leaves,
    parents: allClassifiable,
    nameByCode
  };
}

// حوّل الأوراق + تصنيفات الآباء إلى صفوف القوائم النهائية (تجميع أرصدة الأوراق تحت كل أب)
function leavesToRows(parsed, classMap, savedMap) {
  // classMap: { code(parent) -> category }.  كل ورقة تاخد تصنيف أقرب أب مصنّف.
  const rows = [];
  parsed.leaves.forEach(leaf => {
    // لو الحساب نفسه اتصنّف مباشرة (استثناء عن تصنيف أبوه) — ده أعلى أولوية، وبيتخطى
    // حتى فحص عملاء/موردين التلقائي، لأنه اختيار صريح من المستخدم لحساب بعينه
    let directOverride = !!classMap[leaf.code];
    // دور على أقرب أب في السلسلة له تصنيف
    let category = classMap[leaf.code] || null,
      parentName = leaf.name,
      manuallyClassified = directOverride;
    if (!category) {
      for (const anc of leaf.chain) {
        if (classMap[anc.code]) {
          category = classMap[anc.code];
          parentName = anc.name;
          manuallyClassified = true;
          break;
        }
      }
    }
    if (!category) category = guessCategory(leaf.name, leaf.code, leaf.chain.map(c => c.name).join(" "), leaf.nature);

    // تصحيحات دقيقة حسب اسم الورقة أو مسارها — بس للحسابات اللي ملهاش تصنيف يدوي (تخمين تلقائي فقط)؛
    // لو المستخدم صنّف أب (أي مستوى من 1 لـ5) بنفسه، تصنيفه هو اللي يتحسب ومايتلغيش بتخمين تلقائي
    const path = `${leaf.name} ${leaf.chain.map(c => c.name).join(" ")}`;
    let cat = category;
    if (!manuallyClassified) {
      // حسابات لا تدخل القوائم: التحويلات بين المخازن، والتغيير في المخزون (قيود تسوية)
      if (arMatch(/تحويلات داخلة|تحويلات خارجة|تحويل بين المخازن|التحويلات بين المخازن/, path)) cat = "ignore";else if (arMatch(/التغيير في المخزون|المخزون الحالي \(متاجرة\)|مخزون اول المدة/, path)) cat = "ignore";
      // بنود قائمة الدخل التفصيلية لازم تتفصل عن بعضها
      else if (/مردود|مرتجع/.test(path) && /مبيعات|مبيع/.test(path)) cat = "sales_returns";else if (/خصم.*مسموح|خصم مسموح|خصومات مسموح/.test(path)) cat = "sales_discounts";else if (/مردود|مرتجع/.test(path) && /مشتريات|مشتري/.test(path)) cat = "purchase_returns";else if (/المبيعات|مبيعات/.test(path) && !/مردود|مرتجع|تكلفة|مقابل/.test(path) && (category === "revenue" || /ايرادات متاجرة|إيرادات متاجرة/.test(path))) cat = "revenue";else if (/مشتريات|بضاعة مشتراة/.test(path) && !/مردود|مرتجع/.test(path)) cat = "purchases";else if (/خصم مكتسب/.test(path)) cat = "other_income";
    }

    // فصل العملاء/الموردين حسب طبيعة الرصيد (له الأولوية على أي تصنيف) — بس نعتمد على
    // موقع الحساب في الشجرة (هل أبوه المباشر هو فعلاً مجموعة "العملاء"/"الموردين")
    // مش على مجرد وجود الكلمة في الاسم في أي مكان — عشان حساب زي "فروق قروش العملاء"
    // (أبوه المباشر "إيرادات متنوعة" مثلاً) مايتحسبش ذمة عميل غلط
    const directParentName = leaf.chain.length ? leaf.chain[0].name : "";
    const isCustomer = !directOverride && /عملاء|عميل/.test(directParentName);
    const isSupplier = !directOverride && /موردين|مورد/.test(directParentName);
    if (isCustomer) cat = leaf.nature === "debit" ? "asset_current" : "liability_current";else if (isSupplier) cat = leaf.nature === "credit" ? "liability_current" : "asset_current";

    // رصيد نهاية المدة (للمركز المالي)
    let debit = 0,
      credit = 0;
    if (leaf.nature === "debit") debit = leaf.closingValue;else credit = leaf.closingValue;
    // صافي حركة الشهر (لقائمة الدخل) — الفرق بين حركة مدين وحركة دائن
    const netDebit = leaf.netDebit || 0;
    const netCredit = leaf.netCredit || 0;
    let subtype = null;
    if (isCustomer) subtype = leaf.nature === "debit" ? "customer_debt" : "customer_prepaid";else if (isSupplier) subtype = leaf.nature === "credit" ? "supplier_debt" : "supplier_prepaid";
    // تجاوز محفوظ من تعديل المستخدم السابق
    let bsGroup = null;
    if (savedMap) {
      // الكود أولاً ثم الاسم: التجاوز المحفوظ لازم يتطبّق على الحساب ده بالذات،
      // مش على أي حساب بنفس الاسم في فرع تاني
      const og = leaf.code && savedMap[`bsgroup:code:${leaf.code}`] || savedMap[`bsgroup:${leaf.name}`];
      if (og) {
        bsGroup = og === "ignore" ? null : og;
        const gc = {
          cash: "asset_current",
          debtors: "asset_current",
          inventory: "asset_current",
          noncurrent: "asset_noncurrent",
          creditors: "liability_current",
          equity: "equity",
          ignore: "ignore"
        }[og];
        if (gc) cat = gc;
        // لو الحساب عميل/مورد بطبيعته، يفضل محتفظ بتصنيفه الفرعي مهما كانت المجموعة اللي اتنقل لها
        // يدويًا — غير كده بيختفي من إجمالي «ذمم العملاء المدينة»/«موردون» في كل رفع جديد كل شهر
        if (!(isCustomer || isSupplier)) subtype = null;
      }
    }
    rows.push({
      id: uid(),
      code: leaf.code,
      name: leaf.name,
      debit,
      credit,
      category: cat,
      netDebit,
      netCredit,
      isCustomer,
      isSupplier,
      subtype,
      bsGroup,
      opening: leaf.opening || 0,
      parentName,
      chain: leaf.chain
    });
  });
  return rows;
}
function buildFlatRows(rawRows, mapping) {
  // اقرأ كل الصفوف الأول عشان نعرف مين حساب أب ومين حساب فرعي (ورقة)
  const raw = [];
  for (let r = mapping.headerRow + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.every(c => c === undefined || c === "")) continue;
    const name = mapping.name >= 0 ? row[mapping.name] : "";
    if (!name) continue;
    let codeCell = mapping.code >= 0 ? row[mapping.code] : "";
    // الأكواد بتتقري أحيانًا كأرقام عشرية (11010001.0) — نرجّعها نص نظيف
    if (typeof codeCell === "number") codeCell = String(Math.round(codeCell));
    raw.push({
      row,
      name: String(name).trim(),
      code: String(codeCell ?? "").trim()
    });
  }
  // الحساب يُعد "أب" لو فيه حساب تاني كوده يبدأ بنفس كوده وأطول منه —
  // ولازم نستبعد الآباء عشان أرصدتهم مكرّرة في أبنائهم (وإلا الميزان يتجمع مرتين ويختل)
  const codes = raw.map(x => x.code).filter(Boolean);
  const codeSet = new Set(codes);
  const isParent = c => !!c && codes.some(o => o !== c && o.startsWith(c) && o.length > c.length);
  // سلسلة الأجداد كاملة (من الأقرب للأبعد) — كل كود فعليًا موجود كصف مستقل في الملف
  const codeToName = {};
  raw.forEach(x => {
    if (!codeToName[x.code]) codeToName[x.code] = x.name;
  });
  const chainOf = c => {
    const chain = [];
    if (!c) return chain;
    for (let len = c.length - 1; len > 0; len--) {
      const anc = c.slice(0, len);
      if (codeSet.has(anc) && codeToName[anc]) chain.push({
        code: anc,
        name: codeToName[anc]
      });
    }
    return chain;
  };
  const parentNameOf = c => {
    const chain = chainOf(c);
    return chain.length ? chain[0].name : null;
  };
  const hasCodes = codes.length > 0;
  // القرار ده على مستوى الملف كله مش سطر بسطر — لو الملف فيه أعمدة رصيد نهائي،
  // نستخدمها لكل الحسابات حتى اللي رصيدها صفر، وإلا الميزان بيختل
  const useClosing = mapping.closingDebit >= 0 || mapping.closingCredit >= 0;
  const out = [];
  raw.forEach(({
    row,
    name: nm,
    code
  }) => {
    if (hasCodes && isParent(code)) return; // حساب تجميعي — أرصدته موجودة في أبنائه
    // لازم numericFromCell مش parseFloat: خلايا الإكسل بتيجي نصوص كتير،
    // و parseFloat("1,234.50") بترجّع 1 (بيقف عند الفاصلة) — يعني رقم كبير بيتحوّل
    // لرقم صغير شكله معقول والميزان يبان مقبول وهو غلط تمامًا.
    // و parseFloat("(500)") و parseFloat("١٢٣٤") بيرجّعوا NaN → صفر.
    // وضع الشجرة كان متعالج خلاص عبر parseAmountCell؛ ده كان الفرع الناقص.
    const num = idx => {
      if (idx < 0) return 0;
      const v = numericFromCell(row[idx]);
      return isNaN(v) ? 0 : v;
    };
    const movDebit = num(mapping.debit);
    const movCredit = num(mapping.credit);
    const openDebit = num(mapping.openingDebit);
    const openCredit = num(mapping.openingCredit);
    const closeDebit = num(mapping.closingDebit);
    const closeCredit = num(mapping.closingCredit);
    // لو الملف فيه أعمدة رصيد نهائي منفصلة: الرصيد النهائي هو اللي يظهر في المركز المالي،
    // وحركة الفترة تفضل منفصلة لقائمة الدخل — زي ما بيحصل بالظبط في وضع الشجرة
    const debit = useClosing ? closeDebit : movDebit;
    const credit = useClosing ? closeCredit : movCredit;
    if (debit === 0 && credit === 0 && movDebit === 0 && movCredit === 0 && openDebit === 0 && openCredit === 0) return;
    const chain = chainOf(code);
    const pName = chain.length ? chain[0].name : null;
    const nature = debit >= credit ? "debit" : "credit";
    let cat = guessCategory(nm, code, "", nature) || (pName ? guessCategory(pName, code, "", nature) : null);
    // نفس منطق فصل العملاء/الموردين المستخدم في وضع الشجرة — بس بالاعتماد على اسم الأب
    // المباشر فقط (مش اسم الحساب نفسه ولا أي أب بعيد)، عشان حساب زي "فروق قروش العملاء"
    // (أبوه المباشر مش "العملاء") ما يتحسبش ذمة عميل غلط
    const isCustomer = pName ? /عملاء|عميل/.test(pName) : false;
    const isSupplier = pName ? /موردين|مورد/.test(pName) : false;
    if (isCustomer) cat = nature === "debit" ? "asset_current" : "liability_current";else if (isSupplier) cat = nature === "credit" ? "liability_current" : "asset_current";
    let subtype = null;
    if (isCustomer) subtype = nature === "debit" ? "customer_debt" : "customer_prepaid";else if (isSupplier) subtype = nature === "credit" ? "supplier_debt" : "supplier_prepaid";
    out.push({
      id: uid(),
      code,
      name: nm,
      debit,
      credit,
      category: cat,
      isCustomer,
      isSupplier,
      subtype,
      netDebit: movDebit,
      netCredit: movCredit,
      opening: openDebit - openCredit,
      parentName: pName || nm,
      chain
    });
  });
  return out;
}

// حوّل صفوف محفوظة (leaf rows فيها chain) لشكل "leaf" اللي بتفهمه leavesToRows
function rowsToLeaves(rows) {
  return (rows || []).map(r => {
    const nature = r.debit ? "debit" : r.credit ? "credit" : r.nature || "debit";
    return {
      code: r.code,
      name: r.name,
      chain: r.chain || [],
      closingValue: r.debit || r.credit || 0,
      nature,
      opening: r.opening || 0,
      netDebit: r.netDebit || 0,
      netCredit: r.netCredit || 0
    };
  });
}

// ابنِ قائمة الحسابات "الأب" (كل المستويات) من سلاسل chain المخزّنة على كل ورقة —
// بتشتغل بغض النظر عن مصدر الأوراق (شجري أو مسطّح) طول ما كل ورقة فيها chain
function parentsFromLeaves(leaves) {
  const nameByCode = {};
  leaves.forEach(l => (l.chain || []).forEach(a => {
    if (!nameByCode[a.code]) nameByCode[a.code] = a.name;
  }));
  const parentCodesSet = new Set();
  leaves.forEach(l => (l.chain || []).forEach(a => parentCodesSet.add(a.code)));
  const parents = [...parentCodesSet].map(code => {
    const kids = leaves.filter(l => (l.chain || []).some(a => a.code === code));
    const debitSum = kids.filter(k => k.nature === "debit").reduce((s, k) => s + k.closingValue, 0);
    const creditSum = kids.filter(k => k.nature === "credit").reduce((s, k) => s + k.closingValue, 0);
    // العمق: بنحسبه من موضع الكود جوه سلسلة أول ورقة لاقيناها تحته — الجذر = 1، وكل ما قربنا من الورقة زاد
    let depth = 1,
      chain = [];
    for (const l of leaves) {
      const idx = (l.chain || []).findIndex(a => a.code === code);
      if (idx >= 0) {
        depth = l.chain.length - idx;
        chain = l.chain.slice(idx + 1);
        break;
      }
    }
    return {
      code,
      name: nameByCode[code],
      depth,
      leafCount: kids.length,
      debitSum,
      creditSum,
      chain
    };
  }).filter(p => p.leafCount > 0);
  // الحسابات التفصيلية النهائية (الأوراق) نفسها كمان بتظهر كعناصر قابلة للتصنيف في أعمق مستوى بتاعها —
  // عشان تقدر تصنّف حساب معيّن بنفسه مباشرة (زي استثناء عن تصنيف أبوه العام) لو محتاج تحكم أدق
  const leafItems = leaves.map(l => ({
    code: l.code,
    name: l.name,
    depth: (l.chain ? l.chain.length : 0) + 1,
    leafCount: 1,
    debitSum: l.nature === "debit" ? l.closingValue : 0,
    creditSum: l.nature === "credit" ? l.closingValue : 0,
    chain: l.chain || [],
    isLeafItem: true
  }));
  return {
    parents: [...parents, ...leafItems],
    nameByCode
  };
}

// نسخة من buildFlatRows بترجّع بنية زي الشجري بالظبط (leaves + parents) لو الملف المسطّح فيه أكواد
// هرمية حقيقية (حسابات "أب" لها صفوف مستقلة في الملف) — عشان تصنيف الآباء ينتشر تلقائيًا لأبنائهم
// بدل ما المستخدم يصنّف كل حساب تفصيلي لوحده
function buildFlatParsed(rawRows, mapping) {
  const raw = [];
  for (let r = mapping.headerRow + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.every(c => c === undefined || c === "")) continue;
    const name = mapping.name >= 0 ? row[mapping.name] : "";
    if (!name) continue;
    let codeCell = mapping.code >= 0 ? row[mapping.code] : "";
    if (typeof codeCell === "number") codeCell = String(Math.round(codeCell));
    raw.push({
      row,
      name: String(name).trim(),
      code: String(codeCell ?? "").trim()
    });
  }
  const codes = raw.map(x => x.code).filter(Boolean);
  if (!codes.length) return null;
  const codeSet = new Set(codes);
  const isParentCode = c => !!c && codes.some(o => o !== c && o.startsWith(c) && o.length > c.length);
  const codeToName = {};
  raw.forEach(x => {
    if (!codeToName[x.code]) codeToName[x.code] = x.name;
  });
  const chainOf = c => {
    const chain = [];
    if (!c) return chain;
    for (let len = c.length - 1; len > 0; len--) {
      const anc = c.slice(0, len);
      if (codeSet.has(anc) && codeToName[anc]) chain.push({
        code: anc,
        name: codeToName[anc]
      });
    }
    return chain;
  };
  const useClosing = mapping.closingDebit >= 0 || mapping.closingCredit >= 0;
  const leaves = [];
  raw.forEach(({
    row,
    name: nm,
    code
  }) => {
    if (isParentCode(code)) return;
    const num = idx => idx >= 0 ? numericFromCell(row[idx]) || 0 : 0;
    const movDebit = num(mapping.debit);
    const movCredit = num(mapping.credit);
    const openDebit = num(mapping.openingDebit);
    const openCredit = num(mapping.openingCredit);
    const closeDebit = num(mapping.closingDebit);
    const closeCredit = num(mapping.closingCredit);
    const debit = useClosing ? closeDebit : movDebit;
    const credit = useClosing ? closeCredit : movCredit;
    if (debit === 0 && credit === 0 && movDebit === 0 && movCredit === 0 && openDebit === 0 && openCredit === 0) return;
    leaves.push({
      code,
      name: nm,
      chain: chainOf(code),
      closingValue: Math.abs(debit - credit),
      nature: debit >= credit ? "debit" : "credit",
      opening: openDebit - openCredit,
      netDebit: movDebit,
      netCredit: movCredit
    });
  });
  if (!leaves.length) return null;
  const {
    parents,
    nameByCode
  } = parentsFromLeaves(leaves);
  if (!parents.length) return null; // مفيش حسابات أب حقيقية في الملف — سيب الوضع المسطّح القديم
  return {
    leaves,
    parents,
    nameByCode: {
      ...codeToName,
      ...nameByCode
    }
  };
}

// يبني خريطة تصنيف للآباء من التصنيفات المحفوظة، مع تخمين تلقائي اختياري
function seedClassMapFrom(parsed, savedMap, autoGuess) {
  const cm = {};
  parsed.parents.forEach(p => {
    // الحسابات التفصيلية النهائية (الأوراق) ما بتاخدش تصنيفها من الذاكرة العالمية المحفوظة بالاسم/الكود —
    // لو أخدت، أي مرة تتصنّف فيها هتفضل "مصنّفة مباشرة" للأبد وتوقف انتشار تصنيف أبوها ليها تاني
    // (لو غيّرت تصنيف الأب بعد كده، الورقة مش هتتبع التغيير). وكمان بما إن الذاكرة دي عالمية لكل
    // شركات المستخدم، حساب بنفس الاسم (زي "صافي المشتريات") في شركة تانية كان ممكن يسرّب تصنيفه هنا.
    // فالأوراق تاخد تصنيفها بس من: (1) اختيار المستخدم المباشر ليها في الجلسة الحالية، أو (2) أقرب أب مصنّف.
    if (p.isLeafItem) return;
    const byCode = savedMap && savedMap[`code:${p.code}`];
    const byName = savedMap && savedMap[`name:${p.name}`];
    if (byCode) cm[p.code] = byCode;else if (byName) cm[p.code] = byName;else if (autoGuess) cm[p.code] = guessCategory(p.name, p.code, p.chain.map(c => c.name).join(" "), p.debitSum >= (p.creditSum || 0) ? "debit" : "credit");
  });
  return cm;
}

/* تقسيم شريك على أكتر من اسم (دخلوا باسم شخص واحد): بيستبدل الشريك بأجزائه، وكل جزء ياخد من
 * مبلغ الشريك الأصلي بنسبة جزئه من مجموع التقسيم. باقي خصائص الشريك (الكود…) بتتنسخ. */
function splitPartners(list, splits) {
  const sp = splits || {};
  return (list || []).flatMap(p => {
    const parts = (sp[p.name] || []).filter(x => x && String(x.name || "").trim() && Number(x.amount) > 0);
    const tot = parts.reduce((s, x) => s + Number(x.amount), 0);
    if (!parts.length || !tot) return [p];
    return parts.map(x => ({
      ...p,
      name: String(x.name).trim(),
      amount: p.amount * (Number(x.amount) / tot),
      splitFrom: p.name
    }));
  });
}
function zakatPartners(f, splits) {
  return splitPartners(zakatPartnersRaw(f), splits);
}
function zakatPartnersRaw(f) {
  // حصص الشركاء من حسابات رأس المال فقط.
  //
  // لازم نستخدم equityBucketOf مش مطابقة /جاري/ على الاسم: هي اللي بتراعي
  // التعديل اليدوي (bsGroup) وسلسلة الآباء وتوحيد الإملاء، وهي نفسها اللي
  // بيتحسب بيها خصم «جاري الشركاء» من الوعاء. لما الاتنين كانوا بقاعدتين
  // مختلفتين، حساب زي «مسحوبات الشريك» كان بيتخصم كالتزام ويتحسب رأس مال
  // في نفس الوقت — يعني الشريك بيتحمّل زكاة على مال متخصوم أصلاً.
  //
  // الأرباح المحتجزة مستبعدة كمان: هي مش شخص، ولو دخلت هتطلع كأنها «شريك»
  // له حصة وزكاة مستقلة في القائمة.
  const capital = f.equityAccountRows.filter(r => r.amount > 0 && equityBucketOf(r) === "capital");
  if (capital.length) return capital;
  // احتياطي: ميزان مفيهوش حسابات رأس مال واضحة — ناخد أي حقوق ملكية موجبة
  // غير جاري الشركاء عشان القائمة ماتطلعش من غير شركاء خالص
  const fallback = f.equityAccountRows.filter(r => r.amount > 0 && equityBucketOf(r) !== "partners");
  return fallback.length ? fallback : f.equityAccountRows.filter(r => r.amount > 0);
}

/* حساب الزكاة كامل — مصدر واحد للحقيقة.
 *
 * الشاشة والمستند الرسمي ولوحة القيادة كلهم بينادوا الدالة دي، فمستحيل
 * يفترقوا. قبل كده كان الحساب متكرر في مكانين وأي تعديل في واحد بس
 * بيخلّي الرقم في لوحة القيادة مختلف عن المستند المطبوع.
 */
function computeZakatDetail(zakatData) {
  const empty = {
    base: 0,
    totalAssets: 0,
    totalLiab: 0,
    nisab: 0,
    days: 354,
    proration: 1,
    rate: 2.5,
    partners: [],
    totalDue: 0,
    hawlWarning: null
  };
  if (!zakatData || !zakatData.rows || !zakatData.items) return empty;
  const f = computeFigures(zakatData.rows);
  const totalAssets = round2(zakatData.items.filter(i => i.group === "asset").reduce((s, i) => s + (i.amount || 0), 0));
  const totalLiab = round2(zakatData.items.filter(i => i.group === "liability").reduce((s, i) => s + (i.amount || 0), 0));
  const base = round2(totalAssets - totalLiab);

  // مدة الحول: لو التواريخ مقلوبة أو ناقصة نرجع للحول الهجري (354 يوم) ونحذّر
  let days = 354,
    hawlWarning = null;
  if (zakatData.hawlStart && zakatData.hawlEnd) {
    const d = Math.round((new Date(zakatData.hawlEnd) - new Date(zakatData.hawlStart)) / 86400000);
    if (!isFinite(d) || d <= 0) hawlWarning = "تاريخ نهاية الحول لازم يكون بعد تاريخ البداية — اتحسبت على حول هجري كامل (354 يوم).";else if (d > 400) {
      days = d;
      hawlWarning = `مدة الحول ${d} يوم — أطول من سنة. اتأكد من التواريخ.`;
    } else {
      days = d;
      // الزكاة شرعًا بتجب بتمام الحول. الحساب على فترة أقصر تقدير للتجنيب
      // الدوري مش استحقاق فعلي — لازم المستخدم يعرف الفرق.
      if (d < 354) hawlWarning = `مدة الحول ${d} يوم — أقل من حول كامل (354 يوم). الزكاة شرعًا تجب بتمام الحول، والرقم ده تقدير للتجنيب الدوري مش استحقاق واجب الأداء.`;
    }
  }
  // الحول الشرعي قمري (354 يوم) والنسبة 2.5%. لو الميزانية بالسنة الميلادية فدار الإفتاء المصرية
  // (فتوى 15 نوفمبر 2023) تجيز الحساب بها بشرط رفع النسبة إلى 2.577%. أي مدة من 360 إلى 371 يوم
  // (سنة كاملة سواء اتحسبت بالفرق بين التاريخين أو شاملة اليومين) بتتحسب سنة ميلادية كاملة 2.577% بالظبط،
  // وغير كده بالتناسب مع الحول القمري.
  const SOLAR_RATE_FACTOR = 2.577 / 2.5;
  const isSolarYear = days >= 360 && days <= 371;
  const proration = isSolarYear ? SOLAR_RATE_FACTOR : days > 0 ? days / 354 : 1;
  const rate = zakatData.rate ?? 2.5;
  // عيار الذهب اللي اتدخل سعره: النصاب = 85 جرام من نفس العيار. دار الإفتاء المصرية بتعتمد عيار 21،
  // وهيئة AAOIFI والخليج على الذهب الخالص (24). السجل اللي من غير عيار محفوظ بيتحسب على عيار 21 (المعتمد في دار الإفتاء المصرية).
  const karat = [18, 21, 24].includes(Number(zakatData.goldKarat)) ? Number(zakatData.goldKarat) : 21;
  const nisab = (zakatData.goldPrice ?? 0) > 0 ? round2(zakatData.goldPrice * 85) : 0;
  const raw = zakatPartners(f, zakatData.profitSplit);
  const totalEquity = raw.reduce((s, p) => s + p.amount, 0);

  /* زكاة الشركاء — حسب دار الإفتاء المصرية (فتوى 31 يناير 2024، زكاة شركات الأشخاص):
   * الأصل إن الزكاة تجب في نصيب كل شريك على حدة بعد تحديد صافي مستحقاته في أموال الشركة
   * (حصته من صافي الأصول الزكوية + جاريه، والمسحوبات بتنقص نصيبه هو بس) إذا بلغ نصيبه النصاب.
   * ولا مانع لو اتفق الشركاء إن الشركة تُحاسَب كوحدة واحدة (حكم الخلطة عند الشافعية): النصاب على وعاء
   * الشركة كله والعبء يتوزع بالحصص. فالافتراضي = نصيب كل شريك، و nisabMode === "total" = وعاء الشركة. */
  const perPartnerNisab = zakatData.nisabMode !== "total";
  const baseMeetsNisab = nisab > 0 && base >= nisab;

  // جاري كل شريك (دائن +، مدين/مسحوبات −) يتطابق مع رأس ماله بالاسم بعد الشرطة: «جاري- س» ↔ «شركاء- س»
  const nameKey = n => cleanAccName(String(n || "").split("-").slice(1).join("-") || String(n || "")).replace(/\s+/g, " ").trim();
  const curRows = f.equityAccountRows.filter(r => equityBucketOf(r) === "partners" && Math.abs(r.amount) > 0.004);
  const origCap = {};
  raw.forEach(p => {
    const k = nameKey(p.splitFrom || p.name);
    origCap[k] = (origCap[k] || 0) + p.amount;
  });
  const curByKey = {};
  let matchedCur = 0;
  curRows.forEach(r => {
    const k = nameKey(r.name);
    if (origCap[k] !== undefined) {
      curByKey[k] = (curByKey[k] || 0) + r.amount;
      matchedCur += r.amount;
    }
  });
  // الوعاء بعد خصم جاري الشركاء = رأس المال + الأرباح (بالمعادلة المحاسبية)، فبيتوزع بنسبة رأس المال،
  // وبعدين جاري كل شريك (رصيده الدائن أو مسحوباته المدينة) بيتضاف على نصيبه هو بس: صافي مستحقاته.

  const partners = raw.map(p => {
    const pct = totalEquity ? p.amount / totalEquity : 0;
    const k = nameKey(p.splitFrom || p.name);
    const frac = origCap[k] ? p.amount / origCap[k] : 0;
    const current = perPartnerNisab ? round2((curByKey[k] || 0) * frac) : 0;
    const share = perPartnerNisab ? round2(base * pct + current) : round2(base * pct);
    const meets = perPartnerNisab ? nisab > 0 && share >= nisab : baseMeetsNisab;
    // التقريب على مستوى كل شريك: ده المبلغ اللي هيتدفع فعلاً عنه، والإجمالي
    // لازم يبقى مجموع المبالغ المعروضة.
    const due = meets ? round2(share * (rate / 100) * proration) : 0;
    return {
      name: p.name,
      code: p.code,
      amount: p.amount,
      pct,
      share,
      current,
      meets,
      due
    };
  });
  const totalDue = round2(partners.reduce((s, p) => s + p.due, 0));
  return {
    base,
    totalAssets,
    totalLiab,
    nisab,
    karat,
    days,
    proration,
    rate,
    partners,
    totalDue,
    hawlWarning,
    perPartnerNisab,
    baseMeetsNisab,
    isSolarYear
  };
}
function computeZakatTotal(zakatData) {
  return computeZakatDetail(zakatData).totalDue;
}

/* بناء بنود وعاء الزكاة من الميزان.
 *
 * قاعدة حاكمة: مبلغ أي بند = مجموع تفاصيله بالظبط. المستند رسمي، فلو
 * الإجمالي جاي من مصدر والتفاصيل من مصدر تاني بيبقى بيناقض نفسه.
 *
 * واتجاه الإشارة واحد في القسم كله: بند الخصم بيبان موجب لو رصيده دائن.
 */
/* حساب ضريبة/ضرائب/قيمة مضافة — بصيغ الكتابة كلها (ضريبة، ضرائب، ضرايب) */
const isTaxAcct = r => arMatch(/ضريب|ضرائب|ضرايب|قيمه مضافه|قيمة مضافة/, r.name || "");
function buildZakatItems(f, rows, mkId) {
  const uidFn = mkId || uid;
  // القاعدة الحاكمة: مبلغ أي بند = مجموع تفاصيله بالظبط
  const sumSrc = srcs => round2((srcs || []).reduce((t, x) => t + (x.amount || 0), 0));
  const taxLiab = round2(f.liabilityCurrentRows.filter(r => isTaxAcct(r)).reduce((s, r) => s + r.amount, 0));
  // تفاصيل كل بند من الحسابات الفعلية في الميزان
  // مهم: لا نأخذ Math.abs هنا — لو حساب فرعي رصيده بعكس طبيعة مجموعته (مثلاً صندوق نقدية برصيد دائن)
  // لازم يفضل بالسالب عشان يُخصم صح من إجمالي البند، مش يتجمع عليه غلط
  // المصادر بتحمل كود الحساب كمان مش الاسم بس — عشان حسابين بنفس الاسم
  // في فرعين مختلفين مايتلغبطوش ولا يتشالوا بالغلط عند الإضافة أو الحذف
  /* المصروفات المدفوعة مقدمًا (إيجار/تأمين قسط/اشتراك) مش زكوية: دي منفعة
   * هتُستهلك مش مال مملوك عائد. بخلاف:
   *   - الدفعات المقدمة للموردين: ديْن ببضاعة → زكوية
   *   - التأمينات المستردة لدى الغير: ديْن مسترد → زكوية
   * الفرق إن المصروف المقدم بيجمع كلمة «مقدم» مع بند مصروف. */
  const isPrepaidExpense = r => arMatch(/مقدم/, r.name) && arMatch(/إيجار|اشتراك|صيانة|دعاية|كهرباء|مياه|رواتب|مرتبات|قسط|مصروف|مصاريف/, r.name);
  const srcOf = arr => (arr || []).map(r => ({
    code: r.code,
    name: r.name,
    amount: round2(r.amount !== undefined ? r.amount : (r.debit || 0) - (r.credit || 0))
  })).filter(s => Math.abs(s.amount) > 0.004);
  // اتجاه الإشارة لازم يبقى واحد في القسم كله. بنود الخصوم التانية (دائنون،
  // ضرائب، جاري الشركاء) جاية من liabilityCurrentRows/equityAccountRows وقيمتها
  // (دائن − مدين)، فالخصم بيبان موجب. لكن bySub كانت بتحسب (مدين − دائن)،
  // فبند «موردون» كان إجماليه موجب وتفاصيله سالبة — تناقض على وش المستند.
  const bySub = (st, isLiab) => srcOf((rows || []).filter(r => r.subtype === st).map(r => ({
    code: r.code,
    name: r.name,
    amount: isLiab ? (r.credit || 0) - (r.debit || 0) : (r.debit || 0) - (r.credit || 0)
  })));
  // مهم: نفس القاعدة اللي بتحسب المبلغ (f.closingInventory) لازم تحكم التفاصيل كمان.
  // قبل كده التفاصيل كانت من balanceGroups.inventory اللي بيطابق «مخزن» كمان،
  // فحساب زي «ايجار مقدم مخزن البرج» كان بيدخل في تفاصيل المخزون (وهو مش مخزون)
  // ويظهر في بند «المدينون الآخرون» في نفس الوقت — تفاصيل ما بتجمعش على الإجمالي.
  const invSrc = srcOf((rows || []).filter(isInventoryRow).map(r => ({
    name: r.name,
    code: r.code,
    amount: (r.debit || 0) - (r.credit || 0)
  })));
  const taxSrc = srcOf(f.liabilityCurrentRows.filter(r => isTaxAcct(r)));
  // دائنون آخرون: باقي حسابات الخصوم المتداولة عدا الموردين (بند مستقل أعلاه) والضرائب (بند مستقل تحت) —
  // كانت تختفي بالكامل من وعاء الزكاة رغم ظهورها في المركز المالي (مثال: أرصدة فروع/جهات مرتبطة)
  // لازم نستبعد اللي ليهم بنود مستقلة فوق (موردين، دفعات مقدمة عملاء، ضرائب)،
  // وإلا نفس الحساب بيتخصم مرتين من وعاء الزكاة: مرة في بنده ومرة هنا.
  // الاستبعاد بالـ subtype مش بالاسم — الاسم مش دايمًا بيقول إنه عميل أو مورد.
  const ownItemCodes = new Set((rows || []).filter(r => r.subtype === "supplier_debt" || r.subtype === "customer_prepaid").map(acctKey));
  const otherCredRows = f.liabilityCurrentRows.filter(r => !ownItemCodes.has(acctKey(r)) && !isTaxAcct(r) && Math.abs(r.amount) > 0.004);
  const otherCredTotal = round2(otherCredRows.reduce((s, r) => s + r.amount, 0));
  // جاري الشركاء: دَين حقيقي على الشركة تجاه الشريك (مسحوبات/أرصدة لم تُرد بعد)، وليس رأس مال مستثمر في النشاط،
  // فيجب خصمه من وعاء الزكاة شرعًا مثل أي التزام آخر — كان مصنّفًا حقوق ملكية فاختفى من الوعاء تمامًا
  const partnerCurrentRows = f.equityAccountRows.filter(r => equityBucketOf(r) === "partners" && Math.abs(r.amount) > 0.004);
  const partnerCurrentTotal = round2(partnerCurrentRows.reduce((s, r) => s + r.amount, 0));
  const isDoubtfulAllowance = r => arMatch(/مخصص/, r.name) && arMatch(/ديون|مشكوك|معدومة/, r.name);
  const debtorRowsAll = f.balanceGroups.debtors && f.balanceGroups.debtors.rows || [];
  const prepaidRows = debtorRowsAll.filter(isPrepaidExpense);
  const prepaidTotal = round2(prepaidRows.reduce((t, r) => t + (r.amount || 0), 0));
  // المخصص بيتخصم من ذمم العملاء تحت — لازم يتستبعد هنا وإلا يتخصم مرتين
  const debtorSrc = srcOf(debtorRowsAll.filter(r => !isPrepaidExpense(r) && !isDoubtfulAllowance(r)));

  /* الديون المشكوك في تحصيلها لا تُزكّى — تُزكّى الديون المرجوة فقط.
   * لو الميزان فيه مخصص ديون مشكوك فيها بنخصمه من ذمم العملاء. */
  const doubtfulRows = (rows || []).filter(isDoubtfulAllowance);
  const doubtfulTotal = round2(doubtfulRows.reduce((t, r) => t + ((r.credit || 0) - (r.debit || 0)), 0));
  return [{
    id: uidFn(),
    group: "asset",
    label: "النقدية والخزائن",
    amount: sumSrc(srcOf(f.balanceGroups.cash.rows || [])),
    sources: srcOf(f.balanceGroups.cash.rows || [])
  }, {
    id: uidFn(),
    group: "asset",
    label: "المدينون الآخرون والأمانات",
    amount: sumSrc(debtorSrc),
    sources: debtorSrc,
    note: prepaidTotal > 0.004 ? `استُبعدت مصروفات مدفوعة مقدمًا بقيمة ${prepaidTotal.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })} — منفعة تُستهلك ولا تُزكّى` : null
  }, {
    id: uidFn(),
    group: "asset",
    label: "ذمم العملاء المدينة (المرجوة)",
    amount: round2(sumSrc(bySub("customer_debt")) - doubtfulTotal),
    sources: doubtfulTotal > 0.004 ? bySub("customer_debt").concat([{
      code: null,
      name: "(−) مخصص ديون مشكوك في تحصيلها",
      amount: -doubtfulTotal
    }]) : bySub("customer_debt"),
    note: doubtfulTotal > 0.004 ? "الديون المشكوك في تحصيلها لا تُزكّى — تُزكّى المرجوة فقط" : null
  }, {
    id: uidFn(),
    group: "asset",
    label: "دفعات مقدمة للموردين",
    amount: sumSrc(bySub("supplier_prepaid")),
    sources: bySub("supplier_prepaid")
  }, {
    id: uidFn(),
    group: "asset",
    label: "المخزون التجاري (بالتكلفة الدفترية)",
    amount: sumSrc(invSrc),
    sources: invSrc,
    note: "عروض التجارة تُزكّى بقيمتها السوقية يوم نهاية الحول (سعر الجملة). لو سعر السوق غير التكلفة عدّل المبلغ بالقيمة السوقية."
  }, {
    id: uidFn(),
    group: "asset",
    label: "فرق تقويم المخزون بالسوق",
    amount: 0,
    sources: [],
    note: "أدخل الفرق (السوق − التكلفة) لو القيمة السوقية (سعر الجملة يوم نهاية الحول) أعلى من تكلفة المخزون، وبالسالب لو أقل. دار الإفتاء: عروض التجارة تُقوَّم بثمن السوق (فتوى 19842، 2021)."
  }, {
    id: uidFn(),
    group: "liability",
    label: "موردون (أرصدة دائنة)",
    amount: sumSrc(bySub("supplier_debt", true)),
    sources: bySub("supplier_debt", true)
  }, {
    id: uidFn(),
    group: "liability",
    label: "دفعات مقدمة من العملاء",
    amount: sumSrc(bySub("customer_prepaid", true)),
    sources: bySub("customer_prepaid", true)
  }, {
    id: uidFn(),
    group: "liability",
    label: "ضرائب مستحقة",
    amount: taxLiab,
    sources: taxSrc
  }, {
    id: uidFn(),
    group: "liability",
    label: "دائنون آخرون",
    amount: otherCredTotal,
    sources: srcOf(otherCredRows)
  }, {
    id: uidFn(),
    group: "liability",
    label: "أقساط النشاط المستحقة خلال سنة",
    amount: 0,
    sources: [],
    note: "أدخل الجزء الحال من ديون النشاط (أقساط مستحقة خلال سنة). يُخصم لأن الدين الحال يُخصم من وعاء التجارة (فتوى الإفتاء 11415، 2009). لا تُدخل قروضًا شخصية (فتوى 17652) ولا الأقساط الآجلة بعد سنة."
  }, {
    id: uidFn(),
    group: "liability",
    label: "جاري الشركاء (حسابات جارية دائنة)",
    amount: partnerCurrentTotal,
    sources: srcOf(partnerCurrentRows)
  }];
}

/* اقتراح حسابات لبند زكاة.
 *
 * الترتيب مقصود: التصنيف بيحكم الأول، بعدين الكود، وأخيرًا الاسم.
 * الاعتماد على الاسم لوحده كان بيقترح «مصاريف- عمولات بنكيه» لبند النقدية
 * لمجرد إن اسمه فيه «بنك» — والحساب مصروف مش نقدية.
 */
function zakatParentCode(code) {
  const c = String(code || "");
  if (!c) return "";
  if (c.includes("/")) {
    const p = c.split("/");
    p.pop();
    return p.join("/");
  }
  return c.length > 2 ? c.slice(0, -2) : "";
}
const ZAKAT_ASSET_CATS = ["asset_current", "asset_noncurrent"];
const ZAKAT_LIAB_CATS = ["liability_current", "liability_noncurrent", "equity"];
function suggestZakatAccounts(item, accounts, nameRule) {
  if (!item) return [];
  const used = item.sources && item.sources.length ? item.sources : [];
  const usedKeys = new Set(used.map(acctKey));

  // ١) التصنيف: بند أصول ما ينفعش يتقترحله مصروف ولا إيراد
  const allowed = item.group === "asset" ? ZAKAT_ASSET_CATS : ZAKAT_LIAB_CATS;
  const pool = (accounts || []).filter(a => allowed.includes(a.category) && !usedKeys.has(acctKey(a)));

  // ٢) الكود: إخوة الحسابات المضافة في دليل الحسابات — دليل هيكلي أقوى من الاسم
  const usedParents = new Set(used.map(x => zakatParentCode(x.code)).filter(Boolean));
  const siblings = usedParents.size ? pool.filter(a => usedParents.has(zakatParentCode(a.code))) : [];

  // ٣) الاسم: آخر حاجة، وللحسابات اللي مش تحت نفس الأب
  const sibKeys = new Set(siblings.map(acctKey));
  const byName = nameRule ? pool.filter(a => nameRule.test(a.name) && !sibKeys.has(acctKey(a))) : [];
  return [...siblings, ...byName];
}

/* تقرير الشركاء: نصيب كل شريك من الربح + رصيد جاري الشريك (مسحوبات بالسالب،
 * إضافات بالموجب) + تسوية يدوية، ثم الزكاة المستحقة عليه من حساب الزكاة.
 *
 * ربط جاري الشريك برأس ماله بالاسم بعد حذف كلمات مثل «رأس مال» و«جاري»
 * و«مسحوبات». جاري ما اتربطش بأي شريك بيتوزّع بنسب رأس المال وبيتعلّم
 * (unmatched) عشان التقرير يقول ده صراحةً بدل ما يخفيه. */
function partnerKey(name) {
  const t = String(name || "").replace(/[ًٌٍَُِّْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");
  return t.replace(/رأس|راس|المال|جاري|جارى|حساب|مسحوبات|مسحوب|سحب|الشريك|شريك|الشركاء|السيد|الاستاذ|توزيعات|توزيع|مدفوعات|للشريك/g, " ").replace(/(^|\s)مال(?=\s|$)/g, " ").replace(/[^\u0621-\u064Aa-zA-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
const keysMatch = (a, b) => a && b && (a === b || a.includes(b) || b.includes(a));
function computePartnersReport({
  netProfit,
  equityRows,
  currentRows,
  zakatPartners: zp,
  zakatTotal,
  adjustments,
  splits
}) {
  const d = computeProfitDistribution({
    netProfit,
    equityRows,
    currentRows,
    splits,
    zakatPartners: zp,
    zakatTotal
  });
  const rows = equityRows || [];
  if (!d.totals) return {
    partners: [],
    totals: null,
    unmatched: [],
    retained: 0
  };
  const retained = round2(rows.filter(r => equityBucketOf(r) === "retained").reduce((s, r) => s + r.amount, 0));
  const adj = adjustments || {};
  const partners = d.partners.map(p => {
    const manual = round2(Number(adj[p.name]) || 0);
    return {
      name: p.name,
      splitFrom: p.splitFrom,
      capital: p.capital,
      pct: p.pct,
      profitShare: p.profitShare,
      currentBal: p.currentBal,
      manual,
      net: round2(p.profitShare + p.currentBal + manual),
      zakat: p.zakat
    };
  });
  const sum = k => round2(partners.reduce((s, p) => s + p[k], 0));
  return {
    partners,
    retained,
    unmatched: (d.unmatched || []).map(n => ({
      name: n
    })),
    totals: {
      capital: sum("capital"),
      profitShare: sum("profitShare"),
      currentBal: sum("currentBal"),
      manual: sum("manual"),
      net: sum("net"),
      zakat: sum("zakat")
    }
  };
}

/* قائمة توزيع الأرباح: توزيع ربح السنة على الشركاء بنسب رأس المال، مع إمكانية تقسيم رأس مال
 * شريك واحد على أكتر من اسم (مثلاً 500 ألف → 201 ألف لعبد الخالق + 299 ألف لشريك تاني).
 *
 * splits = { "اسم حساب رأس المال": [{ name, amount }, ...] }
 * جاري الشريك الأصلي بيروح للاسم الأول في التقسيم (إلا لو اسم تاني في التقسيم بيطابقه).
 * فرق التقريب بيتحمّله آخر شريك عشان المجموع يطلع صافي الربح بالظبط. */
function computeProfitDistribution({
  netProfit,
  equityRows,
  currentRows,
  splits,
  zakatPartners: zp,
  zakatTotal
}) {
  const rows = equityRows || [];
  const capital = rows.filter(r => r.amount > 0 && equityBucketOf(r) === "capital");
  /* 9.11: جاري الشريك ممكن ييجي من ميزان قبل إضافة ربح الفترة (currentRows) عشان
     الربح ما يتحسبش مرتين — رأس المال لسه من آخر ميزان. */
  const current = Array.isArray(currentRows) ? currentRows : rows.filter(r => equityBucketOf(r) === "partners");
  const sp = splits || {};
  const warnings = [];
  const entries = []; // { name, capital, origin(حساب رأس المال الأصلي), first }
  capital.forEach(r => {
    const parts = (sp[r.name] || []).filter(p => p && String(p.name || "").trim() && Number(p.amount) > 0);
    if (!parts.length) {
      entries.push({
        name: r.name,
        capital: round2(r.amount),
        origin: r,
        first: true
      });
      return;
    }
    const total = parts.reduce((s, p) => s + Number(p.amount), 0);
    if (Math.abs(total - r.amount) > 0.5) warnings.push(`تقسيم «${r.name}»: مجموع الأجزاء ${round2(total)} مش بيساوي رأس المال ${round2(r.amount)}.`);
    parts.forEach((p, i) => entries.push({
      name: String(p.name).trim(),
      capital: round2(Number(p.amount)),
      origin: r,
      first: i === 0,
      splitFrom: r.name
    }));
  });
  const totalCap = entries.reduce((s, e) => s + e.capital, 0);
  if (!entries.length || !totalCap) return {
    partners: [],
    totals: null,
    warnings,
    splits: [],
    netProfit: round2(netProfit || 0)
  };
  // جاري الشريك
  const cur = new Map(entries.map(e => [e, 0]));
  let loose = 0;
  const unmatched = [];
  current.forEach(c => {
    const ck = partnerKey(c.name);
    const byPart = entries.filter(e => e.splitFrom && keysMatch(partnerKey(e.name), ck));
    const byOrigin = entries.filter(e => keysMatch(partnerKey(e.origin.name), ck));
    let tgt = null;
    if (byPart.length === 1) tgt = byPart[0];else if (byOrigin.length >= 1 && !byOrigin.some(e => e.splitFrom)) tgt = byOrigin.length === 1 ? byOrigin[0] : null;else if (byOrigin.length >= 1) tgt = byOrigin.find(e => e.first) || null;
    if (tgt) cur.set(tgt, cur.get(tgt) + c.amount);else {
      loose += c.amount;
      unmatched.push(c.name);
    }
  });
  const np = round2(netProfit || 0);
  let allocated = 0;
  const partners = entries.map((e, i) => {
    const pct = e.capital / totalCap;
    let share = i === entries.length - 1 ? round2(np - allocated) : round2(np * pct);
    allocated = round2(allocated + share);
    const currentBal = round2(cur.get(e) + loose * pct);
    // زكاة السنة المالية (للعلم فقط): من زكاة الشريك الأصلي بنفس اسم حساب رأس ماله؛ وللجزء المقسوم بنسبة جزئه من رأس المال
    // لو ميزان الزكاة نفسه مقسّم بنفس التقسيم، زكاة الجزء موجودة باسمه؛ وإلا بنقسم زكاة الشريك الأصلي بنسبة الجزء
    const zPart = e.splitFrom ? (zp || []).filter(q => String(q.name).trim() === e.name) : [];
    const zm = (zp || []).filter(q => keysMatch(partnerKey(q.name), partnerKey(e.origin.name)));
    let zakat = 0;
    if (zPart.length === 1) zakat = zPart[0].due || 0;else if (zm.length === 1) zakat = (zm[0].due || 0) * (e.capital / e.origin.amount);else if (zakatTotal) zakat = zakatTotal * pct;
    return {
      name: e.name,
      splitFrom: e.splitFrom || null,
      capital: e.capital,
      pct,
      profitShare: share,
      currentBal,
      /* 9.12: «الإجمالي» = نصيبه من الربح + جاري الشريك. رأس المال عمود للنسبة بس
         ومش داخل في أي جمع (بطلب المستخدم — رجعنا عن 9.10). */
      net: round2(share + currentBal),
      zakat: round2(zakat)
    };
  });
  const sum = k => round2(partners.reduce((s, p) => s + p[k], 0));
  return {
    partners,
    warnings,
    unmatched,
    netProfit: np,
    splits: partners.filter(p => p.splitFrom).map(p => ({
      from: p.splitFrom,
      name: p.name,
      capital: p.capital
    })),
    totals: {
      capital: sum("capital"),
      profitShare: sum("profitShare"),
      currentBal: sum("currentBal"),
      net: sum("net"),
      zakat: sum("zakat")
    }
  };
}
const {
  useState,
  useMemo,
  useRef,
  useEffect
} = React;

/* ---------------------------------- البصمة (قفل سريع محلي فوق جلسة فايربيز) ---------------------------------- */
function isBiometricSupported() {
  return !!(window.PublicKeyCredential && navigator.credentials);
}
async function isBiometricAvailableOnDevice() {
  if (!isBiometricSupported()) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch (e) {
    return false;
  }
}
function hasBiometricRegistered(uid) {
  return !!localStorage.getItem(`selim_biometric_${uid}`);
}
async function registerBiometric(uid, label) {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userIdBytes = new TextEncoder().encode(uid);
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: "Selim Finance"
      },
      user: {
        id: userIdBytes,
        name: label || uid,
        displayName: label || "مستخدم"
      },
      pubKeyCredParams: [{
        type: "public-key",
        alg: -7
      }, {
        type: "public-key",
        alg: -257
      }],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "preferred"
      },
      timeout: 60000,
      attestation: "none"
    }
  });
  const credIdB64 = btoa(String.fromCharCode(...new Uint8Array(cred.rawId)));
  localStorage.setItem(`selim_biometric_${uid}`, credIdB64);
  return true;
}
async function verifyBiometric(uid) {
  const credIdB64 = localStorage.getItem(`selim_biometric_${uid}`);
  if (!credIdB64) return false;
  const rawId = Uint8Array.from(atob(credIdB64), c => c.charCodeAt(0));
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  await navigator.credentials.get({
    publicKey: {
      challenge,
      allowCredentials: [{
        id: rawId,
        type: "public-key",
        transports: ["internal"]
      }],
      userVerification: "required",
      timeout: 60000
    }
  });
  return true;
}
function disableBiometric(uid) {
  localStorage.removeItem(`selim_biometric_${uid}`);
  sessionStorage.removeItem(`selim_unlocked_${uid}`);
}

/* ── الأيقونات ──
   كانت إيموجي. الإيموجي بيتغيّر شكله ووزنه من جهاز لجهاز (أندرويد غير
   أيفون غير ويندوز)، وملوّن دايمًا بألوانه هو فمبيتماشاش مع أي تصميم،
   وبيخلّي التطبيق شكله منزلي. دي أيقونات SVG بخط واحد بنفس السُمك،
   بتاخد لون النص اللي حواليها فبتندمج مع التصميم في أي مكان. */
const ICON_PATHS = {
  Upload: "M12 16V4M12 4l-4 4M12 4l4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  FileSpreadsheet: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h8M8 13v4",
  ArrowLeft: "M19 12H5M11 18l-6-6 6-6",
  ArrowRight: "M5 12h14M13 6l6 6-6 6",
  Check: "M20 6L9 17l-5-5",
  AlertTriangle: "M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
  ChevronDown: "M6 9l6 6 6-6",
  ChevronRight: "M15 18l-6-6 6-6",
  FolderIcon: "M4 20a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2z",
  FolderOpenIcon: "M6 20a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l2 3h6a2 2 0 0 1 2 2v2M2.5 20l2.2-6.6A2 2 0 0 1 6.6 12h13.1a1 1 0 0 1 .9 1.4L18.5 20z",
  LeafDotIcon: "M12 12h.01",
  Plus: "M12 5v14M5 12h14",
  Trash2: "M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6",
  RefreshCw: "M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6",
  Landmark: "M3 21h18M4 10v8M9 10v8M15 10v8M20 10v8M2 10l10-6 10 6z",
  ScrollText: "M8 21h9a3 3 0 0 0 3-3V5a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v13M8 21a3 3 0 0 1-3-3v-2h10v2a3 3 0 0 1-3 3M9 7h7M9 11h7",
  PieChart: "M3 17l5-6 4 3 4-6 5 4",
  Scale: "M12 3v18M7 21h10M6 7l-3 6h6zM18 7l-3 6h6zM3 7h18",
  ClipboardList: "M9 3h6a1 1 0 0 1 1 1v1H8V4a1 1 0 0 1 1-1zM8 5H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M8 11h8M8 15h5",
  Building2: "M3 21h18M5 21V5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v16M14 21V9h4a2 2 0 0 1 2 2v10M8 7h2M8 11h2M8 15h2",
  Pencil: "M17 3a2.8 2.8 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z",
  X: "M18 6L6 18M6 6l12 12",
  LogOut: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  Users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
  Ledger: "M4 4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8 7h8M8 11h8M8 15h4",
  MoneyFlag: "M2 8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 12h.01M18 12h.01",
  Layers: "M12 2l9 5-9 5-9-5zM3 12l9 5 9-5M3 17l9 5 9-5",
  Share2: "M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6M8.6 13.5l6.8 4M15.4 6.5l-6.8 4",
  Fingerprint: "M12 11a2 2 0 0 1 2 2c0 2.5-.4 4.9-1.2 7M8 13a4 4 0 0 1 8 0c0 3-.5 6-1.5 8.5M5 13a7 7 0 0 1 14 0c0 1.4-.1 2.8-.4 4.2M4.5 8.5A8.5 8.5 0 0 1 12 4a8.5 8.5 0 0 1 7.5 4.5",
  Compare: "M8 3L4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4",
  TrendUp: "M22 7l-8.5 8.5-5-5L2 17M16 7h6v6",
  TrendDown: "M22 17l-8.5-8.5-5 5L2 7M16 17h6v-6",
  Lightbulb: "M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2"
};
function makeIcon(name) {
  return function IconComp({
    size = 16,
    color = "currentColor",
    style,
    strokeWidth = 1.75
  }) {
    const d = ICON_PATHS[name];
    if (!d) return null;
    return /*#__PURE__*/React.createElement("svg", {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: color,
      strokeWidth: strokeWidth,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      style: {
        display: "inline-block",
        flexShrink: 0,
        verticalAlign: "middle",
        ...style
      }
    }, d.split("M").filter(Boolean).map((seg, i) => /*#__PURE__*/React.createElement("path", {
      key: i,
      d: "M" + seg
    })));
  };
}
const Upload = makeIcon("Upload");
const FileSpreadsheet = makeIcon("FileSpreadsheet");
const ArrowLeft = makeIcon("ArrowLeft");
const Check = makeIcon("Check");
const AlertTriangle = makeIcon("AlertTriangle");
const ChevronDown = makeIcon("ChevronDown");
const ChevronRight = makeIcon("ChevronRight");
const FolderIcon = makeIcon("FolderIcon");
const FolderOpenIcon = makeIcon("FolderOpenIcon");
const LeafDotIcon = makeIcon("LeafDotIcon");
const Plus = makeIcon("Plus");
const Trash2 = makeIcon("Trash2");
const RefreshCw = makeIcon("RefreshCw");
const Landmark = makeIcon("Landmark");
const ScrollText = makeIcon("ScrollText");
const PieChart = makeIcon("PieChart");
const Scale = makeIcon("Scale");
const ClipboardList = makeIcon("ClipboardList");
const Building2 = makeIcon("Building2");
const ArrowRight = makeIcon("ArrowRight");
const Pencil = makeIcon("Pencil");
const X = makeIcon("X");
const LogOut = makeIcon("LogOut");
const Users = makeIcon("Users");
const Ledger = makeIcon("Ledger");
const MoneyFlag = makeIcon("MoneyFlag");
const Layers = makeIcon("Layers");
const Share2 = makeIcon("Share2");
const Fingerprint = makeIcon("Fingerprint");
const Compare = makeIcon("Compare");
const TrendUp = makeIcon("TrendUp");
const TrendDown = makeIcon("TrendDown");
const Lightbulb = makeIcon("Lightbulb");

/* ---------------------------------- ثوابت التصميم ---------------------------------- */

const FONTS = `
/* 9.13: الورق والشاشة بخط أريال. لو الجهاز مفيهوش أريال، بنستخدم Liberation Sans
   المرفق في vendor/ — نفس مقاسات أريال بالظبط (metric-compatible)، والعربي بيروح
   لخط النظام العربي. مفيش أي خط تاني في التطبيق. */
@font-face { font-family: 'Liberation Sans'; src: url('vendor/LiberationSans-Regular.ttf') format('truetype'); font-weight: 400; font-style: normal; font-display: swap; }
@font-face { font-family: 'Liberation Sans'; src: url('vendor/LiberationSans-Bold.ttf') format('truetype'); font-weight: 700; font-style: normal; font-display: swap; }
@font-face { font-family: 'Noto Sans Arabic'; src: url('vendor/NotoSansArabic-Regular.ttf') format('truetype'); font-weight: 400; font-style: normal; font-display: swap; }
@font-face { font-family: 'Noto Sans Arabic'; src: url('vendor/NotoSansArabic-Bold.ttf') format('truetype'); font-weight: 700; font-style: normal; font-display: swap; }
@media print {
  body * { visibility: hidden; }
  /* الكلاس هنا لازم يطابق اللي على العناصر فعلاً (print-area). كان مكتوب
     print-target ومفيش عنصر واحد بالكلاس ده، فقاعدة إخفاء كل الصفحة فوق
     كانت بتشتغل ومفيش حاجة بتتعرض — الطباعة من المتصفح كانت بتطلع بيضا. */
  .print-area, .print-area * { visibility: visible; }
  .print-area .acc-code, .print-area .acc-code-col { display: none !important; }
  .print-area { position: absolute; top: 0; right: 0; left: 0; width: 100%; max-width: 100% !important; box-shadow: none !important; border: none !important; }
  @page { size: A4; margin: 14mm; }
  /* 10.1: تصدير PDF نص حقيقي عن طريق طباعة المتصفح بدل صورة html2canvas */
  html.selim-printing #root { display: none !important; }
  html.selim-printing .selim-print-host, html.selim-printing .selim-print-host * { visibility: visible !important; }
  .selim-print-host { position: static !important; }
  .selim-print-host .pdoc { width: 100% !important; max-width: 100% !important; }
  /* grid مابيتقسّمش على صفحات في كروم — بنحوّله بلوك عشان الجدول يمتد طبيعي */
  .selim-print-host .pd-cs, .selim-print-host .pd-cs2 { display: block !important; }
  .selim-print-host .pd-cs > * + * { margin-top: 12px; }
  /* pd-cs-block كان فيه break-inside:avoid — ده اللي كان بيزق الجدول كله لصفحة جديدة */
  .selim-print-host .pd-cs-block { break-inside: auto !important; page-break-inside: auto !important; display: block !important; }
  .selim-print-host .pd-t { break-inside: auto !important; }
  /* المركز المالي: عمودين بعرض متساوي وأرقام مش بتتقص */
  .selim-print-host .pd-bs { display: grid !important; grid-template-columns: 1fr 1fr !important; gap: 8px !important; }
  .selim-print-host .pd-bs-t { table-layout: fixed !important; }
  .selim-print-host .pd-bs-t td.n { width: 84px !important; font-size: 12.5px !important; }
  .selim-print-host .pd-t thead { display: table-header-group; }
  /* مفيش قواعد منع قطع على أي عنصر جوه المستند — هي اللي كانت بتزق الجدول لصفحة جديدة */
  .selim-print-host .pd-it, .selim-print-host .pd-sub-t { break-inside: avoid; }
  /* الحاوية بتطبع من غير position:absolute — الـabsolute كان بيقص الجدول على أول صفحة */
  .selim-print-host, .selim-print-host .print-area { position: static !important; top: auto !important; left: auto !important; right: auto !important; }
  .selim-print-page { break-after: page; page-break-after: always; }
  .selim-print-page:last-child { break-after: auto; page-break-after: auto; }
  .selim-print-host .pd-head { border-radius: 0; }
  /* تذييل الطباعة من المتصفح: اسم المُعِدّ والتاريخ أسفل الصفحة.
     تصدير الـPDF بيرسم نفس التذييل على كل صفحة بنفسه في addCanvasPages. */
  .print-footer, .print-footer * { visibility: visible !important; }
  .print-footer {
    display: flex !important; position: fixed; bottom: 0; right: 0; left: 0;
    justify-content: space-between; gap: 16px;
    border-top: 1px solid #DCE4EC; padding: 6px 2px 0;
    font-family: Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif; font-size: 11px;
    font-weight: 600; color: #45566B; direction: rtl;
  }
}
.print-footer { display: none; }
/* max-width مرفوع: لو المحتوى محتاج أعرض من 900px يمدّ بدل ما يتقص،
   وexportStatementPdf بيقيس العرض الحقيقي ويصوّره كامل */
.export-wide { width: 900px !important; max-width: none !important; }
.export-wide table { width: 100% !important; font-size: 25px !important; table-layout: auto !important; border-collapse: collapse !important; }
/* مهم: مانفرضش font-weight ولا نلغي أوزان العناصر — التصدير كان بيخلّي
   كل الخلايا Bold وبنفس الحجم، فبند عادي وعنوان قسم وصف إجمالي كلهم
   بيبانوا واحد والقائمة بتطلع مسطّحة. بنكبّر الخط بس ونسيب التدرّج زي الشاشة. */
/* 8.23: صفوف أقصر في تقارير الطول — قائمة الدخل السنوية كانت بتطلع صفحتين
   الصفحة التانية فيها ٨ سطور بس. بالحشو ده بتدخل في صفحة واحدة بنفس الأرقام. */
.export-wide td, .export-wide th { padding: 3px 7px !important; line-height: 1.28 !important; font-size: 18px !important; }
.export-wide th { font-weight: 700 !important; }
.export-wide td span, .export-wide th span { font-size: inherit !important; }
.export-wide td:first-child, .export-wide th:first-child { width: 1% !important; white-space: nowrap !important; padding-left: 2px !important; padding-right: 6px !important; }
.export-wide td:nth-child(2), .export-wide th:nth-child(2) { width: auto !important; white-space: normal !important; }
.export-wide td:nth-child(3), .export-wide th:nth-child(3),
.export-wide td:nth-child(4), .export-wide th:nth-child(4),
.export-wide td:nth-child(5), .export-wide th:nth-child(5) { width: 1% !important; white-space: nowrap !important; min-width: 0 !important; }
.export-wide .no-print { display: none !important; }
.export-wide .stmt-watermark { display: none !important; }
/* كود الحساب مالوش لزوم في الـPDF — بيتخفي من كل التقارير (شارة الكود وعمود الكود) */
.export-wide .acc-code, .export-wide .acc-code-col, .export-land .acc-code, .export-land .acc-code-col { display: none !important; }
.export-wide .zk-field, .export-land .zk-field { border: none !important; background: transparent !important; padding: 0 !important; -webkit-text-fill-color: #0C3C6B !important; opacity: 1 !important; }
.export-wide .zk-label, .export-land .zk-label { font-weight: 600 !important; }
.export-wide .zk-amount, .export-land .zk-amount { font-weight: 700 !important; text-align: left !important; }
.export-wide .zk-row, .export-land .zk-row { border-bottom: 1px solid #DCE4EC !important; }
.export-land { width: 1250px !important; max-width: none !important; }
.export-land table { width: 100% !important; font-size: var(--pdf-fs, 18px) !important; table-layout: auto !important; border-collapse: collapse !important; }
.export-land td, .export-land th { padding: 6px 8px !important; line-height: 1.4 !important; white-space: nowrap !important; font-size: var(--pdf-fs, 18px) !important; }
/* 8.23: جداول التقارير في الـPDF — الخط بيتصغّر لوحده لحد ما الجدول يدخل في
   عرض الورقة. قبل كده الجدول كان بيطلع أوسع من الصفحة والعمود اللي على
   الشمال بيتقطع (الزيادة في RTL بتخرج ناحية الشمال)، فالأرقام تطلع ناقصة. */
.export-land .tbl-scroll, .export-wide .tbl-scroll { overflow: visible !important; }
.export-land table.tbl-sticky td, .export-land table.tbl-sticky th { padding: 3px 6px !important; line-height: 1.28 !important; }
/* 8.23: المركز المالي — صفوف أقصر عشان الورقة تستغل عرضها كله من غير تصغير
   يخلي الخط مش مقروء */
.export-land .v12bs td, .export-land .v12bs th { padding: 2px 7px !important; line-height: 1.25 !important; font-size: 18px !important; }
/* 8.24: المركز المالي بيتطبع أضيق من عرض الورقة شوية (٨٥٪) ومتمركز، عشان
   الأعمدة تبان ملمومة مش مفرودة، والخط يبقى أكبر على الورق */
/* 8.27: المركز المالي بقى طولي (رأي أستاذ عبد الخالق) — العرض 900px
   وبيتطبع على 85% من عرض الورقة، فالخط يطلع أكبر مما كان في الأفقي */
.export-narrow { width: 900px !important; max-width: none !important; }
.export-land .bsbox { margin: 3px 6px !important; }
.export-land th { font-weight: 700 !important; }
.export-land td span, .export-land th span { font-size: inherit !important; }
.export-land td:first-child, .export-land th:first-child { width: 1% !important; }
.export-land td:nth-child(2), .export-land th:nth-child(2) { white-space: normal !important; }
.export-wide table.tbal { table-layout: fixed !important; font-size: 15px !important; }
.export-wide table.tbal td { white-space: normal !important; width: auto !important; font-size: 15px !important; padding: 5px 7px !important; line-height: 1.45 !important; }
.export-wide table.tbal td.tb-amt, .export-land table.tbal td.tb-amt { white-space: nowrap !important; }
.export-land table.tbal { table-layout: fixed !important; }
.export-land table.tbal td { white-space: normal !important; width: auto !important; font-size: 14px !important; padding: 3px 8px !important; line-height: 1.35 !important; }
.export-land .no-print { display: none !important; }
.export-land .stmt-watermark { display: none !important; }
/* العلامة المائية اتشالت من خلفية التطبيق: عند 5% شفافية ورا كل
   الشاشات مكانتش بتقرا كهوية، كانت بتقرا كبقعة في الفراغات بين الكروت.
   مكانها الصح هو القوائم المطبوعة نفسها (.stmt-watermark تحت). */
#root { position: relative; z-index: 1; }/* ── الأساسيات ──
   الظلال والحواف والحالات التفاعلية في مكان واحد. الأنماط السطرية
   (inline) مش بتعرف :hover ولا :focus، فكل الأزرار والحقول كانت
   ميتة: مفيش أي رد فعل للمس أو للكيبورد. */
:root {
  --ink: #0F2942; --blue: #1C64CE; --rule: #E4EAF2; --bg: #F4F7FB;
  --shadow-sm: 0 1px 2px rgba(15,41,66,0.05);
  --shadow-md: 0 1px 2px rgba(15,41,66,0.05), 0 10px 26px -14px rgba(15,41,66,0.22);
  --shadow-lg: 0 2px 4px rgba(15,41,66,0.06), 0 18px 44px -20px rgba(15,41,66,0.30);
}
body { background: var(--bg); }
button, select, input, textarea { font-family: Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif; }
button { transition: background-color .15s ease, border-color .15s ease, box-shadow .15s ease, transform .08s ease; }
button:not(:disabled):active { transform: translateY(1px); }
:where(button, a, select, input, textarea):focus-visible {
  outline: 2px solid var(--blue); outline-offset: 2px; border-radius: 8px;
}
.card-hover { transition: box-shadow .18s ease, border-color .18s ease, transform .18s ease; }
.card-hover:hover { box-shadow: var(--shadow-lg); border-color: #CBD9EA; transform: translateY(-2px); }
.field { transition: border-color .15s ease, box-shadow .15s ease; }
.field:focus { outline: none; border-color: var(--blue); box-shadow: 0 0 0 3px rgba(28,100,206,0.14); }

/* ── أرقام جدولية ──
   الأرقام النِسبية بتخلّي كل رقم بعرض مختلف، فالخانات مبتتظبطش تحت بعضها
   والمقارنة بالعين بين سطر وسطر بتبقى صعبة. tabular-nums بتخلّي كل الأرقام
   بعرض واحد — ده المعيار في كل الجداول المالية. */
table { font-variant-numeric: tabular-nums; font-feature-settings: "tnum" 1, "lnum" 1; }
.num { font-variant-numeric: tabular-nums; font-feature-settings: "tnum" 1; direction: ltr; unicode-bidi: isolate; white-space: nowrap; }

/* ── جدول عريض على شاشة ضيّقة ──
   عنوان العمود بيختفي أول ما تنزل، واسم الشهر بيختفي أول ما تسحب بالعرض —
   فالمستخدم بيبص على رقم مش عارف هو تبع إيه. الرأس والعمود الأول بيفضلوا ثابتين. */
.tbl-scroll { overflow-x: auto; overflow-y: visible; -webkit-overflow-scrolling: touch; }
.tbl-sticky thead th { position: sticky; top: 0; z-index: 2; }
.tbl-sticky thead th:first-child { z-index: 3; }
.tbl-sticky tbody td:first-child, .tbl-sticky tfoot td:first-child, .tbl-sticky thead th:first-child {
  position: sticky; inset-inline-start: auto; right: 0; z-index: 1;
}
.tbl-sticky tbody td:first-child { background: inherit; box-shadow: -1px 0 0 #DCE4EC inset; }

/* ── شريط تمرير أنحف ──
   الافتراضي على ويندوز بياخد 17px من عرض الجدول ويبان تقيل جنب التصميم. */
.tbl-scroll::-webkit-scrollbar { height: 8px; }
.tbl-scroll::-webkit-scrollbar-track { background: #EEF3F9; border-radius: 8px; }
.tbl-scroll::-webkit-scrollbar-thumb { background: #BFD0E2; border-radius: 8px; }
.tbl-scroll::-webkit-scrollbar-thumb:hover { background: #9DB6CE; }


/* العلامة المائية اتشالت من الطباعة والتصدير خالص (طلب المستخدم 2026-12-09:
   «شيل الخلفية»). كانت بتظهر ورا الأرقام في PDF القوائم وتتعب العين. */
.stmt-watermark { display: none !important; }
.stmt-watermark {
  position: absolute; inset: 0;
  background-image: var(--selim-logo);
  background-repeat: no-repeat;
  background-position: center center;
  background-size: 55% auto;
  opacity: 0.06;
  pointer-events: none;
  z-index: 0;
}
`;

// الهوية بقت زرقاء بدل الكحلي. درجتين عشان يفضل في تدرّج واضح:
// INK = الأزرق الغامق (الترويسات، الأزرار، النص الأساسي)
// BLUE = الأزرق المتوسط (صفوف عناوين أعمدة التقارير)
const INK = "#0B2A5B";
const CREAM = "#F3F6FC";
const RULE = "#DCE5F3";

/* صفة واسم مُعِدّ التقرير — بيظهروا في تذييل كل صفحة من كل مستند مُصدَّر */
const PREPARER_TITLE = "محاسب";
const PREPARER_NAME = "عبد الخالق عادل سليم";
const PREPARER_LINE = `${PREPARER_TITLE} / ${PREPARER_NAME}`;

// تاريخ إصدار التقرير بالعربي بأرقام لاتينية (نفس أرقام القوائم)
function reportDateText(d) {
  const dt = d instanceof Date ? d : new Date();
  try {
    return dt.toLocaleDateString("ar-EG-u-nu-latn", {
      year: "numeric",
      month: "long",
      day: "numeric"
    });
  } catch (e) {
    return `${dt.getDate()}/${dt.getMonth() + 1}/${dt.getFullYear()}`;
  }
}
/* ألوان جداول التقارير — مكان واحد لتغيير مظهر كل التقارير.
   BLUE: خلفية صف عناوين الأعمدة (نص أبيض فوقه — تباين 7.9:1).
   BLUE_SOFT: شريط عنوان القسم داخل الجدول.
   BLUE_TINT: صف الإجمالي. */
const BLUE = "#1C64CE";
const BLUE_SOFT = "#EBF2FD";
const BLUE_TINT = "#DAE8FB";
const GOLD = "#B4472C"; /* طوبي: لون التمييز (v7.97) */
const BLUE2 = "#1F5FBF";
const BLUE_DEEP = "#173F86";
/* لون العناوين الفرعية داخل الشاشات. كان ذهبي — والذهبي جنب الأزرق الغامق
   بيسحب العين لعنوان القسم بدل الأرقام نفسها، وهي الأهم في شاشة مالية. */
const LABEL = "#3C5876";
const RED_INK = "#B3362C";
const GREEN_INK = "#1F5FBF";
const APP_VERSION = "10.7";

/* 8.13: نسخة من مسودة الشغل في IndexedDB
   المسودة (الشيت اللي اتحلّل ولسه ما اتسجلش على السيرفر) كانت بتضيع لو الصفحة اتقفلت.
   بنكتبها في IndexedDB بحماية durability: strict، وبنعرض استرجاعها لما التطبيق يفتح. */
const SELIM_IDB_NAME = "selim-local-store";
const SELIM_IDB_STORE = "kv";
function selimIdbOpen() {
  return new Promise(function (res, rej) {
    try {
      const r = indexedDB.open(SELIM_IDB_NAME, 1);
      r.onupgradeneeded = function () {
        const db = r.result;
        if (!db.objectStoreNames.contains(SELIM_IDB_STORE)) db.createObjectStore(SELIM_IDB_STORE);
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    } catch (e) { rej(e); }
  });
}
async function selimIdbPut(k, v) {
  const db = await selimIdbOpen();
  return new Promise(function (res, rej) {
    try {
      const tx = db.transaction(SELIM_IDB_STORE, "readwrite", { durability: "strict" });
      tx.objectStore(SELIM_IDB_STORE).put(v, k);
      tx.oncomplete = function () { res(true); };
      tx.onerror = function () { rej(tx.error); };
      tx.onabort = function () { rej(tx.error); };
    } catch (e) { rej(e); }
  });
}
async function selimIdbGet(k) {
  const db = await selimIdbOpen();
  return new Promise(function (res, rej) {
    try {
      const rq = db.transaction(SELIM_IDB_STORE, "readonly").objectStore(SELIM_IDB_STORE).get(k);
      rq.onsuccess = function () { res(rq.result); };
      rq.onerror = function () { rej(rq.error); };
    } catch (e) { rej(e); }
  });
}
async function selimIdbDel(k) {
  const db = await selimIdbOpen();
  return new Promise(function (res, rej) {
    try {
      const tx = db.transaction(SELIM_IDB_STORE, "readwrite", { durability: "strict" });
      tx.objectStore(SELIM_IDB_STORE).delete(k);
      tx.oncomplete = function () { res(true); };
      tx.onerror = function () { rej(tx.error); };
    } catch (e) { rej(e); }
  });
}
const LOGO_URI = "data:image/png;base64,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";

/* ---------------------------------- التصنيف ---------------------------------- */

const CATEGORY_GROUPS = [{
  group: "قائمة المركز المالي",
  options: [{
    v: "asset_current",
    label: "أصول متداولة"
  }, {
    v: "asset_noncurrent",
    label: "أصول ثابتة"
  }, {
    v: "liability_current",
    label: "خصوم متداولة"
  }, {
    v: "liability_noncurrent",
    label: "خصوم غير متداولة"
  }, {
    v: "equity",
    label: "حقوق ملكية"
  }]
}, {
  group: "قائمة الدخل الشامل",
  options: [{
    v: "revenue",
    label: "إجمالي المبيعات / الإيرادات"
  }, {
    v: "sales_returns",
    label: "مردودات المبيعات"
  }, {
    v: "sales_discounts",
    label: "خصومات مسموح بها"
  }, {
    v: "purchases",
    label: "المشتريات"
  }, {
    v: "purchase_returns",
    label: "مردودات المشتريات"
  }, {
    v: "cogs",
    label: "تكلفة البضاعة المباعة (مباشر)"
  }, {
    v: "opex",
    label: "مصروفات تشغيلية (تفصيلي)"
  }, {
    v: "other_income",
    label: "إيرادات أخرى (تفصيلي)"
  }, {
    v: "other_expense",
    label: "مصروفات أخرى"
  }, {
    v: "tax",
    label: "ضريبة الدخل"
  }, {
    v: "oci",
    label: "دخل شامل آخر"
  }]
}, {
  group: "أخرى",
  options: [{
    v: "ignore",
    label: "استبعاد من القوائم"
  }]
}];
const ALL_CATS = CATEGORY_GROUPS.flatMap(g => g.options);

/* ---------------------------------- تحليل ملف الإكسل ---------------------------------- */
/* الصيغة (أ): جدول بسيط أعمدة كود/اسم/مدين/دائن
   الصيغة (ب): تصدير من نظام ERP — شجرة حسابات هرمية بأكواد مفصولة "/" وأعمدة
   "رقم الحساب" / "اسم الحساب" / "رصيد بداية" / "صافي الحركة" / "رصيد نهاية"
   حيث القيمة قد تنتهي بحرف "م" (دائن) أو "د" (مدين). */

async function parseWorkbook(file) {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, {
    type: "array"
  });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rawRows = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: true,
    defval: ""
  });
  const tree = detectTreeColumns(rawRows);
  if (tree) {
    const parsed = buildTreeRows(rawRows, tree);
    return {
      mode: "tree",
      rawRows,
      tree,
      parsed
    };
  }
  const mapping = detectFlatColumns(rawRows) || {
    headerRow: 0,
    code: 0,
    name: 1,
    debit: 2,
    credit: 3,
    openingDebit: -1,
    openingCredit: -1,
    closingDebit: -1,
    closingCredit: -1
  };
  const flatParsed = buildFlatParsed(rawRows, mapping);
  if (flatParsed) return {
    mode: "flatTree",
    rawRows,
    mapping,
    parsed: flatParsed
  };
  return {
    mode: "flat",
    rawRows,
    mapping
  };
}

/* ---------------------------------- عناصر واجهة أساسية ---------------------------------- */

/* كود الحساب جنب اسمه — شارة صغيرة بخط لاتيني واتجاه LTR.
   الاسم ممكن يتكرر بين الفروع، فالكود هو اللي بيحدد الحساب فعلاً،
   ولازم يبان عشان المستخدم يقدر يراجع ويتأكد إنه الحساب الصح. */
function AccCode({
  code,
  size
}) {
  if (!code) return null;
  return /*#__PURE__*/React.createElement("span", {
    dir: "ltr",
    className: "acc-code",
    style: {
      display: "inline-block",
      marginInlineStart: 6,
      padding: "1px 5px",
      borderRadius: 4,
      background: BLUE_SOFT,
      color: "#45566B",
      fontSize: size || 10,
      fontWeight: 600,
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      whiteSpace: "nowrap",
      verticalAlign: "middle",
      unicodeBidi: "isolate"
    }
  }, code);
}
function Card({
  children,
  style,
  className
}) {
  return /*#__PURE__*/React.createElement("div", {
    className: className,
    style: {
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 18,
      boxShadow: "0 6px 18px rgba(11,42,91,0.07)",
      ...style
    }
  }, children);
}
function SectionTitle({
  icon: Icon,
  children,
  sub
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      marginBottom: 18
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 10
    }
  }, Icon && /*#__PURE__*/React.createElement(Icon, {
    size: 21,
    color: BLUE
  }), /*#__PURE__*/React.createElement("h2", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 22.4,
      fontWeight: 700,
      color: INK,
      margin: 0
    }
  }, children)), sub && /*#__PURE__*/React.createElement("p", {
    style: {
      color: "#45566B",
      fontSize: 14,
      marginTop: 4
    }
  }, sub));
}
function Select({
  value,
  onChange,
  children,
  style
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      position: "relative",
      display: "inline-block",
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement("select", {
    value: value,
    onChange: onChange,
    className: "field",
    style: {
      width: "100%",
      appearance: "none",
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 10,
      padding: "9px 32px 9px 12px",
      fontSize: 13.5,
      fontWeight: 600,
      color: INK,
      cursor: "pointer",
      ...style
    }
  }, children), /*#__PURE__*/React.createElement(ChevronDown, {
    size: 15,
    style: {
      position: "absolute",
      left: 11,
      top: "50%",
      transform: "translateY(-50%)",
      pointerEvents: "none",
      color: "#7A8CA3"
    }
  }));
}
function NumInput({
  value,
  onChange,
  style,
  disabled,
  className
}) {
  return /*#__PURE__*/React.createElement("input", {
    type: "number",
    value: value,
    onChange: onChange,
    disabled: disabled,
    className: `field num ${className || ""}`,
    style: {
      width: "100%",
      border: `1px solid ${RULE}`,
      borderRadius: 10,
      padding: "9px 12px",
      fontSize: 13.5,
      textAlign: "left",
      fontWeight: 600,
      color: INK,
      background: disabled ? "#F1F4F8" : "#fff",
      ...style
    }
  });
}
function PrimaryBtn({
  children,
  onClick,
  disabled,
  icon: Icon,
  style
}) {
  return /*#__PURE__*/React.createElement("button", {
    onClick: onClick,
    disabled: disabled,
    style: {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      background: disabled ? "#AFBCCB" : INK,
      color: "#fff",
      border: "none",
      borderRadius: 10,
      padding: "11px 20px",
      fontWeight: 600,
      fontSize: 14.5,
      cursor: disabled ? "not-allowed" : "pointer",
      boxShadow: disabled ? "none" : "0 1px 2px rgba(15,41,66,0.20)",
      ...style
    }
  }, children, Icon && /*#__PURE__*/React.createElement(Icon, {
    size: 16
  }));
}
function GhostBtn({
  children,
  onClick,
  icon: Icon,
  style
}) {
  return /*#__PURE__*/React.createElement("button", {
    onClick: onClick,
    style: {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      background: "#fff",
      color: INK,
      border: `1px solid ${RULE}`,
      borderRadius: 10,
      padding: "9px 14px",
      fontSize: 13.5,
      fontWeight: 600,
      cursor: "pointer",
      ...style
    }
  }, Icon && /*#__PURE__*/React.createElement(Icon, {
    size: 15
  }), children);
}

/* ---------------------------------- شاشة الشركات ---------------------------------- */

function AddCompanyCard({
  onAdd
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  if (!open) {
    return /*#__PURE__*/React.createElement("button", {
      onClick: () => setOpen(true),
      className: "card-hover",
      style: {
        border: `1.5px dashed #C3D2E4`,
        borderRadius: 14,
        background: "rgba(255,255,255,0.55)",
        minHeight: 150,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 9,
        cursor: "pointer",
        color: BLUE
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        width: 40,
        height: 40,
        borderRadius: "50%",
        background: BLUE_SOFT,
        display: "flex",
        alignItems: "center",
        justifyContent: "center"
      }
    }, /*#__PURE__*/React.createElement(Plus, {
      size: 20
    })), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 13,
        fontWeight: 700
      }
    }, "\u0625\u0636\u0627\u0641\u0629 \u0634\u0631\u0643\u0629 / \u0641\u0631\u0639"));
  }
  return /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 20,
      minHeight: 132,
      display: "flex",
      flexDirection: "column",
      justifyContent: "center",
      gap: 10
    }
  }, /*#__PURE__*/React.createElement("input", {
    autoFocus: true,
    value: name,
    onChange: e => setName(e.target.value),
    placeholder: "\u0627\u0633\u0645 \u0627\u0644\u0634\u0631\u0643\u0629 \u0623\u0648 \u0627\u0644\u0641\u0631\u0639",
    className: "field",
    style: {
      border: `1px solid ${RULE}`,
      borderRadius: 10,
      padding: "10px 12px",
      fontSize: 13.5
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8
    }
  }, /*#__PURE__*/React.createElement(PrimaryBtn, {
    onClick: () => {
      if (name.trim()) {
        onAdd(name.trim());
        setName("");
        setOpen(false);
      }
    }
  }, "\u062D\u0641\u0638"), /*#__PURE__*/React.createElement(GhostBtn, {
    onClick: () => {
      setOpen(false);
      setName("");
    }
  }, "\u0625\u0644\u063A\u0627\u0621")));
}
function ShareBox({
  company,
  onShare,
  onRevoke
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("viewer");
  const editors = company.editorEmails || [];
  const viewers = company.viewerEmails || [];
  return /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 10,
      paddingTop: 10,
      borderTop: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 6,
      marginBottom: 8
    }
  }, /*#__PURE__*/React.createElement("input", {
    value: email,
    onChange: e => setEmail(e.target.value),
    placeholder: "\u0628\u0631\u064A\u062F \u0625\u0644\u0643\u062A\u0631\u0648\u0646\u064A",
    className: "field",
    style: {
      flex: 1,
      minWidth: 0,
      border: `1px solid ${RULE}`,
      borderRadius: 9,
      padding: "8px 10px",
      fontSize: 12.5,
      direction: "ltr",
      textAlign: "right"
    }
  }), /*#__PURE__*/React.createElement(Select, {
    value: role,
    onChange: e => setRole(e.target.value),
    style: {
      width: 90,
      fontSize: 12
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: "viewer"
  }, "\u0645\u0634\u0627\u0647\u062F\u0629"), /*#__PURE__*/React.createElement("option", {
    value: "editor"
  }, "\u062A\u0639\u062F\u064A\u0644")), /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      if (email.trim()) {
        onShare(email, role);
        setEmail("");
      }
    },
    style: {
      background: INK,
      color: CREAM,
      border: "none",
      borderRadius: 6,
      padding: "0 12px",
      cursor: "pointer",
      fontSize: 12
    }
  }, /*#__PURE__*/React.createElement(Plus, {
    size: 13
  }))), [...editors.map(e => ({
    e,
    r: "editor"
  })), ...viewers.map(e => ({
    e,
    r: "viewer"
  }))].map(({
    e,
    r
  }) => /*#__PURE__*/React.createElement("div", {
    key: e + r,
    style: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      fontSize: 12,
      padding: "3px 0",
      color: "#45566B"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      textAlign: "right",
      flex: 1
    }
  }, e, " ", /*#__PURE__*/React.createElement("span", {
    style: {
      color: r === "editor" ? GREEN_INK : "#7A8CA3",
      fontWeight: 600
    }
  }, "\xB7 ", r === "editor" ? "تعديل" : "مشاهدة")), /*#__PURE__*/React.createElement("button", {
    onClick: () => onRevoke(e, r),
    style: {
      background: "none",
      border: "none",
      cursor: "pointer",
      color: RED_INK
    }
  }, /*#__PURE__*/React.createElement(X, {
    size: 12
  })))));
}
function CompanyList({
  companies,
  user,
  onOpen,
  onOpenZakat,
  onAdd,
  onDelete,
  onRename,
  onShare,
  onRevoke
}) {
  const [renaming, setRenaming] = useState(null);
  const [renameVal, setRenameVal] = useState("");
  const [sharingId, setSharingId] = useState(null);
  return /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement(SectionTitle, {
    icon: Building2,
    sub: "\u0643\u0644 \u0634\u0631\u0643\u0629 \u0623\u0648 \u0641\u0631\u0639 \u0644\u0647 \u0645\u064A\u0632\u0627\u0646 \u0645\u0631\u0627\u062C\u0639\u0629 \u0648\u0642\u0648\u0627\u0626\u0645 \u0645\u0627\u0644\u064A\u0629 \u0645\u0633\u062A\u0642\u0644\u0629"
  }, "\u0627\u0644\u0634\u0631\u0643\u0627\u062A \u0648\u0627\u0644\u0641\u0631\u0648\u0639"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(2, 1fr)",
      gap: 10
    }
  }, companies.map(c => {
    const pCount = c.periodCount !== undefined ? c.periodCount : (c.periods || []).length;
    const legacyLatest = c.periods && c.periods.length ? c.periods[c.periods.length - 1] : null;
    const f = legacyLatest ? computeFigures(legacyLatest.rows, legacyLatest.openingInventory || 0, c.cogsMethod) : null;
    const role = getRole(c, user);
    const isOwner = role === "owner";
    return /*#__PURE__*/React.createElement(Card, {
      key: c.id,
      className: "card-hover",
      style: {
        padding: 15,
        display: "flex",
        flexDirection: "column"
      }
    }, renaming === c.id ? /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: 6,
        marginBottom: 8
      }
    }, /*#__PURE__*/React.createElement("input", {
      autoFocus: true,
      value: renameVal,
      onChange: e => setRenameVal(e.target.value),
      style: {
        flex: 1,
        minWidth: 0,
        border: `1px solid ${RULE}`,
        borderRadius: 6,
        padding: "5px 6px",
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
        fontSize: 12
      }
    }), /*#__PURE__*/React.createElement("button", {
      onClick: () => {
        onRename(c.id, renameVal.trim() || c.name);
        setRenaming(null);
      },
      style: {
        background: "none",
        border: "none",
        cursor: "pointer",
        color: GREEN_INK,
        flexShrink: 0
      }
    }, /*#__PURE__*/React.createElement(Check, {
      size: 15
    })), /*#__PURE__*/React.createElement("button", {
      onClick: () => setRenaming(null),
      style: {
        background: "none",
        border: "none",
        cursor: "pointer",
        color: RED_INK,
        flexShrink: 0
      }
    }, /*#__PURE__*/React.createElement(X, {
      size: 15
    }))) : /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        marginBottom: 4,
        gap: 4
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
        fontSize: 13.2,
        fontWeight: 700,
        color: INK,
        lineHeight: 1.25,
        overflow: "hidden",
        textOverflow: "ellipsis",
        display: "-webkit-box",
        WebkitLineClamp: 2,
        WebkitBoxOrient: "vertical"
      }
    }, c.name), isOwner && /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: 2,
        flexShrink: 0
      }
    }, /*#__PURE__*/React.createElement("button", {
      onClick: () => {
        setRenaming(c.id);
        setRenameVal(c.name);
      },
      style: {
        background: "none",
        border: "none",
        cursor: "pointer",
        color: "#64748B",
        padding: 2
      }
    }, /*#__PURE__*/React.createElement(Pencil, {
      size: 12
    })), /*#__PURE__*/React.createElement("button", {
      onClick: () => onDelete(c.id),
      style: {
        background: "none",
        border: "none",
        cursor: "pointer",
        color: "#c95a52",
        padding: 2
      }
    }, /*#__PURE__*/React.createElement(Trash2, {
      size: 12
    })))), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        flexWrap: "wrap",
        marginBottom: 9
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 10,
        fontWeight: 700,
        borderRadius: 20,
        padding: "2px 9px",
        whiteSpace: "nowrap",
        background: role === "owner" ? BLUE_SOFT : role === "editor" ? "#E4EDFB" : "#F0F3F7",
        color: role === "owner" ? BLUE : role === "editor" ? GREEN_INK : "#63758C"
      }
    }, role === "owner" ? "مالك" : role === "editor" ? "تعديل" : "مشاهدة"), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 11,
        color: "#63758C"
      }
    }, pCount ? /*#__PURE__*/React.createElement(React.Fragment, null, pCount, " ", pCount === 1 ? "فترة" : "فترات") : "بدون بيانات")), f && /*#__PURE__*/React.createElement("div", {
      style: {
        marginBottom: 10,
        paddingBottom: 10,
        borderBottom: `1px solid ${RULE}`
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 10,
        color: "#7A8CA3",
        marginBottom: 1
      }
    }, "\u0635\u0627\u0641\u064A \u0631\u0628\u062D \u0622\u062E\u0631 \u0641\u062A\u0631\u0629"), /*#__PURE__*/React.createElement("div", {
      className: "num",
      style: {
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
        fontSize: 15.2,
        fontWeight: 700,
        color: f.netProfit < 0 ? RED_INK : INK,
        textAlign: "right"
      }
    }, fmt(f.netProfit))), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        flexDirection: "column",
        gap: 5
      }
    }, /*#__PURE__*/React.createElement("button", {
      onClick: () => onOpen(c.id),
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        width: "100%",
        background: INK,
        color: "#fff",
        border: "none",
        borderRadius: 9,
        padding: "9px 4px",
        fontSize: 12.5,
        fontWeight: 700,
        cursor: "pointer",
        boxShadow: "0 1px 2px rgba(15,41,66,0.20)"
      }
    }, /*#__PURE__*/React.createElement(ArrowLeft, {
      size: 14
    }), " ", pCount ? "فتح" : "رفع الميزان"), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: 5
      }
    }, /*#__PURE__*/React.createElement("button", {
      onClick: () => onOpenZakat(c.id),
      style: {
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        background: "#fff",
        color: INK,
        border: `1px solid ${RULE}`,
        borderRadius: 9,
        padding: "8px 2px",
        fontSize: 11.5,
        fontWeight: 600,
        cursor: "pointer"
      }
    }, /*#__PURE__*/React.createElement(Landmark, {
      size: 13
    }), " \u0627\u0644\u0632\u0643\u0627\u0629"), isOwner && /*#__PURE__*/React.createElement("button", {
      onClick: () => setSharingId(sharingId === c.id ? null : c.id),
      style: {
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        background: "#fff",
        color: INK,
        border: `1px solid ${RULE}`,
        borderRadius: 9,
        padding: "8px 2px",
        fontSize: 11.5,
        fontWeight: 600,
        cursor: "pointer"
      }
    }, /*#__PURE__*/React.createElement(Share2, {
      size: 13
    }), " \u0645\u0634\u0627\u0631\u0643\u0629"))), isOwner && sharingId === c.id && /*#__PURE__*/React.createElement(ShareBox, {
      company: c,
      onShare: (email, r) => onShare(c.id, email, r),
      onRevoke: (email, r) => onRevoke(c.id, email, r)
    }));
  }), /*#__PURE__*/React.createElement(AddCompanyCard, {
    onAdd: onAdd
  })));
}

/* ---------------------------------- منطقة الرفع والتخطيط ---------------------------------- */

function UploadZone({
  title,
  onFile,
  onFiles,
  fileName
}) {
  const inputId = useRef(`file-${uid()}`).current;
  const multiId = useRef(`multi-${uid()}`).current;
  return /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 28,
      textAlign: "center",
      borderStyle: "dashed",
      borderWidth: 2
    }
  }, /*#__PURE__*/React.createElement(FileSpreadsheet, {
    size: 34,
    color: GOLD,
    style: {
      margin: "0 auto 8px"
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 16.0,
      color: INK,
      marginBottom: 6
    }
  }, title), /*#__PURE__*/React.createElement("p", {
    style: {
      color: "#5A6A80",
      fontSize: 12.5,
      marginBottom: 16
    }
  }, "\u064A\u062F\u0639\u0645 \u0645\u0644\u0641 \u0645\u064A\u0632\u0627\u0646 \u0645\u0631\u0627\u062C\u0639\u0629 \u0639\u0627\u062F\u064A (\u0643\u0648\u062F / \u0627\u0633\u0645 / \u0645\u062F\u064A\u0646 / \u062F\u0627\u0626\u0646) \u0623\u0648 \u062A\u0635\u062F\u064A\u0631 \u0634\u062C\u0631\u0629 \u062D\u0633\u0627\u0628\u0627\u062A \u0647\u0631\u0645\u064A\u0629 \u0645\u0646 \u0628\u0631\u0646\u0627\u0645\u062C \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A"), /*#__PURE__*/React.createElement("input", {
    id: inputId,
    type: "file",
    accept: ".xlsx,.xls,.csv",
    style: {
      position: "absolute",
      width: 1,
      height: 1,
      opacity: 0,
      overflow: "hidden",
      clip: "rect(0,0,0,0)"
    },
    onChange: e => e.target.files[0] && onFile(e.target.files[0])
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      justifyContent: "center",
      flexWrap: "wrap"
    }
  }, /*#__PURE__*/React.createElement("label", {
    htmlFor: inputId,
    style: {
      display: "inline-flex",
      alignItems: "center",
      gap: 8,
      background: INK,
      color: CREAM,
      border: "none",
      borderRadius: 8,
      padding: "10px 18px",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontWeight: 600,
      fontSize: 13.5,
      cursor: "pointer"
    }
  }, "\u0627\u062E\u062A\u064A\u0627\u0631 \u0645\u0644\u0641 \u0648\u0627\u062D\u062F ", /*#__PURE__*/React.createElement(Upload, {
    size: 15
  })), onFiles && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("input", {
    id: multiId,
    type: "file",
    accept: ".xlsx,.xls,.csv",
    multiple: true,
    style: {
      position: "absolute",
      width: 1,
      height: 1,
      opacity: 0,
      overflow: "hidden",
      clip: "rect(0,0,0,0)"
    },
    onChange: e => e.target.files.length && onFiles(Array.from(e.target.files))
  }), /*#__PURE__*/React.createElement("label", {
    htmlFor: multiId,
    style: {
      display: "inline-flex",
      alignItems: "center",
      gap: 8,
      background: "#fff",
      color: INK,
      border: `1.5px solid ${INK}`,
      borderRadius: 8,
      padding: "10px 18px",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontWeight: 600,
      fontSize: 13.5,
      cursor: "pointer"
    }
  }, "\u0631\u0641\u0639 \u0639\u062F\u0629 \u0645\u0644\u0641\u0627\u062A (\u0634\u0647\u0648\u0631) ", /*#__PURE__*/React.createElement(Upload, {
    size: 15
  })))), fileName && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 12,
      fontSize: 12.5,
      color: GREEN_INK
    }
  }, "\u062A\u0645 \u0631\u0641\u0639: ", fileName));
}
function TreeConfirm({
  parsed,
  onConfirm,
  onFallback,
  rawRows,
  tree,
  onRemap
}) {
  let totalDebit = 0,
    totalCredit = 0;
  parsed.leaves.forEach(l => {
    if (l.nature === "debit") totalDebit += l.closingValue;else totalCredit += l.closingValue;
  });
  const diff = totalDebit - totalCredit;
  // حركة الفترة هي اللي قائمة الدخل بتتبني عليها. لو التطبيق مالقاش
  // عمود الحركة بيرجع لأرصدة النهاية التراكمية، فالمبيعات والمصروفات
  // بتطلع بتاعة السنة كلها بدل الشهر — فلازم المستخدم يشوف ويتأكد.
  const hasMove = !!tree && (tree.netSigned >= 0 || tree.netDebit >= 0 || tree.netCredit >= 0);
  return /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 24,
      marginTop: 18
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 8,
      marginBottom: 12
    }
  }, /*#__PURE__*/React.createElement(Check, {
    size: 18,
    color: GREEN_INK
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 16.0,
      color: INK
    }
  }, "\u062A\u0645 \u0627\u0644\u062A\u0639\u0631\u0641 \u0639\u0644\u0649 \u0645\u064A\u0632\u0627\u0646 \u0634\u062C\u0631\u064A \u062A\u0644\u0642\u0627\u0626\u064A\u0627\u064B")), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 13,
      color: "#45566B",
      marginBottom: 14
    }
  }, "\u062A\u0645 \u0627\u0633\u062A\u062E\u0631\u0627\u062C ", parsed.leaves.length, " \u062D\u0633\u0627\u0628 \u062A\u0641\u0635\u064A\u0644\u064A (\u0627\u0644\u0623\u0648\u0631\u0627\u0642) \u0645\u0648\u0632\u0651\u0639\u0629 \u062A\u062D\u062A ", parsed.parents.length, " \u062D\u0633\u0627\u0628 \u0631\u0626\u064A\u0633\u064A. \u0641\u064A \u0627\u0644\u062E\u0637\u0648\u0629 \u0627\u0644\u062C\u0627\u064A\u0629 \u0647\u062A\u0635\u0646\u0651\u0641 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u0631\u0626\u064A\u0633\u064A\u0629 \u0641\u0642\u0637\u060C \u0648\u0627\u0644\u0628\u0627\u0642\u064A \u064A\u062A\u0638\u0628\u0637 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 14,
      marginBottom: 16,
      flexWrap: "wrap"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "8px 14px",
      borderRadius: 8,
      background: Math.abs(diff) < 1 ? "#EAF1FB" : "#faeceb",
      color: Math.abs(diff) < 1 ? GREEN_INK : RED_INK,
      fontSize: 13,
      fontWeight: 600
    }
  }, Math.abs(diff) < 1 ? "الميزان متزن ✓" : `فرق بين مدين ودائن: ${fmt(diff)}`), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      color: "#45566B"
    }
  }, "\u0625\u062C\u0645\u0627\u0644\u064A \u0645\u062F\u064A\u0646: ", fmt(totalDebit), " \xB7 \u0625\u062C\u0645\u0627\u0644\u064A \u062F\u0627\u0626\u0646: ", fmt(totalCredit))), rawRows && tree && onRemap && /*#__PURE__*/React.createElement(TreeColumnMap, {
    rawRows: rawRows,
    tree: tree,
    onRemap: onRemap,
    hasMove: hasMove
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 10,
      flexWrap: "wrap"
    }
  }, /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: ArrowLeft,
    onClick: onConfirm
  }, "\u0627\u0639\u062A\u0645\u0627\u062F \u0648\u0645\u062A\u0627\u0628\u0639\u0629 \u0644\u0644\u062A\u0635\u0646\u064A\u0641"), /*#__PURE__*/React.createElement(GhostBtn, {
    onClick: onFallback
  }, "\u0627\u0644\u0623\u0639\u0645\u062F\u0629 \u063A\u064A\u0631 \u0635\u062D\u064A\u062D\u0629\u061F \u062A\u062E\u0637\u064A\u0637 \u064A\u062F\u0648\u064A")));
}

/* عرض أعمدة الميزان الشجري وتعديلها يدويًا.
   الاكتشاف التلقائي بيغطي الصيغ اللي شفناها، لكن أي تصدير بعناوين
   مختلفة شوية كان بيعدّي من غير عمود حركة وبالتالي قائمة دخل تراكمية
   من غير ما حد ياخد باله. هنا المستخدم بيشوف الاختيار ويصححه بنفسه. */
function TreeColumnMap({
  rawRows,
  tree,
  onRemap,
  hasMove
}) {
  const [open, setOpen] = useState(!hasMove);
  const cols = rawRows[tree.headerRow] || [];
  const sample = rawRows.slice(tree.headerRow + 1).find(r => r && r.some(c => c !== "" && c !== null && c !== undefined)) || [];
  const fields = [{
    key: "code",
    label: "رقم الحساب"
  }, {
    key: "name",
    label: "اسم الحساب"
  }, {
    key: "opening",
    label: "رصيد بداية",
    opt: true
  }, {
    key: "ending",
    label: "رصيد نهاية"
  }, {
    key: "netSigned",
    label: "صافي الحركة (عمود واحد بإشارة)",
    opt: true,
    hi: true
  }, {
    key: "netDebit",
    label: "صافي الحركة — مدين",
    opt: true,
    hi: true
  }, {
    key: "netCredit",
    label: "صافي الحركة — دائن",
    opt: true,
    hi: true
  }];
  const colLabel = i => `عمود ${i + 1}: ${String(cols[i] ?? "").trim().slice(0, 26) || "(بدون عنوان)"}`;
  // مثال من أول صف بيانات في الملف. بنعرضه تحت القائمة مش جوّاها، لأن
  // الرقم جوّه نص عربي بيتلغبط ويتقص (bidi) والمستخدم مش بيقدر يقراه.
  const colSample = i => {
    if (i === undefined || i < 0) return null;
    const val = sample[i];
    if (val === null || val === undefined || val === "") return null;
    // بس الأرقام الحقيقية اللي بتتنسّق — كود الحساب "01" لو اتعامل كرقم
    // بيبان "1.00" وده بيضلّل المستخدم وهو بيختار عمود الكود
    if (typeof val === "number") return fmt(round2(val));
    return String(val).trim().slice(0, 22);
  };
  return /*#__PURE__*/React.createElement("div", {
    style: {
      marginBottom: 16,
      border: `1px solid ${hasMove ? RULE : "#E6B8B4"}`,
      borderRadius: 10,
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => setOpen(!open),
    style: {
      width: "100%",
      textAlign: "right",
      background: hasMove ? CREAM : "#faeceb",
      border: "none",
      padding: "10px 14px",
      cursor: "pointer",
      fontSize: 13,
      fontWeight: 700,
      color: hasMove ? INK : RED_INK,
      fontFamily: "inherit"
    }
  }, hasMove ? `${open ? "▾" : "◂"} أعمدة الملف — عمود صافي الحركة: «${String(cols[tree.netSigned >= 0 ? tree.netSigned : tree.netDebit] ?? "").trim() || "—"}» ✓` : `${open ? "▾" : "◂"} ⚠ التطبيق ملقاش عمود «صافي الحركة» — حدّده بنفسك`), open && /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: "#45566B",
      marginBottom: 12,
      lineHeight: 1.7
    }
  }, /*#__PURE__*/React.createElement("b", null, "\u0635\u0627\u0641\u064A \u0627\u0644\u062D\u0631\u0643\u0629"), " \u0647\u0648 \u062D\u0631\u0643\u0629 \u0627\u0644\u0634\u0647\u0631\u060C \u0648\u0639\u0644\u064A\u0647 \u0628\u062A\u062A\u0628\u0646\u064A \u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062F\u062E\u0644 (\u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A \u0648\u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A). \u0644\u0648 \u0645\u0634 \u0645\u062D\u062F\u064E\u0651\u062F\u060C \u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0628\u064A\u0633\u062A\u062E\u062F\u0645 ", /*#__PURE__*/React.createElement("b", null, "\u0631\u0635\u064A\u062F \u0646\u0647\u0627\u064A\u0629"), " \u0648\u062F\u0647 \u0631\u0635\u064A\u062F ", /*#__PURE__*/React.createElement("b", null, "\u062A\u0631\u0627\u0643\u0645\u064A \u0645\u0646 \u0623\u0648\u0644 \u0627\u0644\u0633\u0646\u0629"), "\u060C \u0641\u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A \u0648\u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A \u0628\u062A\u0637\u0644\u0639 \u0628\u062A\u0627\u0639\u0629 \u0627\u0644\u0633\u0646\u0629 \u0643\u0644\u0647\u0627 \u0628\u062F\u0644 \u0627\u0644\u0634\u0647\u0631.", /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 6
    }
  }, "\u0644\u0648 \u0645\u0644\u0641\u0643 \u0641\u064A\u0647 \u0639\u0645\u0648\u062F \u062D\u0631\u0643\u0629 \u0648\u0627\u062D\u062F \u0628\u0625\u0634\u0627\u0631\u0629 (\u0645\u0648\u062C\u0628 = \u0645\u062F\u064A\u0646\u060C \u0633\u0627\u0644\u0628 = \u062F\u0627\u0626\u0646) \u062D\u0637\u0647 \u0641\u064A \xAB", /*#__PURE__*/React.createElement("b", null, "\u0639\u0645\u0648\u062F \u0648\u0627\u062D\u062F \u0628\u0625\u0634\u0627\u0631\u0629"), "\xBB. \u0648\u0644\u0648 \u0641\u064A\u0647 \u0639\u0645\u0648\u062F\u064A\u0646 \u0645\u0646\u0641\u0635\u0644\u064A\u0646\u060C \u062D\u0637 \u0643\u0644 \u0648\u0627\u062D\u062F \u0641\u064A \u0645\u0643\u0627\u0646\u0647 \u0648\u0633\u064A\u0628 \u0627\u0644\u0623\u0648\u0644 \xAB\u0628\u062F\u0648\u0646\xBB.")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
      gap: 12
    }
  }, fields.map(fd => /*#__PURE__*/React.createElement("div", {
    key: fd.key
  }, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 12,
      color: fd.hi ? INK : "#45566B",
      fontWeight: fd.hi ? 700 : 400,
      display: "block",
      marginBottom: 3,
      lineHeight: 1.3
    }
  }, fd.label, fd.opt && /*#__PURE__*/React.createElement("span", {
    style: {
      color: "#94a3b8",
      fontSize: 10.5
    }
  }, " (\u0627\u062E\u062A\u064A\u0627\u0631\u064A)")), /*#__PURE__*/React.createElement(Select, {
    value: tree[fd.key] === undefined ? -1 : tree[fd.key],
    onChange: e => onRemap({
      ...tree,
      [fd.key]: parseInt(e.target.value)
    })
  }, /*#__PURE__*/React.createElement("option", {
    value: -1
  }, "\u2014 \u0628\u062F\u0648\u0646 \u2014"), cols.map((c, i) => /*#__PURE__*/React.createElement("option", {
    key: i,
    value: i
  }, colLabel(i)))), colSample(tree[fd.key]) !== null && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11,
      color: "#64748B",
      marginTop: 3
    }
  }, "\u0645\u062B\u0627\u0644 \u0645\u0646 \u0627\u0644\u0645\u0644\u0641: ", /*#__PURE__*/React.createElement("span", {
    dir: "ltr",
    style: {
      unicodeBidi: "isolate",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      color: INK
    }
  }, colSample(tree[fd.key]))))))));
}
function MappingConfirm({
  rawRows,
  mapping,
  setMapping,
  onConfirm
}) {
  const cols = rawRows[mapping.headerRow] || [];
  const fields = [{
    key: "code",
    label: "كود الحساب"
  }, {
    key: "name",
    label: "اسم الحساب"
  }, {
    key: "debit",
    label: "مدين (حركة الفترة)"
  }, {
    key: "credit",
    label: "دائن (حركة الفترة)"
  }, {
    key: "openingDebit",
    label: "رصيد افتتاحي مدين",
    opt: true
  }, {
    key: "openingCredit",
    label: "رصيد افتتاحي دائن",
    opt: true
  }, {
    key: "closingDebit",
    label: "رصيد نهائي مدين",
    opt: true
  }, {
    key: "closingCredit",
    label: "رصيد نهائي دائن",
    opt: true
  }];
  return /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 24,
      marginTop: 18
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 16.0,
      marginBottom: 4,
      color: INK
    }
  }, "\u062A\u0623\u0643\u064A\u062F \u0623\u0639\u0645\u062F\u0629 \u0627\u0644\u0645\u0644\u0641"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: "#64748B",
      marginBottom: 12,
      lineHeight: 1.6
    }
  }, "\u0627\u0644\u0623\u0639\u0645\u062F\u0629 \u0627\u0644\u0645\u0639\u0644\u064E\u0651\u0645\u0629 (\u0627\u062E\u062A\u064A\u0627\u0631\u064A) \u0644\u0648 \u0645\u0644\u0641\u0643 \u0641\u064A\u0647 \u0623\u0639\u0645\u062F\u0629 \u0623\u0631\u0635\u062F\u0629 \u0627\u0641\u062A\u062A\u0627\u062D\u064A\u0629 \u0623\u0648 \u0646\u0647\u0627\u0626\u064A\u0629 \u0645\u0646\u0641\u0635\u0644\u0629 \u0639\u0646 \u062D\u0631\u0643\u0629 \u0627\u0644\u0641\u062A\u0631\u0629 \u2014 \u062D\u062F\u0651\u062F\u0647\u0627 \u0639\u0634\u0627\u0646 \u0627\u0644\u0645\u062E\u0632\u0648\u0646 \u0623\u0648\u0644 \u0627\u0644\u0645\u062F\u0629 \u0648\u0627\u0644\u0645\u0631\u0643\u0632 \u0627\u0644\u0645\u0627\u0644\u064A \u064A\u0637\u0644\u0639\u0648\u0627 \u0635\u062D. \u0644\u0648 \u0645\u0644\u0641\u0643 \u0641\u064A\u0647 \u0645\u062F\u064A\u0646/\u062F\u0627\u0626\u0646 \u0628\u0633\u060C \u0633\u064A\u0628\u0647\u0627 \xAB\u0628\u062F\u0648\u0646\xBB."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(3,1fr)",
      gap: 12,
      marginBottom: 16
    }
  }, fields.map(f => /*#__PURE__*/React.createElement("div", {
    key: f.key
  }, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 12,
      color: "#45566B",
      display: "block",
      marginBottom: 3,
      lineHeight: 1.3
    }
  }, f.label, f.opt && /*#__PURE__*/React.createElement("span", {
    style: {
      color: "#a89f8a",
      fontSize: 10.5
    }
  }, " (\u0627\u062E\u062A\u064A\u0627\u0631\u064A)")), /*#__PURE__*/React.createElement(Select, {
    value: mapping[f.key] === undefined ? -1 : mapping[f.key],
    onChange: e => setMapping({
      ...mapping,
      [f.key]: parseInt(e.target.value)
    })
  }, /*#__PURE__*/React.createElement("option", {
    value: -1
  }, "\u2014 \u0628\u062F\u0648\u0646 \u2014"), cols.map((c, i) => /*#__PURE__*/React.createElement("option", {
    key: i,
    value: i
  }, `عمود ${i + 1}: ${String(c).slice(0, 18) || "فارغ"}`)))))), /*#__PURE__*/React.createElement("div", {
    style: {
      overflowX: "auto",
      marginBottom: 16,
      border: `1px solid ${RULE}`,
      borderRadius: 8
    }
  }, /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      fontSize: 12.5,
      borderCollapse: "collapse"
    }
  }, /*#__PURE__*/React.createElement("tbody", null, rawRows.slice(mapping.headerRow, mapping.headerRow + 5).map((row, ri) => /*#__PURE__*/React.createElement("tr", {
    key: ri,
    style: {
      background: ri === 0 ? BLUE_TINT : "#fff"
    }
  }, row.map((c, ci) => /*#__PURE__*/React.createElement("td", {
    key: ci,
    style: {
      padding: "6px 10px",
      borderBottom: `1px solid ${RULE}`,
      whiteSpace: "nowrap"
    }
  }, String(c)))))))), /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: ArrowLeft,
    onClick: onConfirm
  }, "\u062A\u0623\u0643\u064A\u062F \u0648\u0645\u062A\u0627\u0628\u0639\u0629"));
}

/* ---------------------------------- تصنيف الحسابات ---------------------------------- */

function ParentClassify({
  parsed,
  classMap,
  setClassMap,
  savedMap,
  onNext,
  nextLabel
}) {
  const availableLevels = [...new Set(parsed.parents.map(p => p.depth))].sort();
  const [level, setLevel] = useState(availableLevels[0] || 1);
  const [filter, setFilter] = useState("");

  // اعرض حسابات المستوى المختار فقط
  const atLevel = parsed.parents.filter(p => p.depth === level);
  atLevel.sort((a, b) => a.code.localeCompare(b.code, undefined, {
    numeric: true
  }));
  const isNew = (code, name) => savedMap[`code:${code}`] === undefined && savedMap[`name:${name}`] === undefined;
  const setCat = (code, v) => setClassMap({
    ...classMap,
    [code]: v
  });
  const setCatForAll = (list, v) => {
    const next = {
      ...classMap
    };
    list.forEach(p => {
      next[p.code] = v;
    });
    setClassMap(next);
  };
  const visible = atLevel.filter(p => !filter || arIncludes(p.name, filter) || arIncludes(p.code, filter));
  const doneCount = visible.filter(p => classMap[p.code]).length;
  const newCount = visible.filter(p => isNew(p.code, p.name) && !classMap[p.code]).length;
  const levelName = lv => lv === 1 ? "المستوى الأول (الحسابات الرئيسية)" : lv === 2 ? "المستوى الثاني" : lv === 3 ? "المستوى الثالث" : `المستوى ${lv}`;
  return /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 14,
      marginBottom: 12
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: "#45566B",
      marginBottom: 8,
      fontWeight: 600
    }
  }, "\u0627\u062E\u062A\u0631 \u0645\u0633\u062A\u0648\u0649 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u0644\u064A \u0639\u0627\u064A\u0632 \u062A\u0635\u0646\u0651\u0641\u0647:"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 6,
      flexWrap: "wrap",
      marginBottom: 4
    }
  }, availableLevels.map(lv => {
    const cnt = parsed.parents.filter(p => p.depth === lv).length;
    const done = parsed.parents.filter(p => p.depth === lv && classMap[p.code]).length;
    return /*#__PURE__*/React.createElement("button", {
      key: lv,
      onClick: () => setLevel(lv),
      style: {
        border: `1.5px solid ${level === lv ? INK : RULE}`,
        background: level === lv ? INK : "#fff",
        color: level === lv ? CREAM : INK,
        borderRadius: 8,
        padding: "7px 12px",
        fontSize: 12,
        cursor: "pointer",
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 2,
        minWidth: 70
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontWeight: 700
      }
    }, "\u0645\u0633\u062A\u0648\u0649 ", lv), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 9.5,
        opacity: 0.85
      }
    }, done, "/", cnt, " \u0645\u0635\u0646\u0651\u0641"));
  })), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 11,
      color: "#64748B",
      marginTop: 8,
      lineHeight: 1.7
    }
  }, "\u0635\u0646\u0651\u0641 \u062D\u0633\u0627\u0628\u0627\u062A ", /*#__PURE__*/React.createElement("b", null, levelName(level)), " \u0641\u0642\u0637 \u2014 \u0643\u0644 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u0641\u0631\u0639\u064A\u0629 \u062A\u062D\u062A\u0647\u0627 \u062A\u0627\u062E\u062F \u0646\u0641\u0633 \u0627\u0644\u062A\u0635\u0646\u064A\u0641 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627. \u0627\u0644\u0623\u0631\u0642\u0627\u0645 \u062A\u064F\u062C\u0645\u064E\u0651\u0639 \u0645\u0646 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u062A\u0641\u0635\u064A\u0644\u064A\u0629 \u0627\u0644\u0646\u0647\u0627\u0626\u064A\u0629 (\u0645\u0641\u064A\u0634 \u062A\u0643\u0631\u0627\u0631). \u0627\u0644\u0639\u0645\u0644\u0627\u0621 \u0648\u0627\u0644\u0645\u0648\u0631\u062F\u0648\u0646 \u064A\u062A\u0641\u0635\u0644\u0648\u0627 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627 (\u0645\u062F\u064A\u0646=\u0645\u0633\u062A\u062D\u0642 \u0644\u0646\u0627\u060C \u062F\u0627\u0626\u0646=\u062F\u0641\u0639\u0629 \u0645\u0642\u062F\u0645\u0629)."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      marginTop: 8,
      fontSize: 12
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      color: doneCount === visible.length ? GREEN_INK : GOLD,
      fontWeight: 600
    }
  }, "\u0635\u064F\u0646\u0651\u0641 ", doneCount, " \u0645\u0646 ", visible.length, " \u0641\u064A \u0647\u0630\u0627 \u0627\u0644\u0645\u0633\u062A\u0648\u0649"), newCount > 0 && /*#__PURE__*/React.createElement("span", {
    style: {
      color: GOLD,
      fontWeight: 600
    }
  }, "\u26A0 ", newCount, " \u062D\u0633\u0627\u0628 \u062C\u062F\u064A\u062F"))), /*#__PURE__*/React.createElement("input", {
    placeholder: "\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0623\u0648 \u0643\u0648\u062F\u2026",
    "aria-label": "\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0623\u0648 \u0643\u0648\u062F \u0627\u0644\u062D\u0633\u0627\u0628",
    value: filter,
    onChange: e => setFilter(e.target.value),
    style: {
      width: "100%",
      border: `1px solid ${RULE}`,
      borderRadius: 8,
      padding: "9px 12px",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 13.5,
      marginBottom: 12
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexDirection: "column",
      gap: 8,
      marginBottom: 80
    }
  }, visible.map(p => {
    const isNewFlag = isNew(p.code, p.name) && !classMap[p.code];
    const done = !!classMap[p.code];
    return /*#__PURE__*/React.createElement(Card, {
      key: p.code,
      style: {
        padding: 12,
        borderColor: isNewFlag ? GOLD : done ? GREEN_INK : RULE,
        borderWidth: isNewFlag || done ? 1.5 : 1
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        gap: 8,
        marginBottom: 8
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        minWidth: 0,
        flex: 1
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontWeight: 700,
        fontSize: 14,
        color: INK
      }
    }, p.name, isNewFlag && /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 9,
        background: GOLD,
        color: "#fff",
        borderRadius: 8,
        padding: "1px 6px",
        marginRight: 6
      }
    }, "\u062C\u062F\u064A\u062F"), done && /*#__PURE__*/React.createElement(Check, {
      size: 13,
      color: GREEN_INK,
      style: {
        marginRight: 6
      }
    })), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 10.5,
        color: "#64748B",
        marginTop: 2
      }
    }, "\u0643\u0648\u062F ", p.code, " \xB7 ", p.leafCount, " \u062D\u0633\u0627\u0628 \u062A\u0641\u0635\u064A\u0644\u064A"), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 11,
        color: "#45566B",
        marginTop: 2,
        direction: "rtl"
      }
    }, "\u0645\u062F\u064A\u0646 ", fmt(p.debitSum), " \xB7 \u062F\u0627\u0626\u0646 ", fmt(p.creditSum)))), /*#__PURE__*/React.createElement(Select, {
      value: classMap[p.code] || "",
      onChange: e => setCat(p.code, e.target.value),
      style: {
        width: "100%",
        fontSize: 13
      }
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "\u2014 \u0627\u062E\u062A\u0631 \u0627\u0644\u062A\u0635\u0646\u064A\u0641 \u2014"), CATEGORY_GROUPS.map(g => /*#__PURE__*/React.createElement("optgroup", {
      key: g.group,
      label: g.group
    }, g.options.map(o => /*#__PURE__*/React.createElement("option", {
      key: o.v,
      value: o.v
    }, o.label))))));
  }), visible.length === 0 && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 20,
      textAlign: "center",
      color: "#5A6A80"
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u062D\u0633\u0627\u0628\u0627\u062A \u0641\u064A \u0647\u0630\u0627 \u0627\u0644\u0645\u0633\u062A\u0648\u0649.")), /*#__PURE__*/React.createElement("div", {
    style: {
      position: "fixed",
      bottom: 14,
      left: 14,
      right: 14,
      maxWidth: 1152,
      margin: "0 auto",
      zIndex: 20
    }
  }, /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: Check,
    onClick: onNext
  }, nextLabel || "حفظ والمتابعة")));
}
function ClassifyTable({
  rows,
  setRows,
  onNext,
  nextLabel
}) {
  const [filter, setFilter] = useState("");
  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);
  const diff = totalDebit - totalCredit;
  const visible = rows.filter(r => !filter || arIncludes(r.name, filter) || arIncludes(r.code, filter));
  const setCat = (id, v) => setRows(rows.map(r => r.id === id ? {
    ...r,
    category: v
  } : r));
  return /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 14,
      marginBottom: 14,
      flexWrap: "wrap",
      alignItems: "center"
    }
  }, /*#__PURE__*/React.createElement("input", {
    placeholder: "\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0623\u0648 \u0643\u0648\u062F \u0627\u0644\u062D\u0633\u0627\u0628\u2026",
    "aria-label": "\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0623\u0648 \u0643\u0648\u062F \u0627\u0644\u062D\u0633\u0627\u0628",
    "aria-label": "\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0623\u0648 \u0643\u0648\u062F \u0627\u0644\u062D\u0633\u0627\u0628",
    value: filter,
    onChange: e => setFilter(e.target.value),
    style: {
      flex: 1,
      minWidth: 220,
      border: `1px solid ${RULE}`,
      borderRadius: 8,
      padding: "9px 12px",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 13.5
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 8,
      padding: "8px 14px",
      borderRadius: 8,
      background: Math.abs(diff) < 0.5 ? "#EAF1FB" : "#faeceb",
      color: Math.abs(diff) < 0.5 ? GREEN_INK : RED_INK,
      fontSize: 13,
      fontWeight: 600
    }
  }, Math.abs(diff) < 0.5 ? /*#__PURE__*/React.createElement(Check, {
    size: 15
  }) : /*#__PURE__*/React.createElement(AlertTriangle, {
    size: 15
  }), Math.abs(diff) < 0.5 ? "الميزان متزن" : `فرق بين مدين ودائن: ${fmt(diff)}`), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: "#5A6A80"
    }
  }, rows.length, " \u062D\u0633\u0627\u0628")), /*#__PURE__*/React.createElement(Card, {
    style: {
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      maxHeight: 460,
      overflowY: "auto"
    }
  }, /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse",
      fontSize: 13
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: INK,
      color: CREAM,
      position: "sticky",
      top: 0
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "10px 12px",
      textAlign: "right"
    }
  }, "\u0627\u0644\u0643\u0648\u062F"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "10px 12px",
      textAlign: "right"
    }
  }, "\u0627\u0633\u0645 \u0627\u0644\u062D\u0633\u0627\u0628"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "10px 12px",
      textAlign: "left"
    }
  }, "\u0645\u062F\u064A\u0646"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "10px 12px",
      textAlign: "left"
    }
  }, "\u062F\u0627\u0626\u0646"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "10px 12px",
      textAlign: "right",
      minWidth: 200
    }
  }, "\u0627\u0644\u062A\u0635\u0646\u064A\u0641"))), /*#__PURE__*/React.createElement("tbody", null, visible.map((r, i) => /*#__PURE__*/React.createElement("tr", {
    key: r.id,
    style: {
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 12px",
      borderBottom: `1px solid ${RULE}`,
      color: "#45566B",
      whiteSpace: "nowrap"
    }
  }, r.code), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 12px",
      borderBottom: `1px solid ${RULE}`
    }
  }, r.name), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 12px",
      borderBottom: `1px solid ${RULE}`,
      textAlign: "left",
      direction: "ltr"
    }
  }, r.debit ? fmt(r.debit) : "—"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 12px",
      borderBottom: `1px solid ${RULE}`,
      textAlign: "left",
      direction: "ltr"
    }
  }, r.credit ? fmt(r.credit) : "—"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 12px",
      borderBottom: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement(Select, {
    value: r.category,
    onChange: e => setCat(r.id, e.target.value)
  }, CATEGORY_GROUPS.map(g => /*#__PURE__*/React.createElement("optgroup", {
    key: g.group,
    label: g.group
  }, g.options.map(o => /*#__PURE__*/React.createElement("option", {
    key: o.v,
    value: o.v
  }, o.label)))))))))))), /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 18,
      display: "flex",
      justifyContent: "flex-end"
    }
  }, /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: ArrowLeft,
    onClick: onNext
  }, nextLabel || "التالي: القوائم المالية")));
}

/* ---------------------------------- حسابات القوائم ---------------------------------- */

/* تقرير أكبر العملاء مديونية مقارنة بمشترياتهم:
/* تقرير أكبر العملاء مديونية:
   - المديونية: الرصيد الفعلي المستحق على كل عميل من آخر فترة مرفوعة في السنة المختارة (رصيد نهاية المدة).
   - نسبة كل عميل من إجمالي المديونية: محسوبة من إجمالي مديونية *كل* العملاء (مش بس اللي ظاهرين في الجدول)،
     عشان توضح تركّز المخاطرة الحقيقي.
   ملاحظة: اتشال عمود "المشتريات" ونسبة "مديونية/مشتريات" لأن المشتريات كانت بتتجمع من الشهور المرفوعة بس،
   بينما المديونية رصيد تراكمي جاي من قبلها — فالنسبة كانت بتطلع أرقام بلا معنى (مثال: 79588%). */
function noteForDebtor(pctOfTotal) {
  if (pctOfTotal >= 0.2) return "يمثّل تركّزًا كبيرًا في إجمالي المديونية (خطر تركّز) — يستحق مراجعة عاجلة";
  if (pctOfTotal >= 0.1) return "نسبة معتبرة من إجمالي المديونية — يحتاج متابعة";
  if (pctOfTotal >= 0.05) return "نسبة متوسطة من إجمالي المديونية";
  return "نسبة محدودة من إجمالي المديونية";
}
function topDebtorsReport(periods, year, topN) {
  const yearPeriods = (periods || []).filter(p => p.year === year).sort((a, b) => a.month - b.month);
  if (!yearPeriods.length) return {
    rows: [],
    asOfLabel: "",
    yearLabel: "",
    totalDebtAll: 0,
    totals: null
  };
  const latest = yearPeriods[yearPeriods.length - 1];
  const debtByName = {};
  (latest.rows || []).forEach(r => {
    // التجميع بمفتاح الحساب: عميلين بنفس الاسم في فرعين مختلفين حسابين
    // منفصلين، ودمجهم كان بيخفي واحد فيهم من التقرير ويضخّم التاني
    if (r.subtype === "customer_debt") {
      const k = acctKey(r);
      if (!debtByName[k]) debtByName[k] = {
        name: r.name,
        code: r.code,
        amount: 0
      };
      debtByName[k].amount += r.debit - r.credit;
    }
  });
  const allEntries = Object.values(debtByName).filter(v => v.amount > 0.004);
  const totalDebtAll = round2(allEntries.reduce((s, v) => s + v.amount, 0));
  const rows = allEntries.map(v => {
    const debt = round2(v.amount);
    const pctOfTotal = totalDebtAll > 0.004 ? debt / totalDebtAll : 0;
    return {
      name: v.name,
      code: v.code,
      debt,
      pctOfTotal,
      note: noteForDebtor(pctOfTotal)
    };
  }).sort((a, b) => b.debt - a.debt).slice(0, topN || 10);
  const totals = {
    debt: round2(rows.reduce((s, r) => s + r.debt, 0)),
    pctOfTotal: totalDebtAll > 0.004 ? round2(rows.reduce((s, r) => s + r.debt, 0)) / totalDebtAll : 0
  };
  const firstM = MONTH_NAMES[yearPeriods[0].month - 1];
  const lastM = MONTH_NAMES[latest.month - 1];
  return {
    rows,
    asOfLabel: `${lastM} ${latest.year}`,
    yearLabel: yearPeriods.length > 1 ? `${firstM}–${lastM} ${latest.year}` : `${lastM} ${latest.year}`,
    totalDebtAll,
    totals
  };
}

/* مقارنة أكبر العملاء مديونية بين فترتين (افتراضيًا آخر فترتين متاحتين، ويقدر المستخدم يغيّر أي منهما):
   الترتيب بيتم حسب مديونية "الفترة الثانية" (الأحدث)، وكل عميل بيتقارن برصيده في "الفترة الأولى"
   (صفر لو مكانش ليه مديونية معتبرة وقتها — وده بيتحسب "عميل جديد"). */
function debtByNameForPeriod(period) {
  const m = {};
  (period && period.rows || []).forEach(r => {
    if (r.subtype === "customer_debt") {
      const k = acctKey(r);
      if (!m[k]) m[k] = {
        name: r.name,
        code: r.code,
        amount: 0
      };
      m[k].amount += r.debit - r.credit;
    }
  });
  return m;
}
function noteForCompare(hasA, diff) {
  if (!hasA) return "عميل جديد — لم تكن له مديونية معتبرة في الفترة الأولى";
  if (diff < -0.004) return "تحصيل — المديونية قلّت عن الفترة الأولى";
  if (diff > 0.004) return "زيادة — المديونية زادت عن الفترة الأولى";
  return "بدون تغيير يُذكر";
}
function topDebtorsCompareReport(periods, keyA, keyB, topN) {
  const all = (periods || []).slice().sort((a, b) => a.year - b.year || a.month - b.month);
  const findP = k => k ? all.find(p => p.year === k.year && p.month === k.month) : null;
  const pB = findP(keyB) || all[all.length - 1] || null;
  const pA = findP(keyA) || (pB ? all[all.indexOf(pB) - 1] : null) || null;
  const mapA = debtByNameForPeriod(pA);
  const mapB = debtByNameForPeriod(pB);
  // المقارنة بمفتاح الحساب: نفس العميل بيتتبّع بكوده عبر الفترتين، فعميل
  // تاني بنفس الاسم مايظهرش كأنه هو
  const keysB = Object.keys(mapB).filter(k => mapB[k].amount > 0.004);
  const totalA = round2(Object.values(mapA).filter(v => v.amount > 0.004).reduce((s, v) => s + v.amount, 0));
  const totalB = round2(keysB.reduce((s, k) => s + mapB[k].amount, 0));
  const rows = keysB.map(k => {
    const debtB = round2(mapB[k].amount);
    const hasA = !!(mapA[k] && mapA[k].amount > 0.004);
    const debtA = hasA ? round2(mapA[k].amount) : 0;
    const diff = round2(debtB - debtA);
    const pctChange = hasA ? diff / debtA : null;
    return {
      name: mapB[k].name,
      code: mapB[k].code,
      debtA,
      debtB,
      diff,
      pctChange,
      isNew: !hasA,
      note: noteForCompare(hasA, diff)
    };
  }).sort((a, b) => b.debtB - a.debtB).slice(0, topN || 10);
  const totals = rows.length ? {
    debtA: round2(rows.reduce((s, r) => s + r.debtA, 0)),
    debtB: round2(rows.reduce((s, r) => s + r.debtB, 0)),
    diff: round2(rows.reduce((s, r) => s + r.diff, 0))
  } : null;
  const labelA = pA ? `${MONTH_NAMES[pA.month - 1]} ${pA.year}` : "—";
  const labelB = pB ? `${MONTH_NAMES[pB.month - 1]} ${pB.year}` : "—";
  return {
    rows,
    labelA,
    labelB,
    totalA,
    totalB,
    totals,
    periodA: pA,
    periodB: pB
  };
}

/* كشف تفصيلي بكل حسابات العملاء والموردين من آخر فترة مرفوعة، مقسّمة 4 مجموعات حسب طبيعة كل حساب:
   عملاء عليهم (مدينون لنا) / عملاء لهم (دفعوا مقدّم) / موردين عليهم (إحنا مديونون لهم) / موردين لهم (دفعنا لهم مقدّم) */
/* ---- قائمة الدخل حسب الفرع/المخزن ----
   أسماء الحسابات في برامج الحسابات بتكون بصيغة "البند - اسم الفرع"، بس نفس الفرع بيتكتب
   بأسماء مختلفة في المبيعات والتكلفة (مثال: "مخازن اكسا" في المبيعات و"مخزن العاشر/ المنصوره"
   في التكلفة)، عشان كده الربط بيتعمل يدويًا مرة واحدة ويتحفظ على الشركة. */
function rawBranchOf(name) {
  const s = String(name || "").replace(/\s+/g, " ").trim();
  const m = s.match(/(مخازن|مخزن|فرع)\s+(.+)$/);
  if (!m) return null;
  let tail = m[2].trim();
  // تنظيف بقايا أقواس أو شرطات من أسماء زي "ايرادات (زياده - اخري ) مخزن pvc"
  tail = tail.replace(/^[)\-–—\s]+/, "").replace(/[)\-–—\s]+$/, "").trim();
  if (!tail) return null;
  return `${m[1]} ${tail}`;
}
function discoverBranches(periods, year) {
  const set = new Set();
  (periods || []).filter(p => p.year === year).forEach(p => {
    (p.rows || []).forEach(r => {
      const b = rawBranchOf(r.name);
      if (b) set.add(b);
    });
  });
  return Array.from(set).sort();
}
function branchIncomeReport(periods, year, branchMap, unallocSplit) {
  const yearPeriods = (periods || []).filter(p => p.year === year).sort((a, b) => a.month - b.month);
  if (!yearPeriods.length) return {
    branches: [],
    unallocated: 0,
    yearLabel: "",
    hasData: false
  };
  const canonOf = name => {
    const raw = rawBranchOf(name);
    if (!raw) return null;
    const mapped = branchMap && branchMap[raw];
    return mapped === undefined || mapped === "" ? raw : mapped === "__none__" ? null : mapped;
  };
  const acc = {};
  const bucket = b => {
    if (!acc[b]) acc[b] = {
      name: b,
      revenue: 0,
      returns: 0,
      discounts: 0,
      cogs: 0,
      directOpex: 0
    };
    return acc[b];
  };
  let unallocatedOpex = 0;
  yearPeriods.forEach(p => {
    (p.rows || []).forEach(r => {
      const nd = r.netDebit || 0,
        nc = r.netCredit || 0;
      const hasMov = nd !== 0 || nc !== 0;
      const debitVal = hasMov ? nd - nc : (r.debit || 0) - (r.credit || 0);
      const creditVal = -debitVal;
      const b = canonOf(r.name);
      if (r.category === "revenue") {
        if (b) bucket(b).revenue += creditVal;
      } else if (r.category === "sales_returns") {
        if (b) bucket(b).returns += debitVal;
      } else if (r.category === "sales_discounts") {
        if (b) bucket(b).discounts += debitVal;
      } else if (r.category === "cogs") {
        if (b) bucket(b).cogs += debitVal;
      } else if (r.category === "opex") {
        if (b) bucket(b).directOpex += debitVal;else unallocatedOpex += debitVal;
      }
    });
  });
  // توزيع المصروفات غير المرتبطة بفرع حسب النسب اللي حدّدها المستخدم (وإلا بنسبة صافي المبيعات)
  const names = Object.keys(acc);
  const totalNet = names.reduce((s, n) => s + (acc[n].revenue - acc[n].returns - acc[n].discounts), 0);
  const splitEntries = unallocSplit ? Object.keys(unallocSplit).filter(k => acc[k] && unallocSplit[k] > 0) : [];
  const splitSum = splitEntries.reduce((s, k) => s + unallocSplit[k], 0);
  const branches = names.map(n => {
    const a = acc[n];
    const netSales = round2(a.revenue - a.returns - a.discounts);
    let share = 0;
    if (splitEntries.length && splitSum > 0) share = (unallocSplit[n] || 0) / splitSum;else if (totalNet > 0.004) share = netSales / totalNet;
    const allocOpex = round2(unallocatedOpex * share);
    const grossProfit = round2(netSales - a.cogs);
    const opexTotal = round2(a.directOpex + allocOpex);
    const netProfit = round2(grossProfit - opexTotal);
    return {
      name: n,
      revenue: round2(a.revenue),
      returns: round2(a.returns),
      discounts: round2(a.discounts),
      netSales,
      cogs: round2(a.cogs),
      grossProfit,
      grossMargin: netSales ? grossProfit / netSales : 0,
      directOpex: round2(a.directOpex),
      allocOpex,
      opexTotal,
      netProfit,
      netMargin: netSales ? netProfit / netSales : 0
    };
  }).sort((a, b) => b.netSales - a.netSales);
  const firstM = MONTH_NAMES[yearPeriods[0].month - 1];
  const lastM = MONTH_NAMES[yearPeriods[yearPeriods.length - 1].month - 1];
  return {
    branches,
    unallocated: round2(unallocatedOpex),
    hasData: branches.length > 0,
    yearLabel: yearPeriods.length > 1 ? `${firstM}–${lastM} ${year}` : `${lastM} ${year}`
  };
}
function customersSuppliersReport(periods, year) {
  const yearPeriods = (periods || []).filter(p => p.year === year).sort((a, b) => a.month - b.month);
  if (!yearPeriods.length) return {
    asOfLabel: "",
    groups: null
  };
  const latest = yearPeriods[yearPeriods.length - 1];
  const bucket = subtype => {
    const rows = (latest.rows || []).filter(r => r.subtype === subtype).map(r => ({
      name: r.name,
      amount: round2(Math.abs((r.debit || 0) - (r.credit || 0)))
    })).filter(r => r.amount > 0.004).sort((a, b) => b.amount - a.amount);
    return {
      rows,
      total: round2(rows.reduce((s, r) => s + r.amount, 0))
    };
  };
  const groups = {
    customerDebt: bucket("customer_debt"),
    customerPrepaid: bucket("customer_prepaid"),
    supplierDebt: bucket("supplier_debt"),
    supplierPrepaid: bucket("supplier_prepaid")
  };
  return {
    asOfLabel: `${MONTH_NAMES[latest.month - 1]} ${latest.year}`,
    groups
  };
}

/* مقارنة المصروفات بالمبيعات: كل بند مصروف مجمّع على مدار السنة، نسبته من المبيعات ومن إجمالي المصروفات،
   ومقارنة آخر شهر مرفوع بمتوسط باقي الشهور لنفس البند (لو فيه أكتر من شهر) عشان نمسك أي قفزة غير طبيعية. */
function expenseVsSalesReport(periods, year, month) {
  let yearPeriods = (periods || []).filter(p => p.year === year).sort((a, b) => a.month - b.month);
  if (month) yearPeriods = yearPeriods.filter(p => p.month === month);
  if (!yearPeriods.length) return {
    rows: [],
    totalSales: 0,
    totalExpense: 0,
    overallRatio: 0,
    yearLabel: "",
    monthCount: 0
  };
  const perPeriod = yearPeriods.map(p => ({
    month: p.month,
    f: computeFigures(p.rows, 0)
  }));
  const totalSales = round2(perPeriod.reduce((s, pp) => s + pp.f.netSales, 0));
  const byName = {};
  perPeriod.forEach(pp => {
    pp.f.opexRows.forEach(r => {
      // بمفتاح الحساب مش بالاسم — مصروفين بنفس الاسم في فرعين كانوا بيندمجوا
      const k = r.code ? "c:" + r.code : "n:" + r.name;
      if (!byName[k]) byName[k] = {
        name: r.name,
        code: r.code,
        total: 0,
        perMonth: {}
      };
      byName[k].total += r.amount;
      byName[k].perMonth[pp.month] = (byName[k].perMonth[pp.month] || 0) + r.amount;
    });
  });
  const totalExpense = round2(Object.values(byName).reduce((s, v) => s + v.total, 0));
  const rows = Object.values(byName).map(v => {
    const name = v.name;
    const total = round2(v.total);
    const pctOfSales = totalSales > 0.004 ? total / totalSales : 0;
    const pctOfExpense = totalExpense > 0.004 ? total / totalExpense : 0;
    const months = Object.keys(v.perMonth).map(Number).sort((a, b) => a - b);
    let trendPct = null;
    if (months.length > 1) {
      const lastVal = v.perMonth[months[months.length - 1]];
      const priorMonths = months.slice(0, -1);
      const priorAvg = priorMonths.reduce((s, m) => s + v.perMonth[m], 0) / priorMonths.length;
      if (priorAvg > 0.004) trendPct = (lastVal - priorAvg) / priorAvg;
    }
    const notes = [];
    if (pctOfSales >= 0.08) notes.push("نسبة مرتفعة من المبيعات — يستحق المراجعة");else if (pctOfSales >= 0.04) notes.push("نسبة معتبرة من المبيعات");
    if (trendPct !== null && trendPct >= 0.3) notes.push(`زيادة ${(trendPct * 100).toFixed(0)}% عن متوسط الشهور السابقة لنفس البند`);
    if (pctOfExpense >= 0.2) notes.push("يمثّل تركّزًا كبيرًا في إجمالي المصروفات");
    const flagged = notes.length > 0;
    return {
      name,
      code: v.code,
      total,
      pctOfSales,
      pctOfExpense,
      trendPct,
      note: notes.join(" — ") || "لا توجد ملاحظة",
      flagged
    };
  }).sort((a, b) => b.pctOfSales - a.pctOfSales);
  const firstM = MONTH_NAMES[yearPeriods[0].month - 1];
  const lastM = MONTH_NAMES[yearPeriods[yearPeriods.length - 1].month - 1];
  return {
    rows,
    totalSales,
    totalExpense,
    overallRatio: totalSales > 0.004 ? totalExpense / totalSales : 0,
    yearLabel: yearPeriods.length > 1 ? `${firstM}–${lastM} ${year}` : `${lastM} ${year}`,
    monthCount: yearPeriods.length
  };
}

/* ملاحظات وتوصيات الأداء الشهري — دالة واحدة تُستخدم في الشاشة وفي تصدير الإكسيل معًا عشان يفضلوا متطابقين */
function monthlyPerformanceNotes(monthly, activeMonths, annual) {
  const bestSalesMonth = activeMonths.reduce((best, m) => !best || m.grossSales > best.grossSales ? m : best, null);
  const worstSalesMonth = activeMonths.reduce((worst, m) => !worst || m.grossSales < worst.grossSales ? m : worst, null);
  const bestProfitMonth = activeMonths.reduce((best, m) => !best || m.netProfit > best.netProfit ? m : best, null);
  const lossMonths = activeMonths.filter(m => m.netProfit < 0);
  const margins = activeMonths.map(m => m.netMargin);
  const maxMargin = margins.length ? Math.max(...margins) : 0;
  const minMargin = margins.length ? Math.min(...margins) : 0;
  const marginVolatility = maxMargin - minMargin;
  const salesTrendPct = activeMonths.length >= 2 && activeMonths[0].grossSales > 0.004 ? (activeMonths[activeMonths.length - 1].grossSales - activeMonths[0].grossSales) / activeMonths[0].grossSales : null;
  const opexRatios = activeMonths.map(m => m.opexRatio);
  const opexTrendUp = opexRatios.length >= 2 && opexRatios[opexRatios.length - 1] > opexRatios[0] + 0.02;
  const notes = [];
  if (salesTrendPct !== null) {
    notes.push({
      icon: salesTrendPct >= 0 ? "📈" : "📉",
      text: `اتجاه المبيعات: ${salesTrendPct >= 0 ? "تزايد" : "تراجع"} بنسبة ${Math.abs(salesTrendPct * 100).toFixed(1)}% بين ${activeMonths[0].name} و${activeMonths[activeMonths.length - 1].name}`
    });
  }
  if (bestSalesMonth && worstSalesMonth && activeMonths.length >= 2) {
    notes.push({
      icon: "Check",
      text: `أفضل شهر مبيعات: ${bestSalesMonth.name} (${fmt(bestSalesMonth.grossSales)} ج.م.) — وأضعف شهر: ${worstSalesMonth.name} (${fmt(worstSalesMonth.grossSales)} ج.م.)${bestProfitMonth ? `، وأعلى صافي ربح في ${bestProfitMonth.name}` : ""}`
    });
  }
  if (lossMonths.length > 0) {
    notes.push({
      icon: "AlertTriangle",
      text: `${lossMonths.length} ${lossMonths.length === 1 ? "شهر سجّل" : "شهور سجّلت"} خسارة: ${lossMonths.map(m => m.name).join("، ")}`
    });
  }
  if (marginVolatility > 0.1 && activeMonths.length >= 2) {
    notes.push({
      icon: "Compare",
      text: `تذبذب واضح في هامش الربح الصافي بين الشهور — من ${(minMargin * 100).toFixed(1)}% إلى ${(maxMargin * 100).toFixed(1)}%`
    });
  }
  if (opexTrendUp) {
    notes.push({
      icon: "Scale",
      text: "نسبة المصروفات التشغيلية من المبيعات في ازدياد بين أول شهر وآخر شهر"
    });
  }
  if (annual.returnsRatio > 0.03) {
    notes.push({
      icon: "RefreshCw",
      text: `نسبة مردودات المبيعات ${(annual.returnsRatio * 100).toFixed(1)}% — أعلى من الحد الآمن (3%)`
    });
  }
  if (!notes.length) notes.push({
    icon: "Check",
    text: "لا توجد ملاحظات لافتة على الأداء الشهري حتى الآن."
  });
  const recs = [];
  if (lossMonths.length > 0) recs.push(`دراسة أسباب الخسارة في ${lossMonths.map(m => m.name).join("، ")} لتفادي تكرارها`);
  if (opexTrendUp) recs.push("مراجعة أكبر بنود المصروفات التشغيلية لضبط نسبتها من المبيعات");
  if (annual.returnsRatio > 0.03) recs.push("دراسة أسباب ارتفاع مردودات المبيعات ووضع خطة لتقليلها");
  if (marginVolatility > 0.1 && activeMonths.length >= 2) recs.push("دراسة أسباب تذبذب هامش الربح الشهري (تسعير/تكلفة/موسمية) لتحقيق استقرار أكبر");
  if (salesTrendPct !== null && salesTrendPct < -0.1) recs.push("وضع خطة لتنشيط المبيعات نظرًا للتراجع الملحوظ بين أول وآخر شهر");
  if (!recs.length) recs.push("الأداء الشهري مستقر بشكل عام — يُنصح بالاستمرار على نفس النهج مع متابعة دورية للمصروفات والهامش");
  return {
    notes,
    recs
  };
}
function StatementCard({
  title,
  subtitle,
  companyName,
  children,
  wide,
  printId
}) {
  return /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 26,
      maxWidth: wide ? 900 : 640
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: printId,
    className: "print-area",
    style: {
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      marginBottom: 18,
      borderBottom: `2px solid ${INK}`,
      paddingBottom: 14
    }
  }, companyName && /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 16.0,
      fontWeight: 700,
      color: INK,
      marginBottom: 2
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    className: "stmt-title",
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 19.2,
      fontWeight: 700,
      color: INK
    }
  }, title), subtitle && /*#__PURE__*/React.createElement("div", {
    className: "stmt-sub",
    style: {
      fontSize: 12.5,
      color: "#5A6A80",
      marginTop: 4
    }
  }, subtitle)), children));
}
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.__loaded_scripts && window.__loaded_scripts[src]) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => {
      window.__loaded_scripts = window.__loaded_scripts || {};
      window.__loaded_scripts[src] = true;
      resolve();
    };
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

/* ---------------------------------- تصدير Excel ---------------------------------- */

function colorFor(kind) {
  // ألوان بصيغة ARGB لـ SheetJS
  // نفس ألوان الشاشة (BLUE / BLUE_SOFT / BLUE_TINT) عشان الإكسل يطلع بنفس الشكل
  return {
    header: "FF0C3C6B",
    // أزرق غامق — عنوان التقرير
    tableHead: "FF1560A8",
    // أزرق — صف عناوين الأعمدة
    section: "FFE9F0F8",
    // أزرق فاتح — عنوان القسم
    total: "FFDCE8F5",
    // أزرق أفتح — صف الإجمالي
    profit: "FF3C6E52",
    // أخضر
    gold: "FFB8892B",
    white: "FFFFFFFF"
  }[kind];
}
function styleCell(cell, opts) {
  cell.s = cell.s || {};
  if (opts.bg) cell.s.fill = {
    patternType: "solid",
    fgColor: {
      rgb: opts.bg
    }
  };
  cell.s.font = {
    name: "Arial",
    sz: opts.sz || 11,
    bold: !!opts.bold,
    color: {
      rgb: opts.color || "FF000000"
    }
  };
  cell.s.alignment = {
    horizontal: opts.align || "right",
    vertical: "center",
    wrapText: !!opts.wrap,
    readingOrder: 2
  };
  cell.s.border = {
    top: {
      style: "thin",
      color: {
        rgb: "FFDAD2BC"
      }
    },
    bottom: {
      style: "thin",
      color: {
        rgb: "FFDAD2BC"
      }
    },
    left: {
      style: "thin",
      color: {
        rgb: "FFDAD2BC"
      }
    },
    right: {
      style: "thin",
      color: {
        rgb: "FFDAD2BC"
      }
    }
  };
}

// يبني ورقة من صفوف [{cells:[{v,t,...}], type}]
function buildSheet(rowsSpec, colWidths) {
  const aoa = rowsSpec.map(r => r.cells.map(c => c && c.v !== undefined ? c.v : ""));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = (colWidths || []).map(w => ({
    wch: w
  }));
  ws["!merges"] = [];
  rowsSpec.forEach((r, ri) => {
    r.cells.forEach((c, ci) => {
      if (!c) return;
      const addr = XLSX.utils.encode_cell({
        r: ri,
        c: ci
      });
      if (!ws[addr]) ws[addr] = {
        t: c.t || "s",
        v: c.v
      };
      ws[addr].t = c.t || (typeof c.v === "number" ? "n" : "s");
      if (c.z) ws[addr].z = c.z;else if (c.t === "n" || typeof c.v === "number") ws[addr].z = "#,##0.00";
      styleCell(ws[addr], c.style || {});
    });
    if (r.merge) ws["!merges"].push(r.merge);
  });
  return ws;
}
function incomeSheetSpec(f, companyName, title, periodLabel, partners) {
  const ns = f.netSales || 1;
  const pctOf = v => v / ns;
  const rows = [];
  brandRows(rows, 4);
  const R = (m, v, p, opts) => rows.push({
    cells: [{
      v: "",
      style: {}
    }, {
      v: m,
      style: {
        align: "right",
        wrap: true,
        ...(opts && opts.labelStyle)
      }
    }, {
      v: v === "" ? "" : v,
      t: v === "" ? "s" : "n",
      style: {
        align: "left",
        ...(opts && opts.valStyle)
      }
    }, p === "" || p === undefined || p === null ? {
      v: "",
      t: "s",
      style: {
        align: "left"
      }
    } : {
      v: p,
      t: "n",
      style: {
        align: "left"
      },
      z: "0.00%"
    }]
  });
  // ترويسة
  rows.push({
    cells: [{
      v: companyName,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 14,
        align: "center"
      }
    }, {}, {}, {}],
    merge: {
      s: {
        r: 0,
        c: 0
      },
      e: {
        r: 0,
        c: 3
      }
    }
  });
  rows.push({
    cells: [{
      v: title + " — " + periodLabel,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        sz: 11,
        align: "center"
      }
    }, {}, {}, {}],
    merge: {
      s: {
        r: 1,
        c: 0
      },
      e: {
        r: 1,
        c: 3
      }
    }
  });
  rows.push({
    cells: [{
      v: "م",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "center"
      }
    }, {
      v: "البيان",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: "القيمة ج.م",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "نسبة",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }]
  });
  const SEC = t => rows.push({
    cells: [{
      v: "▐ " + t,
      style: {
        bg: colorFor("section"),
        bold: true
      }
    }, {}, {}, {}],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 3
      }
    }
  });
  const TOT = (t, v, green) => rows.push({
    cells: [{
      v: t,
      style: {
        bg: green ? colorFor("profit") : colorFor("total"),
        bold: true,
        color: green ? "FFFFFFFF" : "FF0C3C6B"
      }
    }, {
      v: "",
      style: {
        bg: green ? colorFor("profit") : colorFor("total")
      }
    }, {
      v,
      t: "n",
      style: {
        bg: green ? colorFor("profit") : colorFor("total"),
        bold: true,
        align: "left",
        color: green ? "FFFFFFFF" : "FF0C3C6B"
      }
    }, {
      v: pctOf(v),
      t: "n",
      style: {
        bg: green ? colorFor("profit") : colorFor("total"),
        align: "left",
        color: green ? "FFFFFFFF" : "FF0C3C6B"
      },
      z: "0.00%"
    }],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 1
      }
    }
  });
  SEC("الإيرادات");
  R("إجمالي المبيعات", f.grossSales, pctOf(f.grossSales));
  R("(−) مردودات المبيعات", -f.salesReturns, pctOf(-f.salesReturns));
  R("(−) خصومات مسموح بها", -f.salesDiscounts, pctOf(-f.salesDiscounts));
  TOT("صافي المبيعات", f.netSales);
  SEC("تكلفة البضاعة المباعة");
  if (f.cogsMethod === "direct") {
    R("تكلفة البضاعة المباعة (من حسابات الميزان مباشرة)", f.cogs, "");
  } else {
    R("مخزون بداية الفترة", f.openInv, "");
    R("(+) صافي المشتريات", f.purchases, "");
    R("(−) مخزون آخر المدة", -f.closingInventory, "");
  }
  TOT("إجمالي تكلفة البضاعة المباعة", f.cogs);
  TOT("إجمالي الربح", f.grossProfit, true);
  SEC("المصروفات التشغيلية");
  f.opexRows.forEach(r => R(r.name, r.amount, pctOf(r.amount)));
  TOT("إجمالي المصروفات", f.opex);
  TOT("صافي الربح التشغيلي", f.operatingProfit, true);
  if (f.otherIncomeRows.length) {
    SEC("الإيرادات الأخرى");
    f.otherIncomeRows.forEach(r => R(r.name, r.amount, ""));
    TOT("إجمالي الإيرادات الأخرى", f.otherIncome);
  }
  if (f.otherExpense > 0) R("(−) مصروفات أخرى", -f.otherExpense, "");
  if (f.tax > 0) R("(−) مصاريف الضرائب", -f.tax, "");
  TOT("صافي الربح النهائي", f.netProfit, true);
  if (partners && partners.length) {
    SEC("توزيع الأرباح على الشركاء");
    partners.forEach(p => R(`${p.name} (${(p.pct * 100).toFixed(2)}%)`, f.netProfit * p.pct, ""));
  }
  brandFooter(rows, 4);
  return buildSheet(rows, [4, 40, 16, 10]);
}
function balanceSheetSpec(f, companyName, periodLabel) {
  const bg = f.balanceGroups;
  const rows = [];
  brandRows(rows, 3);
  rows.push({
    cells: [{
      v: companyName,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 14,
        align: "center"
      }
    }, {}, {}],
    merge: {
      s: {
        r: 0,
        c: 0
      },
      e: {
        r: 0,
        c: 2
      }
    }
  });
  rows.push({
    cells: [{
      v: "قائمة المركز المالي — " + periodLabel,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        align: "center"
      }
    }, {}, {}],
    merge: {
      s: {
        r: 1,
        c: 0
      },
      e: {
        r: 1,
        c: 2
      }
    }
  });
  rows.push({
    cells: [{
      v: "م",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "center"
      }
    }, {
      v: "البيان",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: "القيمة ج.م",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }]
  });
  const SEC = t => rows.push({
    cells: [{
      v: "▐ " + t,
      style: {
        bg: colorFor("gold"),
        bold: true,
        color: "FFFFFFFF"
      }
    }, {}, {}],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 2
      }
    }
  });
  const SUB = t => rows.push({
    cells: [{
      v: t,
      style: {
        bg: colorFor("section"),
        bold: true
      }
    }, {}, {}],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 2
      }
    }
  });
  const R = (i, m, v) => rows.push({
    cells: [{
      v: i,
      style: {
        align: "center",
        color: "FF8A8271"
      }
    }, {
      v: m,
      style: {
        wrap: true
      }
    }, {
      v,
      t: "n",
      style: {
        align: "left"
      }
    }]
  });
  const TOT = (t, v, dark) => rows.push({
    cells: [{
      v: t,
      style: {
        bg: dark ? colorFor("header") : colorFor("total"),
        bold: true,
        color: dark ? "FFFFFFFF" : "FF0C3C6B"
      }
    }, {
      v: "",
      style: {
        bg: dark ? colorFor("header") : colorFor("total")
      }
    }, {
      v,
      t: "n",
      style: {
        bg: dark ? colorFor("header") : colorFor("total"),
        bold: true,
        align: "left",
        color: dark ? "FFFFFFFF" : "FF0C3C6B"
      }
    }],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 1
      }
    }
  });
  const grp = g => {
    SUB(g.title);
    g.rows.forEach((r, i) => R(i + 1, r.name, r.amount));
  };
  SEC("الأصول الثابتة");
  if (bg.noncurrent.rows.length) grp(bg.noncurrent);
  TOT("إجمالي الأصول الثابتة", f.nonCurrentAssets);
  SEC("الأصول المتداولة");
  [bg.treasury, bg.custody, bg.banks, bg.inventory, bg.advances, bg.receivables, bg.supplierPrepaid, bg.deposits, bg.otherDebtors].forEach(g => {
    if (g.rows.length) grp(g);
  });
  TOT("إجمالي الأصول المتداولة", f.currentAssets);
  TOT("إجمالي الأصول", f.totalAssets, true);
  SEC("الخصوم وحقوق الملكية");
  [bg.suppliersPayable, bg.customerPrepaidLiab, bg.otherCreditors].forEach(g => {
    if (g.rows.length) grp(g);
  });
  if (f.liabilityNoncurrentRows.length) {
    SUB("الخصوم غير المتداولة");
    f.liabilityNoncurrentRows.forEach((r, i) => R(i + 1, r.name, r.amount));
  }
  TOT("إجمالي الخصوم", f.totalLiab);
  const eqRows = f.equityAccountRows || [];
  const capitalRows = eqRows.filter(r => equityBucketOf(r) === "capital");
  const retainedRows = eqRows.filter(r => equityBucketOf(r) === "retained");
  const drawingRows = eqRows.filter(r => equityBucketOf(r) === "partners");
  const sumA = a => a.reduce((s, r) => s + r.amount, 0);
  const bdiff = f.balanceDiff || 0;
  const settle = Math.abs(bdiff) <= 100 ? bdiff : 0;
  SUB("أولاً: رأس المال");
  capitalRows.forEach((r, i) => R(i + 1, r.name, r.amount));
  TOT("إجمالي رأس المال", sumA(capitalRows));
  SUB("ثانياً: جاري الشركاء");
  if (drawingRows.length) drawingRows.forEach((r, i) => R(i + 1, r.name, r.amount));else R(1, "جاري الشركاء", 0);
  TOT("إجمالي جاري الشركاء", sumA(drawingRows));
  SUB("ثالثاً: أرباح محتجزة سنوات سابقة");
  if (retainedRows.length) retainedRows.forEach((r, i) => R(i + 1, r.name, r.amount));
  if (f.priorYearsRetained) R(retainedRows.length + 1, "أرباح محتجزة (مُرحّلة تلقائيًا من إقفال سنوات سابقة)", f.priorYearsRetained);
  if (!retainedRows.length && !f.priorYearsRetained) R(1, "أرباح محتجزة من سنوات سابقة", 0);
  TOT("إجمالي الأرباح المحتجزة", sumA(retainedRows) + (f.priorYearsRetained || 0));
  R("", "رابعاً: أرباح الفترة الجارية" + (f.profitClosed ? " (مُقفّلة على جاري الشركاء)" : ""), f.profitClosed ? 0 : f.netProfit);
  const capTotal = sumA(capitalRows);
  if (capTotal > 0 && !f.profitClosed) capitalRows.forEach((p, i) => R(i + 1, `— ${p.name} (${(p.amount / capTotal * 100).toFixed(2)}%)`, f.netProfit * (p.amount / capTotal)));
  if (Math.abs(settle) >= 0.01) R("", "تسوية أرصدة افتتاحية مُرحّلة من النظام", settle);
  TOT("إجمالي حقوق الملكية", f.totalEquity + settle);
  TOT("إجمالي الخصوم وحقوق الملكية", f.totalLiab + f.totalEquity + settle, true);
  if (Math.abs(bdiff) > 100) {
    rows.push({
      cells: [{
        v: `⚠ فرق الميزانية ${bdiff.toFixed(2)} — أكبر من حد التسوية (100 ج.م). راجع تصنيف الحسابات.`,
        style: {
          bg: "FFFAECEB",
          color: "FF9C3B34",
          bold: true,
          wrap: true
        }
      }, {}, {}],
      merge: {
        s: {
          r: rows.length,
          c: 0
        },
        e: {
          r: rows.length,
          c: 2
        }
      }
    });
  }
  brandFooter(rows, 3);
  return buildSheet(rows, [5, 42, 16]);
}
function debtorsSheetSpec(periods, year, companyName, topN) {
  const {
    rows: data,
    asOfLabel,
    totalDebtAll,
    totals
  } = topDebtorsReport(periods, year, topN);
  const rows = [];
  brandRows(rows, 5);
  rows.push({
    cells: [{
      v: companyName,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 14,
        align: "center"
      }
    }, {}, {}, {}, {}],
    merge: {
      s: {
        r: 0,
        c: 0
      },
      e: {
        r: 0,
        c: 4
      }
    }
  });
  rows.push({
    cells: [{
      v: `أكبر العملاء مديونية — كما في نهاية ${asOfLabel} — إجمالي مديونية كل العملاء ${fmt(totalDebtAll)}`,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        align: "center",
        wrap: true
      }
    }, {}, {}, {}, {}],
    merge: {
      s: {
        r: 1,
        c: 0
      },
      e: {
        r: 1,
        c: 4
      }
    }
  });
  rows.push({
    cells: [{
      v: "م",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "center"
      }
    }, {
      v: "العميل",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: "المديونية الحالية",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "% من إجمالي المديونية",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "ملاحظات",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }]
  });
  data.forEach((r, i) => {
    const pctColor = r.pctOfTotal >= 0.2 ? "FF9C3B34" : r.pctOfTotal >= 0.1 ? "FFB7791F" : "FF000000";
    rows.push({
      cells: [{
        v: i + 1,
        style: {
          align: "center",
          color: "FF8A8271"
        }
      }, {
        v: r.name,
        style: {
          wrap: true
        }
      }, {
        v: r.debt,
        t: "n",
        style: {
          align: "left",
          bold: true
        }
      }, {
        v: r.pctOfTotal,
        t: "n",
        style: {
          align: "left",
          bold: true,
          color: pctColor
        },
        z: "0.00%"
      }, {
        v: r.note,
        style: {
          wrap: true,
          sz: 9.5
        }
      }]
    });
  });
  if (!data.length) {
    rows.push({
      cells: [{
        v: "لا توجد فترات مرفوعة لهذه السنة، أو لا يوجد عملاء مدينون.",
        style: {
          align: "center",
          color: "FF8A8271"
        }
      }, {}, {}, {}, {}],
      merge: {
        s: {
          r: rows.length,
          c: 0
        },
        e: {
          r: rows.length,
          c: 4
        }
      }
    });
  } else if (totals) {
    rows.push({
      cells: [{
        v: "",
        style: {
          bg: colorFor("total")
        }
      }, {
        v: `إجمالي العملاء المعروضين (${data.length})`,
        style: {
          bg: colorFor("total"),
          bold: true
        }
      }, {
        v: totals.debt,
        t: "n",
        style: {
          bg: colorFor("total"),
          bold: true,
          align: "left"
        }
      }, {
        v: totals.pctOfTotal,
        t: "n",
        style: {
          bg: colorFor("total"),
          bold: true,
          align: "left"
        },
        z: "0.00%"
      }, {
        v: "من إجمالي مديونية كل العملاء",
        style: {
          bg: colorFor("total"),
          sz: 9.5
        }
      }]
    });
  }
  rows.push({
    cells: []
  });
  rows.push({
    cells: [{
      v: "«% من إجمالي المديونية» نسبة كل عميل من إجمالي مديونية كل العملاء (مش بس المعروضين). الأرقام أرصدة مستحقة كما في نهاية الفترة.",
      style: {
        wrap: true,
        color: "FF8A8271",
        sz: 9.5
      }
    }, {}, {}, {}, {}],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 4
      }
    }
  });
  brandFooter(rows, 5);
  return buildSheet(rows, [5, 40, 18, 16, 46]);
}
function compareSheetSpec(periods, companyName, keyA, keyB, topN) {
  const {
    rows: data,
    labelA,
    labelB,
    totalA,
    totalB,
    totals
  } = topDebtorsCompareReport(periods, keyA, keyB, topN);
  const rows = [];
  brandRows(rows, 7);
  rows.push({
    cells: [{
      v: companyName,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 14,
        align: "center"
      }
    }, {}, {}, {}, {}, {}, {}],
    merge: {
      s: {
        r: 0,
        c: 0
      },
      e: {
        r: 0,
        c: 6
      }
    }
  });
  rows.push({
    cells: [{
      v: `مقارنة أكبر العملاء مديونية — ${labelA} مقابل ${labelB} — إجمالي المديونية ${fmt(totalA)} ← ${fmt(totalB)}`,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        align: "center",
        wrap: true
      }
    }, {}, {}, {}, {}, {}, {}],
    merge: {
      s: {
        r: 1,
        c: 0
      },
      e: {
        r: 1,
        c: 6
      }
    }
  });
  rows.push({
    cells: [{
      v: "م",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "center"
      }
    }, {
      v: "العميل",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: `مديونية ${labelA}`,
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: `مديونية ${labelB}`,
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "الفرق",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "% التغيير",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "ملاحظات",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }]
  });
  data.forEach((r, i) => {
    const diffColor = r.diff < -0.004 ? "FF1E7145" : r.diff > 0.004 ? "FF9C3B34" : "FF000000";
    rows.push({
      cells: [{
        v: i + 1,
        style: {
          align: "center",
          color: "FF8A8271"
        }
      }, {
        v: r.name,
        style: {
          wrap: true
        }
      }, {
        v: r.debtA,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: r.debtB,
        t: "n",
        style: {
          align: "left",
          bold: true
        }
      }, {
        v: r.diff,
        t: "n",
        style: {
          align: "left",
          bold: true,
          color: diffColor
        }
      }, r.isNew ? {
        v: "جديد",
        style: {
          align: "left",
          color: diffColor
        }
      } : {
        v: r.pctChange,
        t: "n",
        style: {
          align: "left",
          color: diffColor
        },
        z: "+0.00%;-0.00%"
      }, {
        v: r.note,
        style: {
          wrap: true,
          sz: 9.5
        }
      }]
    });
  });
  if (!data.length) {
    rows.push({
      cells: [{
        v: "لا توجد بيانات كافية للمقارنة بين الفترتين المختارتين.",
        style: {
          align: "center",
          color: "FF8A8271"
        }
      }, {}, {}, {}, {}, {}, {}],
      merge: {
        s: {
          r: rows.length,
          c: 0
        },
        e: {
          r: rows.length,
          c: 6
        }
      }
    });
  } else if (totals) {
    rows.push({
      cells: [{
        v: "",
        style: {
          bg: colorFor("total")
        }
      }, {
        v: `إجمالي العملاء المعروضين (${data.length})`,
        style: {
          bg: colorFor("total"),
          bold: true
        }
      }, {
        v: totals.debtA,
        t: "n",
        style: {
          bg: colorFor("total"),
          bold: true,
          align: "left"
        }
      }, {
        v: totals.debtB,
        t: "n",
        style: {
          bg: colorFor("total"),
          bold: true,
          align: "left"
        }
      }, {
        v: totals.diff,
        t: "n",
        style: {
          bg: colorFor("total"),
          bold: true,
          align: "left",
          color: totals.diff < 0 ? "FF1E7145" : totals.diff > 0 ? "FF9C3B34" : "FF000000"
        }
      }, {
        v: "",
        style: {
          bg: colorFor("total")
        }
      }, {
        v: "الفرق سالب = تحصيل، موجب = زيادة مديونية",
        style: {
          bg: colorFor("total"),
          sz: 9.5
        }
      }]
    });
  }
  rows.push({
    cells: []
  });
  rows.push({
    cells: [{
      v: "الترتيب حسب مديونية الفترة الثانية (الأحدث). «جديد» يعني عميل لم تكن له مديونية معتبرة في الفترة الأولى.",
      style: {
        wrap: true,
        color: "FF8A8271",
        sz: 9.5
      }
    }, {}, {}, {}, {}, {}, {}],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 6
      }
    }
  });
  brandFooter(rows, 7);
  return buildSheet(rows, [5, 30, 15, 15, 13, 11, 34]);
}
function csSheetSpec(periods, year, companyName, which = "both") {
  const {
    asOfLabel,
    groups
  } = customersSuppliersReport(periods, year);
  const rows = [];
  brandRows(rows, 3);
  const titleLabel = which === "customers" ? "كشف أرصدة العملاء" : which === "suppliers" ? "كشف أرصدة الموردين" : "كشف أرصدة العملاء والموردين";
  rows.push({
    cells: [{
      v: companyName,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 14,
        align: "center"
      }
    }, {}, {}],
    merge: {
      s: {
        r: 0,
        c: 0
      },
      e: {
        r: 0,
        c: 2
      }
    }
  });
  rows.push({
    cells: [{
      v: `${titleLabel} — كما في نهاية ${asOfLabel}`,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        align: "center"
      }
    }, {}, {}],
    merge: {
      s: {
        r: 1,
        c: 0
      },
      e: {
        r: 1,
        c: 2
      }
    }
  });
  const allGroupDefs = groups ? [{
    key: "customers",
    title: "العملاء",
    totalAll: round2(groups.customerDebt.total - groups.customerPrepaid.total),
    items: [{
      title: "عملاء عليهم (مدينون لنا)",
      data: groups.customerDebt,
      color: "FF9C3B34"
    }, {
      title: "عملاء لهم (دفعوا مقدّمًا)",
      data: groups.customerPrepaid,
      color: "FF1E7145"
    }]
  }, {
    key: "suppliers",
    title: "الموردون",
    totalAll: round2(groups.supplierDebt.total - groups.supplierPrepaid.total),
    items: [{
      title: "موردون عليهم (نحن مديونون لهم)",
      data: groups.supplierDebt,
      color: "FF9C3B34"
    }, {
      title: "موردون لهم (دفعنا لهم مقدّمًا)",
      data: groups.supplierPrepaid,
      color: "FF1E7145"
    }]
  }] : [];
  const groupDefs = allGroupDefs.filter(g => which === "both" || g.key === which);
  if (!groups) {
    rows.push({
      cells: [{
        v: "لا توجد فترات مرفوعة لهذه السنة.",
        style: {
          align: "center",
          color: "FF8A8271"
        }
      }, {}, {}],
      merge: {
        s: {
          r: rows.length,
          c: 0
        },
        e: {
          r: rows.length,
          c: 2
        }
      }
    });
  }
  groupDefs.forEach(grp => {
    rows.push({
      cells: []
    });
    rows.push({
      cells: [{
        v: `${grp.title}  —  صافي الرصيد: ${fmt(Math.abs(grp.totalAll))} ${grp.totalAll >= 0 ? "(علينا)" : "(لنا)"}`,
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          sz: 12.5,
          align: "center"
        }
      }, {}, {}],
      merge: {
        s: {
          r: rows.length,
          c: 0
        },
        e: {
          r: rows.length,
          c: 2
        }
      }
    });
    grp.items.forEach(sec => {
      rows.push({
        cells: [{
          v: `${sec.title}  (${sec.data.rows.length} حساب)`,
          style: {
            bg: "FFB8892B",
            color: "FFFFFFFF",
            bold: true
          }
        }, {}, {}],
        merge: {
          s: {
            r: rows.length,
            c: 0
          },
          e: {
            r: rows.length,
            c: 2
          }
        }
      });
      if (!sec.data.rows.length) {
        rows.push({
          cells: [{
            v: "لا توجد حسابات في هذه المجموعة",
            style: {
              align: "center",
              color: "FF8A8271"
            }
          }, {}, {}],
          merge: {
            s: {
              r: rows.length,
              c: 0
            },
            e: {
              r: rows.length,
              c: 2
            }
          }
        });
      } else {
        sec.data.rows.forEach((r, i) => {
          rows.push({
            cells: [{
              v: i + 1,
              style: {
                align: "center",
                color: "FF8A8271"
              }
            }, {
              v: r.name,
              style: {
                wrap: true
              }
            }, {
              v: r.amount,
              t: "n",
              style: {
                align: "left"
              }
            }]
          });
        });
        rows.push({
          cells: [{
            v: "",
            style: {
              bg: colorFor("total")
            }
          }, {
            v: "الإجمالي",
            style: {
              bg: colorFor("total"),
              bold: true
            }
          }, {
            v: sec.data.total,
            t: "n",
            style: {
              bg: colorFor("total"),
              bold: true,
              align: "left",
              color: sec.color
            }
          }]
        });
      }
    });
  });
  brandFooter(rows, 3);
  return buildSheet(rows, [5, 46, 18]);
}
function expenseSheetSpec(periods, year, companyName) {
  const {
    rows: data,
    totalSales,
    totalExpense,
    overallRatio,
    yearLabel
  } = expenseVsSalesReport(periods, year);
  const rows = [];
  brandRows(rows, 7);
  rows.push({
    cells: [{
      v: companyName,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 14,
        align: "center"
      }
    }, {}, {}, {}, {}, {}, {}],
    merge: {
      s: {
        r: 0,
        c: 0
      },
      e: {
        r: 0,
        c: 6
      }
    }
  });
  rows.push({
    cells: [{
      v: `مقارنة المصروفات بالمبيعات — خلال ${yearLabel} — إجمالي المبيعات ${fmt(totalSales)} — إجمالي المصروفات ${fmt(totalExpense)} (${(overallRatio * 100).toFixed(1)}% من المبيعات)`,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        align: "center",
        wrap: true
      }
    }, {}, {}, {}, {}, {}, {}],
    merge: {
      s: {
        r: 1,
        c: 0
      },
      e: {
        r: 1,
        c: 6
      }
    }
  });
  rows.push({
    cells: [{
      v: "م",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "center"
      }
    }, {
      v: "بند المصروف",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: "الإجمالي",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "% من المبيعات",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "% من المصروفات",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "التغيّر عن المتوسط",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "ملاحظات",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }]
  });
  data.forEach((r, i) => {
    const pctColor = r.pctOfSales >= 0.08 ? "FF9C3B34" : r.pctOfSales >= 0.04 ? "FFB7791F" : "FF000000";
    rows.push({
      cells: [{
        v: i + 1,
        style: {
          align: "center",
          color: "FF8A8271"
        }
      }, {
        v: r.name,
        style: {
          wrap: true,
          bold: r.flagged,
          bg: r.flagged ? "FFFBEEEC" : undefined
        }
      }, {
        v: r.total,
        t: "n",
        style: {
          align: "left",
          bg: r.flagged ? "FFFBEEEC" : undefined
        }
      }, {
        v: r.pctOfSales,
        t: "n",
        style: {
          align: "left",
          bold: true,
          color: pctColor,
          bg: r.flagged ? "FFFBEEEC" : undefined
        },
        z: "0.00%"
      }, {
        v: r.pctOfExpense,
        t: "n",
        style: {
          align: "left",
          bg: r.flagged ? "FFFBEEEC" : undefined
        },
        z: "0.00%"
      }, r.trendPct === null ? {
        v: "—",
        style: {
          align: "left",
          color: "FF8A8271",
          bg: r.flagged ? "FFFBEEEC" : undefined
        }
      } : {
        v: r.trendPct,
        t: "n",
        style: {
          align: "left",
          bold: r.trendPct >= 0.3,
          color: r.trendPct >= 0.3 ? "FF9C3B34" : "FF000000",
          bg: r.flagged ? "FFFBEEEC" : undefined
        },
        z: "+0.00%;-0.00%"
      }, {
        v: r.note,
        style: {
          wrap: true,
          sz: 9.5,
          color: r.flagged ? "FF8A2E24" : "FF4A4536",
          bg: r.flagged ? "FFFBEEEC" : undefined
        }
      }]
    });
  });
  if (!data.length) {
    rows.push({
      cells: [{
        v: "لا توجد فترات مرفوعة لهذه السنة، أو لا توجد مصروفات مسجّلة.",
        style: {
          align: "center",
          color: "FF8A8271"
        }
      }, {}, {}, {}, {}, {}, {}],
      merge: {
        s: {
          r: rows.length,
          c: 0
        },
        e: {
          r: rows.length,
          c: 6
        }
      }
    });
  }
  rows.push({
    cells: []
  });
  rows.push({
    cells: [{
      v: "«% من المبيعات» نسبة إجمالي البند من إجمالي المبيعات لنفس الفترة. «التغيّر عن المتوسط» يقارن آخر شهر مرفوع بمتوسط باقي شهور نفس البند. البنود المظلَّلة تستحق المراجعة.",
      style: {
        wrap: true,
        color: "FF8A8271",
        sz: 9.5
      }
    }, {}, {}, {}, {}, {}, {}],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 6
      }
    }
  });
  brandFooter(rows, 7);
  return buildSheet(rows, [5, 30, 15, 13, 13, 13, 42]);
}
function branchSheetSpec(periods, year, companyName, branchSettings) {
  const map = branchSettings && branchSettings.map || {};
  const split = branchSettings && branchSettings.split || {};
  const {
    branches,
    unallocated,
    yearLabel
  } = branchIncomeReport(periods, year, map, split);
  const rows = [];
  brandRows(rows, 9);
  rows.push({
    cells: [{
      v: companyName,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 14,
        align: "center"
      }
    }, {}, {}, {}, {}, {}, {}, {}, {}],
    merge: {
      s: {
        r: 0,
        c: 0
      },
      e: {
        r: 0,
        c: 8
      }
    }
  });
  rows.push({
    cells: [{
      v: `قائمة الدخل حسب الفرع / المخزن — خلال ${yearLabel} — مصروفات غير موزّعة ${fmt(unallocated)}`,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        align: "center",
        wrap: true
      }
    }, {}, {}, {}, {}, {}, {}, {}, {}],
    merge: {
      s: {
        r: 1,
        c: 0
      },
      e: {
        r: 1,
        c: 8
      }
    }
  });
  const hdr = ["الفرع", "صافي المبيعات", "تكلفة المبيعات", "مجمل الربح", "الهامش", "مصروفات مباشرة", "مصروفات موزّعة", "صافي الربح", "هامش صافي"];
  rows.push({
    cells: hdr.map(h => ({
      v: h,
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "center",
        sz: 10,
        wrap: true
      }
    }))
  });
  branches.forEach(b => {
    rows.push({
      cells: [{
        v: b.name,
        style: {
          bold: true,
          wrap: true
        }
      }, {
        v: b.netSales,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: b.cogs,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: b.grossProfit,
        t: "n",
        style: {
          align: "left",
          bold: true
        }
      }, {
        v: b.grossMargin,
        t: "n",
        style: {
          align: "center",
          color: b.grossMargin < 0.03 ? "FF9C3B34" : "FF000000"
        },
        z: "0.00%"
      }, {
        v: b.directOpex,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: b.allocOpex,
        t: "n",
        style: {
          align: "left",
          color: "FF8A8271"
        }
      }, {
        v: b.netProfit,
        t: "n",
        style: {
          align: "left",
          bold: true,
          bg: b.netProfit >= 0 ? "FFDDEEDD" : "FFF6DDDD"
        }
      }, {
        v: b.netMargin,
        t: "n",
        style: {
          align: "center"
        },
        z: "0.00%"
      }]
    });
  });
  if (!branches.length) {
    rows.push({
      cells: [{
        v: "لا توجد حسابات مرتبطة بفروع في هذه السنة.",
        style: {
          align: "center",
          color: "FF8A8271"
        }
      }, {}, {}, {}, {}, {}, {}, {}, {}],
      merge: {
        s: {
          r: rows.length,
          c: 0
        },
        e: {
          r: rows.length,
          c: 8
        }
      }
    });
  } else {
    const T = k => branches.reduce((s, b) => s + b[k], 0);
    rows.push({
      cells: [{
        v: "الإجمالي",
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true
        }
      }, {
        v: T("netSales"),
        t: "n",
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          align: "left"
        }
      }, {
        v: T("cogs"),
        t: "n",
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          align: "left"
        }
      }, {
        v: T("grossProfit"),
        t: "n",
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          align: "left"
        }
      }, {
        v: "",
        style: {
          bg: colorFor("header")
        }
      }, {
        v: T("directOpex"),
        t: "n",
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          align: "left"
        }
      }, {
        v: T("allocOpex"),
        t: "n",
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          align: "left"
        }
      }, {
        v: T("netProfit"),
        t: "n",
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          align: "left"
        }
      }, {
        v: "",
        style: {
          bg: colorFor("header")
        }
      }]
    });
  }
  rows.push({
    cells: []
  });
  rows.push({
    cells: [{
      v: "الفرع بيتحدد من اسم الحساب (بعد كلمة «مخزن/مخازن/فرع»). الحسابات غير المرتبطة بفرع مش داخلة هنا، فالإجمالي أقل من قائمة الدخل الكلية.",
      style: {
        wrap: true,
        color: "FF8A8271",
        sz: 9.5
      }
    }, {}, {}, {}, {}, {}, {}, {}, {}],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 8
      }
    }
  });
  brandFooter(rows, 9);
  return buildSheet(rows, [18, 15, 15, 15, 10, 14, 14, 15, 10]);
}
function homeSheetSpec(company, periods, year, annual, latest, zakatDue) {
  const rows = [];
  brandRows(rows, 9);
  const yearPeriods = periods.filter(p => p.year === year).sort((a, b) => a.month - b.month);
  const HDR = (t, span) => rows.push({
    cells: [{
      v: t,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 13,
        align: "center"
      }
    }].concat(new Array(span - 1).fill({})),
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: span - 1
      }
    }
  });
  HDR(`${company.name} — الأداء الشهري ${year}`, 9);
  HDR(`الفترة: ${yearPeriods.length} ${yearPeriods.length === 1 ? "شهر فعلي" : "أشهر فعلية"}`, 9);
  rows.push({
    cells: []
  });
  // جدول الأداء الشهري
  HDR("الأداء الشهري — Monthly Performance", 9);
  const cols = ["الشهر", "المبيعات", "صافي المبيعات", "إجمالي الربح", "هامش الإجمالي", "المصروفات", "ربح التشغيل", "صافي الربح", "هامش الصافي"];
  rows.push({
    cells: cols.map(c => ({
      v: c,
      style: {
        bg: colorFor("gold"),
        color: "FFFFFFFF",
        bold: true,
        align: "center",
        sz: 10,
        wrap: true
      }
    }))
  });
  let tot = {
    gs: 0,
    ns: 0,
    gp: 0,
    ox: 0,
    op: 0,
    np: 0
  };
  const monthly = MONTH_NAMES.map((mn, idx) => {
    const p = yearPeriods.find(x => x.month === idx + 1);
    if (!p) {
      rows.push({
        cells: [{
          v: mn,
          style: {
            align: "right",
            color: "FFAAAAAA"
          }
        }]
      });
      return {
        name: mn,
        empty: true
      };
    }
    const pf = periodFigures(periods, p, 0, company.cogsMethod);
    tot.gs += pf.grossSales;
    tot.ns += pf.netSales;
    tot.gp += pf.grossProfit;
    tot.ox += pf.opex;
    tot.op += pf.operatingProfit;
    tot.np += pf.netProfit;
    rows.push({
      cells: [{
        v: mn,
        style: {
          bold: true
        }
      }, {
        v: pf.grossSales,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: pf.netSales,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: pf.grossProfit,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: pf.grossMargin,
        t: "n",
        style: {
          align: "center"
        },
        z: "0.00%"
      }, {
        v: pf.opex,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: pf.operatingProfit,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: pf.netProfit,
        t: "n",
        style: {
          bg: pf.netProfit >= 0 ? "FFDDEEDD" : "FFF6DDDD",
          align: "left",
          bold: true
        }
      }, {
        v: pf.netMargin,
        t: "n",
        style: {
          align: "center"
        },
        z: "0.00%"
      }]
    });
    return {
      name: mn,
      empty: false,
      ...pf
    };
  });
  rows.push({
    cells: [{
      v: "الإجمالي",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: tot.gs,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: tot.ns,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: tot.gp,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: tot.ns ? tot.gp / tot.ns : 0,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "center"
      },
      z: "0.00%"
    }, {
      v: tot.ox,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: tot.op,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: tot.np,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: tot.ns ? tot.np / tot.ns : 0,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "center"
      },
      z: "0.00%"
    }]
  });
  rows.push({
    cells: []
  });
  if (annual) {
    const activeMonths = monthly.filter(m => !m.empty);
    const {
      notes,
      recs
    } = monthlyPerformanceNotes(monthly, activeMonths, annual);
    HDR("ملاحظات على الأداء الشهري", 9);
    notes.forEach(n => {
      rows.push({
        cells: [{
          v: `${n.icon}  ${n.text}`,
          style: {
            wrap: true
          }
        }].concat(new Array(8).fill({})),
        merge: {
          s: {
            r: rows.length,
            c: 0
          },
          e: {
            r: rows.length,
            c: 8
          }
        }
      });
    });
    rows.push({
      cells: []
    });
    HDR("التوصيات", 9);
    recs.forEach(r => {
      rows.push({
        cells: [{
          v: `💡  ${r}`,
          style: {
            wrap: true
          }
        }].concat(new Array(8).fill({})),
        merge: {
          s: {
            r: rows.length,
            c: 0
          },
          e: {
            r: rows.length,
            c: 8
          }
        }
      });
    });
  }
  brandFooter(rows, 9);
  return buildSheet(rows, [22, 16, 16, 16, 12, 14, 16, 16, 12]);
}
function zakatSheetSpec(zakatData, companyName) {
  if (!zakatData || !zakatData.rows || !zakatData.items) return null;
  // نفس دالة الشاشة والمستند المطبوع: مصدر واحد للحقيقة (النصاب، الحول، التقريب لكل شريك)
  const zk = computeZakatDetail(zakatData);
  const assetItems = zakatData.items.filter(i => i.group === "asset");
  const liabilityItems = zakatData.items.filter(i => i.group === "liability");
  const {
    totalAssets,
    totalLiab,
    base: zakatBase,
    days,
    rate,
    nisab,
    karat
  } = zk;
  const goldPrice = zakatData.goldPrice ?? 0;
  const perPartner = !!zk.perPartnerNisab;
  const rows = [];
  brandRows(rows, 3);
  const HDR = t => rows.push({
    cells: [{
      v: t,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 13,
        align: "center"
      }
    }, {}, {}],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 2
      }
    }
  });
  const SEC = t => rows.push({
    cells: [{
      v: t,
      style: {
        bg: colorFor("gold"),
        color: "FFFFFFFF",
        bold: true
      }
    }, {}, {}],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 2
      }
    }
  });
  const R = (i, l, v, note) => rows.push({
    cells: [{
      v: i,
      style: {
        align: "center",
        color: "FF8A8271"
      }
    }, {
      v: l,
      style: {
        wrap: true
      }
    }, {
      v,
      t: typeof v === "number" ? "n" : "s",
      style: {
        align: "left",
        bold: false
      }
    }]
  });
  const TOT = (l, v, green) => rows.push({
    cells: [{
      v: l,
      style: {
        bg: green ? colorFor("profit") : colorFor("total"),
        bold: true,
        color: green ? "FFFFFFFF" : "FF0C3C6B"
      }
    }, {
      v: "",
      style: {
        bg: green ? colorFor("profit") : colorFor("total")
      }
    }, {
      v,
      t: "n",
      style: {
        bg: green ? colorFor("profit") : colorFor("total"),
        bold: true,
        align: "left",
        color: green ? "FFFFFFFF" : "FF0C3C6B"
      }
    }],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 1
      }
    }
  });
  HDR(`${companyName} — حساب زكاة المال`);
  HDR(`الحول: من ${zakatData.hawlStart || "—"} إلى ${zakatData.hawlEnd || "—"} (${days} يوم)`);
  rows.push({
    cells: [{
      v: `سعر جرام الذهب عيار ${karat}`,
      style: {
        bold: true
      }
    }, {
      v: "",
      style: {}
    }, {
      v: goldPrice,
      t: "n",
      style: {
        align: "left",
        bold: true
      }
    }],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 1
      }
    }
  });
  rows.push({
    cells: [{
      v: `النصاب الشرعي (85 جرام ذهب عيار ${karat})`,
      style: {
        bold: true,
        bg: colorFor("total")
      }
    }, {
      v: "",
      style: {
        bg: colorFor("total")
      }
    }, {
      v: nisab,
      t: "n",
      style: {
        align: "left",
        bold: true,
        bg: colorFor("total")
      }
    }],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 1
      }
    }
  });
  rows.push({
    cells: []
  });
  SEC("أ ▎ الأصول الزكوية");
  assetItems.forEach((it, i) => R(i + 1, it.label, it.amount));
  TOT("إجمالي الأصول الزكوية", totalAssets);
  SEC("ب ▎ الخصوم واجبة الخصم");
  liabilityItems.forEach((it, i) => R(i + 1, it.label, it.amount));
  TOT("إجمالي الخصوم واجبة الخصم", totalLiab);
  SEC("ج ▎ وعاء الزكاة");
  TOT("وعاء الزكاة الصافي (الأصول − الخصوم)", zakatBase);
  rows.push({
    cells: [{
      v: "هل بلغ الوعاء النصاب؟",
      style: {
        bold: true
      }
    }, {
      v: "",
      style: {}
    }, {
      v: nisab > 0 ? zakatBase >= nisab ? "نعم ✔" : "لا ✘" : "لم يُحدد سعر الذهب",
      style: {
        align: "left",
        bold: true
      }
    }],
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: 1
      }
    }
  });
  rows.push({
    cells: []
  });
  SEC(perPartner ? "د ▎ زكاة كل شريك منفردة — النصاب يُقاس على صافي نصيب كل شريك (دار الإفتاء المصرية)" : "د ▎ زكاة كل شريك — النصاب يُقاس على وعاء الشركة كله (باتفاق الشركاء)");
  rows.push({
    cells: [{
      v: "الشريك",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: "حصته من الوعاء",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: `الزكاة المستحقة (${rate}%)`,
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }]
  });
  const totalDue = zk.totalDue;
  zk.partners.forEach(p => {
    rows.push({
      cells: [{
        v: `${p.name} (${(p.pct * 100).toFixed(2)}%)`,
        style: {
          wrap: true
        }
      }, {
        v: p.share,
        t: "n",
        style: {
          align: "left"
        }
      }, p.meets ? {
        v: p.due,
        t: "n",
        style: {
          align: "left",
          bold: true,
          bg: "FFDDEEDD"
        }
      } : {
        v: nisab > 0 ? "لم يبلغ النصاب" : "بانتظار سعر الذهب",
        t: "s",
        style: {
          align: "left",
          color: "FF9C3B34"
        }
      }]
    });
  });
  TOT("إجمالي الزكاة المستحقة", totalDue, true);
  brandFooter(rows, 3);
  return buildSheet(rows, [34, 20, 20]);
}
function brandRows(rows, span) {
  // ترويسة العلامة التجارية أعلى كل ورقة (Excel لا يدعم صورة خلفية داخل الملف)
  rows.push({
    cells: [{
      v: "◆ SELIM FINANCE",
      style: {
        bg: colorFor("header"),
        color: "FFB8892B",
        bold: true,
        sz: 14,
        align: "center"
      }
    }].concat(new Array(Math.max(span - 1, 0)).fill({})),
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: span - 1
      }
    }
  });
}
function brandFooter(rows, span) {
  rows.push({
    cells: []
  });
  rows.push({
    cells: [{
      v: "أُصدر بواسطة SELIM FINANCE — نظام القوائم المالية والزكاة",
      style: {
        color: "FF8A8271",
        sz: 9,
        align: "center"
      }
    }].concat(new Array(Math.max(span - 1, 0)).fill({})),
    merge: {
      s: {
        r: rows.length,
        c: 0
      },
      e: {
        r: rows.length,
        c: span - 1
      }
    }
  });
}
function trialSheetSpec(rows, companyName, periodLabel) {
  const out = [];
  brandRows(out, 5);
  out.push({
    cells: [{
      v: `${companyName} — ميزان المراجعة (${periodLabel})`,
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        sz: 13,
        align: "center"
      }
    }, {}, {}, {}, {}],
    merge: {
      s: {
        r: out.length,
        c: 0
      },
      e: {
        r: out.length,
        c: 4
      }
    }
  });
  out.push({
    cells: [{
      v: "الكود",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: "اسم الحساب",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: "التصنيف",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: "مدين",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: "دائن",
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }]
  });
  const catLabel = v => {
    const o = ALL_CATS.find(x => x.v === v);
    return o ? o.label : v || "—";
  };
  const list = (rows || []).filter(r => (r.debit || 0) !== 0 || (r.credit || 0) !== 0).sort((a, b) => String(a.code || "").localeCompare(String(b.code || ""), undefined, {
    numeric: true
  }));
  let td = 0,
    tc = 0;
  list.forEach(r => {
    td += r.debit || 0;
    tc += r.credit || 0;
    out.push({
      cells: [{
        v: r.code || "",
        style: {
          color: "FF8A8271"
        }
      }, {
        v: r.name,
        style: {
          wrap: true
        }
      }, {
        v: catLabel(r.category),
        style: {
          color: "FF6B6455"
        }
      }, {
        v: r.debit || 0,
        t: "n",
        style: {
          align: "left"
        }
      }, {
        v: r.credit || 0,
        t: "n",
        style: {
          align: "left"
        }
      }]
    });
  });
  out.push({
    cells: [{
      v: "الإجمالي",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true
      }
    }, {
      v: "",
      style: {
        bg: colorFor("header")
      }
    }, {
      v: "",
      style: {
        bg: colorFor("header")
      }
    }, {
      v: td,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }, {
      v: tc,
      t: "n",
      style: {
        bg: colorFor("header"),
        color: "FFFFFFFF",
        bold: true,
        align: "left"
      }
    }]
  });
  brandFooter(out, 5);
  return buildSheet(out, [12, 40, 18, 16, 16]);
}
function exportWorkbook({
  company,
  periods,
  companyName,
  monthlyList,
  annual,
  periodLabel,
  balanceF,
  balanceLabel,
  latest,
  year,
  zakatDue,
  zakatData,
  partners,
  partnersReport,
  fixedAssets,
  profitDist,
  topDebtorsN,
  compareKeyA,
  compareKeyB,
  branchSettings,
  which
}) {
  const wb = XLSX.utils.book_new();
  const clip = s => s.substring(0, 28).replace(/[\\/?*\[\]:]/g, "");
  if (which.includes("home")) {
    XLSX.utils.book_append_sheet(wb, homeSheetSpec(company, periods, year, annual, latest, zakatDue), clip("الصفحة الرئيسية"));
  }
  if (which.includes("income_monthly") && monthlyList && monthlyList.length) {
    monthlyList.forEach(m => {
      XLSX.utils.book_append_sheet(wb, incomeSheetSpec(m.f, companyName, "قائمة الدخل الشهرية", m.label, null), clip("دخل " + m.label));
    });
  }
  if (which.includes("income_annual") && annual) {
    XLSX.utils.book_append_sheet(wb, incomeSheetSpec(annual, companyName, "قائمة الدخل السنوية", periodLabel, partners), clip("الدخل السنوي"));
  }
  if (which.includes("balance") && balanceF) {
    XLSX.utils.book_append_sheet(wb, balanceSheetSpec(balanceF, companyName, balanceLabel), clip("المركز المالي"));
  }
  if (which.includes("debtors_top")) {
    XLSX.utils.book_append_sheet(wb, debtorsSheetSpec(periods, year, companyName, topDebtorsN || 10), clip("أكبر العملاء مديونية"));
  }
  if (which.includes("debtors_compare")) {
    XLSX.utils.book_append_sheet(wb, compareSheetSpec(periods, companyName, compareKeyA || null, compareKeyB || null, topDebtorsN || 10), clip("مقارنة مديونية العملاء"));
  }
  if (which.includes("customers_suppliers")) {
    XLSX.utils.book_append_sheet(wb, csSheetSpec(periods, year, companyName, "both"), clip("كشف العملاء والموردين"));
  }
  if (which.includes("cs_customers_only")) {
    XLSX.utils.book_append_sheet(wb, csSheetSpec(periods, year, companyName, "customers"), clip("كشف العملاء"));
  }
  if (which.includes("cs_suppliers_only")) {
    XLSX.utils.book_append_sheet(wb, csSheetSpec(periods, year, companyName, "suppliers"), clip("كشف الموردين"));
  }
  if (which.includes("expense_review")) {
    XLSX.utils.book_append_sheet(wb, expenseSheetSpec(periods, year, companyName), clip("مقارنة المصروفات بالمبيعات"));
  }
  if (which.includes("branch_income")) {
    XLSX.utils.book_append_sheet(wb, branchSheetSpec(periods, year, companyName, branchSettings), clip("الدخل حسب الفرع"));
  }
  if (which.includes("trial") && monthlyList && monthlyList.length) {
    monthlyList.forEach(m => {
      if (m.rows) XLSX.utils.book_append_sheet(wb, trialSheetSpec(m.rows, companyName, m.label), clip("ميزان " + m.label));
    });
  }
  if (which.includes("profit_dist") && profitDist && profitDist.totals) {
    const H = v => ({
      v,
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "center",
        wrap: true
      }
    });
    const N = (v, o) => ({
      v,
      t: "n",
      style: {
        align: "left",
        ...(o || {})
      }
    });
    const rows = [{
      cells: [{
        v: `${companyName} — قائمة توزيع الأرباح ${year}`,
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          sz: 13,
          align: "center"
        }
      }, {}, {}, {}, {}, {}],
      merge: {
        s: {
          r: 0,
          c: 0
        },
        e: {
          r: 0,
          c: 5
        }
      }
    }, {
      cells: [{
        v: "صافي ربح السنة القابل للتوزيع",
        style: {
          bold: true
        }
      }, {}, {}, N(profitDist.netProfit, {
        bold: true
      }), {}, {}]
    }, {
      /* 9.12: قائمة توزيع الأرباح من غير عمود الزكاة (الزكاة ليها شيت لوحدها) */
      cells: ["الشريك", "رأس المال", "النسبة", "نصيبه من الربح", "جاري الشريك", "الإجمالي"].map(H)
    }];
    profitDist.partners.forEach(p => rows.push({
      cells: [{
        v: p.name,
        style: {
          align: "right"
        }
      }, N(p.capital), {
        v: p.pct,
        t: "n",
        z: "0.00%",
        style: {
          align: "left"
        }
      }, N(p.profitShare, {
        bold: true,
        color: "FF1E7B4A"
      }), N(p.currentBal), N(p.net, {
        bold: true
      })]
    }));
    const T = {
      bg: colorFor("total"),
      bold: true
    };
    const t = profitDist.totals;
    rows.push({
      cells: [{
        v: "الإجمالي",
        style: T
      }, N(t.capital, T), {
        v: 1,
        t: "n",
        z: "0.00%",
        style: {
          ...T,
          align: "left"
        }
      }, N(t.profitShare, T), N(t.currentBal, T), N(t.net, T)]
    });
    XLSX.utils.book_append_sheet(wb, buildSheet(rows, [28, 16, 10, 18, 16, 18]), clip("توزيع الأرباح"));
  }
  if (which.includes("fixed_assets") && fixedAssets && !fixedAssets.empty) {
    const H = v => ({
      v,
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "center",
        wrap: true
      }
    });
    const N = (v, o) => ({
      v,
      t: "n",
      style: {
        align: "left",
        ...(o || {})
      }
    });
    const rows = [{
      cells: [{
        v: `${companyName} — الأصول الثابتة وحركتها ${year}`,
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          sz: 13,
          align: "center"
        }
      }, {}, {}, {}, {}, {}],
      merge: {
        s: {
          r: 0,
          c: 0
        },
        e: {
          r: 0,
          c: 5
        }
      }
    }, {
      cells: ["البيان", "رصيد أول المدة", "إضافات", "الإهلاكات والاستبعادات", "فروقات", "رصيد آخر المدة"].map(H)
    }];
    const grp = (title, list, t, depr) => {
      if (!list.length) return;
      rows.push({
        cells: [{
          v: title,
          style: {
            bg: colorFor("section"),
            bold: true
          }
        }, {}, {}, {}, {}, {}],
        merge: {
          s: {
            r: rows.length,
            c: 0
          },
          e: {
            r: rows.length,
            c: 5
          }
        }
      });
      list.forEach(r => rows.push({
        cells: [{
          v: r.name,
          style: {
            align: "right"
          }
        }, N(r.open), depr ? {
          v: ""
        } : N(r.add, {
          color: "FF1E7B4A",
          bold: true
        }), N(depr ? r.add - r.ded : r.ded, {
          color: "FFB3261E",
          bold: true
        }), N(r.diff), N(r.close, {
          bold: true
        })]
      }));
      const T = {
        bg: colorFor("total"),
        bold: true
      };
      rows.push({
        cells: [{
          v: "الإجمالي",
          style: T
        }, N(t.open, T), depr ? {
          v: "",
          style: T
        } : N(t.add, {
          ...T,
          color: "FF1E7B4A"
        }), N(depr ? t.add - t.ded : t.ded, {
          ...T,
          color: "FFB3261E"
        }), N(t.diff, T), N(t.close, T)]
      });
    };
    grp("الأصول الثابتة بالتكلفة", fixedAssets.cost, fixedAssets.totalCost);
    grp("مجمع الإهلاك", fixedAssets.acc, fixedAssets.totalAcc, true);
    rows.push({
      cells: [{
        v: "صافي القيمة الدفترية",
        style: {
          bg: colorFor("profit"),
          color: "FFFFFFFF",
          bold: true
        }
      }, N(fixedAssets.netBook.open, {
        bold: true
      }), {}, {}, {}, N(fixedAssets.netBook.close, {
        bold: true
      })]
    });
    XLSX.utils.book_append_sheet(wb, buildSheet(rows, [34, 18, 18, 16, 14, 18]), clip("الأصول الثابتة"));
  }
  if (which.includes("partners") && partnersReport && partnersReport.totals) {
    const t = partnersReport.totals;
    const H = v => ({
      v,
      style: {
        bg: "FF2C3E57",
        color: "FFFFFFFF",
        bold: true,
        align: "center",
        wrap: true
      }
    });
    const rows = [{
      cells: [{
        v: `${companyName} — أرباح وزكاة الشركاء ${year}`,
        style: {
          bg: colorFor("header"),
          color: "FFFFFFFF",
          bold: true,
          sz: 13,
          align: "center"
        }
      }, {}, {}, {}, {}, {}, {}],
      merge: {
        s: {
          r: 0,
          c: 0
        },
        e: {
          r: 0,
          c: 6
        }
      }
    }, {
      cells: ["الشريك", "الحصة", "نصيبه من الربح", "جاري الشريك", "إضافة/سحب يدوي", "صافي المستحق", "زكاة السنة المالية"].map(H)
    }];
    const N = (v, o) => ({
      v,
      t: "n",
      style: {
        align: "left",
        ...(o || {})
      }
    });
    partnersReport.partners.forEach(p => rows.push({
      cells: [{
        v: p.name,
        style: {
          align: "right"
        }
      }, {
        v: p.pct,
        t: "n",
        z: "0.00%",
        style: {
          align: "left"
        }
      }, N(p.profitShare), N(p.currentBal), N(p.manual), N(p.net, {
        bold: true
      }), N(p.zakat)]
    }));
    const T = {
      bg: colorFor("total"),
      bold: true
    };
    rows.push({
      cells: [{
        v: "الإجمالي",
        style: T
      }, {
        v: 1,
        t: "n",
        z: "0.00%",
        style: {
          ...T,
          align: "left"
        }
      }, N(t.profitShare, T), N(t.currentBal, T), N(t.manual, T), N(t.net, T), N(t.zakat, T)]
    });
    XLSX.utils.book_append_sheet(wb, buildSheet(rows, [26, 9, 16, 16, 16, 16, 18]), clip("أرباح وزكاة الشركاء"));
  }
  if (which.includes("zakat") && zakatData) {
    const zs = zakatSheetSpec(zakatData, companyName);
    if (zs) XLSX.utils.book_append_sheet(wb, zs, clip("الزكاة"));
  }
  if (!wb.SheetNames.length) throw new Error("لم يتم اختيار أي قائمة متاحة");
  XLSX.writeFile(wb, `${companyName} - القوائم المالية.xlsx`);
}

// يجهّز ملف PDF ويرجّعه (المشاركة تتم بضغطة منفصلة عشان المتصفح يقبلها)
function pdfToFile(pdf, fileName) {
  const name = `${fileName || "تقرير"}.pdf`;
  const blob = pdf.output("blob");
  return {
    file: new File([blob], name, {
      type: "application/pdf"
    }),
    blob,
    name
  };
}

// الصور غالبًا بتتقبل في المشاركة على أجهزة أكتر من ملفات PDF
function canvasToImageFile(canvas, fileName) {
  return new Promise(resolve => {
    const name = `${fileName || "تقرير"}.png`;
    canvas.toBlob(blob => {
      resolve({
        file: new File([blob], name, {
          type: "image/png"
        }),
        blob,
        name
      });
    }, "image/png");
  });
}
function canShareFiles(fileOrFiles) {
  const files = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];
  try {
    return !!(navigator.canShare && navigator.canShare({
      files
    }));
  } catch (e) {
    return false;
  }
}
function asciiSafeName(name) {
  // بعض أجهزة أندرويد بترفض مشاركة ملفات بأسماء عربية — نجهّز نسخة باسم لاتيني كخطة بديلة
  const str = String(name || "report");
  const m = str.match(/\.([a-z0-9]+)$/i);
  const ext = m ? m[1].toLowerCase() : "pdf";
  const base = m ? str.slice(0, -(ext.length + 1)) : str;
  const cleaned = base.replace(/[^\w\-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  return `${cleaned || "report"}.${ext}`;
}
async function shareFileNow(payloadOrPayloads) {
  if (!payloadOrPayloads) return "none";
  const list = Array.isArray(payloadOrPayloads) ? payloadOrPayloads : [payloadOrPayloads];
  if (!list.length) return "none";
  // ملاحظة: كروم بيستهلك "تفعيل المستخدم" بعد أول محاولة مشاركة، فالمحاولة الأولى هي الأهم —
  // عشان كده بنبدأ بأبسط صيغة وأكثرها توافقًا: ملفات فقط، بدون عنوان، وبأسماء لاتينية.
  const safeFiles = list.map(p => new File([p.blob], asciiSafeName(p.name), {
    type: p.file && p.file.type || "application/pdf"
  }));
  const rawFiles = list.map(p => p.file);
  const attempts = [{
    files: safeFiles
  }, {
    files: rawFiles
  }, {
    files: [safeFiles[0]]
  }, {
    files: rawFiles,
    title: list.length === 1 ? list[0].name.replace(/\.pdf$/, "") : `${list.length} ملفات`
  }];
  let lastErr = null;
  for (const data of attempts) {
    try {
      if (navigator.canShare && !navigator.canShare(data)) continue;
      await navigator.share(data);
      return "shared";
    } catch (e) {
      if (e && e.name === "AbortError") return "cancelled";
      lastErr = e;
    }
  }
  throw lastErr || new Error("تعذّرت المشاركة");
}
async function downloadAllNow(payloads) {
  for (let i = 0; i < payloads.length; i++) {
    downloadFileNow(payloads[i]);
    if (i < payloads.length - 1) await new Promise(r => setTimeout(r, 350));
  }
}
function downloadFileNow(payload) {
  if (!payload) return;
  const url = URL.createObjectURL(payload.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = payload.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

// تذييل ثابت أسفل كل صفحة: اسم المُعِدّ وتاريخ التقرير.
// بنرسمه صورة بـhtml2canvas لأن خطوط jsPDF الأصلية مش بتدعم العربي.
// بيرجّع { img, ratio } — الـratio عشان نحسب ارتفاعه بالمليمتر حسب عرض الصفحة.
async function buildFooterImg(land, pageNo, total) {
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;top:-99999px;right:0;width:${land ? 1250 : 900}px;background:#FFFFFF;color:#45566B;border-top:1px solid ${RULE};padding:8px 14px 4px;font-family:Arial,'Liberation Sans','Noto Sans Arabic','Helvetica Neue',sans-serif;font-size:15px;font-weight:600;direction:rtl;display:flex;justify-content:space-between;align-items:center;gap:16px;`;
  const who = document.createElement("span");
  who.textContent = PREPARER_LINE;
  // رقم الصفحة في النص — بيتبني لكل صفحة على حدة بعد ما نعرف العدد الكلي
  const num = document.createElement("span");
  num.textContent = pageNo && total ? `صفحة ${pageNo} من ${total}` : "";
  const when = document.createElement("span");
  when.textContent = `تاريخ التقرير: ${reportDateText()}`;
  box.appendChild(who);
  box.appendChild(num);
  box.appendChild(when);
  document.body.appendChild(box);
  try {
    const c = await window.html2canvas(box, {
      scale: 2,
      backgroundColor: "#FFFFFF"
    });
    // JPEG زي باقي الصور — من غير شفافية يعني من غير SMask يكبّر الملف
    return {
      img: c.toDataURL("image/jpeg", 0.92),
      ratio: c.height / c.width
    };
  } catch (e) {
    return null;
  } finally {
    box.remove();
  }
}

// أقصى تصغير مسموح عشان التقرير يطلع صفحة واحدة. أقل من كده الخط يبقى مش مقروء،
// فبنسيبه صفحات متعددة — بحدود صفوف حقيقية، من غير ما صف أو سطر يتقطع.
const DEFAULT_FIT_MIN = 0.7;
const fitMinOf = it => (it && it.fitMin != null ? it.fitMin : DEFAULT_FIT_MIN);

// حدود القص الآمنة: نهاية كل صف/كارت داخل المستند بالبكسل على الكانفس.
// بنستخدمها عشان الصفحة تتقسم بين صفوف كاملة، مش في نص صف.
function computeSafeCuts(el, canvas) {
  const none = { cuts: [], majors: [] };
  try {
    const rect = el.getBoundingClientRect();
    if (!rect.height || !canvas.height) return none;
    const scale = Math.min(canvas.height / rect.height, canvas.width / Math.max(1, rect.width));
    const set = new Set();
    const majors = new Set();
    const add = (node, major) => {
      const r = node.getBoundingClientRect();
      if (r.height > 2) {
        const y = Math.round((r.bottom - rect.top) * scale);
        if (y > 0 && y < canvas.height) {
          set.add(y);
          if (major) majors.add(y);
        }
      }
    };
    el.querySelectorAll("tr, .v12row, .v12cc, .v12tile, .zk-row, .bs-box, .bsbox, .kpi-card").forEach(n => add(n, false));
    /* 8.23: الحدود الكبيرة (صفوف شبكة المركز المالي وأولاد العنصر الرئيسي) بنقص
       عندها أولًا عشان الصفحة ما تتقسمش في نص صندوق */
    el.querySelectorAll(".v12bs > div").forEach(n => add(n, true));
    Array.prototype.forEach.call(el.children || [], n => add(n, true));
    return { cuts: Array.from(set).sort((a, b) => a - b), majors: Array.from(majors).sort((a, b) => a - b) };
  } catch (e) {
    return none;
  }
}

// يقسّم صورة قائمة على صفحات PDF مع ترويسة "تابع"
async function addCanvasPages(pdf, canvas, contImg, land, isFirstStatement, foot, fitMin = 0, safeCuts = null, widthFrac = 1, majorOnly = false, headerPx = 0, fillPages = false) {
  const margin = 7;
  const contHeaderMm = 9;
  let rendered = 0;
  let pageNo = 1;
  const pageNums = [];
  let lastUsableW = 0;
  let lastPageH = 0;
  /* 8.23: تخطيط مسبق. قبل كده كل صفحة كانت بتتملى لآخرها، فآخر صفحة تطلع
     فيها سطر أو اتنين والباقي فاضي. دلوقتي بنحسب المستند محتاج كام صفحة
     بالحجم الطبيعي، وبنوزّع المحتوى عليهم بالتساوي، والقص عند حدود صفوف
     حقيقية زي الأول. */
  const usableW0 = (land ? 297 : 210) - margin * 2;
  const drawW0 = usableW0 * widthFrac;
  const mmPerPx0 = drawW0 / canvas.width;
  const footMm0 = foot ? usableW0 * foot.ratio + 2 : 0;
  const availFirst0 = (land ? 210 : 297) - margin * 2 - footMm0;
  const availCont0 = (land ? 210 : 297) - margin * 2 - contHeaderMm - footMm0;
  const pxFirst0 = Math.max(1, Math.floor(availFirst0 / mmPerPx0));
  const pxCont0 = Math.max(1, Math.floor(availCont0 / mmPerPx0));
  /* 8.25: محاكاة القص عشان نعرف المستند محتاج كام صفحة بمقياس معيّن.
     المحاكاة بتحترم حدود الصفوف الكبيرة (majors) لما majorOnly مطلوب،
     عشان ما نختارش مقياس يخلّي القص يقع في نص صف. */
  const majorList = (safeCuts && safeCuts.majors) || [];
  const planPages = scale => {
    const cap1 = availFirst0 / (mmPerPx0 * scale);
    const capC = availCont0 / (mmPerPx0 * scale);
    let done = 0, pages = 0;
    while (done < canvas.height && pages < 40) {
      const cap = pages === 0 ? cap1 : capC;
      let take = Math.min(cap, canvas.height - done);
      if (done + take < canvas.height && majorOnly && majorList.length) {
        let best = -1;
        for (let i = majorList.length - 1; i >= 0; i--) {
          if (majorList[i] <= done + take) {
            best = majorList[i];
            break;
          }
        }
        if (best > done + 40) take = best - done;
      }
      if (take <= 0) break;
      done += take;
      pages++;
    }
    return Math.max(1, pages);
  };
  let globalScale = 1;
  let planned = planPages(1);
  /* لو القص على حدود الصفوف الكبيرة خلّى المستند يحتاج صفحة زيادة، بنجرّب
     نقلّله صفحة بتصغير بسيط — بشرط الخط يفضل مقروء (مش أقل من fitMin).
     مثال: 3 صفحات والتصغير 0.86 بيخليهم 2 → بنعمل صفحتين بخط أصغر 14%
     بدل 3 صفحات نصها فاضي. */
  if (planned > 1 && fitMin) {
    const floor = Math.min(fitMin, 0.999);
    for (let s = 0.99; s >= floor; s -= 0.01) {
      if (planPages(s) < planned) {
        globalScale = Math.round(s * 100) / 100;
        planned = planPages(globalScale);
        break;
      }
    }
  }
  const pxFirst = Math.max(1, Math.floor(pxFirst0 / globalScale));
  const pxCont = Math.max(1, Math.floor(pxCont0 / globalScale));
  /* لو المستند محتاج صفحتين بس والتانية هتفضل فاضية تقريبًا، بنقسّم بالتساوي.
     غير كده بنملى كل صفحة لآخرها — ده الطبيعي في مستند مطبوع، وآخر صفحة تبقى
     أقل امتلاءً. غير كده الصفحة الأولى كانت بتطلع نصها فاضي. */
  /* 8.29: لو المستند أكتر من صفحة، بنوزّع المحتوى بالتساوي على الصفحات —
     مفيش صفحة زحمة وصفحة سطرين. */
  const balanced = planned > 1 && !fillPages;
  while (rendered < canvas.height) {
    // أضف الصفحة أولاً بالاتجاه الصحيح ثم اقرأ أبعادها (مهم عند خلط أفقي/طولي)
    if (!(isFirstStatement && pageNo === 1)) {
      pdf.addPage("a4", land ? "landscape" : "portrait");
    }
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const usableW = pageW - margin * 2;
    lastUsableW = usableW;
    lastPageH = pageH;
    const mmPerPx = usableW * widthFrac * globalScale / canvas.width;
    // التذييل بياخد مكانه من ارتفاع الصفحة الأول، عشان المحتوى ميركبش عليه
    const footMm = foot ? usableW * foot.ratio + 2 : 0;
    const availMm = (pageNo === 1 ? pageH - margin * 2 : pageH - margin * 2 - contHeaderMm) - footMm;
    const capPx = Math.max(1, Math.floor(availMm / mmPerPx));
    const fitSc = globalScale;
    let slicePx = 0;
    if (planned === 1) {
      slicePx = canvas.height;
    } else {
      const pagesLeft = Math.max(1, planned - (pageNo - 1));
      const remaining = canvas.height - rendered;
      let take = Math.min(capPx, balanced ? Math.ceil(remaining / pagesLeft) : remaining);
      // فضلة صغيرة جدًا (أقل من ١٢٪ من الصفحة) متستاهلش صفحة لوحدها — بناخدها
      // كلها في الصفحة دي لو ينفع
      if (remaining - take > 0 && remaining - take <= capPx * 0.12 && remaining <= capPx) take = remaining;
      slicePx = take;
      if (rendered + slicePx < canvas.height) {
        // ١) نقص عند حد صف حقيقي في الـDOM (safeCuts). الطريقة القديمة كانت بتدوّر
        // على «سطر فاضي» بالبكسل، والحشو اللي جوّه الخلية نفسه فاضي — فكانت بتقص في
        // نص صف الإجمالي، ويطلع شريط صغير منه فوق الصفحة اللي بعدها.
        const limit = rendered + slicePx;
        const floorY = rendered + Math.floor(slicePx * 0.45);
        const pickFrom = (arr, minFill) => {
          if (!arr || !arr.length) return -1;
          const from = rendered + Math.max(minFill || 0, Math.floor(slicePx * 0.45));
          for (let i = arr.length - 1; i >= 0; i--) {
            const c = arr[i];
            if (c <= limit && c >= from) return c;
          }
          return -1;
        };
        /* القص عند حد صف كبير أنضف، بس لو الحد الكبير سايب نص الصفحة فاضي
           بنرجع لحد صف عادي أقرب للمساحة المتاحة */
        /* 8.25: في المستندات بعمودين (المركز المالي) لازم نقطع عند حد صف
           موجود في العمودين مع بعض، وإلا صف بيتقطع نصه في عمود ويظهر تاني
           في الصفحة اللي بعدها. القص عند tr عمود واحد مينفعش هنا. */
        let best = majorOnly ? pickFrom(safeCuts && safeCuts.majors, 0) : pickFrom(safeCuts && safeCuts.majors, Math.floor(capPx * 0.75));
        if (best > 0 && best - rendered < 40) best = -1;
        if (best < 0) best = pickFrom(safeCuts && safeCuts.cuts, Math.floor(slicePx * 0.45));
        if (best > rendered) {
          slicePx = best - rendered;
        } else {
          // ٢) مفيش حدود صفوف (تقرير نصي) — نرجع لمسح البكسل زي الأول
          const ctx = canvas.getContext("2d");
          let scan = slicePx;
          for (let y = slicePx; y > slicePx * 0.55; y--) {
            const row = ctx.getImageData(0, rendered + y, canvas.width, 1).data;
            let light = true;
            for (let i = 0; i < row.length; i += 4 * 6) {
              if (row[i] < 232 || row[i + 1] < 228 || row[i + 2] < 220) {
                light = false;
                break;
              }
            }
            if (light) {
              scan = y;
              break;
            }
          }
          slicePx = scan;
        }
      }
    }
    if (slicePx <= 0) break;
    const slice = document.createElement("canvas");
    slice.width = canvas.width;
    slice.height = slicePx;
    const sctx = slice.getContext("2d");
    // خلفية بيضا صريحة: كانفس html2canvas بيفضل فيه قناة شفافية حتى لو الخلفية بيضا،
    // و jsPDF ساعتها بيولّد قناع شفافية (SMask) بحجم الصفحة كاملة جنب الصورة —
    // يعني صورتين بحجم كامل لكل صفحة. ده كان بيطلّع قائمة زكاة صفحة واحدة بـ17 ميجا.
    sctx.fillStyle = "#FFFFFF";
    sctx.fillRect(0, 0, slice.width, slice.height);
    sctx.drawImage(canvas, 0, rendered, canvas.width, slicePx, 0, 0, canvas.width, slicePx);
    if (pageNo > 1 && contImg) pdf.addImage(contImg, "JPEG", margin, margin, usableW, contHeaderMm - 1.5);
    let y = pageNo === 1 ? margin : margin + contHeaderMm;
    const drawnH = slicePx * mmPerPx * fitSc;
    /* 8.29: الصفحة الواحدة القصيرة — العنوان يفضل فوق والجدول يتوسّط في
       المساحة الباقية بدل ما الصفحة تطلع نصها فاضي. لو مفيش عنوان معروف
       بنوسّط المحتوى كله. */
    const centerBody = planned === 1 && headerPx > 0 && headerPx < slicePx * 0.85 && drawnH < availMm - 6;
    // JPEG بدل PNG: مفيش شفافية يعني مفيش SMask، والقوائم نص وخطوط على أبيض
    // فالفرق في الوضوح مش ملحوظ عند 2x بينما الحجم بيقلّ عشرات المرات.
    const drawX = margin + usableW * (1 - widthFrac * fitSc) / 2;
    const drawW = usableW * widthFrac * fitSc;
    if (centerBody) {
      /* العنوان زي ما هو فوق، والجدول متوسّط في المساحة الفاضية تحته */
      const headMm = headerPx * mmPerPx * fitSc;
      const bodyPx = slicePx - headerPx;
      const bodyMm = bodyPx * mmPerPx * fitSc;
      const slack = availMm - headMm - bodyMm;
      const headSlice = document.createElement("canvas");
      headSlice.width = canvas.width;
      headSlice.height = headerPx;
      const hctx = headSlice.getContext("2d");
      hctx.fillStyle = "#FFFFFF";
      hctx.fillRect(0, 0, headSlice.width, headSlice.height);
      hctx.drawImage(canvas, 0, rendered, canvas.width, headerPx, 0, 0, canvas.width, headerPx);
      const bodySlice = document.createElement("canvas");
      bodySlice.width = canvas.width;
      bodySlice.height = bodyPx;
      const bctx = bodySlice.getContext("2d");
      bctx.fillStyle = "#FFFFFF";
      bctx.fillRect(0, 0, bodySlice.width, bodySlice.height);
      bctx.drawImage(canvas, 0, rendered + headerPx, canvas.width, bodyPx, 0, 0, canvas.width, bodyPx);
      pdf.addImage(headSlice.toDataURL("image/jpeg", 0.94), "JPEG", drawX, y, drawW, headMm);
      pdf.addImage(bodySlice.toDataURL("image/jpeg", 0.94), "JPEG", drawX, y + headMm + Math.max(0, slack) / 2, drawW, bodyMm);
    } else {
      /* 9.4: المستند بيبدأ من أول الصفحة من فوق — التوسيط الرأسي كان بيسيب
         فراغ أبيض فوق المستندات القصيرة (كشوف الأرصدة والشركاء) */

      pdf.addImage(slice.toDataURL("image/jpeg", 0.94), "JPEG", drawX, y, drawW, slicePx * mmPerPx * fitSc);
    }
    pageNums.push(pdf.internal.getCurrentPageInfo().pageNumber);
    rendered += slicePx;
    pageNo += 1;
    if (pageNo > 40) break;
  }
  // التذييل بيتحط بعد اللوب لأن "صفحة ٢ من ٥" محتاجة العدد الكلي،
  // وإحنا مبنعرفوش غير لما القص يخلص. المساحة كانت محجوزة من الأول.
  if (foot && pageNums.length) {
    const total = pageNums.length;
    const back = pdf.internal.getNumberOfPages();
    for (let i = 0; i < total; i++) {
      const f = await buildFooterImg(land, i + 1, total);
      if (!f) break;
      pdf.setPage(pageNums[i]);
      const fh = lastUsableW * f.ratio;
      pdf.addImage(f.img, "JPEG", margin, lastPageH - margin - fh, lastUsableW, fh);
    }
    // نرجّع المؤشر لآخر صفحة عشان القائمة اللي بعدها في الدمج تتضاف صح
    pdf.setPage(back);
  }
}
async function buildContHeaderImg(text, land) {
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;top:-99999px;right:0;width:${land ? 1250 : 900}px;background:#FFFFFF;color:${PDF_CALM.ink};border-bottom:1px solid ${PDF_CALM.line};padding:9px 14px;font-family:Arial,'Liberation Sans','Noto Sans Arabic','Helvetica Neue',sans-serif;font-size:15px;font-weight:600;text-align:center;direction:rtl;`;
  box.textContent = `${text} — تابع`;
  document.body.appendChild(box);
  try {
    const c = await window.html2canvas(box, {
      scale: 2,
      backgroundColor: "#FFFFFF"
    });
    // JPEG معتم زي صفحات المحتوى — الـ PNG كان بيولّد قناع شفافية بحجم الشريط،
    // يعني صورتين لكل صفحة تابعة، وده بيتراكم بسرعة في التقارير الطويلة
    return c.toDataURL("image/jpeg", 0.92);
  } finally {
    box.remove();
  }
}

/* ── ألوان تصدير الـPDF الهادية ──
   التصدير بيصوّر عناصر الشاشة زي ما هي، فألوان الشاشة (أزرق غامق، طوبي،
   خلفيات رمادي) كانت بتنزل في الـPDF وتتعب العين على الورق. الدالة دي بتفتّح
   الخلفيات الغامقة والتدرّجات، بتوحّد النصوص الملوّنة على حبر غامق، وبتخفّف
   الحدود — وقت التصوير بس، وبترجّع كل عنصر لشكله الأصلي بعدها.
   مش بتلمس أي نص ولا رقم: الأرقام إنجليزي والكلام عربي زي ما هو، والنص نفسه
   ما بيتغيّرش حرف. */
const PDF_CALM = {
  ink: "#1B2430",
  head: "#E6EBF2",
  soft: "#F1F4F8",
  faint: "#F8FAFC",
  line: "#D9E1EA"
};
function calmPdfColors(root) {
  const saved = [];
  const seen = new Set();
  const nodes = [root].concat(Array.prototype.slice.call(root.querySelectorAll("*")));
  const parse = c => {
    const m = String(c || "").match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(",").map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = c => 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
  const keep = el => {
    if (seen.has(el)) return;
    seen.add(el);
    saved.push([el, el.getAttribute("style")]);
  };
  const set = (el, prop, val) => el.style.setProperty(prop, val, "important");
  const lightened = new Set();
  nodes.forEach(el => {
    if (!el || el.nodeType !== 1) return;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return;
    const bg = parse(cs.backgroundColor);
    const grad = cs.backgroundImage && cs.backgroundImage !== "none";
    let tint = null;
    if (grad) tint = PDF_CALM.head;else if (bg && bg.a > 0.05) {
      const L = lum(bg);
      if (L < 170) tint = PDF_CALM.head;else if (L < 214) tint = PDF_CALM.soft;else if (L < 236) tint = PDF_CALM.faint;
    }
    if (tint) {
      keep(el);
      if (grad) set(el, "background-image", "none");
      set(el, "background-color", tint);
      lightened.add(el);
    }
    // حدود ملوّنة أو غامقة → رمادي هادي بنفس السماكة، عشان تقسيم الصفحات ما يتغيّرش
    [["borderTopWidth", "borderTopColor"], ["borderRightWidth", "borderRightColor"], ["borderBottomWidth", "borderBottomColor"], ["borderLeftWidth", "borderLeftColor"]].forEach(([wk, ck]) => {
      const w = parseFloat(cs[wk]) || 0;
      if (!w) return;
      const bc = parse(cs[ck]);
      if (!bc || lum(bc) < 205) {
        keep(el);
        set(el, ck, PDF_CALM.line);
      }
    });
    if (cs.boxShadow && cs.boxShadow !== "none") {
      keep(el);
      set(el, "box-shadow", "none");
    }
  });
  // النص: أبيض فوق خلفية اتفتحت → حبر غامق، والألوان القوية (طوبي/كحلي/أخضر) → حبر
  nodes.forEach(el => {
    if (!el || el.nodeType !== 1) return;
    const cs = getComputedStyle(el);
    if (cs.display === "none") return;
    const col = parse(cs.color);
    if (!col) return;
    let onLightened = false;
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      if (lightened.has(n)) {
        onLightened = true;
        break;
      }
    }
    const sat = Math.max(col.r, col.g, col.b) - Math.min(col.r, col.g, col.b);
    const strongColor = sat > 45 && lum(col) < 180;
    if (onLightened && lum(col) > 140 || strongColor) {
      keep(el);
      set(el, "color", PDF_CALM.ink);
      if (cs.webkitTextFillColor && cs.webkitTextFillColor !== cs.color) set(el, "-webkit-text-fill-color", PDF_CALM.ink);
    }
  });
  // أرقام الحقول: بنود الزكاة بتتعرض كـinput فبتطلع في الـPDF من غير فواصل آلاف.
  // ننسّقها وقت التصوير بس ونرجّعها زي ما كانت بعده — مفيش أي تغيير في القيمة المخزّنة.
  const savedValues = [];
  nodes.forEach(el => {
    if (!el || el.nodeType !== 1 || el.tagName !== "INPUT") return;
    const type = String(el.getAttribute("type") || "text").toLowerCase();
    if (type !== "text" && type !== "number") return;
    const raw = String(el.value == null ? "" : el.value).trim();
    if (!/^-?\d+(\.\d+)?$/.test(raw)) return;
    const num = Number(raw);
    if (!isFinite(num)) return;
    const pretty = fmt(num);
    if (pretty === raw) return;
    savedValues.push([el, el.value, el.getAttribute("type")]);
    // input[type=number] بيرفض القيمة اللي فيها فواصل، فبنحوّله نص وقت التصوير ونرجّعه بعده
    if (type === "number") el.setAttribute("type", "text");
    el.value = pretty;
  });
  return () => {
    savedValues.forEach(([el, value, type]) => {
      if (type) el.setAttribute("type", type);
      el.value = value;
    });
    saved.forEach(([el, style]) => {
      if (style === null) el.removeAttribute("style");else el.setAttribute("style", style);
    });
  };
}


/* 8.23: تصغير خط الجداول لحد ما تدخل في عرض الورقة. الجدول اللي أوسع من
   الورقة كان عموده الشمال بيتقطع في الـPDF (في RTL الزيادة بتخرج ناحية الشمال)
   والأرقام تطلع ناقصة. الدالة دي بتصغّر خط الجدول بخطوات صغيرة لحد ما يدخل،
   وبترجّع الخط زي ما كان بعد التصوير. مش بتلمس أي رقم ولا حساب. */
/* 8.29: المركز المالي — عمود البيان ياخد عرض نصه بالظبط (مش باقي الصندوق)،
   وعمود الأرقام ياخد الباقي والأرقام بتتصفّ على اليمين جنب البيان، فمفيش
   فراغ في النص بين الرقم والبيان. جداول المركز المالي table-layout: fixed
   وكل جدول صف واحد، فعرض الأعمدة بيتحدد من خلايا الصف الأول. */
function tightenBalance(el) {
  const restores = [];
  el.querySelectorAll("table").forEach(t => {
    const cells = Array.from(t.querySelectorAll("td,th"));
    const nums = cells.filter(c => /\d[\d,]*\.\d{2}/.test(c.textContent || ""));
    const lbls = cells.filter(c => !/\d[\d,]*\.\d{2}/.test(c.textContent || "") && (c.textContent || "").trim());
    const row = t.querySelector("tr");
    if (!nums.length || !row) return;
    const txtW = c => {
      const rg = document.createRange();
      rg.selectNodeContents(c);
      return rg.getBoundingClientRect().width;
    };
    let numMax = 0;
    nums.forEach(c => { numMax = Math.max(numMax, txtW(c)); });
    let lblMax = 0;
    lbls.forEach(c => { lblMax = Math.max(lblMax, txtW(c)); });
    const tableW = t.getBoundingClientRect().width;
    const lblW = Math.min(Math.round(tableW - numMax - 40), Math.ceil(lblMax) + 26);
    const numW = Math.max(Math.ceil(numMax) + 40, Math.round(tableW - lblW));
    Array.from(row.children).forEach(c => {
      const isNum = /\d[\d,]*\.\d{2}/.test(c.textContent || "");
      const w = isNum ? numW : lblW;
      const prev = c.style.getPropertyValue("width");
      c.style.setProperty("width", w + "px", "important");
      restores.push(() => {
        if (prev) c.style.setProperty("width", prev); else c.style.removeProperty("width");
      });
    });
    lbls.forEach(c => {
      const ta0 = c.style.getPropertyValue("text-align");
      const pr0 = c.style.getPropertyValue("padding-right");
      c.style.setProperty("text-align", "right", "important");
      c.style.setProperty("padding-right", "12px", "important");
      restores.push(() => {
        if (ta0) c.style.setProperty("text-align", ta0); else c.style.removeProperty("text-align");
        if (pr0) c.style.setProperty("padding-right", pr0); else c.style.removeProperty("padding-right");
      });
    });
    nums.forEach(c => {
      const pl = c.style.getPropertyValue("padding-left");
      const pr = c.style.getPropertyValue("padding-right");
      const ta = c.style.getPropertyValue("text-align");
      c.style.setProperty("padding-left", "16px", "important");
      c.style.setProperty("padding-right", "16px", "important");
      c.style.setProperty("text-align", "right", "important");
      restores.push(() => {
        if (pl) c.style.setProperty("padding-left", pl); else c.style.removeProperty("padding-left");
        if (pr) c.style.setProperty("padding-right", pr); else c.style.removeProperty("padding-right");
        if (ta) c.style.setProperty("text-align", ta); else c.style.removeProperty("text-align");
      });
    });
  });
  return () => restores.forEach(f => f());
}
function fitTablesWidth(el, availPx) {
  const prev = el.style.getPropertyValue("--pdf-fs");
  const tables = Array.prototype.slice.call(el.querySelectorAll("table"));
  if (!tables.length || !(availPx > 0)) return function () {};
  const tooWide = () => tables.some(t => t.getBoundingClientRect().width > availPx + 0.5);
  let fs = 18;
  el.style.setProperty("--pdf-fs", fs + "px");
  let guard = 0;
  while (tooWide() && fs > 9 && guard++ < 24) {
    fs -= 0.5;
    el.style.setProperty("--pdf-fs", fs + "px");
  }
  return function () {
    if (prev) el.style.setProperty("--pdf-fs", prev);else el.style.removeProperty("--pdf-fs");
  };
}

// يصدّر عدة قوائم — كل قائمة في ملف PDF منفصل عن التانية (مش كلهم في ملف واحد)
async function exportMultiPdf({
  items,
  fileName,
  merge = false,
  asImage = false
}) {
  await loadScript("vendor/html2canvas.min.js");
  await loadScript("vendor/jspdf.umd.min.js");
  const host = document.createElement("div");
  host.setAttribute("dir", "rtl");
  host.style.cssText = "position:fixed;top:-100000px;right:0;background:#fff;z-index:-1;";
  document.body.appendChild(host);
  const root = ReactDOM.createRoot(host);
  const jsPDF = window.jspdf.jsPDF;
  const payloads = [];
  let mergedPdf = null;
  try {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      await new Promise(res => {
        root.render(it.element);
        setTimeout(res, 420);
      });
      const target = host.querySelector(".print-area") || host.firstElementChild;
      if (!target) continue;
      /* 9.2: مستندات pdoc ليها عرضها وتصميمها الخاص — قواعد export-land/export-wide
         كانت بتفرض عليها 1250px فتمدّد الأعمدة ويبان فراغ بين البيان ورقمه.
         بنسيب المستند بعرضه الطبيعي والورقة هي اللي تكبّره. */
      const isPdoc = target.classList.contains("pdoc");
      if (!isPdoc) {
        target.classList.add(it.landscape ? "export-land" : "export-wide");
        await new Promise(r => setTimeout(r, 120));
      }
      // نفس علاج قص الأرقام في تصدير القائمة الواحدة: نصوّر العرض الحقيقي للمحتوى
      const tW = Math.max(target.scrollWidth, target.offsetWidth, target.getBoundingClientRect().width);
      const restoreCalm = target.classList.contains("pdoc") ? function () {} : calmPdfColors(target);
      const restoreFit = fitTablesWidth(target, tW - 2);
      let canvas;
      try {
        canvas = await window.html2canvas(target, {
          scale: 2,
          backgroundColor: "#FFFFFF",
          useCORS: true,
          width: Math.ceil(tW),
          windowWidth: Math.ceil(tW)
        });
      } finally {
        restoreFit();
        restoreCalm();
      }
      target.classList.remove("export-land", "export-wide");
      const safeCuts = computeSafeCuts(target, canvas);
      const contImg = await buildContHeaderImg(it.title || fileName || "تقرير", !!it.landscape);
      // عيّنة بس عشان نعرف ارتفاع التذييل ونحجزه — الصور الحقيقية بأرقام
      // الصفحات بيتبنوا جوه addCanvasPages بعد ما يتحدد العدد الكلي
      const foot = await buildFooterImg(!!it.landscape, 1, 1);
      /* 9.2: مستندات pdoc بتتحط في الورقة كاملة — بنحسب نسبة العرض اللي تخلّيها
         تدخل في ارتفاع الصفحة (مش تتقص على صفحتين) وتسيب هوامش متساوية.
         المستند نفسه بيفضل بعرضه الطبيعي، فالخط يكبر بدل ما الأعمدة تتمدد. */
      let widthFrac = 1;
      if (isPdoc) {
        const uW = (it.landscape ? 297 : 210) - 14;
        const uH = (it.landscape ? 210 : 297) - 14 - (foot ? uW * foot.ratio + 2 : 0);
        /* 9.4: المستند بيملا عرض الورقة كله (الكشوف القصيرة كانت بتطلع صغيرة
           في نص الصفحة) — الارتفاع هو اللي بيحدد التكبير لو المستند طويل */
        const capW = 1;
        /* المركز المالي طويل: بيملا عرض الورقة ويطلع في صفحتين بالكتير بخط أكبر،
           بدل ما يتصغّر عشان يدخل صفحة واحدة ويسيب فراغ على الجنبين */
        widthFrac = it.fillWidth ? Math.min(1, capW) : Math.min(1, capW, (uH * canvas.width) / (canvas.height * uW));
      }
      if (asImage) {
        payloads.push(await canvasToImageFile(canvas, it.title || `${fileName || "تقرير"} ${i + 1}`));
      } else if (merge) {
        // كل القوائم في ملف PDF واحد — كل قائمة تبدأ في صفحة جديدة بنفس اتجاهها (طولي/عرضي)
        if (!mergedPdf) {
          mergedPdf = new jsPDF({
            orientation: it.landscape ? "landscape" : "portrait",
            unit: "mm",
            format: "a4"
          });
          await addCanvasPages(mergedPdf, canvas, contImg, !!it.landscape, true, foot, fitMinOf(it), safeCuts, widthFrac, false, 0, !!it.fillPages);
        } else {
          await addCanvasPages(mergedPdf, canvas, contImg, !!it.landscape, false, foot, fitMinOf(it), safeCuts, widthFrac, false, 0, !!it.fillPages);
        }
      } else {
        const pdf = new jsPDF({
          orientation: it.landscape ? "landscape" : "portrait",
          unit: "mm",
          format: "a4"
        });
        await addCanvasPages(pdf, canvas, contImg, !!it.landscape, true, foot, fitMinOf(it), safeCuts, widthFrac, false, 0, !!it.fillPages);
        payloads.push(pdfToFile(pdf, it.title || `${fileName || "تقرير"} ${i + 1}`));
      }
    }
  } finally {
    try {
      root.unmount();
    } catch (e) {}
    host.remove();
  }
  if (merge && !asImage) {
    if (!mergedPdf) throw new Error("لم يتم تجهيز أي قائمة للتصدير");
    return [pdfToFile(mergedPdf, fileName || "القوائم المالية")];
  }
  if (!payloads.length) throw new Error("لم يتم تجهيز أي قائمة للتصدير");
  return payloads;
}

/* 10.1: تصدير PDF بنص حقيقي (مش صورة). بنرسم نفس مستندات التقارير في حاوية
   مخفية ونادي طباعة المتصفح: اللي يطلع منها PDF نصه بيتحدد ويتزوم من غير
   ما يبوظ، وحجم الملف صغير. المستخدم بيختار «حفظ كـ PDF» في نافذة الطباعة. */
async function printPdfItems({
  items
}) {
  if (!items || !items.length) throw new Error("لا توجد قوائم للتصدير");
  const host = document.createElement("div");
  host.className = "selim-print-host";
  host.setAttribute("dir", "rtl");
  host.style.cssText = "position:absolute;top:0;right:0;left:0;background:#fff;";
  document.body.appendChild(host);
  const root = ReactDOM.createRoot(host);
  root.render(H("div", null, items.map((it, i) => H("div", {
    className: "print-area selim-print-page",
    key: i
  }, it.element))));
  await new Promise(r => setTimeout(r, 900));
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    document.documentElement.classList.remove("selim-printing");
    window.removeEventListener("afterprint", cleanup);
    try {
      root.unmount();
    } catch (e) {}
    host.remove();
  };
  document.documentElement.classList.add("selim-printing");
  window.addEventListener("afterprint", cleanup);
  setTimeout(() => {
    try {
      window.print();
    } catch (e) {
      cleanup();
      alert("تعذّر فتح الطباعة: " + e.message);
      return;
    }
    setTimeout(cleanup, 1500);
  }, 200);
  return true;
}

/* 10.2: محرّك PDF نصي — jsPDF + خط عربي مضمّن + تشكيل (arabic-persian-reshaper)
   وترتيب ثنائي الاتجاه (bidi-js). كل الاتنين متضمّنين في vendor/ وشغالين أوفلاين.
   الناتج نص حقيقي: يتحدد ويتزوم من غير ما يبوظ، والحجم صغير. */
async function loadPdfEngine() {
  await loadScript("vendor/jspdf.umd.min.js");
  await loadScript("vendor/arabic-reshaper.js");
  await loadScript("vendor/bidi.min.js");
  await loadScript("vendor/pdf-fonts.js");
  if (!window.__selimBidi && window.bidi_js) window.__selimBidi = window.bidi_js();
}
function pdfVisual(str) {
  const t = String(str == null ? "" : str);
  if (!window.ArabicShaper) return t;
  let shaped = t;
  try {
    shaped = window.ArabicShaper.convertArabic(t);
  } catch (e) {
    return t;
  }
  const bidi = window.__selimBidi;
  if (!bidi) return shaped;
  try {
    return bidi.getReorderedString(shaped, bidi.getEmbeddingLevels(shaped, "rtl"));
  } catch (e) {
    return shaped;
  }
}
const PDF_INK = [14, 42, 82];
const PDF_SOFT = [234, 241, 251];
const PDF_LINE = [220, 228, 236];
const PDF_MUTED = [69, 86, 107];
/* 10.2: لون الإجماليات الكبيرة — طوبي غامق، مميّز عن كحلي عناوين الأقسام */
const PDF_BRICK = [172, 108, 88];
/* 10.3: تلات مستويات بتبان بالعين من غير تفكير:
   رقم/بند عادي = أسود هادي، إجمالي بند (فرعي) = كحلي غامق، إجمالي رئيسي = شريط طوبي */
const PDF_TEXT = [33, 39, 47];
const PDF_SUB = [15, 47, 92];
const PDF_SUB_BG = [245, 227, 218];
const PDF_SUB_LINE = [216, 170, 150];
function pdfDocNew(orientation, fmt) {
  const {
    jsPDF
  } = window.jspdf;
  const doc = new jsPDF({
    orientation: orientation === "landscape" ? "landscape" : "portrait",
    unit: "mm",
    format: fmt || "a4",
    compress: true
  });
  doc.addFileToVFS("SelimNoto-Regular.ttf", window.SELIM_PDF_FONTS.regular);
  doc.addFont("SelimNoto-Regular.ttf", "SelimNoto", "normal");
  doc.addFileToVFS("SelimNoto-Bold.ttf", window.SELIM_PDF_FONTS.bold);
  doc.addFont("SelimNoto-Bold.ttf", "SelimNoto", "bold");
  doc.setFont("SelimNoto", "normal");
  doc.setTextColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
  return doc;
}
function pdfShaped(str) {
  /* jsPDF بيرمي كل اللي قبل القوس لما يلاقي ( أو [ — بنستبدلها بعلامات تنصيص
     عربية بتطلع سليمة بنفس المحرك */
  let t = String(str == null ? "" : str).replace(/[()\[\]]/g, " ").replace(/\//g, "-").replace(/%/g, " ٪").replace(/\s+/g, " ").trim();
  /* 10.3: المسافة بين حرف عربي ورقم بتتاكل في bidi («نوفمبر2026») — NBSP قبل التشكيل */
  t = t.replace(/([\u0621-\u064A])\s+(?=[0-9])/g, "$1\u00A0").replace(/([0-9])\s+(?=[\u0621-\u064A])/g, "$1\u00A0");
  t = t.replace(/[\u2014\u2013]/g, " - ");
  if (!window.ArabicShaper) return t;
  try {
    return window.ArabicShaper.convertArabic(t);
  } catch (e) {
    return t;
  }
}
function pdfTxt(doc, txt, x, y, o) {
  const opt = o || {};
  doc.setFont("SelimNoto", opt.bold ? "bold" : "normal");
  doc.setFontSize(opt.size || 9.5);
  const c = opt.color || PDF_INK;
  doc.setTextColor(c[0], c[1], c[2]);
  /* jsPDF بيعمل ترتيب الاتجاه بنفسه، فبنديله النص مُشكَّل بترتيبه المنطقي */
  doc.text(pdfShaped(txt), x, y, {
    align: opt.align || "right",
    baseline: "middle"
  });
}
function pdfMoney(n) {
  const v = Number(n || 0);
  return v.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}
/* 10.1: قياس نص مُشكَّل بالخط المضمّن — عشان الأسماء الطويلة تصغّر بدل ما تتقص
   في نص الكلمة وتطلع حروف مقطوعة أو مقلوبة. */
function pdfTextW(doc, txt, size, bold) {
  doc.setFont("SelimNoto", bold ? "bold" : "normal");
  doc.setFontSize(size);
  try {
    return doc.getTextWidth(pdfShaped(txt));
  } catch (e) {
    return String(txt == null ? "" : txt).length * size * 0.45;
  }
}
function pdfFit(doc, txt, maxW, size, bold, minSize) {
  const t0 = String(txt == null ? "" : txt);
  const lo = minSize || 6.4;
  /* 10.3: القياس على النص المُشكَّل بنفس الخط اللي بيترسم بيه */
  const meas = (str, sz) => {
    try {
      doc.setFont("SelimNoto", bold ? "bold" : "normal");
      doc.setFontSize(sz);
      return doc.getTextWidth(pdfShaped(str));
    } catch (e) {
      return pdfTextW(doc, str, sz, bold);
    }
  };
  let sz = size;
  while (sz > lo && meas(t0, sz) > maxW) sz = Math.round((sz - 0.2) * 10) / 10;
  let t = t0;
  if (meas(t, sz) > maxW) {
    let cut = t;
    while (cut.length > 2 && meas(cut + "...", sz) > maxW) cut = cut.slice(0, -1).trim();
    t = cut + "...";
  }
  return {
    text: t,
    size: sz
  };
}
/* كشف أرصدة العملاء — صفحة A4 طولي، عمودين جنب بعض، نص حقيقي */
function buildCustomersPdf({
  groups,
  companyName,
  asOfLabel,
  side,
  doc: docIn,
  appendPage
}) {
  const doc = docIn || pdfDocNew();
  if (docIn && appendPage) doc.addPage("a4", "portrait");
  const sup = side === "suppliers";
  const tTitle = sup ? "كشف أرصدة الموردين" : "كشف أرصدة العملاء";
  const tHead = sup ? "أرصدة الموردين" : "أرصدة العملاء";
  const tTotal = sup ? "إجمالي أرصدة الموردين" : "إجمالي أرصدة العملاء";
  const M = 12,
    W = 210,
    H = 297;
  const right = W - M;
  const cd = groups.customerDebt || {
    rows: [],
    total: 0
  };
  const cp = groups.customerPrepaid || {
    rows: [],
    total: 0
  };
  const rows = (cd.rows || []).slice();
  const net = Math.round(((cd.total || 0) - (cp.total || 0)) * 100) / 100;
  /* الترويسة */
  doc.setFillColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
  doc.rect(M, M, W - 2 * M, 17, "F");
  pdfTxt(doc, companyName || "", right - 4, M + 6.5, {
    bold: true,
    size: 14,
    color: [255, 255, 255]
  });
  pdfTxt(doc, tTitle, right - 4, M + 13, {
    size: 10.5,
    color: [214, 228, 244]
  });
  pdfTxt(doc, "كما في " + (asOfLabel || ""), M + 4, M + 13, {
    size: 9,
    color: [198, 216, 238],
    align: "left"
  });
  /* كارت الإجمالي */
  const ky = M + 21;
  doc.setFillColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
  doc.rect(M, ky, W - 2 * M, 13, "F");
  pdfTxt(doc, tHead, right - 4, ky + 4.6, {
    size: 9,
    color: [198, 216, 238]
  });
  pdfTxt(doc, pdfMoney(net), right - 4, ky + 9.8, {
    bold: true,
    size: 15,
    color: [255, 255, 255]
  });
  pdfTxt(doc, (rows.length || 0) + " حساب", M + 4, ky + 9.8, {
    size: 9,
    color: [198, 216, 238],
    align: "left"
  });
  /* عمودين */
  const top = ky + 19;
  const bottom = H - 18;
  const half = Math.ceil(rows.length / 2);
  const rightRows = rows.slice(0, half);
  const leftRows = rows.slice(half);
  /* ارتفاع الصف بيتحسب عشان الجدولين يملاوا طول الصفحة (بحد أقصى 12.5مم) */
  const maxRows = Math.max(rightRows.length, leftRows.length, 1);
  const rowH = Math.min(12.5, (bottom - top - 8) / maxRows);
  const nameSize = Math.max(8.5, Math.min(11.5, rowH * 0.92));
  const numSize = Math.max(8, Math.min(11, rowH * 0.86));
  const colRight = right,
    colLeftEdge = 108;
  const lColRight = 102,
    lColLeftEdge = M;
  const drawCol = (items, startNo, cR, cL) => {
    let y = top;
    /* ترتيب الأعمدة من اليمين: م، اسم الحساب، الرصيد */
    const numX = cL + 34;
    const nameX = cR - 9;
    const nameW = nameX - (numX + 3);
    /* عنوان الجدول */
    doc.setDrawColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
    doc.setLineWidth(0.5);
    doc.line(cL, y + 7.5, cR, y + 7.5);
    doc.setLineWidth(0.2);
    pdfTxt(doc, "م", cR - 2, y + 3.9, {
      bold: true,
      size: 8.5,
      color: PDF_MUTED
    });
    pdfTxt(doc, "اسم الحساب", nameX, y + 3.9, {
      bold: true,
      size: 9,
      color: PDF_INK
    });
    pdfTxt(doc, "الرصيد", numX, y + 3.9, {
      bold: true,
      size: 9,
      color: PDF_INK
    });
    y += 7.5;
    items.forEach((r, i) => {
      if (y + rowH > bottom) return;
      pdfTxt(doc, String(startNo + i), cR - 2, y + rowH / 2, {
        bold: true,
        size: Math.max(7.5, numSize - 1),
        color: PDF_MUTED
      });
      const nm = String(r.name || "");
      const fnm = pdfFit(doc, nm, nameW, nameSize, true, 8);
      pdfTxt(doc, fnm.text, nameX, y + rowH / 2, {
        bold: true,
        size: fnm.size,
        color: PDF_TEXT
      });
      pdfTxt(doc, pdfMoney(r.amount), numX, y + rowH / 2, {
        bold: true,
        size: numSize,
        color: PDF_TEXT
      });
      doc.setDrawColor(PDF_LINE[0], PDF_LINE[1], PDF_LINE[2]);
      doc.line(cL, y + rowH, cR, y + rowH);
      y += rowH;
    });
    return y;
  };
  drawCol(rightRows, 1, colRight, colLeftEdge);
  drawCol(leftRows, half + 1, lColRight, lColLeftEdge);
  /* فاصل بين العمودين */
  doc.setDrawColor(PDF_LINE[0], PDF_LINE[1], PDF_LINE[2]);
  doc.line(105, top, 105, bottom);
  /* الإجمالي أسفل الصفحة */
  const ty = H - 15;
  doc.setFillColor(PDF_BRICK[0], PDF_BRICK[1], PDF_BRICK[2]);
  doc.rect(M, ty, W - 2 * M, 9, "F");
  pdfTxt(doc, tTotal, right - 3, ty + 4.6, {
    bold: true,
    size: 10,
    color: [255, 255, 255]
  });
  pdfTxt(doc, pdfMoney(cd.total), M + 40, ty + 4.6, {
    bold: true,
    size: 11,
    color: [255, 255, 255]
  });
  return doc;
}
window.selimBuildCustomersPdf = buildCustomersPdf;

/* المركز المالي — نفس محرك الـPDF: صفحة طولي، الأصول يمين والخصوم وحقوق الملكية شمال */
function buildBalancePdf({
  f,
  companyName,
  periodLabel
}) {
  const doc = pdfDocNew();
  const M = 12,
    W = 210,
    H = 297;
  const right = W - M;
  const bg = f.balanceGroups || {};
  const eq = f.equityAccountRows || [];
  const capital = eq.filter(r => equityBucketOf(r) === "capital");
  const retained = eq.filter(r => equityBucketOf(r) === "retained");
  const drawings = eq.filter(r => equityBucketOf(r) === "partners");
  const sum = a => (a || []).reduce((x, r) => x + r.amount, 0);
  const strip = t => String(t || "").replace(/^[أ-ي]+ً?:\s*/, "");
  const sec = text => ({
    t: "sec",
    text
  });
  const grp = k => {
    const g = bg[k];
    if (!g || !(g.rows || []).length) return [];
    return [{
      t: "grp",
      text: g.title
    }, ...(g.rows || []).map(r => ({
      t: "it",
      name: r.name,
      v: r.amount
    })), {
      t: "sub",
      own: true,
      text: "إجمالي " + strip(g.title),
      v: g.total
    }];
  };
  const grps = keys => keys.flatMap(k => grp(k));
  const assetsRows = [sec("الأصول الثابتة"), ...((bg.noncurrent && (bg.noncurrent.rows || []).length) ? (bg.noncurrent.rows || []).map(r => ({
    t: "it",
    name: r.name,
    v: r.amount
  })) : [{
    t: "it",
    name: "لا توجد أصول ثابتة مسجّلة",
    v: null
  }]), {
    t: "sub",
    text: "إجمالي الأصول الثابتة",
    v: f.nonCurrentAssets
  }, sec("الأصول المتداولة"), ...grps(["treasury", "custody", "banks", "receivables", "supplierPrepaid", "inventory", "advances", "deposits", "otherDebtors"]), {
    t: "sub",
    text: "إجمالي الأصول المتداولة",
    v: f.currentAssets
  }, {
    t: "total",
    text: "إجمالي الأصول",
    v: (f.nonCurrentAssets || 0) + (f.currentAssets || 0)
  }];
  const capSum = sum(capital);
  const retRows = f.priorYearsRetained ? [...retained, {
    name: "أرباح محتجزة من فترات سابقة",
    amount: f.priorYearsRetained
  }] : retained.length ? retained : [{
    name: "أرباح محتجزة من سنوات سابقة",
    amount: 0
  }];
  const liabRows = [sec("الخصوم"), ...grps(["suppliersPayable", "customerPrepaidLiab", "otherCreditors"]), {
    t: "sub",
    text: "إجمالي الخصوم",
    v: f.totalLiab
  }, sec("حقوق الملكية"), {
    t: "grp",
    text: "رأس المال"
  }, ...capital.map(r => ({
    t: "it",
    name: r.name,
    v: r.amount
  })), {
    t: "sub",
    text: "إجمالي رأس المال",
    v: capSum
  }, {
    t: "grp",
    text: "أرباح محتجزة سنوات سابقة"
  }, ...retRows.map(r => ({
    t: "it",
    name: r.name,
    v: r.amount
  })), {
    t: "sub",
      own: true,
    text: "إجمالي أرباح محتجزة سنوات سابقة",
    v: sum(retained) + (f.priorYearsRetained || 0)
  }, ...(f.profitClosed ? [{
    t: "note",
    text: "ربح الفترة (" + pdfMoney(f.netProfit) + ") مقفّل على جاري الشركاء — للعلم فقط"
  }] : [{
    t: "it",
    text: "أرباح الفترة الجارية (من بداية السنة)",
    v: f.netProfit
  }]), ...(drawings.length ? [{
    t: "grp",
    text: "جاري الشركاء"
  }, ...drawings.map(r => ({
    t: "it",
    name: r.name,
    v: r.amount
  })), {
    t: "sub",
    text: "إجمالي جاري الشركاء",
    v: sum(drawings)
  }] : []), {
    t: "sub",
    text: "إجمالي حقوق الملكية",
    v: f.totalEquity
  }, {
    t: "total",
    text: "إجمالي الخصوم وحقوق الملكية",
    v: (f.totalLiab || 0) + (f.totalEquity || 0)
  }];
  /* الترويسة */
  doc.setFillColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
  doc.rect(M, M, W - 2 * M, 16, "F");
  pdfTxt(doc, companyName || "", right - 4, M + 6, {
    bold: true,
    size: 13.5,
    color: [255, 255, 255]
  });
  pdfTxt(doc, "المركز المالي", right - 4, M + 12.4, {
    size: 10.5,
    color: [214, 228, 244]
  });
  pdfTxt(doc, periodLabel || "", M + 4, M + 12.4, {
    size: 9,
    color: [198, 216, 238],
    align: "left"
  });
  const top = M + 20;
  const bottom = H - 20;
  /* 10.2: ارتفاع صف واحد موحّد في العمودين — الفراغ الزايد يقع مرة واحدة في
     آخر العمود قبل شريط الإجمالي، مش موزّع بين الصفوف. */
  const maxRows = Math.max(assetsRows.length, liabRows.length, 1);
  const rowH = Math.min(18, (bottom - top) / maxRows);
  const bodySize = Math.max(7.2, Math.min(10.4, rowH * 1.15));
  const numSize = Math.max(7, Math.min(10, rowH * 1.1));
  const AR_ORD = ["أولاً", "ثانياً", "ثالثاً", "رابعاً", "خامساً", "سادساً", "سابعاً", "ثامناً", "تاسعاً", "عاشراً", "حادي عشر", "ثاني عشر", "ثالث عشر"];
  /* 10.3: الترقيم بالترتيب المعروض فعلًا، وإجمالي مجموعة بند واحد بيتشال */
  const tidyCol = rowsAll => {
    let n = 0;
    const numbered = rowsAll.map(r => {
      /* 10.3: الترقيم بيتصفّر مع كل قسم جديد (أصول / خصوم / حقوق ملكية) */
      if (r.t === "sec") {
        n = 0;
        return r;
      }
      if (r.t !== "grp") return r;
      const base = String(r.text || "").replace(/^[^:]{0,14}:\s*/, "");
      n += 1;
      return Object.assign({}, r, {
        text: (AR_ORD[n - 1] || n + ".") + ": " + base
      });
    });
    const out = [];
    let groupsInSec = 0,
      itemsInSec = 0;
    numbered.forEach(r => {
      if (r.t === "sec") {
        groupsInSec = 0;
        itemsInSec = 0;
        out.push(r);
        return;
      }
      if (r.t === "grp") {
        groupsInSec += 1;
        out.push(r);
        return;
      }
      if (r.t === "it") {
        itemsInSec += 1;
        out.push(r);
        return;
      }
      if (r.t === "sub") {
        const a = out[out.length - 1];
        const sameVal = a && a.t === "it" && Math.abs(Number(a.v || 0) - Number(r.v || 0)) < 0.005;
        /* إجمالي مجموعة بند واحد، أو إجمالي قسم كله بند واحد = تكرار بيتشال */
        if (sameVal && (r.own || (groupsInSec <= 1 && itemsInSec <= 1))) return;
      }
      out.push(r);
    });
    return out;
  };
  const cRr = right,
    cRl = 108;
  const cLr = 102,
    cLl = M;
  const drawCol = (rowsAll, cR, cL, rh) => {
    const rowH = rh || 12;
    const bodySize = Math.max(7.2, Math.min(10.4, rowH * 1.05));
    const numSize = Math.max(7, Math.min(10, rowH));
    let y = top;
    const amtX = cL + 26;
    const nameW = cR - 2 - (cL + 28);
    /* شريط الإجمالي بيتثبّت في آخر الصفحة، والباقي من فوق */
    const lastRow = rowsAll.length && rowsAll[rowsAll.length - 1].t === "total" ? rowsAll[rowsAll.length - 1] : null;
    const rows = lastRow ? rowsAll.slice(0, -1) : rowsAll;
    rows.forEach(r => {
      if (y + rowH > bottom + 0.5) return;
      if (r.t === "sec") {
        doc.setFillColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
        doc.rect(cL, y, cR - cL, rowH, "F");
        const fs = pdfFit(doc, r.text, cR - cL - 4, bodySize + 0.4, true, 7.4);
        pdfTxt(doc, fs.text, cR - 2, y + rowH / 2, {
          bold: true,
          size: fs.size,
          color: [255, 255, 255]
        });
      } else if (r.t === "grp") {
        doc.setDrawColor(PDF_LINE[0], PDF_LINE[1], PDF_LINE[2]);
        doc.line(cL, y + rowH, cR, y + rowH);
        const fg = pdfFit(doc, r.text, cR - cL - 4, bodySize, true, 7);
        pdfTxt(doc, fg.text, cR - 2, y + rowH / 2, {
          bold: true,
          size: fg.size,
          color: PDF_TEXT
        });
      } else if (r.t === "sub") {
        doc.setFillColor(PDF_SUB_BG[0], PDF_SUB_BG[1], PDF_SUB_BG[2]);
        doc.rect(cL, y, cR - cL, rowH, "F");
        doc.setDrawColor(PDF_SUB_LINE[0], PDF_SUB_LINE[1], PDF_SUB_LINE[2]);
        doc.setLineWidth(0.25);
        doc.line(cL, y + 0.15, cR, y + 0.15);
        doc.setLineWidth(0.2);
        const fsu = pdfFit(doc, r.text, nameW, bodySize, true, 6.8);
        pdfTxt(doc, fsu.text, cR - 2, y + rowH / 2, {
          bold: true,
          size: fsu.size,
          color: PDF_SUB
        });
        if (r.v != null) pdfTxt(doc, pdfMoney(r.v), amtX, y + rowH / 2, {
          bold: true,
          size: numSize,
          color: PDF_SUB
        });
      } else if (r.t === "total") {
        doc.setFillColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
        doc.rect(cL, y, cR - cL, rowH, "F");
        const ft = pdfFit(doc, r.text, nameW, bodySize + 0.3, true, 7);
        pdfTxt(doc, ft.text, cR - 2, y + rowH / 2, {
          bold: true,
          size: ft.size,
          color: [255, 255, 255]
        });
        pdfTxt(doc, pdfMoney(r.v), amtX, y + rowH / 2, {
          bold: true,
          size: numSize + 0.3,
          color: [255, 255, 255]
        });
      } else if (r.t === "note") {
        const fn = pdfFit(doc, r.text, cR - cL - 4, bodySize - 1, false, 6.4);
        pdfTxt(doc, fn.text, cR - 2, y + rowH / 2, {
          size: fn.size,
          color: PDF_MUTED
        });
      } else {
        const nm = r.name || r.text || "";
        const fi = pdfFit(doc, nm, nameW, bodySize, true, 6.4);
        pdfTxt(doc, fi.text, cR - 2, y + rowH / 2, {
          bold: true,
          size: fi.size,
          color: PDF_TEXT
        });
        if (r.v != null) pdfTxt(doc, pdfMoney(r.v), amtX, y + rowH / 2, {
          bold: true,
          size: numSize,
          color: PDF_TEXT
        });
        doc.setDrawColor(PDF_LINE[0], PDF_LINE[1], PDF_LINE[2]);
        doc.line(cL, y + rowH, cR, y + rowH);
      }
      y += rowH;
    });
    if (lastRow) {
      const ty = y;
      doc.setFillColor(PDF_BRICK[0], PDF_BRICK[1], PDF_BRICK[2]);
      doc.rect(cL, ty, cR - cL, rowH, "F");
      const ft = pdfFit(doc, lastRow.text, nameW, bodySize + 0.3, true, 7);
      pdfTxt(doc, ft.text, cR - 2, ty + rowH / 2, {
        bold: true,
        size: ft.size,
        color: [255, 255, 255]
      });
      pdfTxt(doc, pdfMoney(lastRow.v), amtX, ty + rowH / 2, {
        bold: true,
        size: numSize + 0.3,
        color: [255, 255, 255]
      });
      y += rowH;
    }
    return y;
  };
  const colA = tidyCol(assetsRows),
    colB = tidyCol(liabRows);
  /* 10.3: العمود الأقصر بياخد صف أطول شوية عشان العمودين يقربوا من بعض في الطول،
     والإجماليات بتطلع تحت المحتوى على طول والفراغ يقع في آخر الورقة */
  const baseH = 11;
  const targetH = Math.min(bottom - top, Math.max(colA.length, colB.length) * baseH * 1.12);
  const rowHA = Math.max(9, Math.min(20, targetH / Math.max(colA.length, 1)));
  const rowHB = Math.max(9, Math.min(20, targetH / Math.max(colB.length, 1)));
  const endA = drawCol(colA, cRr, cRl, rowHA);
  const endB = drawCol(colB, cLr, cLl, rowHB);
  const contentEnd = Math.max(endA, endB);
  doc.setDrawColor(PDF_LINE[0], PDF_LINE[1], PDF_LINE[2]);
  doc.line(105, top, 105, bottom);
  const diff = f.balanceDiff || 0;
  const footY = Math.min(H - 16, contentEnd + 8);
  doc.setDrawColor(PDF_LINE[0], PDF_LINE[1], PDF_LINE[2]);
  doc.setLineWidth(0.2);
  doc.line(M, footY, right, footY);
  if (Math.abs(diff) < 0.5) {
    pdfTxt(doc, "الميزانية متوازنة", right - 3, footY + 4.5, {
      bold: true,
      size: 9.5,
      color: PDF_SUB
    });
  } else {
    pdfTxt(doc, "فرق الميزانية — محتاج مراجعة", right - 3, footY + 4.5, {
      bold: true,
      size: 9.5,
      color: [180, 71, 44]
    });
    pdfTxt(doc, pdfMoney(diff), M + 40, footY + 4.5, {
      bold: true,
      size: 9.5,
      color: [180, 71, 44]
    });
  }
  return doc;
}
window.selimBuildBalancePdf = buildBalancePdf;

/* 10.2: مولّد التقارير الجدولية — نفس محرك jsPDF. ترويسة، كروت، جدول بأعمدة
   من اليمين لليسار، وتقسيم على صفحات. كل تقرير بيبعت صفوفه بس. */
function pdfTableReport(opts) {
  const o = opts || {};
  /* 10.3: تقرير صفوفه قليلة يبقى طولي مهما طلب صاحبه — مفيش ورقة أفقي نصها أبيض */
  const rowsIn = o.rows || [];
  const shortT = rowsIn.length + (o.grand ? 1 : 0) <= 9;
  /* 10.3: تقرير قصير بأعمدة كتير (زي دخل الفروع) بيطلع A5 أفقي: عرض كفاية وطول قصير */
  const wideShort = shortT && (o.wide === true || (o.columns || []).length > 6);
  const land = (!!o.landscape && !shortT) || wideShort;
  const doc = o.doc || pdfDocNew(land ? "landscape" : "portrait", shortT ? "a5" : "a4");
  if (o.doc && o.appendPage) {
    if (land) doc.addPage("a4", "landscape");
    else if (shortT) doc.addPage("a5", "portrait");
    else doc.addPage("a4", "portrait");
  }
  const W = wideShort ? 210 : shortT ? 148 : land ? 297 : 210;
  const H = wideShort ? 148 : shortT ? 210 : land ? 210 : 297;
  const M = 12;
  const right = W - M;
  /* 10.3: في التقارير القصيرة عمود الملاحظة بياخد عرض على الفاضي ونصه بيتقص —
     بنشيله من الورق (الملاحظات فضلها في الشاشة) */
  const cols = (o.columns || []).filter(c => !(shortT && c.key === "note"));
  const rows = o.rows || [];
  /* التقارير القصيرة بتتمدّد لحد ما تملأ الصفحة، والطويلة تفضل ٨مم وتتقسم صفحات */
  const rowCount0 = rows.length + (o.grand ? 1 : 0);
  const avail0 = H - 14 - (M + 17 + 4 + ((o.kpis || []).length ? 19 : 0) + 8);
  const shortTable = shortT;
  const rowH = o.rowH || (wideShort ? Math.min(16, (avail0 - 2) / Math.max(rowCount0, 1)) : shortTable ? 15 : Math.min(13, Math.max(5.5, (avail0 - 1.5) / Math.max(rowCount0, 1))));
  const headH = 8;
  const totalW = right - M;
  const fixedW = cols.reduce((s2, c) => s2 + (c.w || 0), 0);
  const flexCount = cols.filter(c => !c.w).length || 1;
  const scaleW = Math.min(1, (totalW - 10) / Math.max(fixedW + 10, 1));
  const flexW = Math.max(16, (totalW - fixedW * scaleW) / flexCount);
  let xc = right;
  const pos = cols.map(c => {
    const w = c.w ? c.w * scaleW : flexW;
    const p = {
      xr: xc,
      xl: xc - w,
      w
    };
    xc -= w;
    return p;
  });
  const colX = (i, align) => {
    const p = pos[i];
    if (align === "left") return p.xl + 2;
    if (align === "center") return (p.xl + p.xr) / 2;
    return p.xr - 2;
  };
  const kpis = o.kpis || [];
  const bottom = H - 14;
  const drawTop = first => {
    doc.setFillColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
    doc.rect(M, M, totalW, first ? 17 : 12, "F");
    pdfTxt(doc, o.companyName || "", right - 4, M + (first ? 6.5 : 5), {
      bold: true,
      size: first ? 13.5 : 10.5,
      color: [255, 255, 255]
    });
    pdfTxt(doc, o.title || "", right - 4, M + (first ? 13 : 10), {
      size: first ? 10.5 : 8.6,
      color: [214, 228, 244]
    });
    if (o.subtitle) {
      const fsb = pdfFit(doc, o.subtitle, totalW * 0.55, first ? 9 : 8.2, false, 6.6);
      pdfTxt(doc, fsb.text, M + 4, M + (first ? 13 : 10), {
      size: fsb.size,
      color: [198, 216, 238],
      align: "left"
    });
    }
    let y = M + (first ? 17 : 12) + 4;
    if (first && kpis.length) {
      const n = kpis.length;
      const gap = 3;
      const bw = (totalW - gap * (n - 1)) / n;
      kpis.forEach((k, i) => {
        const bx = right - i * (bw + gap) - bw;
        doc.setDrawColor(PDF_LINE[0], PDF_LINE[1], PDF_LINE[2]);
        doc.setLineWidth(0.2);
        doc.rect(bx, y, bw, 15, "S");
        pdfTxt(doc, k.label || "", bx + bw - 3, y + 4.4, {
          size: 8,
          color: PDF_MUTED
        });
        pdfTxt(doc, String(k.value == null ? "" : k.value), bx + bw - 3, y + 9.6, {
          bold: true,
          size: 11,
          color: PDF_INK
        });
        if (k.sub) pdfTxt(doc, k.sub, bx + bw - 3, y + 13.4, {
          size: 7.2,
          color: PDF_MUTED
        });
      });
      y += 19;
    }
    return y;
  };
  const drawThead = y => {
    /* 10.3: الورقة بيضاء بالكامل — رأس الجدول خط كحلي تحت النص، من غير تعبئة */
    doc.setDrawColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
    doc.setLineWidth(0.5);
    doc.line(M, y + headH, right, y + headH);
    doc.setLineWidth(0.2);
    cols.forEach((c, i) => {
      const fh = pdfFit(doc, c.label || "", pos[i].w - 3, shortTable ? 7 : 8.6, true, 5.4);
      pdfTxt(doc, fh.text, colX(i, c.align || "right"), y + headH / 2, {
        bold: true,
        size: fh.size,
        color: PDF_INK,
        align: c.align || "right"
      });
    });
    return y + headH;
  };
  let y = drawThead(drawTop(true));
  if (shortTable || wideShort) {
    /* البلوك بيتوسّط رأسيًا: الفراغ فوق وتحت بالتساوي بدل ما يبان فاضي تحت */
    const blockH0 = rows.length * rowH + (o.grand ? rowH : 0);
    const gap0 = bottom - y - blockH0;
    if (gap0 > 4) y += Math.min(gap0 / 2, wideShort ? 2 : 10);
  }
  const newPage = () => {
    doc.addPage();
    y = drawThead(drawTop(false));
  };
  const cellFont = Math.max(5.8, Math.min(wideShort ? 7.6 : shortTable ? 8.4 : 9.4, rowH * (shortTable ? 0.58 : 1.12)));
  const drawCells = (r, navy, tint) => {
    const isGrand = r.k === "grand" || r.hi;
    if (isGrand) {
      doc.setFillColor(PDF_BRICK[0], PDF_BRICK[1], PDF_BRICK[2]);
      doc.rect(M, y, totalW, rowH, "F");
    } else if (navy) {
      doc.setFillColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
      doc.rect(M, y, totalW, rowH, "F");
    } else if (r.k === "tot") {
      /* 10.3: الإجمالي الفرعي بقى ليه خلفية طوبي فاتح جدًا ونص كحلي غامق */
      doc.setFillColor(PDF_SUB_BG[0], PDF_SUB_BG[1], PDF_SUB_BG[2]);
      doc.rect(M, y, totalW, rowH, "F");
      doc.setDrawColor(PDF_SUB_LINE[0], PDF_SUB_LINE[1], PDF_SUB_LINE[2]);
      doc.setLineWidth(0.25);
      doc.line(M, y + 0.15, right, y + 0.15);
      doc.setLineWidth(0.2);
    }
    const col0 = isGrand || navy ? [255, 255, 255] : r.k === "tot" ? PDF_SUB : PDF_TEXT;
    let firstNum = cols.findIndex(c => c.kind === "num" || c.kind === "pct");
    if (firstNum < 0) firstNum = cols.length;
    cols.forEach((c, i) => {
      const cells = r.cells || {};
      let val = cells[c.key];
      if (val == null || val === "") return;
      val = String(val);
      const ax = colX(i, c.align || (c.kind === "idx" ? "right" : "right"));
      const isTxt = c.kind === "txt";
      const maxW = pos[i].w - (isTxt ? 6 : 3);
      const baseFont = isTxt ? cellFont * 0.94 : cellFont;
      const f = pdfFit(doc, val, maxW, baseFont, isGrand || navy || r.k === "tot", isTxt ? 5.2 : wideShort ? 5.2 : 6.4);
      /* 10.3: الأحمر على الأرقام بس، مش على اسم البند */
      const isNumCell = c.kind === "num" || c.kind === "pct";
      const col = !isGrand && !navy && r.neg && isNumCell ? [180, 71, 44] : col0;
      pdfTxt(doc, f.text, ax, y + rowH / 2, {
        bold: isGrand || navy || r.k === "tot" || String(val).length <= 34,
        size: f.size,
        color: col,
        align: c.align || "right"
      });
    });
  };
  /* 10.3: لو الجدول لسه محتاج أكتر من صفحة، بيتقسم بالتساوي مش ١٧ و٣ */
  const rowsNeededH = rows.length * rowH + (o.grand ? rowH : 0);
  const pagesNeeded = Math.max(1, Math.ceil(rowsNeededH / Math.max(1, bottom - (M + 21 + ((o.kpis || []).length ? 19 : 0) + 8))));
  const rowsPerPage = pagesNeeded > 1 ? Math.ceil(rows.length / pagesNeeded) : 0;
  let drawnOnPage = 0;
  rows.forEach((r, rowIdx) => {
    const kind = r.k || "it";
    if (rowsPerPage && drawnOnPage >= rowsPerPage && rowIdx < rows.length) {
      newPage();
      drawnOnPage = 0;
    }
    drawnOnPage += 1;
    /* صفوف الملاحظات: نص طويل بيتلفّ على كام سطر بارتفاع متغيّر */
    if (kind === "note") {
      const maxW = totalW - 10;
      const words = String(r.text || "").split(" ");
      const lines = [];
      let cur = "";
      words.forEach(w => {
        const t = cur ? cur + " " + w : w;
        if (pdfTextW(doc, t, 8, false) > maxW && cur) {
          lines.push(cur);
          cur = w;
        } else {
          cur = t;
        }
      });
      if (cur) lines.push(cur);
      const h = Math.max(6, lines.length * 4.6 + 2);
      if (y + h > bottom) newPage();
      lines.forEach((ln, li) => pdfTxt(doc, ln, right - 3, y + 2.6 + li * 4.6, {
        size: 8,
        color: PDF_INK
      }));
      y += h;
      return;
    }
    if (y + rowH > bottom) newPage();
    /* عنوان قسم مايتسابش لوحده في آخر الصفحة */
    if (kind === "sec" && y + rowH * 2.6 > bottom) newPage();
    if (kind === "sec") {
      doc.setFillColor(PDF_INK[0], PDF_INK[1], PDF_INK[2]);
      doc.rect(M, y, totalW, rowH, "F");
      const f = pdfFit(doc, r.label || r.text || "", totalW - 6, Math.min(shortTable ? 12.5 : 10, rowH * 1.2), true, 7.4);
      pdfTxt(doc, f.text, right - 3, y + rowH / 2, {
        bold: true,
        size: f.size,
        color: [255, 255, 255]
      });
    } else if (kind === "tot" || kind === "grand") {
      drawCells(r, kind === "grand" || r.hi, true);
    } else {
      drawCells(r, false, r.tint);
      doc.setDrawColor(PDF_LINE[0], PDF_LINE[1], PDF_LINE[2]);
      doc.line(M, y + rowH, right, y + rowH);
    }
    y += rowH;
  });
  if (o.grand) {
    if (y + rowH > bottom) newPage();
    drawCells(o.grand, true, true);
    y += rowH;
  }
  const total = doc.getNumberOfPages();
  for (let p2 = 1; p2 <= total; p2++) {
    doc.setPage(p2);
    pdfTxt(doc, "صفحة " + p2 + " من " + total, right - 4, H - 7, {
      size: 8,
      color: PDF_MUTED
    });
    if (o.footNote) pdfTxt(doc, o.footNote, M + 4, H - 7, {
      size: 8,
      color: PDF_MUTED,
      align: "left"
    });
  }
  return doc;
}
/* قائمة الدخل — نفس صفوف مستند الطباعة بس مرسومة بالكود */
function buildIncomePdf({
  f,
  title,
  periodLabel,
  sourceLabel,
  companyName,
  partners,
  doc,
  appendPage
}) {
  const ns = f.netSales || 0;
  const pctOf = v => ns ? (v / ns * 100).toFixed(1) + "%" : "";
  const rows = [];
  const sec = label => rows.push({
    k: "sec",
    label
  });
  const item = (label, val, showPct, idx) => rows.push({
    k: "it",
    neg: val < 0,
    cells: {
      idx: idx || "",
      label,
      val: pdfMoney(val),
      pct: showPct ? pctOf(val) : ""
    }
  });
  const tot = (label, val, hi) => rows.push({
    k: hi ? "grand" : "tot",
    cells: {
      label,
      val: pdfMoney(val),
      pct: pctOf(val)
    }
  });
  sec("الإيرادات");
  item("إجمالي المبيعات", f.grossSales, true, "1");
  item("(−) مردودات المبيعات", -Math.abs(f.salesReturns || 0), true, "2");
  item("(−) خصومات مسموح بها", -Math.abs(f.salesDiscounts || 0), true, "3");
  tot("صافي المبيعات", f.netSales);
  sec("تكلفة البضاعة المباعة");
  item("مخزون بداية الفترة", f.openInv, false, "");
  item("(+) المشتريات", f.purchases, false, "");
  item("(−) مخزون آخر الفترة", -Math.abs(f.closingInventory || 0), false, "");
  tot("إجمالي تكلفة البضاعة المباعة", f.cogs);
  tot("إجمالي الربح", f.grossProfit, true);
  sec("المصروفات التشغيلية");
  (f.opexRows || []).forEach((r, i) => item(r.name, r.amount, true, String(i + 1)));
  tot("إجمالي المصروفات", f.opex);
  tot("صافي الربح التشغيلي", f.operatingProfit, true);
  if ((f.otherIncomeRows || []).length || f.otherExpense || f.tax) {
    sec("بنود أخرى");
    (f.otherIncomeRows || []).forEach((r, i) => item(r.name, r.amount, false, String(i + 1)));
    if (f.otherExpense) item("مصروفات أخرى", -Math.abs(f.otherExpense), false, "");
    if (f.tax) item("ضريبة الدخل", -Math.abs(f.tax), false, "");
  }
  if (partners && partners.length) {
    sec("توزيع الأرباح على الشركاء");
    partners.forEach((p2, i) => item(p2.name, f.netProfit * p2.pct, false, String(i + 1)));
    tot("إجمالي الموزّع على الشركاء", (partners || []).reduce((s2, p2) => s2 + f.netProfit * p2.pct, 0));
  }
  return pdfTableReport({
    doc,
    appendPage,
    companyName,
    title: title || "قائمة الدخل",
    subtitle: [periodLabel, sourceLabel].filter(Boolean).join(" — "),
    kpis: [{
      label: "صافي المبيعات",
      value: pdfMoney(f.netSales),
      sub: "إجمالي المبيعات " + pdfMoney(f.grossSales)
    }, {
      label: "إجمالي الربح",
      value: pdfMoney(f.grossProfit),
      sub: pctOf(f.grossProfit) + " من صافي المبيعات"
    }, {
      label: "الربح التشغيلي",
      value: pdfMoney(f.operatingProfit),
      sub: pctOf(f.operatingProfit) + " من صافي المبيعات"
    }, {
      label: "صافي الربح",
      value: pdfMoney(f.netProfit),
      sub: pctOf(f.netProfit) + " من صافي المبيعات"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "label",
      label: "البيان",
      kind: "txt"
    }, {
      key: "val",
      label: "القيمة ج.م",
      w: 34,
      kind: "num"
    }, {
      key: "pct",
      label: "النسبة",
      w: 20,
      kind: "pct"
    }],
    grand: {
      k: "grand",
      cells: {
        label: "صافي الربح",
        val: pdfMoney(f.netProfit),
        pct: pctOf(f.netProfit)
      }
    },
    rows
  });
}

/* لوحة القيادة — نفس جدول الأداء الشهري مرسوم بالكود */
function buildHomePdf({
  company,
  year,
  monthly,
  activeMonths,
  annual,
  notes,
  recs,
  doc,
  appendPage
}) {
  const pct = v => (v * 100).toFixed(1) + "%";
  const rows = [];
  (monthly || []).forEach(m => {
    if (m.empty) return;
    rows.push({
      k: "it",
      neg: m.netProfit < 0,
      cells: {
        month: m.name,
        gross: pdfMoney(m.grossSales),
        net: pdfMoney(m.netSales),
        gp: pdfMoney(m.grossProfit),
        gmp: pct(m.grossMargin || 0),
        opex: pdfMoney(m.opex),
        op: pdfMoney(m.operatingProfit),
        np: pdfMoney(m.netProfit),
        nmp: pct(m.netMargin || 0),
        pur: pdfMoney(m.purchases)
      }
    });
  });
  rows.push({
    k: "grand",
    cells: {
      month: "الإجمالي",
      gross: pdfMoney(annual.grossSales),
      net: pdfMoney(annual.netSales),
      gp: pdfMoney(annual.grossProfit),
      gmp: pct(annual.grossMargin || 0),
      opex: pdfMoney(annual.opex),
      op: pdfMoney(annual.operatingProfit),
      np: pdfMoney(annual.netProfit),
      nmp: pct(annual.netMargin || 0),
      pur: pdfMoney(annual.purchases)
    }
  });
  if ((notes || []).length) {
    rows.push({
      k: "sec",
      label: "ملاحظات على الأداء الشهري"
    });
    notes.forEach(n => rows.push({
      k: "note",
      text: typeof n === "string" ? n : n.text
    }));
  }
  if ((recs || []).length) {
    rows.push({
      k: "sec",
      label: "التوصيات"
    });
    recs.forEach(t => rows.push({
      k: "note",
      text: typeof t === "string" ? t : String(t)
    }));
  }
  /* لوحة القيادة صفحة واحدة: بنحسب ارتفاع الصف عشان كل حاجة تدخل في ورقة واحدة */
  const rowCount = (monthly || []).filter(m => !m.empty).length + 1 + ((notes || []).length ? 1 : 0) + ((recs || []).length ? 1 : 0) + (notes || []).length + (recs || []).length;
  const availH = 210 - 14 - (12 + 17 + 4 + 19 + 8);
  const fitRowH = Math.max(5.4, Math.min(8, availH / Math.max(rowCount, 1)));
  return pdfTableReport({
    doc,
    appendPage,
    rowH: fitRowH,
    landscape: true,
    companyName: (company && (company.legalName || company.name)) || "",
    title: "لوحة القيادة — الأداء الشهري " + year,
    subtitle: "الفترة: " + (activeMonths && activeMonths.length ? activeMonths[0].name + " – " + activeMonths[activeMonths.length - 1].name + " " + year + " · " + activeMonths.length + " شهر" : year),
    kpis: [{
      label: "صافي المبيعات",
      value: pdfMoney(annual.netSales),
      sub: (activeMonths || []).length + " شهر"
    }, {
      label: "إجمالي الربح",
      value: pdfMoney(annual.grossProfit),
      sub: "هامش " + pct(annual.grossMargin || 0)
    }, {
      label: "المصروفات",
      value: pdfMoney(annual.opex),
      sub: annual.netSales ? pct(annual.opex / annual.netSales) + " من المبيعات" : ""
    }, {
      label: "صافي الربح",
      value: pdfMoney(annual.netProfit),
      sub: "هامش " + pct(annual.netMargin || 0)
    }],
    columns: [{
      key: "month",
      label: "الشهر",
      w: 24,
      kind: "txt"
    }, {
      key: "gross",
      label: "المبيعات",
      kind: "num"
    }, {
      key: "net",
      label: "صافي المبيعات",
      kind: "num"
    }, {
      key: "gp",
      label: "إجمالي الربح",
      kind: "num"
    }, {
      key: "gmp",
      label: "هامش الإجمالي",
      w: 21,
      kind: "pct"
    }, {
      key: "opex",
      label: "المصروفات",
      kind: "num"
    }, {
      key: "op",
      label: "ربح التشغيل",
      kind: "num"
    }, {
      key: "np",
      label: "صافي الربح",
      kind: "num"
    }, {
      key: "nmp",
      label: "هامش الصافي",
      w: 21,
      kind: "pct"
    }, {
      key: "pur",
      label: "المشتريات",
      kind: "num"
    }],
    rows
  });
}
window.selimBuildHomePdf = buildHomePdf;

/* ===== 10.2: تقارير الجداول النصية ===== */
const pdfPct = v => (v == null || isNaN(v) ? "" : (v * 100).toFixed(1) + "%");

function buildDebtorsTopPdf({
  report,
  companyName,
  year,
  doc,
  appendPage
}) {
  const rows = (report.rows || []).map((r, i) => ({
    k: "it",
    cells: {
      idx: String(i + 1),
      name: r.name,
      debt: pdfMoney(r.debt),
      pct: pdfPct(r.pctOfTotal),
      note: r.note || ""
    }
  }));
  return pdfTableReport({
    doc,
    appendPage,
    landscape: true,
    companyName,
    title: "أكبر العملاء مديونية " + year,
    subtitle: "كما في " + (report.asOfLabel || "") + " · " + (report.rows || []).length + " عميل",
    kpis: [{
      label: "إجمالي مديونية العملاء",
      value: pdfMoney(report.totalDebtAll),
      sub: "كل العملاء"
    }, {
      label: "أكبر " + (report.rows || []).length + " عميل",
      value: pdfMoney(report.totals ? report.totals.debt : 0),
      sub: "نسبتهم " + pdfPct(report.totals ? report.totals.pctOfTotal : 0) + " من الإجمالي"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "العميل",
      w: 58,
      kind: "txt"
    }, {
      key: "debt",
      label: "المديونية ج.م",
      w: 32,
      kind: "num"
    }, {
      key: "pct",
      label: "النسبة من الإجمالي",
      w: 30,
      kind: "pct"
    }, {
      key: "note",
      label: "الملاحظة",
      kind: "txt"
    }],
    rows,
    grand: {
      k: "grand",
      cells: {
        name: "إجمالي أكبر " + (report.rows || []).length + " عميل",
        debt: pdfMoney(report.totals ? report.totals.debt : 0),
        pct: pdfPct(report.totals ? report.totals.pctOfTotal : 0)
      }
    }
  });
}

/* 10.5: الأصول الثابتة وحركتها — تكلفة ومجمع إهلاك وصافي القيمة الدفترية */
function buildFixedAssetsPdf({
  fa,
  companyName,
  year,
  doc,
  appendPage
}) {
  const f = fa || {};
  const cost = f.cost || [];
  const acc = f.acc || [];
  const tc = f.totalCost || {};
  const ta = f.totalAcc || {};
  const nb = f.netBook || {};
  const cellsOf = r => ({
    name: r.name || "",
    open: pdfMoney(r.open || 0),
    add: pdfMoney(r.add || 0),
    ded: pdfMoney(r.ded || 0),
    close: pdfMoney(r.close || 0)
  });
  const rows = [];
  rows.push({
    k: "sec",
    label: "تكلفة الأصول الثابتة"
  });
  cost.forEach((r, i) => rows.push({
    k: "it",
    cells: Object.assign({
      idx: String(i + 1)
    }, cellsOf(r))
  }));
  rows.push({
    k: "tot",
    cells: Object.assign({}, cellsOf(tc), {
      name: "إجمالي التكلفة"
    })
  });
  rows.push({
    k: "sec",
    label: "مجمع الإهلاك"
  });
  acc.forEach((r, i) => rows.push({
    k: "it",
    cells: Object.assign({
      idx: String(i + 1)
    }, cellsOf(r))
  }));
  rows.push({
    k: "tot",
    cells: Object.assign({}, cellsOf(ta), {
      name: "إجمالي مجمع الإهلاك"
    })
  });
  return pdfTableReport({
    doc,
    appendPage,
    wide: true,
    companyName,
    title: "الأصول الثابتة وحركتها " + year,
    subtitle: "حركة السنة المالية",
    kpis: [{
      label: "إجمالي التكلفة",
      value: pdfMoney(tc.close || 0),
      sub: "آخر الفترة"
    }, {
      label: "مجمع الإهلاك",
      value: pdfMoney(ta.close || 0),
      sub: "آخر الفترة"
    }, {
      label: "صافي القيمة الدفترية",
      value: pdfMoney(nb.close || 0),
      sub: "التكلفة − المجمع"
    }, {
      label: "مصروف الإهلاك",
      value: pdfMoney(f.depExpense || 0),
      sub: "خلال السنة"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "الأصل / الحساب",
      w: 62,
      kind: "txt"
    }, {
      key: "open",
      label: "افتتاحي",
      w: 26,
      kind: "num"
    }, {
      key: "add",
      label: "إضافات",
      w: 26,
      kind: "num"
    }, {
      key: "ded",
      label: "استهلاكات",
      w: 26,
      kind: "num"
    }, {
      key: "close",
      label: "إقفالي",
      w: 26,
      kind: "num"
    }],
    rows,
    grand: {
      k: "grand",
      cells: {
        name: "صافي القيمة الدفترية",
        close: pdfMoney(nb.close || 0)
      }
    }
  });
}
window.selimBuildFixedAssetsPdf = buildFixedAssetsPdf;

/* 10.5: الزكاة — وعاء ونصاب وحصة كل شريك والمستحق */
function buildZakatPdf({
  zk,
  companyName,
  year,
  doc,
  appendPage
}) {
  const z = zk || {};
  const list = z.partners || [];
  const rows = list.map((p2, i) => ({
    k: "it",
    cells: {
      idx: String(i + 1),
      name: p2.name || "",
      pct: pdfPct(p2.pct),
      amount: pdfMoney(p2.amount || 0),
      share: pdfMoney(p2.share || 0),
      current: pdfMoney(p2.current || 0),
      due: pdfMoney(p2.due || 0)
    }
  }));
  return pdfTableReport({
    doc,
    appendPage,
    companyName,
    title: "حساب الزكاة " + year,
    subtitle: "وعاء الزكاة والنصاب والمستحق على كل شريك",
    kpis: [{
      label: "وعاء الزكاة",
      value: pdfMoney(z.base || 0),
      sub: "الأصول − الخصوم"
    }, {
      label: "النصاب",
      value: pdfMoney(z.nisab || 0),
      sub: "سعر الذهب × 85 جم"
    }, {
      label: "المستحق",
      value: pdfMoney(z.totalDue || 0),
      sub: "على الشركاء"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "الشريك",
      w: 50,
      kind: "txt"
    }, {
      key: "pct",
      label: "النسبة",
      w: 18,
      kind: "pct"
    }, {
      key: "amount",
      label: "رأس ماله",
      w: 28,
      kind: "num"
    }, {
      key: "share",
      label: "حصته من الوعاء",
      w: 32,
      kind: "num"
    }, {
      key: "current",
      label: "جاري الشريك",
      w: 28,
      kind: "num"
    }, {
      key: "due",
      label: "الزكاة المستحقة",
      w: 30,
      kind: "num"
    }],
    rows,
    grand: {
      k: "grand",
      cells: {
        name: "إجمالي الزكاة المستحقة",
        due: pdfMoney(z.totalDue || 0)
      }
    }
  });
}
window.selimBuildZakatPdf = buildZakatPdf;

/* 10.6: قائمة توزيع الأرباح — نفس أعمدة مستند الشاشة، مرسومة بالكود */
function buildProfitDistPdf({
  dist,
  upTo,
  companyName,
  year,
  doc,
  appendPage
}) {
  const d = dist || {};
  const list = d.partners || [];
  const t = d.totals || {};
  const rows = list.map((p2, i) => ({
    k: "it",
    cells: {
      idx: String(i + 1),
      name: p2.name || "",
      capital: pdfMoney(p2.capital || 0),
      pct: pdfPct(p2.pct || 0),
      share: pdfMoney(p2.profitShare || 0),
      bal: pdfMoney(p2.currentBal || 0),
      net: pdfMoney(p2.net || 0)
    }
  }));
  (d.warnings || []).forEach(w => rows.push({
    k: "note",
    text: "تنبيه: " + w
  }));
  return pdfTableReport({
    doc,
    appendPage,
    companyName,
    title: "قائمة توزيع الأرباح " + year,
    subtitle: "التوزيع بنسبة رأس المال" + (upTo ? " — حتى نهاية " + upTo : ""),
    kpis: [{
      label: "صافي ربح السنة",
      value: pdfMoney(d.netProfit || 0),
      sub: "القابل للتوزيع"
    }, {
      label: "رأس المال",
      value: pdfMoney(t.capital || 0),
      sub: list.length + " شريك"
    }, {
      label: "أنصبة الشركاء",
      value: pdfMoney(t.profitShare || 0),
      sub: "من ربح السنة"
    }, {
      label: "إجمالي المستحق",
      value: pdfMoney(t.net || 0),
      sub: "نصيب + جاري"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "الشريك",
      w: 46,
      kind: "txt"
    }, {
      key: "capital",
      label: "رأس المال",
      w: 28,
      kind: "num"
    }, {
      key: "pct",
      label: "النسبة",
      w: 16,
      kind: "pct"
    }, {
      key: "share",
      label: "نصيبه من الربح",
      w: 30,
      kind: "num"
    }, {
      key: "bal",
      label: "جاري الشريك",
      w: 28,
      kind: "num"
    }, {
      key: "net",
      label: "الإجمالي",
      w: 28,
      kind: "num"
    }],
    rows,
    grand: {
      k: "grand",
      cells: {
        name: "الإجمالي",
        capital: pdfMoney(t.capital || 0),
        pct: "100%",
        share: pdfMoney(t.profitShare || 0),
        bal: pdfMoney(t.currentBal || 0),
        net: pdfMoney(t.net || 0)
      }
    }
  });
}
window.selimBuildProfitDistPdf = buildProfitDistPdf;

/* 10.6: قائمة التغير في حقوق الملكية — رصيد أول المدة والحركة والرصيد الإقفالي */
function buildEquityPdf({
  rows: allRows,
  opening,
  f,
  profitClosed,
  periodLabel,
  companyName,
  year,
  doc,
  appendPage
}) {
  const figs = f || {};
  const openMap = opening || {};
  const eq = (allRows || []).filter(r => r.category === "equity");
  const profitAdd = profitClosed ? 0 : figs.netProfit || 0;
  const closingOf = r => figs.val ? figs.val(r) : 0;
  let totalOpening = 0;
  let totalClosing = 0;
  const rows = eq.map((r, i) => {
    const open = Number(openMap[r.id] || 0);
    const close = closingOf(r);
    totalOpening += open;
    totalClosing += close;
    return {
      k: "it",
      neg: close - open < 0,
      cells: {
        idx: String(i + 1),
        name: r.name || "",
        open: pdfMoney(open),
        move: pdfMoney(close - open),
        close: pdfMoney(close)
      }
    };
  });
  rows.push({
    k: "it",
    cells: {
      name: "صافي ربح الفترة" + (profitClosed ? " (مُقفَّل على جاري الشركاء)" : ""),
      open: "",
      move: pdfMoney(profitAdd),
      close: pdfMoney(profitAdd)
    }
  });
  return pdfTableReport({
    doc,
    appendPage,
    companyName,
    title: "قائمة التغير في حقوق الملكية " + year,
    subtitle: periodLabel || "",
    rowH: Math.min(22, Math.max(15, 118 / Math.max(rows.length + 1, 1))),
    kpis: [{
      label: "رصيد أول الفترة",
      value: pdfMoney(totalOpening),
      sub: "حقوق الملكية"
    }, {
      label: "الحركة",
      value: pdfMoney(totalClosing - totalOpening + profitAdd),
      sub: "خلال الفترة"
    }, {
      label: "رصيد آخر الفترة",
      value: pdfMoney(totalClosing + profitAdd),
      sub: "إقفالي"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "البند",
      w: 58,
      kind: "txt"
    }, {
      key: "open",
      label: "رصيد أول الفترة",
      w: 34,
      kind: "num"
    }, {
      key: "move",
      label: "الحركة",
      w: 30,
      kind: "num"
    }, {
      key: "close",
      label: "رصيد آخر الفترة",
      w: 34,
      kind: "num"
    }],
    rows,
    grand: {
      k: "grand",
      cells: {
        name: "الإجمالي",
        open: pdfMoney(totalOpening),
        move: pdfMoney(totalClosing - totalOpening + profitAdd),
        close: pdfMoney(totalClosing + profitAdd)
      }
    }
  });
}
window.selimBuildEquityPdf = buildEquityPdf;


/* 10.4: أرباح وزكاة الشركاء — جدول واحد بنفس المحرك */
function buildPartnersPdf({
  rep,
  companyName,
  year,
  doc,
  appendPage
}) {
  const list = (rep && rep.partners) || [];
  const t = (rep && rep.totals) || {};
  const rows = list.map((p2, i) => ({
    k: "it",
    cells: {
      idx: String(i + 1),
      name: p2.name || "",
      pct: pdfPct(p2.pct),
      share: pdfMoney(p2.profitShare),
      bal: pdfMoney(p2.currentBal),
      manual: pdfMoney(p2.manual),
      net: pdfMoney(p2.net),
      zakat: pdfMoney(p2.zakat)
    }
  }));
  return pdfTableReport({
    doc,
    appendPage,
    companyName,
    title: "أرباح وزكاة الشركاء " + year,
    subtitle: "توزيع أرباح السنة والزكاة المستحقة على كل شريك",
    kpis: [{
      label: "عدد الشركاء",
      value: String(list.length),
      sub: "شركاء الشركة"
    }, {
      label: "إجمالي الأنصبة",
      value: pdfMoney(t.profitShare || 0),
      sub: "من أرباح السنة"
    }, {
      label: "إجمالي الزكاة",
      value: pdfMoney(t.zakat || 0),
      sub: "على الشركاء"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "الشريك",
      w: 48,
      kind: "txt"
    }, {
      key: "pct",
      label: "النسبة",
      w: 18,
      kind: "pct"
    }, {
      key: "share",
      label: "نصيبه من الربح",
      w: 30,
      kind: "num"
    }, {
      key: "bal",
      label: "رصيده الجاري",
      w: 30,
      kind: "num"
    }, {
      key: "manual",
      label: "تسويات",
      w: 24,
      kind: "num"
    }, {
      key: "net",
      label: "الصافي",
      w: 28,
      kind: "num"
    }, {
      key: "zakat",
      label: "الزكاة",
      w: 24,
      kind: "num"
    }],
    rows,
    grand: {
      k: "grand",
      cells: {
        name: "الإجمالي",
        pct: pdfPct(t.pct != null ? t.pct : 1),
        share: pdfMoney(t.profitShare || 0),
        bal: pdfMoney(t.currentBal || 0),
        manual: pdfMoney(t.manual || 0),
        net: pdfMoney(t.net || 0),
        zakat: pdfMoney(t.zakat || 0)
      }
    }
  });
}
window.selimBuildPartnersPdf = buildPartnersPdf;

function buildDebtorsComparePdf({
  cmp,
  companyName,
  doc,
  appendPage
}) {
  const rows = (cmp.rows || []).map((r, i) => ({
    k: "it",
    neg: r.diff < 0,
    cells: {
      idx: String(i + 1),
      name: r.name,
      a: pdfMoney(r.debtA),
      b: pdfMoney(r.debtB),
      diff: pdfMoney(r.diff),
      chg: r.pctChange == null ? "جديد" : pdfPct(r.pctChange),
      note: r.note || ""
    }
  }));
  const t = cmp.totals || {};
  return pdfTableReport({
    doc,
    appendPage,
    landscape: true,
    companyName,
    title: "مقارنة أكبر العملاء مديونية",
    subtitle: (cmp.labelA || "") + " مقابل " + (cmp.labelB || ""),
    kpis: [{
      label: "مديونية " + (cmp.labelA || ""),
      value: pdfMoney(cmp.totalA),
      sub: "كل العملاء"
    }, {
      label: "مديونية " + (cmp.labelB || ""),
      value: pdfMoney(cmp.totalB),
      sub: "كل العملاء"
    }, {
      label: "فرق أكبر " + (cmp.rows || []).length + " عميل",
      value: pdfMoney(t.diff || 0),
      sub: "بين الفترتين"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "العميل",
      w: 58,
      kind: "txt"
    }, {
      key: "a",
      label: cmp.labelA || "الفترة الأولى",
      w: 30,
      kind: "num"
    }, {
      key: "b",
      label: cmp.labelB || "الفترة الثانية",
      w: 30,
      kind: "num"
    }, {
      key: "diff",
      label: "الفرق",
      w: 28,
      kind: "num"
    }, {
      key: "chg",
      label: "التغير",
      w: 22,
      kind: "pct"
    }, {
      key: "note",
      label: "الحالة",
      kind: "txt"
    }],
    rows,
    grand: {
      k: "grand",
      cells: {
        name: "إجمالي المديونية",
        a: pdfMoney(cmp.totalA),
        b: pdfMoney(cmp.totalB),
        diff: pdfMoney((cmp.totals || {}).diff || 0),
        chg: ""
      }
    }
  });
}

function buildExpenseReviewPdf({
  rep,
  companyName,
  year,
  doc,
  appendPage
}) {
  const rows = (rep.rows || []).map((r, i) => ({
    k: "it",
    cells: {
      idx: String(i + 1),
      name: r.name,
      total: pdfMoney(r.total),
      pctSales: pdfPct(r.pctOfSales),
      pctExp: pdfPct(r.pctOfExpense),
      trend: r.trendPct == null ? "—" : Math.abs(r.trendPct) < 0.005 ? "مطابق" : (r.trendPct > 0 ? "+" : "") + pdfPct(r.trendPct),
      note: r.note || ""
    }
  }));
  return pdfTableReport({
    doc,
    appendPage,
    landscape: true,
    companyName,
    title: "مقارنة المصروفات بالمبيعات " + year,
    subtitle: rep.yearLabel || "",
    kpis: [{
      label: "إجمالي المبيعات",
      value: pdfMoney(rep.totalSales),
      sub: rep.monthCount + " شهر"
    }, {
      label: "إجمالي المصروفات",
      value: pdfMoney(rep.totalExpense),
      sub: ""
    }, {
      label: "نسبة المصروفات",
      value: pdfPct(rep.overallRatio),
      sub: "من المبيعات"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "بند المصروف",
      w: 54,
      kind: "txt"
    }, {
      key: "total",
      label: "إجمالي السنة",
      w: 30,
      kind: "num"
    }, {
      key: "pctSales",
      label: "من المبيعات",
      w: 24,
      kind: "pct"
    }, {
      key: "pctExp",
      label: "من المصروفات",
      w: 26,
      kind: "pct"
    }, {
      key: "trend",
      label: "مقابل المتوسط",
      w: 28,
      kind: "pct"
    }, {
      key: "note",
      label: "الملاحظة",
      kind: "txt"
    }],
    rows,
    grand: {
      k: "grand",
      cells: {
        name: "إجمالي المصروفات",
        total: pdfMoney(rep.totalExpense),
        pctSales: pdfPct(rep.overallRatio),
        pctExp: "100.0%",
        trend: ""
      }
    }
  });
}

function buildBranchIncomePdf({
  rep,
  companyName,
  year,
  doc,
  appendPage
}) {
  const rows = (rep.branches || []).map((b, i) => ({
    k: "it",
    neg: b.netProfit < 0,
    cells: {
      idx: String(i + 1),
      name: b.name,
      rev: pdfMoney(b.revenue),
      net: pdfMoney(b.netSales),
      cogs: pdfMoney(b.cogs),
      gp: pdfMoney(b.grossProfit),
      gm: pdfPct(b.grossMargin),
      opex: pdfMoney(b.opexTotal),
      np: pdfMoney(b.netProfit),
      nm: pdfPct(b.netMargin)
    }
  }));
  const tot = (k2, f2) => (rep.branches || []).reduce((s2, b) => s2 + (b[k2] || 0), 0);
  const tNet = tot("netSales"),
    tGP = tot("grossProfit"),
    tNP = tot("netProfit");
  rows.push({
    k: "grand",
    cells: {
      name: "الإجمالي",
      rev: pdfMoney(tot("revenue")),
      net: pdfMoney(tNet),
      cogs: pdfMoney(tot("cogs")),
      gp: pdfMoney(tGP),
      gm: pdfPct(tNet ? tGP / tNet : 0),
      opex: pdfMoney(tot("opexTotal")),
      np: pdfMoney(tNP),
      nm: pdfPct(tNet ? tNP / tNet : 0)
    }
  });
  return pdfTableReport({
    doc,
    appendPage,
    landscape: true,
    companyName,
    title: "قائمة الدخل حسب الفرع " + year,
    subtitle: rep.yearLabel || "",
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "الفرع",
      w: 36,
      kind: "txt"
    }, {
      key: "rev",
      label: "المبيعات",
      kind: "num"
    }, {
      key: "net",
      label: "صافي المبيعات",
      kind: "num"
    }, {
      key: "cogs",
      label: "تكلفة المبيعات",
      kind: "num"
    }, {
      key: "gp",
      label: "إجمالي الربح",
      kind: "num"
    }, {
      key: "gm",
      label: "هامش الإجمالي",
      w: 24,
      kind: "pct"
    }, {
      key: "opex",
      label: "المصروفات",
      kind: "num"
    }, {
      key: "np",
      label: "صافي الربح",
      kind: "num"
    }, {
      key: "nm",
      label: "هامش الصافي",
      w: 24,
      kind: "pct"
    }],
    rows
  });
}

function buildTrialPdf({
  rows: tRows,
  companyName,
  periodLabel,
  doc,
  appendPage
}) {
  const list = (tRows || []).filter(r => (r.debit || 0) !== 0 || (r.credit || 0) !== 0).slice().sort((a, b) => String(a.code || "").localeCompare(String(b.code || ""), undefined, {
    numeric: true
  }));
  const rows = list.map((r, i) => ({
    k: "it",
    cells: {
      idx: String(i + 1),
      code: r.code || "",
      name: r.name || "",
      debit: (r.debit || 0) ? pdfMoney(r.debit) : "",
      credit: (r.credit || 0) ? pdfMoney(r.credit) : "",
      nd: (r.netDebit || 0) ? pdfMoney(r.netDebit) : "",
      nc: (r.netCredit || 0) ? pdfMoney(r.netCredit) : ""
    }
  }));
  const td = list.reduce((s2, r) => s2 + (r.debit || 0), 0);
  const tc = list.reduce((s2, r) => s2 + (r.credit || 0), 0);
  rows.push({
    k: "grand",
    cells: {
      name: "الإجمالي",
      debit: pdfMoney(td),
      credit: pdfMoney(tc),
      nd: pdfMoney(td - tc > 0 ? td - tc : 0),
      nc: pdfMoney(tc - td > 0 ? tc - td : 0)
    }
  });
  return pdfTableReport({
    doc,
    appendPage,
    landscape: true,
    companyName,
    title: "ميزان المراجعة",
    subtitle: periodLabel || "",
    kpis: [{
      label: "عدد الحسابات",
      value: String(list.length),
      sub: ""
    }, {
      label: "إجمالي المدين",
      value: pdfMoney(td),
      sub: ""
    }, {
      label: "إجمالي الدائن",
      value: pdfMoney(tc),
      sub: ""
    }, {
      label: "الفرق",
      value: pdfMoney(Math.abs(td - tc)),
      sub: Math.abs(td - tc) < 0.5 ? "متوازن" : "غير متوازن"
    }],
    columns: [{
      key: "idx",
      label: "م",
      w: 10,
      kind: "idx"
    }, {
      key: "name",
      label: "اسم الحساب",
      kind: "txt"
    }, {
      key: "code",
      label: "الكود",
      w: 24,
      kind: "txt"
    }, {
      key: "debit",
      label: "مدين",
      kind: "num"
    }, {
      key: "credit",
      label: "دائن",
      kind: "num"
    }, {
      key: "nd",
      label: "صافي مدين",
      kind: "num"
    }, {
      key: "nc",
      label: "صافي دائن",
      kind: "num"
    }],
    rows
  });
}
window.selimBuildDebtorsTopPdf = buildDebtorsTopPdf;
window.selimBuildDebtorsComparePdf = buildDebtorsComparePdf;
window.selimBuildExpenseReviewPdf = buildExpenseReviewPdf;
window.selimBuildBranchIncomePdf = buildBranchIncomePdf;
window.selimBuildTrialPdf = buildTrialPdf;
window.selimBuildIncomePdf = buildIncomePdf;
window.selimPdfTableReport = pdfTableReport;


/* 8.26: ترقيم صفحات المركز المالي بعمودين مستقلين.
   الأصول في عمود والخصوم وحقوق الملكية في عمود تاني، وصفوفهم مش على نفس
   الارتفاعات. القص على ارتفاع واحد بيقطّع صف في عمود ويطلّعه تاني في الصفحة
   اللي بعدها. هنا كل عمود بيتقص عند حد صفّه هو، والاتنين بيبدأوا من فوق في
   كل صفحة: مفيش صف بيتقطع، ومفيش صف بيتكرر، ومفيش صف بيضيع. */
/* 8.26: قياس صفوف العمودين لازم يحصل وقت التصدير (والأنماط مطبّقة)، قبل ما
   الأنماط ترجع لشكل الشاشة — وإلا الارتفاعات تتغيّر والقص يقع في نص صف. */
function collectBalanceRows(el, canvas) {
  const rect = el.getBoundingClientRect();
  const sc = canvas.height / rect.height;
  const midX = rect.left + rect.width / 2;
  const rows = [];
  Array.prototype.slice.call(el.querySelectorAll("tr")).forEach(tr => {
    const r = tr.getBoundingClientRect();
    if (r.height < 2) return;
    rows.push({
      bottom: Math.round((r.bottom - rect.top) * sc),
      top: Math.round((r.top - rect.top) * sc),
      left: Math.round((r.left - rect.left) * sc),
      right: Math.round((r.right - rect.left) * sc),
      side: (r.left + r.width / 2) >= midX ? "R" : "L"
    });
  });
  return rows;
}
async function addTwoColumnPages(pdf, canvas, rows, contImg, land, foot, widthFrac, scale) {
  const margin = 7;
  const contHeaderMm = 9;
  const sideRows = s => rows.filter(r => r.side === s).sort((a, b) => a.bottom - b.bottom);
  const R = sideRows("R");
  const L = sideRows("L");
  if (!R.length || !L.length) return null;
  const colX = s => {
    const a = s === "R" ? R : L;
    return { x0: Math.max(0, Math.min.apply(null, a.map(r => r.left)) - 4), x1: Math.min(canvas.width, Math.max.apply(null, a.map(r => r.right)) + 4) };
  };
  const xR = colX("R");
  const xL = colX("L");
  const headerBottom = Math.min(R[0].top, L[0].top);
  const lastR = R[R.length - 1].bottom;
  const lastL = L[L.length - 1].bottom;
  const pageW = land ? 297 : 210;
  const pageH = land ? 210 : 297;
  const usableW = pageW - margin * 2;
  const drawW = usableW * widthFrac;
  const mmPerPx = drawW * scale / canvas.width;
  const footMm = foot ? usableW * foot.ratio + 2 : 0;
  const availFirst = pageH - margin * 2 - footMm;
  const availCont = pageH - margin * 2 - contHeaderMm - footMm;
  /* 8.27: القص لازم يقع على سطر فاضي فعلاً في الصورة، مش بس على حساب
     ارتفاع الصف من الـDOM. قياس الـDOM والكانفس ممكن يفرقوا بكام بكسل
     (خطوط/عرض مختلف)، وده كان بيخلي رقم الصف يروح للصفحة اللي بعدها.
     بعد ما نلاقي حد الصف بنبص على البكسلات حواليه وننزل لأقرب سطر أبيض. */
  const isLightRow = (ctx, y, x0, x1) => {
    try {
      const row = ctx.getImageData(x0, y, Math.max(1, x1 - x0), 1).data;
      for (let i = 0; i < row.length; i += 4) {
        if (row[i] < 236 || row[i + 1] < 232 || row[i + 2] < 224) return false;
      }
      return true;
    } catch (e) {
      return false;
    }
  };
  const snapToBlank = (y, x0, x1) => {
    const ctx = canvas.getContext("2d");
    for (let d = 0; d <= 8; d++) {
      if (y - d > 0 && isLightRow(ctx, y - d, x0, x1)) return y - d;
    }
    for (let d = 1; d <= 8; d++) {
      if (y + d < canvas.height && isLightRow(ctx, y + d, x0, x1)) return y + d;
    }
    return Math.max(0, y - 2);
  };
  const cutAt = (list, limit, x0, x1) => {
    let best = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].bottom <= limit) { best = list[i].bottom; break; }
    }
    return best > 0 ? snapToBlank(best, x0, x1) : best;
  };
  /* 8.27: تخطيط الصفحات الأول (من غير رسم) عشان نقدر نجرّب أكتر من مقياس.
     لو آخر صفحة طالعة شبه فاضية (زي صفحة فيها سطر الإجمالي بس) بنصغّر شوية
     لحد ما تدخل في عدد صفحات أقل — بشرط الخط يفضل مقروء (fitMin). */
  const planAt = mmPx => {
    const out = [];
    let dR = headerBottom, dL = headerBottom, guard = 0;
    const capFirst = availFirst / mmPx;
    const capCont = availCont / mmPx;
    while ((dR < lastR || dL < lastL) && guard++ < 40) {
      const capPx = out.length === 0 ? capFirst : capCont;
      const room = capPx - (out.length === 0 ? headerBottom : 0);
      if (room <= 0) break;
      const cR = dR < lastR ? cutAt(R, dR + room, xR.x0, xR.x1) : dR;
      const cL = dL < lastL ? cutAt(L, dL + room, xL.x0, xL.x1) : dL;
      if (cR <= dR && cL <= dL) break;
      out.push({ cutR: Math.max(cR, dR), cutL: Math.max(cL, dL), fill: Math.max(cR - dR, cL - dL) + (out.length === 0 ? headerBottom : 0), cap: capPx });
      dR = Math.max(cR, dR);
      dL = Math.max(cL, dL);
    }
    return out;
  };
  const floor = 0.8; /* الخط مينفعش يقل عن كده في المركز المالي */
  let useScale = scale || 1;
  let plan = planAt(drawW * useScale / canvas.width);
  const lastP = plan[plan.length - 1];
  if (plan.length > 1 && lastP && lastP.fill < lastP.cap * 0.5) {
    for (let s = Math.round((useScale - 0.02) * 100) / 100; s >= floor; s = Math.round((s - 0.02) * 100) / 100) {
      const p = planAt(drawW * s / canvas.width);
      if (p.length < plan.length) {
        useScale = s;
        plan = p;
      }
    }
  }
  const mmPerPxUsed = drawW * useScale / canvas.width;
  const pageNums = [];
  const xOffMm = (usableW - drawW * useScale) / 2;
  const pxToMm = px => px * mmPerPxUsed;
  const drawCol = (x0, x1, from, to, yMm) => {
    if (to <= from) return;
    const w = x1 - x0;
    const slice = document.createElement("canvas");
    slice.width = w;
    slice.height = to - from;
    const sctx = slice.getContext("2d");
    sctx.fillStyle = "#FFFFFF";
    sctx.fillRect(0, 0, w, to - from);
    sctx.drawImage(canvas, x0, from, w, to - from, 0, 0, w, to - from);
    pdf.addImage(slice.toDataURL("image/jpeg", 0.94), "JPEG", margin + xOffMm + pxToMm(x0), yMm, pxToMm(w), pxToMm(to - from));
  };
  let prevR = headerBottom, prevL = headerBottom;
  plan.forEach((pg, idx) => {
    if (idx > 0) pdf.addPage("a4", land ? "landscape" : "portrait");
    const topMm = idx === 0 ? margin : margin + contHeaderMm;
    if (idx > 0 && contImg) pdf.addImage(contImg, "JPEG", margin, margin, usableW, contHeaderMm - 1.5);
    let yMm = topMm;
    if (idx === 0 && headerBottom > 0) {
      const slice = document.createElement("canvas");
      slice.width = canvas.width;
      slice.height = headerBottom;
      const sctx = slice.getContext("2d");
      sctx.fillStyle = "#FFFFFF";
      sctx.fillRect(0, 0, slice.width, slice.height);
      sctx.drawImage(canvas, 0, 0, canvas.width, headerBottom, 0, 0, canvas.width, headerBottom);
      pdf.addImage(slice.toDataURL("image/jpeg", 0.94), "JPEG", margin + (usableW - drawW * useScale) / 2, yMm, drawW * useScale, pxToMm(headerBottom));
      yMm += pxToMm(headerBottom);
    }
    drawCol(xR.x0, xR.x1, prevR, pg.cutR, yMm);
    drawCol(xL.x0, xL.x1, prevL, pg.cutL, yMm);
    pageNums.push(pdf.internal.getCurrentPageInfo().pageNumber);
    prevR = pg.cutR;
    prevL = pg.cutL;
  });
  if (foot && pageNums.length) {
    const total = pageNums.length;
    const back = pdf.internal.getNumberOfPages();
    for (let i = 0; i < total; i++) {
      const f = await buildFooterImg(land, i + 1, total);
      if (!f) break;
      pdf.setPage(pageNums[i]);
      const fh = usableW * f.ratio;
      pdf.addImage(f.img, "JPEG", margin, pageH - margin - fh, usableW, fh);
    }
    pdf.setPage(back);
  }
  return pageNums.length;
}

/* 8.27: توحيد خط كل التقارير — نفس عائلة الخط، نفس سلّم المقاسات، والنص كله بولد.
   بنطبّقها وقت التصدير بس (على العنصر نفسه) وبعدين بنرجّع الأنماط زي ما كانت. */
const PRINT_TYPE_SCALE = [12, 13, 14.5, 16, 18.5, 22];
/* تقرير الشركاء عنده ٧ أعمدة بأرقام طويلة — نفس عائلة الخط وبولد، بس سلّم
   أصغر شوية عشان الأعمدة ماتفرّدش وتتقص على ورق A4 */
const PRINT_TYPE_SCALE_WIDE = [10.5, 11.5, 12.5, 14, 16, 19];
function normalizePrintType(root, table, factor) {
  const SCALE = table || PRINT_TYPE_SCALE;
  const mult = factor || 1;
  const saved = [];
  const els = [root].concat(Array.prototype.slice.call(root.querySelectorAll("*")));
  els.forEach(e => {
    if (e.tagName === "INPUT" || e.tagName === "TEXTAREA" || e.tagName === "CANVAS") return;
    const cs = window.getComputedStyle(e);
    const fs = parseFloat(cs.fontSize) || 12;
    let best = SCALE[0];
    SCALE.forEach(v => {
      if (Math.abs(v - fs) < Math.abs(best - fs)) best = v;
    });
    saved.push([e, e.getAttribute("style")]);
    e.style.setProperty("font-family", "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif", "important");
    e.style.setProperty("font-weight", "700", "important");
    e.style.setProperty("font-size", Math.round(best * mult * 10) / 10 + "px", "important");
  });
  return () => saved.forEach(pair => {
    if (pair[1] == null) pair[0].removeAttribute("style");else pair[0].setAttribute("style", pair[1]);
  });
}
/* 8.27: المركز المالي على ورق أبيض بالكامل — الصناديق ورؤوس الأقسام والفواصل
   من غير أي تعبئة لونية، النص أسود، والخطوط الفاصلة بس هي اللي بتفضل باينة.
   (توفير حبر + أوضح في الطبع) */
/* 8.28: رؤوس الحسابات وسطور الإجماليات في كل التقارير تاخد خلفية فاتحة هادية
   (#E9EFF7) عشان العين تلقطها على طول. الرأس = سطر من غير أرقام، والإجمالي =
   أي سطر فيه «إجمالي/الإجمالي/صافي». */
function bandRows(root) {
  const saved = [];
  const save = el => saved.push([el, el.getAttribute("style")]);
  Array.prototype.slice.call(root.querySelectorAll("tr")).forEach(tr => {
    const txt = (tr.innerText || "").replace(/\s+/g, " ").trim();
    if (!txt) return;
    const hasNum = /\d[\d,]*\.\d{2}/.test(txt);
    if (hasNum && !/إجمالي|الإجمالي|صافي/.test(txt)) return;
    save(tr);
    tr.style.setProperty("background-color", "#E9EFF7", "important");
    tr.style.setProperty("color", "#000000", "important");
    Array.prototype.slice.call(tr.children).forEach(c => {
      save(c);
      c.style.setProperty("background-color", "transparent", "important");
      c.style.setProperty("color", "#000000", "important");
      Array.prototype.slice.call(c.querySelectorAll("*")).forEach(g => {
        save(g);
        g.style.setProperty("color", "#000000", "important");
      });
    });
  });
  return () => saved.forEach(pair => {
    if (pair[1] == null) pair[0].removeAttribute("style");else pair[0].setAttribute("style", pair[1]);
  });
}
function whitewashPrint(root) {
  const saved = [];
  const els = [root].concat(Array.prototype.slice.call(root.querySelectorAll("*")));
  els.forEach(e => {
    if (e.tagName === "IMG" || e.tagName === "CANVAS" || e.tagName === "INPUT") return;
    const cls = e.className && e.className.toString ? e.className.toString() : "";
    if (cls.indexOf("stmt-watermark") >= 0) return;
    saved.push([e, e.getAttribute("style")]);
    if (e === root) e.style.setProperty("background-color", "#FFFFFF", "important");else e.style.setProperty("background-color", "transparent", "important");
    e.style.setProperty("background-image", "none", "important");
    e.style.setProperty("box-shadow", "none", "important");
    e.style.setProperty("color", "#000000", "important");
  });
  return () => saved.forEach(pair => {
    if (pair[1] == null) pair[0].removeAttribute("style");else pair[0].setAttribute("style", pair[1]);
  });
}
/* 8.29: اتجاه الورقة يتحدد من شكل الجدول نفسه — مش إعداد ولا قيمة ثابتة.
   جدول عريض بأعمدة كتير (الأداء الشهري) = أفقي، وجدول طويل ضيق = عمودي. */
function autoLandFor(el) {
  /* 8.29: الاتجاه من شكل الجدول نفسه (عدد الأعمدة + نسبة عرضه لطوله)،
     مش من صندوق العنصر — العنصر عرضه محدود بحاوية العرض فبيقلب النسبة. */
  let cols = 0;
  let tw = 0;
  let th = 0;
  Array.prototype.slice.call(el.querySelectorAll("table")).forEach(t => {
    Array.prototype.slice.call(t.querySelectorAll("tr")).forEach(r => {
      let c = 0;
      Array.prototype.slice.call(r.children).forEach(cell => {
        c += cell.colSpan || 1;
      });
      if (c > cols) cols = c;
    });
    tw = Math.max(tw, t.scrollWidth);
    th = Math.max(th, t.scrollHeight);
  });
  const aspect = tw / Math.max(1, th);
  if (cols >= 7) return true;
  if (cols >= 5) return aspect > 1.3;
  if (cols >= 1) return aspect > 1.8;
  return aspect > 1.4;
}
async function exportStatementPdf({
  targetId,
  fileName,
  companyName,
  title,
  fontFactor,
  attempt
}) {
  const ff = fontFactor || 1;
  const att = attempt || 0;
  const el = document.getElementById(targetId);
  if (!el) {
    alert("لا توجد قائمة معروضة لتصديرها. افتح القائمة المطلوبة أولاً.");
    return;
  }
  await loadScript("vendor/html2canvas.min.js");
  await loadScript("vendor/jspdf.umd.min.js");
  /* 8.29: الاتجاه أوتوماتيك من شكل الجدول (عدد الأعمدة + نسبة العرض للارتفاع) */
  const land = autoLandFor(el);
  /* عرض الورقة بالسنتيمتر محوّل لپيكسل — مساحة التصوير ما تعديش الورقة */
  const pageCapPx = Math.round(((land ? 297 : 210) - 14) * 96 / 25.4);
  const narrow = targetId === "print-balance";
  el.classList.add(land ? "export-land" : "export-wide");
  if (narrow) el.classList.add("export-narrow");
  const restoreType = normalizePrintType(el, targetId === "print-partners" ? PRINT_TYPE_SCALE_WIDE : null, ff);
  const restoreWhite = targetId === "print-balance" ? whitewashPrint(el) : () => {};
  const restoreBands = bandRows(el);
  try {
    await new Promise(r => setTimeout(r, 90));
    // لازم نقيس العرض الحقيقي للمحتوى مش عرض العنصر: لو الأرقام طويلة (شركة
    // أرقامها بعشرات الملايين) الجدول بيتجاوز الـ900px، وhtml2canvas بياخد عرض
    // العنصر بس فالزيادة بتتقص — أرقام مأكولة من الشمال في المستند الرسمي.
    /* 8.27: في RTL الجدول الواسع بيتعدى حد العنصر من الشمال، وhtml2canvas
       بيقص على عرض العنصر — فتطلع الأرقام مقطوعة. بنقيس اتحاد حدود كل
       العناصر جوه التقارير ونوسّع التصوير عليه. */
    const box = el.getBoundingClientRect();
    let minL = box.left, maxR = box.right;
    el.querySelectorAll("*").forEach(n => {
      const r = n.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        if (r.left < minL) minL = r.left;
        if (r.right > maxR) maxR = r.right;
      }
    });
    /* 8.27: أي أب بـ overflow:hidden بيقص الجدول الواسع قبل التصوير أصلاً —
       بنفتحه وقت التصوير بس وبعدين نرجّعه. */
    const clipFix = [];
    let anc = el.parentElement;
    while (anc && anc !== document.body) {
      const cs = window.getComputedStyle(anc);
      if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
        clipFix.push([anc, anc.getAttribute("style")]);
        anc.style.setProperty("overflow", "visible", "important");
      }
      anc = anc.parentElement;
    }
    const unclip = () => clipFix.forEach(pair => {
      if (pair[1] == null) pair[0].removeAttribute("style");else pair[0].setAttribute("style", pair[1]);
    });
    /* 8.27: لو جدول التقارير أعرض من مساحة التصدير، بنوسّع مساحة التصدير نفسها
       لعرض الجدول قبل التصوير (والـPDF بيصغّرها للصفحة بعدين) بدل ما الشمال يتقص. */
    let tableW = 0;
    const tblRestore = [];
    el.querySelectorAll("table").forEach(t => {
      const sw = t.style.width, sl = t.style.tableLayout;
      t.style.setProperty("width", "auto", "important");
      t.style.setProperty("table-layout", "auto", "important");
      t.querySelectorAll("td,th").forEach(c => {
        if (c.style.whiteSpace) return;
        c.style.setProperty("white-space", "nowrap", "important");
        c.dataset.nw = "1";
        /* 8.29: عمود الأرقام ياخد مساحة كافية حوالين الرقم — الأعمدة الفاضية
           تتضيق والمساحة تروح للرقم نفسه بدل ما يتزنق. */
        if (/\d[\d,]*\.\d{2}/.test(c.textContent || "")) {
          const need = Math.ceil(c.scrollWidth) + 14;
          c.style.setProperty("min-width", need + "px", "important");
          c.dataset.mw = "1";
        }
      });
      tableW = Math.max(tableW, t.scrollWidth);
      tblRestore.push(() => {
        t.style.width = sw;
        t.style.tableLayout = sl;
        t.querySelectorAll("td[data-nw],th[data-nw]").forEach(c => {
          c.style.removeProperty("white-space");
          delete c.dataset.nw;
        });
        t.querySelectorAll("td[data-mw],th[data-mw]").forEach(c => {
          c.style.removeProperty("min-width");
          delete c.dataset.mw;
        });
      });
    });
    /* 8.29: عمود الأرقام ميتفرّدش على الفاضي — عرض مساحة التصدير يبقى على قد
       أوسع جدول بمحتواه الفعلي، والـPDF بيكبّر المحتوى لعرض الصفحة بعد كده،
       فالمساحة الزايدة تروح لصالح خط أكبر بدل فراغ جوه الأعمدة. */
    /* 8.29: ضبط عرض مساحة التصدير على محتوى الجداول — للتقارير الجدولية المفردة.
       لوحة القيادة (كروت + جدول) والمركز المالي (عمودين) ليهم تخطيط خاص. */
    const shrinkable = targetId === "print-income" || targetId === "print-equity" || targetId === "print-partners";
    let restoreElW = () => {};
    if (tableW > 0 && shrinkable) {
      /* عرض العنصر = اتحاد محتواه الفعلي (مش عرض الجدول الواحد — المركز المالي
         عمودين جانب بعض). الأعمدة بقت على قد محتواها، فالفراغ بيروح. */
      const u0 = el.getBoundingClientRect();
      let uL = u0.right, uR = u0.left;
      el.querySelectorAll("table").forEach(t => {
        const r = t.getBoundingClientRect();
        if (r.width > 0) {
          if (r.left < uL) uL = r.left;
          if (r.right > uR) uR = r.right;
        }
      });
      /* 8.29: العرض ما يعديش عرض الورقة — كده مساحة التصوير على قد الصفحة
         بالظبط والمقياس ١:١ (الخط ما يتصغّرش من غير داعي)، وقياس امتلاء
         الصفحة يبقى حقيقي بدل ما يتقاس على كانفس أعرض من الورقة. */
      const uw = uR > uL ? Math.ceil(uR - uL) + 8 : Math.ceil(el.offsetWidth);
      const prevW = el.style.getPropertyValue("width");
      const prevMW = el.style.getPropertyValue("max-width");
      el.style.setProperty("width", uw + "px", "important");
      el.style.setProperty("max-width", "none", "important");
      /* 8.29: لازم العرض المظبوط يرجع زي ما كان — من غيره أي محاولة تانية
         (تكبير خط / توزيع صفوف) بتقيس على عرض قديم فتطلع مصغّرة. */
      restoreElW = () => {
        if (prevW) el.style.setProperty("width", prevW); else el.style.removeProperty("width");
        if (prevMW) el.style.setProperty("max-width", prevMW); else el.style.removeProperty("max-width");
      };
      await new Promise(r => setTimeout(r, 60));
    } else {
      tblRestore.forEach(f => f());
    }
    /* بعد التوسيع لازم نعيد القياس — الحد الشمال للعنصر بيتحرك */
    const box2 = el.getBoundingClientRect();
    let minL2 = box2.left, maxR2 = box2.right;
    el.querySelectorAll("*").forEach(n => {
      const r = n.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        if (r.left < minL2) minL2 = r.left;
        if (r.right > maxR2) maxR2 = r.right;
      }
    });
    const overLeft = Math.max(0, Math.ceil(box2.left - minL2));
    const fullW = Math.max(el.scrollWidth, el.offsetWidth, box2.width, Math.ceil(maxR2 - minL2));
    // الألوان بتتهدّى وقت التصوير بس، وبترجع زي ما كانت بعده
    const restoreCalm = el.classList.contains("pdoc") ? function () {} : calmPdfColors(el);
    /* 8.29: الجدول يتظبط على عرض الورقة (مش على عرضه الطبيعي) — كده مساحة
       التصوير على قد الصفحة والمقياس ١:١، والخط بيطلع بأكبر حجم يدخل. */
    const restoreFit = fitTablesWidth(el, fullW - 2);
    const restoreBal = targetId === "print-balance" ? tightenBalance(el) : () => {};
    let canvas;
    let balanceRows = null;
    let safeCutsNow = null;
    try {
      canvas = await window.html2canvas(el, {
        scale: 2,
        backgroundColor: "#FFFFFF",
        useCORS: true,
        width: Math.ceil(fullW),
        x: overLeft,
        windowWidth: Math.ceil(fullW)
      });
      /* القياس هنا — والأنماط لسه مطبّقة على العنصر */
      safeCutsNow = computeSafeCuts(el, canvas);
      if (targetId === "print-balance") balanceRows = collectBalanceRows(el, canvas);
    } finally {
      restoreElW();
      restoreBal();
      restoreFit();
      restoreCalm();
      restoreType();
      unclip();
      tblRestore.forEach(f => f());
      restoreBands();
      restoreWhite();
    }
    const jsPDF = window.jspdf.jsPDF;
    const pdf = new jsPDF({
      orientation: land ? "landscape" : "portrait",
      unit: "mm",
      format: "a4"
    });
    const contImg = await buildContHeaderImg(title || fileName || "تقرير", land);
    // عيّنة لقياس ارتفاع التذييل — بص التعليق في exportMultiPdf
    const foot = await buildFooterImg(land, 1, 1);
    const safeCuts = safeCutsNow || { cuts: [], majors: [] };
    if (targetId === "print-balance" && balanceRows) {
      /* 8.26: المركز المالي بيتقص لكل عمود على حد صفّه (شوف addTwoColumnPages) */
      const done = await addTwoColumnPages(pdf, canvas, balanceRows, contImg, land, foot, 0.85, 1);
      if (!done) await addCanvasPages(pdf, canvas, contImg, land, true, foot, 0.8, safeCuts, 0.85, true);
    } else {
      /* ارتفاع العنوان في الكانفس — عشان الجدول يتوسّط تحته بدل ما يتحرك كله */
      let headerPx = 0;
      if (targetId === "print-partners" || targetId === "print-equity") {
        const firstTbl = el.querySelector("table");
        if (firstTbl) {
          const hb = firstTbl.getBoundingClientRect().top - box2.top;
          if (hb > 8) headerPx = Math.round(hb * 2);
        }
      }
      await addCanvasPages(pdf, canvas, contImg, land, true, foot, targetId === "print-home" ? 0.8 : DEFAULT_FIT_MIN, safeCuts, 1, false, headerPx);
    }
    /* 8.29: لو المحتوى طلع صفحة واحدة نصها فاضي، بنكبّر الخط ونعيد التصدير
       (لحد ١.٥×) — الصفحة تبقى محتوية والخط أوضح. لو التكبير خلّى المستند
       يحتاج صفحتين، بنرجع للنسخة اللي دخلت في صفحة. */
    const pw = land ? 297 : 210;
    const ph = land ? 210 : 297;
    const usedMm = canvas.height * (pw - 14) / canvas.width;
    const fill = usedMm / (ph - 14);
    const pagesNow = pdf.getNumberOfPages();
    if (pagesNow === 1 && att < 3 && targetId !== "print-balance" && targetId !== "print-home") {
      /* 8.29: مفيش توزيع صفوف — الصفوف تفضل مضغوطة زي الطبيعي. الصفحة القصيرة
         بتتوسّط رأسيًا في addCanvasPages، والخط بيكبر لو فيه مساحة أفقية. */

      const cwCss = canvas.width / 2;
      if (fill < 0.62 && ff < 1.5 && cwCss <= pageCapPx * 1.25) {
        const bigger = await exportStatementPdf({
          targetId, fileName, companyName, title, orientation,
          fontFactor: Math.min(1.5, ff * 1.22), attempt: att + 1
        });
        if (bigger && (bigger.pages || 9) <= 1) return bigger;
      }
    }
    const outFile = pdfToFile(pdf, fileName);
    if (outFile) { outFile.pages = pagesNow; outFile.fill = fill; }
    return outFile;
  } finally {
    el.classList.remove("export-wide");
    el.classList.remove("export-land");
    el.classList.remove("export-narrow");
  }
}
function ExportBtns({
  companyName,
  exportData,
  availableMonths,
  pdfTarget,
  pdfKey,
  pdfName,
  buildPdfItems,
  buildCodePdf
}) {
  const [open, setOpen] = useState(false);
  const [pdfOpen, setPdfOpen] = useState(false);
  const [busyPdf, setBusyPdf] = useState(false);
  const [ready, setReady] = useState(null);
  const [sel, setSel] = useState({
    home: true,
    income_monthly: true,
    income_annual: true,
    balance: true,
    trial: false,
    debtors_top: false,
    debtors_compare: false,
    customers_suppliers: false,
    cs_customers_only: false,
    cs_suppliers_only: false,
    expense_review: false,
    branch_income: false,
    partners: false,
    fixed_assets: false,
    profit_dist: false,
    zakat: true
  });
  const [pdfSel, setPdfSel] = useState({
    home: false,
    income_monthly: true,
    income_annual: true,
    balance: true,
    trial: false,
    debtors_top: false,
    debtors_compare: false,
    customers_suppliers: false,
    cs_customers_only: false,
    cs_suppliers_only: false,
    expense_review: false,
    branch_income: false,
    partners: false,
    fixed_assets: false,
    profit_dist: false,
    zakat: false
  });
  const [monthSel, setMonthSel] = useState("all");
  const [pdfMonthSel, setPdfMonthSel] = useState("");
  const [mergePdf, setMergePdf] = useState(false);
  const [asImage, setAsImage] = useState(false);
  /* 9.9: مفيش اختيار اتجاه للمستخدم — كل قائمة بتحدد اتجاهها من شكل محتواها
     (العريض أفقية، الطويل عمودي) جوه كود التقرير نفسه. */
  const toggle = k => setSel({
    ...sel,
    [k]: !sel[k]
  });
  const togglePdf = k => setPdfSel({
    ...pdfSel,
    [k]: !pdfSel[k]
  });
  const opts = [{
    k: "home",
    l: "الصفحة الرئيسية (لوحة القيادة)"
  }, {
    k: "income_monthly",
    l: "قائمة الدخل الشهرية"
  }, {
    k: "income_annual",
    l: "قائمة الدخل السنوية"
  }, {
    k: "balance",
    l: "المركز المالي"
  }, {
    k: "equity",
    l: "التغير في حقوق الملكية"
  }, {
    k: "debtors_top",
    l: "أكبر العملاء مديونية"
  }, {
    k: "debtors_compare",
    l: "مقارنة أكبر العملاء مديونية"
  }, {
    k: "customers_suppliers",
    l: "كشف العملاء والموردين (مجمّع)"
  }, {
    k: "cs_customers_only",
    l: "كشف العملاء فقط"
  }, {
    k: "cs_suppliers_only",
    l: "كشف الموردين فقط"
  }, {
    k: "expense_review",
    l: "مقارنة المصروفات بالمبيعات"
  }, {
    k: "branch_income",
    l: "الدخل حسب الفرع"
  }, {
    k: "partners",
    l: "أرباح وزكاة الشركاء"
  }, {
    k: "fixed_assets",
    l: "الأصول الثابتة وحركتها"
  }, {
    k: "profit_dist",
    l: "قائمة توزيع الأرباح"
  }, {
    k: "trial",
    l: "ميزان المراجعة"
  }, {
    k: "zakat",
    l: "حساب الزكاة"
  }];
  if (!exportData) return null;
  /* 10.7: طول ما الحفظ/التصدير شغال التحديث التلقائي بيستنى */
  const withBusy = fn => async (...args) => {
    try { if (window.__selimBusyPush) window.__selimBusyPush(); } catch (e) {}
    try { return await fn(...args); } finally { try { if (window.__selimBusyPop) window.__selimBusyPop(); } catch (e) {} }
  };
  const doExport0 = () => {
    const which = Object.keys(sel).filter(k => sel[k]);
    if (!which.length) {
      alert("اختر قائمة واحدة على الأقل");
      return;
    }
    try {
      exportData(which, monthSel);
      setOpen(false);
    } catch (e) {
      alert("تعذّر التصدير: " + e.message);
    }
  };
  const doExport = withBusy(doExport0);
  const doPdfSingle0 = async () => {
    setBusyPdf(true);
    try {
      let payload = null;
      /* 10.2: التقارير اللي ليها مولّد نصي بتتحوّل لـPDF بالكود وتنزل على طول */
      if (buildCodePdf && pdfKey) {
        try {
          const codeDoc = await buildCodePdf([pdfKey], pdfMonthSel);
          if (codeDoc) {
            codeDoc.save((pdfName || "تقرير") + ".pdf");
            setOpen(false);
            setBusyPdf(false);
            return;
          }
        } catch (e2) {
          console.warn("code pdf failed", e2);
        }
      }
      /* 10.2: كشف أرصدة العملاء بقى يتكتب بالكود (نص حقيقي) وينزل على طول */
      if (pdfKey === "cs_customers_only" && active) {
        await loadPdfEngine();
        const cs = customersSuppliersReport(sortedPeriods, selectedYear);
        const doc = buildCustomersPdf({
          groups: cs.groups,
          companyName: active.name,
          asOfLabel: cs.asOfLabel
        });
        doc.save(`كشف أرصدة العملاء ${selectedYear} لشركة ${active.name}.pdf`);
        setOpen(false);
        setBusyPdf(false);
        return;
      }
      if (buildPdfItems && pdfKey) {
        /* 9.9: اتجاه كل قائمة جاي من تعريفها هي — مفيش تدخل من المستخدم */
        const items = buildPdfItems([pdfKey], pdfMonthSel);
        /* 10.1: طباعة المتصفح → PDF نص حقيقي */
        await printPdfItems({ items });
        setOpen(false);
        setBusyPdf(false);
        return;
      } else {
        payload = await exportStatementPdf({
          targetId: pdfTarget,
          fileName: pdfName,
          companyName,
          title: pdfName
        });
      }
      if (payload) setReady([payload]);
    } catch (e) {
      alert("تعذّر تصدير PDF: " + e.message);
    }
    setBusyPdf(false);
  };
  const doPdfMulti0 = async () => {
    const which = Object.keys(pdfSel).filter(k => pdfSel[k]);
    if (!which.length) {
      alert("اختر قائمة واحدة على الأقل");
      return;
    }
    setBusyPdf(true);
    try {
      /* 9.9: الاتجاه من تعريف كل قائمة، مش من اختيار على الشاشة */
      const items = buildPdfItems(which, pdfMonthSel);
      if (!items.length) {
        alert("لا توجد بيانات للقوائم المختارة.");
        setBusyPdf(false);
        return;
      }
      /* 10.1: طباعة المتصفح → PDF نص حقيقي بدل صورة html2canvas */
      await printPdfItems({ items });
      setPdfOpen(false);
      setBusyPdf(false);
      return;
    } catch (e) {
      alert("تعذّر تصدير PDF: " + e.message);
    }
    setBusyPdf(false);
  };
  const doPdfSingle = withBusy(doPdfSingle0);
  const doPdfMulti = withBusy(doPdfMulti0);
  const Modal = ({
    children,
    onClose,
    label
  }) => {
    /* 8.22: البند ١٠ — النافذة تتقفل بمفتاح Esc، ومتوصّفة للقارئ الصوتي كنافذة */
    React.useEffect(() => {
      if (!onClose) return undefined;
      const onKey = (e) => { if (e.key === "Escape") onClose(); };
      document.addEventListener("keydown", onKey);
      return () => document.removeEventListener("keydown", onKey);
    }, [onClose]);
    return /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    onClick: onClose,
    style: {
      position: "fixed",
      inset: 0,
      zIndex: 40,
      background: "rgba(0,0,0,0.25)"
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      position: "fixed",
      top: "50%",
      left: "50%",
      transform: "translate(-50%,-50%)",
      zIndex: 50,
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 12,
      padding: 18,
      boxShadow: "0 12px 32px rgba(0,0,0,0.25)",
      width: "min(330px, 92vw)",
      maxHeight: "82vh",
      display: "flex",
      flexDirection: "column",
      overflow: "hidden"
    },
    role: "dialog",
    "aria-modal": "true",
    "aria-label": label || "\u0646\u0627\u0641\u0630\u0629",
    tabIndex: -1
  }, children));
  };
  return /*#__PURE__*/React.createElement("div", {
    style: {
      position: "relative",
      display: "grid",
      gridTemplateColumns: "repeat(3, 1fr)",
      gap: 6
    }
  }, /*#__PURE__*/React.createElement(GhostBtn, {
    icon: FileSpreadsheet,
    onClick: () => setOpen(!open),
    style: {
      width: "100%",
      justifyContent: "center",
      fontSize: 11.5,
      padding: "9px 6px",
      textAlign: "center",
      lineHeight: 1.3,
      minHeight: 46
    }
  }, "\u062A\u0635\u062F\u064A\u0631 Excel"), pdfTarget && /*#__PURE__*/React.createElement(GhostBtn, {
    icon: ScrollText,
    onClick: doPdfSingle,
    style: {
      width: "100%",
      justifyContent: "center",
      fontSize: 11.5,
      padding: "9px 6px",
      textAlign: "center",
      lineHeight: 1.3,
      minHeight: 46
    }
  }, busyPdf ? "جارِ…" : "تصدير PDF (الحالية)"), buildPdfItems && /*#__PURE__*/React.createElement(GhostBtn, {
    icon: Layers,
    onClick: () => setPdfOpen(!pdfOpen),
    style: {
      width: "100%",
      justifyContent: "center",
      fontSize: 11.5,
      padding: "9px 6px",
      textAlign: "center",
      lineHeight: 1.3,
      minHeight: 46
    }
  }, "\u062A\u0635\u062F\u064A\u0631 \u0643\u0644 \u0627\u0644\u0642\u0648\u0627\u0626\u0645 PDF"), ready && ready.length > 0 && /*#__PURE__*/React.createElement(Modal, {
    onClose: () => setReady(null)
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "0 0 auto",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 34,
      marginBottom: 6
    }
  }, "\u2705"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 15,
      color: INK,
      marginBottom: 8
    }
  }, ready.length === 1 ? "الملف جاهز" : `${ready.length} ملفات جاهزة`)), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "1 1 auto",
      overflowY: "auto",
      minHeight: 0,
      fontSize: 11.5,
      color: "#64748B",
      marginBottom: 14,
      textAlign: "right"
    }
  }, ready.map((p, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      wordBreak: "break-word",
      padding: "2px 0"
    }
  }, "\u2022 ", p.name))), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "0 0 auto"
    }
  }, canShareFiles(ready.map(p => p.file)) ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: Check,
    style: {
      width: "100%",
      marginBottom: 8
    },
    onClick: async () => {
      try {
        const r = await shareFileNow(ready);
        if (r === "shared") setReady(null);
      } catch (e) {
        console.error("share failed:", e);
        alert("تعذّرت المشاركة (" + (e && e.message ? e.message : "خطأ غير معروف") + ")، هيتم التحميل بدلاً منها.");
        await downloadAllNow(ready);
        setReady(null);
      }
    }
  }, "\uD83D\uDCE4 ", ready.length === 1 ? "إرسال (واتساب وغيره)" : `إرسال الكل (${ready.length}) دفعة واحدة`), /*#__PURE__*/React.createElement(GhostBtn, {
    style: {
      width: "100%"
    },
    onClick: async () => {
      await downloadAllNow(ready);
      setReady(null);
    }
  }, ready.length === 1 ? "تحميل على الجهاز" : "تحميل الكل على الجهاز")) : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: Check,
    style: {
      width: "100%",
      marginBottom: 8
    },
    onClick: async () => {
      await downloadAllNow(ready);
      setReady(null);
    }
  }, ready.length === 1 ? "تحميل الملف" : `تحميل الملفات (${ready.length})`), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11,
      color: "#64748B",
      textAlign: "center",
      lineHeight: 1.7
    }
  }, "\u0627\u0644\u0645\u062A\u0635\u0641\u062D \u062F\u0647 \u0645\u0628\u064A\u062F\u0639\u0645\u0634 \u0627\u0644\u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u0645\u0628\u0627\u0634\u0631. \u062D\u0645\u0651\u0644 \u0627\u0644\u0645\u0644\u0641 \u0648\u0627\u0628\u0639\u062A\u0647 \u0645\u0646 \u0645\u062C\u0644\u062F \u0627\u0644\u062A\u0646\u0632\u064A\u0644\u0627\u062A\u060C \u0623\u0648 \u0627\u0641\u062A\u062D \u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0645\u0646 \u0645\u062A\u0635\u0641\u062D \u0643\u0631\u0648\u0645 \u0639\u0644\u0649 \u0627\u0644\u0645\u0648\u0628\u0627\u064A\u0644.")))), pdfOpen && /*#__PURE__*/React.createElement(Modal, {
    onClose: () => setPdfOpen(false)
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "0 0 auto"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 14,
      marginBottom: 4,
      color: INK
    }
  }, "\u0627\u062E\u062A\u0631 \u0627\u0644\u0642\u0648\u0627\u0626\u0645 \u0644\u0645\u0644\u0641 PDF:"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11,
      color: "#64748B",
      marginBottom: 10
    }
  }, "\u0643\u0644 \u0642\u0627\u0626\u0645\u0629 \u062A\u062A\u0635\u062F\u0651\u0631 \u0641\u064A \u0645\u0644\u0641 \u0645\u0646\u0641\u0635\u0644 \u0627\u0641\u062A\u0631\u0627\u0636\u064A\u064B\u0627 \u2014 \u062A\u0642\u062F\u0631 \u062A\u062F\u0645\u062C\u0647\u0645 \u0641\u064A \u0645\u0644\u0641 \u0648\u0627\u062D\u062F \u0623\u0648 \u062A\u0635\u062F\u0651\u0631\u0647\u0645 \u0643\u0635\u0648\u0631 \u0645\u0646 \u0627\u0644\u062E\u064A\u0627\u0631\u0627\u062A \u062A\u062D\u062A.")), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "1 1 auto",
      overflowY: "auto",
      minHeight: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "1fr 1fr",
      gap: "0 10px"
    }
  }, opts.map(o => /*#__PURE__*/React.createElement("label", {
    key: o.k,
    style: {
      display: "flex",
      alignItems: "center",
      gap: 7,
      padding: "8px 0",
      cursor: "pointer",
      fontSize: 12,
      borderBottom: `1px solid ${RULE}`,
      lineHeight: 1.25
    }
  }, /*#__PURE__*/React.createElement("input", {
    type: "checkbox",
    checked: !!pdfSel[o.k],
    onChange: () => togglePdf(o.k),
    style: {
      width: 16,
      height: 16,
      flexShrink: 0
    }
  }), /*#__PURE__*/React.createElement("span", null, o.l)))), (pdfSel.income_monthly || pdfSel.balance || pdfSel.trial) && availableMonths && availableMonths.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 12
    }
  }, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 12.5,
      color: "#45566B",
      fontWeight: 600,
      display: "block",
      marginBottom: 6
    }
  }, "\u0627\u0644\u0634\u0647\u0631 \u0627\u0644\u0645\u0637\u0644\u0648\u0628:"), /*#__PURE__*/React.createElement(Select, {
    value: pdfMonthSel,
    onChange: e => setPdfMonthSel(e.target.value),
    style: {
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "\u0627\u0644\u0634\u0647\u0631 \u0627\u0644\u0645\u0641\u062A\u0648\u062D \u062D\u0627\u0644\u064A\u0627\u064B"), availableMonths.map(m => /*#__PURE__*/React.createElement("option", {
    key: m.id,
    value: m.id
  }, m.label)))), /*#__PURE__*/React.createElement("label", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 10,
      padding: "10px 0",
      cursor: "pointer",
      fontSize: 12.5,
      marginTop: 10,
      borderTop: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("input", {
    type: "checkbox",
    checked: asImage,
    onChange: () => setAsImage(!asImage),
    style: {
      width: 16,
      height: 16,
      flexShrink: 0
    }
  }), /*#__PURE__*/React.createElement("span", null, "\u062A\u0635\u062F\u064A\u0631 \u0643\u0635\u0648\u0631 PNG \u0628\u062F\u0644 PDF ", /*#__PURE__*/React.createElement("span", {
    style: {
      color: "#64748B",
      fontSize: 11
    }
  }, "(\u0627\u0644\u0635\u0648\u0631 \u0628\u062A\u062A\u0642\u0628\u0644 \u0641\u064A \u0627\u0644\u0625\u0631\u0633\u0627\u0644 \u0639\u0644\u0649 \u0623\u062C\u0647\u0632\u0629 \u0623\u0643\u062A\u0631)"))), !asImage && Object.values(pdfSel).filter(Boolean).length > 1 && /*#__PURE__*/React.createElement("label", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 10,
      padding: "10px 0",
      cursor: "pointer",
      fontSize: 12.5
    }
  }, /*#__PURE__*/React.createElement("input", {
    type: "checkbox",
    checked: mergePdf,
    onChange: () => setMergePdf(!mergePdf),
    style: {
      width: 16,
      height: 16,
      flexShrink: 0
    }
  }), /*#__PURE__*/React.createElement("span", null, "\u062F\u0645\u062C \u0643\u0644 \u0627\u0644\u0642\u0648\u0627\u0626\u0645 \u0641\u064A \u0645\u0644\u0641 \u0648\u0627\u062D\u062F ", /*#__PURE__*/React.createElement("span", {
    style: {
      color: "#64748B",
      fontSize: 11
    }
  }, "(\u0628\u062F\u0644\u0647\u0627: \u0643\u0644 \u0642\u0627\u0626\u0645\u0629 \u0641\u064A \u0645\u0644\u0641 \u0645\u0646\u0641\u0635\u0644)")))), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "0 0 auto",
      display: "flex",
      gap: 8,
      marginTop: 14,
      paddingTop: 12,
      borderTop: `1px solid ${RULE}`,
      background: "#fff"
    }
  }, /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: Check,
    onClick: doPdfMulti,
    style: {
      flex: 1
    }
  }, busyPdf ? "جارِ التجهيز…" : "تجهيز وإرسال"), /*#__PURE__*/React.createElement(GhostBtn, {
    onClick: () => setPdfOpen(false)
  }, "\u0625\u0644\u063A\u0627\u0621"))), open && /*#__PURE__*/React.createElement(Modal, {
    onClose: () => setOpen(false)
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "0 0 auto",
      fontWeight: 700,
      fontSize: 14,
      marginBottom: 10,
      color: INK
    }
  }, "\u0627\u062E\u062A\u0631 \u0627\u0644\u0642\u0648\u0627\u0626\u0645 \u0644\u0644\u062A\u0635\u062F\u064A\u0631:"), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "1 1 auto",
      overflowY: "auto",
      minHeight: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "1fr 1fr",
      gap: "0 10px"
    }
  }, opts.map(o => /*#__PURE__*/React.createElement("label", {
    key: o.k,
    style: {
      display: "flex",
      alignItems: "center",
      gap: 7,
      padding: "8px 0",
      cursor: "pointer",
      fontSize: 12,
      borderBottom: `1px solid ${RULE}`,
      lineHeight: 1.25
    }
  }, /*#__PURE__*/React.createElement("input", {
    type: "checkbox",
    checked: !!sel[o.k],
    onChange: () => toggle(o.k),
    style: {
      width: 16,
      height: 16,
      flexShrink: 0
    }
  }), /*#__PURE__*/React.createElement("span", null, o.l)))), sel.income_monthly && availableMonths && availableMonths.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 12
    }
  }, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 12.5,
      color: "#45566B",
      fontWeight: 600,
      display: "block",
      marginBottom: 6
    }
  }, "\u0634\u0647\u0631 \u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062F\u062E\u0644 \u0627\u0644\u0634\u0647\u0631\u064A\u0629:"), /*#__PURE__*/React.createElement(Select, {
    value: monthSel,
    onChange: e => setMonthSel(e.target.value),
    style: {
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: "all"
  }, "\u0643\u0644 \u0627\u0644\u0634\u0647\u0648\u0631 (\u0643\u0644 \u0634\u0647\u0631 \u0641\u064A Sheet)"), availableMonths.map(m => /*#__PURE__*/React.createElement("option", {
    key: m.id,
    value: m.id
  }, m.label))))), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "0 0 auto",
      display: "flex",
      gap: 8,
      marginTop: 14,
      paddingTop: 12,
      borderTop: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: Check,
    onClick: doExport,
    style: {
      flex: 1
    }
  }, "\u062A\u0635\u062F\u064A\u0631"), /*#__PURE__*/React.createElement(GhostBtn, {
    onClick: () => setOpen(false)
  }, "\u0625\u0644\u063A\u0627\u0621"))));
}
function PrintBtn({
  targetId,
  fileName,
  companyName,
  exportData
}) {
  return /*#__PURE__*/React.createElement(ExportBtns, {
    targetId: targetId,
    fileName: fileName,
    companyName: companyName,
    exportData: exportData
  });
}
function DetailedIncomeStatement({
  f,
  title,
  periodLabel,
  sourceLabel,
  companyName,
  partners,
  doc
}) {
  const printId = "print-income";
  const ns = f.netSales || 1;
  const pct = v => `${(v / ns * 100).toFixed(2)}%`;
  if (doc) return H(PdIncome, { f, title, periodLabel, sourceLabel, companyName, partners });
  const XSection = ({
    text
  }) => /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE_SOFT
    }
  }, /*#__PURE__*/React.createElement("td", {
    colSpan: 4,
    style: {
      padding: "7px 10px",
      fontWeight: 700,
      color: INK,
      fontSize: 13.5,
      borderBottom: `1px solid ${INK}`
    }
  }, "\u2590 ", text));
  const XItem = ({
    idx,
    label,
    val,
    showPct
  }) => /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: "1px solid #E3E9EF"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      width: 24,
      color: "#64748B",
      fontSize: 11,
      textAlign: "center"
    }
  }, idx || ""), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      fontSize: 12.5
    }
  }, label), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 12.5,
      whiteSpace: "nowrap",
      color: val < 0 ? RED_INK : INK
    }
  }, fmt(val)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 11,
      color: "#64748B",
      whiteSpace: "nowrap",
      width: 70
    }
  }, showPct ? pct(val) : ""));
  const XTotal = ({
    label,
    val,
    color,
    dark
  }) => /*#__PURE__*/React.createElement("tr", {
    style: {
      background: color || BLUE_TINT,
      borderTop: `2px solid ${INK}`,
      borderBottom: `1px solid ${INK}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    colSpan: 2,
    style: {
      padding: "8px 10px",
      fontWeight: 700,
      fontSize: 13.5,
      color: dark ? "#fff" : INK
    }
  }, label), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 10px",
      textAlign: "left",
      direction: "ltr",
      fontWeight: 700,
      fontSize: 13.5,
      whiteSpace: "nowrap",
      color: dark ? "#fff" : val < 0 ? RED_INK : INK
    }
  }, fmt(val)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 10px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 11,
      whiteSpace: "nowrap",
      color: dark ? "#fff" : "#45566B"
    }
  }, pct(val)));
  return /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 900
    }
  }, f.openingWarning && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 12,
      marginBottom: 10,
      background: "#faeceb",
      borderColor: RED_INK
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      fontSize: 12.5,
      color: RED_INK,
      fontWeight: 600
    }
  }, /*#__PURE__*/React.createElement(AlertTriangle, {
    size: 15
  }), " ", /*#__PURE__*/React.createElement("span", null, f.openingWarning))), f.mixedCogsMethods && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 12,
      marginBottom: 10,
      background: "#fdf4e3",
      borderColor: GOLD
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      fontSize: 12.5,
      color: "#6b5a2e",
      lineHeight: 1.8
    }
  }, /*#__PURE__*/React.createElement(AlertTriangle, {
    size: 15,
    style: {
      flexShrink: 0,
      marginTop: 2
    }
  }), /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("b", null, "\u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0628\u0636\u0627\u0639\u0629 \u0627\u0644\u0645\u0628\u0627\u0639\u0629 \u0645\u062D\u0633\u0648\u0628\u0629 \u0628\u0637\u0631\u064A\u0642\u062A\u064A\u0646 \u0645\u062E\u062A\u0644\u0641\u062A\u064A\u0646 \u062E\u0644\u0627\u0644 \u0627\u0644\u0633\u0646\u0629"), " \u2014", " ", f.cogsMethodMonths.direct, " ", f.cogsMethodMonths.direct === 1 ? "شهر" : "أشهر", " \u0645\u0646 \u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0645\u0628\u0627\u0634\u0631\u0629 \u0641\u064A \u0627\u0644\u0645\u064A\u0632\u0627\u0646\u060C \u0648", f.cogsMethodMonths.formula, " ", f.cogsMethodMonths.formula === 1 ? "شهر" : "أشهر", " \u0628\u0627\u0644\u0645\u0639\u0627\u062F\u0644\u0629 (\u0645\u062E\u0632\u0648\u0646 \u0623\u0648\u0644 + \u0645\u0634\u062A\u0631\u064A\u0627\u062A \u2212 \u0645\u062E\u0632\u0648\u0646 \u0622\u062E\u0631). \u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0633\u0646\u0648\u064A \u062E\u0644\u064A\u0637 \u0645\u0646 \u0627\u0644\u0637\u0631\u064A\u0642\u062A\u064A\u0646\u060C \u0641\u0645\u062C\u0645\u0644 \u0627\u0644\u0631\u0628\u062D \u0645\u0634 \u0642\u0627\u0628\u0644 \u0644\u0644\u0645\u0642\u0627\u0631\u0646\u0629 \u0628\u064A\u0646 \u0627\u0644\u0634\u0647\u0648\u0631.", /*#__PURE__*/React.createElement("br", null), /*#__PURE__*/React.createElement("b", null, "\u0627\u0644\u0639\u0644\u0627\u062C:"), " \u062B\u0628\u0651\u062A \u0627\u0644\u0637\u0631\u064A\u0642\u0629 \u0645\u0646 \u0625\u0639\u062F\u0627\u062F\u0627\u062A \u0627\u0644\u0634\u0631\u0643\u0629 (\u0637\u0631\u064A\u0642\u0629 \u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0628\u0636\u0627\u0639\u0629 \u0627\u0644\u0645\u0628\u0627\u0639\u0629) \u0639\u0634\u0627\u0646 \u0643\u0644 \u0627\u0644\u0634\u0647\u0648\u0631 \u062A\u062A\u062D\u0633\u0628 \u0628\u0646\u0641\u0633 \u0627\u0644\u0623\u0633\u0627\u0633."))), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 0,
      maxWidth: 900,
      background: "#fff",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: printId,
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "14px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14,
      marginTop: 2
    }
  }, title), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, periodLabel, sourceLabel ? " — " + sourceLabel : "")), /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse"
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE,
      color: "#fff",
      fontSize: 11.5
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 8px",
      width: 24
    }
  }, "\u0645"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 8px",
      textAlign: "right"
    }
  }, "\u0627\u0644\u0628\u064A\u0627\u0646"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 8px",
      textAlign: "left"
    }
  }, "\u0627\u0644\u0642\u064A\u0645\u0629 \u062C.\u0645"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 8px",
      textAlign: "left",
      width: 70
    }
  }, "\u0646\u0633\u0628\u0629"))), /*#__PURE__*/React.createElement("tbody", null, /*#__PURE__*/React.createElement(XSection, {
    text: "\u0627\u0644\u0625\u064A\u0631\u0627\u062F\u0627\u062A"
  }), /*#__PURE__*/React.createElement(XItem, {
    idx: 1,
    label: "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A",
    val: f.grossSales,
    showPct: true
  }), /*#__PURE__*/React.createElement(XItem, {
    idx: 2,
    label: "(\u2212) \u0645\u0631\u062F\u0648\u062F\u0627\u062A \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A",
    val: -f.salesReturns,
    showPct: true
  }), /*#__PURE__*/React.createElement(XItem, {
    idx: 3,
    label: "(\u2212) \u062E\u0635\u0648\u0645\u0627\u062A \u0645\u0633\u0645\u0648\u062D \u0628\u0647\u0627",
    val: -f.salesDiscounts,
    showPct: true
  }), /*#__PURE__*/React.createElement(XTotal, {
    label: "\u0635\u0627\u0641\u064A \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A",
    val: f.netSales
  }), /*#__PURE__*/React.createElement(XSection, {
    text: "\u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0628\u0636\u0627\u0639\u0629 \u0627\u0644\u0645\u0628\u0627\u0639\u0629"
  }), f.cogsMethod === "direct" ? /*#__PURE__*/React.createElement(XItem, {
    label: "\u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0628\u0636\u0627\u0639\u0629 \u0627\u0644\u0645\u0628\u0627\u0639\u0629 (\u0645\u0646 \u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u0645\u064A\u0632\u0627\u0646 \u0645\u0628\u0627\u0634\u0631\u0629)",
    val: f.cogs
  }) : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(XItem, {
    label: "\u0645\u062E\u0632\u0648\u0646 \u0628\u062F\u0627\u064A\u0629 \u0627\u0644\u0641\u062A\u0631\u0629",
    val: f.openInv
  }), /*#__PURE__*/React.createElement(XItem, {
    label: "(+) \u0635\u0627\u0641\u064A \u0627\u0644\u0645\u0634\u062A\u0631\u064A\u0627\u062A",
    val: f.purchases
  }), /*#__PURE__*/React.createElement(XItem, {
    label: "(\u2212) \u0645\u062E\u0632\u0648\u0646 \u0622\u062E\u0631 \u0627\u0644\u0645\u062F\u0629",
    val: -f.closingInventory
  })), /*#__PURE__*/React.createElement(XTotal, {
    label: "\u0625\u062C\u0645\u0627\u0644\u064A \u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0628\u0636\u0627\u0639\u0629 \u0627\u0644\u0645\u0628\u0627\u0639\u0629",
    val: f.cogs
  }), /*#__PURE__*/React.createElement(XTotal, {
    label: "\u25C6 \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0631\u0628\u062D",
    val: f.grossProfit,
    dark: true,
    color: GREEN_INK
  }), /*#__PURE__*/React.createElement(XSection, {
    text: "\u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A \u0627\u0644\u062A\u0634\u063A\u064A\u0644\u064A\u0629"
  }), f.opexRows.map((r, i) => /*#__PURE__*/React.createElement(XItem, {
    key: i,
    idx: i + 1,
    label: r.name,
    val: r.amount,
    showPct: true
  })), /*#__PURE__*/React.createElement(XTotal, {
    label: "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A",
    val: f.opex
  }), /*#__PURE__*/React.createElement(XTotal, {
    label: "\u25C6 \u0635\u0627\u0641\u064A \u0627\u0644\u0631\u0628\u062D \u0627\u0644\u062A\u0634\u063A\u064A\u0644\u064A",
    val: f.operatingProfit,
    dark: true,
    color: GREEN_INK
  }), f.otherIncomeRows.length > 0 && /*#__PURE__*/React.createElement(XSection, {
    text: "\u0627\u0644\u0625\u064A\u0631\u0627\u062F\u0627\u062A \u0627\u0644\u0623\u062E\u0631\u0649"
  }), f.otherIncomeRows.map((r, i) => /*#__PURE__*/React.createElement(XItem, {
    key: i,
    idx: i + 1,
    label: r.name,
    val: r.amount
  })), f.otherIncomeRows.length > 0 && /*#__PURE__*/React.createElement(XTotal, {
    label: "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0625\u064A\u0631\u0627\u062F\u0627\u062A \u0627\u0644\u0623\u062E\u0631\u0649",
    val: f.otherIncome
  }), f.otherExpense > 0 && /*#__PURE__*/React.createElement(XItem, {
    label: "(\u2212) \u0645\u0635\u0631\u0648\u0641\u0627\u062A \u0623\u062E\u0631\u0649",
    val: -f.otherExpense
  }), f.tax > 0 && /*#__PURE__*/React.createElement(XItem, {
    label: "(\u2212) \u0645\u0635\u0627\u0631\u064A\u0641 \u0627\u0644\u0636\u0631\u0627\u0626\u0628",
    val: -f.tax
  }), /*#__PURE__*/React.createElement(XTotal, {
    label: "\u25C6 \u0635\u0627\u0641\u064A \u0627\u0644\u0631\u0628\u062D \u0627\u0644\u0646\u0647\u0627\u0626\u064A",
    val: f.netProfit,
    dark: true,
    color: GREEN_INK
  }), partners && partners.length > 0 && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(XSection, {
    text: "\u062A\u0648\u0632\u064A\u0639 \u0627\u0644\u0623\u0631\u0628\u0627\u062D \u0639\u0644\u0649 \u0627\u0644\u0634\u0631\u0643\u0627\u0621"
  }), partners.map((p, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: "1px solid #E3E9EF"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      textAlign: "center",
      color: "#64748B",
      fontSize: 11
    }
  }, i + 1), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      fontSize: 12.5
    }
  }, p.name, " (", (p.pct * 100).toFixed(2), "%)"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 12.5,
      whiteSpace: "nowrap"
    }
  }, fmt(f.netProfit * p.pct)), /*#__PURE__*/React.createElement("td", null)))))))));
}
function BalanceSheet({
  f,
  periodLabel,
  companyName,
  onReclassify,
  readOnly,
  doc
}) {
  const printId = "print-balance";
  const bg = f.balanceGroups;
  const [editing, setEditing] = useState(null);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseQ, setBrowseQ] = useState("");
  const allAccounts = useMemo(() => {
    const put = (arr, section) => (arr || []).map(r => ({
      name: r.name,
      amount: r.amount,
      section
    }));
    return [...put(f.assetCurrentRows, "أصول متداولة"), ...put(f.assetNoncurrentRows, "أصول ثابتة"), ...put(f.liabilityCurrentRows, "خصوم متداولة"), ...put(f.liabilityNoncurrentRows, "خصوم غير متداولة"), ...put(f.equityAccountRows, "حقوق ملكية")].filter(r => Math.abs(r.amount) > 0.004).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  }, [f]);
  const GROUPS = [{
    k: "treasury",
    l: "خزائن"
  }, {
    k: "custody",
    l: "العهد"
  }, {
    k: "banks",
    l: "بنوك"
  }, {
    k: "receivables",
    l: "عملاء مستحق"
  }, {
    k: "supplierPrepaid",
    l: "دفعات مقدمة موردين"
  }, {
    k: "inventory",
    l: "مخازن"
  }, {
    k: "advances",
    l: "سلف"
  }, {
    k: "deposits",
    l: "تأمين"
  }, {
    k: "other_debtors",
    l: "أرصدة مدينة أخرى"
  }, {
    k: "noncurrent",
    l: "الأصول الثابتة"
  }, {
    k: "creditors",
    l: "موردين مستحق"
  }, {
    k: "customerPrepaidLiab",
    l: "دفعات مقدمة عملاء"
  }, {
    k: "other_creditors",
    l: "أرصدة دائنة أخرى"
  }, {
    k: "equity_capital",
    l: "حقوق ملكية — رأس المال"
  }, {
    k: "equity_partners",
    l: "حقوق ملكية — جاري الشركاء"
  }, {
    k: "equity_retained",
    l: "حقوق ملكية — أرباح محتجزة سنوات سابقة"
  }, {
    k: "ignore",
    l: "استبعاد من القوائم"
  }];
  const AGG = ["ذمم العملاء المدينة", "دفعات مقدمة للموردين", "موردون (أرصدة دائنة", "دفعات مقدمة من العملاء", "صافي الأصول الثابتة"];
  const isAggregate = n => AGG.some(a => n.indexOf(a) === 0);
  if (doc) return H(PdBalance, { f, periodLabel, companyName });
  return /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 900
    }
  }, !readOnly && onReclassify && /*#__PURE__*/React.createElement("div", {
    style: {
      marginBottom: 12
    },
    className: "no-print"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      setBrowseOpen(true);
      setBrowseQ("");
    },
    style: {
      display: "flex",
      alignItems: "center",
      gap: 7,
      background: "#fff",
      color: INK,
      border: `1.5px solid ${BLUE}`,
      borderRadius: 9,
      padding: "10px 14px",
      fontSize: 13.5,
      fontWeight: 700,
      cursor: "pointer",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  }, /*#__PURE__*/React.createElement(Pencil, {
    size: 14,
    color: BLUE
  }), " \u062A\u0639\u062F\u064A\u0644 \u062A\u0635\u0646\u064A\u0641 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A")), browseOpen && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    onClick: () => setBrowseOpen(false),
    style: {
      position: "fixed",
      inset: 0,
      zIndex: 60,
      background: "rgba(0,0,0,0.3)"
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      position: "fixed",
      top: "50%",
      left: "50%",
      transform: "translate(-50%,-50%)",
      zIndex: 61,
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 12,
      padding: 16,
      boxShadow: "0 12px 32px rgba(0,0,0,0.28)",
      width: "min(420px, 94vw)",
      maxHeight: "80vh",
      display: "flex",
      flexDirection: "column"
    },
    role: "dialog",
    "aria-modal": "true",
    "aria-label": "اختيار حساب",
    tabIndex: -1,
    onKeyDown: (e) => { if (e.key === "Escape") { e.stopPropagation(); setBrowseOpen(false); } },
    ref: (el) => { if (el && !el.dataset.f) { el.dataset.f = "1"; setTimeout(() => { try { if (!el.contains(document.activeElement)) el.focus(); } catch (_) {} }, 40); } }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 14.5,
      color: INK,
      marginBottom: 4
    }
  }, "\u0627\u062E\u062A\u0631 \u0627\u0644\u062D\u0633\u0627\u0628 \u0627\u0644\u0645\u0631\u0627\u062F \u062A\u0639\u062F\u064A\u0644\u0647"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11,
      color: "#64748B",
      marginBottom: 10
    }
  }, "\u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u0645\u0631\u062A\u0628\u0629 \u0628\u0627\u0644\u0642\u064A\u0645\u0629 \u2014 \u0627\u0644\u0623\u0643\u0628\u0631 \u0623\u0648\u0644\u0627\u064B"), /*#__PURE__*/React.createElement("input", {
    autoFocus: true,
    placeholder: "\u0627\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0627\u0644\u062D\u0633\u0627\u0628\u2026",
    "aria-label": "\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0623\u0648 \u0643\u0648\u062F \u0627\u0644\u062D\u0633\u0627\u0628",
    "aria-label": "\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0623\u0648 \u0643\u0648\u062F \u0627\u0644\u062D\u0633\u0627\u0628",
    value: browseQ,
    onChange: e => setBrowseQ(e.target.value),
    style: {
      width: "100%",
      border: `1px solid ${RULE}`,
      borderRadius: 8,
      padding: "9px 12px",
      fontFamily: "inherit",
      fontSize: 13.5,
      marginBottom: 10
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      overflowY: "auto",
      flex: 1,
      border: `1px solid ${RULE}`,
      borderRadius: 8
    }
  }, allAccounts.filter(a => !browseQ || arIncludes(a.name, browseQ)).slice(0, 300).map((a, i) => /*#__PURE__*/React.createElement("button", {
    key: i,
    onClick: () => {
      setBrowseOpen(false);
      setEditing(a);
    },
    style: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 8,
      width: "100%",
      background: i % 2 ? "#FAFCFE" : "#fff",
      border: "none",
      borderBottom: `1px solid ${RULE}`,
      padding: "10px",
      cursor: "pointer",
      fontFamily: "inherit",
      textAlign: "right"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1,
      minWidth: 0
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      display: "block",
      fontSize: 12.5,
      color: INK,
      fontWeight: 600
    }
  }, a.name, /*#__PURE__*/React.createElement(AccCode, {
    code: a.code
  })), /*#__PURE__*/React.createElement("span", {
    style: {
      display: "block",
      fontSize: 10,
      color: "#64748B"
    }
  }, a.section)), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      fontSize: 12,
      fontWeight: 700,
      color: a.amount < 0 ? RED_INK : INK,
      whiteSpace: "nowrap"
    }
  }, fmt(a.amount)))), allAccounts.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 16,
      textAlign: "center",
      color: "#5A6A80",
      fontSize: 12.5
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u062D\u0633\u0627\u0628\u0627\u062A.")), /*#__PURE__*/React.createElement(GhostBtn, {
    onClick: () => setBrowseOpen(false),
    style: {
      marginTop: 10
    }
  }, "\u0625\u0644\u063A\u0627\u0621"))), editing && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    onClick: () => setEditing(null),
    style: {
      position: "fixed",
      inset: 0,
      zIndex: 60,
      background: "rgba(0,0,0,0.3)"
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      position: "fixed",
      top: "50%",
      left: "50%",
      transform: "translate(-50%,-50%)",
      zIndex: 61,
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 12,
      padding: 18,
      boxShadow: "0 12px 32px rgba(0,0,0,0.28)",
      width: "min(340px, 92vw)"
    },
    role: "dialog",
    "aria-modal": "true",
    "aria-label": "تعديل التصنيف",
    tabIndex: -1,
    onKeyDown: (e) => { if (e.key === "Escape") { e.stopPropagation(); setEditing(null); } },
    ref: (el) => { if (el && !el.dataset.f) { el.dataset.f = "1"; setTimeout(() => { try { if (!el.contains(document.activeElement)) el.focus(); } catch (_) {} }, 40); } }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 13.5,
      color: INK,
      marginBottom: 4
    }
  }, "\u0646\u0642\u0644 \u0627\u0644\u062D\u0633\u0627\u0628 \u0625\u0644\u0649:"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: "#64748B",
      marginBottom: 10
    }
  }, editing && editing.name, editing && editing.code ? /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      display: "inline-block",
      marginInlineStart: 6,
      opacity: 0.75
    }
  }, "(", editing.code, ")") : null), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11,
      color: "#64748B",
      marginBottom: 10
    }
  }, "\u0647\u064A\u062A\u0637\u0628\u0651\u0642 \u0639\u0644\u0649 \u0643\u0644 \u0634\u0647\u0648\u0631 \u0627\u0644\u0634\u0631\u0643\u0629 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627."), GROUPS.map(g => /*#__PURE__*/React.createElement("button", {
    key: g.k,
    onClick: () => {
      onReclassify(editing, g.k, true);
      setEditing(null);
    },
    style: {
      display: "block",
      width: "100%",
      textAlign: "right",
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 8,
      padding: "10px 12px",
      marginBottom: 6,
      fontSize: 13,
      cursor: "pointer",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      color: g.k === "ignore" ? RED_INK : INK
    }
  }, g.l)), /*#__PURE__*/React.createElement(GhostBtn, {
    onClick: () => setEditing(null),
    style: {
      width: "100%",
      marginTop: 6
    }
  }, "\u0625\u0644\u063A\u0627\u0621"))), /*#__PURE__*/React.createElement(StatementCard, {
    title: "\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u0645\u0631\u0643\u0632 \u0627\u0644\u0645\u0627\u0644\u064A",
    subtitle: periodLabel,
    companyName: companyName,
    wide: true,
    printId: printId
  }, (() => {
    // المركز المالي بجانبين: الأصول (عمودين: بيان + مبلغ) | الخصوم وحقوق الملكية (عمودين: بيان + مبلغ)
    const eq = f.equityAccountRows || [];
    const capital = eq.filter(r => equityBucketOf(r) === "capital");
    const retained = eq.filter(r => equityBucketOf(r) === "retained");
    const drawings = eq.filter(r => equityBucketOf(r) === "partners");
    const sum = a => a.reduce((x, r) => x + r.amount, 0);
    const diff = f.balanceDiff || 0;
    const withinTolerance = Math.abs(diff) <= 100;
    const settle = withinTolerance ? diff : 0;
    const items = rows => rows.map(r => ({
      t: "item",
      r
    }));
    const group = (title, rows, total) => rows.length ? [{
      t: "group",
      text: title
    }, ...items(rows), {
      t: "sub",
      text: `إجمالي ${title.replace(/^[أ-ي]+ً?:\s*/, "")}`,
      v: total
    }] : [];
    const gset = keys => keys.flatMap(k => group(bg[k].title, bg[k].rows, bg[k].total));
    const fixedRows = [{
      t: "sec",
      text: "الأصول الثابتة"
    }, ...(bg.noncurrent.rows.length ? items(bg.noncurrent.rows) : [{
      t: "note",
      text: "لا توجد أصول ثابتة مسجّلة"
    }])];
    const currRows = [{
      t: "sec",
      text: "الأصول المتداولة"
    }, ...gset(["treasury", "custody", "banks", "receivables", "supplierPrepaid", "inventory", "advances", "deposits", "otherDebtors"])];
    const liabGroups = gset(["suppliersPayable", "customerPrepaidLiab", "otherCreditors"]);
    const liabRows = [{
      t: "sec",
      text: "الخصوم"
    }, ...(liabGroups.length ? liabGroups : [{
      t: "note",
      text: "لا توجد خصوم متداولة مسجّلة"
    }]), ...(f.liabilityNoncurrentRows.length ? group("خصوم غير متداولة", f.liabilityNoncurrentRows, f.nonCurrentLiab) : [])];
    const retRows = f.priorYearsRetained ? [...retained, {
      name: "أرباح محتجزة من فترات سابقة (من الأرصدة الافتتاحية في الميزان)",
      amount: f.priorYearsRetained
    }] : retained.length ? retained : [{
      name: "أرباح محتجزة من سنوات سابقة",
      amount: 0
    }];
    const capSum = sum(capital);
    const profitRows = f.profitClosed ? [{
      t: "note",
      text: `ربح الفترة (${fmt(f.netProfit)}) مقفّل على جاري الشركاء — ظاهر كمعلومة بس ومش محسوب في حقوق الملكية تاني`
    }] : [{
      t: "plain",
      text: "أرباح الفترة الجارية (من بداية السنة)",
      v: f.netProfit,
      bold: true
    }, ...(capSum > 0 ? capital.map(p => ({
      t: "plain",
      text: `— ${p.name} (${(p.amount / capSum * 100).toFixed(2)}%)`,
      v: f.netProfit * (p.amount / capSum)
    })) : []), ...(withinTolerance && Math.abs(diff) >= 0.01 ? [{
      t: "plain",
      text: "تسوية أرصدة افتتاحية مُرحّلة من النظام",
      v: settle
    }] : [])];
    const eqRows = [{
      t: "sec",
      text: "حقوق الملكية"
    }, ...group("رأس المال", capital, capSum), ...group("أرباح محتجزة سنوات سابقة", retRows, sum(retained) + (f.priorYearsRetained || 0)), ...profitRows, ...(drawings.length ? group("جاري الشركاء", drawings, sum(drawings)) : [])];
    // الأصول: أزرق | الخصوم وحقوق الملكية: أخضر — الخط أسود في كل مكان، واللون في الخلفيات والإطارات
    const THEME_A = {
      main: "#1B4A93",
      head: "#DCE7F8",
      sec: "#E4EDFB",
      group: "#EDF2FA",
      sub: "#F4F7FD",
      total: "#E4EDFB",
      zebra: "#F7F8F8"
    };
    const THEME_L = {
      main: "#B4472C",
      head: "#F5E5E0",
      sec: "#F3E7E2",
      group: "#FAF1EE",
      sub: "#FCF6F4",
      total: "#F3E7E2",
      zebra: "#FAF8F6"
    };
    const K = "#000";
    const RD = "#0E2A52"; // العناوين والمجاميع: كحلي غامق بولد
    const base = {
      padding: "7px 8px",
      fontSize: 12.5,
      lineHeight: 1.5,
      color: K
    };
    const amt = {
      ...base,
      textAlign: "left",
      direction: "ltr",
      whiteSpace: "nowrap",
      verticalAlign: "top",
      fontWeight: 700
    };
    const RowOf = ({
      x,
      i,
      th
    }) => {
      const bz = i % 2 ? th.zebra : "#fff";
      if (x.t === "sec") return /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
        colSpan: 2,
        style: {
          ...base,
          color: "#fff",
          background: th.main,
          fontWeight: 800,
          fontSize: 15,
          padding: "9px 10px"
        }
      }, x.text));
      if (x.t === "group") return /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
        colSpan: 2,
        style: {
          ...base,
          color: RD,
          background: th.group,
          fontWeight: 800,
          borderBottom: `1.5px solid ${th.main}`
        }
      }, x.text));
      if (x.t === "note") return /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
        colSpan: 2,
        style: {
          ...base,
          color: "#333"
        }
      }, x.text));
      if (x.t === "sub") return /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
        style: {
          ...base,
          color: RD,
          background: th.total,
          fontWeight: 800,
          fontSize: 13.5,
          borderTop: `2px solid ${th.main}`
        }
      }, x.text), /*#__PURE__*/React.createElement("td", {
        className: "tb-amt",
        style: {
          ...amt,
          color: RD,
          fontWeight: 800,
          fontSize: 13.5,
          background: th.total,
          borderTop: `2px solid ${th.main}`
        }
      }, fmt(x.v)));
      if (x.t === "plain") return /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
        style: {
          ...base,
          background: bz,
          fontWeight: x.bold ? 700 : 500,
          borderBottom: `1px solid ${RULE}`
        }
      }, x.text), /*#__PURE__*/React.createElement("td", {
        className: "tb-amt",
        style: {
          ...amt,
          background: bz,
          fontWeight: x.bold ? 700 : 500,
          borderBottom: `1px solid ${RULE}`
        }
      }, fmt(x.v)));
      const r = x.r;
      return /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
        style: {
          ...base,
          background: bz,
          fontWeight: 600,
          borderBottom: `1px solid ${RULE}`
        }
      }, r.name, !readOnly && onReclassify && !isAggregate(r.name) && /*#__PURE__*/React.createElement("button", {
        onClick: () => setEditing(r),
        title: "\u062A\u0639\u062F\u064A\u0644 \u062A\u0635\u0646\u064A\u0641 \u0627\u0644\u062D\u0633\u0627\u0628",
        className: "no-print",
        style: {
          background: "none",
          border: "none",
          cursor: "pointer",
          color: BLUE,
          padding: 0,
          marginRight: 4
        }
      }, /*#__PURE__*/React.createElement(Pencil, {
        size: 11
      }))), /*#__PURE__*/React.createElement("td", {
        className: "tb-amt",
        style: {
          ...amt,
          background: bz,
          borderBottom: `1px solid ${RULE}`
        }
      }, fmt(r.amount)));
    };
    const Tbl = ({
      children
    }) => /*#__PURE__*/React.createElement("table", {
      className: "tbal",
      style: {
        width: "100%",
        borderCollapse: "collapse",
        tableLayout: "fixed"
      }
    }, /*#__PURE__*/React.createElement("colgroup", null, /*#__PURE__*/React.createElement("col", {
      style: {
        width: "64%"
      }
    }), /*#__PURE__*/React.createElement("col", {
      style: {
        width: "36%"
      }
    })), /*#__PURE__*/React.createElement("tbody", null, children));
    // تقسيم البنود لصناديق صغيرة: كل مجموعة (عنوان + بنودها + إجماليها) في صندوق مستقل
    const chunkRows = rows => {
      const out = [];
      let cur = null;
      rows.forEach(x => {
        if (x.t === "sec") {
          cur = null;
          out.push({ sec: x });
          return;
        }
        if (x.t === "group") {
          cur = { rows: [x], kind: "group" };
          out.push(cur);
          return;
        }
        if (x.t === "sub") {
          if (cur) cur.rows.push(x);
          else out.push({ rows: [x] });
          cur = null;
          return;
        }
        const kind = x.t === "item" ? "item" : "plain";
        if (!cur || cur.kind !== kind && !(cur.kind === "group" && kind === "item")) {
          cur = { rows: [], kind };
          out.push(cur);
        }
        cur.rows.push(x);
      });
      return out;
    };
    // خلية جانبية: البنود فوق، والإجمالي مثبّت في آخرها — فالإجماليات بتبقى قصاد بعض في نفس الصف
    const Cell = ({
      rows,
      total,
      th,
      top,
      bottom,
      kind
    }) => /*#__PURE__*/React.createElement("div", {
      "data-col": th === THEME_A ? "A" : "L",
      style: {
        display: "flex",
        flexDirection: "column",
        borderLeft: `2px solid ${th.main}`,
        borderRight: `2px solid ${th.main}`,
        ...(top ? {
          borderTop: `2px solid ${th.main}`,
          borderTopLeftRadius: 10,
          borderTopRightRadius: 10
        } : {}),
        ...(bottom ? {
          borderBottom: `2px solid ${th.main}`,
          borderBottomLeftRadius: 10,
          borderBottomRightRadius: 10
        } : {}),
        overflow: "hidden",
        background: kind === "head" || kind === "grand" ? "#fff" : th.zebra
      }
    }, kind === "head" ? /*#__PURE__*/React.createElement("div", {
      style: {
        background: th.head,
        color: RD,
        fontWeight: 800,
        fontSize: 16,
        textAlign: "center",
        padding: "11px 8px"
      }
    }, total) : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        padding: "0 0 4px"
      }
    }, chunkRows(rows).map((c, ci) => c.sec ? /*#__PURE__*/React.createElement(Tbl, {
      key: ci
    }, /*#__PURE__*/React.createElement(RowOf, {
      x: c.sec,
      i: 0,
      th: th
    })) : /*#__PURE__*/React.createElement("div", {
      key: ci,
      className: "bsbox",
      style: {
        margin: "8px 8px",
        border: `1.5px solid ${th.main}`,
        borderRadius: 8,
        overflow: "hidden",
        background: "#fff"
      }
    }, /*#__PURE__*/React.createElement(Tbl, null, c.rows.map((x, i) => /*#__PURE__*/React.createElement(RowOf, {
      key: i,
      x: x,
      i: i,
      th: th
    })))))), /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: "auto"
      }
    }, /*#__PURE__*/React.createElement(Tbl, null, /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
      style: {
        ...base,
        color: RD,
        background: kind === "grand" ? th.head : th.total,
        fontWeight: 800,
        fontSize: kind === "grand" ? 14 : 12.5,
        padding: kind === "grand" ? "11px 8px" : "7px 8px",
        borderTop: `2px solid ${th.main}`
      }
    }, kind === "grand" ? "◆ " : "", total.text), /*#__PURE__*/React.createElement("td", {
      className: "tb-amt",
      style: {
        ...amt,
        color: RD,
        fontWeight: 800,
        background: kind === "grand" ? th.head : th.total,
        fontSize: kind === "grand" ? 14 : 12.5,
        padding: kind === "grand" ? "11px 8px" : "7px 8px",
        borderTop: `2px solid ${th.main}`
      }
    }, fmt(total.v)))))));
    const totFixed = {
      text: "إجمالي الأصول الثابتة",
      v: f.nonCurrentAssets
    };
    const totCurr = {
      text: "إجمالي الأصول المتداولة",
      v: f.currentAssets
    };
    const totLiab = {
      text: "إجمالي الخصوم",
      v: f.totalLiab
    };
    const totEq = {
      text: "إجمالي حقوق الملكية",
      v: f.totalEquity + settle
    };
    const gl = {
      text: "إجمالي الأصول",
      v: f.totalAssets
    };
    const gr = {
      text: "إجمالي الخصوم وحقوق الملكية",
      v: f.totalLiab + f.totalEquity + settle
    };
    const gridRow = {
      display: "grid",
      gridTemplateColumns: "1fr 1fr",
      columnGap: 12
    };
    return /*#__PURE__*/React.createElement("div", {
      style: {
        overflowX: "auto",
        WebkitOverflowScrolling: "touch"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        minWidth: 560
      },
      className: "v12bs"
    }, /*#__PURE__*/React.createElement("div", {
      style: gridRow
    }, /*#__PURE__*/React.createElement(Cell, {
      kind: "head",
      total: "\u0627\u0644\u0623\u0635\u0648\u0644",
      th: THEME_A,
      top: true
    }), /*#__PURE__*/React.createElement(Cell, {
      kind: "head",
      total: "\u0627\u0644\u062E\u0635\u0648\u0645 \u0648\u062D\u0642\u0648\u0642 \u0627\u0644\u0645\u0644\u0643\u064A\u0629",
      th: THEME_L,
      top: true
    })), /*#__PURE__*/React.createElement("div", {
      style: gridRow
    }, /*#__PURE__*/React.createElement(Cell, {
      rows: fixedRows,
      total: totFixed,
      th: THEME_A
    }), /*#__PURE__*/React.createElement(Cell, {
      rows: liabRows,
      total: totLiab,
      th: THEME_L
    })), /*#__PURE__*/React.createElement("div", {
      style: gridRow
    }, /*#__PURE__*/React.createElement(Cell, {
      rows: currRows,
      total: totCurr,
      th: THEME_A
    }), /*#__PURE__*/React.createElement(Cell, {
      rows: eqRows,
      total: totEq,
      th: THEME_L
    })), /*#__PURE__*/React.createElement("div", {
      style: gridRow
    }, /*#__PURE__*/React.createElement(Cell, {
      rows: [],
      total: gl,
      th: THEME_A,
      kind: "grand",
      bottom: true
    }), /*#__PURE__*/React.createElement(Cell, {
      rows: [],
      total: gr,
      th: THEME_L,
      kind: "grand",
      bottom: true
    }))));
  })(), f.totalLiab < -0.01 && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 12,
      padding: "12px 14px",
      borderRadius: 8,
      background: "#faeceb",
      color: RED_INK,
      fontSize: 12.5,
      fontWeight: 600,
      lineHeight: 1.8
    }
  }, "\u26A0 \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u062E\u0635\u0648\u0645 \u0628\u0627\u0644\u0633\u0627\u0644\u0628 (", fmt(f.totalLiab), ") \u2014 \u0648\u062F\u0647 \u063A\u064A\u0631 \u0645\u0646\u0637\u0642\u064A \u0645\u062D\u0627\u0633\u0628\u064A\u0627\u064B.", /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 400,
      fontSize: 11.5,
      marginTop: 6
    }
  }, "\u0627\u0644\u0633\u0628\u0628 \u063A\u0627\u0644\u0628\u0627\u064B \u062D\u0633\u0627\u0628 \u0631\u0635\u064A\u062F\u0647 \u0645\u062F\u064A\u0646 \u0644\u0643\u0646\u0647 \u0645\u0635\u0646\u0651\u0641 \u0643\u062E\u0635\u0645 (\u0623\u0648 \u0627\u0644\u0639\u0643\u0633). \u0627\u0641\u062A\u062D \u062A\u0627\u0628 \xAB\u0627\u0644\u0645\u064A\u0632\u0627\u0646\xBB \u0648\u0631\u0627\u062C\u0639 \u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u062E\u0635\u0648\u0645\u060C \u0648\u0627\u0633\u062A\u062E\u062F\u0645 \u270F\uFE0F \u0644\u0646\u0642\u0644 \u0623\u064A \u062D\u0633\u0627\u0628 \u0644\u0645\u0643\u0627\u0646\u0647 \u0627\u0644\u0635\u062D\u064A\u062D.")), (() => {
    const diff = f.balanceDiff || 0;
    if (Math.abs(diff) <= 100) {
      return /*#__PURE__*/React.createElement("div", {
        style: {
          marginTop: 18,
          textAlign: "center",
          padding: "10px 0",
          borderRadius: 8,
          background: "#EAF1FB",
          color: GREEN_INK,
          fontSize: 13,
          fontWeight: 700
        }
      }, "\u2714 \u0641\u0631\u0642 \u0627\u0644\u0645\u064A\u0632\u0627\u0646\u064A\u0629 = \u0635\u0641\u0631 (\u0627\u0644\u0623\u0635\u0648\u0644 = \u0627\u0644\u062E\u0635\u0648\u0645 + \u062D\u0642\u0648\u0642 \u0627\u0644\u0645\u0644\u0643\u064A\u0629)");
    }
    return /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: 18,
        padding: "12px 14px",
        borderRadius: 8,
        background: "#faeceb",
        color: RED_INK,
        fontSize: 12.5,
        fontWeight: 600,
        lineHeight: 1.8
      }
    }, "\u26A0 \u0641\u0631\u0642 \u0627\u0644\u0645\u064A\u0632\u0627\u0646\u064A\u0629 ", fmt(diff), " \u2014 \u0623\u0643\u0628\u0631 \u0645\u0646 \u062D\u062F \u0627\u0644\u062A\u0633\u0648\u064A\u0629 \u0627\u0644\u0645\u0633\u0645\u0648\u062D (100 \u062C.\u0645) \u0641\u0644\u0646 \u064A\u064F\u062F\u0631\u062C \u0643\u0628\u0646\u062F \u062A\u0633\u0648\u064A\u0629.", /*#__PURE__*/React.createElement("div", {
      style: {
        fontWeight: 400,
        fontSize: 11.5,
        marginTop: 6
      }
    }, "\u0631\u0627\u062C\u0639 \u0627\u0644\u0623\u0633\u0628\u0627\u0628 \u0627\u0644\u0645\u062D\u062A\u0645\u0644\u0629: \u062D\u0633\u0627\u0628 \u063A\u064A\u0631 \u0645\u0635\u0646\u0651\u0641 \u0623\u0648 \u0645\u0635\u0646\u0651\u0641 \u0641\u064A \u0627\u0644\u0642\u0633\u0645 \u0627\u0644\u062E\u0637\u0623\u060C \u0623\u0648 \u062D\u0633\u0627\u0628 \u0646\u0627\u0642\u0635 \u0645\u0646 \u0627\u0644\u0645\u064A\u0632\u0627\u0646\u060C \u0623\u0648 \u0631\u0635\u064A\u062F \u0627\u0641\u062A\u062A\u0627\u062D\u064A \u063A\u064A\u0631 \u0645\u064F\u0631\u062D\u0651\u0644."), !readOnly && onReclassify && /*#__PURE__*/React.createElement("button", {
      className: "no-print",
      onClick: () => {
        setBrowseOpen(true);
        setBrowseQ("");
      },
      style: {
        marginTop: 10,
        display: "flex",
        alignItems: "center",
        gap: 7,
        background: RED_INK,
        color: "#fff",
        border: "none",
        borderRadius: 8,
        padding: "9px 14px",
        fontSize: 12.5,
        fontWeight: 700,
        cursor: "pointer",
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
      }
    }, /*#__PURE__*/React.createElement(Pencil, {
      size: 13
    }), " \u0627\u0641\u062A\u062D \u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u0644\u0644\u062A\u0639\u062F\u064A\u0644"));
  })()));
}
function EquityStatement({
  rows,
  f,
  opening,
  setOpening,
  periodLabel,
  readOnly,
  profitClosed
}) {
  const equityRows = rows.filter(r => r.category === "equity");
  /* 8.27: لو برنامج المحاسبة قفل ربح السنة على جاري الشركاء، الربح داخل في حركة
     أرصدة حقوق الملكية. إضافته تاني هنا بتخلي الإجمالي أكبر من المركز المالي
     بقيمة الربح بالظبط — فبنعرضه كسطر للعلم بس من غير ما نضيفه. */
  const profitAdd = profitClosed ? 0 : f.netProfit;
  const profitLabel = "\u0635\u0627\u0641\u064A \u0631\u0628\u062D \u0627\u0644\u0641\u062A\u0631\u0629" + (profitClosed ? " (\u0645\u064F\u0642\u0641\u064E\u0651\u0644 \u0639\u0644\u0649 \u062C\u0627\u0631\u064A \u0627\u0644\u0634\u0631\u0643\u0627\u0621)" : "");
  const closingOf = r => f.val(r);
  const totalOpening = equityRows.reduce((s, r) => s + (opening[r.id] || 0), 0);
  const totalClosing = equityRows.reduce((s, r) => s + closingOf(r), 0);
  return /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 26,
      maxWidth: 780
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: "print-equity",
    className: "print-area",
    style: {
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      marginBottom: 18,
      borderBottom: `2px solid ${INK}`,
      paddingBottom: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 19.2,
      fontWeight: 700,
      color: INK
    }
  }, "\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062A\u063A\u064A\u0631 \u0641\u064A \u062D\u0642\u0648\u0642 \u0627\u0644\u0645\u0644\u0643\u064A\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: "#5A6A80",
      marginTop: 4
    }
  }, periodLabel)), /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse",
      fontSize: 13.5
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: `2px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      textAlign: "right",
      padding: "6px 4px"
    }
  }, "\u0627\u0644\u0628\u0646\u062F"), /*#__PURE__*/React.createElement("th", {
    style: {
      textAlign: "left",
      padding: "6px 4px"
    }
  }, "\u0631\u0635\u064A\u062F \u0623\u0648\u0644 \u0627\u0644\u0641\u062A\u0631\u0629"), /*#__PURE__*/React.createElement("th", {
    style: {
      textAlign: "left",
      padding: "6px 4px"
    }
  }, "\u0627\u0644\u062D\u0631\u0643\u0629"), /*#__PURE__*/React.createElement("th", {
    style: {
      textAlign: "left",
      padding: "6px 4px"
    }
  }, "\u0631\u0635\u064A\u062F \u0622\u062E\u0631 \u0627\u0644\u0641\u062A\u0631\u0629"))), /*#__PURE__*/React.createElement("tbody", null, equityRows.map(r => {
    const open = opening[r.id] || 0;
    const close = closingOf(r);
    return /*#__PURE__*/React.createElement("tr", {
      key: r.id,
      style: {
        borderBottom: `1px solid ${RULE}`
      }
    }, /*#__PURE__*/React.createElement("td", {
      style: {
        padding: "6px 4px"
      }
    }, r.name, /*#__PURE__*/React.createElement(AccCode, {
      code: r.code
    })), /*#__PURE__*/React.createElement("td", {
      style: {
        padding: "6px 4px",
        width: 140
      }
    }, /*#__PURE__*/React.createElement(NumInput, {
      value: open,
      disabled: readOnly,
      onChange: e => setOpening({
        ...opening,
        [r.id]: parseFloat(e.target.value) || 0
      })
    })), /*#__PURE__*/React.createElement("td", {
      style: {
        padding: "6px 4px",
        textAlign: "left",
        direction: "ltr",
        color: close - open < 0 ? RED_INK : INK
      }
    }, fmt(close - open)), /*#__PURE__*/React.createElement("td", {
      style: {
        padding: "6px 4px",
        textAlign: "left",
        direction: "ltr"
      }
    }, fmt(close)));
  }), /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 4px"
    }
  }, profitLabel), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 4px"
    }
  }, "\u2014"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 4px",
      textAlign: "left",
      direction: "ltr"
    }
  }, fmt(profitAdd)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 4px",
      textAlign: "left",
      direction: "ltr"
    }
  }, fmt(profitAdd))), /*#__PURE__*/React.createElement("tr", {
    style: {
      fontWeight: 700,
      borderTop: `2px solid ${INK}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px"
    }
  }, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px",
      direction: "ltr",
      textAlign: "left"
    }
  }, fmt(totalOpening)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px",
      direction: "ltr",
      textAlign: "left"
    }
  }, fmt(totalClosing - totalOpening + profitAdd)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px",
      direction: "ltr",
      textAlign: "left"
    }
  }, fmt(totalClosing + profitAdd)))))));
}

/* تقرير أرباح وزكاة الشركاء: نصيب الشريك من ربح السنة + جاري الشريك (مسحوبات بالسالب / إضافات بالموجب)
   + تسوية يدوية، ثم زكاته من حساب الزكاة. من غير أكواد حسابات. */
function PartnersReport({
  report,
  prev,
  prevYear,
  companyName,
  yearLabel,
  adjustments,
  setAdjustments,
  onCommit,
  doc,
  readOnly,
  hasZakat,
  zakatNote,
  zakatYearOk,
  prevZakatOk
}) {
  const {
    partners,
    totals,
    unmatched,
    retained
  } = report;
  if (doc) return H(PdPartners, { report, companyName, yearLabel });
  const th = {
    padding: "7px 5px",
    textAlign: "left",
    fontSize: 11
  };
  const td = {
    padding: "8px 5px",
    textAlign: "left",
    direction: "ltr",
    fontSize: 12
  };
  return /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement(Card, {
    style: {
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: "print-partners",
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "14px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14,
      marginTop: 2
    }
  }, "\u0623\u0631\u0628\u0627\u062D \u0627\u0644\u0634\u0631\u0643\u0627\u0621 \u0648\u0632\u0643\u0627\u0629 \u0627\u0644\u0633\u0646\u0629 \u0627\u0644\u0645\u0627\u0644\u064A\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, "\u0639\u0646 \u0633\u0646\u0629 ", yearLabel)), !totals ? /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 24,
      textAlign: "center",
      color: "#5A6A80",
      fontSize: 12.5
    }
  }, "\u0645\u0641\u064A\u0634 \u062D\u0633\u0627\u0628\u0627\u062A \u0631\u0623\u0633 \u0645\u0627\u0644 \u0634\u0631\u0643\u0627\u0621 \u0641\u064A \u0627\u0644\u0645\u064A\u0632\u0627\u0646 \u2014 \u0635\u0646\u0651\u0641 \u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u0634\u0631\u0643\u0627\u0621 \u0643\u0640\xAB\u062D\u0642\u0648\u0642 \u0645\u0644\u0643\u064A\u0629 \u2014 \u0631\u0623\u0633 \u0627\u0644\u0645\u0627\u0644\xBB \u0639\u0634\u0627\u0646 \u0627\u0644\u062A\u0642\u0631\u064A\u0631 \u064A\u062A\u062D\u0633\u0628.") : /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse"
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE,
      color: "#fff"
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      ...th,
      textAlign: "right"
    }
  }, "\u0627\u0644\u0634\u0631\u064A\u0643"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0627\u0644\u062D\u0635\u0629"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0646\u0635\u064A\u0628\u0647 \u0645\u0646 \u0627\u0644\u0631\u0628\u062D"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u062C\u0627\u0631\u064A \u0627\u0644\u0634\u0631\u064A\u0643 (\u0645\u0633\u062D\u0648\u0628\u0627\u062A \u2212)"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0625\u0636\u0627\u0641\u0629 / \u0633\u062D\u0628 \u064A\u062F\u0648\u064A"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0635\u0627\u0641\u064A \u0627\u0644\u0645\u0633\u062A\u062D\u0642 \u0644\u0647"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0632\u0643\u0627\u0629 \u0627\u0644\u0633\u0646\u0629 \u0627\u0644\u0645\u0627\u0644\u064A\u0629"))), /*#__PURE__*/React.createElement("tbody", null, partners.map((p, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: "1px solid #E3E9EF",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      direction: "rtl",
      textAlign: "right",
      fontWeight: 700
    }
  }, p.name), /*#__PURE__*/React.createElement("td", {
    style: td
  }, (p.pct * 100).toFixed(2), "%"), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(p.profitShare)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      color: p.currentBal < 0 ? RED_INK : INK
    }
  }, fmt(p.currentBal)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, /*#__PURE__*/React.createElement("input", {
    className: "zk-field",
    type: "number",
    inputMode: "decimal",
    disabled: readOnly,
    value: adjustments[p.name] ?? "",
    placeholder: "0",
    onChange: e => setAdjustments({
      ...adjustments,
      [p.name]: e.target.value
    }),
    onBlur: () => onCommit && onCommit(),
    style: {
      width: 90,
      direction: "ltr",
      textAlign: "left",
      fontSize: 12,
      padding: "3px 5px",
      border: `1px solid ${RULE}`,
      borderRadius: 6,
      fontFamily: "inherit"
    }
  })), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      fontWeight: 700
    }
  }, fmt(p.net)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      color: GOLD
    }
  }, fmt(p.zakat)))), /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE_TINT,
      fontWeight: 700,
      borderTop: `2px solid ${INK}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      direction: "rtl",
      textAlign: "right"
    }
  }, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"), /*#__PURE__*/React.createElement("td", {
    style: td
  }, "100%"), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(totals.profitShare)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(totals.currentBal)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(totals.manual)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(totals.net)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(totals.zakat))))), totals && prev && prev.totals && /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "6px 0 12px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: BLUE,
      color: "#fff",
      padding: "7px 12px",
      fontWeight: 700,
      fontSize: 13
    }
  }, "\u0645\u0642\u0627\u0631\u0646\u0629 ", yearLabel, " \u0628\u0640 ", prevYear), /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse"
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE_TINT,
      color: INK
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      ...th,
      textAlign: "right"
    }
  }, "\u0627\u0644\u0634\u0631\u064A\u0643"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0631\u0628\u062D ", prevYear), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0631\u0628\u062D ", yearLabel), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0627\u0644\u062A\u063A\u064A\u0651\u0631"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0635\u0627\u0641\u064A \u0645\u0633\u062A\u062D\u0642 ", prevYear), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0635\u0627\u0641\u064A \u0645\u0633\u062A\u062D\u0642 ", yearLabel), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0632\u0643\u0627\u0629 ", prevYear), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0632\u0643\u0627\u0629 ", yearLabel))), /*#__PURE__*/React.createElement("tbody", null, partners.map((p, i) => {
    const q = prev.partners.find(x => x.name === p.name) || null;
    const d = q ? p.profitShare - q.profitShare : null;
    return /*#__PURE__*/React.createElement("tr", {
      key: i,
      style: {
        borderBottom: "1px solid #E3E9EF"
      }
    }, /*#__PURE__*/React.createElement("td", {
      style: {
        ...td,
        direction: "rtl",
        textAlign: "right",
        fontWeight: 700
      }
    }, p.name), /*#__PURE__*/React.createElement("td", {
      style: td
    }, q ? fmt(q.profitShare) : "—"), /*#__PURE__*/React.createElement("td", {
      style: td
    }, fmt(p.profitShare)), /*#__PURE__*/React.createElement("td", {
      style: {
        ...td,
        color: d == null ? "#64748B" : d >= 0 ? GREEN_INK : RED_INK
      }
    }, d == null ? "—" : fmt(d)), /*#__PURE__*/React.createElement("td", {
      style: td
    }, q ? fmt(q.net) : "—"), /*#__PURE__*/React.createElement("td", {
      style: td
    }, fmt(p.net)), /*#__PURE__*/React.createElement("td", {
      style: td
    }, q && prevZakatOk ? fmt(q.zakat) : "—"), /*#__PURE__*/React.createElement("td", {
      style: td
    }, zakatYearOk ? fmt(p.zakat) : "—"));
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "6px 14px",
      fontSize: 10.5,
      color: "#64748B"
    }
  }, "\u0627\u0644\u0632\u0643\u0627\u0629 \u0628\u062A\u0638\u0647\u0631 \u0628\u0633 \u0644\u0644\u0633\u0646\u0629 \u0627\u0644\u0644\u064A \u062D\u0648\u0644 \u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0645\u062D\u0641\u0648\u0638 \u0628\u064A\u0646\u062A\u0647\u064A \u0641\u064A\u0647\u0627.")), totals && /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "10px 14px",
      fontSize: 10.5,
      color: "#64748B",
      lineHeight: 1.8
    }
  }, "\u0635\u0627\u0641\u064A \u0627\u0644\u0645\u0633\u062A\u062D\u0642 = \u0646\u0635\u064A\u0628\u0647 \u0645\u0646 \u0631\u0628\u062D \u0627\u0644\u0633\u0646\u0629 + \u0631\u0635\u064A\u062F \u062C\u0627\u0631\u064A \u0627\u0644\u0634\u0631\u064A\u0643 (\u0627\u0644\u0645\u0633\u062D\u0648\u0628\u0627\u062A \u0628\u062A\u062A\u062E\u0635\u0645 \u0648\u0627\u0644\u0625\u0636\u0627\u0641\u0627\u062A \u0628\u062A\u062A\u062C\u0645\u0651\u0639) + \u0623\u064A \u0625\u0636\u0627\u0641\u0629 \u0623\u0648 \u0633\u062D\u0628 \u064A\u062F\u0648\u064A.", hasZakat ? " زكاة السنة المالية من تقرير «حساب الزكاة» لنفس الشركة، وهي للعلم فقط ومش متخصومة من المستحق — الشريك حر في إخراجها." : " لسه ماتحسبتش زكاة للشركة — ارفع ميزان الزكاة من تبويب الزكاة.", zakatNote ? ` ${zakatNote}` : "", retained ? ` أرباح محتجزة/مرحّلة غير موزعة على الشركاء في حقوق الملكية: ${fmt(retained)} (مش داخلة في الأرقام فوق).` : "", unmatched.length > 0 && ` جاري غير منسوب لشريك بعينه (${unmatched.map(u => u.name).join("، ")}) اتوزّع على الشركاء بنسب رأس المال.`))));
}

/* تقرير الأصول الثابتة وحركتها خلال السنة: رصيد أول + إضافات − استبعادات = رصيد آخر، ومجمع الإهلاك وصافي القيمة الدفترية. */
function FixedAssetsReport({
  m,
  companyName,
  yearLabel
}) {
  const th = {
    padding: "7px 5px",
    textAlign: "left",
    fontSize: 11
  };
  const td = {
    padding: "7px 5px",
    textAlign: "left",
    direction: "ltr",
    fontSize: 12
  };
  const showDiff = m.hasDiff;
  const cols = showDiff ? 7 : 6;
  const Group = ({
    title,
    rows,
    t,
    depr
  }) => rows.length === 0 ? null : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
    colSpan: cols,
    style: {
      padding: "10px 6px 4px",
      fontWeight: 700,
      color: INK,
      fontSize: 13,
      background: BLUE_TINT
    }
  }, title)), rows.map((r, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: "1px solid #E3E9EF"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      direction: "rtl",
      textAlign: "right"
    }
  }, r.name), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(r.open)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      color: GREEN_INK,
      fontWeight: 700
    }
  }, depr ? "" : fmt(r.add)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      color: RED_INK,
      fontWeight: 700
    }
  }, fmt(depr ? r.add - r.ded : r.ded)), showDiff && /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      color: Math.abs(r.diff) > 1 ? RED_INK : "#64748B"
    }
  }, fmt(r.diff)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      fontWeight: 700
    }
  }, fmt(r.close)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      color: "#64748B"
    }
  }, depr ? "" : r.rate != null ? r.rate.toFixed(1) + "%" : "—"))), /*#__PURE__*/React.createElement("tr", {
    style: {
      fontWeight: 700,
      borderTop: `1.5px solid ${INK}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      direction: "rtl",
      textAlign: "right"
    }
  }, "\u0625\u062C\u0645\u0627\u0644\u064A ", depr ? "مجمع الإهلاك" : "الأصول (بالتكلفة)"), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(t.open)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      color: GREEN_INK
    }
  }, depr ? "" : fmt(t.add)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      color: RED_INK
    }
  }, fmt(depr ? t.add - t.ded : t.ded)), showDiff && /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(t.diff)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(t.close)), /*#__PURE__*/React.createElement("td", {
    style: td
  })));
  return /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement(Card, {
    style: {
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: "print-fixed",
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "14px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14,
      marginTop: 2
    }
  }, "\u0627\u0644\u0623\u0635\u0648\u0644 \u0627\u0644\u062B\u0627\u0628\u062A\u0629 \u0648\u062D\u0631\u0643\u062A\u0647\u0627"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, "\u0639\u0646 \u0633\u0646\u0629 ", yearLabel)), m.empty ? /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 24,
      textAlign: "center",
      color: "#5A6A80",
      fontSize: 12.5
    }
  }, "\u0645\u0641\u064A\u0634 \u062D\u0633\u0627\u0628\u0627\u062A \u0645\u0635\u0646\u0651\u0641\u0629 \xAB\u0623\u0635\u0648\u0644 \u062B\u0627\u0628\u062A\u0629\xBB \u0641\u064A \u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0633\u0646\u0629 \u062F\u064A.") : /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse"
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE,
      color: "#fff"
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      ...th,
      textAlign: "right"
    }
  }, "\u0627\u0644\u0628\u064A\u0627\u0646"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0631\u0635\u064A\u062F \u0623\u0648\u0644 \u0627\u0644\u0645\u062F\u0629"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0625\u0636\u0627\u0641\u0627\u062A"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0627\u0644\u0625\u0647\u0644\u0627\u0643\u0627\u062A \u0648\u0627\u0644\u0627\u0633\u062A\u0628\u0639\u0627\u062F\u0627\u062A"), showDiff && /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0641\u0631\u0648\u0642\u0627\u062A"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0631\u0635\u064A\u062F \u0622\u062E\u0631 \u0627\u0644\u0645\u062F\u0629"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0646\u0633\u0628\u0629 \u0627\u0644\u0625\u0647\u0644\u0627\u0643 \u0627\u0644\u0633\u0646\u0648\u064A\u0629"))), /*#__PURE__*/React.createElement("tbody", null, /*#__PURE__*/React.createElement(Group, {
    title: "\u0627\u0644\u0623\u0635\u0648\u0644 \u0627\u0644\u062B\u0627\u0628\u062A\u0629 \u0628\u0627\u0644\u062A\u0643\u0644\u0641\u0629",
    rows: m.cost,
    t: m.totalCost
  }), /*#__PURE__*/React.createElement(Group, {
    title: "\u0645\u062C\u0645\u0639 \u0627\u0644\u0625\u0647\u0644\u0627\u0643",
    rows: m.acc,
    t: m.totalAcc,
    depr: true
  }), /*#__PURE__*/React.createElement("tr", {
    style: {
      background: INK,
      color: "#fff",
      fontWeight: 700
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      direction: "rtl",
      textAlign: "right"
    }
  }, "\u0635\u0627\u0641\u064A \u0627\u0644\u0642\u064A\u0645\u0629 \u0627\u0644\u062F\u0641\u062A\u0631\u064A\u0629"), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(m.netBook.open)), /*#__PURE__*/React.createElement("td", {
    style: td
  }), /*#__PURE__*/React.createElement("td", {
    style: td
  }), showDiff && /*#__PURE__*/React.createElement("td", {
    style: td
  }), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(m.netBook.close)), /*#__PURE__*/React.createElement("td", {
    style: td
  })))), !m.empty && m.warnings && m.warnings.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      margin: "10px 14px 0",
      padding: "8px 12px",
      background: "#faeceb",
      color: RED_INK,
      borderRadius: 8,
      fontSize: 11.5,
      lineHeight: 1.8,
      fontWeight: 600
    }
  }, m.warnings.map((w, i) => /*#__PURE__*/React.createElement("div", {
    key: i
  }, "\u26A0 ", w))), !m.empty && /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "10px 14px",
      fontSize: 10.5,
      color: "#64748B",
      lineHeight: 1.8
    }
  }, "\u0646\u0633\u0628\u0629 \u0627\u0644\u0625\u0647\u0644\u0627\u0643 = \u0625\u0647\u0644\u0627\u0643 \u0627\u0644\u0641\u062A\u0631\u0629 (\u0645\u064F\u0633\u0646\u0648\u064E\u0646 \u0644\u0633\u0646\u0629 \u0643\u0627\u0645\u0644\u0629) \xF7 \u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0623\u0635\u0644 \u0622\u062E\u0631 \u0627\u0644\u0645\u062F\u0629\u060C \u062A\u0642\u0631\u064A\u0628\u064A\u0629 \u0648\u0628\u062A\u062A\u062D\u0633\u0628 \u0628\u0633 \u0644\u0648 \u0645\u062C\u0645\u0639 \u0627\u0644\u0625\u0647\u0644\u0627\u0643 \u0627\u0633\u0645\u0647 \u0645\u0637\u0627\u0628\u0642 \u0644\u0644\u0623\u0635\u0644. \u0627\u0644\u0625\u0636\u0627\u0641\u0627\u062A = \u062D\u0631\u0643\u0629 \u0627\u0644\u0645\u062F\u064A\u0646 \u062E\u0644\u0627\u0644 \u0627\u0644\u0633\u0646\u0629. \u0627\u0644\u0625\u0647\u0644\u0627\u0643\u0627\u062A \u0648\u0627\u0644\u0627\u0633\u062A\u0628\u0639\u0627\u062F\u0627\u062A = \u062D\u0631\u0643\u0629 \u0627\u0644\u062F\u0627\u0626\u0646 (\u0648\u0641\u064A \u0645\u062C\u0645\u0639 \u0627\u0644\u0625\u0647\u0644\u0627\u0643 = \u0625\u0647\u0644\u0627\u0643 \u0627\u0644\u0641\u062A\u0631\u0629). \u0644\u0648 \u0627\u0644\u0645\u064A\u0632\u0627\u0646 \u0628\u064A\u0639\u0631\u0636 \u062D\u0631\u0643\u0629 \u0627\u0644\u062D\u0633\u0627\u0628 \u0628\u0627\u0644\u0635\u0627\u0641\u064A\u060C \u0627\u0644\u0625\u0647\u0644\u0627\u0643 \u0628\u064A\u062A\u0631\u062C\u0639 \u0645\u0646 \u0645\u0635\u0631\u0648\u0641 \u0627\u0644\u0625\u0647\u0644\u0627\u0643 \u0648\u064A\u062A\u062D\u0633\u0628 \u0625\u0636\u0627\u0641\u0627\u062A \u0623\u0643\u0628\u0631 + \u0625\u0647\u0644\u0627\u0643 \u0623\u0643\u0628\u0631 \u0628\u0646\u0641\u0633 \u0627\u0644\u0642\u064A\u0645\u0629. \u0645\u062C\u0645\u0639 \u0627\u0644\u0625\u0647\u0644\u0627\u0643 \u0645\u0639\u0631\u0648\u0636 \u0628\u0627\u0644\u0645\u0648\u062C\u0628.", m.depExpense ? ` مصروف الإهلاك المسجّل في قائمة الدخل للسنة: ${fmt(m.depExpense)}.` : "", showDiff && " عمود «فروقات» = اللي مش مفسَّر بحركة الميزان (مثلاً شهر ناقص أو تسوية بدون حركة)، راجعه."))));
}

/* 9.5: نسخة الـ PDF من قائمة توزيع الأرباح — مستند مستقل بعرض ثابت بيتكبّر على الورقة،
   فكل الأعمدة بتدخل كاملة ومفيش عمود بيتقطع من الجنب، والخط أكبر والملاحظة تتقري. */
function PdDist({ dist, companyName, yearLabel, upToLabel, zakatNote, hasZakat }) {
  const ps = (dist && dist.partners) || [];
  const t = (dist && dist.totals) || {};
  const wN = { width: 168 };
  const kpis = [
    { label: "صافي ربح السنة القابل للتوزيع", value: pdNum(dist.netProfit), sub: "عن سنة " + yearLabel },
    { label: "رأس المال", value: pdNum(t.capital), sub: ps.length + " شريك" },
    { label: "نصيب الشركاء من الربح", value: pdNum(t.profitShare), sub: "التوزيع بنسبة رأس المال" },
    { label: "إجمالي المستحق للشركاء", value: pdNum(t.net), sub: "نصيب الربح + جاري الشريك", tone: "alt" }
  ];
  /* 9.12: مفيش أي كلام عن الزكاة في قائمة توزيع الأرباح — الزكاة ليها شيت لوحدها */
  const noteLines = [
    "التوزيع بنسبة رأس المال (رأس المال عمود للنسبة بس ومش داخل في أي جمع)، و«الإجمالي» = نصيبه من الربح + رصيد جاري الشريك (المسحوبات بالسالب)."
  ];
  if (dist.currentNote) noteLines.push(dist.currentNote);
  if (dist.splits && dist.splits.length) noteLines.push("رأس مال " + [...new Set(dist.splits.map(x => x.from))].join("، ") + " مقسّم: " + dist.splits.map(x => x.name + " " + pdNum(x.capital)).join(" + ") + ".");
  /* 9.9: بعض المسارات بتبعت أسماء جاري غير المنسوبة ككائنات {name} — بناخد الاسم
     دايمًا عشان ما يتطبعش [object Object] في الورقة */
  const unmatchedNames = (dist.unmatched || []).map(u => typeof u === "string" ? u : (u && u.name ? String(u.name) : "")).filter(Boolean);
  if (unmatchedNames.length) noteLines.push("جاري غير منسوب لشريك (" + unmatchedNames.join("، ") + ") اتوزّع بنسب رأس المال.");
  return H(PdDoc, {
    width: 1300,
    company: companyName,
    title: "قائمة توزيع الأرباح",
    subtitle: "عن سنة " + yearLabel + (upToLabel ? " — حتى نهاية " + upToLabel : ""),
    kpis
  },
    H("table", { className: "pd-t pd-distx" },
      H("thead", null, H("tr", null,
        H("th", { style: { width: 36 } }, "م"),
        H("th", { className: "lbl" }, "الشريك"),
        H("th", { className: "n", style: wN }, "رأس المال"),
        H("th", { className: "p", style: { width: 96 } }, "النسبة"),
        H("th", { className: "n", style: wN }, "نصيبه من الربح"),
        H("th", { className: "n", style: wN }, "جاري الشريك"),
        H("th", { className: "n", style: wN }, "الإجمالي"))),
      H("tbody", null,
        ps.map((p, i) => H("tr", { className: "pd-it", key: i },
          H("td", { className: "i" }, i + 1),
          H("td", { className: "lbl", style: { fontWeight: 700 } }, p.name),
          H("td", { className: "n" }, pdNum(p.capital)),
          H("td", { className: "p" }, (p.pct * 100).toFixed(2) + "%"),
          H("td", { className: "n", style: { fontWeight: 700 } }, pdNum(p.profitShare)),
          H("td", { className: "n" }, pdNum(p.currentBal)),
          H("td", { className: "n", style: { fontWeight: 700 } }, pdNum(p.net)))),
        H("tr", { className: "pd-grand" },
          H("td", null, ""),
          H("td", null, "الإجمالي"),
          H("td", { className: "n" }, pdNum(t.capital)),
          H("td", { className: "p" }, "100%"),
          H("td", { className: "n" }, pdNum(t.profitShare)),
          H("td", { className: "n" }, pdNum(t.currentBal)),
          H("td", { className: "n" }, pdNum(t.net))))),
    H("div", { className: "pd-notes pd-distx" },
      H("div", { className: "pd-notes-h" }, "ملاحظات"),
      noteLines.map((ln, i) => H("div", { key: i, className: "pd-note-r" }, "• " + ln)),
      (dist.warnings || []).map((w, i) => H("div", { key: i, className: "pd-note-r", style: { color: PD.brick, fontWeight: 600 } }, "⚠ " + w)))
  );
}
/* قائمة توزيع الأرباح: ربح السنة موزّع على الشركاء بنسب رأس المال، مع تقسيم رأس مال شريك على أكتر من اسم. */
function ProfitDistribution({
  dist,
  capitalRows,
  splits,
  onSaveSplits,
  companyName,
  yearLabel,
  upToLabel,
  readOnly,
  zakatNote,
  hasZakat
}) {
  const [edit, setEdit] = useState(null); // { acc, parts: [{name, amount}] }
  const th = {
    padding: "8px 6px",
    textAlign: "left",
    fontSize: 11.5
  };
  const td = {
    padding: "9px 6px",
    textAlign: "left",
    direction: "ltr",
    fontSize: 12.5
  };
  const {
    partners,
    totals
  } = dist;
  const startEdit = acc => {
    const cur = splits && splits[acc.name] || [];
    setEdit({
      acc,
      parts: cur.length ? cur.map(x => ({
        name: x.name,
        amount: String(x.amount)
      })) : [{
        name: "",
        amount: ""
      }, {
        name: "",
        amount: ""
      }]
    });
  };
  const save = () => {
    const parts = edit.parts.map(x => ({
      name: x.name.trim(),
      amount: Number(x.amount) || 0
    })).filter(x => x.name && x.amount > 0);
    const next = {
      ...(splits || {})
    };
    if (parts.length) next[edit.acc.name] = parts;else delete next[edit.acc.name];
    onSaveSplits(next);
    setEdit(null);
  };
  const editSum = edit ? edit.parts.reduce((a, x) => a + (Number(x.amount) || 0), 0) : 0;
  const inp = {
    border: `1px solid ${RULE}`,
    borderRadius: 7,
    padding: "7px 9px",
    fontFamily: "inherit",
    fontSize: 13,
    background: "#fff"
  };
  /* 9.5: الـ PDF بيرسم مستند مستقل (PdDist) بيتكبّر على الورقة — مش نسخة الشاشة */
  if (readOnly) return H(PdDist, {
    dist,
    companyName,
    yearLabel,
    upToLabel,
    zakatNote,
    hasZakat
  });
  return /*#__PURE__*/React.createElement("div", null, !readOnly && capitalRows.length > 0 && /*#__PURE__*/React.createElement(Card, {
    className: "no-print",
    style: {
      padding: 14,
      marginBottom: 12
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 13.5,
      color: INK,
      marginBottom: 8
    }
  }, "\u062A\u0642\u0633\u064A\u0645 \u0631\u0623\u0633 \u0645\u0627\u0644 \u0634\u0631\u064A\u0643 \u0639\u0644\u0649 \u0623\u0643\u062A\u0631 \u0645\u0646 \u0627\u0633\u0645"), capitalRows.map((r, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 8,
      padding: "6px 0",
      borderBottom: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 12.5,
      color: INK,
      fontWeight: 600
    }
  }, r.name, " ", /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      display: "inline-block",
      color: "#64748B"
    }
  }, "(", fmt(r.amount), ")"), splits && splits[r.name] ? " ✂" : ""), /*#__PURE__*/React.createElement("button", {
    onClick: () => startEdit(r),
    style: {
      background: "#fff",
      border: `1px solid ${GOLD}`,
      color: INK,
      borderRadius: 8,
      padding: "5px 12px",
      fontSize: 12,
      fontWeight: 700,
      cursor: "pointer",
      fontFamily: "inherit"
    }
  }, splits && splits[r.name] ? "تعديل التقسيم" : "تقسيم"))), edit && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 12,
      padding: 12,
      background: BLUE_TINT,
      borderRadius: 10
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 13,
      marginBottom: 8,
      color: INK
    }
  }, "\u062A\u0642\u0633\u064A\u0645 \xAB", edit.acc.name, "\xBB \u2014 \u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A ", fmt(edit.acc.amount)), edit.parts.map((x, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      display: "flex",
      gap: 6,
      marginBottom: 6
    }
  }, /*#__PURE__*/React.createElement("input", {
    placeholder: "\u0627\u0633\u0645 \u0627\u0644\u0634\u0631\u064A\u0643",
    value: x.name,
    onChange: e => setEdit({
      ...edit,
      parts: edit.parts.map((y, j) => j === i ? {
        ...y,
        name: e.target.value
      } : y)
    }),
    style: {
      ...inp,
      flex: 1,
      minWidth: 0
    }
  }), /*#__PURE__*/React.createElement("input", {
    placeholder: "\u0627\u0644\u0645\u0628\u0644\u063A",
    type: "number",
    inputMode: "decimal",
    value: x.amount,
    onChange: e => setEdit({
      ...edit,
      parts: edit.parts.map((y, j) => j === i ? {
        ...y,
        amount: e.target.value
      } : y)
    }),
    style: {
      ...inp,
      width: 110,
      direction: "ltr"
    }
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      marginBottom: 8,
      color: Math.abs(editSum - edit.acc.amount) > 0.5 ? RED_INK : GREEN_INK,
      fontWeight: 600
    }
  }, "\u0627\u0644\u0645\u062C\u0645\u0648\u0639 ", fmt(editSum), " ", Math.abs(editSum - edit.acc.amount) > 0.5 ? `— الفرق ${fmt(edit.acc.amount - editSum)}` : "✔"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      flexWrap: "wrap"
    }
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => setEdit({
      ...edit,
      parts: [...edit.parts, {
        name: "",
        amount: ""
      }]
    }),
    style: {
      ...inp,
      cursor: "pointer",
      fontWeight: 600
    }
  }, "+ \u0634\u0631\u064A\u0643"), /*#__PURE__*/React.createElement("button", {
    onClick: save,
    style: {
      background: INK,
      color: "#fff",
      border: "none",
      borderRadius: 8,
      padding: "7px 16px",
      fontSize: 13,
      fontWeight: 700,
      cursor: "pointer",
      fontFamily: "inherit"
    }
  }, "\u062D\u0641\u0638"), /*#__PURE__*/React.createElement("button", {
    onClick: () => setEdit(null),
    style: {
      ...inp,
      cursor: "pointer"
    }
  }, "\u0625\u0644\u063A\u0627\u0621"), splits && splits[edit.acc.name] && /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      const n = {
        ...splits
      };
      delete n[edit.acc.name];
      onSaveSplits(n);
      setEdit(null);
    },
    style: {
      ...inp,
      cursor: "pointer",
      color: RED_INK
    }
  }, "\u0625\u0644\u063A\u0627\u0621 \u0627\u0644\u062A\u0642\u0633\u064A\u0645")))), /*#__PURE__*/React.createElement(Card, {
    style: {
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: "print-dist",
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "14px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14,
      marginTop: 2
    }
  }, "\u0642\u0627\u0626\u0645\u0629 \u062A\u0648\u0632\u064A\u0639 \u0627\u0644\u0623\u0631\u0628\u0627\u062D"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, "\u0639\u0646 \u0633\u0646\u0629 ", yearLabel, upToLabel ? ` — حتى نهاية ${upToLabel}` : "")), !totals ? /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 24,
      textAlign: "center",
      color: "#5A6A80",
      fontSize: 12.5
    }
  }, "\u0645\u0641\u064A\u0634 \u062D\u0633\u0627\u0628\u0627\u062A \u0631\u0623\u0633 \u0645\u0627\u0644 \u0634\u0631\u0643\u0627\u0621 \u0641\u064A \u0627\u0644\u0645\u064A\u0632\u0627\u0646 \u2014 \u0635\u0646\u0651\u0641\u0647\u0627 \xAB\u062D\u0642\u0648\u0642 \u0645\u0644\u0643\u064A\u0629 \u2014 \u0631\u0623\u0633 \u0627\u0644\u0645\u0627\u0644\xBB \u0639\u0634\u0627\u0646 \u0627\u0644\u0642\u0627\u0626\u0645\u0629 \u062A\u062A\u062D\u0633\u0628.") : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      padding: "12px 14px",
      background: BLUE_TINT,
      fontWeight: 700,
      color: INK,
      fontSize: 14
    }
  }, /*#__PURE__*/React.createElement("span", null, "\u0635\u0627\u0641\u064A \u0631\u0628\u062D \u0627\u0644\u0633\u0646\u0629 \u0627\u0644\u0642\u0627\u0628\u0644 \u0644\u0644\u062A\u0648\u0632\u064A\u0639"), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr"
    }
  }, fmt(dist.netProfit))), /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse"
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE,
      color: "#fff"
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      ...th,
      textAlign: "right"
    }
  }, "\u0627\u0644\u0634\u0631\u064A\u0643"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0631\u0623\u0633 \u0627\u0644\u0645\u0627\u0644"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0627\u0644\u0646\u0633\u0628\u0629"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0646\u0635\u064A\u0628\u0647 \u0645\u0646 \u0627\u0644\u0631\u0628\u062D"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u062C\u0627\u0631\u064A \u0627\u0644\u0634\u0631\u064A\u0643"), /*#__PURE__*/React.createElement("th", {
    style: th
  }, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"))), /*#__PURE__*/React.createElement("tbody", null, partners.map((p, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: "1px solid #E3E9EF",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      direction: "rtl",
      textAlign: "right",
      fontWeight: 700
    }
  }, p.name), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(p.capital)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, (p.pct * 100).toFixed(2), "%"), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      fontWeight: 700,
      color: GREEN_INK
    }
  }, fmt(p.profitShare)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      color: p.currentBal < 0 ? RED_INK : INK
    }
  }, fmt(p.currentBal)), /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      fontWeight: 700
    }
  }, fmt(p.net)))), /*#__PURE__*/React.createElement("tr", {
    style: {
      background: INK,
      color: "#fff",
      fontWeight: 700
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      ...td,
      direction: "rtl",
      textAlign: "right"
    }
  }, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(totals.capital)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, "100%"), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(totals.profitShare)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(totals.currentBal)), /*#__PURE__*/React.createElement("td", {
    style: td
  }, fmt(totals.net))))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "10px 14px",
      fontSize: 10.5,
      color: "#64748B",
      lineHeight: 1.8
    }
  }, "\u0627\u0644\u062A\u0648\u0632\u064A\u0639 \u0628\u0646\u0633\u0628\u0629 \u0631\u0623\u0633 \u0627\u0644\u0645\u0627\u0644. \xAB\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A\xBB = \u0646\u0635\u064A\u0628\u0647 \u0645\u0646 \u0627\u0644\u0631\u0628\u062D + \u0631\u0635\u064A\u062F \u062C\u0627\u0631\u064A \u0627\u0644\u0634\u0631\u064A\u0643 (\u0627\u0644\u0645\u0633\u062D\u0648\u0628\u0627\u062A \u0628\u0627\u0644\u0633\u0627\u0644\u0628).", dist.currentNote ? ` ${dist.currentNote}` : "", dist.splits.length > 0 && ` رأس مال ${[...new Set(dist.splits.map(x => x.from))].join("، ")} مقسّم: ${dist.splits.map(x => `${x.name} ${fmt(x.capital)}`).join(" + ")}.`, dist.unmatched && dist.unmatched.length > 0 && ` جاري غير منسوب لشريك (${dist.unmatched.map(u => typeof u === "string" ? u : (u && u.name ? String(u.name) : "")).filter(Boolean).join("، ")}) اتوزّع بنسب رأس المال.`), dist.warnings.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      margin: "0 14px 12px",
      padding: "8px 12px",
      background: "#faeceb",
      color: RED_INK,
      borderRadius: 8,
      fontSize: 11.5,
      lineHeight: 1.8,
      fontWeight: 600
    }
  }, dist.warnings.map((w, i) => /*#__PURE__*/React.createElement("div", {
    key: i
  }, "\u26A0 ", w)))))));
}
function TopDebtorsReport({
  periods,
  year,
  companyName,
  topN
}) {
  const printId = "print-debtors";
  const {
    rows,
    asOfLabel,
    totalDebtAll,
    totals
  } = useMemo(() => topDebtorsReport(periods, year, topN), [periods, year, topN]);
  const pctColor = p => p >= 0.2 ? RED_INK : p >= 0.1 ? "#b7791f" : "inherit";
  return /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 900
    }
  }, /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 0,
      maxWidth: 900,
      background: "#fff",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: printId,
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "14px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14,
      marginTop: 2
    }
  }, "\u0623\u0643\u0628\u0631 \u0627\u0644\u0639\u0645\u0644\u0627\u0621 \u0645\u062F\u064A\u0648\u0646\u064A\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, "\u0643\u0645\u0627 \u0641\u064A \u0646\u0647\u0627\u064A\u0629 ", asOfLabel, " \u2014 \u0625\u062C\u0645\u0627\u0644\u064A \u0645\u062F\u064A\u0648\u0646\u064A\u0629 \u0643\u0644 \u0627\u0644\u0639\u0645\u0644\u0627\u0621: ", fmt(totalDebtAll))), /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse",
      tableLayout: "fixed"
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE,
      color: "#fff",
      fontSize: 11
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      width: 24
    }
  }, "\u0645"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "right",
      width: "28%"
    }
  }, "\u0627\u0644\u0639\u0645\u064A\u0644"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      width: "20%"
    }
  }, "\u0627\u0644\u0645\u062F\u064A\u0648\u0646\u064A\u0629 \u0627\u0644\u062D\u0627\u0644\u064A\u0629"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      width: "16%"
    }
  }, "% \u0645\u0646 \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u062F\u064A\u0648\u0646\u064A\u0629"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "right"
    }
  }, "\u0645\u0644\u0627\u062D\u0638\u0627\u062A"))), /*#__PURE__*/React.createElement("tbody", null, rows.map((r, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: "1px solid #E3E9EF",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 5px",
      width: 24,
      color: "#64748B",
      fontSize: 10,
      textAlign: "center"
    }
  }, i + 1), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 5px",
      fontSize: 11.5,
      wordBreak: "break-word"
    }
  }, r.name, /*#__PURE__*/React.createElement(AccCode, {
    code: r.code
  })), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 11.5,
      fontWeight: 600
    }
  }, fmt(r.debt)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 11.5,
      fontWeight: 700,
      color: pctColor(r.pctOfTotal)
    }
  }, (r.pctOfTotal * 100).toFixed(1), "%"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 5px",
      fontSize: 9.5,
      color: "#2F3E4F",
      lineHeight: 1.5,
      wordBreak: "break-word"
    }
  }, r.note))), rows.length === 0 && /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
    colSpan: 5,
    style: {
      padding: 22,
      textAlign: "center",
      color: "#5A6A80",
      fontSize: 12.5
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u0641\u062A\u0631\u0627\u062A \u0645\u0631\u0641\u0648\u0639\u0629 \u0644\u0647\u0630\u0647 \u0627\u0644\u0633\u0646\u0629\u060C \u0623\u0648 \u0644\u0627 \u064A\u0648\u062C\u062F \u0639\u0645\u0644\u0627\u0621 \u0645\u062F\u064A\u0646\u0648\u0646.")), rows.length > 0 && totals && /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE_TINT,
      fontWeight: 700,
      borderTop: `2px solid ${INK}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 5px"
    }
  }), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 5px",
      fontSize: 11.5
    }
  }, "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0639\u0645\u0644\u0627\u0621 \u0627\u0644\u0645\u0639\u0631\u0648\u0636\u064A\u0646 (", rows.length, ")"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 11.5
    }
  }, fmt(totals.debt)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 11.5
    }
  }, (totals.pctOfTotal * 100).toFixed(1), "%"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 5px",
      fontSize: 9.5,
      color: "#2F3E4F"
    }
  }, "\u0645\u0646 \u0625\u062C\u0645\u0627\u0644\u064A \u0645\u062F\u064A\u0648\u0646\u064A\u0629 \u0643\u0644 \u0627\u0644\u0639\u0645\u0644\u0627\u0621")))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "10px 14px",
      fontSize: 10.5,
      color: "#64748B",
      lineHeight: 1.7
    }
  }, "\xAB% \u0645\u0646 \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u062F\u064A\u0648\u0646\u064A\u0629\xBB \u062A\u0642\u064A\u0633 \u062D\u0635\u0629 \u0643\u0644 \u0639\u0645\u064A\u0644 \u0645\u0646 \u0625\u062C\u0645\u0627\u0644\u064A \u0645\u062F\u064A\u0648\u0646\u064A\u0629 *\u0643\u0644* \u0627\u0644\u0639\u0645\u0644\u0627\u0621 (\u0645\u0634 \u0628\u0633 \u0627\u0644\u0645\u0639\u0631\u0648\u0636\u064A\u0646 \u0647\u0646\u0627) \u2014 \u0646\u0633\u0628\u0629 \u0639\u0627\u0644\u064A\u0629 \u062A\u0639\u0646\u064A \u062A\u0631\u0643\u0651\u0632 \u0645\u062E\u0627\u0637\u0631\u0629 \u0641\u064A \u0639\u0645\u064A\u0644 \u0648\u0627\u062D\u062F. \u0627\u0644\u0623\u0631\u0642\u0627\u0645 \u0647\u064A \u0623\u0631\u0635\u062F\u0629 \u0645\u0633\u062A\u062D\u0642\u0629 \u0643\u0645\u0627 \u0641\u064A \u0646\u0647\u0627\u064A\u0629 ", asOfLabel, "."))));
}
function TopDebtorsCompareReport({
  periods,
  companyName,
  keyA,
  keyB,
  topN,
  availablePeriods,
  onChangeA,
  onChangeB,
  selAId,
  selBId,
  readOnly
}) {
  const printId = "print-debtors-compare";
  const {
    rows,
    labelA,
    labelB,
    totalA,
    totalB,
    totals
  } = useMemo(() => topDebtorsCompareReport(periods, keyA, keyB, topN), [periods, keyA, keyB, topN]);
  const diffColor = diff => diff < -0.004 ? "#1F5FBF" : diff > 0.004 ? RED_INK : "inherit";
  return /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 900
    }
  }, !readOnly && /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: {
      padding: "10px 14px",
      display: "flex",
      gap: 10,
      alignItems: "center",
      flexWrap: "wrap",
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 10,
      marginBottom: 10
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 12.5,
      color: "#45566B",
      fontWeight: 600
    }
  }, "\u0642\u0627\u0631\u0646 \u0645\u062F\u064A\u0648\u0646\u064A\u0629:"), /*#__PURE__*/React.createElement(Select, {
    value: selAId || "",
    onChange: e => onChangeA(e.target.value),
    style: {
      minWidth: 160
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "\u062A\u0644\u0642\u0627\u0626\u064A (\u0627\u0644\u0641\u062A\u0631\u0629 \u0627\u0644\u0633\u0627\u0628\u0642\u0629)"), (availablePeriods || []).map(p => /*#__PURE__*/React.createElement("option", {
    key: p.id,
    value: p.id
  }, MONTH_NAMES[p.month - 1], " ", p.year))), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 12.5,
      color: "#45566B"
    }
  }, "\u0645\u0642\u0627\u0628\u0644"), /*#__PURE__*/React.createElement(Select, {
    value: selBId || "",
    onChange: e => onChangeB(e.target.value),
    style: {
      minWidth: 160
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "\u062A\u0644\u0642\u0627\u0626\u064A (\u0622\u062E\u0631 \u0641\u062A\u0631\u0629)"), (availablePeriods || []).map(p => /*#__PURE__*/React.createElement("option", {
    key: p.id,
    value: p.id
  }, MONTH_NAMES[p.month - 1], " ", p.year)))), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 0,
      maxWidth: 900,
      background: "#fff",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: printId,
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "14px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14,
      marginTop: 2
    }
  }, "\u0645\u0642\u0627\u0631\u0646\u0629 \u0623\u0643\u0628\u0631 \u0627\u0644\u0639\u0645\u0644\u0627\u0621 \u0645\u062F\u064A\u0648\u0646\u064A\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, labelA, " \u0645\u0642\u0627\u0628\u0644 ", labelB, " \u2014 \u0625\u062C\u0645\u0627\u0644\u064A \u0645\u062F\u064A\u0648\u0646\u064A\u0629 \u0643\u0644 \u0627\u0644\u0639\u0645\u0644\u0627\u0621: ", fmt(totalA), " \u2190 ", fmt(totalB))), /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse",
      tableLayout: "fixed"
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE,
      color: "#fff",
      fontSize: 10.5
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 4px",
      width: 22
    }
  }, "\u0645"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 4px",
      textAlign: "right",
      width: "21%"
    }
  }, "\u0627\u0644\u0639\u0645\u064A\u0644"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 4px",
      textAlign: "left",
      width: "14%"
    }
  }, labelA), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 4px",
      textAlign: "left",
      width: "14%"
    }
  }, labelB), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 4px",
      textAlign: "left",
      width: "13%"
    }
  }, "\u0627\u0644\u0641\u0631\u0642"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 4px",
      textAlign: "left",
      width: "10%"
    }
  }, "% \u0627\u0644\u062A\u063A\u064A\u064A\u0631"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 4px",
      textAlign: "right"
    }
  }, "\u0645\u0644\u0627\u062D\u0638\u0627\u062A"))), /*#__PURE__*/React.createElement("tbody", null, rows.map((r, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: "1px solid #E3E9EF",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 4px",
      width: 22,
      color: "#64748B",
      fontSize: 9.5,
      textAlign: "center"
    }
  }, i + 1), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 4px",
      fontSize: 10.5,
      wordBreak: "break-word"
    }
  }, r.name, /*#__PURE__*/React.createElement(AccCode, {
    code: r.code
  })), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 4px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, fmt(r.debtA)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 4px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      fontWeight: 600
    }
  }, fmt(r.debtB)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 4px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      fontWeight: 700,
      color: diffColor(r.diff)
    }
  }, r.diff > 0.004 ? "+" : "", fmt(r.diff)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 4px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      color: diffColor(r.diff)
    }
  }, r.isNew ? "جديد" : `${r.pctChange >= 0 ? "+" : ""}${(r.pctChange * 100).toFixed(1)}%`), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 4px",
      fontSize: 9,
      color: "#2F3E4F",
      lineHeight: 1.5,
      wordBreak: "break-word"
    }
  }, r.note))), rows.length === 0 && /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
    colSpan: 7,
    style: {
      padding: 22,
      textAlign: "center",
      color: "#5A6A80",
      fontSize: 12.5
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u0628\u064A\u0627\u0646\u0627\u062A \u0643\u0627\u0641\u064A\u0629 \u0644\u0644\u0645\u0642\u0627\u0631\u0646\u0629 \u0628\u064A\u0646 \u0627\u0644\u0641\u062A\u0631\u062A\u064A\u0646 \u0627\u0644\u0645\u062E\u062A\u0627\u0631\u062A\u064A\u0646.")), rows.length > 0 && totals && /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE_TINT,
      fontWeight: 700,
      borderTop: `2px solid ${INK}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px"
    }
  }), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px",
      fontSize: 10.5
    }
  }, "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0639\u0645\u0644\u0627\u0621 \u0627\u0644\u0645\u0639\u0631\u0648\u0636\u064A\u0646 (", rows.length, ")"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, fmt(totals.debtA)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, fmt(totals.debtB)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      color: diffColor(totals.diff)
    }
  }, totals.diff > 0.004 ? "+" : "", fmt(totals.diff)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px"
    }
  }), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 4px",
      fontSize: 9,
      color: "#2F3E4F"
    }
  }, "\u0627\u0644\u0641\u0631\u0642 \u0633\u0627\u0644\u0628 = \u062A\u062D\u0635\u064A\u0644\u060C \u0645\u0648\u062C\u0628 = \u0632\u064A\u0627\u062F\u0629 \u0645\u062F\u064A\u0648\u0646\u064A\u0629")))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "10px 14px",
      fontSize: 10.5,
      color: "#64748B",
      lineHeight: 1.7
    }
  }, "\u0627\u0644\u062A\u0631\u062A\u064A\u0628 \u062D\u0633\u0628 \u0645\u062F\u064A\u0648\u0646\u064A\u0629 ", labelB, " (\u0627\u0644\u0623\u062D\u062F\u062B). \xAB\u062C\u062F\u064A\u062F\xBB \u064A\u0639\u0646\u064A \u0639\u0645\u064A\u0644 \u0644\u0645 \u062A\u0643\u0646 \u0644\u0647 \u0645\u062F\u064A\u0648\u0646\u064A\u0629 \u0645\u0639\u062A\u0628\u0631\u0629 \u0641\u064A ", labelA, "."))));
}
function BranchIncomeReport({
  periods,
  year,
  companyName,
  branchSettings,
  setBranchSettings,
  readOnly
}) {
  const printId = "print-branch";
  const [editOpen, setEditOpen] = useState(false);
  const map = branchSettings && branchSettings.map || {};
  const split = branchSettings && branchSettings.split || {};
  const rawNames = useMemo(() => discoverBranches(periods, year), [periods, year]);
  const {
    branches,
    unallocated,
    yearLabel,
    hasData
  } = useMemo(() => branchIncomeReport(periods, year, map, split), [periods, year, branchSettings]);
  const canonList = useMemo(() => {
    const s = new Set();
    rawNames.forEach(r => {
      const v = map[r];
      if (v && v !== "__none__") s.add(v);else if (!v) s.add(r);
    });
    return Array.from(s).sort();
  }, [rawNames, branchSettings]);
  const setMap = (raw, val) => setBranchSettings({
    ...(branchSettings || {}),
    map: {
      ...map,
      [raw]: val
    }
  });
  const setSplit = (b, val) => setBranchSettings({
    ...(branchSettings || {}),
    split: {
      ...split,
      [b]: val
    }
  });
  const C = v => fmt(v);
  return /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 1100
    }
  }, !readOnly && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 14,
      marginBottom: 12
    },
    className: "no-print"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 8
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: "#45566B"
    }
  }, "\u0627\u0644\u0641\u0631\u0648\u0639 \u0628\u062A\u062A\u0642\u0631\u064A \u0645\u0646 \u0623\u0633\u0645\u0627\u0621 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A. \u0644\u0648 \u0646\u0641\u0633 \u0627\u0644\u0641\u0631\u0639 \u0645\u0643\u062A\u0648\u0628 \u0628\u0623\u0633\u0645\u0627\u0621 \u0645\u062E\u062A\u0644\u0641\u0629 \u0641\u064A \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A \u0648\u0627\u0644\u062A\u0643\u0644\u0641\u0629\u060C \u0627\u0631\u0628\u0637\u0647\u0645 \u0645\u0646 \u0647\u0646\u0627."), /*#__PURE__*/React.createElement(GhostBtn, {
    onClick: () => setEditOpen(!editOpen)
  }, editOpen ? "إغلاق الربط" : "⚙ ربط الفروع")), editOpen && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 12,
      borderTop: `1px solid ${RULE}`,
      paddingTop: 12
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: "#64748B",
      marginBottom: 10,
      lineHeight: 1.6
    }
  }, "\u0627\u0643\u062A\u0628 \u0646\u0641\u0633 \u0627\u0644\u0627\u0633\u0645 \u0627\u0644\u0645\u0648\u062D\u0651\u062F \u0644\u0644\u0623\u0633\u0645\u0627\u0621 \u0627\u0644\u0644\u064A \u062A\u062E\u0635 \u0641\u0631\u0639 \u0648\u0627\u062D\u062F (\u0645\u062B\u0627\u0644: \u0627\u0643\u062A\u0628 \xAB\u0627\u0644\u0627\u0633\u0643\u0646\u062F\u0631\u064A\u0629\xBB \u062C\u0646\u0628 \xAB\u0645\u062E\u0632\u0646 \u0627\u0644\u0627\u0633\u0643\u0646\u062F\u0631\u064A\u0629\xBB \u0648\xAB\u0645\u062E\u0632\u0646 \u0627\u0644\u0627\u0633\u0643\u0646\u062F\u0631\u064A\u0629 PVC\xBB). \u0633\u064A\u0628\u0647\u0627 \u0641\u0627\u0636\u064A\u0629 \u0644\u0648 \u0627\u0644\u0627\u0633\u0645 \u0635\u062D \u0632\u064A \u0645\u0627 \u0647\u0648."), /*#__PURE__*/React.createElement("div", {
    style: {
      maxHeight: 320,
      overflowY: "auto",
      border: `1px solid ${RULE}`,
      borderRadius: 8
    }
  }, rawNames.map((r, i) => /*#__PURE__*/React.createElement("div", {
    key: r,
    style: {
      padding: "8px 10px",
      borderBottom: i < rawNames.length - 1 ? `1px solid ${RULE}` : "none",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: INK,
      marginBottom: 5,
      fontWeight: 600
    }
  }, r), /*#__PURE__*/React.createElement("input", {
    value: map[r] === "__none__" ? "" : map[r] || "",
    placeholder: "\u0627\u0644\u0627\u0633\u0645 \u0627\u0644\u0645\u0648\u062D\u0651\u062F (\u0627\u062A\u0631\u0643\u0647 \u0641\u0627\u0636\u064A \u0644\u0648 \u0645\u0638\u0628\u0648\u0637)",
    onChange: e => setMap(r, e.target.value),
    style: {
      width: "100%",
      boxSizing: "border-box",
      padding: "7px 9px",
      border: `1px solid ${RULE}`,
      borderRadius: 6,
      fontSize: 12.5,
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  })))), /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 16,
      borderTop: `1px solid ${RULE}`,
      paddingTop: 12
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      fontWeight: 700,
      color: INK,
      marginBottom: 4
    }
  }, "\u062A\u0648\u0632\u064A\u0639 \u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A \u063A\u064A\u0631 \u0627\u0644\u0645\u0631\u062A\u0628\u0637\u0629 \u0628\u0641\u0631\u0639 (", C(unallocated), " \u062C.\u0645.)"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11.5,
      color: "#64748B",
      marginBottom: 10,
      lineHeight: 1.6
    }
  }, "\u0627\u0643\u062A\u0628 \u0648\u0632\u0646 \u0644\u0643\u0644 \u0641\u0631\u0639 (\u0645\u062B\u0627\u0644: \u0637\u0646\u0637\u0627 3 \u0648\u0627\u0644\u0627\u0633\u0643\u0646\u062F\u0631\u064A\u0629 1 \u064A\u0639\u0646\u064A \xBE \u0648\xBC). \u0644\u0648 \u0633\u064A\u0628\u062A\u0647\u0627 \u0643\u0644\u0647\u0627 \u0641\u0627\u0636\u064A\u0629 \u0647\u062A\u062A\u0648\u0632\u0639 \u0628\u0646\u0633\u0628\u0629 \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A."), /*#__PURE__*/React.createElement("div", {
    style: {
      border: `1px solid ${RULE}`,
      borderRadius: 8,
      overflow: "hidden"
    }
  }, canonList.map((b, i) => /*#__PURE__*/React.createElement("div", {
    key: b,
    style: {
      display: "flex",
      alignItems: "center",
      gap: 10,
      padding: "8px 10px",
      borderBottom: i < canonList.length - 1 ? `1px solid ${RULE}` : "none",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 12.5,
      flex: 1,
      fontWeight: 600,
      color: INK
    }
  }, b), /*#__PURE__*/React.createElement("input", {
    type: "number",
    min: "0",
    step: "any",
    value: split[b] === undefined ? "" : split[b],
    placeholder: "\u2014",
    onChange: e => setSplit(b, e.target.value === "" ? undefined : parseFloat(e.target.value)),
    style: {
      width: 72,
      padding: "6px 8px",
      border: `1px solid ${RULE}`,
      borderRadius: 6,
      fontSize: 12.5,
      textAlign: "center"
    }
  }))))))), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 0,
      maxWidth: 1100,
      background: "#fff",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: printId,
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "14px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14,
      marginTop: 2
    }
  }, "\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062F\u062E\u0644 \u062D\u0633\u0628 \u0627\u0644\u0641\u0631\u0639 / \u0627\u0644\u0645\u062E\u0632\u0646"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, "\u062E\u0644\u0627\u0644 ", yearLabel || year)), !hasData ? /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 30,
      textAlign: "center",
      color: "#5A6A80",
      fontSize: 12.5
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u062D\u0633\u0627\u0628\u0627\u062A \u0645\u0631\u062A\u0628\u0637\u0629 \u0628\u0641\u0631\u0648\u0639 \u0641\u064A \u0647\u0630\u0647 \u0627\u0644\u0633\u0646\u0629 (\u0627\u0644\u0623\u0633\u0645\u0627\u0621 \u0644\u0627\u0632\u0645 \u062A\u062D\u062A\u0648\u064A \u0639\u0644\u0649 \xAB\u0645\u062E\u0632\u0646\xBB \u0623\u0648 \xAB\u0645\u062E\u0627\u0632\u0646\xBB \u0623\u0648 \xAB\u0641\u0631\u0639\xBB).") : /*#__PURE__*/React.createElement("div", {
    style: {
      overflowX: "auto"
    }
  }, /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse",
      tableLayout: "fixed",
      minWidth: 760
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE,
      color: "#fff",
      fontSize: 10.5
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "right",
      width: "14%"
    }
  }, "\u0627\u0644\u0641\u0631\u0639"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left"
    }
  }, "\u0635\u0627\u0641\u064A \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left"
    }
  }, "\u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left"
    }
  }, "\u0645\u062C\u0645\u0644 \u0627\u0644\u0631\u0628\u062D"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      width: "8%"
    }
  }, "\u0627\u0644\u0647\u0627\u0645\u0634"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left"
    }
  }, "\u0645\u0635\u0631\u0648\u0641\u0627\u062A \u0645\u0628\u0627\u0634\u0631\u0629"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left"
    }
  }, "\u0645\u0635\u0631\u0648\u0641\u0627\u062A \u0645\u0648\u0632\u0651\u0639\u0629"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left"
    }
  }, "\u0635\u0627\u0641\u064A \u0627\u0644\u0631\u0628\u062D"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      width: "8%"
    }
  }, "\u0647\u0627\u0645\u0634 \u0635\u0627\u0641\u064A"))), /*#__PURE__*/React.createElement("tbody", null, branches.map((b, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: "1px solid #E3E9EF",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      fontSize: 11,
      fontWeight: 700,
      wordBreak: "break-word"
    }
  }, b.name), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, C(b.netSales)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, C(b.cogs)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      fontWeight: 600
    }
  }, C(b.grossProfit)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      color: b.grossMargin < 0.03 ? RED_INK : "inherit"
    }
  }, (b.grossMargin * 100).toFixed(1), "%"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, C(b.directOpex)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      color: "#64748B"
    }
  }, C(b.allocOpex)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      fontWeight: 700,
      color: b.netProfit >= 0 ? GREEN_INK : RED_INK
    }
  }, C(b.netProfit)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, (b.netMargin * 100).toFixed(1), "%"))), /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE_TINT,
      fontWeight: 700,
      borderTop: `2px solid ${INK}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 5px",
      fontSize: 11
    }
  }, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"), ["netSales", "cogs", "grossProfit"].map(k => /*#__PURE__*/React.createElement("td", {
    key: k,
    style: {
      padding: "7px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, C(branches.reduce((s, b) => s + b[k], 0)))), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 5px"
    }
  }), ["directOpex", "allocOpex", "netProfit"].map(k => /*#__PURE__*/React.createElement("td", {
    key: k,
    style: {
      padding: "7px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, C(branches.reduce((s, b) => s + b[k], 0)))), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "7px 5px"
    }
  }))))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "10px 14px",
      fontSize: 10,
      color: "#64748B",
      lineHeight: 1.7
    }
  }, "\u0627\u0644\u0641\u0631\u0639 \u0628\u064A\u062A\u062D\u062F\u062F \u0645\u0646 \u0627\u0633\u0645 \u0627\u0644\u062D\u0633\u0627\u0628 (\u0628\u0639\u062F \u0643\u0644\u0645\u0629 \xAB\u0645\u062E\u0632\u0646/\u0645\u062E\u0627\u0632\u0646/\u0641\u0631\u0639\xBB). \xAB\u0645\u0635\u0631\u0648\u0641\u0627\u062A \u0645\u0648\u0632\u0651\u0639\u0629\xBB \u0647\u064A \u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A \u063A\u064A\u0631 \u0627\u0644\u0645\u0631\u062A\u0628\u0637\u0629 \u0628\u0641\u0631\u0639 (", C(unallocated), " \u062C.\u0645.) \u0645\u0648\u0632\u0651\u0639\u0629 \u062D\u0633\u0628 \u0627\u0644\u0646\u0633\u0628 \u0627\u0644\u0645\u062D\u062F\u062F\u0629. \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u0644\u064A \u0645\u0634 \u0645\u062A\u0628\u0648\u0639\u0629 \u0628\u0627\u0633\u0645 \u0641\u0631\u0639 (\u0632\u064A \u0625\u064A\u0631\u0627\u062F\u0627\u062A \u0627\u0644\u0646\u0642\u0644 \u0648\u0627\u0644\u0625\u064A\u0631\u0627\u062F\u0627\u062A \u0627\u0644\u0645\u062A\u0646\u0648\u0639\u0629) \u0645\u0634 \u062F\u0627\u062E\u0644\u0629 \u0641\u064A \u0627\u0644\u062C\u062F\u0648\u0644 \u062F\u0647\u060C \u0639\u0634\u0627\u0646 \u0643\u062F\u0647 \u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A \u0647\u0646\u0627 \u0623\u0642\u0644 \u0645\u0646 \u0625\u062C\u0645\u0627\u0644\u064A \u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062F\u062E\u0644 \u0627\u0644\u0643\u0644\u064A\u0629."))));
}
function CustomersSuppliersReport({
  periods,
  year,
  companyName,
  which = "both",
  printIdOverride,
  doc
}) {
  const printId = printIdOverride || "print-cs";
  const {
    asOfLabel,
    groups
  } = useMemo(() => customersSuppliersReport(periods, year), [periods, year]);
  if (doc && groups) return H(PdCS, { groups, asOfLabel, companyName, which });
  const allGroupDefs = groups ? [{
    key: "customers",
    title: "العملاء",
    totalAll: round2(groups.customerDebt.total - groups.customerPrepaid.total),
    items: [{
      key: "customerDebt",
      title: "عملاء عليهم (مدينون لنا)",
      data: groups.customerDebt,
      color: RED_INK
    }, {
      key: "customerPrepaid",
      title: "عملاء لهم (دفعوا مقدّمًا)",
      data: groups.customerPrepaid,
      color: GREEN_INK
    }]
  }, {
    key: "suppliers",
    title: "الموردون",
    totalAll: round2(groups.supplierDebt.total - groups.supplierPrepaid.total),
    items: [{
      key: "supplierDebt",
      title: "موردون عليهم (نحن مديونون لهم)",
      data: groups.supplierDebt,
      color: RED_INK
    }, {
      key: "supplierPrepaid",
      title: "موردون لهم (دفعنا لهم مقدّمًا)",
      data: groups.supplierPrepaid,
      color: GREEN_INK
    }]
  }] : [];
  const groupDefs = allGroupDefs.filter(g => which === "both" || g.key === which);
  const titleLabel = which === "customers" ? "كشف أرصدة العملاء" : which === "suppliers" ? "كشف أرصدة الموردين" : "كشف أرصدة العملاء والموردين";
  return /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 900
    }
  }, /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 0,
      maxWidth: 900,
      background: "#fff",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: printId,
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "14px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14,
      marginTop: 2
    }
  }, titleLabel), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, "\u0643\u0645\u0627 \u0641\u064A \u0646\u0647\u0627\u064A\u0629 ", asOfLabel)), !groups && /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 30,
      textAlign: "center",
      color: "#5A6A80",
      fontSize: 12.5
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u0641\u062A\u0631\u0627\u062A \u0645\u0631\u0641\u0648\u0639\u0629 \u0644\u0647\u0630\u0647 \u0627\u0644\u0633\u0646\u0629."), groupDefs.map((grp, gi) => /*#__PURE__*/React.createElement("div", {
    key: grp.key,
    style: {
      marginTop: gi > 0 ? 22 : 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      padding: "9px 14px",
      fontSize: 15,
      fontWeight: 700,
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center"
    }
  }, /*#__PURE__*/React.createElement("span", null, grp.key === "customers" ? "👥 " : "🚚 ", grp.title), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 11.5,
      fontWeight: 400,
      opacity: 0.85
    }
  }, "\u0635\u0627\u0641\u064A \u0627\u0644\u0631\u0635\u064A\u062F: ", fmt(Math.abs(grp.totalAll)), " ", grp.totalAll >= 0 ? "(علينا)" : "(لنا)")), grp.items.map(sec => /*#__PURE__*/React.createElement("div", {
    key: sec.key,
    style: {
      borderTop: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#B8892B",
      color: "#fff",
      padding: "7px 12px",
      fontSize: 12,
      fontWeight: 700,
      display: "flex",
      justifyContent: "space-between"
    }
  }, /*#__PURE__*/React.createElement("span", null, sec.title), /*#__PURE__*/React.createElement("span", {
    style: {
      fontWeight: 400,
      opacity: 0.9
    }
  }, sec.data.rows.length, " \u062D\u0633\u0627\u0628")), sec.data.rows.length === 0 ? /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "10px 12px",
      fontSize: 11.5,
      color: "#64748B",
      textAlign: "center"
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u062D\u0633\u0627\u0628\u0627\u062A \u0641\u064A \u0647\u0630\u0647 \u0627\u0644\u0645\u062C\u0645\u0648\u0639\u0629") : /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse"
    }
  }, /*#__PURE__*/React.createElement("tbody", null, sec.data.rows.map((r, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: "1px solid #eee7d8",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 12px",
      width: 22,
      color: "#64748B",
      fontSize: 10,
      textAlign: "center"
    }
  }, i + 1), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 8px",
      fontSize: 11.5
    }
  }, r.name), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 12px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 11.5,
      fontWeight: 600
    }
  }, fmt(r.amount)))), /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE_TINT,
      fontWeight: 700
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 12px"
    }
  }), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      fontSize: 11.5
    }
  }, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 12px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 12,
      color: sec.color
    }
  }, fmt(sec.data.total))))))))))));
}
function ExpenseVsSalesReport({
  periods,
  year,
  companyName
}) {
  const printId = "print-exp";
  const [selectedMonth, setSelectedMonth] = useState(0); // 0 = كل السنة
  const availableMonths = useMemo(() => (periods || []).filter(p => p.year === year).map(p => p.month).sort((a, b) => a - b), [periods, year]);
  const {
    rows,
    totalSales,
    totalExpense,
    overallRatio,
    yearLabel,
    monthCount
  } = useMemo(() => expenseVsSalesReport(periods, year, selectedMonth || null), [periods, year, selectedMonth]);
  const flaggedCount = rows.filter(r => r.flagged).length;
  return /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 1000
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: {
      display: "flex",
      alignItems: "center",
      gap: 8,
      marginBottom: 10,
      flexWrap: "wrap"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 12.5,
      color: INK,
      fontWeight: 600
    }
  }, "\u0627\u0644\u0641\u062A\u0631\u0629:"), /*#__PURE__*/React.createElement(Select, {
    value: selectedMonth,
    onChange: e => setSelectedMonth(Number(e.target.value)),
    style: {
      minWidth: 160
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: 0
  }, "\u0643\u0644 \u0627\u0644\u0633\u0646\u0629 (", year, ")"), availableMonths.map(m => /*#__PURE__*/React.createElement("option", {
    key: m,
    value: m
  }, MONTH_NAMES[m - 1], " ", year)))), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 0,
      maxWidth: 1000,
      background: "#fff",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: printId,
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "14px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14,
      marginTop: 2
    }
  }, "\u0645\u0642\u0627\u0631\u0646\u0629 \u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A \u0628\u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, "\u062E\u0644\u0627\u0644 ", yearLabel || year, monthCount > 1 ? ` (${monthCount} شهور)` : "")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(4,1fr)",
      gap: 1,
      background: RULE
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff",
      padding: "10px 8px",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10,
      color: "#64748B",
      marginBottom: 3
    }
  }, "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 12.8,
      fontWeight: 700,
      color: INK,
      direction: "ltr"
    }
  }, fmt(totalSales))), /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff",
      padding: "10px 8px",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10,
      color: "#64748B",
      marginBottom: 3
    }
  }, "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 12.8,
      fontWeight: 700,
      color: INK,
      direction: "ltr"
    }
  }, fmt(totalExpense))), /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff",
      padding: "10px 8px",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10,
      color: "#64748B",
      marginBottom: 3
    }
  }, "\u0646\u0633\u0628\u0629 \u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A \u0645\u0646 \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 12.8,
      fontWeight: 700,
      color: overallRatio >= 0.3 ? RED_INK : INK,
      direction: "ltr"
    }
  }, (overallRatio * 100).toFixed(1), "%")), /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff",
      padding: "10px 8px",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10,
      color: "#64748B",
      marginBottom: 3
    }
  }, "\u0628\u0646\u0648\u062F \u062A\u0633\u062A\u062D\u0642 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 12.8,
      fontWeight: 700,
      color: flaggedCount > 0 ? RED_INK : GREEN_INK,
      direction: "ltr"
    }
  }, flaggedCount))), /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse",
      tableLayout: "fixed"
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE,
      color: "#fff",
      fontSize: 10.5
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "5px 5px",
      width: 20
    }
  }, "\u0645"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "5px 5px",
      textAlign: "right",
      width: "18%"
    }
  }, "\u0628\u0646\u062F \u0627\u0644\u0645\u0635\u0631\u0648\u0641"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "5px 5px",
      textAlign: "left",
      width: "13%"
    }
  }, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "5px 5px",
      textAlign: "left",
      width: "10%"
    }
  }, "% \u0645\u0646 \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "5px 5px",
      textAlign: "left",
      width: "10%"
    }
  }, "% \u0645\u0646 \u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "5px 5px",
      textAlign: "left",
      width: "10%"
    }
  }, "\u0627\u0644\u062A\u063A\u064A\u0651\u0631 \u0639\u0646 \u0627\u0644\u0645\u062A\u0648\u0633\u0637"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "5px 5px",
      textAlign: "right"
    }
  }, "\u0645\u0644\u0627\u062D\u0638\u0627\u062A"))), /*#__PURE__*/React.createElement("tbody", null, rows.map((r, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: "1px solid #E3E9EF",
      background: r.flagged ? "#FBEEEC" : i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      width: 20,
      color: "#64748B",
      fontSize: 9.5,
      textAlign: "center"
    }
  }, i + 1), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      fontSize: 10.5,
      wordBreak: "break-word",
      fontWeight: r.flagged ? 700 : 400
    }
  }, r.name, /*#__PURE__*/React.createElement(AccCode, {
    code: r.code
  })), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, fmt(r.total)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      fontWeight: 700,
      color: r.pctOfSales >= 0.08 ? RED_INK : r.pctOfSales >= 0.04 ? "#b7791f" : "inherit"
    }
  }, (r.pctOfSales * 100).toFixed(1), "%"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5
    }
  }, (r.pctOfExpense * 100).toFixed(1), "%"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 10.5,
      fontWeight: r.trendPct !== null && r.trendPct >= 0.3 ? 700 : 400,
      color: r.trendPct !== null && r.trendPct >= 0.3 ? RED_INK : "inherit"
    }
  }, r.trendPct === null ? "—" : `${r.trendPct >= 0 ? "+" : ""}${(r.trendPct * 100).toFixed(0)}%`), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 5px",
      fontSize: 9,
      color: r.flagged ? "#8a2e24" : "#2F3E4F",
      lineHeight: 1.45,
      wordBreak: "break-word"
    }
  }, r.note))), rows.length === 0 && /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
    colSpan: 7,
    style: {
      padding: 22,
      textAlign: "center",
      color: "#5A6A80",
      fontSize: 12.5
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u0641\u062A\u0631\u0627\u062A \u0645\u0631\u0641\u0648\u0639\u0629 \u0644\u0647\u0630\u0647 \u0627\u0644\u0633\u0646\u0629\u060C \u0623\u0648 \u0644\u0627 \u062A\u0648\u062C\u062F \u0645\u0635\u0631\u0648\u0641\u0627\u062A \u0645\u0633\u062C\u0651\u0644\u0629.")))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "10px 14px",
      fontSize: 10,
      color: "#64748B",
      lineHeight: 1.7
    }
  }, "\xAB% \u0645\u0646 \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A\xBB \u0646\u0633\u0628\u0629 \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0628\u0646\u062F \u062E\u0644\u0627\u0644 ", yearLabel || year, " \u0645\u0646 \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A \u0644\u0646\u0641\u0633 \u0627\u0644\u0641\u062A\u0631\u0629. \xAB\u0627\u0644\u062A\u063A\u064A\u0651\u0631 \u0639\u0646 \u0627\u0644\u0645\u062A\u0648\u0633\u0637\xBB \u064A\u0642\u0627\u0631\u0646 \u0622\u062E\u0631 \u0634\u0647\u0631 \u0645\u0631\u0641\u0648\u0639 \u0628\u0645\u062A\u0648\u0633\u0637 \u0628\u0627\u0642\u064A \u0634\u0647\u0648\u0631 \u0646\u0641\u0633 \u0627\u0644\u0628\u0646\u062F (\u064A\u062D\u062A\u0627\u062C \u0623\u0643\u062A\u0631 \u0645\u0646 \u0634\u0647\u0631 \u0648\u0627\u062D\u062F \u0644\u064A\u0638\u0647\u0631). \u0627\u0644\u0628\u0646\u0648\u062F \u0627\u0644\u0645\u0638\u0644\u064E\u0651\u0644\u0629 \u0628\u0627\u0644\u0623\u062D\u0645\u0631 \u0639\u0644\u064A\u0647\u0627 \u0645\u0644\u0627\u062D\u0638\u0629 \u062A\u0633\u062A\u062D\u0642 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629 \u2014 \u0625\u0645\u0627 \u0646\u0633\u0628\u0629 \u0645\u0631\u062A\u0641\u0639\u0629 \u0645\u0646 \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A\u060C \u0623\u0648 \u0642\u0641\u0632\u0629 \u0639\u0646 \u0627\u0644\u0645\u0639\u062A\u0627\u062F\u060C \u0623\u0648 \u062A\u0631\u0643\u0651\u0632 \u0643\u0628\u064A\u0631 \u0641\u064A \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A."))));
}

/* كارت مؤشر: الرقم هو البطل، والعنوان تحته أصغر وأخف.
   ده أهم نمط في لوحات القيادة المالية — الأرقام الرئيسية تتقري في ثانية
   من غير ما المستخدم يدوّر عليها جوّه جدول من عشر أعمدة. */
function KpiCard({
  label,
  value,
  sub,
  isRatio,
  tone
}) {
  const neg = typeof value === "number" && value < 0;
  const valueColor = tone === "solid" ? "#fff" : neg ? RED_INK : INK;
  return /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "1 1 150px",
      minWidth: 0,
      background: tone === "solid" ? `linear-gradient(155deg, ${BLUE2} 0%, ${BLUE_DEEP} 100%)` : "#fff",
      border: `1px solid ${tone === "solid" ? BLUE_DEEP : RULE}`,
      borderRadius: 18,
      padding: "15px 16px",
      boxShadow: tone === "solid" ? "0 10px 24px rgba(23,63,134,0.28)" : "0 4px 12px rgba(11,42,91,0.05)"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11.5,
      fontWeight: 600,
      color: tone === "solid" ? "rgba(255,255,255,0.78)" : "#64748B",
      marginBottom: 6,
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis"
    }
  }, label), /*#__PURE__*/React.createElement("div", {
    className: "num",
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: "clamp(19px, 5vw, 24px)",
      fontWeight: 700,
      lineHeight: 1.15,
      color: valueColor,
      textAlign: "right"
    }
  }, isRatio ? `${(value * 100).toFixed(1)}%` : fmt(value)), sub && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      color: tone === "solid" ? "rgba(255,255,255,0.65)" : "#8494A6",
      marginTop: 4,
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis"
    }
  }, sub));
}

/* نسبة مئوية جوّه نص عربي. من غير عزل، علامة السالب بتتنقل لآخر الرقم
   فـ«هامش -2.9%» بتتقري «هامش 2.9%-» وده بيلخبط القارئ. */
function Pct({
  v
}) {
  return /*#__PURE__*/React.createElement("span", {
    className: "num"
  }, `${(v * 100).toFixed(1)}%`);
}

/* أيقونة ملاحظة: بتاخد اسم أيقونة من مخرجات التحليل وترسمها SVG.
   الإيموجي كان بيطلع بحجم ولون مختلف على كل جهاز. */
function NoteIcon({
  name,
  tone
}) {
  const Comp = {
    Check,
    AlertTriangle,
    Compare,
    Scale,
    RefreshCw,
    PieChart,
    TrendUp,
    TrendDown,
    Lightbulb
  }[name];
  if (!Comp) return /*#__PURE__*/React.createElement("span", {
    style: {
      width: 15,
      flexShrink: 0
    }
  });
  return /*#__PURE__*/React.createElement(Comp, {
    size: 15,
    color: tone || LABEL,
    style: {
      marginTop: 2
    }
  });
}

/* عنوان قسم موحّد داخل الشاشات */
function SectionLabel({
  children,
  action
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 10,
      marginBottom: 8
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      color: LABEL,
      fontSize: 13.5,
      display: "flex",
      alignItems: "center",
      gap: 7
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      width: 3,
      height: 15,
      borderRadius: 2,
      background: BLUE,
      display: "inline-block"
    }
  }), children), action);
}
function HomeDashboard({
  company,
  periods,
  year,
  setYear,
  availableYears,
  doc
}) {
  const printId = "print-home";
  // الشهور اللي لسه مترفعش ميزانها بتاخد ٩ سطور من ١٢ في جدول مفيهوش غير
  // ٣ شهور فيها أرقام — على الموبايل دي الشاشة كلها. بنخفيها بشكل افتراضي.
  // ⚠ لازم كل الـ hooks تتنادى قبل أي return مبكر تحت (React #310).
  const [showAllMonths, setShowAllMonths] = useState(false);
  // لوحة القيادة كانت بتعيد حساب 12 شهر + إجمالي السنة في كل رندر، وكل شهر جوّاه
  // بيعدّي على الميزان كله أكتر من مرة — يعني عشرات المرور على آلاف الحسابات مع أي ضغطة زر.
  // الحساب دلوقتي بيتخزن ومبيتكررش غير لما الفترات أو السنة أو طريقة التكلفة تتغيّر.
  const {
    yearOpenInv,
    monthly,
    activeMonths,
    annual
  } = useMemo(() => {
    const yPs = periods.filter(p => p.year === year).sort((a, b) => a.month - b.month);
    const openInv = yPs.length ? yPs[0].openingInventory || 0 : 0;
    const m = MONTH_NAMES.map((name, i) => {
      const p = yPs.find(x => x.month === i + 1);
      if (!p) return {
        name,
        empty: true
      };
      const f = periodFigures(periods, p, openInv, company.cogsMethod);
      return {
        name,
        empty: false,
        ...f
      };
    });
    return {
      yearOpenInv: openInv,
      monthly: m,
      activeMonths: m.filter(x => !x.empty),
      annual: yearFigures(periods, year, openInv, company.cogsMethod)
    };
  }, [periods, year, company.cogsMethod]);
  if (!annual) {
    return /*#__PURE__*/React.createElement(Card, {
      style: {
        padding: 30,
        textAlign: "center",
        color: "#5A6A80"
      }
    }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u0641\u062A\u0631\u0627\u062A \u0645\u0631\u0641\u0648\u0639\u0629 \u0644\u0633\u0646\u0629 ", year, " \u0628\u0639\u062F. \u0627\u0631\u0641\u0639 \u0645\u064A\u0632\u0627\u0646 \u0634\u0647\u0631 \u0648\u0627\u062D\u062F \u0639\u0644\u0649 \u0627\u0644\u0623\u0642\u0644 \u0645\u0646 \u062A\u0627\u0628 \"\u0631\u0641\u0639 \u0627\u0644\u0645\u064A\u0632\u0627\u0646\" \u0644\u0639\u0631\u0636 \u0644\u0648\u062D\u0629 \u0627\u0644\u0642\u064A\u0627\u062F\u0629.");
  }
  const {
    notes,
    recs
  } = monthlyPerformanceNotes(monthly, activeMonths, annual);
  if (doc) return H(PdDash, { company, year, monthly, activeMonths, annual, notes });
  const shownMonths = showAllMonths ? monthly : monthly.filter(m => !m.empty);
  const lastTwo = activeMonths.slice(-2);
  const deltaPct = lastTwo.length === 2 && lastTwo[0].netSales ? (lastTwo[1].netSales - lastTwo[0].netSales) / Math.abs(lastTwo[0].netSales) : null;
  return /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: 10,
      flexWrap: "wrap",
      gap: 10
    }
  }, /*#__PURE__*/React.createElement(Select, {
    value: year,
    onChange: e => setYear(parseInt(e.target.value)),
    style: {
      width: 120
    }
  }, availableYears.map(y => /*#__PURE__*/React.createElement("option", {
    key: y,
    value: y
  }, y))), /*#__PURE__*/React.createElement(PrintBtn, {
    targetId: printId,
    fileName: `لوحة القيادة - ${company.name} ${year}`,
    companyName: company.name
  })), /*#__PURE__*/React.createElement("div", {
    id: printId,
    className: "print-area",
    style: {
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 24,
      marginBottom: 16
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 17.6,
      fontWeight: 700,
      color: INK
    }
  }, company.legalName || company.name, " \u2014 \u0627\u0644\u0623\u062F\u0627\u0621 \u0627\u0644\u0634\u0647\u0631\u064A ", year), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: "#5A6A80",
      marginTop: 4
    }
  }, "\u0627\u0644\u0641\u062A\u0631\u0629: ", activeMonths[0]?.name, " \u2013 ", activeMonths[activeMonths.length - 1]?.name, " ", year, " \xB7 ", activeMonths.length, " ", activeMonths.length === 1 ? "شهر فعلي" : "أشهر فعلية")), /*#__PURE__*/React.createElement(SectionLabel, null, "\u0645\u0644\u062E\u0651\u0635 \u0627\u0644\u0633\u0646\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 10,
      flexWrap: "wrap",
      marginBottom: 20
    }
  }, /*#__PURE__*/React.createElement(KpiCard, {
    label: "\u0635\u0627\u0641\u064A \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A",
    value: annual.netSales,
    tone: "solid",
    sub: `${activeMonths.length} ${activeMonths.length === 1 ? "شهر" : "أشهر"}`
  }), /*#__PURE__*/React.createElement(KpiCard, {
    label: "\u0645\u062C\u0645\u0644 \u0627\u0644\u0631\u0628\u062D",
    value: annual.grossProfit,
    sub: /*#__PURE__*/React.createElement(React.Fragment, null, "\u0647\u0627\u0645\u0634 ", /*#__PURE__*/React.createElement(Pct, {
      v: annual.grossMargin
    }))
  }), /*#__PURE__*/React.createElement(KpiCard, {
    label: "\u0627\u0644\u0645\u0635\u0631\u0648\u0641\u0627\u062A",
    value: annual.opex,
    sub: annual.netSales ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(Pct, {
      v: annual.opex / annual.netSales
    }), " \u0645\u0646 \u0627\u0644\u0645\u0628\u064A\u0639\u0627\u062A") : null
  }), /*#__PURE__*/React.createElement(KpiCard, {
    label: "\u0635\u0627\u0641\u064A \u0627\u0644\u0631\u0628\u062D",
    value: annual.netProfit,
    sub: /*#__PURE__*/React.createElement(React.Fragment, null, "\u0647\u0627\u0645\u0634 ", /*#__PURE__*/React.createElement(Pct, {
      v: annual.netMargin
    }), deltaPct !== null && /*#__PURE__*/React.createElement(React.Fragment, null, " \xB7 \u0622\u062E\u0631 \u0634\u0647\u0631 ", deltaPct >= 0 ? "▲" : "▼", " ", /*#__PURE__*/React.createElement(Pct, {
      v: Math.abs(deltaPct)
    })))
  })), /*#__PURE__*/React.createElement(SectionLabel, {
    action: monthly.some(m => m.empty) && /*#__PURE__*/React.createElement("button", {
      onClick: () => setShowAllMonths(!showAllMonths),
      className: "no-print",
      style: {
        background: "none",
        border: "none",
        color: BLUE,
        fontSize: 11.5,
        fontWeight: 600,
        cursor: "pointer",
        fontFamily: "inherit",
        padding: 0
      }
    }, showAllMonths ? "اخفي الشهور الفاضية" : `أظهر كل الـ12 شهر`)
  }, "\u0627\u0644\u0623\u062F\u0627\u0621 \u0627\u0644\u0634\u0647\u0631\u064A"), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 0,
      overflow: "hidden",
      marginBottom: 20
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "tbl-scroll"
  }, /*#__PURE__*/React.createElement("table", {
    className: "tbl-sticky",
    style: {
      width: "100%",
      borderCollapse: "collapse",
      fontSize: 12.5,
      minWidth: 720
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: INK,
      color: CREAM
    }
  }, ["الشهر", "المبيعات", "صافي المبيعات", "إجمالي الربح", "هامش الإجمالي", "المصروفات", "ربح التشغيل", "صافي الربح", "هامش الصافي", "المشتريات"].map((h, i) => /*#__PURE__*/React.createElement("th", {
    key: h,
    style: {
      padding: "9px",
      textAlign: i === 0 ? "right" : "left",
      whiteSpace: "nowrap",
      background: INK,
      fontSize: 12
    }
  }, h)))), /*#__PURE__*/React.createElement("tbody", null, shownMonths.map((m, i) => {
    const bg = i % 2 ? "#FAFCFE" : "#fff";
    // السالب بالأحمر: إشارة فورية إن الشهر ده خسارة، من غير ما
    // المستخدم يقرا الأقواس ويفكّر. الأحمر للإشارة بس مش للتزيين.
    const cell = (v, ratio) => /*#__PURE__*/React.createElement("td", {
      className: "num",
      style: {
        padding: "7px 9px",
        textAlign: "left",
        color: !m.empty && v < 0 ? RED_INK : "inherit",
        fontWeight: !m.empty && v < 0 ? 700 : 400
      }
    }, m.empty ? "—" : ratio ? `${(v * 100).toFixed(1)}%` : fmt(v));
    return /*#__PURE__*/React.createElement("tr", {
      key: m.name,
      style: {
        background: bg,
        opacity: m.empty ? 0.42 : 1
      }
    }, /*#__PURE__*/React.createElement("td", {
      style: {
        padding: "7px 9px",
        fontWeight: 700,
        background: bg,
        whiteSpace: "nowrap"
      }
    }, m.name), cell(m.grossSales), cell(m.netSales), cell(m.grossProfit), cell(m.grossMargin, true), cell(m.opex), cell(m.operatingProfit), cell(m.netProfit), cell(m.netMargin, true), cell(m.purchases));
  }), /*#__PURE__*/React.createElement("tr", {
    style: {
      fontWeight: 700,
      borderTop: `2px solid ${INK}`,
      background: BLUE_TINT
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "9px",
      background: BLUE_TINT,
      whiteSpace: "nowrap"
    }
  }, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"), [annual.grossSales, annual.netSales, annual.grossProfit, [annual.grossMargin, 1], annual.opex, annual.operatingProfit, annual.netProfit, [annual.netMargin, 1], annual.purchases].map((v, i) => {
    const ratio = Array.isArray(v);
    const n = ratio ? v[0] : v;
    return /*#__PURE__*/React.createElement("td", {
      key: i,
      className: "num",
      style: {
        padding: "9px",
        textAlign: "left",
        color: n < 0 ? RED_INK : "inherit"
      }
    }, ratio ? `${(n * 100).toFixed(1)}%` : fmt(n));
  })))))), /*#__PURE__*/React.createElement(SectionLabel, null, "\u0645\u0644\u0627\u062D\u0638\u0627\u062A \u0639\u0644\u0649 \u0627\u0644\u0623\u062F\u0627\u0621 \u0627\u0644\u0634\u0647\u0631\u064A"), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 16,
      marginBottom: 20
    }
  }, notes.map((n, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      display: "flex",
      gap: 8,
      padding: "6px 0",
      fontSize: 13,
      borderBottom: i < notes.length - 1 ? `1px solid ${RULE}` : "none"
    }
  }, /*#__PURE__*/React.createElement(NoteIcon, {
    name: n.icon
  }), /*#__PURE__*/React.createElement("span", null, n.text)))), /*#__PURE__*/React.createElement(SectionLabel, null, "\u0627\u0644\u062A\u0648\u0635\u064A\u0627\u062A"), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 16
    }
  }, recs.map((r, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      display: "flex",
      gap: 8,
      padding: "6px 0",
      fontSize: 13,
      borderBottom: i < recs.length - 1 ? `1px solid ${RULE}` : "none"
    }
  }, /*#__PURE__*/React.createElement(NoteIcon, {
    name: "Lightbulb",
    tone: BLUE
  }), /*#__PURE__*/React.createElement("span", null, r))))));
}

/* ---------------------------------- وحدة الزكاة ---------------------------------- */

// كلمات مرتبطة بكل نوع بند زكوي — تُستخدم لاقتراح حسابات ذات صلة بغض النظر عن تصنيفها الحالي في الميزان
const ZAKAT_SUGGEST_RULES = [{
  test: /نقد|خزائن|خزين|كاش|بنك/,
  rx: /نقد|بنك|صندوق|صناديق|خزين|خزائن|خزنة|خزينه|عهد|كاش|محفظ/
}, {
  test: /مخزون|بضاعة|بضائع/,
  rx: /مخزون|بضاعة|بضائع/
}, {
  test: /عميل|عملاء/,
  rx: /عملاء|عميل/
}, {
  test: /مورد|موردين/,
  rx: /موردين|مورد/
}];

/* ------------- قائمة الزكاة بشكل رسمي: البيان | جزئي | كلي ------------- */
function ZakatStatement({
  data,
  companyName,
  partners,
  totals
}) {
  const {
    assetItems,
    liabilityItems,
    totalAssets,
    totalLiab,
    zakatBase,
    nisab,
    goldPrice,
    karat = 24,
    rate,
    days,
    proration,
    totalDue,
    baseMeetsNisab
  } = totals;
  const Head = ({
    letter,
    text,
    note
  }) => /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
    colSpan: 3,
    style: {
      padding: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 9,
      background: BLUE,
      color: "#fff",
      padding: "9px 13px",
      marginTop: 14
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      width: 23,
      height: 23,
      borderRadius: "50%",
      background: GOLD,
      color: "#fff",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      fontWeight: 700,
      fontSize: 12.5,
      flexShrink: 0
    }
  }, letter), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 15,
      fontWeight: 700
    }
  }, text), note && /*#__PURE__*/React.createElement("span", {
    style: {
      marginInlineStart: "auto",
      fontSize: 10.5,
      opacity: 0.82
    }
  }, note))));
  // سطر البند الرئيسي: الإجمالي يظهر في عمود "كلي"
  const MainRow = ({
    label,
    total,
    idx,
    note
  }) => /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 10px",
      fontSize: 14,
      fontWeight: 700,
      color: INK
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      color: "#a09884",
      fontSize: 11,
      marginInlineEnd: 6
    }
  }, idx), label, note && /*#__PURE__*/React.createElement("span", {
    style: {
      display: "inline-block",
      background: "#eef1f5",
      color: "#5c6675",
      borderRadius: 5,
      padding: "1px 7px",
      fontSize: 9.5,
      fontWeight: 600,
      marginInlineStart: 7
    }
  }, note)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 10px"
    }
  }), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 10px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 14.5,
      fontWeight: 700,
      color: INK,
      whiteSpace: "nowrap"
    }
  }, fmt(total)));
  // سطر تفصيلي: القيمة تظهر في عمود "جزئي"
  const SubRow = ({
    label,
    amount
  }) => /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: "1px solid #f0eee7",
      background: "#FAFCFE"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 10px 6px 26px",
      fontSize: 12.5,
      color: "#5f6b7a"
    }
  }, "\u2014 ", label), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 10px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 12.5,
      color: "#5f6b7a",
      whiteSpace: "nowrap",
      fontWeight: 600
    }
  }, fmt(amount)), /*#__PURE__*/React.createElement("td", null));
  const TotRow = ({
    label,
    total,
    dark,
    red
  }) => /*#__PURE__*/React.createElement("tr", {
    style: {
      background: dark ? INK : "#eef1f5",
      borderTop: `2px solid ${INK}`,
      borderBottom: `1px solid ${INK}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    colSpan: 2,
    style: {
      padding: "10px",
      fontWeight: 700,
      fontSize: 15,
      color: dark ? "#fff" : INK
    }
  }, label), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "10px",
      textAlign: "left",
      direction: "ltr",
      fontWeight: 700,
      fontSize: 16,
      whiteSpace: "nowrap",
      color: dark ? "#fff" : red ? RED_INK : INK
    }
  }, fmt(total)));
  const renderGroup = list => list.map((it, i) => {
    const all = it.sources && it.sources.length ? it.sources : null;
    // تُعرض التفاصيل فقط لو المستخدم مفعّلها والعدد معقول
    const showDetail = all && (it.detail === true || it.detail === undefined && all.length <= 8);
    return /*#__PURE__*/React.createElement(React.Fragment, {
      key: it.id || i
    }, /*#__PURE__*/React.createElement(MainRow, {
      idx: i + 1,
      label: it.label,
      total: it.amount,
      note: all && !showDetail ? `مجمّع من ${all.length} ${all.length === 1 ? "حساب" : "حساب"}` : null
    }), showDetail && all.map((s, k) => /*#__PURE__*/React.createElement(SubRow, {
      key: k,
      label: /*#__PURE__*/React.createElement(React.Fragment, null, s.name, /*#__PURE__*/React.createElement(AccCode, {
        code: s.code
      })),
      amount: s.amount
    })));
  });
  return /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 0,
      background: "#fff",
      overflow: "hidden",
      maxWidth: 900
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: "print-zakat",
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "16px 14px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 20.8,
      fontWeight: 700,
      lineHeight: 1.25
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14.5,
      marginTop: 3
    }
  }, "\u062D\u0633\u0627\u0628 \u0632\u0643\u0627\u0629 \u0627\u0644\u0645\u0627\u0644"), /*#__PURE__*/React.createElement("div", {
    style: {
      height: 2,
      background: "rgba(255,255,255,0.55)",
      width: 110,
      margin: "8px auto 0",
      borderRadius: 2
    }
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(4,1fr)",
      gap: 1,
      background: RULE
    }
  }, [["بداية الحول", data.hawlStart || "—"], ["نهاية الحول", data.hawlEnd || "—"], ["مدة الحول", `${days} يوم`], ["نسبة الزكاة", `${rate}%`]].map((x, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      background: "#f7f5ef",
      padding: "9px 8px",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10,
      color: "#7b7364",
      marginBottom: 3
    }
  }, x[0]), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      fontWeight: 700,
      color: INK,
      direction: "ltr"
    }
  }, x[1])))), /*#__PURE__*/React.createElement("div", {
    style: {
      margin: "14px 14px 0",
      border: `1.5px solid ${GOLD}`,
      borderRadius: 10,
      background: "#fdf8ee",
      padding: "11px 14px",
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 10
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      minWidth: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: INK,
      fontWeight: 700
    }
  }, "\u0627\u0644\u0646\u0635\u0627\u0628 \u0627\u0644\u0634\u0631\u0639\u064A \u2014 \u0642\u064A\u0645\u0629 85 \u062C\u0631\u0627\u0645 \u0630\u0647\u0628 \u0639\u064A\u0627\u0631 ", karat), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      color: "#64748B",
      marginTop: 3
    }
  }, "\u0633\u0639\u0631 \u0627\u0644\u062C\u0631\u0627\u0645: ", fmt(goldPrice), " \xD7 85 \u062C\u0631\u0627\u0645")), /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 19.2,
      fontWeight: 700,
      color: GOLD,
      direction: "ltr",
      whiteSpace: "nowrap"
    }
  }, nisab ? fmt(nisab) : "—")), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "0 14px 18px"
    }
  }, /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse"
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: "#f2f4f7"
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "8px 10px",
      textAlign: "right",
      fontSize: 11.5,
      color: "#5c6675",
      borderBottom: `1.5px solid ${RULE}`
    }
  }, "\u0627\u0644\u0628\u064A\u0627\u0646"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "8px 10px",
      textAlign: "left",
      fontSize: 11.5,
      color: "#5c6675",
      borderBottom: `1.5px solid ${RULE}`,
      width: 130
    }
  }, "\u062C\u0632\u0626\u064A \u062C.\u0645"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "8px 10px",
      textAlign: "left",
      fontSize: 11.5,
      color: "#5c6675",
      borderBottom: `1.5px solid ${RULE}`,
      width: 140
    }
  }, "\u0643\u0644\u064A \u062C.\u0645"))), /*#__PURE__*/React.createElement("tbody", null, /*#__PURE__*/React.createElement(Head, {
    letter: "\u0623",
    text: "\u0627\u0644\u0623\u0635\u0648\u0644 \u0627\u0644\u0632\u0643\u0648\u064A\u0629",
    note: data.hawlEnd ? /*#__PURE__*/React.createElement(React.Fragment, null, "\u0643\u0645\u0627 \u0641\u064A ", /*#__PURE__*/React.createElement("span", {
      dir: "ltr",
      style: {
        unicodeBidi: "isolate"
      }
    }, data.hawlEnd)) : ""
  }), renderGroup(assetItems), /*#__PURE__*/React.createElement(TotRow, {
    label: "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0623\u0635\u0648\u0644 \u0627\u0644\u0632\u0643\u0648\u064A\u0629",
    total: totalAssets
  }), /*#__PURE__*/React.createElement(Head, {
    letter: "\u0628",
    text: "\u0627\u0644\u062E\u0635\u0648\u0645 \u0648\u0627\u062C\u0628\u0629 \u0627\u0644\u062E\u0635\u0645",
    note: data.hawlEnd ? /*#__PURE__*/React.createElement(React.Fragment, null, "\u0643\u0645\u0627 \u0641\u064A ", /*#__PURE__*/React.createElement("span", {
      dir: "ltr",
      style: {
        unicodeBidi: "isolate"
      }
    }, data.hawlEnd)) : ""
  }), renderGroup(liabilityItems), /*#__PURE__*/React.createElement(TotRow, {
    label: "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u062E\u0635\u0648\u0645 \u0648\u0627\u062C\u0628\u0629 \u0627\u0644\u062E\u0635\u0645",
    total: totalLiab,
    red: true
  }), /*#__PURE__*/React.createElement(Head, {
    letter: "\u062C",
    text: "\u0648\u0639\u0627\u0621 \u0627\u0644\u0632\u0643\u0627\u0629"
  }), /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 10px",
      fontSize: 13.5
    }
  }, "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0623\u0635\u0648\u0644 \u0627\u0644\u0632\u0643\u0648\u064A\u0629"), /*#__PURE__*/React.createElement("td", null), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 10px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 14,
      fontWeight: 700,
      whiteSpace: "nowrap"
    }
  }, fmt(totalAssets))), /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 10px",
      fontSize: 13.5
    }
  }, "(\u2212) \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u062E\u0635\u0648\u0645 \u0648\u0627\u062C\u0628\u0629 \u0627\u0644\u062E\u0635\u0645"), /*#__PURE__*/React.createElement("td", null), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px 10px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 14,
      fontWeight: 700,
      color: RED_INK,
      whiteSpace: "nowrap"
    }
  }, fmt(totalLiab))), /*#__PURE__*/React.createElement(TotRow, {
    label: "\u25C6 \u0648\u0639\u0627\u0621 \u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0635\u0627\u0641\u064A",
    total: zakatBase,
    dark: true
  }), /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: `1px solid ${RULE}`
    }
  }, /*#__PURE__*/React.createElement("td", {
    colSpan: 2,
    style: {
      padding: "9px 10px",
      fontSize: 13
    }
  }, "\u0647\u0644 \u0628\u0644\u063A \u0627\u0644\u0648\u0639\u0627\u0621 \u0627\u0644\u0646\u0635\u0627\u0628 \u0627\u0644\u0634\u0631\u0639\u064A\u061F"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "9px 10px",
      textAlign: "left"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      display: "inline-block",
      borderRadius: 20,
      padding: "3px 11px",
      fontSize: 11.5,
      fontWeight: 700,
      background: baseMeetsNisab ? "#E6EEFB" : "#f9e9e8",
      color: baseMeetsNisab ? GREEN_INK : RED_INK
    }
  }, nisab <= 0 ? "بانتظار سعر الذهب" : baseMeetsNisab ? "✔ نعم" : "✕ لا"))), /*#__PURE__*/React.createElement(Head, {
    letter: "\u062F",
    text: data.nisabMode === "total" ? "زكاة كل شريك" : "زكاة كل شريك منفردة",
    note: data.nisabMode === "total" ? "النصاب يُقاس على وعاء الشركة كله (باتفاق الشركاء)" : "النصاب يُقاس على صافي نصيب كل شريك (دار الإفتاء)"
  }), /*#__PURE__*/React.createElement("tr", {
    style: {
      background: "#f7f5ef"
    }
  }, /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "7px 10px",
      textAlign: "right",
      fontSize: 11,
      color: "#5c6675"
    }
  }, "\u0627\u0644\u0634\u0631\u064A\u0643"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "7px 10px",
      textAlign: "left",
      fontSize: 11,
      color: "#5c6675"
    }
  }, "\u062D\u0635\u062A\u0647 \u0645\u0646 \u0627\u0644\u0648\u0639\u0627\u0621"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "7px 10px",
      textAlign: "left",
      fontSize: 11,
      color: "#5c6675"
    }
  }, "\u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0645\u0633\u062A\u062D\u0642\u0629")), partners.map((p, i) => /*#__PURE__*/React.createElement("tr", {
    key: i,
    style: {
      borderBottom: `1px solid ${RULE}`,
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "9px 10px",
      fontSize: 13.5
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      color: INK
    }
  }, p.name), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      color: "#64748B",
      marginTop: 2
    }
  }, "\u062D\u0635\u0629 ", (p.pct * 100).toFixed(2), "% \u0645\u0646 \u0631\u0623\u0633 \u0627\u0644\u0645\u0627\u0644")), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "9px 10px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 13.5,
      fontWeight: 700,
      whiteSpace: "nowrap"
    }
  }, fmt(p.share)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "9px 10px",
      textAlign: "left",
      direction: "ltr",
      fontSize: 14,
      fontWeight: 700,
      whiteSpace: "nowrap",
      color: p.meets ? GREEN_INK : RED_INK
    }
  }, p.meets ? fmt(p.due) : nisab > 0 ? "لم يبلغ النصاب" : "بانتظار سعر الذهب"))), /*#__PURE__*/React.createElement(TotRow, {
    label: "\u25C6 \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0645\u0633\u062A\u062D\u0642\u0629",
    total: totalDue,
    dark: true
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "1fr 1fr",
      gap: 26,
      marginTop: 22
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      borderTop: `1px dashed ${RULE}`,
      paddingTop: 7,
      textAlign: "center",
      fontSize: 11,
      color: "#64748B"
    }
  }, "\u0627\u0644\u0645\u062D\u0627\u0633\u0628 / \u0627\u0644\u0645\u064F\u0639\u0650\u062F\u0651"), /*#__PURE__*/React.createElement("div", {
    style: {
      borderTop: `1px dashed ${RULE}`,
      paddingTop: 7,
      textAlign: "center",
      fontSize: 11,
      color: "#64748B"
    }
  }, "\u0627\u0644\u0645\u062F\u064A\u0631 / \u0627\u0644\u0645\u0627\u0644\u0643")), /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 12,
      paddingTop: 8,
      borderTop: `1px solid ${RULE}`,
      display: "flex",
      justifyContent: "space-between",
      fontSize: 9.5,
      color: "#9a927f",
      flexWrap: "wrap",
      gap: 6
    }
  }, /*#__PURE__*/React.createElement("span", null, "\u0623\u064F\u0635\u062F\u0631 \u0628\u0648\u0627\u0633\u0637\u0629 SELIM FINANCE \u2014 \u0646\u0638\u0627\u0645 \u0627\u0644\u0642\u0648\u0627\u0626\u0645 \u0627\u0644\u0645\u0627\u0644\u064A\u0629 \u0648\u0627\u0644\u0632\u0643\u0627\u0629"), /*#__PURE__*/React.createElement("span", null, "\u0645\u062F\u0629 \u0627\u0644\u062D\u0648\u0644 ", days, " \u064A\u0648\u0645 \xB7 \u0646\u0633\u0628\u0629 \u0627\u0644\u062A\u0646\u0627\u0633\u0628 ", (proration * 100).toFixed(1), "%")))));
}
function ZakatModule({
  data,
  setData,
  readOnly,
  savedClass,
  companyName
}) {
  const [file, setFile] = useState(null);
  const [parsedTree, setParsedTree] = useState(null);
  const [rawFlat, setRawFlat] = useState(null);
  const [treeMap, setTreeMap] = useState(null);
  const [mode, setMode] = useState(null);
  const [mapping, setMapping] = useState(null);
  const [zDraftRows, setZDraftRows] = useState(null);
  const rows = data.rows;
  const f = useMemo(() => rows ? computeFigures(rows) : null, [rows]);
  const onFile = async fl => {
    setFile(fl.name);
    const res = await parseWorkbook(fl);
    setMode(res.mode);
    setRawFlat(res.rawRows);
    if (res.mode === "tree") {
      setParsedTree(res.parsed);
      setTreeMap(res.tree);
    } else setMapping(res.mapping);
  };
  const buildZakatRows = () => {
    if (mode === "tree" && parsedTree) return leavesToRows(parsedTree, seedClassMapFrom(parsedTree, savedClass, true), savedClass);
    if (mode === "flat" && rawFlat) return buildFlatRows(rawFlat, mapping);
    return [];
  };
  const saveZakatDraft = () => {
    setData({
      rows: zDraftRows,
      items: null
    });
    setZDraftRows(null);
  };
  useEffect(() => {
    if (f && !data.items) {
      setData({
        items: buildZakatItems(f, rows)
      });
    }
    // eslint-disable-next-line
  }, [f]);
  const items = data.items || [];
  const assetItems = items.filter(i => i.group === "asset");
  const liabilityItems = items.filter(i => i.group === "liability");
  const totalAssets = assetItems.reduce((s, i) => s + i.amount, 0);
  const totalLiab = liabilityItems.reduce((s, i) => s + i.amount, 0);
  const zakatBase = totalAssets - totalLiab;

  // مصدر واحد للحقيقة: نفس الدالة اللي بتحسب الزكاة في لوحة القيادة والمستند.
  // قبل كده الحساب كان متكرر هنا وفي computeZakatTotal، وأي تعديل في واحد بس
  // كان بيخلّي الرقم في لوحة القيادة مختلف عن اللي في القائمة المطبوعة.
  const zk = useMemo(() => computeZakatDetail({
    ...data,
    items
  }), [data, items]);
  const {
    days,
    proration,
    rate,
    nisab,
    partners,
    totalDue,
    hawlWarning
  } = zk;
  const goldPrice = data.goldPrice ?? 0;
  const [gpState, setGpState] = useState({
    busy: false,
    err: null
  });
  const fetchGoldPrice = async karat => {
    setGpState({
      busy: true,
      err: null
    });
    const getJson = async url => {
      const ctl = new AbortController();
      const tm = setTimeout(() => ctl.abort(), 9000);
      try {
        const r = await fetch(url, {
          signal: ctl.signal,
          cache: "no-store"
        });
        if (!r.ok) throw new Error("HTTP " + r.status);
        return await r.json();
      } finally {
        clearTimeout(tm);
      }
    };
    try {
      const [g, fx] = await Promise.all([getJson("https://api.gold-api.com/price/XAU"), getJson("https://open.er-api.com/v6/latest/USD")]);
      const usdOz = Number(g && g.price),
        egp = Number(fx && fx.rates && fx.rates.EGP);
      if (!(usdOz > 0) || !(egp > 0)) throw new Error("bad data");
      const price = round2(usdOz / 31.1035 * (karat / 24) * egp);
      setData({
        goldPrice: price,
        goldPriceSource: "auto",
        goldPriceAt: g && g.updatedAt || new Date().toISOString(),
        goldPriceDate: new Date().toLocaleDateString("en-CA"),
        goldPriceInfo: {
          usdOz: round2(usdOz),
          egp: round2(egp),
          karat
        }
      });
      setGpState({
        busy: false,
        err: null
      });
    } catch (e) {
      // لو الفشل جه بعد تغيير العيار والسعر الموجود لعيار تاني: نرجّع العيار عشان النصاب مايتعنونش غلط
      const prevK = data.goldPriceInfo && data.goldPriceInfo.karat;
      const reverted = data.goldPriceSource === "auto" && prevK && prevK !== karat;
      if (reverted) setData({
        goldKarat: prevK
      });
      setGpState({
        busy: false,
        err: reverted ? `تعذّر جلب السعر الآن، فرجّعت العيار لـ ${prevK} عشان يطابق السعر المعروض. جرّب تاني أو أدخل السعر يدويًا.` : "تعذّر جلب السعر الآن، أدخله يدويًا"
      });
    }
  };
  const autoTried = useRef(false);
  useEffect(() => {
    if (autoTried.current || readOnly || !rows || (data.goldPrice ?? 0) > 0) return;
    autoTried.current = true;
    fetchGoldPrice(data.goldKarat || 21);
  }, [rows]);
  const baseMeetsNisab = nisab > 0 ? zakatBase >= nisab : null;
  const updateItem = (id, patch) => setData({
    items: items.map(i => i.id === id ? {
      ...i,
      ...patch
    } : i)
  });
  const removeItem = id => setData({
    items: items.filter(i => i.id !== id)
  });
  const addItem = group => setData({
    items: [...items, {
      id: uid(),
      group,
      label: "بند إضافي",
      amount: 0
    }]
  });
  const [zakatPdf, setZakatPdf] = useState(null);
  const [zView, setZView] = useState(readOnly ? "statement" : "edit"); // edit | statement
  const [pickFor, setPickFor] = useState(null); // group being picked for
  const [pickSearch, setPickSearch] = useState("");
  const pickableAccounts = useMemo(() => {
    if (!rows) return [];
    return rows.map(r => {
      const bal = (r.debit || 0) - (r.credit || 0);
      // amount محتفظ بإشارته الحقيقية (مش Math.abs) — عشان لو الحساب رصيده بعكس الطبيعي (مثلاً مورد
      // برصيد مدين يُضاف لبند خصوم) يتخصم صح بدل ما يتجمع غلط لو المستخدم اختاره يدويًا لبند
      return {
        name: r.name,
        code: r.code,
        category: r.category,
        subtype: r.subtype,
        parentName: r.parentName,
        amount: bal,
        nature: bal >= 0 ? "مدين" : "دائن"
      };
    }).filter(r => Math.abs(r.amount) > 0.004).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  }, [rows]);
  // تجميع الحسابات حسب الأب (زي شجرة الميزان) — الأب وتحته أبناؤه
  const parentGroups = useMemo(() => {
    const map = {};
    pickableAccounts.forEach(a => {
      const code = String(a.code || "");
      const parts = code.split("/");
      const pcode = parts.length > 1 ? parts.slice(0, parts.length - 1).join("/") : a.parentName || "أخرى";
      const key = pcode;
      if (!map[key]) map[key] = {
        code: pcode,
        name: a.parentName || pcode,
        children: [],
        total: 0
      };
      map[key].children.push(a);
      map[key].total += a.amount;
    });
    return Object.values(map).filter(g => g.children.length > 0).sort((a, b) => b.total - a.total);
  }, [pickableAccounts]);
  const [pickForItem, setPickForItem] = useState(null); // تعديل بند موجود بدل إضافة جديد
  const [pickMode, setPickMode] = useState("tree"); // tree | flat
  const suggestedAccounts = useMemo(() => {
    if (!pickForItem) return [];
    const it = items.find(x => x.id === pickForItem);
    if (!it) return [];
    const rule = ZAKAT_SUGGEST_RULES.find(r => r.test.test(it.label));
    return suggestZakatAccounts(it, pickableAccounts, rule ? rule.rx : null);
  }, [pickForItem, items, pickableAccounts]);
  const sumSources = srcs => round2((srcs || []).reduce((s, x) => s + (x.amount || 0), 0));
  const addFromAccount = acc => {
    if (pickForItem) {
      setData({
        items: items.map(i => {
          if (i.id !== pickForItem) return i;
          const srcs = [{
            code: acc.code,
            name: acc.name,
            amount: round2(acc.amount)
          }];
          return {
            ...i,
            sources: srcs,
            amount: sumSources(srcs)
          };
        })
      });
      setPickSearch("");
      return;
    }
    setData({
      items: [...items, {
        id: uid(),
        group: pickFor,
        label: acc.name,
        amount: round2(acc.amount),
        sources: [{
          code: acc.code,
          name: acc.name,
          amount: round2(acc.amount)
        }]
      }]
    });
    setPickFor(null);
    setPickForItem(null);
    setPickSearch("");
  };
  const addToItem = acc => {
    if (!pickForItem) return;
    setData({
      items: items.map(i => {
        if (i.id !== pickForItem) return i;
        const cur = i.sources && i.sources.length ? i.sources : i.amount ? [{
          name: i.label,
          amount: i.amount
        }] : [];
        // المقارنة بمفتاح الحساب (الكود) مش بالاسم — حسابين بنفس الاسم في فرعين
        // مختلفين كان التاني فيهم بيتجاهل بصمت وقيمته تختفي من وعاء الزكاة
        if (cur.some(sx => acctKey(sx) === acctKey(acc))) return i;
        const srcs = [...cur, {
          code: acc.code,
          name: acc.name,
          amount: round2(acc.amount)
        }];
        return {
          ...i,
          sources: srcs,
          amount: sumSources(srcs)
        };
      })
    });
    setPickSearch("");
  };
  const addManyToItem = (id, accounts) => {
    setData({
      items: items.map(i => {
        if (i.id !== id) return i;
        const cur = i.sources && i.sources.length ? i.sources : i.amount ? [{
          name: i.label,
          amount: i.amount
        }] : [];
        const curKeys = new Set(cur.map(acctKey));
        const additions = accounts.filter(a => !curKeys.has(acctKey(a))).map(a => ({
          code: a.code,
          name: a.name,
          amount: round2(a.amount)
        }));
        const srcs = [...cur, ...additions];
        return {
          ...i,
          sources: srcs,
          amount: sumSources(srcs)
        };
      })
    });
  };
  const removeSource = (itemId, idx) => {
    setData({
      items: items.map(i => {
        if (i.id !== itemId) return i;
        const srcs = (i.sources || []).filter((_, k) => k !== idx);
        return {
          ...i,
          sources: srcs,
          amount: sumSources(srcs)
        };
      })
    });
  };
  const ItemsGroup = ({
    title,
    list,
    group
  }) => /*#__PURE__*/React.createElement("div", {
    style: {
      marginBottom: 20
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "print-only-title",
    style: {
      display: "none"
    }
  }, title), /*#__PURE__*/React.createElement("div", null, list.map(it => /*#__PURE__*/React.createElement("div", {
    key: it.id,
    className: "zk-row",
    style: {
      padding: "8px 2px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      alignItems: "center",
      flexWrap: "wrap"
    }
  }, /*#__PURE__*/React.createElement("input", {
    value: it.label,
    disabled: readOnly,
    onChange: e => updateItem(it.id, {
      label: e.target.value
    }),
    className: "zk-field zk-label",
    style: {
      flex: "1 1 190px",
      minWidth: 0,
      border: "none",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 14,
      fontWeight: 600,
      color: INK,
      background: "transparent",
      outline: "none",
      padding: 0
    }
  }), !readOnly && /*#__PURE__*/React.createElement("button", {
    className: "no-print",
    onClick: () => {
      setPickFor(group);
      setPickForItem(it.id);
      setPickSearch("");
    },
    title: "\u0627\u062E\u062A\u0631 \u0627\u0644\u062D\u0633\u0627\u0628 \u0645\u0646 \u0627\u0644\u0645\u064A\u0632\u0627\u0646",
    style: {
      background: "#fdf6e9",
      border: `1px solid ${GOLD}`,
      borderRadius: 7,
      cursor: "pointer",
      color: GOLD,
      flexShrink: 0,
      padding: "4px 7px",
      display: "flex",
      alignItems: "center",
      gap: 3,
      fontSize: 10.5,
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontWeight: 700
    }
  }, /*#__PURE__*/React.createElement(Pencil, {
    size: 11
  }), " \u0627\u062E\u062A\u064A\u0627\u0631"), !readOnly && /*#__PURE__*/React.createElement("button", {
    className: "no-print",
    onClick: () => removeItem(it.id),
    style: {
      background: "none",
      border: "none",
      cursor: "pointer",
      color: RED_INK,
      flexShrink: 0,
      padding: 0
    }
  }, /*#__PURE__*/React.createElement(Trash2, {
    size: 13
  })), /*#__PURE__*/React.createElement(NumInput, {
    value: it.amount,
    disabled: readOnly,
    onChange: e => updateItem(it.id, {
      amount: parseFloat(e.target.value) || 0,
      sources: null
    }),
    className: "zk-field zk-amount",
    style: {
      width: 140,
      flexShrink: 0,
      marginInlineStart: "auto",
      border: readOnly ? "none" : `1px solid ${RULE}`,
      background: readOnly ? "transparent" : "#fff",
      fontSize: 13.5
    }
  })), it.note && /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: {
      marginTop: 5,
      fontSize: 11.5,
      color: "#7a5a12",
      background: "#fdf6e9",
      borderRadius: 7,
      padding: "6px 9px",
      lineHeight: 1.8
    }
  }, "\u2696 ", it.note), it.sources && it.sources.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: {
      marginTop: 5,
      display: "flex",
      alignItems: "center",
      gap: 10,
      flexWrap: "wrap"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 11,
      color: GREEN_INK
    }
  }, "\u2714 \u0645\u062C\u0645\u0651\u0639 \u0645\u0646 ", it.sources.length, " ", it.sources.length === 1 ? "حساب" : "حسابات", " \u0645\u0646 \u0627\u0644\u0645\u064A\u0632\u0627\u0646"), !readOnly && /*#__PURE__*/React.createElement("label", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 5,
      fontSize: 10.5,
      color: "#45566B",
      cursor: "pointer"
    }
  }, /*#__PURE__*/React.createElement("input", {
    type: "checkbox",
    checked: it.detail === true || it.detail === undefined && it.sources.length <= 8,
    onChange: e => updateItem(it.id, {
      detail: e.target.checked
    })
  }), "\u0625\u0638\u0647\u0627\u0631 \u0627\u0644\u062A\u0641\u0627\u0635\u064A\u0644 \u0641\u064A \u0627\u0644\u0642\u0627\u0626\u0645\u0629"))))), !readOnly && /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      flexWrap: "wrap",
      marginTop: 8
    },
    className: "no-print"
  }, /*#__PURE__*/React.createElement(GhostBtn, {
    icon: Plus,
    onClick: () => {
      setPickFor(group);
      setPickSearch("");
    }
  }, "\u0627\u062E\u062A\u064A\u0627\u0631 \u0628\u0646\u062F \u0645\u0646 \u0627\u0644\u0645\u064A\u0632\u0627\u0646"), /*#__PURE__*/React.createElement(GhostBtn, {
    icon: Plus,
    onClick: () => addItem(group)
  }, "\u0628\u0646\u062F \u064A\u062F\u0648\u064A")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      fontWeight: 700,
      borderTop: `2px solid ${INK}`,
      marginTop: 8,
      paddingTop: 6,
      fontSize: 13.5
    }
  }, /*#__PURE__*/React.createElement("span", null, `إجمالي ${title}`), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr"
    }
  }, fmt(list.reduce((s, i) => s + i.amount, 0)))));
  return /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement(SectionTitle, {
    icon: Landmark,
    sub: "\u0627\u0631\u0641\u0639 \u0645\u064A\u0632\u0627\u0646 \u0645\u0631\u0627\u062C\u0639\u0629 \u0645\u0646\u0641\u0635\u0644 \u0628\u062A\u0627\u0631\u064A\u062E \u0628\u062F\u0627\u064A\u0629 \u0627\u0644\u062D\u0648\u0644 \u0644\u062D\u0633\u0627\u0628 \u0648\u0639\u0627\u0621 \u0627\u0644\u0632\u0643\u0627\u0629"
  }, "\u062D\u0633\u0627\u0628 \u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0634\u0631\u0639\u064A\u0629"), !rows && !zDraftRows && !readOnly && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(UploadZone, {
    title: "\u0631\u0641\u0639 \u0645\u064A\u0632\u0627\u0646 \u0645\u0631\u0627\u062C\u0639\u0629 \u0628\u062F\u0627\u064A\u0629 \u0627\u0644\u062D\u0648\u0644",
    onFile: onFile,
    fileName: file
  }), mode === "tree" && parsedTree && /*#__PURE__*/React.createElement(TreeConfirm, {
    parsed: parsedTree,
    rawRows: rawFlat,
    tree: treeMap,
    onRemap: t => {
      setTreeMap(t);
      setParsedTree(buildTreeRows(rawFlat, t));
    },
    onConfirm: () => setZDraftRows(buildZakatRows()),
    onFallback: () => {
      setMode("flat");
      setMapping(detectFlatColumns(rawFlat) || {
        headerRow: 0,
        code: 0,
        name: 1,
        debit: 2,
        credit: 3
      });
    }
  }), mode === "flat" && rawFlat && mapping && /*#__PURE__*/React.createElement(MappingConfirm, {
    rawRows: rawFlat,
    mapping: mapping,
    setMapping: setMapping,
    onConfirm: () => setZDraftRows(buildFlatRows(rawFlat, mapping))
  })), !rows && zDraftRows && !readOnly && /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 13,
      color: "#45566B",
      marginBottom: 12
    }
  }, "\u0631\u0627\u062C\u0639 \u062A\u0635\u0646\u064A\u0641 \u0643\u0644 \u062D\u0633\u0627\u0628\u060C \u0648\u062E\u0635\u0648\u0635\u064B\u0627 \u062D\u0633\u0627\u0628\u0627\u062A \u062D\u0642\u0648\u0642 \u0627\u0644\u0645\u0644\u0643\u064A\u0629 (\u0644\u0627\u0632\u0645 \u0643\u0644 \u0634\u0631\u064A\u0643 \u064A\u0643\u0648\u0646 \u062D\u0633\u0627\u0628 \u0645\u0635\u0646\u0651\u0641 \"\u062D\u0642\u0648\u0642 \u0645\u0644\u0643\u064A\u0629\" \u0644\u0648\u062D\u062F\u0647 \u062D\u062A\u0649 \u064A\u0638\u0647\u0631 \u0641\u064A \u062D\u0633\u0627\u0628 \u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0641\u0631\u062F\u064A)\u060C \u062B\u0645 \u0627\u0636\u063A\u0637 \u0627\u0644\u0632\u0631\u0627\u0631 \u062A\u062D\u062A \u0644\u062D\u0641\u0638 \u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0632\u0643\u0627\u0629."), /*#__PURE__*/React.createElement(ClassifyTable, {
    rows: zDraftRows,
    setRows: setZDraftRows,
    onNext: saveZakatDraft,
    nextLabel: "\u2713 \u062D\u0641\u0638 \u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0632\u0643\u0627\u0629"
  })), !rows && readOnly && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 30,
      textAlign: "center",
      color: "#5A6A80"
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u0628\u064A\u0627\u0646\u0627\u062A \u0632\u0643\u0627\u0629 \u0645\u0631\u0641\u0648\u0639\u0629 \u0644\u0647\u0630\u0647 \u0627\u0644\u0634\u0631\u0643\u0629 \u0628\u0639\u062F\u060C \u0648\u0635\u0644\u0627\u062D\u064A\u062A\u0643 \u0647\u0646\u0627 \u0645\u0634\u0627\u0647\u062F\u0629 \u0641\u0642\u0637."), rows && f && /*#__PURE__*/React.createElement("div", null, !readOnly && /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      gap: 8,
      marginBottom: 10,
      flexWrap: "wrap"
    }
  }, /*#__PURE__*/React.createElement(PrintBtn, {
    targetId: "print-zakat",
    fileName: "\u062D\u0633\u0627\u0628 \u0627\u0644\u0632\u0643\u0627\u0629"
  }), /*#__PURE__*/React.createElement(GhostBtn, {
    icon: RefreshCw,
    onClick: () => {
      if (window.confirm("هيتم مسح ميزان الزكاة الحالي وتحتاج ترفع ميزان جديد. متأكد؟")) setData({
        rows: null,
        items: null
      });
    }
  }, "\u0631\u0641\u0639 \u0645\u064A\u0632\u0627\u0646 \u0632\u0643\u0627\u0629 \u062C\u062F\u064A\u062F")), readOnly && /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "flex-end",
      marginBottom: 10
    }
  }, /*#__PURE__*/React.createElement(PrintBtn, {
    targetId: "print-zakat",
    fileName: "\u062D\u0633\u0627\u0628 \u0627\u0644\u0632\u0643\u0627\u0629"
  })), pickFor && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    onClick: () => {
      setPickFor(null);
      setPickForItem(null);
    },
    style: {
      position: "fixed",
      inset: 0,
      zIndex: 60,
      background: "rgba(0,0,0,0.3)"
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      position: "fixed",
      top: "50%",
      left: "50%",
      transform: "translate(-50%,-50%)",
      zIndex: 61,
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 12,
      padding: 16,
      boxShadow: "0 12px 32px rgba(0,0,0,0.28)",
      width: "min(400px, 92vw)",
      maxHeight: "78vh",
      display: "flex",
      flexDirection: "column"
    },
    role: "dialog",
    "aria-modal": "true",
    "aria-label": "اختيار حساب الزكاة",
    tabIndex: -1,
    onKeyDown: (e) => { if (e.key === "Escape") { e.stopPropagation(); setPickFor(null); setPickForItem(null); } },
    ref: (el) => { if (el && !el.dataset.f) { el.dataset.f = "1"; setTimeout(() => { try { if (!el.contains(document.activeElement)) el.focus(); } catch (_) {} }, 40); } }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 14,
      marginBottom: 4,
      color: INK
    }
  }, pickForItem ? "اختر الحساب لهذا البند" : `اختر الحساب من ميزان الزكاة ${pickFor === "asset" ? "(أصول زكوية)" : "(خصوم واجبة الخصم)"}`), (() => {
    const cur = pickForItem ? items.find(x => x.id === pickForItem) || {} : null;
    const srcs = cur ? cur.sources || [] : [];
    // بمفتاح الحساب مش بالاسم: كان أي حساب تاني بنفس الاسم بيختفي
    // من القايمة لمجرد إن واحد بالاسم ده مضاف خلاص
    const usedKeys = new Set(srcs.map(acctKey));
    const remaining = pickableAccounts.filter(a => !usedKeys.has(acctKey(a))).filter(a => !pickSearch || arIncludes(a.name, pickSearch) || arIncludes(a.code || "", pickSearch));
    return /*#__PURE__*/React.createElement(React.Fragment, null, pickForItem && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 11.5,
        color: INK,
        fontWeight: 700,
        margin: "6px 0 6px",
        flexShrink: 0
      }
    }, "\u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u0645\u0636\u0627\u0641\u0629 (", srcs.length, ")"), /*#__PURE__*/React.createElement("div", {
      style: {
        border: `1px solid ${RULE}`,
        borderRadius: 8,
        marginBottom: 10,
        maxHeight: 150,
        minHeight: srcs.length ? 60 : undefined,
        overflowY: "auto",
        background: "#f7faf6",
        flexShrink: 0
      }
    }, srcs.length === 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        padding: 12,
        textAlign: "center",
        color: "#5A6A80",
        fontSize: 11.5
      }
    }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u062D\u0633\u0627\u0628\u0627\u062A \u0645\u0636\u0627\u0641\u0629 \u2014 \u0627\u062E\u062A\u0631 \u0645\u0646 \u0627\u0644\u0642\u0627\u0626\u0645\u0629 \u062A\u062D\u062A."), srcs.map((s, k) => /*#__PURE__*/React.createElement("div", {
      key: k,
      style: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 10px",
        borderBottom: `1px solid ${RULE}`
      }
    }, /*#__PURE__*/React.createElement("button", {
      onClick: () => removeSource(pickForItem, k),
      title: "\u062D\u0630\u0641",
      style: {
        background: "none",
        border: "none",
        cursor: "pointer",
        color: RED_INK,
        flexShrink: 0,
        padding: 0
      }
    }, /*#__PURE__*/React.createElement(Trash2, {
      size: 13
    })), /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        minWidth: 0,
        fontSize: 12,
        color: INK
      }
    }, s.name, /*#__PURE__*/React.createElement(AccCode, {
      code: s.code
    })), /*#__PURE__*/React.createElement("span", {
      style: {
        direction: "ltr",
        fontSize: 11.5,
        fontWeight: 700,
        color: GREEN_INK,
        whiteSpace: "nowrap"
      }
    }, fmt(s.amount)))), srcs.length > 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        padding: "8px 10px",
        fontWeight: 700,
        fontSize: 12.5,
        color: INK,
        background: "#EEF3FC"
      }
    }, /*#__PURE__*/React.createElement("span", null, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"), /*#__PURE__*/React.createElement("span", {
      style: {
        direction: "ltr"
      }
    }, fmt(srcs.reduce((t, s) => t + (s.amount || 0), 0))))), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        marginBottom: 6,
        flexShrink: 0
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 11.5,
        color: INK,
        fontWeight: 700
      }
    }, "\u0625\u0636\u0627\u0641\u0629 \u062D\u0633\u0627\u0628 (", pickMode === "tree" ? `${parentGroups.length} مجموعة` : `${remaining.length} متاح`, ")"), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: 4,
        background: "#f2f4f7",
        borderRadius: 7,
        padding: 2
      }
    }, [{
      k: "tree",
      l: "حسب الأب"
    }, {
      k: "flat",
      l: "كل الحسابات"
    }].map(m => /*#__PURE__*/React.createElement("button", {
      key: m.k,
      onClick: () => setPickMode(m.k),
      style: {
        border: "none",
        borderRadius: 5,
        padding: "4px 9px",
        fontSize: 10.5,
        fontWeight: 700,
        cursor: "pointer",
        background: pickMode === m.k ? INK : "transparent",
        color: pickMode === m.k ? "#fff" : INK,
        fontFamily: "inherit"
      }
    }, m.l))))), pickForItem && pickMode === "tree" && /*#__PURE__*/React.createElement("div", {
      style: {
        overflowY: "auto",
        flex: 1,
        border: `1px solid ${RULE}`,
        borderRadius: 8,
        marginBottom: 8
      }
    }, parentGroups.map(g => ({
      ...g,
      kids: g.children.filter(c => !usedKeys.has(acctKey(c)))
    })).filter(g => g.kids.length > 0).filter(g => !pickSearch || arIncludes(g.name, pickSearch) || g.kids.some(c => arIncludes(c.name, pickSearch))).slice(0, 60).map((g, gi) => /*#__PURE__*/React.createElement("div", {
      key: gi,
      style: {
        borderBottom: `1px solid ${RULE}`
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        background: "#eef1f5",
        padding: "8px 10px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        minWidth: 0
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 12,
        fontWeight: 700,
        color: INK
      }
    }, g.name), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 9.5,
        color: "#64748B"
      }
    }, g.kids.length, " \u062D\u0633\u0627\u0628 \xB7 \u0625\u062C\u0645\u0627\u0644\u064A ", fmt(g.kids.reduce((s, c) => s + c.amount, 0)))), /*#__PURE__*/React.createElement("button", {
      onClick: () => addManyToItem(pickForItem, g.kids),
      style: {
        background: INK,
        color: "#fff",
        border: "none",
        borderRadius: 6,
        padding: "5px 10px",
        fontSize: 10.5,
        fontWeight: 700,
        cursor: "pointer",
        fontFamily: "inherit",
        flexShrink: 0,
        whiteSpace: "nowrap"
      }
    }, "+ \u0625\u0636\u0627\u0641\u0629 \u0627\u0644\u0645\u062C\u0645\u0648\u0639\u0629")), g.kids.slice(0, 40).map((c, ci) => /*#__PURE__*/React.createElement("button", {
      key: ci,
      onClick: () => addToItem(c),
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
        width: "100%",
        background: ci % 2 ? "#FAFCFE" : "#fff",
        border: "none",
        borderTop: `1px solid ${RULE}`,
        padding: "7px 10px 7px 22px",
        cursor: "pointer",
        fontFamily: "inherit",
        textAlign: "right"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 11.5,
        color: "#5f6b7a",
        flex: 1,
        minWidth: 0
      }
    }, "\u2014 ", c.name, /*#__PURE__*/React.createElement(AccCode, {
      code: c.code
    })), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 9,
        color: "#64748B"
      }
    }, c.nature), /*#__PURE__*/React.createElement("span", {
      style: {
        direction: "ltr",
        fontSize: 11.5,
        fontWeight: 700,
        color: INK,
        whiteSpace: "nowrap"
      }
    }, fmt(c.amount)))))), parentGroups.length === 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        padding: 16,
        textAlign: "center",
        color: "#5A6A80",
        fontSize: 12
      }
    }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u0645\u062C\u0645\u0648\u0639\u0627\u062A.")), pickForItem && suggestedAccounts.length > 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        border: `1px solid ${GOLD}`,
        borderRadius: 8,
        marginBottom: 10,
        background: "#fdf6e9",
        flexShrink: 0
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        padding: "8px 10px",
        borderBottom: `1px solid ${GOLD}`
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 11.5,
        fontWeight: 700,
        color: GOLD
      }
    }, "\uD83D\uDD0E \u0645\u0642\u062A\u0631\u062D\u0629 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627 (", suggestedAccounts.length, ") \u2014 \u0623\u0633\u0645\u0627\u0621 \u0641\u064A\u0647\u0627 \u0643\u0644\u0645\u0627\u062A \u0645\u0634\u0627\u0628\u0647\u0629 \u0644\u0647\u0630\u0627 \u0627\u0644\u0628\u0646\u062F"), /*#__PURE__*/React.createElement("button", {
      onClick: () => addManyToItem(pickForItem, suggestedAccounts),
      style: {
        background: GOLD,
        color: "#fff",
        border: "none",
        borderRadius: 6,
        padding: "4px 9px",
        fontSize: 11,
        fontWeight: 700,
        cursor: "pointer",
        fontFamily: "inherit",
        flexShrink: 0
      }
    }, "+ \u0625\u0636\u0627\u0641\u0629 \u0627\u0644\u0643\u0644")), /*#__PURE__*/React.createElement("div", {
      style: {
        maxHeight: 120,
        overflowY: "auto"
      }
    }, suggestedAccounts.map((a, i) => /*#__PURE__*/React.createElement("button", {
      key: i,
      onClick: () => addToItem(a),
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
        width: "100%",
        background: "transparent",
        border: "none",
        borderBottom: i < suggestedAccounts.length - 1 ? `1px solid #efe4c8` : "none",
        padding: "8px 10px",
        cursor: "pointer",
        fontFamily: "inherit",
        textAlign: "right"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 12.5,
        color: INK,
        flex: 1,
        minWidth: 0
      }
    }, a.name, /*#__PURE__*/React.createElement(AccCode, {
      code: a.code
    })), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 9.5,
        color: "#64748B"
      }
    }, a.nature), /*#__PURE__*/React.createElement("span", {
      style: {
        direction: "ltr",
        fontSize: 12,
        fontWeight: 700,
        color: INK,
        whiteSpace: "nowrap"
      }
    }, fmt(a.amount)))))), /*#__PURE__*/React.createElement("input", {
      autoFocus: true,
      placeholder: "\u0627\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0627\u0644\u062D\u0633\u0627\u0628\u2026",
      value: pickSearch,
      onChange: e => setPickSearch(e.target.value),
      style: {
        width: "100%",
        border: `1px solid ${RULE}`,
        borderRadius: 8,
        padding: "9px 12px",
        fontFamily: "inherit",
        fontSize: 13.5,
        marginBottom: 10,
        flexShrink: 0
      }
    }), !(pickForItem && pickMode === "tree") && /*#__PURE__*/React.createElement("div", {
      style: {
        overflowY: "auto",
        flex: 1,
        minHeight: 80,
        border: `1px solid ${RULE}`,
        borderRadius: 8
      }
    }, remaining.slice(0, 200).map((a, i) => /*#__PURE__*/React.createElement("button", {
      key: i,
      onClick: () => pickForItem ? addToItem(a) : addFromAccount(a),
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
        width: "100%",
        background: i % 2 ? "#FAFCFE" : "#fff",
        border: "none",
        borderBottom: `1px solid ${RULE}`,
        padding: "9px 10px",
        cursor: "pointer",
        fontFamily: "inherit",
        textAlign: "right"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 12.5,
        color: INK,
        flex: 1,
        minWidth: 0
      }
    }, a.name, /*#__PURE__*/React.createElement(AccCode, {
      code: a.code
    })), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 9.5,
        color: "#64748B"
      }
    }, a.nature), /*#__PURE__*/React.createElement("span", {
      style: {
        direction: "ltr",
        fontSize: 12,
        fontWeight: 700,
        color: INK,
        whiteSpace: "nowrap"
      }
    }, fmt(a.amount)))), remaining.length === 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        padding: 16,
        textAlign: "center",
        color: "#5A6A80",
        fontSize: 12.5
      }
    }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u062D\u0633\u0627\u0628\u0627\u062A \u0645\u062A\u0627\u062D\u0629.")));
  })(), /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: Check,
    onClick: () => {
      setPickFor(null);
      setPickForItem(null);
      setPickSearch("");
    },
    style: {
      marginTop: 10
    }
  }, "\u062A\u0645"))), zakatPdf && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    onClick: () => setZakatPdf(null),
    style: {
      position: "fixed",
      inset: 0,
      zIndex: 60,
      background: "rgba(0,0,0,0.3)"
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      position: "fixed",
      top: "50%",
      left: "50%",
      transform: "translate(-50%,-50%)",
      zIndex: 61,
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 12,
      padding: 18,
      boxShadow: "0 12px 32px rgba(0,0,0,0.28)",
      width: "min(320px, 92vw)"
    },
    role: "dialog",
    "aria-modal": "true",
    "aria-label": "معاينة حساب الزكاة",
    tabIndex: -1,
    onKeyDown: (e) => { if (e.key === "Escape") { e.stopPropagation(); setZakatPdf(null); } },
    ref: (el) => { if (el && !el.dataset.f) { el.dataset.f = "1"; setTimeout(() => { try { if (!el.contains(document.activeElement)) el.focus(); } catch (_) {} }, 40); } }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      marginBottom: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 32,
      marginBottom: 6
    }
  }, "\u2705"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 15,
      color: INK
    }
  }, "\u0627\u0644\u0645\u0644\u0641 \u062C\u0627\u0647\u0632"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11.5,
      color: "#64748B",
      marginTop: 4
    }
  }, zakatPdf.name)), canShareFiles(zakatPdf.file) ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: Check,
    style: {
      width: "100%",
      marginBottom: 8
    },
    onClick: async () => {
      try {
        const r = await shareFileNow(zakatPdf);
        if (r === "shared") setZakatPdf(null);
      } catch (e) {
        console.error("share failed:", e);
        alert("تعذّرت المشاركة (" + (e && e.message ? e.message : "خطأ غير معروف") + ")، هيتم التحميل بدلاً منها.");
        downloadFileNow(zakatPdf);
        setZakatPdf(null);
      }
    }
  }, "\uD83D\uDCE4 \u0625\u0631\u0633\u0627\u0644 (\u0648\u0627\u062A\u0633\u0627\u0628 \u0648\u063A\u064A\u0631\u0647)"), /*#__PURE__*/React.createElement(GhostBtn, {
    style: {
      width: "100%"
    },
    onClick: () => {
      downloadFileNow(zakatPdf);
      setZakatPdf(null);
    }
  }, "\u062A\u062D\u0645\u064A\u0644 \u0639\u0644\u0649 \u0627\u0644\u062C\u0647\u0627\u0632")) : /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: Check,
    style: {
      width: "100%"
    },
    onClick: () => {
      downloadFileNow(zakatPdf);
      setZakatPdf(null);
    }
  }, "\u062A\u062D\u0645\u064A\u0644 \u0627\u0644\u0645\u0644\u0641"))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 8,
      marginBottom: 12,
      flexWrap: "wrap"
    },
    className: "no-print"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 6,
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 9,
      padding: 3
    }
  }, [{
    k: "edit",
    l: "✏️ تعديل البنود"
  }, {
    k: "statement",
    l: "📋 عرض القائمة"
  }].map(v => /*#__PURE__*/React.createElement("button", {
    key: v.k,
    onClick: () => setZView(v.k),
    style: {
      border: "none",
      borderRadius: 7,
      padding: "7px 13px",
      fontSize: 12.5,
      fontWeight: 700,
      cursor: "pointer",
      background: zView === v.k ? INK : "transparent",
      color: zView === v.k ? CREAM : INK,
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  }, v.l))), /*#__PURE__*/React.createElement(GhostBtn, {
    icon: ScrollText,
    onClick: async () => {
      if (zView !== "statement") {
        setZView("statement");
        await new Promise(r => setTimeout(r, 350));
      }
      try {
        const payload = await exportStatementPdf({
          targetId: "print-zakat",
          fileName: companyName ? `حساب الزكاة لشركة ${companyName}` : "حساب الزكاة",
          companyName: companyName || "",
          title: companyName ? `حساب الزكاة لشركة ${companyName}` : "حساب الزكاة"
        });
        if (payload) setZakatPdf(payload);
      } catch (e) {
        alert("تعذّر تصدير PDF: " + e.message);
      }
    }
  }, "\u062A\u0635\u062F\u064A\u0631 PDF")), hawlWarning && /*#__PURE__*/React.createElement(Card, {
    className: "no-print",
    style: {
      padding: 12,
      marginBottom: 10,
      background: "#fdf4e3",
      borderColor: GOLD
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      fontSize: 12.5,
      color: "#6b5a2e",
      lineHeight: 1.8
    }
  }, /*#__PURE__*/React.createElement(AlertTriangle, {
    size: 15,
    style: {
      flexShrink: 0,
      marginTop: 2
    }
  }), /*#__PURE__*/React.createElement("span", null, hawlWarning))), /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
      gap: 6,
      marginBottom: 12
    }
  }, [{
    l: "وعاء الزكاة الصافي",
    v: fmt(zakatBase),
    c: INK
  }, {
    l: "النصاب",
    v: nisab > 0 ? fmt(nisab) : "أدخل سعر الذهب",
    c: nisab > 0 ? INK : GOLD
  }, {
    l: "الزكاة المستحقة",
    v: fmt(totalDue),
    c: GOLD
  }].map((x, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 10,
      padding: "8px 4px",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      color: "#5A6A80"
    }
  }, x.l), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13.5,
      fontWeight: 700,
      color: x.c,
      direction: "ltr",
      marginTop: 2
    }
  }, x.v)))), /*#__PURE__*/React.createElement(Card, {
    className: "no-print",
    style: {
      padding: 14,
      marginBottom: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      color: INK,
      fontSize: 14,
      marginBottom: 4
    }
  }, "\u0627\u0644\u062D\u0633\u0627\u0628 \u062E\u0637\u0648\u0629 \u0628\u062E\u0637\u0648\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11.5,
      color: "#5A6A80",
      marginBottom: 8,
      lineHeight: 1.8
    }
  }, "\u0642\u0631\u0623 \u0627\u0644\u062A\u0637\u0628\u064A\u0642 ", rows ? rows.length : 0, " \u062D\u0633\u0627\u0628 \u0645\u0646 \u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0632\u0643\u0627\u0629 (\u0645\u062F\u064A\u0646 ", fmt((rows || []).reduce((t, r) => t + (r.debit || 0), 0)), " \xB7 \u062F\u0627\u0626\u0646 ", fmt((rows || []).reduce((t, r) => t + (r.credit || 0), 0)), ").", Math.abs((rows || []).reduce((t, r) => t + (r.debit || 0) - (r.credit || 0), 0)) < 1 ? " ✔ الميزان متزن." : " ⚠ الميزان غير متزن، راجع الملف."), [{
    l: `١) الأصول الزكوية (${assetItems.length} بند من الميزان)`,
    v: fmt(totalAssets)
  }, {
    l: `٢) (−) الخصوم واجبة الخصم (${liabilityItems.length} بند)`,
    v: fmt(totalLiab)
  }, {
    l: "٣) وعاء الزكاة الصافي = ١ − ٢",
    v: fmt(zakatBase),
    b: true
  }, {
    l: nisab > 0 ? `٤) النصاب = ${fmt(goldPrice)} × 85 جرام عيار ${zk.karat}` : "٤) النصاب: أدخل سعر الذهب",
    v: nisab > 0 ? fmt(nisab) : "—"
  }, {
    l: `٥) النسبة ${rate}% × التناسب ${(proration * 100).toFixed(1)}% (${days} يوم)`,
    v: `${(rate * proration).toFixed(3)}%`
  }].map((x, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      display: "flex",
      justifyContent: "space-between",
      gap: 10,
      padding: "6px 0",
      borderTop: `1px solid ${RULE}`,
      fontSize: 12.5,
      fontWeight: x.b ? 700 : 400,
      color: INK
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1,
      minWidth: 0
    }
  }, x.l), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      whiteSpace: "nowrap",
      fontWeight: 700
    }
  }, x.v))), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      fontWeight: 700,
      color: INK,
      marginTop: 8
    }
  }, "\u0666) \u0646\u0635\u064A\u0628 \u0643\u0644 \u0634\u0631\u064A\u0643 (", data.nisabMode === "total" ? "النصاب على الشركة كلها" : "النصاب على نصيب كل شريك", ")"), partners.map((p, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      display: "flex",
      justifyContent: "space-between",
      gap: 10,
      padding: "6px 0",
      borderTop: `1px solid ${RULE}`,
      fontSize: 12.5,
      color: INK
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1,
      minWidth: 0
    }
  }, p.name, " \xB7 ", (p.pct * 100).toFixed(1), "% \xB7 \u0646\u0635\u064A\u0628\u0647 ", fmt(p.share)), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      whiteSpace: "nowrap",
      fontWeight: 700,
      color: p.meets ? GREEN_INK : "#64748B"
    }
  }, p.meets ? fmt(p.due) : "دون النصاب"))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      borderTop: `2px solid ${INK}`,
      marginTop: 4,
      paddingTop: 8,
      fontWeight: 700,
      fontSize: 13.5
    }
  }, /*#__PURE__*/React.createElement("span", null, "\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0632\u0643\u0627\u0629"), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      color: GOLD
    }
  }, fmt(totalDue)))), zView === "statement" && /*#__PURE__*/React.createElement(ZakatStatement, {
    data: data,
    companyName: companyName,
    partners: partners,
    totals: {
      assetItems,
      liabilityItems,
      totalAssets,
      totalLiab,
      zakatBase,
      nisab,
      goldPrice,
      karat: zk.karat,
      rate,
      days,
      proration,
      totalDue,
      baseMeetsNisab
    }
  }), zView === "statement" ? null : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    id: "print-zakat",
    className: "print-area",
    style: {
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      marginBottom: 18,
      borderBottom: `2px solid ${INK}`,
      paddingBottom: 14
    }
  }, companyName && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13.5,
      color: "#45566B",
      marginBottom: 4
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    className: "stmt-title",
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 19.2,
      fontWeight: 700,
      color: INK
    }
  }, "\u062A\u0642\u0631\u064A\u0631 \u062D\u0633\u0627\u0628 \u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0634\u0631\u0639\u064A\u0629"), /*#__PURE__*/React.createElement("div", {
    className: "stmt-sub",
    style: {
      fontSize: 12.5,
      color: "#5A6A80",
      marginTop: 4
    }
  }, data.hawlStart && data.hawlEnd ? `الحول: من ${data.hawlStart} إلى ${data.hawlEnd}` : "لم يتم تحديد فترة الحول بعد", " · ", "\u0646\u0633\u0628\u0629 \u0627\u0644\u0632\u0643\u0627\u0629 ", rate, "%")), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 14,
      marginBottom: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: {
      fontWeight: 700,
      color: INK,
      fontSize: 14,
      marginBottom: 10
    }
  }, "\u0625\u0639\u062F\u0627\u062F\u0627\u062A \u0627\u0644\u062D\u0648\u0644 \u0648\u0627\u0644\u0646\u0635\u0627\u0628"), /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
      gap: 12
    }
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 11.5,
      color: "#45566B",
      display: "block",
      marginBottom: 4
    }
  }, "\u0628\u062F\u0627\u064A\u0629 \u0627\u0644\u062D\u0648\u0644"), /*#__PURE__*/React.createElement("input", {
    type: "date",
    value: data.hawlStart || "",
    disabled: readOnly,
    onChange: e => setData({
      hawlStart: e.target.value
    }),
    style: {
      width: "100%",
      border: `1px solid ${RULE}`,
      borderRadius: 7,
      padding: "8px 9px",
      fontFamily: "inherit",
      fontSize: 13
    }
  })), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 11.5,
      color: "#45566B",
      display: "block",
      marginBottom: 4
    }
  }, "\u0646\u0647\u0627\u064A\u0629 \u0627\u0644\u062D\u0648\u0644 (\u062A\u0627\u0631\u064A\u062E \u0627\u0644\u0645\u064A\u0632\u0627\u0646)"), /*#__PURE__*/React.createElement("input", {
    type: "date",
    value: data.hawlEnd || "",
    disabled: readOnly,
    onChange: e => setData({
      hawlEnd: e.target.value
    }),
    style: {
      width: "100%",
      border: `1px solid ${RULE}`,
      borderRadius: 7,
      padding: "8px 9px",
      fontFamily: "inherit",
      fontSize: 13
    }
  })), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 11.5,
      color: "#45566B",
      display: "block",
      marginBottom: 4
    }
  }, "\u0646\u0633\u0628\u0629 \u0627\u0644\u0632\u0643\u0627\u0629 %"), /*#__PURE__*/React.createElement(NumInput, {
    value: rate,
    disabled: readOnly,
    onChange: e => setData({
      rate: parseFloat(e.target.value) || 0
    }),
    style: {
      width: "100%"
    }
  })), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 11.5,
      color: GOLD,
      fontWeight: 700,
      display: "block",
      marginBottom: 4
    }
  }, "\u0633\u0639\u0631 \u062C\u0631\u0627\u0645 \u0627\u0644\u0630\u0647\u0628 \u0639\u064A\u0627\u0631 ", zk.karat, " \u2605"), /*#__PURE__*/React.createElement(NumInput, {
    value: goldPrice,
    disabled: readOnly,
    onChange: e => setData({
      goldPrice: parseFloat(e.target.value) || 0,
      goldPriceSource: "manual",
      goldPriceAt: null,
      goldPriceDate: null,
      goldPriceInfo: null
    }),
    style: {
      width: "100%",
      borderColor: goldPrice > 0 ? RULE : GOLD
    }
  }), !readOnly && /*#__PURE__*/React.createElement("button", {
    type: "button",
    disabled: gpState.busy,
    onClick: () => {
      if (goldPrice > 0 && data.goldPriceSource !== "auto" && !window.confirm("فيه سعر مكتوب يدويًا. تستبدله بسعر السوق الحالي؟")) return;
      fetchGoldPrice(zk.karat);
    },
    style: {
      marginTop: 6,
      background: "#fdf6e9",
      border: `1px solid ${GOLD}`,
      borderRadius: 7,
      color: GOLD,
      fontSize: 11.5,
      fontWeight: 700,
      padding: "5px 9px",
      cursor: "pointer",
      fontFamily: "inherit"
    }
  }, gpState.busy ? "جاري الجلب…" : "↻ تحديث من السوق")), /*#__PURE__*/React.createElement("div", {
    style: {
      gridColumn: "1 / -1"
    }
  }, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 11.5,
      color: "#45566B",
      display: "block",
      marginBottom: 4
    }
  }, "\u0639\u064A\u0627\u0631 \u0627\u0644\u0630\u0647\u0628 \u0627\u0644\u0645\u0639\u062A\u0645\u062F \u0644\u0644\u0646\u0635\u0627\u0628"), /*#__PURE__*/React.createElement(Select, {
    value: String(zk.karat),
    disabled: readOnly || gpState.busy,
    onChange: e => {
      const k = Number(e.target.value);
      setData({
        goldKarat: k
      });
      // السعر لازم يطابق العيار: التلقائي بيتجلب تاني، واليدوي مابنغيّرهوش بس نحذّر
      if (data.goldPriceSource === "auto") fetchGoldPrice(k);else if (goldPrice > 0) setGpState({
        busy: false,
        err: `⚠ غيّرت العيار لـ ${k} لكن السعر المكتوب يدويًا ما اتغيرش. اتأكد إنه سعر جرام عيار ${k}، أو اضغط «تحديث من السوق».`
      });
    },
    style: {
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: "21"
  }, "\u0639\u064A\u0627\u0631 21 (\u0627\u0644\u0645\u0639\u062A\u0645\u062F \u0641\u064A \u062F\u0627\u0631 \u0627\u0644\u0625\u0641\u062A\u0627\u0621)"), /*#__PURE__*/React.createElement("option", {
    value: "24"
  }, "\u0639\u064A\u0627\u0631 24 (AAOIFI / \u0627\u0644\u062E\u0644\u064A\u062C)"), /*#__PURE__*/React.createElement("option", {
    value: "18"
  }, "\u0639\u064A\u0627\u0631 18")), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 11.5,
      color: "#5A6A80",
      marginTop: 6,
      lineHeight: 1.85
    }
  }, "\u0627\u0644\u0646\u0635\u0627\u0628 = 85 \u062C\u0631\u0627\u0645 \xD7 \u0633\u0639\u0631 \u062C\u0631\u0627\u0645 ", /*#__PURE__*/React.createElement("b", null, "\u0646\u0641\u0633 \u0627\u0644\u0639\u064A\u0627\u0631 \u0627\u0644\u0645\u062E\u062A\u0627\u0631"), ". \u0623\u062F\u062E\u0644 \u0633\u0639\u0631 \u0627\u0644\u062C\u0631\u0627\u0645 \u0644\u0644\u0639\u064A\u0627\u0631 \u0627\u0644\u0644\u064A \u0627\u062E\u062A\u0631\u062A\u0647 (\u0645\u0634 \u0633\u0639\u0631 \u0639\u064A\u0627\u0631 \u062A\u0627\u0646\u064A) \u0648\u0625\u0644\u0627 \u0627\u0644\u0646\u0635\u0627\u0628 \u0647\u064A\u0637\u0644\u0639 \u063A\u0644\u0637.")), /*#__PURE__*/React.createElement("div", {
    style: {
      gridColumn: "1 / -1"
    }
  }, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 11.5,
      color: "#45566B",
      display: "block",
      marginBottom: 4
    }
  }, "\u0642\u064A\u0627\u0633 \u0627\u0644\u0646\u0635\u0627\u0628"), /*#__PURE__*/React.createElement(Select, {
    value: data.nisabMode === "total" ? "total" : "partner",
    disabled: readOnly,
    onChange: e => setData({
      nisabMode: e.target.value
    }),
    style: {
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: "partner"
  }, "\u0639\u0644\u0649 \u0646\u0635\u064A\u0628 \u0643\u0644 \u0634\u0631\u064A\u0643 (\u0627\u0644\u0623\u0635\u0644 \u0639\u0646\u062F \u0627\u0644\u0625\u0641\u062A\u0627\u0621)"), /*#__PURE__*/React.createElement("option", {
    value: "total"
  }, "\u0639\u0644\u0649 \u0648\u0639\u0627\u0621 \u0627\u0644\u0634\u0631\u0643\u0629 \u0643\u0644\u0647 (\u0628\u0627\u062A\u0641\u0627\u0642 \u0627\u0644\u0634\u0631\u0643\u0627\u0621)")), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 11.5,
      color: "#5A6A80",
      marginTop: 6,
      lineHeight: 1.85
    }
  }, data.nisabMode === "total" ? "الشركة بتتحاسب كوحدة واحدة: النصاب على وعاء الشركة كله والزكاة بتتوزع بالحصص. دار الإفتاء (فتوى 31 يناير 2024) بتجيزه لو الشركاء اتفقوا وفوّضوا الشركة، ومبيغنيش عن زكاة أموال الشريك الخاصة." : "الزكاة بتجب في نصيب كل شريك لوحده بعد تحديد صافي مستحقاته (حصته من الوعاء + جاريه، ومسحوباته بتنقص نصيبه هو بس)، فلو نصيبه تحت النصاب مفيش زكاة عليه. ده الأصل في فتوى دار الإفتاء المصرية بتاريخ 31 يناير 2024 لشركات الأشخاص."))), (gpState.err || data.goldPriceSource === "auto" && data.goldPriceInfo) && /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: {
      marginTop: 10,
      fontSize: 11.5,
      lineHeight: 1.85,
      color: gpState.err ? RED_INK : "#45566B"
    }
  }, gpState.err ? gpState.err : /*#__PURE__*/React.createElement(React.Fragment, null, "\u0633\u0639\u0631 \u062A\u0644\u0642\u0627\u0626\u064A \u0628\u062A\u0627\u0631\u064A\u062E ", data.goldPriceDate, " (", data.goldPriceAt ? new Date(data.goldPriceAt).toLocaleTimeString("ar-EG", {
    hour: "2-digit",
    minute: "2-digit"
  }) : "", "): \u0627\u0644\u0623\u0648\u0646\u0635\u0629 ", fmt(data.goldPriceInfo.usdOz), "$ \xF7 31.1035 \xD7 ", data.goldPriceInfo.karat, "/24 \xD7 \u0627\u0644\u062F\u0648\u0644\u0627\u0631 ", fmt(data.goldPriceInfo.egp), " \u062C. \u0627\u0644\u0645\u0635\u062F\u0631: gold-api.com \u0648 open.er-api.com (\u0633\u0639\u0631 \u0627\u0644\u0633\u0648\u0642 \u0627\u0644\u0639\u0627\u0644\u0645\u064A\u060C \u0628\u062F\u0648\u0646 \u0645\u0635\u0646\u0639\u064A\u0629). \u062A\u0642\u062F\u0631 \u062A\u0639\u062F\u0651\u0644 \u0627\u0644\u0631\u0642\u0645 \u0628\u0625\u064A\u062F\u0643.", data.hawlEnd && data.goldPriceDate && data.goldPriceDate !== data.hawlEnd && /*#__PURE__*/React.createElement("div", {
    style: {
      color: "#7a5a12",
      background: "#fdf6e9",
      borderRadius: 7,
      padding: "6px 9px",
      marginTop: 6
    }
  }, "\u26A0 \u0627\u0644\u0646\u0635\u0627\u0628 \u0627\u0644\u0634\u0631\u0639\u064A \u0628\u0633\u0639\u0631 \u0627\u0644\u0630\u0647\u0628 \u064A\u0648\u0645 \u0646\u0647\u0627\u064A\u0629 \u0627\u0644\u062D\u0648\u0644 (", data.hawlEnd, "). \u062F\u0647 \u0633\u0639\u0631 \u064A\u0648\u0645 ", data.goldPriceDate, ". \u0644\u0648 \u0633\u0639\u0631 \u064A\u0648\u0645 \u0646\u0647\u0627\u064A\u0629 \u0627\u0644\u062D\u0648\u0644 \u0645\u062E\u062A\u0644\u0641\u060C \u0627\u0643\u062A\u0628\u0647 \u064A\u062F\u0648\u064A\u064B\u0627."))), /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 12,
      padding: 12,
      borderRadius: 8,
      background: goldPrice > 0 ? "#EEF3FC" : "#fdf6e9",
      border: `1px solid ${goldPrice > 0 ? GREEN_INK : GOLD}`
    }
  }, goldPrice > 0 ? /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      marginBottom: 4
    }
  }, /*#__PURE__*/React.createElement("span", null, "\u0627\u0644\u0646\u0635\u0627\u0628 \u0627\u0644\u0634\u0631\u0639\u064A = ", fmt(goldPrice), " \xD7 85 \u062C\u0631\u0627\u0645 \u0639\u064A\u0627\u0631 ", zk.karat), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      fontWeight: 700,
      color: GREEN_INK
    }
  }, fmt(nisab))), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11,
      color: "#45566B"
    }
  }, "\u0645\u062F\u0629 \u0627\u0644\u062D\u0648\u0644: ", days, " \u064A\u0648\u0645 \xB7 \u0646\u0633\u0628\u0629 \u0627\u0644\u062A\u0646\u0627\u0633\u0628 ", (proration * 100).toFixed(1), "%")) : /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: GOLD,
      fontWeight: 600
    }
  }, "\u26A0\uFE0F \u0623\u062F\u062E\u0644 \u0633\u0639\u0631 \u062C\u0631\u0627\u0645 \u0627\u0644\u0630\u0647\u0628 \u0639\u064A\u0627\u0631 ", zk.karat, " \u0623\u0648\u0644\u0627\u064B \u2014 \u0644\u0646 \u062A\u064F\u062D\u062A\u0633\u0628 \u0632\u0643\u0627\u0629 \u0623\u064A \u0634\u0631\u064A\u0643 \u0642\u0628\u0644 \u062A\u062D\u062F\u064A\u062F \u0627\u0644\u0646\u0635\u0627\u0628 \u0627\u0644\u0634\u0631\u0639\u064A (85 \u062C\u0631\u0627\u0645 \u0630\u0647\u0628)."))), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 20,
      marginBottom: 16
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      marginBottom: 4,
      color: INK,
      fontSize: 15
    }
  }, "\u0623 \u258E \u0627\u0644\u0623\u0635\u0648\u0644 \u0627\u0644\u0632\u0643\u0648\u064A\u0629"), /*#__PURE__*/React.createElement(ItemsGroup, {
    title: "\u0627\u0644\u0623\u0635\u0648\u0644 \u0627\u0644\u0632\u0643\u0648\u064A\u0629",
    list: assetItems,
    group: "asset"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      marginBottom: 4,
      color: INK,
      fontSize: 15
    }
  }, "\u0628 \u258E \u0627\u0644\u062E\u0635\u0648\u0645 \u0648\u0627\u062C\u0628\u0629 \u0627\u0644\u062E\u0635\u0645"), /*#__PURE__*/React.createElement(ItemsGroup, {
    title: "\u0627\u0644\u062E\u0635\u0648\u0645 \u0648\u0627\u062C\u0628\u0629 \u0627\u0644\u062E\u0635\u0645",
    list: liabilityItems,
    group: "liability"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      background: BLUE_TINT,
      borderRadius: 8,
      padding: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      fontWeight: 700,
      fontSize: 14.5
    }
  }, /*#__PURE__*/React.createElement("span", null, "\u062C \u258E \u0648\u0639\u0627\u0621 \u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0635\u0627\u0641\u064A"), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr"
    }
  }, fmt(zakatBase))), nisab > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      fontSize: 12.5,
      marginTop: 6,
      color: baseMeetsNisab ? GREEN_INK : RED_INK
    }
  }, /*#__PURE__*/React.createElement("span", null, "\u0647\u0644 \u0628\u0644\u063A \u0627\u0644\u0648\u0639\u0627\u0621 \u0627\u0644\u0646\u0635\u0627\u0628\u061F"), /*#__PURE__*/React.createElement("span", null, baseMeetsNisab ? "نعم" : "لا")))), partners.length > 0 && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 20,
      marginBottom: 16
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      marginBottom: 4,
      color: INK,
      fontSize: 15
    }
  }, "\u062F \u258E \u0632\u0643\u0627\u0629 \u0643\u0644 \u0634\u0631\u064A\u0643 \u0645\u0646\u0641\u0631\u062F\u0629"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 11.5,
      color: "#5A6A80",
      marginBottom: 12
    }
  }, "\u0627\u0644\u0646\u0635\u0627\u0628 \u064A\u064F\u0642\u0627\u0633 \u0639\u0644\u0649 \u062D\u0635\u0629 \u0643\u0644 \u0634\u0631\u064A\u0643 \u0645\u0646 \u0648\u0639\u0627\u0621 \u0627\u0644\u0632\u0643\u0627\u0629 \u0639\u0644\u0649 \u062D\u062F\u0629 (\u062D\u0633\u0628 \u0646\u0633\u0628\u062A\u0647 \u0641\u064A \u062D\u0633\u0627\u0628\u0627\u062A \u062D\u0642\u0648\u0642 \u0627\u0644\u0645\u0644\u0643\u064A\u0629 \u0628\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0632\u0643\u0627\u0629)"), partners.map((p, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      borderBottom: i < partners.length - 1 ? `1px solid ${RULE}` : "none",
      padding: "8px 0"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      gap: 10,
      flexWrap: "wrap",
      fontSize: 13
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      flex: "1 1 auto",
      minWidth: 0
    }
  }, "\u062D\u0635\u0629 ", p.name, " (", (p.pct * 100).toFixed(1), "%)"), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      whiteSpace: "nowrap"
    }
  }, fmt(p.share))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      gap: 10,
      flexWrap: "wrap",
      fontSize: 13,
      color: p.meets ? GREEN_INK : "#64748B",
      marginTop: 3
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      flex: "1 1 auto",
      minWidth: 0
    }
  }, "\u27A4 \u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0645\u0633\u062A\u062D\u0642\u0629 (", rate, "%)"), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      fontWeight: 700,
      whiteSpace: "nowrap"
    }
  }, p.meets ? fmt(p.due) : nisab > 0 ? "❌ لم يبلغ النصاب" : "—")))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      fontWeight: 700,
      borderTop: `2px solid ${INK}`,
      marginTop: 10,
      paddingTop: 8,
      fontSize: 14
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      minWidth: 0
    }
  }, "\u25C6 \u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0645\u0633\u062A\u062D\u0642\u0629 (\u0645\u0646 \u0628\u0644\u063A \u0627\u0644\u0646\u0635\u0627\u0628 \u0641\u0642\u0637)"), /*#__PURE__*/React.createElement("span", {
    style: {
      direction: "ltr",
      color: GOLD
    }
  }, fmt(totalDue)))), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 20,
      background: INK,
      color: CREAM,
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      opacity: 0.8
    }
  }, "\u0639\u062F\u062F \u0623\u064A\u0627\u0645 \u0627\u0644\u062D\u0648\u0644: ", days, " \u064A\u0648\u0645 \xB7 \u0646\u0633\u0628\u0629 \u0627\u0644\u062A\u0646\u0627\u0633\u0628 ", (proration * 100).toFixed(1), "%"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      opacity: 0.8,
      marginTop: 4
    }
  }, "\u0627\u0644\u0632\u0643\u0627\u0629 \u0627\u0644\u0645\u0633\u062A\u062D\u0642\u0629 \u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 25.6,
      color: GOLD,
      fontWeight: 700
    }
  }, fmt(totalDue)))))));
}

/* ---------------------------------- التطبيق الرئيسي ---------------------------------- */

const STEPS = [{
  key: "home",
  label: "الشهر",
  icon: PieChart
}, {
  key: "library",
  label: "التقارير",
  icon: ScrollText
}, {
  key: "zakat",
  label: "الزكاة",
  icon: Landmark
}, {
  key: "companies",
  label: "الشركات",
  icon: Building2
}];
/* ============ مقارنة القوائم المالية (v7.93) ============ */
// مفتاح الشهر = سنة*12 + شهر، عشان الإزاحة سنة (-12) أو فترة سابقة تبقى جمع وطرح بسيط
function cmpKeyOf(p) {
  return p.year * 12 + p.month;
}
function cmpDecode(k) {
  const y = Math.floor((k - 1) / 12);
  return { year: y, month: k - y * 12 };
}
function cmpMonthLabel(k) {
  const d = cmpDecode(k);
  return MONTH_NAMES[d.month - 1] + " " + d.year;
}
function cmpRangeLabel(fromK, toK) {
  return fromK === toK ? cmpMonthLabel(fromK) : "من " + cmpMonthLabel(fromK) + " إلى " + cmpMonthLabel(toK);
}
function cmpPeriodsIn(sorted, fromK, toK) {
  return sorted.filter(p => {
    const k = cmpKeyOf(p);
    return k >= fromK && k <= toK;
  });
}
function cmpMissingMonths(sorted, fromK, toK) {
  const have = new Set(sorted.map(cmpKeyOf));
  const out = [];
  for (let k = fromK; k <= toK; k++) if (!have.has(k)) out.push(k);
  return out;
}
function cmpDelta(a, b) {
  const diff = (a || 0) - (b || 0);
  const same = Math.abs(diff) < 0.005;
  const pct = !same && Math.abs(b || 0) > 0.004 ? diff / Math.abs(b) * 100 : null;
  return { diff, same, pct, isNew: !same && Math.abs(b || 0) <= 0.004, gone: !same && Math.abs(a || 0) <= 0.004 };
}
function cmpNoteText(d) {
  if (d.same) return "ثابت";
  const up = d.diff > 0;
  const word = up ? "▲ زاد" : "▼ قل";
  if (d.isNew) return "▲ جديد";
  if (d.gone) return "▼ اختفى";
  return word + " " + "\u200E" + Math.abs(d.pct).toFixed(1) + "%\u200E";
}
function cmpRowKey(r) {
  return r.code ? "c:" + r.code : "n:" + r.name;
}
// دمج قائمتين من الحسابات بالمفتاح (كود أو اسم) — حساب موجود في جهة واحدة بس بيظهر والتانية صفر
function cmpUnionRows(rowsA, rowsB) {
  const map = new Map();
  (rowsA || []).forEach(r => {
    const k = cmpRowKey(r);
    const e = map.get(k) || { name: r.name, a: 0, b: 0 };
    e.a += r.amount || 0;
    map.set(k, e);
  });
  (rowsB || []).forEach(r => {
    const k = cmpRowKey(r);
    const e = map.get(k) || { name: r.name, a: 0, b: 0 };
    e.b += r.amount || 0;
    map.set(k, e);
  });
  return Array.from(map.values()).filter(e => Math.abs(e.a) > 0.004 || Math.abs(e.b) > 0.004);
}
function cmpIncomeLines(fa, fb) {
  const L = [];
  const sec = label => L.push({ t: "sec", label });
  const item = (label, a, b, o) => L.push({ t: "item", label, a, b, ...o });
  const tot = (label, a, b, o) => L.push({ t: "total", label, a, b, ...o });
  sec("الإيرادات");
  item("المبيعات الإجمالية", fa.grossSales, fb.grossSales, { mover: true });
  item("مردودات المبيعات", fa.salesReturns, fb.salesReturns, { mover: true, exp: true });
  item("خصومات المبيعات", fa.salesDiscounts, fb.salesDiscounts, { mover: true, exp: true });
  tot("صافي المبيعات", fa.netSales, fb.netSales, { head: true });
  sec("تكلفة البضاعة المباعة");
  item("تكلفة البضاعة المباعة", fa.cogs, fb.cogs, { mover: true, exp: true });
  tot("مجمل الربح", fa.grossProfit, fb.grossProfit, { head: true });
  sec("المصروفات التشغيلية");
  cmpUnionRows(fa.opexRows, fb.opexRows).forEach(r => item(r.name, r.a, r.b, { mover: true, exp: true, indent: true }));
  tot("إجمالي المصروفات التشغيلية", fa.opex, fb.opex, { head: true, exp: true });
  tot("ربح التشغيل", fa.operatingProfit, fb.operatingProfit, { head: true });
  const oi = cmpUnionRows(fa.otherIncomeRows, fb.otherIncomeRows);
  if (oi.length || fa.otherExpense || fb.otherExpense || fa.tax || fb.tax) sec("إيرادات ومصروفات أخرى");
  oi.forEach(r => item(r.name, r.a, r.b, { mover: true, indent: true }));
  if (fa.otherExpense || fb.otherExpense) item("مصروفات أخرى", fa.otherExpense, fb.otherExpense, { mover: true, exp: true });
  if (fa.tax || fb.tax) item("ضرائب", fa.tax, fb.tax, { mover: true, exp: true });
  tot("صافي الربح", fa.netProfit, fb.netProfit, { head: true, strong: true });
  return L;
}
const CMP_BAL_ASSET_GROUPS = ["treasury", "custody", "banks", "receivables", "supplierPrepaid", "inventory", "advances", "deposits", "otherDebtors"];
const CMP_BAL_LIAB_GROUPS = ["suppliersPayable", "customerPrepaidLiab", "otherCreditors"];
function cmpBalanceLines(fa, fb, details) {
  const L = [];
  const sec = label => L.push({ t: "sec", label });
  const item = (label, a, b, o) => L.push({ t: "item", label, a, b, ...o });
  const tot = (label, a, b, o) => L.push({ t: "total", label, a, b, ...o });
  const plain = t => (t || "").replace(/^[أ-ي]+ً?:\s*/, "");
  const group = k => {
    const ga = fa.balanceGroups[k], gb = fb.balanceGroups[k];
    if (!ga || !gb) return;
    if (!(ga.rows.length || gb.rows.length)) return;
    item(plain(ga.title), ga.total, gb.total, { mover: true, groupTotal: true });
    if (details) cmpUnionRows(ga.rows, gb.rows).forEach(r => item(r.name, r.a, r.b, { indent: true, small: true }));
  };
  const sumR = a => (a || []).reduce((x, r) => x + (r.amount || 0), 0);
  sec("الأصول");
  CMP_BAL_ASSET_GROUPS.forEach(group);
  tot("إجمالي الأصول المتداولة", fa.currentAssets, fb.currentAssets, { head: true });
  if (fa.nonCurrentAssets || fb.nonCurrentAssets) item("صافي الأصول الثابتة", fa.nonCurrentAssets, fb.nonCurrentAssets, { mover: true, groupTotal: true });
  tot("إجمالي الأصول", fa.totalAssets, fb.totalAssets, { head: true, strong: true });
  sec("الخصوم");
  CMP_BAL_LIAB_GROUPS.forEach(group);
  const lnA = fa.liabilityNoncurrentRows || [], lnB = fb.liabilityNoncurrentRows || [];
  if (lnA.length || lnB.length) {
    item("خصوم غير متداولة", fa.nonCurrentLiab, fb.nonCurrentLiab, { mover: true, groupTotal: true });
    if (details) cmpUnionRows(lnA, lnB).forEach(r => item(r.name, r.a, r.b, { indent: true, small: true }));
  }
  tot("إجمالي الخصوم", fa.totalLiab, fb.totalLiab, { head: true, strong: true });
  sec("حقوق الملكية");
  const eqOf = f => {
    const eq = f.equityAccountRows || [];
    const pick = n => eq.filter(r => equityBucketOf(r) === n);
    return { capital: pick("capital"), retained: pick("retained"), partners: pick("partners") };
  };
  const ea = eqOf(fa), eb = eqOf(fb);
  item("رأس المال", sumR(ea.capital), sumR(eb.capital), { mover: true, groupTotal: true });
  if (details) cmpUnionRows(ea.capital, eb.capital).forEach(r => item(r.name, r.a, r.b, { indent: true, small: true }));
  item("أرباح محتجزة سنوات سابقة", sumR(ea.retained) + (fa.priorYearsRetained || 0), sumR(eb.retained) + (fb.priorYearsRetained || 0), { mover: true, groupTotal: true });
  item("أرباح الفترة الجارية (من بداية السنة)", fa.profitClosed ? 0 : fa.netProfit, fb.profitClosed ? 0 : fb.netProfit, { mover: true, groupTotal: true });
  if (ea.partners.length || eb.partners.length) {
    item("جاري الشركاء", sumR(ea.partners), sumR(eb.partners), { mover: true, groupTotal: true });
    if (details) cmpUnionRows(ea.partners, eb.partners).forEach(r => item(r.name, r.a, r.b, { indent: true, small: true }));
  }
  tot("إجمالي حقوق الملكية", fa.totalEquity, fb.totalEquity, { head: true, strong: true });
  tot("إجمالي الخصوم وحقوق الملكية", (fa.totalLiab || 0) + (fa.totalEquity || 0), (fb.totalLiab || 0) + (fb.totalEquity || 0), { head: true, strong: true });
  return L;
}
// ملخص بالكلام: الأرقام الرئيسية + أكبر 3 زيادات وأكبر 3 نقصان
function cmpSummary(lines, kind) {
  const num = n => fmt(Math.abs(n)).replace(/^\(|\)$/g, "");
  const say = (l) => {
    const d = cmpDelta(l.a, l.b);
    if (d.same) return `${l.label} ثابت (${num(l.a)})`;
    const pct = d.pct === null ? "" : ` بنسبة \u200E${Math.abs(d.pct).toFixed(1)}%\u200E`;
    return `${l.label} ${d.diff > 0 ? "زاد" : "قل"} ${num(d.diff)}${pct}`;
  };
  const heads = lines.filter(l => l.t === "total" && l.strong || (kind === "income" && l.label === "صافي المبيعات")).map(say);
  const movers = lines.filter(l => l.mover).map(l => ({ l, d: cmpDelta(l.a, l.b) })).filter(x => !x.d.same);
  const ups = movers.filter(x => x.d.diff > 0).sort((x, y) => y.d.diff - x.d.diff).slice(0, 3).map(x => say(x.l));
  const downs = movers.filter(x => x.d.diff < 0).sort((x, y) => x.d.diff - y.d.diff).slice(0, 3).map(x => say(x.l));
  return { heads, ups, downs };
}
/* ============ نهاية المنطق ============ */

function cmpEffRange(sorted, basis, fromK, toK, year) {
  if (basis === "month") return fromK ? [fromK, fromK] : null;
  if (basis === "range") return fromK && toK ? [Math.min(fromK, toK), Math.max(fromK, toK)] : null;
  const ks = sorted.filter(p => p.year === year).map(cmpKeyOf);
  return ks.length ? [Math.min(...ks), Math.max(...ks)] : null;
}
function CompareStatements({
  periods,
  companyName,
  cogsMethod,
  yearOpeningInvOf,
  balanceFiguresOf,
  activePeriod,
  initialKind,
  initialBasis
}) {
  const h = React.createElement;
  const lastP = activePeriod || periods[periods.length - 1];
  const lastK = lastP ? cmpKeyOf(lastP) : 0;
  const years = [...new Set(periods.map(p => p.year))].sort();
  // بداية النشاط = أول شهر فيه بيانات فعلية. أي فترة قبل كده مش «ناقصة» ومش
  // المفروض التطبيق يطلب ميزانها؛ هي ببساطة قبل بداية الشركة.
  const firstKey = periods.length ? Math.min.apply(null, periods.map(cmpKeyOf)) : 0;
  const firstYear = firstKey ? cmpDecode(firstKey).year : (years[0] || 0);
  const hasPrevYear = years.some(y => y < (lastP ? lastP.year : (years[years.length - 1] || 0)));
  const [kind, setKind] = useState(initialKind || "income");
  const [basis, setBasis] = useState(initialBasis || "month");
  const [aFrom, setAFrom] = useState(lastK);
  const [aTo, setATo] = useState(lastK);
  const [aYear, setAYear] = useState(lastP ? lastP.year : years[years.length - 1]);
  const yoyOk = !!lastK && lastK - 12 >= firstKey;
  const [mode, setMode] = useState(yoyOk ? "yoy" : "prev");
  const [bFrom, setBFrom] = useState(lastK ? (yoyOk ? lastK - 12 : Math.max(firstKey, lastK - 1)) : 0);
  const [bTo, setBTo] = useState(lastK ? (yoyOk ? lastK - 12 : Math.max(firstKey, lastK - 1)) : 0);
  const [bYear, setBYear] = useState(lastP ? Math.max(firstYear, lastP.year - 1) : 0);
  const [details, setDetails] = useState(false);
  const ra = cmpEffRange(periods, basis, aFrom, aTo, aYear);
  let rb = null;
  if (ra) {
    if (mode === "yoy") rb = [ra[0] - 12, ra[1] - 12];
    else if (mode === "prev") {
      const len = ra[1] - ra[0] + 1;
      rb = [ra[0] - len, ra[0] - 1];
    } else rb = cmpEffRange(periods, basis, bFrom, bTo, bYear);
  }
  const monthOpts = periods.map(p => h("option", { key: p.id, value: cmpKeyOf(p) }, MONTH_NAMES[p.month - 1] + " " + p.year));
  const yearOpts = years.map(y => h("option", { key: y, value: y }, y));
  const lab = { fontSize: 12, color: "#45566B", fontWeight: 600, marginBottom: 4 };
  const pick = (title, bs, f, t, y, setF, setT, setY) => h("div", { style: { flex: "1 1 220px", minWidth: 200 } },
    h("div", { style: lab }, title),
    bs === "month" && h(Select, { value: f, onChange: e => setF(Number(e.target.value)) }, monthOpts),
    bs === "range" && h("div", { style: { display: "flex", gap: 6, alignItems: "center" } },
      h(Select, { value: f, onChange: e => setF(Number(e.target.value)) }, monthOpts),
      h("span", { style: { fontSize: 12 } }, "إلى"),
      h(Select, { value: t, onChange: e => setT(Number(e.target.value)) }, monthOpts)),
    bs === "year" && h(Select, { value: y, onChange: e => setY(Number(e.target.value)) }, yearOpts));
  const seg = (val, cur, set, label) => h("button", {
    key: val,
    onClick: () => set(val),
    style: {
      padding: "8px 12px", borderRadius: 12, border: `1px solid ${cur === val ? "#1B4A93" : RULE}`,
      background: cur === val ? "#1B4A93" : "#fff", color: cur === val ? "#fff" : "#1B4A93",
      fontSize: 12.5, fontWeight: 600, cursor: "pointer", fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  }, label);
  const controls = h(Card, { style: { padding: 14, marginBottom: 14, maxWidth: 900 }, className: "no-print" },
    h("div", { style: { display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 } },
      seg("income", kind, setKind, "قائمة الدخل"), seg("balance", kind, setKind, "المركز المالي")),
    h("div", { style: { display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 } },
      seg("month", basis, setBasis, "شهر"), seg("range", basis, setBasis, "فترة مجمعة (كذا شهر مع بعض)"), seg("year", basis, setBasis, "سنة كاملة")),
    h("div", { style: { display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" } },
      pick(basis === "year" ? "السنة الحالية" : "الفترة الحالية", basis, aFrom, aTo, aYear, setAFrom, setATo, setAYear),
      h("div", { style: { flex: "1 1 220px", minWidth: 200 } },
        h("div", { style: lab }, "قارنها بـ"),
        h(Select, { value: mode, onChange: e => setMode(e.target.value) },
          hasPrevYear && h("option", { value: "yoy" }, "نفس الفترة من السنة اللي فاتت"),
          h("option", { value: "prev" }, "الفترة اللي قبلها على طول"),
          h("option", { value: "manual" }, "أختار بنفسي"))),
      mode === "manual" && pick("فترة المقارنة", basis, bFrom, bTo, bYear, setBFrom, setBTo, setBYear)),
    kind === "balance" && h("label", { style: { display: "flex", gap: 6, alignItems: "center", marginTop: 12, fontSize: 12.5 } },
      h("input", { type: "checkbox", checked: details, onChange: e => setDetails(e.target.checked) }), "أظهر الحسابات جوه كل بند"));
  const warn = txt => h(Card, { style: { padding: 14, marginBottom: 12, maxWidth: 900, background: "#E9EFF9", color: "#8F2F18", fontSize: 13 } }, txt);
  if (!periods.length) return h("div", null, controls, warn("ارفع ميزان مراجعة الأول."));
  if (!ra) return h("div", null, controls, warn("مفيش فترة حالية بالاختيار ده."));
  if (!rb) return h("div", null, controls, warn("اختار فترة المقارنة."));
  const pa = cmpPeriodsIn(periods, ra[0], ra[1]);
  const pb = cmpPeriodsIn(periods, rb[0], rb[1]);
  const missA = basis === "year" ? [] : cmpMissingMonths(periods, ra[0], ra[1]);
  const missB = cmpMissingMonths(periods, Math.max(rb[0], firstKey), rb[1]).filter(k => k >= firstKey);
  const labelA = cmpRangeLabel(ra[0], ra[1]);
  const labelB = cmpRangeLabel(rb[0], rb[1]);
  if (!pb.length || !pa.length) {
    if (!pb.length && rb[1] < firstKey) {
      // الفترة المقارنة قبل بداية النشاط — مفيش حاجة تترفع، والمقارنة نفسها مش متاحة
      return h("div", null, controls, warn(basis === "year"
        ? `المقارنة مش متاحة: بداية نشاط الشركة ${firstYear}، فمفيش سنة قبلها نقارن بها. اختار «شهر» أو «فترة مجمعة» وقارن بين فترات ${firstYear}.`
        : `المقارنة مش متاحة: بداية نشاط الشركة ${firstYear}، ومفيش فترة قبل كده نقارن بها. اختار «الفترة اللي قبلها على طول» أو «أختار بنفسي».`));
    }
    return h("div", null, controls, warn(!pb.length ? `مفيش بيانات في فترة المقارنة (${labelB}).` : `مفيش بيانات في الفترة الحالية (${labelA}).`));
  }
  let fa, fb, lines;
  if (kind === "income") {
    const figs = ps => mergeFigures(ps.map(p => periodFigures(periods, p, yearOpeningInvOf(p.year), cogsMethod)));
    fa = figs(pa);
    fb = figs(pb);
    lines = cmpIncomeLines(fa, fb);
  } else {
    // المركز المالي لحظة واحدة: بناخد آخر شهر مرفوع في كل فترة
    const endA = pa[pa.length - 1], endB = pb[pb.length - 1];
    fa = balanceFiguresOf(endA);
    fb = balanceFiguresOf(endB);
    lines = cmpBalanceLines(fa, fb, details);
  }
  const endLabelA = cmpMonthLabel(cmpKeyOf(pa[pa.length - 1]));
  const endLabelB = cmpMonthLabel(cmpKeyOf(pb[pb.length - 1]));
  const colA = kind === "income" ? labelA : "كما في نهاية " + endLabelA;
  const colB = kind === "income" ? labelB : "كما في نهاية " + endLabelB;
  const sum = cmpSummary(lines, kind);
  const notes = [];
  if (missA.length) notes.push(`ناقص ميزان لشهور في الفترة الحالية: ${missA.map(cmpMonthLabel).join("، ")}. الأرقام دي من الشهور المرفوعة بس.`);
  if (missB.length) notes.push(`ناقص ميزان لشهور في فترة المقارنة: ${missB.map(cmpMonthLabel).join("، ")}. الأرقام دي من الشهور المرفوعة بس.`);
  if (kind === "income" && (pa.length !== pb.length)) notes.push(`الفترة الحالية ${pa.length} شهر وفترة المقارنة ${pb.length} شهر، فالفرق مش على نفس عدد الشهور.`);
  if (kind === "income" && (fa.mixedCogsMethods || fb.mixedCogsMethods)) notes.push("تكلفة البضاعة محسوبة بطريقتين مختلفتين داخل الفترة، فالمقارنة في التكلفة ومجمل الربح تقريبية. ثبّت الطريقة من إعدادات الشركة.");
  if (kind === "balance" && basis !== "month") notes.push("المركز المالي صورة في تاريخ واحد، فبناخد آخر شهر في كل فترة.");
  if (kind === "balance") {
    const da = Math.abs(fa.balanceDiff || 0), db = Math.abs(fb.balanceDiff || 0);
    if (da > 1 || db > 1) notes.push(`الميزانية مش متزنة بالكامل في أحد التاريخين (فرق ${fmt(fa.balanceDiff)} / ${fmt(fb.balanceDiff)}).`);
  }
  const base = { padding: "6px 5px", fontSize: 12, lineHeight: 1.45, color: "#000" };
  const numS = { ...base, textAlign: "left", direction: "ltr", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };
  const thS = { ...base, background: "#1B4A93", color: "#fff", fontWeight: 700, textAlign: "center" };
  const row = (l, i) => {
    if (l.t === "sec") return h("tr", { key: i }, h("td", { colSpan: 4, style: { ...base, background: "#E4EDFB", fontWeight: 800, color: "#0E2A52", borderBottom: "1.5px solid #1F5FBF" } }, l.label));
    const d = cmpDelta(l.a, l.b);
    const isT = l.t === "total";
    const bg = isT ? "#E4EDFB" : l.groupTotal ? "#F1F4F9" : i % 2 ? "#F8FAFD" : "#fff";
    const wt = isT || l.groupTotal ? 800 : 400;
    const col = isT ? "#0E2A52" : "#000";
    const fs = l.small ? 11.5 : 12.5;
    return h("tr", { key: i, style: { background: bg, borderBottom: "1px solid #E3E9EF" } },
      h("td", { style: { ...base, fontWeight: wt, color: col, fontSize: fs, paddingRight: l.indent ? 22 : 8 } }, l.label),
      h("td", { style: { ...numS, fontWeight: wt, color: col, fontSize: fs } }, fmt(l.a)),
      h("td", { style: { ...numS, fontWeight: wt, color: col, fontSize: fs } }, fmt(l.b)),
      h("td", { style: { ...numS, fontWeight: wt, color: col, fontSize: fs, textAlign: "center", direction: "rtl", whiteSpace: "normal" } },
        h("div", { style: { direction: "ltr" } }, d.same ? "—" : (d.diff > 0 ? "+" : "−") + fmt(Math.abs(d.diff))),
        h("div", { style: { fontSize: 10.5, fontWeight: 600 } }, cmpNoteText(d))));
  };
  const listBox = (title, arr) => arr.length ? h("div", { style: { marginTop: 8 } },
    h("div", { style: { fontWeight: 800, color: "#0E2A52", fontSize: 13 } }, title),
    arr.map((s, i) => h("div", { key: i, style: { fontSize: 12.5, padding: "2px 0" } }, "• " + s))) : null;
  const title = kind === "income" ? "مقارنة قائمة الدخل" : "مقارنة المركز المالي";
  return h("div", null, controls,
    h(StatementCard, { title, subtitle: `${colA}  ◄►  ${colB}`, companyName, wide: true, printId: "print-compare" },
      h("div", { style: { background: "#EEF3FC", border: "1px solid #D3DFF2", borderRadius: 10, padding: "10px 12px", marginBottom: 12 } },
        h("div", { style: { fontWeight: 800, color: "#0E2A52", fontSize: 13.5 } }, "الخلاصة"),
        sum.heads.map((s, i) => h("div", { key: i, style: { fontSize: 13, padding: "2px 0" } }, "• " + s)),
        listBox("أكبر الزيادات", sum.ups),
        listBox("أكبر النقص", sum.downs)),
      notes.map((n, i) => h("div", { key: i, style: { fontSize: 12, color: "#8F2F18", marginBottom: 6 } }, "تنبيه: " + n)),
      h("div", { style: { overflowX: "auto" } },
        h("table", { style: { width: "100%", borderCollapse: "collapse", minWidth: 0, tableLayout: "auto" } },
          h("thead", null, h("tr", null,
            h("th", { style: { ...thS, textAlign: "right" } }, "البند"),
            h("th", { style: thS }, colA),
            h("th", { style: thS }, colB),
            h("th", { style: thS }, "الفرق والتغيّر"))),
          h("tbody", null, lines.map(row)))),
      h("div", { style: { fontSize: 11, color: "#64748B", marginTop: 10 } }, "الفرق = الحالية − المقارنة. الأرقام من نفس حسابات القوائم الأصلية، من غير أي تعديل عليها.")));
}

const STMT_TABS = [{
  key: "home",
  label: "الرئيسية",
  icon: PieChart
}, {
  key: "income_monthly",
  label: "الدخل الشهري",
  icon: ScrollText
}, {
  key: "income_annual",
  label: "الدخل السنوي",
  icon: ScrollText
}, {
  key: "balance",
  label: "المركز المالي",
  icon: Scale
}, {
  key: "compare",
  label: "مقارنة الفترات",
  icon: Compare
}, {
  key: "equity",
  label: "التغير في حقوق الملكية",
  icon: RefreshCw
}, {
  key: "debtors_top",
  label: "أكبر العملاء مديونية",
  icon: Users
}, {
  key: "debtors_compare",
  label: "مقارنة المديونية",
  icon: Compare
}, {
  key: "customers_suppliers",
  label: "كشف العملاء والموردين",
  icon: Ledger
}, {
  key: "expense_review",
  label: "مقارنة المصروفات بالمبيعات",
  icon: MoneyFlag
}, {
  key: "branch_income",
  label: "الدخل حسب الفرع",
  icon: Scale
}, {
  key: "partners",
  label: "أرباح وزكاة الشركاء",
  icon: Users
}, {
  key: "fixed_assets",
  label: "الأصول الثابتة وحركتها",
  icon: Scale
}, {
  key: "profit_dist",
  label: "توزيع الأرباح",
  icon: Users
}];
/* شريط القوائم المضغوط (v7.96): صف واحد من القوائم المنسدلة + زرار تصدير ثابت */
const STMT_FAMILIES = [
  { title: "النتيجة", keys: ["home", "income_monthly", "income_annual", "balance", "equity", "branch_income"] },
  { title: "المقارنات", keys: ["compare", "expense_review", "debtors_compare"] },
  { title: "العملاء والأصول", keys: ["debtors_top", "customers_suppliers", "fixed_assets"] },
  { title: "الشركاء", keys: ["partners", "profit_dist"] }
];
const STMT_SECTIONS = [
  { title: "القوائم الأساسية", keys: ["home", "income_monthly", "income_annual", "balance", "equity"] },
  { title: "المقارنات", keys: ["compare", "debtors_compare", "expense_review"] },
  { title: "العملاء والموردين", keys: ["debtors_top", "customers_suppliers"] },
  { title: "تقارير تفصيلية", keys: ["branch_income", "fixed_assets"] },
  { title: "الشركاء", keys: ["partners", "profit_dist"] }
];
function StmtPicker({ stmtTab, setStmtTab, children }) {
  const h = React.createElement;
  const [openSec, setOpenSec] = useState(null); // عنوان القسم المفتوح، أو "export"
  const byKey = {};
  STMT_TABS.forEach(t => { byKey[t.key] = t; });
  const used = new Set(STMT_SECTIONS.flatMap(sec => sec.keys));
  // أي تبويب مش داخل أقسام (لو اتضاف مستقبلاً) بيظهر في قسم «أخرى» بدل ما يختفي
  const rest = STMT_TABS.filter(t => !used.has(t.key)).map(t => t.key);
  const sections = rest.length ? [...STMT_SECTIONS, { title: "أخرى", keys: rest }] : STMT_SECTIONS;
  const FONT = "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif";
  const cur = sections.find(sec => sec.keys.includes(stmtTab));
  const open = sections.find(sec => sec.title === openSec);
  const panel = { position: "absolute", top: "100%", left: 0, right: 0, zIndex: 3, marginTop: 6, background: "#fff", border: `1px solid ${RULE}`, borderRadius: 18, boxShadow: "0 14px 34px rgba(11,42,91,0.20)", padding: 10 };
  const btn = (on, isOpen) => ({
    flex: "1 1 0", minWidth: 0, boxSizing: "border-box", padding: "4px 3px", minHeight: 44, borderRadius: 14,
    border: `1px solid ${on ? BLUE2 : RULE}`, background: on ? `linear-gradient(155deg, ${BLUE2} 0%, ${BLUE_DEEP} 100%)` : isOpen ? "#E4EDFB" : "#fff", color: on ? "#fff" : INK,
    boxShadow: on ? "0 6px 14px rgba(23,63,134,0.25)" : "0 1px 2px rgba(11,42,91,0.05)",
    cursor: "pointer", fontFamily: FONT, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 1, lineHeight: 1.15
  });
  return h("div", { style: { position: "relative" } },
    openSec && h("div", { onClick: () => setOpenSec(null), style: { position: "fixed", top: 0, left: 0, right: 0, bottom: 0, zIndex: 1, background: "rgba(11,42,91,0.18)" } }),
    h("div", { style: { position: "relative", zIndex: 2, display: "flex", gap: 5, alignItems: "stretch" } },
      h("button", { onClick: () => setOpenSec(openSec === "export" ? null : "export"), style: { ...btn(false, openSec === "export"), flex: "0 0 50px", border: `1px solid ${openSec === "export" ? BLUE2 : GOLD}`, color: GOLD } },
        h("span", { style: { display: "inline-flex", transform: "rotate(180deg)" } }, h(Upload, { size: 15 })), h("span", { style: { fontSize: 9.5, fontWeight: 700 } }, "تصدير")),
      sections.map(sec => {
        const on = cur && cur.title === sec.title;
        const isO = openSec === sec.title;
        return h("button", { key: sec.title, onClick: () => setOpenSec(isO ? null : sec.title), style: { ...btn(on, isO), flex: on ? "1.9 1 0" : "1 1 0" } },
          on && byKey[stmtTab]
            ? [h("span", { key: "a", style: { fontSize: 9, opacity: 0.8, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%" } }, sec.title, " ", isO ? "▴" : "▾"),
               h("span", { key: "b", style: { fontSize: 11, fontWeight: 800, lineHeight: 1.15 } }, byKey[stmtTab].label)]
            : h("span", { style: { fontSize: 10.5, fontWeight: 700 } }, sec.title, " ", isO ? "▴" : "▾"));
      })),
    open && h("div", { style: { ...panel, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 } },
      open.keys.filter(k => byKey[k]).map(k => {
        const t = byKey[k];
        const on = stmtTab === t.key;
        return h("button", { key: t.key, onClick: () => { setStmtTab(t.key); setOpenSec(null); }, style: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 7, width: "100%", padding: "11px 11px 10px", border: `1px solid ${on ? BLUE2 : RULE}`, borderRadius: 14, background: on ? "#E4EDFB" : "#fff", color: INK, fontSize: 12, fontWeight: 800, lineHeight: 1.3, cursor: "pointer", fontFamily: FONT, textAlign: "right", boxShadow: "0 3px 10px rgba(11,42,91,0.05)" } },
          h("span", { style: { width: 30, height: 30, borderRadius: 10, background: on ? BLUE2 : "#E4EDFB", color: on ? "#fff" : BLUE2, display: "flex", alignItems: "center", justifyContent: "center" } }, h(t.icon, { size: 16 })),
          h("span", null, t.label));
      })),
    // الـ ExportBtns بيفضل متركّب دايمًا (display) عشان حالته وخياراته ما تضيعش
    h("div", { style: { ...panel, display: openSec === "export" ? "block" : "none", padding: 10, maxHeight: "70vh", overflowY: "auto" } }, children));
}



// يبني شجرة حسابات من الصفوف التفصيلية (الأوراق) بالاعتماد على سلسلة الأجداد (chain) المحفوظة مع كل صف.
// الصفوف اللي معهاش chain (أو chain فاضية) بتتحط في الجذر مباشرة.
function buildAccountTree(list) {
  const root = {
    code: "__root__",
    name: "",
    depth: 0,
    children: [],
    childMap: new Map(),
    leaves: []
  };
  list.forEach(r => {
    const chain = (r.chain || []).slice().reverse(); // من الأبعد (الجذر) للأقرب
    let node = root;
    chain.forEach((anc, i) => {
      let child = node.childMap.get(anc.code);
      if (!child) {
        child = {
          code: anc.code,
          name: anc.name,
          depth: i + 1,
          children: [],
          childMap: new Map(),
          leaves: []
        };
        node.childMap.set(anc.code, child);
        node.children.push(child);
      }
      node = child;
    });
    node.leaves.push(r);
  });
  const finalize = node => {
    node.children.sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, {
      numeric: true
    }));
    node.leaves.sort((a, b) => String(a.code || "").localeCompare(String(b.code || ""), undefined, {
      numeric: true
    }));
    let debit = 0,
      credit = 0,
      count = 0;
    node.leaves.forEach(r => {
      debit += r.debit || 0;
      credit += r.credit || 0;
      count++;
    });
    node.children.forEach(c => {
      finalize(c);
      debit += c.debitSum;
      credit += c.creditSum;
      count += c.leafCount;
    });
    node.debitSum = debit;
    node.creditSum = credit;
    node.leafCount = count;
  };
  finalize(root);
  return root;
}

// صف واحد لحساب تفصيلي (ورقة) — نفس شكل الصف القديم بس بإزاحة حسب العمق
function AccountLeafRow({
  r,
  i,
  depth,
  editMode,
  applyAll,
  onSetCategory,
  catLabel
}) {
  return /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: "1px solid #E3E9EF",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    className: "acc-code-col",
    style: {
      padding: "5px 8px",
      color: "#64748B",
      fontSize: 10.5,
      whiteSpace: "nowrap"
    }
  }, r.code), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 8px",
      paddingRight: 10 + depth * 18
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      color: "#c2b8a0",
      marginLeft: 6
    }
  }, /*#__PURE__*/React.createElement(LeafDotIcon, {
    size: 9
  })), r.name), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 8px",
      fontSize: 10.5,
      whiteSpace: "nowrap"
    }
  }, editMode ? /*#__PURE__*/React.createElement(Select, {
    value: r.category || "",
    onChange: e => onSetCategory(r, e.target.value, applyAll),
    style: {
      fontSize: 11,
      padding: "3px 6px",
      minWidth: 120
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "\u2014 \u063A\u064A\u0631 \u0645\u0635\u0646\u0651\u0641 \u2014"), CATEGORY_GROUPS.map(g => /*#__PURE__*/React.createElement("optgroup", {
    key: g.group,
    label: g.group
  }, g.options.map(o => /*#__PURE__*/React.createElement("option", {
    key: o.v,
    value: o.v
  }, o.label))))) : /*#__PURE__*/React.createElement("span", {
    style: {
      color: !r.category || r.category === "ignore" ? RED_INK : "#45566B"
    }
  }, catLabel(r.category))), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 8px",
      textAlign: "left",
      direction: "ltr",
      whiteSpace: "nowrap"
    }
  }, r.debit ? fmt(r.debit) : ""), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 8px",
      textAlign: "left",
      direction: "ltr",
      whiteSpace: "nowrap"
    }
  }, r.credit ? fmt(r.credit) : ""));
}

// يعرض عقدة الشجرة (حساب أب) وكل ما تحتها بشكل تكراري — صف مطوي/مفتوح بأيقونة مجلد + إزاحة حسب المستوى
function collectLeafNames(node) {
  let names = node.leaves.map(r => r.name);
  node.children.forEach(c => {
    names = names.concat(collectLeafNames(c));
  });
  return names;
}
function AccountTreeNode({
  node,
  depth,
  collapsed,
  toggle,
  editMode,
  applyAll,
  onSetCategory,
  onSetCategoryBulk,
  catLabel
}) {
  const isOpen = !collapsed.has(node.code);
  const bg = ["#eef1f6", "#f3efe4", "#f8f5ec"][Math.min(depth - 1, 2)] || "#f8f5ec";
  const handleBulkChange = e => {
    const val = e.target.value;
    const names = collectLeafNames(node);
    if (!names.length) return;
    if (!window.confirm(`تصنيف "${node.name}" و${names.length} حساب تحته كـ«${val ? catLabel(val) : "غير مصنّف"}»؟`)) {
      e.target.value = "";
      return;
    }
    onSetCategoryBulk(names, val, true);
  };
  return /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("tr", {
    style: {
      borderBottom: "1px solid #E3E9EF",
      background: bg
    }
  }, /*#__PURE__*/React.createElement("td", {
    className: "acc-code-col",
    style: {
      padding: "6px 8px",
      color: "#64748B",
      fontSize: 10.5,
      whiteSpace: "nowrap",
      cursor: "pointer"
    },
    onClick: () => toggle(node.code)
  }, node.code), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      paddingRight: 6 + (depth - 1) * 18,
      fontWeight: 700,
      color: INK
    },
    colSpan: 2
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      display: "inline-flex",
      alignItems: "center",
      gap: 6,
      cursor: "pointer"
    },
    onClick: () => toggle(node.code)
  }, isOpen ? /*#__PURE__*/React.createElement(ChevronDown, {
    size: 11
  }) : /*#__PURE__*/React.createElement(ChevronRight, {
    size: 11
  }), isOpen ? /*#__PURE__*/React.createElement(FolderOpenIcon, {
    size: 13
  }) : /*#__PURE__*/React.createElement(FolderIcon, {
    size: 13
  }), node.name, /*#__PURE__*/React.createElement(AccCode, {
    code: node.code && node.code !== "__root__" ? node.code : null
  }), /*#__PURE__*/React.createElement("span", {
    style: {
      fontWeight: 400,
      fontSize: 10,
      color: "#64748B"
    }
  }, "(", node.leafCount, " \u062D\u0633\u0627\u0628)")), editMode && onSetCategoryBulk && /*#__PURE__*/React.createElement(Select, {
    defaultValue: "",
    onClick: e => e.stopPropagation(),
    onChange: handleBulkChange,
    style: {
      fontSize: 10.5,
      padding: "2px 5px",
      marginRight: 8,
      minWidth: 150
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "\u0635\u0646\u0651\u0641 \u0643\u0644 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u062A\u062D\u062A \u0647\u0646\u0627\u2026"), CATEGORY_GROUPS.map(g => /*#__PURE__*/React.createElement("optgroup", {
    key: g.group,
    label: g.group
  }, g.options.map(o => /*#__PURE__*/React.createElement("option", {
    key: o.v,
    value: o.v
  }, o.label)))))), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      textAlign: "left",
      direction: "ltr",
      whiteSpace: "nowrap",
      fontWeight: 700,
      color: INK
    }
  }, node.debitSum ? fmt(node.debitSum) : ""), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "6px 8px",
      textAlign: "left",
      direction: "ltr",
      whiteSpace: "nowrap",
      fontWeight: 700,
      color: INK
    }
  }, node.creditSum ? fmt(node.creditSum) : "")), isOpen && node.children.map(c => /*#__PURE__*/React.createElement(AccountTreeNode, {
    key: c.code,
    node: c,
    depth: depth + 1,
    collapsed: collapsed,
    toggle: toggle,
    editMode: editMode,
    applyAll: applyAll,
    onSetCategory: onSetCategory,
    onSetCategoryBulk: onSetCategoryBulk,
    catLabel: catLabel
  })), isOpen && node.leaves.map((r, i) => /*#__PURE__*/React.createElement(AccountLeafRow, {
    key: r.id || r.code,
    r: r,
    i: i,
    depth: depth,
    editMode: editMode,
    applyAll: applyAll,
    onSetCategory: onSetCategory,
    catLabel: catLabel
  })));
}
function TrialBalanceView({
  rows,
  periodLabel,
  companyName,
  onSetCategory,
  onSetCategoryBulk,
  readOnly
}) {
  const [q, setQ] = useState("");
  const [onlyUnclassified, setOnlyUnclassified] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [collapsed, setCollapsed] = useState(() => new Set());
  const toggle = code => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(code)) next.delete(code);else next.add(code);
    return next;
  });
  const catLabel = v => {
    const o = ALL_CATS.find(x => x.v === v);
    return o ? o.label : v || "—";
  };
  const list = (rows || []).filter(r => (r.debit || 0) !== 0 || (r.credit || 0) !== 0).filter(r => !onlyUnclassified || !r.category || r.category === "ignore").filter(r => !q || arIncludes(r.name || "", q) || arIncludes(r.code || "", q)).sort((a, b) => String(a.code || "").localeCompare(String(b.code || ""), undefined, {
    numeric: true
  }));
  const totD = list.reduce((s, r) => s + (r.debit || 0), 0);
  const totC = list.reduce((s, r) => s + (r.credit || 0), 0);
  const diff = totD - totC;
  // الوضع الشجري يظهر بس لو مفيش بحث ولا فلتر «غير المصنّفة» شغال — غير كده نرجع لعرض مسطّح أوضح للنتائج
  const treeMode = !q && !onlyUnclassified;
  const tree = treeMode ? buildAccountTree(list) : null;
  const hasTree = treeMode && tree && tree.children.length > 0;
  return /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 900
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      marginBottom: 12,
      flexWrap: "wrap",
      alignItems: "center"
    },
    className: "no-print"
  }, /*#__PURE__*/React.createElement("input", {
    placeholder: "\u0628\u062D\u062B \u0628\u0627\u0633\u0645 \u0623\u0648 \u0643\u0648\u062F \u0627\u0644\u062D\u0633\u0627\u0628\u2026",
    value: q,
    onChange: e => setQ(e.target.value),
    style: {
      flex: 1,
      minWidth: 150,
      border: `1px solid ${RULE}`,
      borderRadius: 8,
      padding: "9px 12px",
      fontFamily: "inherit",
      fontSize: 13
    }
  }), /*#__PURE__*/React.createElement("label", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 6,
      fontSize: 12.5,
      cursor: "pointer",
      color: INK
    }
  }, /*#__PURE__*/React.createElement("input", {
    type: "checkbox",
    checked: onlyUnclassified,
    onChange: e => setOnlyUnclassified(e.target.checked)
  }), "\u063A\u064A\u0631 \u0627\u0644\u0645\u0635\u0646\u0651\u0641\u0629 \u0641\u0642\u0637"), hasTree && /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 6
    }
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => setCollapsed(new Set()),
    style: {
      border: `1px solid ${RULE}`,
      background: "#fff",
      color: INK,
      borderRadius: 8,
      padding: "7px 10px",
      fontSize: 11.5,
      cursor: "pointer",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  }, "\u062A\u0648\u0633\u064A\u0639 \u0627\u0644\u0643\u0644"), /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      const all = new Set();
      const walk = n => {
        if (n.code !== "__root__") all.add(n.code);
        n.children.forEach(walk);
      };
      walk(tree);
      setCollapsed(all);
    },
    style: {
      border: `1px solid ${RULE}`,
      background: "#fff",
      color: INK,
      borderRadius: 8,
      padding: "7px 10px",
      fontSize: 11.5,
      cursor: "pointer",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  }, "\u0637\u064A \u0627\u0644\u0643\u0644"))), !readOnly && onSetCategory && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 12,
      marginBottom: 12
    },
    className: "no-print"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      flexWrap: "wrap",
      alignItems: "center",
      justifyContent: "space-between"
    }
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => setEditMode(!editMode),
    style: {
      display: "flex",
      alignItems: "center",
      gap: 6,
      background: editMode ? INK : "#fff",
      color: editMode ? CREAM : INK,
      border: `1.5px solid ${INK}`,
      borderRadius: 8,
      padding: "9px 14px",
      fontSize: 13,
      fontWeight: 700,
      cursor: "pointer",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  }, /*#__PURE__*/React.createElement(Pencil, {
    size: 14
  }), " ", editMode ? "إنهاء التعديل" : "تعديل تصنيف الحسابات")), editMode && /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 11,
      color: "#64748B",
      marginTop: 8
    }
  }, "\u063A\u064A\u0651\u0631 \u062A\u0635\u0646\u064A\u0641 \u0623\u064A \u062D\u0633\u0627\u0628 \u0645\u0646 \u0627\u0644\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u0645\u0646\u0633\u062F\u0644\u0629 \u062C\u0646\u0628\u0647 \u2014 \u0628\u064A\u062A\u0637\u0628\u0651\u0642 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627 \u0639\u0644\u0649 \u0643\u0644 \u0634\u0647\u0648\u0631 \u0627\u0644\u0634\u0631\u0643\u0629.")), /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 0,
      background: "#fff",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    id: "print-trial",
    className: "print-area",
    style: {
      background: "#fff",
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "stmt-watermark"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      background: INK,
      color: "#fff",
      textAlign: "center",
      padding: "12px 10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 16.8,
      fontWeight: 700
    }
  }, companyName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13.5,
      marginTop: 2
    }
  }, "\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      opacity: 0.8,
      marginTop: 3
    }
  }, periodLabel, " \xB7 ", list.length, " \u062D\u0633\u0627\u0628 \xB7 \u0646\u0633\u062E\u0629 ", APP_VERSION)), /*#__PURE__*/React.createElement("div", {
    style: {
      overflowX: "auto"
    }
  }, /*#__PURE__*/React.createElement("table", {
    style: {
      width: "100%",
      borderCollapse: "collapse",
      fontSize: 12
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    style: {
      background: BLUE,
      color: "#fff",
      fontSize: 11
    }
  }, /*#__PURE__*/React.createElement("th", {
    className: "acc-code-col",
    style: {
      padding: "6px 8px",
      textAlign: "right",
      whiteSpace: "nowrap"
    }
  }, "\u0627\u0644\u0643\u0648\u062F"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 8px",
      textAlign: "right"
    }
  }, "\u0627\u0633\u0645 \u0627\u0644\u062D\u0633\u0627\u0628"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 8px",
      textAlign: "right",
      whiteSpace: "nowrap"
    }
  }, "\u0627\u0644\u062A\u0635\u0646\u064A\u0641"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 8px",
      textAlign: "left",
      whiteSpace: "nowrap"
    }
  }, "\u0645\u062F\u064A\u0646"), /*#__PURE__*/React.createElement("th", {
    style: {
      padding: "6px 8px",
      textAlign: "left",
      whiteSpace: "nowrap"
    }
  }, "\u062F\u0627\u0626\u0646"))), /*#__PURE__*/React.createElement("tbody", null, hasTree ? tree.children.map(c => /*#__PURE__*/React.createElement(AccountTreeNode, {
    key: c.code,
    node: c,
    depth: 1,
    collapsed: collapsed,
    toggle: toggle,
    editMode: editMode,
    applyAll: true,
    onSetCategory: onSetCategory,
    onSetCategoryBulk: onSetCategoryBulk,
    catLabel: catLabel
  })) : list.map((r, i) => /*#__PURE__*/React.createElement("tr", {
    key: r.id || i,
    style: {
      borderBottom: "1px solid #E3E9EF",
      background: i % 2 ? "#FAFCFE" : "#fff"
    }
  }, /*#__PURE__*/React.createElement("td", {
    className: "acc-code-col",
    style: {
      padding: "5px 8px",
      color: "#64748B",
      fontSize: 10.5,
      whiteSpace: "nowrap"
    }
  }, r.code), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 8px"
    }
  }, r.name), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 8px",
      fontSize: 10.5,
      whiteSpace: "nowrap"
    }
  }, editMode ? /*#__PURE__*/React.createElement(Select, {
    value: r.category || "",
    onChange: e => onSetCategory(r, e.target.value, true),
    style: {
      fontSize: 11,
      padding: "3px 6px",
      minWidth: 120
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "\u2014 \u063A\u064A\u0631 \u0645\u0635\u0646\u0651\u0641 \u2014"), CATEGORY_GROUPS.map(g => /*#__PURE__*/React.createElement("optgroup", {
    key: g.group,
    label: g.group
  }, g.options.map(o => /*#__PURE__*/React.createElement("option", {
    key: o.v,
    value: o.v
  }, o.label))))) : /*#__PURE__*/React.createElement("span", {
    style: {
      color: !r.category || r.category === "ignore" ? RED_INK : "#45566B"
    }
  }, catLabel(r.category))), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 8px",
      textAlign: "left",
      direction: "ltr",
      whiteSpace: "nowrap"
    }
  }, r.debit ? fmt(r.debit) : ""), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "5px 8px",
      textAlign: "left",
      direction: "ltr",
      whiteSpace: "nowrap"
    }
  }, r.credit ? fmt(r.credit) : ""))), /*#__PURE__*/React.createElement("tr", {
    style: {
      background: INK,
      color: "#fff",
      fontWeight: 700
    }
  }, /*#__PURE__*/React.createElement("td", {
    className: "acc-code-col",
    style: {
      padding: "8px"
    }
  }), /*#__PURE__*/React.createElement("td", {
    colSpan: 2,
    style: {
      padding: "8px",
      fontSize: 12.5
    }
  }, "\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A"), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px",
      textAlign: "left",
      direction: "ltr",
      whiteSpace: "nowrap"
    }
  }, fmt(totD)), /*#__PURE__*/React.createElement("td", {
    style: {
      padding: "8px",
      textAlign: "left",
      direction: "ltr",
      whiteSpace: "nowrap"
    }
  }, fmt(totC)))))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: "10px 12px",
      textAlign: "center",
      background: Math.abs(diff) < 1 ? "#EAF1FB" : "#faeceb",
      color: Math.abs(diff) < 1 ? GREEN_INK : RED_INK,
      fontSize: 12.5,
      fontWeight: 700
    }
  }, Math.abs(diff) < 1 ? "✔ الميزان متزن (إجمالي المدين = إجمالي الدائن)" : `⚠ فرق قدره ${fmt(diff)} بين المدين والدائن`))));
}
function forceUpdate() {
  if (!window.confirm("سيتم تحديث التطبيق لأحدث نسخة وإعادة تحميل الصفحة. متابعة؟")) return;
  const reload = () => {
    window.location.href = window.location.pathname + "?v=" + Date.now();
  };
  // لازم نلغي تسجيل الـ Service Worker كمان، مش نمسح الكاش بس —
  // من غير كده الـ SW القديم يفضل قاعد ويقدّم نفس النسخة تاني بعد إعادة التحميل
  const jobs = [];
  try {
    if (window.caches && caches.keys) {
      jobs.push(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("selim-shell-")).map(k => caches.delete(k)))));
    }
  } catch (e) {}
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
      jobs.push(navigator.serviceWorker.getRegistrations().then(regs => Promise.all(regs.filter(r => r.scope === new URL("./", window.location.href).href).map(r => r.unregister()))));
    }
  } catch (e) {}
  if (!jobs.length) return reload();
  Promise.all(jobs).catch(() => {}).then(reload);
}
async function backupAll(companies, setBusy) {
  try {
    if (setBusy) setBusy(true);
    if (!(companies || []).length) throw new Error("لا توجد شركات متاحة للنسخ حاليًا");
    const out = [];
    for (const c of companies || []) {
      const entry = {
        ...c
      };
      // Never replace a failed read with an empty successful backup.
      const ps = await db.collection("companies").doc(c.id).collection("periods").get({
        source: "server"
      });
      const byId = new Map();
      for (const p of c.periods || []) byId.set(p.id || `${p.year}-${p.month}`, p);
      for (const d of ps.docs) {
        const p = {
          ...d.data(),
          id: d.id
        };
        byId.set(p.id, p);
      }
      entry.periods = [...byId.values()];
      const as = await db.collection("companies").doc(c.id).collection("archives").get({
        source: "server"
      });
      entry.archives = [];
      for (const a of as.docs) {
        const aps = await db.collection("companies").doc(c.id).collection("archives").doc(a.id).collection("periods").get({
          source: "server"
        });
        entry.archives.push({
          ...a.data(),
          id: a.id,
          periods: aps.docs.map(d => ({
            ...d.data(),
            id: d.id
          }))
        });
      }
      out.push(entry);
    }
    const totalMonths = out.reduce((s, c) => s + c.periods.length, 0);
    const archivedMonths = out.reduce((s, c) => s + c.archives.reduce((n, a) => n + a.periods.length, 0), 0);
    const payload = {
      app: "Selim Finance",
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      complete: true,
      companies: out
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const d = new Date();
    a.href = url;
    a.download = `نسخة احتياطية - Selim Finance - ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    alert(`تم تجهيز النسخة الاحتياطية وطلب تنزيلها.\n${out.length} شركة · ${totalMonths} شهر نشط · ${archivedMonths} شهر مؤرشف\nتأكد إن الملف وصل للتنزيلات قبل الاعتماد عليه.`);
  } catch (e) {
    alert("لم تكتمل النسخة الاحتياطية، ولم يتم تنزيل ملف ناقص. راجع الاتصال والصلاحيات وأعد المحاولة.\n" + (e.message || String(e)));
  } finally {
    if (setBusy) setBusy(false);
  }
}
function newCompanyDoc(name, user) {
  return {
    name,
    legalName: "",
    ownerUid: user.uid,
    ownerEmail: normEmail(user.email),
    editorEmails: [],
    viewerEmails: [],
    periods: [],
    periodCount: 0,
    opening: {},
    zakat: {
      rows: null,
      hawlStart: "",
      hawlEnd: "",
      adjustments: null,
      rate: 2.5,
      goldKarat: 21
    },
    createdAt: Date.now()
  };
}

// البريد بيتخزن دايمًا بحروف صغيرة عند المشاركة، لكن فايربيز بيرجّع بريد المستخدم
// بنفس الشكل اللي سجّل بيه (ممكن يبقى فيه حروف كبيرة) — فلازم نوحّد الشكل قبل أي مقارنة،
// وإلا الشركة المشتركة متظهرش خالص لصاحب البريد
function normEmail(e) {
  return String(e || "").trim().toLowerCase();
}
// نجرّب الشكل الموحّد والشكل الأصلي معًا عشان المستندات القديمة اللي اتخزن فيها بريد بحروف كبيرة
function emailVariants(e) {
  const raw = String(e || "").trim();
  const low = raw.toLowerCase();
  return raw && raw !== low ? [low, raw] : [low];
}
function getRole(company, user) {
  if (!company || !user) return null;
  if (company.ownerUid === user.uid) return "owner";
  const me = normEmail(user.email);
  if ((company.editorEmails || []).some(e => normEmail(e) === me)) return "editor";
  if ((company.viewerEmails || []).some(e => normEmail(e) === me)) return "viewer";
  return null;
}
function SavePeriodBar({
  year,
  setYear,
  month,
  setMonth,
  openingInv,
  setOpeningInv,
  onSave,
  isNew
}) {
  const years = [];
  const base = new Date().getFullYear();
  for (let y = base - 2; y <= base + 1; y++) years.push(y);
  return /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 16,
      marginBottom: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      marginBottom: 10,
      color: INK,
      fontSize: 13.5
    }
  }, isNew ? "حدد الفترة اللي الميزان ده بيمثلها" : "بيانات الفترة"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 10,
      flexWrap: "wrap",
      alignItems: "flex-end"
    }
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 11.5,
      color: "#45566B"
    }
  }, "\u0627\u0644\u0633\u0646\u0629"), /*#__PURE__*/React.createElement(Select, {
    value: year,
    onChange: e => setYear(parseInt(e.target.value)),
    style: {
      width: 95
    }
  }, years.map(y => /*#__PURE__*/React.createElement("option", {
    key: y,
    value: y
  }, y)))), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 11.5,
      color: "#45566B"
    }
  }, "\u0627\u0644\u0634\u0647\u0631"), /*#__PURE__*/React.createElement(Select, {
    value: month,
    onChange: e => setMonth(parseInt(e.target.value)),
    style: {
      width: 110
    }
  }, MONTH_NAMES.map((m, i) => /*#__PURE__*/React.createElement("option", {
    key: i,
    value: i + 1
  }, m)))), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 11.5,
      color: "#45566B"
    }
  }, "\u0645\u062E\u0632\u0648\u0646 \u0628\u062F\u0627\u064A\u0629 \u0627\u0644\u0633\u0646\u0629"), /*#__PURE__*/React.createElement(NumInput, {
    value: openingInv,
    onChange: e => setOpeningInv(parseFloat(e.target.value) || 0),
    style: {
      width: 130
    }
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 10
    }
  }, /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 10.5,
      color: "#64748B"
    }
  }, "\u0645\u0644\u0627\u062D\u0638\u0629: \u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062F\u062E\u0644 \u062A\u064F\u062D\u0633\u0628 \u0645\u0646 \u0635\u0627\u0641\u064A \u0627\u0644\u062D\u0631\u0643\u0629 (\u062D\u0631\u0643\u0629 \u0627\u0644\u0634\u0647\u0631)\u060C \u0648\u0627\u0644\u0645\u0631\u0643\u0632 \u0627\u0644\u0645\u0627\u0644\u064A \u0645\u0646 \u0631\u0635\u064A\u062F \u0646\u0647\u0627\u064A\u0629 \u0627\u0644\u0645\u062F\u0629\u060C \u0648\u0645\u062E\u0632\u0648\u0646 \u0623\u0648\u0644 \u0627\u0644\u0645\u062F\u0629 \u0645\u0646 \u0627\u0644\u0631\u0635\u064A\u062F \u0627\u0644\u0627\u0641\u062A\u062A\u0627\u062D\u064A \u2014 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627 \u062D\u0633\u0628 \u0627\u0644\u0645\u0639\u0627\u064A\u064A\u0631.")), /*#__PURE__*/React.createElement("div", {
    style: {
      position: "sticky",
      bottom: 10,
      marginTop: 14,
      zIndex: 5
    }
  }, /*#__PURE__*/React.createElement(PrimaryBtn, {
    icon: Check,
    onClick: onSave
  }, isNew ? "✓ حفظ الفترة" : "✓ حفظ التعديلات")));
}

/* ---------------------------------- تنبيه فشل الحفظ ---------------------------------- */
// كان فيه catch(() => {}) على عمليات حفظ حقيقية: لو الحفظ فشل (صلاحية، شبكة، حد الدفعة)
// المستخدم بيشوف واجهة طبيعية ويفتكر إن البيانات اتحفظت. القناة دي بتوصّل الفشل للواجهة.
const saveErrorListeners = new Set();
let lastSaveError = null;
function reportSaveError(what, err) {
  console.error("تعذر الحفظ:", what, err);
  lastSaveError = {
    what,
    message: err && err.message || String(err),
    at: Date.now()
  };
  saveErrorListeners.forEach(fn => {
    try {
      fn(lastSaveError);
    } catch (e) {}
  });
}
function useSaveError() {
  const [e, setE] = useState(null);
  useEffect(() => {
    saveErrorListeners.add(setE);
    return () => {
      saveErrorListeners.delete(setE);
    };
  }, []);
  return [e, () => setE(null)];
}

// Snapshot metadata distinguishes pending session writes from server-confirmed data.
// states: لكل مستمع حالة. الأخطاء نوعان:
//  - حرجة: شركاتك (المالك) أو فترات/أرشيف الشركة المفتوحة، أو فشل حفظ فعلي → أحمر.
//  - ثانوية (شركات مشاركة معك كمحرّر/مشاهد، أو خريطة التصنيف): بتبان كتنبيه أصفر مع الكود،
//    ومبتخليش البانر أحمر، لأن التطبيق نفسه بيتجاهلها ومبتأثرش على بياناتك المحفوظة.
function describeSaveState(states, expected, online, failed) {
  const errs = states.filter(s => s.error);
  const critical = errs.filter(s => !s.secondary);
  const secondary = errs.filter(s => s.secondary);
  const detail = list => list.map(s => `${s.label || "?"}: ${s.code || "error"}`).join(" · ");
  if (failed || critical.length) return {
    kind: "error",
    text: "تعذّر الحفظ أو التحقق · راجع التنبيه وأعد المحاولة",
    detail: critical.length ? detail(critical) : ""
  };
  const ok = states.filter(s => !s.error);
  const okExpected = expected - secondary.length;
  const note = secondary.length ? `تنبيه: تعذّر التحقق من (${detail(secondary)}) · بياناتك المعروضة غير متأثرة` : "";
  if (ok.some(s => s.pending)) return {
    kind: "pending",
    text: "في انتظار المزامنة · التعديلات في الجلسة، ما تقفلش الصفحة",
    detail: note
  };
  if (!online) return {
    kind: "pending",
    text: "الاتصال مقطوع · لا يوجد تأكيد جديد من السيرفر",
    detail: note
  };
  if (ok.length < okExpected || ok.some(s => s.fromCache !== false)) return {
    kind: "pending",
    text: "جاري التحقق من الحفظ والمزامنة مع السيرفر",
    detail: note
  };
  return {
    kind: "synced",
    text: "تم تأكيد البيانات المعروضة من السيرفر",
    detail: note
  };
}
function SaveStatusBanner({
  user,
  activeId
}) {
  const [status, setStatus] = useState({
    kind: 'pending',
    text: 'جاري التحقق من الحفظ والمزامنة مع السيرفر'
  });
  const [saveError] = useSaveError();
  const latestError = useRef(saveError);
  latestError.current = saveError;
  const refreshRef = useRef(() => {});
  useEffect(() => {
    refreshRef.current();
  }, [saveError]);
  useEffect(() => {
    const states = new Map();
    let alive = true;
    const queries = [{
      label: 'شركاتك',
      secondary: false,
      ref: db.collection('companies').where('ownerUid', '==', user.uid)
    }, {
      label: 'مشاركة كمحرر',
      secondary: true,
      ref: db.collection('companies').where('editorEmails', 'array-contains-any', emailVariants(user.email))
    }, {
      label: 'مشاركة كمشاهد',
      secondary: true,
      ref: db.collection('companies').where('viewerEmails', 'array-contains-any', emailVariants(user.email))
    }, {
      label: 'خريطة التصنيف',
      secondary: true,
      ref: db.collection('settings').doc(`classmap_${user.uid}`)
    }];
    if (activeId) {
      queries.push({
        label: 'الفترات',
        secondary: false,
        ref: db.collection('companies').doc(activeId).collection('periods')
      });
      queries.push({
        label: 'الأرشيف',
        secondary: false,
        ref: db.collection('companies').doc(activeId).collection('archives')
      });
    }
    const refresh = () => {
      if (alive) setStatus(describeSaveState([...states.values()], queries.length, navigator.onLine !== false, !!latestError.current));
    };
    refreshRef.current = refresh;
    const unsubs = queries.map((q, i) => q.ref.onSnapshot({
      includeMetadataChanges: true
    }, snap => {
      states.set(i, {
        pending: !!(snap.metadata && snap.metadata.hasPendingWrites),
        fromCache: snap.metadata ? snap.metadata.fromCache : undefined
      });
      refresh();
    }, err => {
      console.warn('مستمع فشل:', q.label, err);
      states.set(i, {
        error: true,
        secondary: q.secondary,
        label: q.label,
        code: err && err.code || 'error'
      });
      refresh();
    }));
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    refresh();
    return () => {
      alive = false;
      unsubs.forEach(fn => fn());
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  }, [user.uid, user.email, activeId]);
  return /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    role: "status",
    "aria-live": "polite",
    "data-save-state": status.kind,
    style: {
      padding: '7px 14px',
      background: status.kind === 'error' ? '#faeceb' : CREAM,
      color: status.kind === 'error' ? RED_INK : '#45566B',
      borderBottom: `1px solid ${RULE}`,
      fontSize: 12,
      lineHeight: 1.8
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 1180,
      margin: '0 auto'
    }
  }, status.text, status.detail ? /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'block',
      fontSize: 11,
      color: status.kind === 'error' ? RED_INK : '#8A5A12',
      direction: 'ltr',
      textAlign: 'right'
    }
  }, status.detail) : null, /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'block',
      fontSize: 10.5,
      opacity: .8
    }
  }, "\u0645\u0633\u0648\u062F\u0629 \u0627\u0644\u0631\u0641\u0639 \u0644\u0627 \u062A\u062A\u0633\u062C\u0651\u0644 \u0625\u0644\u0627 \u0628\u0639\u062F \u0627\u0644\u0636\u063A\u0637 \u0639\u0644\u0649 \u062D\u0641\u0638 \u0627\u0644\u0641\u062A\u0631\u0629. \u062D\u0627\u0644\u0629 \u0627\u0644\u062C\u0644\u0633\u0629 \u0645\u0634 \u0636\u0645\u0627\u0646 \u0644\u062D\u0641\u0638\u0647\u0627 \u0639\u0644\u0649 \u0627\u0644\u062C\u0647\u0627\u0632 \u0628\u0639\u062F \u0625\u063A\u0644\u0627\u0642 \u0627\u0644\u0635\u0641\u062D\u0629.")));
}
function SaveErrorBanner() {
  const [e, clear] = useSaveError();
  if (!e) return null;
  return /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: {
      background: "#faeceb",
      borderBottom: `1px solid ${RULE}`,
      padding: "9px 14px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 1180,
      margin: "0 auto",
      display: "flex",
      alignItems: "center",
      gap: 10,
      flexWrap: "wrap",
      fontSize: 12.5,
      color: RED_INK
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1,
      minWidth: 220,
      lineHeight: 1.7
    }
  }, /*#__PURE__*/React.createElement("b", null, "\u0644\u0645 \u064A\u062A\u0645 \u0627\u0644\u062D\u0641\u0638."), " ", e.what, " \u2014 \u062A\u0639\u062F\u064A\u0644\u0643 \u0627\u0644\u0623\u062E\u064A\u0631 \u0645\u0648\u062C\u0648\u062F \u0639\u0644\u0649 \u0627\u0644\u0634\u0627\u0634\u0629 \u0628\u0633 \u0645\u0634 \u0645\u062A\u0633\u062C\u0651\u0644 \u0639\u0644\u0649 \u0627\u0644\u0633\u064A\u0631\u0641\u0631. \u0631\u0627\u062C\u0639 \u0627\u0644\u0627\u062A\u0635\u0627\u0644 \u0648\u0635\u0644\u0627\u062D\u064A\u062A\u0643 \u0639\u0644\u0649 \u0627\u0644\u0634\u0631\u0643\u0629\u060C \u0648\u0623\u0639\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629.", /*#__PURE__*/React.createElement("span", {
    style: {
      display: "block",
      fontSize: 11,
      opacity: 0.75,
      direction: "ltr",
      textAlign: "left",
      marginTop: 3
    }
  }, e.message)), /*#__PURE__*/React.createElement("button", {
    onClick: clear,
    style: {
      background: "none",
      border: `1px solid ${RED_INK}`,
      color: RED_INK,
      borderRadius: 7,
      padding: "5px 11px",
      fontFamily: "inherit",
      fontSize: 12,
      cursor: "pointer",
      whiteSpace: "nowrap"
    }
  }, "\u0625\u062E\u0641\u0627\u0621")));
}

/* بوابة تفعيل البريد.
 *
 * المشاركة في التطبيق بالبريد الإلكتروني، فلو حد عمل حساب ببريد مش بتاعه
 * يبقى وصل لأي شركة متشاركة مع البريد ده. عشان كده قواعد Firestore بترفض
 * أي قراءة أو كتابة قبل التفعيل (verified() في firestore.rules).
 *
 * لازم نوقف المستخدم هنا بشاشة واضحة بدل ما يدخل التطبيق ويلاقي كل حاجة
 * فاضية أو بتفشل من غير ما يفهم السبب.
 *
 * النقطة الدقيقة: بعد ما المستخدم يضغط رابط التفعيل في بريده، التوكن
 * المحفوظ عنده يفضل شايل email_verified: false لحد ما يتجدّد — فالقواعد
 * هتفضل ترفضه رغم إنه فعّل. عشان كده بننادي getIdToken(true) اللي بيجبر
 * تجديد التوكن فورًا، مش user.reload() بس.
 */
function VerifyEmailGate({
  user,
  children
}) {
  const [checking, setChecking] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [verified, setVerified] = useState(!!(user && user.emailVerified));

  // لو المستخدم فعّل من تبويب تاني، نلقط ده من غير ما يعمل حاجة
  useEffect(() => {
    if (verified || !user) return;
    const t = setInterval(async () => {
      try {
        await user.reload();
        if (user.emailVerified) {
          await user.getIdToken(true);
          setVerified(true);
        }
      } catch (e) {/* الشبكة ممكن تكون فاصلة — المحاولة الجاية تظبط */}
    }, 5000);
    return () => clearInterval(t);
  }, [user, verified]);
  if (!user || verified) return children;
  const send = async () => {
    setBusy(true);
    setErr("");
    try {
      await user.sendEmailVerification();
      setSent(true);
    } catch (e) {
      const code = e && e.code;
      setErr(code === "auth/too-many-requests" ? "اتبعتت رسائل كتير. استنى شوية وجرّب تاني." : code === "auth/unauthorized-continue-uri" || code === "auth/invalid-continue-uri" ? "نطاق التطبيق مش مضاف في Firebase → Authentication → Settings → Authorized domains." : `تعذّر إرسال رسالة التفعيل${code ? " (" + code + ")" : ""}. ${e && e.message || ""}`);
    }
    setBusy(false);
  };
  const recheck = async () => {
    setChecking(true);
    setErr("");
    try {
      await user.reload();
      if (user.emailVerified) {
        // تجديد التوكن إجباري: من غيره القواعد تفضل شايفاه غير مفعّل
        await user.getIdToken(true);
        setVerified(true);
      } else {
        setErr("البريد لسه مش مفعّل. افتح الرسالة واضغط رابط التفعيل، وبعدين اضغط الزر ده تاني.");
      }
    } catch (e) {
      setErr(e && e.message || "تعذّر التحقق، جرّب تاني.");
    }
    setChecking(false);
  };
  return /*#__PURE__*/React.createElement("div", {
    dir: "rtl",
    style: {
      minHeight: "100vh",
      background: CREAM,
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: 20
    }
  }, /*#__PURE__*/React.createElement("style", null, `:root{--selim-logo:url("${LOGO_URI}");}`, FONTS), /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff",
      border: `1px solid ${RULE}`,
      borderRadius: 14,
      padding: 26,
      maxWidth: 460,
      width: "100%",
      boxShadow: "0 8px 24px rgba(12,60,107,0.10)"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 20.8,
      fontWeight: 700,
      color: INK,
      marginBottom: 6
    }
  }, "\u0641\u0639\u0651\u0644 \u0628\u0631\u064A\u062F\u0643 \u0627\u0644\u0623\u0648\u0644"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 13.5,
      color: "#45566B",
      lineHeight: 1.95,
      marginBottom: 16
    }
  }, "\u0628\u0639\u062A\u0646\u0627 \u0631\u0633\u0627\u0644\u0629 \u062A\u0641\u0639\u064A\u0644 \u0639\u0644\u0649 ", /*#__PURE__*/React.createElement("span", {
    dir: "ltr",
    style: {
      display: "inline-block",
      fontWeight: 700,
      color: INK,
      unicodeBidi: "isolate"
    }
  }, user.email), ". \u0627\u0641\u062A\u062D\u0647\u0627 \u0648\u0627\u0636\u063A\u0637 \u0639\u0644\u0649 \u0631\u0627\u0628\u0637 \u0627\u0644\u062A\u0641\u0639\u064A\u0644\u060C \u0648\u0628\u0639\u062F\u064A\u0646 \u0627\u0631\u062C\u0639 \u0647\u0646\u0627 \u0648\u0627\u0636\u063A\u0637 \xAB\u0641\u0639\u0651\u0644\u062A \u0628\u0631\u064A\u062F\u064A\xBB."), /*#__PURE__*/React.createElement("div", {
    style: {
      background: BLUE_SOFT,
      borderRadius: 9,
      padding: "11px 13px",
      fontSize: 12,
      color: "#2F3E4F",
      lineHeight: 1.85,
      marginBottom: 18
    }
  }, /*#__PURE__*/React.createElement("b", null, "\u0644\u064A\u0647\u061F"), " \u0645\u0634\u0627\u0631\u0643\u0629 \u0627\u0644\u0634\u0631\u0643\u0627\u062A \u0641\u064A \u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0628\u062A\u062A\u0645 \u0628\u0627\u0644\u0628\u0631\u064A\u062F \u0627\u0644\u0625\u0644\u0643\u062A\u0631\u0648\u0646\u064A. \u0645\u0646 \u063A\u064A\u0631 \u062A\u0641\u0639\u064A\u0644\u060C \u0623\u064A \u062D\u062F \u064A\u0642\u062F\u0631 \u064A\u0639\u0645\u0644 \u062D\u0633\u0627\u0628 \u0628\u0628\u0631\u064A\u062F \u0645\u0634 \u0628\u062A\u0627\u0639\u0647 \u0648\u064A\u0648\u0635\u0644 \u0644\u0628\u064A\u0627\u0646\u0627\u062A \u0634\u0631\u0643\u0629 \u0645\u062A\u0634\u0627\u0631\u0643\u0629 \u0645\u0639 \u0627\u0644\u0628\u0631\u064A\u062F \u062F\u0647."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 9,
      flexWrap: "wrap",
      marginBottom: 12
    }
  }, /*#__PURE__*/React.createElement(PrimaryBtn, {
    onClick: recheck,
    disabled: checking,
    style: {
      flex: 1,
      justifyContent: "center",
      minWidth: 140
    }
  }, checking ? "جارِ التحقق…" : "فعّلت بريدي"), sent ? /*#__PURE__*/React.createElement("span", {
    style: {
      color: GREEN_INK,
      fontWeight: 700,
      fontSize: 12.5,
      alignSelf: "center"
    }
  }, "\u2714 \u0627\u062A\u0628\u0639\u062A\u062A \u2014 \u0627\u0641\u062D\u0635 \u0628\u0631\u064A\u062F\u0643") : /*#__PURE__*/React.createElement(GhostBtn, {
    onClick: send,
    disabled: busy
  }, busy ? "جارِ الإرسال…" : "ابعت الرسالة تاني")), err && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#faeceb",
      color: RED_INK,
      borderRadius: 8,
      padding: "9px 11px",
      fontSize: 12,
      lineHeight: 1.7,
      marginBottom: 12
    }
  }, err), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11.5,
      color: "#64748B",
      lineHeight: 1.8
    }
  }, "\u0645\u0634 \u0644\u0627\u0642\u064A \u0627\u0644\u0631\u0633\u0627\u0644\u0629\u061F \u0628\u0635\u0651 \u0641\u064A \u0627\u0644\u0628\u0631\u064A\u062F \u063A\u064A\u0631 \u0627\u0644\u0645\u0631\u063A\u0648\u0628 (Spam).", /*#__PURE__*/React.createElement("button", {
    onClick: () => auth.signOut(),
    style: {
      background: "none",
      border: "none",
      color: BLUE,
      fontSize: 11.5,
      cursor: "pointer",
      fontFamily: "inherit",
      textDecoration: "underline",
      padding: 0,
      marginRight: 8
    }
  }, "\u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062E\u0631\u0648\u062C"))));
}
function MainApp({
  user,
  biometric
}) {
  const [companies, setCompanies] = useState([]);
  const [loadingCompanies, setLoadingCompanies] = useState(true);
  const [activeId, setActiveId] = useState(null);
  const [screen, setScreen] = useState("companies");
  const [step, setStep] = useState("upload");
  const [monthTab, setMonthTab] = useState("rep");
  const [stmtTab, setStmtTab] = useState("home");
  const [cmpInit, setCmpInit] = useState({ kind: "income", basis: "month", n: 0 });
  const topDebtorsN = 10; // ثابت لكل الشركات دايمًا
  const [compareAId, setCompareAId] = useState("");
  const [compareBId, setCompareBId] = useState("");
  const [file, setFile] = useState(null);
  const [parsedTree, setParsedTree] = useState(null);
  const [mode, setMode] = useState(null);
  const [mapping, setMapping] = useState(null);
  const [rawRowsFlat, setRawRowsFlat] = useState(null);
  const [treeMap, setTreeMap] = useState(null);
  const [draftParsed, setDraftParsed] = useState(null); // {leaves, parents, nameByCode}
  const [draftClassMap, setDraftClassMap] = useState({}); // parentCode -> category
  const [draftRows, setDraftRows] = useState(null); // flat mode fallback
  const [draftIsNew, setDraftIsNew] = useState(true);
  const [draftPeriodId, setDraftPeriodId] = useState(null);
  const [draftYear, setDraftYear] = useState(new Date().getFullYear());
  const [draftMonth, setDraftMonth] = useState(new Date().getMonth() + 1);
  const [draftOpeningInv, setDraftOpeningInv] = useState(0);
  const [draftCumulative, setDraftCumulative] = useState(true);

  const [draftInfo, setDraftInfo] = useState(null); // مسودة محفوظة على الجهاز: {at, year, month}
  const draftOriginRef = useRef(null); // بصمة المسودة الأصلية — القرار بيتسجل عليها
  const DRAFT_DEC_KEY = "selim_draft_decision";
  const applyDraftBundle = b => {
    setDraftParsed(b.parsed || null);
    setDraftClassMap(b.classMap || {});
    setDraftRows(b.rows || null);
    setDraftPeriodId(b.periodId || null);
    setDraftIsNew(b.isNew !== false);
    if (b.year) setDraftYear(b.year);
    if (b.month) setDraftMonth(b.month);
    setDraftOpeningInv(b.openingInv || 0);
    setDraftCumulative(b.cumulative !== false);
  };
  const fmtDraftAt = ts => {
    try { return new Date(ts).toLocaleDateString("ar-EG", { day: "numeric", month: "long", year: "numeric" }); } catch (e) { return ""; }
  };
  const restoreSavedDraft = async () => {
    try {
      const raw = await selimIdbGet("selim_draft");
      if (!raw) { setDraftInfo(null); return; }
      const b = JSON.parse(raw);
      draftOriginRef.current = b.at || Date.now();
      applyDraftBundle(b);
      setDraftInfo(null);
      setStep("upload");
    } catch (e) {}
  };
  const deleteSavedDraft = async () => {
    if (!window.confirm("نمسح المسودة المحفوظة على الجهاز؟ اللي اتحفظ على السيرفر مش بيتأثر خالص.")) return;
    try { await selimIdbDel("selim_draft"); await selimIdbDel(DRAFT_DEC_KEY); } catch (e) {}
    draftOriginRef.current = null;
    setDraftInfo(null);
  };
  const draftBar = () => !draftInfo ? null : React.createElement("div", { className: "selim-draftbar no-print" },
    React.createElement("div", { className: "selim-draftbar-t" }, "فيه مسودة شغل محفوظة على الجهاز" + (draftInfo.at ? " من " + fmtDraftAt(draftInfo.at) : "")),
    React.createElement("div", { className: "selim-draftbar-s" }, (draftInfo.month && draftInfo.year ? "شهر " + draftInfo.month + "/" + draftInfo.year + " — " : "") + "لسه ما اتسجلتش على السيرفر."),
    React.createElement("div", { className: "selim-draftbar-b" },
      React.createElement("button", { type: "button", className: "prim", onClick: restoreSavedDraft }, "استرجاع المسودة"),
      React.createElement("button", { type: "button", className: "ghost", onClick: deleteSavedDraft }, "مسحها")));

  // 8.13: خزّن المسودة على الجهاز أول ما يحصل فيها شغل، وارجّعها لو التطبيق اتقفل
  useEffect(() => {
    const hasWork = !!(draftParsed || (draftRows && draftRows.length));
    if (!hasWork) return;
    const bundle = JSON.stringify({
      parsed: draftParsed, classMap: draftClassMap, rows: draftRows, periodId: draftPeriodId,
      isNew: draftIsNew, year: draftYear, month: draftMonth,
      openingInv: draftOpeningInv, cumulative: draftCumulative,
      at: draftOriginRef.current || (draftOriginRef.current = Date.now()), updatedAt: Date.now()
    });
    const t = setTimeout(() => { try { selimIdbPut("selim_draft", bundle).catch(() => {}); } catch (e) {} }, 800);
    // 8.14: نفس الحفظ بيتنادى فورًا لما التطبيق يروح للخلفية أو يتقفل
    try {
      window.__selimFlushDraft814 = function () {
        try { return selimIdbPut("selim_draft", bundle).catch(function () {}); } catch (e) {}
      };
    } catch (e) {}
    return () => clearTimeout(t);
  }, [draftParsed, draftClassMap, draftRows, draftPeriodId, draftIsNew, draftYear, draftMonth, draftOpeningInv, draftCumulative]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await selimIdbGet("selim_draft");
        if (cancelled || !raw) return;
        const b = JSON.parse(raw);
        if (!b || (!b.parsed && !(b.rows && b.rows.length))) return;
        if (draftParsed) return;
        const stamp = b.at || 0;
        setDraftInfo({ at: stamp, year: b.year || null, month: b.month || null });
        // 9.0.2: القرار بيتسجل للمسودة نفسها، فالسؤال مبيتكررش لنفس المسودة بعد أول مرة
        let dec = null;
        try { const d = await selimIdbGet(DRAFT_DEC_KEY); dec = d ? JSON.parse(d) : null; } catch (e) {}
        if (dec && dec.at === stamp) return;
        const ok = window.confirm("لقينا مسودة شغل محفوظة على الجهاز (لسه ما اتسجلتش على السيرفر). تحب نرجّعها؟");
        try { await selimIdbPut(DRAFT_DEC_KEY, JSON.stringify({ at: stamp, action: ok ? "restored" : "dismissed", when: Date.now() })); } catch (e) {}
        if (!ok) return;
        draftOriginRef.current = stamp || Date.now();
        applyDraftBundle(b);
      } catch (e) {}
    })();
    return () => { cancelled = true; };
  }, []);

  // خريطة التصنيف المحفوظة عالميًا (مشتركة لكل الشركات) — code:XXX / name:YYY -> category
  const [savedClass, setSavedClass] = useState({});
  useEffect(() => {
    const ref = db.collection("settings").doc(`classmap_${user.uid}`);
    const unsub = ref.onSnapshot(snap => {
      if (snap.exists) setSavedClass(snap.data().map || {});
    }, () => {});
    return unsub;
  }, [user.uid]);
  const persistClassifications = (classMap, parsed) => {
    // خزّن تصنيف الحسابات "الأب" بس في الذاكرة العالمية — مش الحسابات التفصيلية (الأوراق).
    // لو خزّنّا تصنيف ورقة (حساب تفصيلي)، هيتفتكر باسمه لكل شركات المستخدم، وهيفضل ثابت حتى
    // لو غيّرت تصنيف أبوه بعد كده (لأنه هيبقى "مصنّف مباشرة" وياخد أولوية على أي أب). كمان حساب
    // بنفس الاسم في شركة تانية (زي "صافي المشتريات") ممكن يسرّب تصنيفه لشركة غير اللي هو فيها.
    const leafCodes = new Set((parsed.parents || []).filter(p => p.isLeafItem).map(p => p.code));
    const add = {};
    Object.entries(classMap).forEach(([code, cat]) => {
      if (!cat || leafCodes.has(code)) return;
      add[`code:${code}`] = cat;
      const nm = parsed.nameByCode[code];
      if (nm) add[`name:${nm}`] = cat;
    });
    const merged = {
      ...savedClass,
      ...add
    };
    db.collection("settings").doc(`classmap_${user.uid}`).set({
      map: merged
    }, {
      merge: true
    }).catch(e => reportSaveError("حفظ خريطة التصنيف", e));
  };
  const [activePeriodId, setActivePeriodId] = useState(null);
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear());

  /* 10.7: التحديث التلقائي بياخد لقطة من مكان المستخدم قبل ما يعيد التحميل،
     ويرجّعه بعد التحديث — نفس القائمة المفتوحة ونفس الشركة والشهر. */
  useEffect(() => {
    try {
      window.__selimSnapshotUI = () => ({
        screen,
        activeId,
        step,
        stmtTab,
        activePeriodId,
        selectedYear
      });
      window.__selimApplyUI = s2 => {
        if (!s2) return;
        try { if (s2.activeId) setActiveId(s2.activeId); } catch (e) {}
        try { if (s2.screen) setScreen(s2.screen); } catch (e) {}
        try { if (s2.step) setStep(s2.step); } catch (e) {}
        try { if (s2.stmtTab) setStmtTab(s2.stmtTab); } catch (e) {}
        try { if (s2.activePeriodId) setActivePeriodId(s2.activePeriodId); } catch (e) {}
        try { if (s2.selectedYear) setSelectedYear(s2.selectedYear); } catch (e) {}
      };
    } catch (e) {}
  }, [screen, activeId, step, stmtTab, activePeriodId, selectedYear]);

  // استرجاع آخر مكان كان فيه المستخدم عند فتح التطبيق تاني (بدل الرجوع لقائمة الشركات دايمًا)
  const [navReady, setNavReady] = useState(false);
  useEffect(() => {
    if (!user || !user.uid) return;
    try {
      const saved = JSON.parse(localStorage.getItem(`selim_nav_${user.uid}`) || "null");
      if (saved) {
        if (saved.activeId) setActiveId(saved.activeId);
        if (saved.screen) setScreen(saved.screen);
        if (saved.step) setStep(saved.step);
        if (saved.stmtTab) setStmtTab(saved.stmtTab);
        if (saved.activePeriodId) setActivePeriodId(saved.activePeriodId);
        if (saved.selectedYear) setSelectedYear(saved.selectedYear);
      }
    } catch (e) {}
    setNavReady(true);
  }, [user.uid]);
  useEffect(() => {
    if (!user || !user.uid || !navReady) return;
    try {
      localStorage.setItem(`selim_nav_${user.uid}`, JSON.stringify({
        activeId,
        screen,
        step,
        stmtTab,
        activePeriodId,
        selectedYear
      }));
    } catch (e) {}
  }, [user.uid, navReady, activeId, screen, step, stmtTab, activePeriodId, selectedYear]);
  useEffect(() => {
    const merged = {};
    let received = 0;
    const finishInit = () => {
      received++;
      if (received >= 3) setLoadingCompanies(false);
    };
    const apply = snap => {
      snap.docChanges().forEach(change => {
        if (change.type === "removed") delete merged[change.doc.id];else merged[change.doc.id] = {
          id: change.doc.id,
          ...change.doc.data()
        };
      });
      setCompanies(Object.values(merged).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)));
    };
    const mails = emailVariants(user.email);
    const unsub1 = db.collection("companies").where("ownerUid", "==", user.uid).onSnapshot(s => {
      apply(s);
      finishInit();
    }, () => finishInit());
    const unsub2 = db.collection("companies").where("editorEmails", "array-contains-any", mails).onSnapshot(s => {
      apply(s);
      finishInit();
    }, () => finishInit());
    const unsub3 = db.collection("companies").where("viewerEmails", "array-contains-any", mails).onSnapshot(s => {
      apply(s);
      finishInit();
    }, () => finishInit());
    return () => {
      unsub1();
      unsub2();
      unsub3();
    };
  }, [user.uid, user.email]);
  const canWriteRef = useRef(false);
  const active = companies.find(c => c.id === activeId) || null;
  const role = getRole(active, user);
  const readOnly = role === "viewer";
  const isOwner = role === "owner";
  canWriteRef.current = role === "owner" || role === "editor";

  // ===== الفترات مخزّنة كمستندات مستقلة داخل companies/{id}/periods =====
  const [periodState, setPeriodState] = useState({ companyId: null, docs: [] });
  const periodDocs = periodState.companyId === activeId ? periodState.docs : [];
  const pendingOpenCompanyRef = useRef(null);
  const finalizeBusyRef = useRef(false);
  const [migrating, setMigrating] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const lastCountRef = useRef(null);
  const lastSummaryRef = useRef(null);
  useEffect(() => {
    if (!activeId) {
      setPeriodState({ companyId: null, docs: [] });
      return;
    }
    let cancelled = false;
    lastCountRef.current = null;
    const unsub = db.collection("companies").doc(activeId).collection("periods").onSnapshot(snap => {
      const list = snap.docs.map(d => ({
        ...d.data(),
        id: d.id
      }));
      if (cancelled) return;
      setPeriodState({ companyId: activeId, docs: list });
      if (pendingOpenCompanyRef.current === activeId) {
        pendingOpenCompanyRef.current = null;
        const latest = [...list].sort((a, b) => a.year - b.year || a.month - b.month).pop();
        setActivePeriodId(latest ? latest.id : null);
        if (latest) setSelectedYear(latest.year);
      }
      // ملخّص خفيف على مستند الشركة لعرضه في قائمة الشركات.
      // المشاهد ملوش صلاحية كتابة، فمنحاولش أصلاً — كانت بتفشل كل مرة والخطأ متبلوع
      if (canWriteRef.current) {
        /* 10.0: ملخّص الشركة — عدد الفترات وآخر شهر وصافي ربحه، عشان الرئيسية تعرضه */
        const latest = [...list].sort((a, b) => a.year - b.year || a.month - b.month).pop();
        let lastNet = null;
        if (latest && latest.rows) {
          try {
            lastNet = Math.round(computeFigures(latest.rows, latest.openingInventory || 0, active && active.cogsMethod).netProfit || 0);
          } catch (e) { lastNet = null; }
        }
        const sig = list.length + "|" + (latest ? latest.year + "-" + latest.month : "") + "|" + lastNet;
        if (lastSummaryRef.current !== sig) {
          lastSummaryRef.current = sig;
          lastCountRef.current = list.length;
          db.collection("companies").doc(activeId).update({
            periodCount: list.length,
            lastYear: latest ? latest.year : null,
            lastMonth: latest ? latest.month : null,
            lastNet: lastNet
          }).catch(() => {});
        }
      }
    }, e => {
      if (!cancelled) {
        setPeriodState({ companyId: activeId, docs: [] });
        reportSaveError("تحميل الفترات", e);
      }
    });
    return () => { cancelled = true; unsub(); };
  }, [activeId]);

  // ترحيل تلقائي: لو الشركة لسه فيها periods قديمة داخل المستند، انقلها لمستندات مستقلة
  useEffect(() => {
    if (!active || !activeId || readOnly || migrating) return;
    const legacy = active.periods;
    if (!Array.isArray(legacy) || legacy.length === 0) return;
    setMigrating(true);
    (async () => {
      try {
        const col = db.collection("companies").doc(activeId).collection("periods");
        // اكتب على دفعات (الحد 500 عملية للدفعة)
        for (let i = 0; i < legacy.length; i += 100) {
          const batch = db.batch();
          legacy.slice(i, i + 100).forEach(p => {
            const pid = p.id || uid();
            batch.set(col.doc(pid), {
              ...p,
              id: pid
            });
          });
          await batch.commit();
        }
        await db.collection("companies").doc(activeId).update({
          periods: []
        });
        console.log("تم ترحيل الفترات إلى مستندات مستقلة:", legacy.length);
      } catch (e) {
        console.error("فشل ترحيل الفترات:", e);
        alert("تعذّر ترحيل البيانات للبنية الجديدة: " + e.message);
      }
      setMigrating(false);
    })();
    // eslint-disable-next-line
  }, [active && active.id, active && (active.periods || []).length]);
  const periods = periodDocs;
  // لازم يكون useMemo: كان بيتعمل مصفوفة جديدة في كل رندر، فكل الـ useMemo اللي معتمدة عليه
  // (أرقام الفترة/السنة/المركز المالي) كانت بتتحسب من أول وجديد كل مرة — أتقل حاجة في التطبيق
  const sortedPeriods = useMemo(() => [...periods].sort((a, b) => a.year - b.year || a.month - b.month), [periods]);
  const activePeriod = sortedPeriods.find(p => p.id === activePeriodId) || sortedPeriods[sortedPeriods.length - 1] || null;
  const availableYears = Array.from(new Set(sortedPeriods.map(p => p.year))).sort();
  const periodKeyOf = id => {
    const p = sortedPeriods.find(x => x.id === id);
    return p ? {
      year: p.year,
      month: p.month
    } : null;
  };
  const compareKeyA = periodKeyOf(compareAId);
  const compareKeyB = periodKeyOf(compareBId);

  // ===== تعديل تصنيف حساب من داخل القوائم =====
  const GROUP_TO_CAT = {
    treasury: "asset_current",
    custody: "asset_current",
    banks: "asset_current",
    receivables: "asset_current",
    supplierPrepaid: "asset_current",
    inventory: "asset_current",
    advances: "asset_current",
    deposits: "asset_current",
    other_debtors: "asset_current",
    cash: "asset_current",
    debtors: "asset_current",
    noncurrent: "asset_noncurrent",
    creditors: "liability_current",
    customerPrepaidLiab: "liability_current",
    other_creditors: "liability_current",
    equity: "equity",
    equity_capital: "equity",
    equity_partners: "equity",
    equity_retained: "equity",
    ignore: "ignore"
  };
  const subtypeFor = (r, group) => {
    // نحافظ على تصنيف عميل/مورد الطبيعي حتى لو المستخدم نقل الحساب يدويًا لمجموعة تانية —
    // غير كده الحساب بيختفي من إجمالي «ذمم العملاء المدينة» أو «موردون» ويظهر كسطر منفصل وحده
    const debitNature = (r.debit || 0) >= (r.credit || 0);
    if (r.isCustomer) return debitNature ? "customer_debt" : "customer_prepaid";
    if (r.isSupplier) return debitNature ? "supplier_prepaid" : "supplier_debt";
    return null;
  };
  const reclassifyAccount = async (account, group, applyAll = true) => {
    if (readOnly || !activeId) return;
    // المطابقة بمفتاح الحساب (الكود) مش بالاسم: كان أي حساب تاني بنفس الاسم
    // في أي فرع بيتنقل معاه من غير ما المستخدم يدري
    const acc = typeof account === "string" ? {
      name: account
    } : account;
    const key = acctKey(acc);
    const label = acc.name + (acc.code ? ` (${acc.code})` : "");
    const cat = GROUP_TO_CAT[group];
    const affected = applyAll ? periods.filter(p => (p.rows || []).some(r => acctKey(r) === key)) : activePeriod ? [activePeriod] : [];
    if (!affected.length) {
      alert("لم يتم العثور على الحساب في الفترات المحفوظة.");
      return;
    }
    if (!window.confirm(`نقل حساب «${label}» في ${affected.length} ${affected.length === 1 ? "فترة" : "فترات"}؟`)) return;
    try {
      const col = db.collection("companies").doc(activeId).collection("periods");
      for (let i = 0; i < affected.length; i += 50) {
        const batch = db.batch();
        affected.slice(i, i + 50).forEach(p => {
          const rows2 = p.rows.map(r => acctKey(r) === key ? {
            ...r,
            category: cat,
            bsGroup: group === "ignore" ? null : group,
            subtype: subtypeFor(r, group)
          } : r);
          batch.update(col.doc(p.id), {
            rows: rows2
          });
        });
        await batch.commit();
      }
      // التفضيل بيتحفظ بالكود لو موجود عشان يتطبّق على الحساب ده بالذات
      // في أي رفع جديد، مش على أي حساب بنفس الاسم
      const mapKey = acc.code ? `code:${acc.code}` : `name:${acc.name}`;
      const bsKey = acc.code ? `bsgroup:code:${acc.code}` : `bsgroup:${acc.name}`;
      if (applyAll) db.collection("settings").doc(`classmap_${user.uid}`).set({
        map: {
          ...savedClass,
          [mapKey]: cat,
          [bsKey]: group
        }
      }, {
        merge: true
      }).catch(e => reportSaveError("حفظ تصنيف الحساب", e));
      alert("تم تعديل تصنيف الحساب.");
    } catch (e) {
      alert("تعذّر التعديل: " + e.message);
    }
  };

  // تغيير تصنيف حساب من شاشة الميزان
  const setAccountCategory = async (row, newCat, applyAll) => {
    if (readOnly || !activeId) return;
    try {
      const col = db.collection("companies").doc(activeId).collection("periods");
      const key = acctKey(row);
      const targets = applyAll ? periods.filter(p => (p.rows || []).some(r => acctKey(r) === key)) : activePeriod ? [activePeriod] : [];
      for (let i = 0; i < targets.length; i += 50) {
        const batch = db.batch();
        targets.slice(i, i + 50).forEach(p => {
          const rows2 = p.rows.map(r => {
            const match = applyAll ? acctKey(r) === key : r.id === row.id;
            return match ? {
              ...r,
              category: newCat || null,
              bsGroup: null,
              subtype: newCat === "asset_current" || newCat === "liability_current" ? subtypeFor(r, null) : null
            } : r;
          });
          batch.update(col.doc(p.id), {
            rows: rows2
          });
        });
        await batch.commit();
      }
      if (applyAll) {
        db.collection("settings").doc(`classmap_${user.uid}`).set({
          map: {
            ...savedClass,
            [row.code ? `code:${row.code}` : `name:${row.name}`]: newCat || ""
          }
        }, {
          merge: true
        }).catch(() => {});
      }
    } catch (e) {
      alert("تعذّر حفظ التصنيف: " + e.message);
    }
  };
  // تصنيف مجموعة حسابات دفعة واحدة (زر «صنّف كل الحسابات تحت هنا» في شاشة التصنيف الشجرية)
  const setCategoryBulk = async (names, newCat, applyAll) => {
    if (readOnly || !activeId || !names || !names.length) return;
    try {
      const nameSet = new Set(names);
      const col = db.collection("companies").doc(activeId).collection("periods");
      const targets = applyAll ? periods.filter(p => (p.rows || []).some(r => nameSet.has(r.name))) : activePeriod ? [activePeriod] : [];
      for (let i = 0; i < targets.length; i += 50) {
        const batch = db.batch();
        targets.slice(i, i + 50).forEach(p => {
          const rows2 = p.rows.map(r => nameSet.has(r.name) ? {
            ...r,
            category: newCat || null,
            bsGroup: null,
            subtype: newCat === "asset_current" || newCat === "liability_current" ? subtypeFor(r, null) : null
          } : r);
          batch.update(col.doc(p.id), {
            rows: rows2
          });
        });
        await batch.commit();
      }
      if (applyAll) {
        const updates = {};
        names.forEach(n => {
          updates[`name:${n}`] = newCat || "";
        });
        db.collection("settings").doc(`classmap_${user.uid}`).set({
          map: {
            ...savedClass,
            ...updates
          }
        }, {
          merge: true
        }).catch(e => reportSaveError("حفظ خريطة التصنيف", e));
      }
    } catch (e) {
      alert("تعذّر حفظ التصنيف: " + e.message);
    }
  };

  // رجوع ذكي: يرجّع خطوة للخلف حسب المكان الحالي
  const goBack = () => {
    if (step === "home") {
      setScreen("companies");
      return;
    }
    if (step === "library" || step === "month") {
      setStep("home");
      return;
    }
    if (step === "statements") {
      if (stmtTab !== "home") {
        setStmtTab("home");
        return;
      }
      setScreen("companies");
      return;
    }
    if (step === "classify") {
      setStep("upload");
      return;
    }
    if (step === "zakat" || step === "upload") {
      if (sortedPeriods.length) {
        setStep("statements");
        return;
      }
      setScreen("companies");
      return;
    }
    setScreen("companies");
  };
  const patchCompany = patch => {
    if (!activeId || readOnly) return;
    db.collection("companies").doc(activeId).update(patch).catch(e => reportSaveError("حفظ إعدادات الشركة", e));
  };
  const patchZakat = patch => {
    if (!activeId || readOnly) return;
    const upd = {};
    Object.keys(patch).forEach(k => {
      upd[`zakat.${k}`] = patch[k];
    });
    db.collection("companies").doc(activeId).update(upd).catch(e => reportSaveError("حفظ بيانات الزكاة", e));
  };
  const savePeriod = async periodObj => {
    if (!activeId || !canWriteRef.current) throw new Error("لا توجد صلاحية لحفظ الفترة");
    const pid = periodObj.id || uid();
    await db.collection("companies").doc(activeId).collection("periods").doc(pid).set({
      ...periodObj,
      id: pid
    });
  };
  const savePeriodsBatch = async list => {
    if (!activeId || readOnly) return;
    const col = db.collection("companies").doc(activeId).collection("periods");
    for (let i = 0; i < list.length; i += 100) {
      const batch = db.batch();
      list.slice(i, i + 100).forEach(p => {
        const pid = p.id || uid();
        batch.set(col.doc(pid), {
          ...p,
          id: pid
        });
      });
      await batch.commit();
    }
  };
  const deletePeriod = id => {
    if (!isOwner) return;
    db.collection("companies").doc(activeId).collection("periods").doc(id).delete().catch(e => reportSaveError("حذف الفترة", e));
    if (activePeriodId === id) setActivePeriodId(null);
  };

  // ===== أرشفة السنوات (مستندات مستقلة كذلك) =====
  const [archiveState, setArchiveState] = useState({ companyId: null, docs: [] });
  const archives = archiveState.companyId === activeId ? archiveState.docs : [];
  useEffect(() => {
    if (!activeId) {
      setArchiveState({ companyId: null, docs: [] });
      return;
    }
    let cancelled = false;
    const unsub = db.collection("companies").doc(activeId).collection("archives").onSnapshot(snap => {
      if (!cancelled) setArchiveState({ companyId: activeId, docs: snap.docs.map(d => ({ ...d.data(), id: d.id })) });
    }, e => {
      if (!cancelled) {
        setArchiveState({ companyId: activeId, docs: [] });
        reportSaveError("تحميل الأرشيف", e);
      }
    });
    return () => { cancelled = true; unsub(); };
  }, [activeId]);
  const archiveYear = async yr => {
    if (!isOwner) return;
    const yearPs = periods.filter(p => p.year === yr);
    if (!yearPs.length) {
      alert("لا توجد فترات لهذه السنة.");
      return;
    }
    if (!window.confirm(`سيتم أرشفة سنة ${yr} (${yearPs.length} شهر) ونقلها خارج القوائم النشطة. تقدر ترجّعها في أي وقت من الأرشيف. متابعة؟`)) return;
    try {
      const cref = db.collection("companies").doc(activeId);
      const archId = uid();
      // كل شهر مؤرشف في مستند مستقل تحت الأرشيف
      await cref.collection("archives").doc(archId).set({
        id: archId,
        year: yr,
        archivedAt: Date.now(),
        count: yearPs.length
      });
      for (let i = 0; i < yearPs.length; i += 100) {
        const batch = db.batch();
        yearPs.slice(i, i + 100).forEach(p => {
          batch.set(cref.collection("archives").doc(archId).collection("periods").doc(p.id), p);
          batch.delete(cref.collection("periods").doc(p.id));
        });
        await batch.commit();
      }
      setActivePeriodId(null);
      alert(`تمت أرشفة سنة ${yr} بنجاح.`);
    } catch (e) {
      alert("تعذّرت الأرشفة: " + e.message);
    }
  };
  const restoreArchive = async entryId => {
    if (!isOwner) return;
    const entry = archives.find(a => a.id === entryId);
    if (!entry) return;
    if (!window.confirm(`استرجاع سنة ${entry.year} من الأرشيف إلى القوائم النشطة؟`)) return;
    try {
      const cref = db.collection("companies").doc(activeId);
      const snap = await cref.collection("archives").doc(entryId).collection("periods").get();
      const list = snap.docs.map(d => ({
        ...d.data(),
        id: d.id
      }));
      for (let i = 0; i < list.length; i += 100) {
        const batch = db.batch();
        list.slice(i, i + 100).forEach(p => {
          batch.set(cref.collection("periods").doc(p.id), p);
          batch.delete(cref.collection("archives").doc(entryId).collection("periods").doc(p.id));
        });
        await batch.commit();
      }
      await cref.collection("archives").doc(entryId).delete();
      setSelectedYear(entry.year);
      alert(`تم استرجاع سنة ${entry.year}.`);
    } catch (e) {
      alert("تعذّر الاسترجاع: " + e.message);
    }
  };
  const addCompany = name => {
    db.collection("companies").add(newCompanyDoc(name, user)).then(ref => {
      setActiveId(ref.id);
      setScreen("workspace");
      setStep("upload");
      resetUploadState();
    });
  };
  // فتح شركة على آخر فترة عندها. الفرق الوحيد بين فتحها على القوائم
  // وفتحها على الزكاة هو الخطوة اللي بنروحها، فالباقي مشترك.
  const openCompanyAt = (id, step) => {
    const c = companies.find(x => x.id === id);
    setActiveId(id);
    setScreen("workspace");
    pendingOpenCompanyRef.current = id;
    const ps = periodState.companyId === id ? periodState.docs : c && c.periods || [];
    const latest = [...ps].sort((a, b) => a.year - b.year || a.month - b.month).pop();
    setActivePeriodId(latest ? latest.id : null);
    if (latest) setSelectedYear(latest.year);
    setStep(step || "home");
    if (!step) setStmtTab("home");
    resetUploadState();
  };
  const openCompany = id => openCompanyAt(id);
  const openCompanyZakat = id => openCompanyAt(id, "zakat");
  const deleteCompany = async id => {
    const company = companies.find(c => c.id === id);
    if (!company || getRole(company, user) !== "owner") return;
    if (!window.confirm(`حذف شركة «${company.name}»؟ لن تظهر الشركة أو فتراتها في التطبيق بعد الحذف. تأكد من تنزيل نسخة احتياطية أولاً. لا يمكن التراجع من داخل التطبيق.`)) return;
    try {
      await db.collection("companies").doc(id).delete();
      if (activeId === id) { setActiveId(null); setScreen("companies"); }
    } catch (e) {
      reportSaveError("حذف الشركة", e);
    }
  };
  const renameCompany = (id, name) => db.collection("companies").doc(id).update({
    name
  });
  const shareAccess = (companyId, email, roleToGrant) => {
    const field = roleToGrant === "editor" ? "editorEmails" : "viewerEmails";
    db.collection("companies").doc(companyId).update({
      [field]: firebase.firestore.FieldValue.arrayUnion(normEmail(email))
    });
  };
  const revokeAccess = (companyId, email, roleToRevoke) => {
    const field = roleToRevoke === "editor" ? "editorEmails" : "viewerEmails";
    db.collection("companies").doc(companyId).update({
      [field]: firebase.firestore.FieldValue.arrayRemove(email)
    });
  };
  const resetUploadState = () => {
    setFile(null);
    setParsedTree(null);
    setMode(null);
    setMapping(null);
    setRawRowsFlat(null);
    setTreeMap(null);
  };

  // ابنِ classMap مبدئية من التصنيفات المحفوظة (بالكود ثم بالاسم)
  const seedClassMap = parsed => seedClassMapFrom(parsed, savedClass, false);
  const onFile = async f => {
    setFile(f.name);
    const res = await parseWorkbook(f);
    setMode(res.mode);
    setRawRowsFlat(res.rawRows);
    if (res.mapping) setMapping(res.mapping);
    setTreeMap(res.tree || null);
    if (res.mode === "tree" || res.mode === "flatTree") {
      setParsedTree(res.parsed);
    }
  };
  const [batchBusy, setBatchBusy] = useState(false);
  const onFiles = async files => {
    setBatchBusy(true);
    try {
      const sorted = [...files].sort((a, b) => fileMonthKey(a.name) - fileMonthKey(b.name) || a.name.localeCompare(b.name, "ar", {
        numeric: true
      }));
      let baseMonth, baseYear;
      if (sortedPeriods.length) {
        const last = sortedPeriods[sortedPeriods.length - 1];
        baseMonth = last.month === 12 ? 1 : last.month + 1;
        baseYear = last.month === 12 ? last.year + 1 : last.year;
      } else {
        baseMonth = 1;
        baseYear = new Date().getFullYear();
      }
      const newPeriods = [];
      for (let i = 0; i < sorted.length; i++) {
        const res = await parseWorkbook(sorted[i]);
        let rows;
        if (res.mode === "tree" || res.mode === "flatTree") {
          rows = leavesToRows(res.parsed, seedClassMap(res.parsed), savedClass);
        } else rows = buildFlatRows(res.rawRows, res.mapping);
        /* 10.0: لو اسم الملف فيه الشهر والسنة، ناخدهم منه بدل الترتيب */
        const fkey = fileMonthKey(sorted[i].name);
        const fMonth = fkey ? fkey % 100 : 0;
        const fYear = fkey ? Math.floor(fkey / 100) : 0;
        let m, y;
        if (fMonth >= 1 && fMonth <= 12) {
          m = fMonth;
          y = fYear >= 2000 ? fYear : (sortedPeriods.length ? sortedPeriods[sortedPeriods.length - 1].year : baseYear);
        } else {
          m = baseMonth + i;
          y = baseYear;
          while (m > 12) {
            m -= 12;
            y += 1;
          }
        }
        newPeriods.push({
          id: uid(),
          year: y,
          month: m,
          rows,
          openingInventory: 0,
          cumulative: true,
          uploadedAt: Date.now(),
          fileName: sorted[i].name
        });
      }
      // احذف أي شهر مكرر ثم اكتب الشهور الجديدة كمستندات مستقلة
      const dupes = periods.filter(p => newPeriods.some(np => np.year === p.year && np.month === p.month));
      for (const d of dupes) {
        await db.collection("companies").doc(activeId).collection("periods").doc(d.id).delete().catch(e => reportSaveError("حذف فترة مكرّرة", e));
      }
      await savePeriodsBatch(newPeriods);
      const firstNew = newPeriods[0];
      if (firstNew) {
        setActivePeriodId(firstNew.id);
        setSelectedYear(firstNew.year);
      }
      setStep("statements");
      setStmtTab("home");
      alert(`تم رفع ${newPeriods.length} ميزان وتوزيعهم على الشهور تلقائيًا حسب التصنيفات المحفوظة. راجع أي شهر من «رفع فترة» ← تعديل لو احتجت.`);
    } catch (e) {
      alert("حصل خطأ أثناء رفع الملفات: " + e.message);
    }
    setBatchBusy(false);
  };
  const setDraftDates = () => {
    if (sortedPeriods.length) {
      const last = sortedPeriods[sortedPeriods.length - 1];
      const m = last.month === 12 ? 1 : last.month + 1;
      const y = last.month === 12 ? last.year + 1 : last.year;
      const firstOfYear = sortedPeriods.find(p => p.year === y);
      setDraftOpeningInv(firstOfYear ? firstOfYear.openingInventory || 0 : last.month === 12 ? round2(computeFigures(last.rows, 0, active?.cogsMethod).closingInventory) : last.openingInventory || 0);
      setDraftYear(y);
      setDraftMonth(m);
    } else {
      const now = new Date();
      setDraftOpeningInv(0);
      setDraftYear(now.getFullYear());
      setDraftMonth(now.getMonth() + 1);
    }
  };
  const confirmTree = () => {
    setDraftParsed(parsedTree);
    setDraftClassMap(seedClassMap(parsedTree));
    setDraftRows(null);
    setDraftIsNew(true);
    setDraftPeriodId(uid());
    setDraftCumulative(true);
    setDraftDates();
    setStep("classify");
  };
  const confirmFlat = () => {
    setDraftParsed(null);
    setDraftRows(buildFlatRows(rawRowsFlat, mapping));
    setDraftIsNew(true);
    setDraftPeriodId(uid());
    setDraftCumulative(true);
    setDraftDates();
    setStep("classify");
  };
  const startEditPeriod = p => {
    // نعيد بناء تدرّج الحسابات (الأب/الابن) من سلاسل chain المحفوظة على كل حساب —
    // لو الميزان المحفوظ فيه ترقيم هرمي، التعديل يفتح بشاشة "صنّف الآباء" زي الرفع الجديد
    // بالظبط، فأي تعديل على حساب أب ينتشر تلقائيًا لكل أبنائه بدل تعديل حساب حساب
    const leaves = rowsToLeaves(p.rows);
    const {
      parents,
      nameByCode
    } = parentsFromLeaves(leaves);
    if (parents.length > 0) {
      const cm = {};
      parents.forEach(par => {
        const kidRows = (p.rows || []).filter(r => (r.chain || []).some(a => a.code === par.code));
        const cats = new Set(kidRows.map(r => r.category).filter(Boolean));
        if (cats.size === 1) cm[par.code] = [...cats][0]; // كل الأبناء متصنّفين نفس التصنيف حاليًا — ده تصنيف الأب
      });
      const seeded = seedClassMapFrom({
        parents,
        nameByCode
      }, savedClass, false);
      Object.keys(seeded).forEach(k => {
        if (!cm[k]) cm[k] = seeded[k];
      });
      setDraftParsed({
        leaves,
        parents,
        nameByCode
      });
      setDraftClassMap(cm);
      setDraftRows(null);
    } else {
      // مفيش أكواد هرمية في الميزان ده (قديم من غير أكواد مثلاً) — رجّع لشاشة الجدول المسطّح
      setDraftParsed(null);
      setDraftRows(p.rows);
    }
    setDraftIsNew(false);
    setDraftPeriodId(p.id);
    setDraftYear(p.year);
    setDraftMonth(p.month);
    setDraftOpeningInv(p.openingInventory || 0);
    setDraftCumulative(p.cumulative !== false);
    setStep("classify");
  };

  // بعد حفظ تصنيف حسابات أب (من رفع جديد أو من تعديل فترة)، انشر نفس التصنيف على كل
  // الفترات التانية المحفوظة لنفس الشركة (قديمة وجديدة) بدل ما يتصنّف كل ميزان لوحده —
  // بيحترم أي تعديل يدوي فردي سابق على حساب بعينه (bsGroup) وتصنيف العملاء/الموردين التلقائي
  const propagateClassMapToOtherPeriods = (classMap, parsed, excludePeriodId) => {
    if (!activeId) return;
    const codeEntries = Object.entries(classMap).filter(([, cat]) => !!cat);
    if (!codeEntries.length) return;
    const byCode = {},
      byName = {};
    codeEntries.forEach(([code, cat]) => {
      byCode[code] = cat;
      const nm = parsed.nameByCode && parsed.nameByCode[code];
      if (nm) byName[nm] = cat;
    });
    const targets = periods.filter(p => p.id !== excludePeriodId);
    if (!targets.length) return;
    const col = db.collection("companies").doc(activeId).collection("periods");
    (async () => {
      for (let i = 0; i < targets.length; i += 50) {
        const batch = db.batch();
        let anyChange = false;
        targets.slice(i, i + 50).forEach(p => {
          let changed = false;
          const rows2 = (p.rows || []).map(r => {
            if (r.bsGroup || r.isCustomer || r.isSupplier) return r;
            let newCat = null;
            for (const anc of r.chain || []) {
              if (byCode[anc.code]) {
                newCat = byCode[anc.code];
                break;
              }
              if (byName[anc.name]) {
                newCat = byName[anc.name];
                break;
              }
            }
            if (!newCat || newCat === r.category) return r;
            changed = true;
            return {
              ...r,
              category: newCat
            };
          });
          if (changed) {
            batch.update(col.doc(p.id), {
              rows: rows2
            });
            anyChange = true;
          }
        });
        if (anyChange) await batch.commit().catch(e => reportSaveError("حفظ تصنيف الحسابات على الفترات", e));
      }
    })();
  };

  // زر يدوي: طبّق آخر خريطة تصنيف محفوظة (عالميًا) على كل فترات الشركة النشطة دفعة واحدة —
  // مفيد لتصحيح موازين قديمة اتصنّفت قبل ما التصنيف الحالي يتحدّد
  const [reapplyBusy, setReapplyBusy] = useState(false);
  const reapplyGlobalClassifications = async () => {
    if (!activeId || readOnly || !periods.length) return;
    if (!window.confirm(`هيتم تطبيق آخر تصنيف محفوظ على كل موازين الشركة دي (${periods.length} فترة) — القديمة والجديدة. متأكد؟`)) return;
    setReapplyBusy(true);
    try {
      const col = db.collection("companies").doc(activeId).collection("periods");
      let touched = 0,
        failedBatches = 0;
      for (let i = 0; i < periods.length; i += 50) {
        const batch = db.batch();
        let anyChange = false;
        periods.slice(i, i + 50).forEach(p => {
          let changed = false;
          const rows2 = (p.rows || []).map(r => {
            if (r.bsGroup || r.isCustomer || r.isSupplier) return r;
            let newCat = null;
            for (const anc of r.chain || []) {
              const byC = savedClass[`code:${anc.code}`];
              const byN = savedClass[`name:${anc.name}`];
              if (byC) {
                newCat = byC;
                break;
              }
              if (byN) {
                newCat = byN;
                break;
              }
            }
            if (!newCat || newCat === r.category) return r;
            changed = true;
            return {
              ...r,
              category: newCat
            };
          });
          if (changed) {
            batch.update(col.doc(p.id), {
              rows: rows2
            });
            anyChange = true;
            touched++;
          }
        });
        if (anyChange) {
          try {
            await batch.commit();
          } catch (e) {
            failedBatches++;
            reportSaveError("حفظ تصنيف الحسابات على الفترات", e);
          }
        }
      }
      if (failedBatches) alert("تعذّر حفظ جزء من الفترات، ومحدّش اتغيّر في الجزء ده. راجع الاتصال وجرّب تاني.");else alert(touched ? `اتحدّث ${touched} فترة حسب آخر تصنيف محفوظ.` : "كل الفترات مطابقة لآخر تصنيف محفوظ بالفعل.");
    } catch (e) {
      alert("تعذّر التحديث: " + e.message);
    }
    setReapplyBusy(false);
  };
  const finalizeDraft = async () => {
    if (finalizeBusyRef.current) return;
    let rows;
    if (draftParsed) {
      rows = leavesToRows(draftParsed, draftClassMap, savedClass);
    } else {
      rows = draftRows;
    }
    // فترة تانية محفوظة لنفس الشهر والسنة؟ كل رفعة جديدة بتاخد id جديد،
    // فمن غير الفحص ده الشهر بيتحفظ مرتين والقائمة السنوية بتحسبه مرتين:
    // المبيعات بتتضاعف وصافي الربح ممكن ينقلب من ربح لخسارة. رفع الشهر
    // بالجملة بيحذف المكرر أصلاً — ده بيخلّي الرفع الفردي زيه.
    let pid = draftPeriodId;
    const clash = sortedPeriods.find(p => p.year === draftYear && p.month === draftMonth && p.id !== draftPeriodId);
    if (clash) {
      const ok = window.confirm(`فيه ميزان محفوظ بالفعل لشهر ${MONTH_NAMES[draftMonth - 1]} ${draftYear}.\n\n` + `موافق = استبدله بالميزان الجديد.\n` + `إلغاء = ارجع وغيّر الشهر أو السنة.\n\n` + `لو اتحفظ الاتنين، الشهر هيتحسب مرتين في القائمة السنوية والأرقام تطلع غلط.`);
      if (!ok) return;
      pid = clash.id;
    }
    const periodObj = {
      id: pid,
      year: draftYear,
      month: draftMonth,
      rows,
      openingInventory: draftOpeningInv,
      cumulative: draftCumulative,
      uploadedAt: Date.now()
    };
    finalizeBusyRef.current = true;
    try {
      await savePeriod(periodObj);
    } catch (e) {
      reportSaveError("حفظ الفترة، المسودة ما زالت مفتوحة لإعادة المحاولة", e);
      return;
    } finally {
      finalizeBusyRef.current = false;
    }
    if (draftParsed) {
      persistClassifications(draftClassMap, draftParsed);
      propagateClassMapToOtherPeriods(draftClassMap, draftParsed, pid);
    }
    setActivePeriodId(pid);
    setSelectedYear(draftYear);
    setDraftParsed(null);
    setDraftRows(null);
    setDraftClassMap({});
    setStep("statements");
    setStmtTab("income_monthly");
    resetUploadState();
    // 9.0.2: المسودة اتسجلت على السيرفر خلاص — بنشيل نسخة الجهاز عشان ميتسألش عنها تاني
    try { selimIdbDel("selim_draft"); selimIdbDel(DRAFT_DEC_KEY); } catch (e) {}
    draftOriginRef.current = null;
    setDraftInfo(null);
  };
  const yearOpeningInvOf = y => {
    const first = sortedPeriods.find(p => p.year === y);
    return first ? first.openingInventory || 0 : 0;
  };

  // إقفال آخر السنة تلقائيًا: أرباح كل سنة سابقة (لو موجود بيانات ليها) بتترحّل كأرباح محتجزة
  // في مركز السنة الحالية — من غير ما يحتاج المستخدم يدخل حساب "أرباح مرحلة" يدوي في الميزان
  const priorYearsRetainedProfit = year => {
    const years = [...new Set(sortedPeriods.filter(p => p.year < year).map(p => p.year))];
    return years.reduce((sum, y) => {
      const yf = yearFigures(sortedPeriods, y, yearOpeningInvOf(y), active?.cogsMethod);
      return sum + (yf ? yf.netProfit : 0);
    }, 0);
  };

  // أرقام الشهر النشط: قائمة الدخل للشهر وحده (بعد طرح التراكمي السابق لو الميزان تراكمي)
  const figures = useMemo(() => activePeriod ? periodFigures(sortedPeriods, activePeriod, yearOpeningInvOf(activePeriod.year), active?.cogsMethod) : null, [activePeriod, sortedPeriods, active?.cogsMethod]);
  const monthlyPeriodLabel = activePeriod ? `قائمة الدخل الشهرية ◆ ${MONTH_NAMES[activePeriod.month - 1]} ${activePeriod.year}` : "";
  const monthlySourceLabel = activePeriod ? `من واقع ميزان مراجعة شهر ${MONTH_NAMES[activePeriod.month - 1]} ${activePeriod.year}` : "";

  // المركز المالي: أرصدة الميزان الحالي كما هي، وصافي الربح التراكمي منذ بداية السنة
  // (وفق العرض المحاسبي السليم: الأصول = الخصوم + حقوق الملكية + أرباح الفترة المتجمعة)
  const balanceFiguresOf = per => {
    if (!per) return null;
    const asOf = computeFigures(per.rows, 0, active?.cogsMethod);
    const ytd = yearFigures(sortedPeriods.filter(p => p.year === per.year && p.month <= per.month), per.year, yearOpeningInvOf(per.year), active?.cogsMethod);
    const ytdProfit = ytd ? ytd.netProfit : asOf.netProfit;
    // الأرباح المتراكمة قبل الفترة: نقراها من الأرصدة الافتتاحية للميزان نفسه
    // (مصدر رسمي) بدل ما نخمّنها من الفترات المرفوعة — ده بيقفل عدم الاتزان
    // اللي بيحصل لما البرنامج المحاسبي مايقفلش حسابات الدخل آخر كل فترة.
    // بنطرح أرباح الشهور السابقة من نفس السنة عشان متتحسبش مرتين، لأنها
    // بتظهر تحت «أرباح الفترة الجارية (من بداية السنة)».
    // لو الميزان مافيهوش عمود رصيد بداية، نرجع للطريقة القديمة.
    const priorProfit = asOf.hasOpening ? round2(asOf.openingRetained - (ytdProfit - asOf.netProfit)) : priorYearsRetainedProfit(per.year);
    /* 8.27: لو برنامج المحاسبة قفل أرباح الفترة على جاري الشركاء، الربح بقى
       موجود جوه أرصدة الجاري. إضافته تاني بتخلي حقوق الملكية مبالغ فيها بقيمة
       الربح بالظبط والميزانية مش بتتزن (الفرق = الربح).
       الكشف من الميزان نفسه من غير أي إعداد: حركة جاري الشركاء خلال السنة
       (آخر رصيد − رصيد البداية) ≈ ربح السنة. لو الفرق في حدود 1% (وبحد أدنى
       1000 جنيه) يبقى الربح مقفّل، ومش بنضيفه تاني — بس بيظهر كمعلومة. */
    const closedInfo = profitClosedInPartners(per.rows, asOf.equityAccountRows, ytdProfit, asOf.hasOpening);
    const profitClosed = closedInfo.closed;
    const totalEquity = asOf.equityAccounts + (profitClosed ? 0 : ytdProfit) + priorProfit;
    return {
      ...asOf,
      netProfit: ytdProfit,
      priorYearsRetained: priorProfit,
      profitClosed,
      partnersMove: closedInfo.move,
      totalEquity,
      balanceDiff: asOf.totalAssets - (asOf.totalLiab + totalEquity)
    };
  };
  // لازم cogsMethod تبقى في قائمة الاعتماديات زي باقي الحسابات (figures و
  // annualFigures): لو المستخدم غيّر طريقة حساب التكلفة من إعدادات الشركة،
  // قائمة الدخل كانت بتتحدّث والمركز المالي لأ — فالشاشتين يقولوا صافي ربح
  // مختلف والميزانية تطلع غير متزنة.
  const balanceFigures = useMemo(() => balanceFiguresOf(activePeriod), [activePeriod, sortedPeriods, active?.cogsMethod]);
  const yearPeriods = sortedPeriods.filter(p => p.year === selectedYear);
  const annualFigures = useMemo(() => yearFigures(sortedPeriods, selectedYear, yearOpeningInvOf(selectedYear), active?.cogsMethod), [sortedPeriods, selectedYear, active?.cogsMethod]);
  const annualPeriodLabel = `قائمة الدخل السنوية ◆ ${selectedYear}`;
  const annualSourceLabel = `${yearPeriods.length} ${yearPeriods.length === 1 ? "شهر فعلي" : "أشهر فعلية"} من واقع الموازين الشهرية`;

  // تقسيم رأس مال شريك على أكتر من اسم (بيتطبّق في الزكاة وتقارير الشركاء والمركز المالي)
  const profitSplits = active && active.profitSplit || {};
  // حصص الشركاء لتوزيع الأرباح (من حسابات حقوق الملكية في آخر ميزان)
  const partners = useMemo(() => {
    if (!activePeriod) return [];
    const lastF = computeFigures(activePeriod.rows, 0, active?.cogsMethod);
    const eq = lastF.equityAccountRows.filter(r => r.amount > 0 && equityBucketOf(r) === "capital");
    const total = eq.reduce((s, p) => s + p.amount, 0);
    if (!total) return [];
    return eq.map(p => ({
      name: p.name,
      pct: p.amount / total
    }));
  }, [activePeriod, active?.cogsMethod]);

  // تقرير الشركاء: ربح السنة المختارة + جاري الشركاء في آخر ميزان للسنة + الزكاة من ميزان الزكاة
  const [partnerAdjAll, setPartnerAdjAll] = useState({});
  const partnerAdjKey = `${active?.id || ""}:${selectedYear}`;
  const savedAdj = y => active?.partnerAdj && active.partnerAdj[y] || {};
  const partnerAdj = partnerAdjAll[partnerAdjKey] || savedAdj(selectedYear);
  const setPartnerAdj = v => setPartnerAdjAll(prev => ({
    ...prev,
    [partnerAdjKey]: v
  }));
  // الحفظ مع الشركة عند ترك الخانة (مش مع كل ضغطة زر)
  const commitPartnerAdj = () => patchCompany({
    [`partnerAdj.${selectedYear}`]: partnerAdj
  });
  const zakatYear = active?.zakat && active.zakat.hawlEnd ? Number(String(active.zakat.hawlEnd).slice(0, 4)) : null;
  // لو ميزان الزكاة من غير تاريخ نهاية حول، بنعتبره للسنة المختارة
  // زكاة الشركة المحفوظة بتتطبّق على السنة المختارة دايمًا (حتى لو تاريخ نهاية الحول في سنة تانية)، وللمقارنة بس بتتحقق السنة
  const zakatOkFor = y => y === selectedYear ? true : zakatYear === y;
  const zakatLive = active?.zakat && active.zakat.rows && active.zakat.items ? computeZakatDetail({
    ...active.zakat,
    profitSplit: profitSplits
  }) : null;
  const lowPartners = zakatLive && zakatLive.nisab && zakatLive.baseMeetsNisab ? zakatLive.partners.filter(p => p.share < zakatLive.nisab) : [];
  const zakatNote = !zakatLive ? "" : !zakatLive.nisab ? "الزكاة صفر لأن سعر الذهب مش مدخّل في ميزان الزكاة (النصاب = صفر)." : !zakatLive.baseMeetsNisab ? `الزكاة صفر لأن وعاء الزكاة (${fmt(zakatLive.base)}) أقل من النصاب (${fmt(zakatLive.nisab)}).` : lowPartners.length ? zakatLive.perPartnerNisab ? `لا زكاة على ${lowPartners.map(p => p.name).join("، ")}: حصة كل منهم من وعاء الزكاة أقل من النصاب (${fmt(zakatLive.nisab)} = 85 جرام ذهب).` : `ملحوظة: حصة ${lowPartners.map(p => p.name).join("، ")} أقل من النصاب (${fmt(zakatLive.nisab)}) لكن النصاب محسوب على وعاء الشركة كله (حكم الخلطة). لقياسه على حصة كل شريك غيّر «قياس النصاب» من إعدادات الزكاة.` : "";
  /* 9.11: جاري الشريك = الرصيد قبل إضافة ربح الفترة. بنلاقي الشهر اللي الربح اتضاف
     فيه على الجاري وناخد أرصدة الشهر اللي قبله، عشان الربح ما يتحسبش مرتين. */
  const curBeforeProfit = year => partnersCurrentBeforeProfit({
    periods: sortedPeriods,
    year,
    cogsMethod: active?.cogsMethod
  });
  const curSourceNote = (pre, year) => !pre ? "" : pre.mode === "no-close" ? `جاري الشريك من ميزان ${MONTH_NAMES[pre.beforePeriod.month - 1]} ${pre.beforePeriod.year} — مفيش أثر لإقفال ربح ${year} على الجاري، فمفيش خصم.` : pre.mode === "opening" ? `جاري الشريك من الأرصدة الافتتاحية لسنة ${year} — قبل إضافة ربح ${year}.` : `جاري الشريك من ميزان ${MONTH_NAMES[pre.beforePeriod.month - 1]} ${pre.beforePeriod.year} — قبل إضافة ربح ${year} (الربح اتضاف على الجاري في ميزان ${MONTH_NAMES[pre.matchedPeriod.month - 1]} ${pre.matchedPeriod.year}).`;
  const buildPartnersReport = (year, adj) => {
    const yp = sortedPeriods.filter(p => p.year === year);
    const last = yp[yp.length - 1];
    const yf = yp.length ? yearFigures(sortedPeriods, year, yearOpeningInvOf(year), active?.cogsMethod) : null;
    if (!last || !yf) return {
      partners: [],
      totals: null,
      unmatched: [],
      retained: 0
    };
    const lastF = computeFigures(last.rows, 0, active?.cogsMethod);
    const zk = zakatOkFor(year) && zakatLive ? zakatLive : null;
    const pre = curBeforeProfit(year);
    return computePartnersReport({
      netProfit: yf.netProfit,
      equityRows: lastF.equityAccountRows,
      currentRows: pre ? pre.rows : null,
      zakatPartners: zk ? zk.partners : [],
      zakatTotal: zk ? zk.totalDue : 0,
      adjustments: adj,
      splits: profitSplits
    });
  };
  const partnersReport = useMemo(() => buildPartnersReport(selectedYear, partnerAdj), [sortedPeriods, selectedYear, active?.cogsMethod, active?.zakat, partnerAdj, active?.profitSplit]);
  const prevYear = selectedYear - 1;
  const prevPartnersReport = useMemo(() => sortedPeriods.some(p => p.year === prevYear) ? buildPartnersReport(prevYear, savedAdj(prevYear)) : null, [sortedPeriods, prevYear, active?.cogsMethod, active?.zakat, active?.partnerAdj, active?.profitSplit]);
  const saveProfitSplits = next => patchCompany({
    profitSplit: next
  });
  const profitDist = useMemo(() => {
    const yp = sortedPeriods.filter(p => p.year === selectedYear);
    const last = yp[yp.length - 1];
    const yf = yp.length ? yearFigures(sortedPeriods, selectedYear, yearOpeningInvOf(selectedYear), active?.cogsMethod) : null;
    if (!last || !yf) return {
      dist: {
        partners: [],
        totals: null,
        warnings: [],
        splits: [],
        netProfit: 0
      },
      capitalRows: [],
      upTo: ""
    };
    const lastF = computeFigures(last.rows, 0, active?.cogsMethod);
    const capitalRows = (lastF.equityAccountRows || []).filter(r => r.amount > 0 && equityBucketOf(r) === "capital");
    const pre = curBeforeProfit(selectedYear);
    const dist = computeProfitDistribution({
      netProfit: yf.netProfit,
      equityRows: lastF.equityAccountRows,
      currentRows: pre ? pre.rows : null,
      splits: profitSplits,
      zakatPartners: zakatLive ? zakatLive.partners : [],
      zakatTotal: zakatLive ? zakatLive.totalDue : 0
    });
    /* 9.11: بنقول الجاري اتقرأ من فين — الشهر اللي قبل إضافة الربح */
    dist.currentNote = curSourceNote(pre, selectedYear);
    return {
      dist,
      capitalRows,
      upTo: `${MONTH_NAMES[last.month - 1]} ${last.year}`
    };
  }, [sortedPeriods, selectedYear, active?.cogsMethod, active?.profitSplit, active?.zakat]);
  const fixedAssets = useMemo(() => fixedAssetsMovement(sortedPeriods.filter(p => p.year === selectedYear)), [sortedPeriods, selectedYear]);
  if (screen === "companies") {
    return /*#__PURE__*/React.createElement("div", {
      style: {
        minHeight: "100vh",
        background: CREAM,
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
      },
      dir: "rtl"
    }, /*#__PURE__*/React.createElement("style", null, `:root{--selim-logo:url("${LOGO_URI}");}`, FONTS), /*#__PURE__*/React.createElement(SaveErrorBanner, null), /*#__PURE__*/React.createElement(SaveStatusBanner, {
      user: user,
      activeId: activeId
    }), /*#__PURE__*/React.createElement("div", {
      style: {
        background: `linear-gradient(135deg, ${INK} 0%, ${BLUE_DEEP} 100%)`,
        color: CREAM,
        padding: "14px 14px"
      },
      className: "no-print"
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        maxWidth: 1180,
        margin: "0 auto",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        flexWrap: "wrap"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: 10
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        background: "#FEFDFB",
        borderRadius: 8,
        padding: "6px 9px"
      }
    }, /*#__PURE__*/React.createElement("img", {
      src: LOGO_URI,
      alt: "Selim Finance",
      style: {
        height: 22,
        display: "block"
      }
    })), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
      style: {
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
        fontSize: 12.8,
        fontWeight: 700
      }
    }, "\u0627\u0644\u0642\u0648\u0627\u0626\u0645 \u0627\u0644\u0645\u0627\u0644\u064A\u0629 \u0648\u0627\u0644\u0632\u0643\u0627\u0629 ", /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 10,
        opacity: 0.6,
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
      }
    }, "\xB7 \u0646\u0633\u062E\u0629 ", APP_VERSION)))), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        flexWrap: "wrap"
      }
    }, /*#__PURE__*/React.createElement("button", {
      onClick: forceUpdate,
      title: "\u062A\u062D\u062F\u064A\u062B \u0627\u0644\u0646\u0633\u062E\u0629",
      style: {
        background: "rgba(255,255,255,0.08)",
        border: "none",
        borderRadius: 7,
        padding: "6px 10px",
        color: CREAM,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11.5
      }
    }, /*#__PURE__*/React.createElement(RefreshCw, {
      size: 12
    }), " \u062A\u062D\u062F\u064A\u062B"), /*#__PURE__*/React.createElement("button", {
      onClick: () => backupAll(companies, setBackupBusy),
      title: "\u0646\u0633\u062E\u0629 \u0627\u062D\u062A\u064A\u0627\u0637\u064A\u0629",
      style: {
        background: "rgba(255,255,255,0.08)",
        border: "none",
        borderRadius: 7,
        padding: "6px 10px",
        color: CREAM,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11.5
      }
    }, /*#__PURE__*/React.createElement(FileSpreadsheet, {
      size: 12
    }), " ", backupBusy ? "جارِ…" : "نسخة احتياطية"), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 10.5,
        opacity: 0.85,
        direction: "ltr"
      }
    }, user.email), biometric && biometric.supported && (biometric.registered ? /*#__PURE__*/React.createElement("button", {
      onClick: biometric.onDisable,
      title: "\u0625\u0644\u063A\u0627\u0621 \u0642\u0641\u0644 \u0627\u0644\u0628\u0635\u0645\u0629 \u0644\u0647\u0630\u0627 \u0627\u0644\u062C\u0647\u0627\u0632",
      style: {
        background: "rgba(255,255,255,0.08)",
        border: "none",
        borderRadius: 7,
        padding: "6px 10px",
        color: CREAM,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11.5
      }
    }, /*#__PURE__*/React.createElement(Fingerprint, {
      size: 12
    }), " \u0627\u0644\u0628\u0635\u0645\u0629 \u0645\u0641\u0639\u0651\u0644\u0629") : /*#__PURE__*/React.createElement("button", {
      onClick: async () => {
        try {
          await biometric.onRegister();
        } catch (e) {
          alert("تعذّر تفعيل البصمة: " + e.message);
        }
      },
      title: "\u0641\u0639\u0651\u0644 \u0642\u0641\u0644 \u0627\u0644\u0628\u0635\u0645\u0629 \u0644\u0647\u0630\u0627 \u0627\u0644\u062C\u0647\u0627\u0632",
      style: {
        background: "rgba(255,255,255,0.08)",
        border: "none",
        borderRadius: 7,
        padding: "6px 10px",
        color: CREAM,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11.5
      }
    }, /*#__PURE__*/React.createElement(Fingerprint, {
      size: 12
    }), " \u0641\u0639\u0651\u0644 \u0627\u0644\u0628\u0635\u0645\u0629")), /*#__PURE__*/React.createElement("button", {
      onClick: () => auth.signOut(),
      style: {
        background: "rgba(255,255,255,0.08)",
        border: "none",
        borderRadius: 7,
        padding: "6px 10px",
        color: CREAM,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11.5
      }
    }, /*#__PURE__*/React.createElement(LogOut, {
      size: 12
    }), " \u062E\u0631\u0648\u062C")))), /*#__PURE__*/React.createElement("div", {
      style: {
        maxWidth: 1180,
        margin: "0 auto",
        padding: "18px 14px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 11,
        color: "#5A6A80",
        marginBottom: 14,
        display: "flex",
        alignItems: "center",
        gap: 6
      }
    }, /*#__PURE__*/React.createElement(Check, {
      size: 12,
      color: GREEN_INK
    }), " \u0627\u0644\u0628\u064A\u0627\u0646\u0627\u062A \u0627\u0644\u0644\u064A \u062A\u0645 \u062A\u0623\u0643\u064A\u062F \u062D\u0641\u0638\u0647\u0627 \u0628\u062A\u0638\u0647\u0631 \u0639\u0644\u0649 \u0623\u062C\u0647\u0632\u062A\u0643 \u0628\u0646\u0641\u0633 \u0627\u0644\u062D\u0633\u0627\u0628. \u062A\u0627\u0628\u0639 \u062D\u0627\u0644\u0629 \u0627\u0644\u062D\u0641\u0638 \u0641\u0648\u0642."), loadingCompanies ? /*#__PURE__*/React.createElement("div", {
      style: {
        color: "#5A6A80",
        fontSize: 13
      }
    }, "\u062C\u0627\u0631\u0650 \u062A\u062D\u0645\u064A\u0644 \u0627\u0644\u0634\u0631\u0643\u0627\u062A\u2026") : /*#__PURE__*/React.createElement(window.V13Companies, {
      companies: companies,
      user: user,
      onOpen: openCompany,
      onOpenZakat: openCompanyZakat,
      onAdd: addCompany,
      onDelete: deleteCompany,
      onRename: renameCompany,
      onShare: shareAccess,
      onRevoke: revokeAccess
    })));
  }
  return /*#__PURE__*/React.createElement("div", {
    style: {
      minHeight: "100vh",
      background: CREAM,
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    },
    dir: "rtl"
  }, /*#__PURE__*/React.createElement("style", null, `:root{--selim-logo:url("${LOGO_URI}");}`, FONTS), /*#__PURE__*/React.createElement("div", {
    style: {
      position: "sticky",
      top: 0,
      zIndex: 30,
      boxShadow: "0 2px 10px rgba(0,0,0,0.10)"
    },
    className: "no-print"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: `linear-gradient(135deg, ${INK} 0%, ${BLUE_DEEP} 100%)`,
      color: CREAM,
      padding: "8px 14px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 1180,
      margin: "0 auto"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      marginBottom: 6
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 6
    }
  }, /*#__PURE__*/React.createElement("button", {
    onClick: goBack,
    title: "\u0631\u062C\u0648\u0639",
    style: {
      background: "rgba(255,255,255,0.14)",
      border: "none",
      borderRadius: 7,
      padding: "6px 9px",
      color: CREAM,
      cursor: "pointer",
      display: "flex",
      alignItems: "center",
      gap: 4,
      fontSize: 12.5,
      flexShrink: 0
    }
  }, /*#__PURE__*/React.createElement(ArrowRight, {
    size: 14
  }), " \u0631\u062C\u0648\u0639"), /*#__PURE__*/React.createElement("button", {
    onClick: () => setScreen("companies"),
    style: {
      background: "rgba(255,255,255,0.08)",
      border: "none",
      borderRadius: 7,
      padding: "6px 9px",
      color: CREAM,
      cursor: "pointer",
      display: "flex",
      alignItems: "center",
      gap: 4,
      fontSize: 12.5,
      flexShrink: 0
    }
  }, "\u0627\u0644\u0634\u0631\u0643\u0627\u062A")), /*#__PURE__*/React.createElement("img", {
    src: LOGO_URI,
    alt: "Selim Finance",
    style: {
      height: 17,
      display: "block"
    }
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 8,
      flexWrap: "wrap"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 14.4,
      fontWeight: 700
    }
  }, active?.name), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 9.5,
      fontWeight: 600,
      color: "#FFD3C7",
      background: "rgba(255,255,255,0.16)",
      borderRadius: 20,
      padding: "2px 8px"
    }
  }, role === "owner" ? "مالك" : role === "editor" ? "تعديل" : "مشاهدة فقط"))), sortedPeriods.length > 0 && step !== "zakat" && /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 1180,
      margin: "6px auto 0",
      display: "none",
      gap: 5,
      overflowX: "auto",
      paddingBottom: 2
    }
  }, sortedPeriods.map(p => /*#__PURE__*/React.createElement("button", {
    key: p.id,
    onClick: () => {
      setActivePeriodId(p.id);
      setSelectedYear(p.year);
      if (step === "upload") setStep("statements");
    },
    style: {
      background: activePeriodId === p.id || !activePeriodId && p.id === sortedPeriods[sortedPeriods.length - 1].id ? GOLD : "rgba(255,255,255,0.10)",
      color: activePeriodId === p.id || !activePeriodId && p.id === sortedPeriods[sortedPeriods.length - 1].id ? "#fff" : CREAM,
      border: "none",
      borderRadius: 20,
      padding: "4px 10px",
      fontSize: 10.5,
      cursor: "pointer",
      whiteSpace: "nowrap",
      flexShrink: 0
    }
  }, MONTH_NAMES[p.month - 1], " ", p.year)))), /*#__PURE__*/React.createElement(SaveErrorBanner, null), /*#__PURE__*/React.createElement(SaveStatusBanner, {
    user: user,
    activeId: activeId
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      position: "fixed",
      bottom: 0,
      left: 0,
      right: 0,
      zIndex: 60,
      background: "rgba(255,255,255,0.98)",
      borderTop: `1px solid ${RULE}`,
      boxShadow: "0 -6px 18px rgba(11,42,91,0.07)",
      paddingBottom: "env(safe-area-inset-bottom, 0px)"
    },
    className: "no-print selim-bnav hide"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 720,
      margin: "0 auto",
      display: "flex",
      gap: 2,
      padding: "0 6px"
    }
  }, STEPS.map(s => {
    const enabled = s.key === "companies" || !!active;
    const isActive = s.key === "home" ? (step === "home" || step === "month" || step === "statements") : s.key === "library" ? step === "library" : s.key === "zakat" ? step === "zakat" : false;
    return /*#__PURE__*/React.createElement("button", {
      key: s.key,
      disabled: !enabled,
      onClick: () => {
        if (!enabled) return;
        if (s.key === "companies") {
          setScreen("companies");
          return;
        }
        setStep(s.key);
      },
      style: {
        flex: "1 1 0",
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 3,
        padding: "9px 2px 8px",
        background: "none",
        border: "none",
        boxShadow: isActive ? `inset 0 3px 0 ${BLUE2}` : "none",
        color: isActive ? BLUE2 : enabled ? "#5B6B84" : "#B8C3D3",
        fontWeight: isActive ? 800 : 600,
        fontSize: 10.5,
        cursor: enabled ? "pointer" : "not-allowed",
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
        whiteSpace: "nowrap"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        width: 38,
        height: 28,
        borderRadius: 10,
        background: isActive ? "#E4EDFB" : "transparent",
        display: "flex",
        alignItems: "center",
        justifyContent: "center"
      }
    }, /*#__PURE__*/React.createElement(s.icon, {
      size: 19
    })), /*#__PURE__*/React.createElement("span", null, s.label));
  })))), /*#__PURE__*/React.createElement(window.V13HeaderIcons, {
    show: !!active && step !== "upload" && step !== "zakat" && step !== "library",
    onUpload: () => setStep("upload"),
    onSearch: () => setStep("library"),
    onZakat: () => setStep("zakat")
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 1180,
      margin: "0 auto",
      padding: "12px 14px 26px"
    }
  }, step === "home" && active && /*#__PURE__*/React.createElement(window.V13CompanyHome, {
    company: active,
    periods: sortedPeriods,
    availableYears: availableYears,
    year: selectedYear,
    roleLabel: role === "owner" ? "مالك" : role === "editor" ? "تعديل" : "مشاهدة",
    canUpload: !readOnly,
    onBack: () => setScreen("companies"),
    onPickYear: y => setSelectedYear(y),
    onOpenMonth: id => {
      setActivePeriodId(id);
      const pp = sortedPeriods.find(x => x.id === id);
      if (pp) setSelectedYear(pp.year);
      setMonthTab("rep");
      setStep("month");
    },
    onLibrary: () => setStep("library"),
    onZakat: () => setStep("zakat"),
    onNavHome: () => {},
    onCompanies: () => setScreen("companies"),
    onUpload: () => setStep("upload"),
    onPickMonth: id => {
      setActivePeriodId(id);
      const pp = sortedPeriods.find(x => x.id === id);
      if (pp) setSelectedYear(pp.year);
    },
    activeId: activePeriodId,
    archiveYears: isOwner ? availableYears : null,
    onArchiveYear: isOwner ? (yr => archiveYear(yr)) : null,
    onReport: k => { setStmtTab(k); setStep("statements"); },
    onTrial: id => { if (id) { setActivePeriodId(id); const pp3 = sortedPeriods.find(x => x.id === id); if (pp3) setSelectedYear(pp3.year); } setMonthTab("trial"); setStep("month"); },
    onClassify: id => { if (id) { setActivePeriodId(id); const pp2 = sortedPeriods.find(x => x.id === id); if (pp2) setSelectedYear(pp2.year); } setMonthTab("cls"); setStep("month"); }
  }), step === "month" && active && /*#__PURE__*/React.createElement(window.V12Month, {
    company: active,
    period: activePeriod,
    figures: activePeriod ? computeFigures(activePeriod.rows, activePeriod.openingInventory || 0, active && active.cogsMethod) : {},
    tab: monthTab,
    canUpload: !readOnly,
    onTab: t => setMonthTab(t),
    onBack: () => setStep("home"),
    onPrev: () => {
      const i = sortedPeriods.findIndex(x => x.id === activePeriodId);
      if (i > 0) {
        setActivePeriodId(sortedPeriods[i - 1].id);
        setSelectedYear(sortedPeriods[i - 1].year);
      }
    },
    onNext: () => {
      const i = sortedPeriods.findIndex(x => x.id === activePeriodId);
      if (i >= 0 && i < sortedPeriods.length - 1) {
        setActivePeriodId(sortedPeriods[i + 1].id);
        setSelectedYear(sortedPeriods[i + 1].year);
      }
    },
    onReport: k => {
      setStmtTab(k);
      setStep("statements");
    },
    onLibrary: () => setStep("library"),
    onZakat: () => setStep("zakat"),
    onNavHome: () => setStep("home"),
    onCompanies: () => setScreen("companies"),
    onUpload: () => setStep("upload")
  }), step === "library" && active && /*#__PURE__*/React.createElement(window.V12Library, {
    company: active,
    canUpload: !readOnly,
    onBack: () => setStep("home"),
    onPick: k => {
      setStmtTab(k);
      setStep("statements");
    },
    onZakat: () => setStep("zakat"),
    onNavHome: () => setStep("home"),
    onCompanies: () => setScreen("companies"),
    onUpload: () => setStep("upload")
  }), migrating && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 14,
      marginBottom: 12,
      textAlign: "center",
      color: GOLD,
      fontWeight: 700
    }
  }, "\u062C\u0627\u0631\u0650 \u062A\u0631\u0642\u064A\u0629 \u0628\u0646\u064A\u0629 \u0627\u0644\u0628\u064A\u0627\u0646\u0627\u062A \u0644\u062A\u062D\u0645\u0651\u0644 \u0639\u062F\u062F \u0634\u0647\u0648\u0631 \u063A\u064A\u0631 \u0645\u062D\u062F\u0648\u062F\u2026 \u0644\u0627 \u062A\u063A\u0644\u0642 \u0627\u0644\u0635\u0641\u062D\u0629."), step === "upload" && !readOnly && /*#__PURE__*/React.createElement("div", null, draftBar(), /*#__PURE__*/React.createElement(SectionTitle, {
    icon: Upload,
    sub: "\u0627\u0631\u0641\u0639 \u0645\u064A\u0632\u0627\u0646 \u0634\u0647\u0631 \u0648\u0627\u062D\u062F\u060C \u0623\u0648 \u0639\u062F\u0629 \u0645\u0644\u0641\u0627\u062A \u062F\u0641\u0639\u0629 \u0648\u0627\u062D\u062F\u0629 (\u0643\u0644 \u0645\u0644\u0641 = \u0634\u0647\u0631) \u0648\u0633\u064A\u0648\u0632\u0651\u0639\u0647\u0627 \u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627"
  }, "\u0631\u0641\u0639 \u0641\u062A\u0631\u0629 \u062C\u062F\u064A\u062F\u0629"), batchBusy && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 16,
      marginBottom: 12,
      textAlign: "center",
      color: GOLD,
      fontWeight: 600
    }
  }, "\u062C\u0627\u0631\u0650 \u0631\u0641\u0639 \u0648\u0645\u0639\u0627\u0644\u062C\u0629 \u0627\u0644\u0645\u0644\u0641\u0627\u062A\u2026"), active && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 14,
      marginBottom: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 13.5,
      color: INK,
      marginBottom: 4
    }
  }, "\u0637\u0631\u064A\u0642\u0629 \u062D\u0633\u0627\u0628 \u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0628\u0636\u0627\u0639\u0629 \u0627\u0644\u0645\u0628\u0627\u0639\u0629"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 10.5,
      color: "#64748B",
      marginBottom: 8,
      lineHeight: 1.6
    }
  }, "\u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0628\u064A\u062D\u062F\u062F \u0627\u0644\u0637\u0631\u064A\u0642\u0629 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627 \u0645\u0646 \u0627\u0644\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0641\u0648\u0639 (\u0645\u0628\u0627\u0634\u0631 \u0644\u0648 \u0641\u064A\u0647 \u062D\u0633\u0627\u0628 \u062A\u0643\u0644\u0641\u0629 \u0628\u0636\u0627\u0639\u0629 \u0645\u0628\u0627\u0639\u0629 \u0628\u0631\u0635\u064A\u062F \u0641\u0639\u0644\u064A\u060C \u0648\u0625\u0644\u0627 \u0628\u0627\u0644\u0645\u0639\u0627\u062F\u0644\u0629: \u0645\u062E\u0632\u0648\u0646 \u0623\u0648\u0644 + \u0645\u0634\u062A\u0631\u064A\u0627\u062A \u2212 \u0645\u062E\u0632\u0648\u0646 \u0622\u062E\u0631) \u2014 \u0648\u062F\u0647 \u0645\u0645\u0643\u0646 \u064A\u062E\u062A\u0644\u0641 \u0645\u0646 \u0634\u0647\u0631 \u0644\u0644\u062A\u0627\u0646\u064A \u062D\u0633\u0628 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645\u0629 \u0641\u064A \u0643\u0644 \u0645\u064A\u0632\u0627\u0646. \u0644\u0648 \u0639\u0627\u064A\u0632 \u062A\u062B\u0628\u0651\u062A \u0637\u0631\u064A\u0642\u0629 \u0648\u0627\u062D\u062F\u0629 \u0644\u0643\u0644 \u0634\u0647\u0648\u0631 \u0627\u0644\u0634\u0631\u0643\u0629 \u062F\u064A (\u0639\u0634\u0627\u0646 \u0645\u062A\u0628\u0642\u0627\u0634 \u0645\u062A\u0630\u0628\u0630\u0628\u0629)\u060C \u0627\u062E\u062A\u0627\u0631\u0647\u0627 \u0647\u0646\u0627."), /*#__PURE__*/React.createElement(Select, {
    value: active.cogsMethod || "auto",
    disabled: readOnly,
    onChange: e => patchCompany({
      cogsMethod: e.target.value === "auto" ? "" : e.target.value
    })
  }, /*#__PURE__*/React.createElement("option", {
    value: "auto"
  }, "\u062A\u0644\u0642\u0627\u0626\u064A (\u062D\u0633\u0628 \u0643\u0644 \u0645\u064A\u0632\u0627\u0646)"), /*#__PURE__*/React.createElement("option", {
    value: "direct"
  }, "\u0645\u0628\u0627\u0634\u0631 \u2014 \u0645\u0646 \u062D\u0633\u0627\u0628\u0627\u062A \u062A\u0643\u0644\u0641\u0629 \u0627\u0644\u0628\u0636\u0627\u0639\u0629 \u0627\u0644\u0645\u0628\u0627\u0639\u0629 \u0628\u0627\u0644\u0645\u064A\u0632\u0627\u0646"), /*#__PURE__*/React.createElement("option", {
    value: "formula"
  }, "\u063A\u064A\u0631 \u0645\u0628\u0627\u0634\u0631 \u2014 \u0628\u0627\u0644\u0645\u0639\u0627\u062F\u0644\u0629 (\u0645\u062E\u0632\u0648\u0646 \u0623\u0648\u0644 + \u0645\u0634\u062A\u0631\u064A\u0627\u062A \u2212 \u0645\u062E\u0632\u0648\u0646 \u0622\u062E\u0631)"))), /*#__PURE__*/React.createElement(UploadZone, {
    title: "\u0631\u0641\u0639 \u0645\u064A\u0632\u0627\u0646 \u0645\u0631\u0627\u062C\u0639\u0629",
    onFile: onFile,
    onFiles: onFiles,
    fileName: file
  }), (mode === "tree" || mode === "flatTree") && parsedTree && /*#__PURE__*/React.createElement(TreeConfirm, {
    parsed: parsedTree,
    rawRows: rawRowsFlat,
    tree: mode === "tree" ? treeMap : null,
    onRemap: t => {
      setTreeMap(t);
      const np = buildTreeRows(rawRowsFlat, t);
      setParsedTree(np);
    },
    onConfirm: confirmTree,
    onFallback: () => {
      setMode("flat");
      setMapping(detectFlatColumns(rawRowsFlat) || {
        headerRow: 0,
        code: 0,
        name: 1,
        debit: 2,
        credit: 3
      });
    }
  }), mode === "flat" && rawRowsFlat && mapping && /*#__PURE__*/React.createElement(MappingConfirm, {
    rawRows: rawRowsFlat,
    mapping: mapping,
    setMapping: setMapping,
    onConfirm: confirmFlat
  }), sortedPeriods.length > 0 && !readOnly && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 24
    }
  }, /*#__PURE__*/React.createElement("button", {
    onClick: reapplyGlobalClassifications,
    disabled: reapplyBusy,
    style: {
      display: "flex",
      alignItems: "center",
      gap: 6,
      background: "#fff",
      color: INK,
      border: `1px solid ${RULE}`,
      borderRadius: 8,
      padding: "8px 12px",
      fontSize: 12.5,
      cursor: reapplyBusy ? "default" : "pointer",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  }, /*#__PURE__*/React.createElement(RefreshCw, {
    size: 13
  }), " ", reapplyBusy ? "جارِ التحديث…" : "إعادة تطبيق آخر تصنيف على كل الفترات"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 10.5,
      color: "#64748B",
      marginTop: 6,
      lineHeight: 1.6
    }
  }, "\u0644\u0648 \u0639\u062F\u0651\u0644\u062A \u062A\u0635\u0646\u064A\u0641 \u062D\u0633\u0627\u0628 \u0623\u0628 \u0645\u0646 \u0634\u0627\u0634\u0629 \u0627\u0644\u062A\u0635\u0646\u064A\u0641\u060C \u0628\u064A\u0646\u062A\u0634\u0631 \u062A\u0644\u0642\u0627\u0626\u064A\u064B\u0627 \u0644\u0643\u0644 \u0627\u0644\u0641\u062A\u0631\u0627\u062A \u0627\u0644\u0642\u062F\u064A\u0645\u0629 \u0648\u0627\u0644\u062C\u062F\u064A\u062F\u0629. \u0627\u0633\u062A\u062E\u062F\u0645 \u0627\u0644\u0632\u0631 \u062F\u0647 \u0644\u0648 \u062D\u0627\u0628\u0628 \u062A\u062A\u0623\u0643\u062F \u0625\u0646 \u0643\u0644 \u0627\u0644\u0645\u0648\u0627\u0632\u064A\u0646 \u0645\u0637\u0627\u0628\u0642\u0629 \u0644\u0622\u062E\u0631 \u062A\u0635\u0646\u064A\u0641 \u0645\u062D\u0641\u0648\u0638.")), sortedPeriods.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 24
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      marginBottom: 10,
      color: INK,
      fontSize: 14
    }
  }, "\u0627\u0644\u0645\u0648\u0627\u0632\u064A\u0646 \u0627\u0644\u0645\u0631\u0641\u0648\u0639\u0629 (", sortedPeriods.length, ")"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
      gap: 10
    }
  }, sortedPeriods.map(p => {
    const pf = computeFigures(p.rows, 0, active?.cogsMethod);
    return /*#__PURE__*/React.createElement(Card, {
      key: p.id,
      style: {
        padding: 12
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        marginBottom: 6
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontWeight: 700,
        fontSize: 13.5,
        color: INK
      }
    }, MONTH_NAMES[p.month - 1], " ", p.year), p.cumulative !== false && /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 8.5,
        background: "#EEF3FC",
        color: GREEN_INK,
        borderRadius: 10,
        padding: "1px 6px"
      }
    }, "\u062A\u0631\u0627\u0643\u0645\u064A")), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 10.5,
        color: "#5A6A80",
        marginBottom: 8
      }
    }, p.rows.length, " \u062D\u0633\u0627\u0628 \xB7 \u0645\u0628\u064A\u0639\u0627\u062A ", fmt(pf.grossSales)), !readOnly && /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: 6
      }
    }, /*#__PURE__*/React.createElement("button", {
      onClick: () => startEditPeriod(p),
      style: {
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        background: "#fff",
        color: INK,
        border: `1px solid ${RULE}`,
        borderRadius: 6,
        padding: "5px",
        fontSize: 11,
        cursor: "pointer",
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
      }
    }, /*#__PURE__*/React.createElement(Pencil, {
      size: 11
    }), " \u062A\u0639\u062F\u064A\u0644"), isOwner && /*#__PURE__*/React.createElement("button", {
      onClick: () => {
        if (confirm(`حذف ميزان ${MONTH_NAMES[p.month - 1]} ${p.year}؟`)) deletePeriod(p.id);
      },
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#fff",
        color: RED_INK,
        border: `1px solid ${RULE}`,
        borderRadius: 6,
        padding: "5px 8px",
        cursor: "pointer"
      }
    }, /*#__PURE__*/React.createElement(Trash2, {
      size: 11
    }))));
  }))), isOwner && availableYears.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 24
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      marginBottom: 8,
      color: INK,
      fontSize: 14
    }
  }, "\u0623\u0631\u0634\u0641\u0629 \u0627\u0644\u0633\u0646\u0648\u0627\u062A \u0627\u0644\u0645\u0646\u062A\u0647\u064A\u0629"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 11,
      color: "#64748B",
      marginBottom: 10
    }
  }, "\u0644\u0645\u0627 \u0627\u0644\u0633\u0646\u0629 \u062A\u062E\u0644\u0635\u060C \u062A\u0642\u062F\u0631 \u062A\u0623\u0631\u0634\u0641\u0647\u0627 \u0641\u062A\u062A\u0634\u0627\u0644 \u0645\u0646 \u0627\u0644\u0642\u0648\u0627\u0626\u0645 \u0627\u0644\u0646\u0634\u0637\u0629 \u0648\u062A\u0641\u0636\u0644 \u0645\u062D\u0641\u0648\u0638\u0629\u060C \u0648\u062A\u0631\u062C\u0651\u0639\u0647\u0627 \u0641\u064A \u0623\u064A \u0648\u0642\u062A."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      flexWrap: "wrap"
    }
  }, availableYears.map(yr => /*#__PURE__*/React.createElement("button", {
    key: yr,
    onClick: () => archiveYear(yr),
    style: {
      display: "flex",
      alignItems: "center",
      gap: 6,
      background: "#fff",
      color: INK,
      border: `1px solid ${RULE}`,
      borderRadius: 8,
      padding: "8px 12px",
      fontSize: 12.5,
      cursor: "pointer",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  }, "\uD83D\uDCE6 \u0623\u0631\u0634\u0641\u0629 \u0633\u0646\u0629 ", yr, " (", periods.filter(p => p.year === yr).length, " \u0634\u0647\u0631)")))), archives.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 22
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      marginBottom: 8,
      color: GOLD,
      fontSize: 14
    }
  }, "\uD83D\uDCDA \u0627\u0644\u0623\u0631\u0634\u064A\u0641 (", archives.length, ")"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))",
      gap: 10
    }
  }, archives.slice().sort((a, b) => b.year - a.year).map(a => /*#__PURE__*/React.createElement(Card, {
    key: a.id,
    style: {
      padding: 12
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 14,
      color: INK
    }
  }, "\u0633\u0646\u0629 ", a.year), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 10.5,
      color: "#5A6A80",
      margin: "4px 0 8px"
    }
  }, a.count || 0, " \u0634\u0647\u0631 \xB7 \u0623\u064F\u0631\u0634\u0641\u062A ", new Date(a.archivedAt).toLocaleDateString("ar-EG")), isOwner && /*#__PURE__*/React.createElement("button", {
    onClick: () => restoreArchive(a.id),
    style: {
      width: "100%",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: 5,
      background: INK,
      color: CREAM,
      border: "none",
      borderRadius: 7,
      padding: "7px",
      fontSize: 11.5,
      cursor: "pointer",
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif"
    }
  }, /*#__PURE__*/React.createElement(RefreshCw, {
    size: 11
  }), " \u0627\u0633\u062A\u0631\u062C\u0627\u0639")))))), step === "upload" && readOnly && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 30,
      textAlign: "center",
      color: "#5A6A80"
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u0628\u064A\u0627\u0646\u0627\u062A \u0645\u0631\u0641\u0648\u0639\u0629 \u0644\u0647\u0630\u0647 \u0627\u0644\u0634\u0631\u0643\u0629 \u0628\u0639\u062F\u060C \u0648\u0635\u0644\u0627\u062D\u064A\u062A\u0643 \u0647\u0646\u0627 \u0645\u0634\u0627\u0647\u062F\u0629 \u0641\u0642\u0637."), step === "classify" && (draftParsed || draftRows) && /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement(SectionTitle, {
    icon: ClipboardList,
    sub: draftParsed ? "صنّف الحسابات الرئيسية فقط — الباقي يتظبط تلقائيًا" : "راجع التصنيف المقترح لكل حساب وعدّله إذا لزم الأمر"
  }, "\u062A\u0635\u0646\u064A\u0641 \u0627\u0644\u062D\u0633\u0627\u0628\u0627\u062A"), /*#__PURE__*/React.createElement(SavePeriodBar, {
    year: draftYear,
    setYear: setDraftYear,
    month: draftMonth,
    setMonth: setDraftMonth,
    openingInv: draftOpeningInv,
    setOpeningInv: setDraftOpeningInv,
    onSave: finalizeDraft,
    isNew: draftIsNew
  }), draftParsed ? /*#__PURE__*/React.createElement(ParentClassify, {
    parsed: draftParsed,
    classMap: draftClassMap,
    setClassMap: setDraftClassMap,
    savedMap: savedClass,
    onNext: finalizeDraft,
    nextLabel: draftIsNew ? "حفظ الفترة والانتقال للقوائم" : "حفظ التعديلات"
  }) : /*#__PURE__*/React.createElement(ClassifyTable, {
    rows: draftRows,
    setRows: setDraftRows,
    onNext: finalizeDraft,
    nextLabel: draftIsNew ? "حفظ الفترة والانتقال للقوائم" : "حفظ التعديلات"
  })), step === "classify" && !draftParsed && !draftRows && /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 30,
      textAlign: "center",
      color: "#5A6A80"
    }
  }, "\u0627\u062E\u062A\u0631 \u0641\u062A\u0631\u0629 \u0645\u0646 \u0627\u0644\u0642\u0627\u0626\u0645\u0629 \u0641\u0648\u0642 \u0623\u0648 \u0627\u0631\u0641\u0639 \u0641\u062A\u0631\u0629 \u062C\u062F\u064A\u062F\u0629 \u0623\u0648\u0644\u0627\u064B."), step === "statements" && active && /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      marginBottom: 8,
      position: "sticky",
      top: 96,
      zIndex: 20,
      background: CREAM,
      paddingTop: 2,
      paddingBottom: 4
    },
    className: "no-print v12sticky"
  }, /*#__PURE__*/React.createElement(window.V13TabBar, {
    stmtTab: stmtTab,
    setStmtTab: setStmtTab
  }), /*#__PURE__*/React.createElement(window.V12ReportBar, {
    title: ((STMT_TABS.find(t => t.key === stmtTab) || {}).label) || "التقرير",
    companyName: active ? active.name : "",
    periodLabel: activePeriod ? MONTH_NAMES[activePeriod.month - 1] + " " + activePeriod.year : "",
    compareOn: stmtTab === "compare",
    onBack: () => setStep("home"),
    onOpenLibrary: () => setStep("library"),
    onToggleCompare: () => setStmtTab(stmtTab === "compare" ? "income_monthly" : "compare")
  }, /*#__PURE__*/React.createElement(ExportBtns, {
    companyName: active.name,
    pdfTarget: {
      home: "print-home",
      income_monthly: "print-income",
      income_annual: "print-income",
      balance: "print-balance",
      equity: "print-equity",
      debtors_top: "print-debtors",
      debtors_compare: "print-debtors-compare",
      customers_suppliers: "print-cs",
      expense_review: "print-exp",
      branch_income: "print-branch",
      trial: "print-trial",
      partners: "print-partners",
      fixed_assets: "print-fixed",
      profit_dist: "print-dist",
      compare: "print-compare"
    }[stmtTab] || null,
    pdfKey: {
      home: "home",
      income_monthly: "income_monthly",
      income_annual: "income_annual",
      balance: "balance",
      customers_suppliers: "customers_suppliers",
      partners: "partners",
      /* 9.8: زرار «تصدير PDF» في شاشة توزيع الأرباح كان بيروح للمسار القديم
         (تصوير الجدول المعروض) فبيطلع الشكل القديم ومقطوع على الموبايل.
         دلوقتي بيروح لنفس مستند PdDist بتاع التصدير المتعدد. */
      profit_dist: "profit_dist"
    }[stmtTab] || null,
    buildPdfItems: (which, monthId) => {
      const p = monthId ? sortedPeriods.find(x => x.id === monthId) : activePeriod;
      const mLabel = p ? `${MONTH_NAMES[p.month - 1]} ${p.year}` : "";
      const mFig = p ? periodFigures(sortedPeriods, p, yearOpeningInvOf(p.year), active?.cogsMethod) : null;
      const bFig = p ? balanceFiguresOf(p) : null;
      const items = [];
      if (which.includes("home")) items.push({
        landscape: true,
        // لوحة القيادة صفحة واحدة: ١٢ شهر + صف الإجمالي + الملاحظات. لو زادت
        // شوية بنصغّرها لحد ٢٥٪ بدل ما صف الإجمالي ينقسم على صفحتين.
        fitMin: 0.75,
        title: `لوحة القيادة ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(HomeDashboard, {
          doc: true,
          company: active,
          periods: sortedPeriods,
          year: selectedYear,
          setYear: () => {},
          availableYears: availableYears.length ? availableYears : [selectedYear]
        })
      });
      if (which.includes("income_monthly") && mFig) items.push({
        /* 9.9: قائمة الدخل جدول طويل ضيق (٤ أعمدة) — بتطلع عمودية تملأ الورقة،
           والأفقية كانت بتسيب فراغ كبير على الجنبين. الاتجاه جزء من هوية التقرير. */
        landscape: false,
        doc: true,
        title: `قائمة دخل شهر ${mLabel} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(DetailedIncomeStatement, {
          doc: true,
          f: mFig,
          title: "\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062F\u062E\u0644 \u0627\u0644\u0634\u0647\u0631\u064A\u0629",
          periodLabel: mLabel,
          sourceLabel: `من واقع ميزان مراجعة شهر ${mLabel}`,
          companyName: active.name
        })
      });
      if (which.includes("income_annual") && annualFigures) items.push({
        /* 9.9: زي الشهرية — قائمة الدخل السنوي عمودية */
        landscape: false,
        doc: true,
        title: `قائمة الدخل السنوي ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(DetailedIncomeStatement, {
          doc: true,
          f: annualFigures,
          title: "\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062F\u062E\u0644 \u0627\u0644\u0633\u0646\u0648\u064A\u0629",
          periodLabel: annualPeriodLabel,
          sourceLabel: annualSourceLabel,
          companyName: active.name,
          partners: partners
        })
      });
      if (which.includes("balance") && bFig) items.push({
        /* 10.1: المركز المالي طولي زي ما المستخدم طلب */
        landscape: false,
        fitMin: 0.8,
        fillWidth: true,
        fillPages: true,
        title: `المركز المالي شهر ${mLabel} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(BalanceSheet, {
          doc: true,
          f: bFig,
          periodLabel: `كما في نهاية ${mLabel}`,
          companyName: active.name,
          readOnly: true
        })
      });
      if (which.includes("debtors_top")) items.push({
        landscape: true,
        title: `أكبر العملاء مديونية ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(TopDebtorsReport, {
          periods: sortedPeriods,
          year: selectedYear,
          companyName: active.name,
          topN: topDebtorsN
        })
      });
      if (which.includes("debtors_compare")) {
        const cmp = topDebtorsCompareReport(sortedPeriods, compareKeyA, compareKeyB, topDebtorsN);
        items.push({
          landscape: true,
          title: `مقارنة أكبر العملاء مديونية ${cmp.labelA} مقابل ${cmp.labelB} لشركة ${active.name}`,
          element: /*#__PURE__*/React.createElement(TopDebtorsCompareReport, {
            periods: sortedPeriods,
            companyName: active.name,
            keyA: compareKeyA,
            keyB: compareKeyB,
            topN: topDebtorsN,
            readOnly: true
          })
        });
      }
      if (which.includes("customers_suppliers")) items.push({
        landscape: false,
        title: `كشف أرصدة العملاء والموردين ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(CustomersSuppliersReport, {
          periods: sortedPeriods,
          year: selectedYear,
          companyName: active.name,
          which: "both",
          doc: true,
          printIdOverride: "print-cs-both"
        })
      });
      if (which.includes("cs_customers_only")) items.push({
        landscape: false,
        title: `كشف أرصدة العملاء ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(CustomersSuppliersReport, {
          periods: sortedPeriods,
          year: selectedYear,
          companyName: active.name,
          which: "customers",
          doc: true,
          printIdOverride: "print-cs-customers"
        })
      });
      if (which.includes("cs_suppliers_only")) items.push({
        landscape: false,
        title: `كشف أرصدة الموردين ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(CustomersSuppliersReport, {
          periods: sortedPeriods,
          year: selectedYear,
          companyName: active.name,
          which: "suppliers",
          doc: true,
          printIdOverride: "print-cs-suppliers"
        })
      });
      if (which.includes("expense_review")) items.push({
        landscape: true,
        title: `مقارنة المصروفات بالمبيعات ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(ExpenseVsSalesReport, {
          periods: sortedPeriods,
          year: selectedYear,
          companyName: active.name
        })
      });
      if (which.includes("branch_income")) items.push({
        landscape: true,
        title: `قائمة الدخل حسب الفرع ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(BranchIncomeReport, {
          periods: sortedPeriods,
          year: selectedYear,
          companyName: active.name,
          branchSettings: active.branchSettings,
          setBranchSettings: () => {},
          readOnly: true
        })
      });
      if (which.includes("profit_dist")) items.push({
        landscape: true,
        title: `قائمة توزيع الأرباح ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(ProfitDistribution, {
          dist: profitDist.dist,
          capitalRows: [],
          splits: profitSplits,
          onSaveSplits: () => {},
          companyName: active.name,
          yearLabel: selectedYear,
          upToLabel: profitDist.upTo,
          readOnly: true,
          zakatNote: zakatNote,
          hasZakat: !!zakatLive
        })
      });
      if (which.includes("fixed_assets")) items.push({
        landscape: true,
        title: `الأصول الثابتة وحركتها ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(FixedAssetsReport, {
          m: fixedAssets,
          companyName: active.name,
          yearLabel: selectedYear
        })
      });
      if (which.includes("partners")) items.push({
        landscape: true,
        title: `أرباح وزكاة الشركاء ${selectedYear} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(PartnersReport, {
          doc: true,
          report: partnersReport,
          prev: prevPartnersReport,
          prevYear: prevYear,
          companyName: active.name,
          yearLabel: selectedYear,
          adjustments: partnerAdj,
          setAdjustments: () => {},
          readOnly: true,
          hasZakat: !!zakatLive,
          zakatNote: zakatNote,
          zakatYearOk: zakatOkFor(selectedYear),
          prevZakatOk: zakatOkFor(prevYear)
        })
      });
      if (which.includes("trial") && p) items.push({
        landscape: true,
        title: `ميزان المراجعة شهر ${mLabel} لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(TrialBalanceView, {
          rows: p.rows,
          periodLabel: mLabel,
          companyName: active.name,
          readOnly: true
        })
      });
      if (which.includes("zakat") && active.zakat && active.zakat.rows) items.push({
        landscape: false,
        title: `حساب الزكاة لشركة ${active.name}`,
        element: /*#__PURE__*/React.createElement(ZakatModule, {
          data: {
            ...active.zakat,
            profitSplit: profitSplits
          },
          setData: () => {},
          readOnly: true,
          savedClass: savedClass,
          companyName: active.name
        })
      });
      return items;
    },
    /* 10.2: نفس التقارير بس مرسومة بالكود في jsPDF — نص حقيقي + تحميل مباشر */
    buildCodePdf: async (which, monthId) => {
      /* 10.3: كل تقرير ليه مولّد نصي بالكود بقى بينزل PDF على طول من غير نافذة طباعة */
      const supported = ["home", "income_monthly", "income_annual", "balance", "debtors_top", "debtors_compare", "customers_suppliers", "cs_customers_only", "cs_suppliers_only", "expense_review", "trial", "branch_income", "partners", "fixed_assets", "zakat", "profit_dist", "equity"];
      if (which.some(k => !supported.includes(k))) return null;
      const p = monthId ? sortedPeriods.find(x => x.id === monthId) : activePeriod;
      const mLabel = p ? `${MONTH_NAMES[p.month - 1]} ${p.year}` : "";
      const mFig = p ? periodFigures(sortedPeriods, p, yearOpeningInvOf(p.year), active?.cogsMethod) : null;
      await loadPdfEngine();
      let doc = null;
      const add = fn => {
        doc = fn(doc);
      };
      if (which.includes("home")) {
        const yPs = sortedPeriods.filter(x => x.year === selectedYear).sort((a, b) => a.month - b.month);
        const openInv = yPs.length ? yPs[0].openingInventory || 0 : 0;
        const monthly = MONTH_NAMES.map((name, i) => {
          const pp = yPs.find(x => x.month === i + 1);
          if (!pp) return {
            name,
            empty: true
          };
          return {
            name,
            empty: false,
            ...periodFigures(sortedPeriods, pp, openInv, active.cogsMethod)
          };
        });
        const activeMonths = monthly.filter(x => !x.empty);
        const annual = yearFigures(sortedPeriods, selectedYear, openInv, active.cogsMethod);
        const perf = monthlyPerformanceNotes(monthly, activeMonths, annual);
        if (annual) add(d => buildHomePdf({
          doc: d,
          appendPage: !!d,
          company: active,
          year: selectedYear,
          monthly,
          activeMonths,
          annual,
          notes: perf.notes,
          recs: perf.recs
        }));
      }
      if (which.includes("income_monthly") && mFig) add(d => buildIncomePdf({
        doc: d,
        appendPage: !!d,
        f: mFig,
        title: "قائمة الدخل الشهرية",
        periodLabel: mLabel,
        sourceLabel: `من واقع ميزان مراجعة شهر ${mLabel}`,
        companyName: active.name
      }));
      /* 10.3: ربط باقي التقارير بالمولّد النصي — زرار PDF بينزل على طول */
      if (which.includes("balance") && typeof buildBalancePdf === "function") {
        const bf = activePeriod ? balanceFiguresOf(activePeriod) : null;
        if (bf) add(d => buildBalancePdf({
          doc: d,
          appendPage: !!d,
          f: bf,
          companyName: active.name,
          periodLabel: `كما في نهاية ${mLabel}`
        }));
      }
      if (which.includes("debtors_top") && typeof buildDebtorsTopPdf === "function") {
        const dt = topDebtorsReport(sortedPeriods, selectedYear, topDebtorsN);
        if (dt) add(d => buildDebtorsTopPdf({
          doc: d,
          appendPage: !!d,
          report: dt,
          companyName: active.name,
          year: selectedYear
        }));
      }
      if (which.includes("debtors_compare") && typeof buildDebtorsComparePdf === "function") {
        const cmp2 = topDebtorsCompareReport(sortedPeriods, compareKeyA, compareKeyB, topDebtorsN);
        if (cmp2) add(d => buildDebtorsComparePdf({
          doc: d,
          appendPage: !!d,
          cmp: cmp2,
          companyName: active.name
        }));
      }
      if (which.includes("customers_suppliers") || which.includes("cs_customers_only") || which.includes("cs_suppliers_only")) {
        const cs2 = customersSuppliersReport(sortedPeriods, selectedYear);
        if (cs2 && cs2.groups) {
          const g2 = cs2.groups;
          const wantC = which.includes("customers_suppliers") || which.includes("cs_customers_only");
          const wantS = which.includes("customers_suppliers") || which.includes("cs_suppliers_only");
          if (wantC) add(d => buildCustomersPdf({
            doc: d,
            appendPage: !!d,
            groups: {
              customerDebt: g2.customerDebt,
              customerPrepaid: g2.customerPrepaid
            },
            companyName: active.name,
            asOfLabel: cs2.asOfLabel,
            side: "customers"
          }));
          if (wantS) add(d => buildCustomersPdf({
            doc: d,
            appendPage: !!d,
            groups: {
              customerDebt: g2.supplierDebt,
              customerPrepaid: g2.supplierPrepaid
            },
            companyName: active.name,
            asOfLabel: cs2.asOfLabel,
            side: "suppliers"
          }));
        }
      }
      if (which.includes("expense_review") && typeof buildExpenseReviewPdf === "function") {
        const er = expenseVsSalesReport(sortedPeriods, selectedYear, null);
        if (er && (er.rows || []).length) add(d => buildExpenseReviewPdf({
          doc: d,
          appendPage: !!d,
          rep: er,
          companyName: active.name,
          year: selectedYear
        }));
      }
      if (which.includes("profit_dist") && profitDist && profitDist.dist && profitDist.dist.totals && typeof buildProfitDistPdf === "function") add(d => buildProfitDistPdf({
        doc: d,
        appendPage: !!d,
        dist: profitDist.dist,
        upTo: profitDist.upTo,
        companyName: active.name,
        year: selectedYear
      }));
      if (which.includes("equity") && activePeriod && figures && typeof buildEquityPdf === "function") add(d => buildEquityPdf({
        doc: d,
        appendPage: !!d,
        rows: activePeriod.rows,
        opening: active.opening || {},
        f: figures,
        profitClosed: !!(balanceFigures && balanceFigures.profitClosed),
        periodLabel: monthlyPeriodLabel,
        companyName: active.name,
        year: selectedYear
      }));
      if (which.includes("fixed_assets") && fixedAssets && !fixedAssets.empty && typeof buildFixedAssetsPdf === "function") add(d => buildFixedAssetsPdf({
        doc: d,
        appendPage: !!d,
        fa: fixedAssets,
        companyName: active.name,
        year: selectedYear
      }));
      if (which.includes("zakat") && zakatLive && typeof buildZakatPdf === "function") add(d => buildZakatPdf({
        doc: d,
        appendPage: !!d,
        zk: zakatLive,
        companyName: active.name,
        year: selectedYear
      }));
      if (which.includes("trial") && activePeriod && typeof buildTrialPdf === "function") add(d => buildTrialPdf({
        doc: d,
        appendPage: !!d,
        rows: activePeriod.rows || [],
        companyName: active.name,
        periodLabel: mLabel
      }));
      if (which.includes("branch_income") && typeof buildBranchIncomePdf === "function") {
        const bs = active.branchSettings || {};
        const brep = branchIncomeReport(sortedPeriods, selectedYear, bs.map || {}, bs.split || {});
        if (brep && brep.hasData) add(d => buildBranchIncomePdf({
          doc: d,
          appendPage: !!d,
          rep: brep,
          companyName: active.name,
          year: selectedYear
        }));
      }
      if (which.includes("partners") && partnersReport) add(d => buildPartnersPdf({
        doc: d,
        appendPage: !!d,
        rep: partnersReport,
        companyName: active.name,
        year: selectedYear
      }));
      if (which.includes("income_annual") && annualFigures) add(d => buildIncomePdf({
        doc: d,
        appendPage: !!d,
        f: annualFigures,
        title: "قائمة الدخل السنوية",
        periodLabel: annualPeriodLabel,
        sourceLabel: annualSourceLabel,
        companyName: active.name,
        partners: partners
      }));
      return doc;
    },
    pdfName: stmtTab === "home" ? `لوحة القيادة ${selectedYear} لشركة ${active.name}` : stmtTab === "income_monthly" ? `قائمة دخل شهر ${activePeriod ? MONTH_NAMES[activePeriod.month - 1] + " " + activePeriod.year : ""} لشركة ${active.name}` : stmtTab === "income_annual" ? `قائمة الدخل السنوي ${selectedYear} لشركة ${active.name}` : stmtTab === "balance" ? `المركز المالي شهر ${activePeriod ? MONTH_NAMES[activePeriod.month - 1] + " " + activePeriod.year : ""} لشركة ${active.name}` : stmtTab === "equity" ? `التغير في حقوق الملكية شهر ${activePeriod ? MONTH_NAMES[activePeriod.month - 1] + " " + activePeriod.year : ""} لشركة ${active.name}` : stmtTab === "debtors_top" ? `أكبر العملاء مديونية ${selectedYear} لشركة ${active.name}` : stmtTab === "debtors_compare" ? `مقارنة أكبر العملاء مديونية لشركة ${active.name}` : stmtTab === "customers_suppliers" ? `كشف أرصدة العملاء والموردين ${selectedYear} لشركة ${active.name}` : stmtTab === "expense_review" ? `مقارنة المصروفات بالمبيعات ${selectedYear} لشركة ${active.name}` : stmtTab === "branch_income" ? `قائمة الدخل حسب الفرع ${selectedYear} لشركة ${active.name}` : stmtTab === "profit_dist" ? `قائمة توزيع الأرباح ${selectedYear} لشركة ${active.name}` : stmtTab === "fixed_assets" ? `الأصول الثابتة وحركتها ${selectedYear} لشركة ${active.name}` : stmtTab === "partners" ? `أرباح وزكاة الشركاء ${selectedYear} لشركة ${active.name}` : stmtTab === "trial" ? `ميزان المراجعة شهر ${activePeriod ? MONTH_NAMES[activePeriod.month - 1] + " " + activePeriod.year : ""} لشركة ${active.name}` : `تقرير لشركة ${active.name}`,
    availableMonths: sortedPeriods.map(p => ({
      id: p.id,
      label: `${MONTH_NAMES[p.month - 1]} ${p.year}`
    })),
    exportData: (which, monthSel) => {
      const chosen = monthSel === "all" ? sortedPeriods : sortedPeriods.filter(p => p.id === monthSel);
      const monthlyList = chosen.map(p => ({
        f: periodFigures(sortedPeriods, p, yearOpeningInvOf(p.year), active?.cogsMethod),
        rows: p.rows,
        label: `${MONTH_NAMES[p.month - 1]} ${p.year}`
      }));
      exportWorkbook({
        company: active,
        periods: sortedPeriods,
        companyName: active.name,
        monthlyList,
        annual: annualFigures,
        periodLabel: `${selectedYear}`,
        balanceF: balanceFigures,
        balanceLabel: activePeriod ? `كما في نهاية ${MONTH_NAMES[activePeriod.month - 1]} ${activePeriod.year}` : "",
        latest: balanceFigures,
        year: selectedYear,
        zakatDue: computeZakatTotal({
          ...active.zakat,
          profitSplit: profitSplits
        }),
        zakatData: active.zakat ? {
          ...active.zakat,
          profitSplit: profitSplits
        } : active.zakat,
        partners,
        partnersReport,
        fixedAssets,
        profitDist: profitDist.dist,
        topDebtorsN,
        compareKeyA,
        compareKeyB,
        branchSettings: active.branchSettings,
        which
      });
    }
  }))), (stmtTab === "income_monthly" || stmtTab === "balance" || stmtTab === "equity" || stmtTab === "trial") && sortedPeriods.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      alignItems: "center",
      marginBottom: 14,
      flexWrap: "wrap"
    },
    className: "no-print"
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 12.5,
      color: "#45566B",
      fontWeight: 600
    }
  }, "\u0627\u062E\u062A\u0631 \u0627\u0644\u0634\u0647\u0631:"), /*#__PURE__*/React.createElement(Select, {
    value: activePeriodId || (activePeriod ? activePeriod.id : ""),
    onChange: e => {
      const p = sortedPeriods.find(x => x.id === e.target.value);
      if (p) {
        setActivePeriodId(p.id);
        setSelectedYear(p.year);
      }
    },
    style: {
      minWidth: 160
    }
  }, sortedPeriods.map(p => /*#__PURE__*/React.createElement("option", {
    key: p.id,
    value: p.id
  }, MONTH_NAMES[p.month - 1], " ", p.year)))), (stmtTab === "income_monthly" || stmtTab === "income_annual" || stmtTab === "balance") && sortedPeriods.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "no-print",
    style: { marginBottom: 12 }
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      setCmpInit(c => ({ kind: stmtTab === "balance" ? "balance" : "income", basis: stmtTab === "income_annual" ? "year" : "month", n: c.n + 1 }));
      setStmtTab("compare");
    },
    style: { padding: "8px 14px", borderRadius: 12, border: "1px solid #1B4A93", background: "#fff", color: "#1B4A93", fontSize: 12.5, fontWeight: 700, cursor: "pointer", fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif" }
  }, "قارن بنفس الفترة من السنة اللي فاتت")), stmtTab === "compare" && /*#__PURE__*/React.createElement(CompareStatements, {
    key: cmpInit.n,
    periods: sortedPeriods,
    companyName: active.name,
    cogsMethod: active?.cogsMethod,
    yearOpeningInvOf: yearOpeningInvOf,
    balanceFiguresOf: balanceFiguresOf,
    activePeriod: activePeriod,
    initialKind: cmpInit.kind,
    initialBasis: cmpInit.basis
  }), stmtTab === "home" && /*#__PURE__*/React.createElement(HomeDashboard, {
    company: active,
    periods: sortedPeriods,
    year: selectedYear,
    setYear: setSelectedYear,
    availableYears: availableYears.length ? availableYears : [selectedYear]
  }), stmtTab === "income_monthly" && (figures ? /*#__PURE__*/React.createElement(DetailedIncomeStatement, {
    f: figures,
    title: "\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062F\u062E\u0644 \u0627\u0644\u0634\u0647\u0631\u064A\u0629",
    periodLabel: monthlyPeriodLabel,
    sourceLabel: monthlySourceLabel,
    companyName: active.name
  }) : /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 30,
      textAlign: "center",
      color: "#5A6A80"
    }
  }, "\u0627\u062E\u062A\u0631 \u0641\u062A\u0631\u0629 \u0623\u0648\u0644\u0627\u064B \u0645\u0646 \u0627\u0644\u0642\u0627\u0626\u0645\u0629 \u0641\u0648\u0642.")), stmtTab === "income_annual" && (annualFigures ? /*#__PURE__*/React.createElement(DetailedIncomeStatement, {
    f: annualFigures,
    title: "\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062F\u062E\u0644 \u0627\u0644\u0633\u0646\u0648\u064A\u0629",
    periodLabel: annualPeriodLabel,
    sourceLabel: annualSourceLabel,
    companyName: active.name,
    partners: partners
  }) : /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 30,
      textAlign: "center",
      color: "#5A6A80"
    }
  }, "\u0644\u0627 \u062A\u0648\u062C\u062F \u0641\u062A\u0631\u0627\u062A \u0644\u0633\u0646\u0629 ", selectedYear, ".")), stmtTab === "balance" && (balanceFigures ? /*#__PURE__*/React.createElement(BalanceSheet, {
    f: balanceFigures,
    periodLabel: activePeriod ? `كما في نهاية ${MONTH_NAMES[activePeriod.month - 1]} ${activePeriod.year}` : "",
    companyName: active.name,
    onReclassify: reclassifyAccount,
    readOnly: readOnly
  }) : /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 30,
      textAlign: "center",
      color: "#5A6A80"
    }
  }, "\u0627\u062E\u062A\u0631 \u0641\u062A\u0631\u0629 \u0623\u0648\u0644\u0627\u064B \u0645\u0646 \u0627\u0644\u0642\u0627\u0626\u0645\u0629 \u0641\u0648\u0642.")), stmtTab === "equity" && activePeriod && figures && /*#__PURE__*/React.createElement(EquityStatement, {
    rows: activePeriod.rows,
    f: figures,
    opening: active.opening || {},
    setOpening: o => patchCompany({
      opening: o
    }),
    periodLabel: monthlyPeriodLabel,
    readOnly: readOnly,
    profitClosed: !!(balanceFigures && balanceFigures.profitClosed)
  }), stmtTab === "debtors_top" && /*#__PURE__*/React.createElement(TopDebtorsReport, {
    periods: sortedPeriods,
    year: selectedYear,
    companyName: active.name,
    topN: topDebtorsN
  }), stmtTab === "debtors_compare" && /*#__PURE__*/React.createElement(TopDebtorsCompareReport, {
    periods: sortedPeriods,
    companyName: active.name,
    keyA: compareKeyA,
    keyB: compareKeyB,
    topN: topDebtorsN,
    availablePeriods: sortedPeriods,
    selAId: compareAId,
    selBId: compareBId,
    onChangeA: setCompareAId,
    onChangeB: setCompareBId
  }), stmtTab === "customers_suppliers" && /*#__PURE__*/React.createElement(CustomersSuppliersReport, {
    periods: sortedPeriods,
    year: selectedYear,
    companyName: active.name
  }), stmtTab === "expense_review" && /*#__PURE__*/React.createElement(ExpenseVsSalesReport, {
    periods: sortedPeriods,
    year: selectedYear,
    companyName: active.name
  }), stmtTab === "branch_income" && /*#__PURE__*/React.createElement(BranchIncomeReport, {
    periods: sortedPeriods,
    year: selectedYear,
    companyName: active.name,
    branchSettings: active.branchSettings,
    setBranchSettings: s => patchCompany({
      branchSettings: s
    }),
    readOnly: readOnly
  }), stmtTab === "profit_dist" && /*#__PURE__*/React.createElement(ProfitDistribution, {
    dist: profitDist.dist,
    capitalRows: profitDist.capitalRows,
    splits: profitSplits,
    onSaveSplits: saveProfitSplits,
    companyName: active.name,
    yearLabel: selectedYear,
    upToLabel: profitDist.upTo,
    readOnly: readOnly,
    zakatNote: zakatNote,
    hasZakat: !!zakatLive
  }), stmtTab === "fixed_assets" && /*#__PURE__*/React.createElement(FixedAssetsReport, {
    m: fixedAssets,
    companyName: active.name,
    yearLabel: selectedYear
  }), stmtTab === "partners" && /*#__PURE__*/React.createElement(PartnersReport, {
    report: partnersReport,
    prev: prevPartnersReport,
    prevYear: prevYear,
    companyName: active.name,
    yearLabel: selectedYear,
    adjustments: partnerAdj,
    setAdjustments: setPartnerAdj,
    onCommit: commitPartnerAdj,
    readOnly: readOnly,
    hasZakat: !!zakatLive,
    zakatNote: zakatNote,
    zakatYearOk: zakatOkFor(selectedYear),
    prevZakatOk: zakatOkFor(prevYear)
  }), stmtTab === "trial" && (activePeriod ? /*#__PURE__*/React.createElement(TrialBalanceView, {
    rows: activePeriod.rows,
    periodLabel: `${MONTH_NAMES[activePeriod.month - 1]} ${activePeriod.year}`,
    companyName: active.name,
    onSetCategory: setAccountCategory,
    onSetCategoryBulk: setCategoryBulk,
    readOnly: readOnly
  }) : /*#__PURE__*/React.createElement(Card, {
    style: {
      padding: 30,
      textAlign: "center",
      color: "#5A6A80"
    }
  }, "\u0627\u062E\u062A\u0631 \u0641\u062A\u0631\u0629 \u0623\u0648\u0644\u0627\u064B \u0645\u0646 \u0627\u0644\u0642\u0627\u0626\u0645\u0629 \u0641\u0648\u0642."))), step === "zakat" && active && /*#__PURE__*/React.createElement(ZakatScreen, {
    company: active,
    period: activePeriod,
    onCompanies: function(){ setScreen("companies"); },
    onPrev: (function(){
      const i = sortedPeriods.findIndex(x => x.id === activePeriodId);
      return i > 0 ? function(){ setActivePeriodId(sortedPeriods[i - 1].id); setSelectedYear(sortedPeriods[i - 1].year); } : null;
    })(),
    onNext: (function(){
      const i = sortedPeriods.findIndex(x => x.id === activePeriodId);
      return i >= 0 && i < sortedPeriods.length - 1 ? function(){ setActivePeriodId(sortedPeriods[i + 1].id); setSelectedYear(sortedPeriods[i + 1].year); } : null;
    })(),
    data: {
      ...active.zakat,
      profitSplit: profitSplits
    },
    setData: patchZakat,
    readOnly: readOnly,
    savedClass: savedClass,
    companyName: active.name
  })));
}

/* ---------------------------------- تسجيل الدخول ---------------------------------- */

function AuthScreen() {
  const [mode, setMode] = useState("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [resetMsg, setResetMsg] = useState("");
  // نسيت كلمة السر: مفيش أي طريقة تانية للرجوع للحساب غير ده (كان مفيش خيار خالص)
  const doReset = async () => {
    setError("");
    setResetMsg("");
    if (!email.trim()) {
      setError("اكتب بريدك الإلكتروني الأول، وبعدين اضغط «نسيت كلمة السر»");
      return;
    }
    setLoading(true);
    try {
      await auth.sendPasswordResetEmail(email.trim());
      setResetMsg(`بعتنالك رسالة فيها رابط تغيير كلمة السر على ${email.trim()} — افتحها وغيّرها، وبعدين ارجع سجّل الدخول.`);
    } catch (err) {
      setError(err && err.code === "auth/user-not-found" ? "مفيش حساب مسجّل بالبريد ده" : (err && err.message) || "تعذّر إرسال رسالة تغيير كلمة السر");
    }
    setLoading(false);
  };
  const submit = async e => {
    e.preventDefault();
    setError("");
    if (!email.trim() || password.length < 6) {
      setError("أدخل بريد إلكتروني صحيح وكلمة سر لا تقل عن 6 أحرف");
      return;
    }
    setLoading(true);
    try {
      if (mode === "signin") await auth.signInWithEmailAndPassword(email.trim(), password);else {
        const cred = await auth.createUserWithEmailAndPassword(email.trim(), password);
        // تفعيل البريد: من غيره أي حد يقدر يعمل حساب ببريد مش بتاعه، ولو شركة
        // متشاركة مع البريد ده يبقى دخل عليها. مش بنمنع الدخول عشان منقفلش
        // التطبيق على المستخدمين القدام اللي بريدهم لسه مش مفعّل — بنطلب التفعيل
        // برسالة واضحة، وبعد ما الكل يفعّل يتفعّل الشرط في firestore.rules.
        if (cred && cred.user && !cred.user.emailVerified) {
          // مانبلعش الخطأ: لو الإرسال فشل (نطاق مش مصرّح، حد إرسال، إعدادات
          // القالب في فايربيز) المستخدم لازم يعرف بدل ما يفضل مستني رسالة
          // مش هتوصل. الحساب نفسه اتعمل خلاص، فده تنبيه مش فشل تسجيل.
          try {
            await cred.user.sendEmailVerification();
          } catch (e) {
            reportSaveError("إرسال رسالة تفعيل البريد", e);
          }
        }
      }
    } catch (err) {
      const map = {
        "auth/user-not-found": "الحساب غير موجود، جرّب إنشاء حساب جديد",
        "auth/wrong-password": "كلمة السر غير صحيحة",
        "auth/email-already-in-use": "البريد الإلكتروني مستخدم بالفعل، جرّب تسجيل الدخول",
        "auth/invalid-email": "صيغة البريد الإلكتروني غير صحيحة"
      };
      setError(map[err.code] || err.message);
    }
    setLoading(false);
  };
  return /*#__PURE__*/React.createElement("div", {
    style: {
      minHeight: "100vh",
      background: `linear-gradient(${INK} 0%, #17395B 40%, ${CREAM} 40.01%, ${CREAM} 100%)`,
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "24px 18px"
    },
    dir: "rtl"
  }, /*#__PURE__*/React.createElement("style", null, `:root{--selim-logo:url("${LOGO_URI}");}`, FONTS), /*#__PURE__*/React.createElement("div", {
    style: {
      width: "100%",
      maxWidth: 400,
      position: "relative",
      zIndex: 1
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      marginBottom: 20
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      background: "#fff",
      borderRadius: 14,
      padding: "10px 18px",
      boxShadow: "0 8px 22px -10px rgba(0,0,0,0.5)"
    }
  }, /*#__PURE__*/React.createElement("img", {
    src: LOGO_URI,
    alt: "Selim Finance",
    style: {
      height: 40,
      display: "block"
    }
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
      fontSize: 18.4,
      fontWeight: 700,
      color: "#fff",
      marginTop: 12
    }
  }, "\u0627\u0644\u0642\u0648\u0627\u0626\u0645 \u0627\u0644\u0645\u0627\u0644\u064A\u0629 \u0648\u0627\u0644\u0632\u0643\u0627\u0629"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: "rgba(255,255,255,0.72)",
      marginTop: 3
    }
  }, "\u0642\u0648\u0627\u0626\u0645 \u0645\u0627\u0644\u064A\u0629 \u0648\u062D\u0633\u0627\u0628 \u0632\u0643\u0627\u0629 \u0645\u0646 \u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629")), /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff",
      borderRadius: 18,
      padding: "26px 24px",
      boxShadow: "0 24px 60px -22px rgba(15,41,66,0.45), 0 2px 6px rgba(15,41,66,0.08)"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      background: CREAM,
      borderRadius: 11,
      padding: 4,
      marginBottom: 20
    }
  }, [["signin", "تسجيل الدخول"], ["signup", "حساب جديد"]].map(([m, l]) => /*#__PURE__*/React.createElement("button", {
    key: m,
    type: "button",
    onClick: () => {
      setMode(m);
      setError("");
    },
    style: {
      flex: 1,
      background: mode === m ? "#fff" : "transparent",
      color: mode === m ? INK : "#63758C",
      border: "none",
      borderRadius: 8,
      padding: "8px 6px",
      fontWeight: 700,
      fontSize: 13,
      cursor: "pointer",
      boxShadow: mode === m ? "0 1px 3px rgba(15,41,66,0.12)" : "none"
    }
  }, l))), /*#__PURE__*/React.createElement("form", {
    onSubmit: submit
  }, /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 12.5,
      color: "#3C5876",
      fontWeight: 600
    }
  }, "\u0627\u0644\u0628\u0631\u064A\u062F \u0627\u0644\u0625\u0644\u0643\u062A\u0631\u0648\u0646\u064A"), /*#__PURE__*/React.createElement("input", {
    type: "email",
    value: email,
    onChange: e => setEmail(e.target.value),
    required: true,
    autoComplete: "email",
    className: "field",
    placeholder: "name@example.com",
    style: {
      width: "100%",
      border: `1px solid ${RULE}`,
      borderRadius: 10,
      padding: "11px 12px",
      marginBottom: 14,
      marginTop: 5,
      direction: "ltr",
      fontFamily: "inherit",
      fontSize: 14.5,
      color: INK
    }
  }), /*#__PURE__*/React.createElement("label", {
    style: {
      fontSize: 12.5,
      color: "#3C5876",
      fontWeight: 600
    }
  }, "\u0643\u0644\u0645\u0629 \u0627\u0644\u0633\u0631"), /*#__PURE__*/React.createElement("input", {
    type: "password",
    value: password,
    onChange: e => setPassword(e.target.value),
    required: true,
    autoComplete: mode === "signin" ? "current-password" : "new-password",
    className: "field",
    style: {
      width: "100%",
      border: `1px solid ${RULE}`,
      borderRadius: 10,
      padding: "11px 12px",
      marginBottom: 6,
      marginTop: 5,
      direction: "ltr",
      fontFamily: "inherit",
      fontSize: 14.5,
      color: INK
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 10,
      fontSize: 11,
      color: "#7A8CA3",
      marginBottom: 16
    }
  }, /*#__PURE__*/React.createElement("span", null, "\u0666 \u062D\u0631\u0648\u0641 \u0639\u0644\u0649 \u0627\u0644\u0623\u0642\u0644"), mode === "signin" && /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: doReset,
    style: {
      background: "none",
      border: "none",
      padding: 0,
      color: BLUE,
      fontFamily: "inherit",
      fontSize: 11.5,
      fontWeight: 700,
      cursor: "pointer"
    }
  }, "\u0646\u0633\u064A\u062A \u0643\u0644\u0645\u0629 \u0627\u0644\u0633\u0631\u061F")), resetMsg && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#EAF1FB",
      color: "#1F5FBF",
      borderRadius: 10,
      padding: "10px 12px",
      fontSize: 12.5,
      marginBottom: 14,
      lineHeight: 1.7
    }
  }, resetMsg), error && /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      alignItems: "flex-start",
      background: "#FCEDEB",
      color: RED_INK,
      borderRadius: 10,
      padding: "10px 12px",
      fontSize: 12.5,
      marginBottom: 14,
      lineHeight: 1.7
    }
  }, /*#__PURE__*/React.createElement(AlertTriangle, {
    size: 15,
    style: {
      marginTop: 2
    }
  }), /*#__PURE__*/React.createElement("span", null, error)), /*#__PURE__*/React.createElement("button", {
    type: "submit",
    disabled: loading,
    style: {
      width: "100%",
      background: loading ? "#AFBCCB" : INK,
      color: "#fff",
      border: "none",
      borderRadius: 10,
      padding: "12px",
      fontFamily: "inherit",
      fontWeight: 700,
      fontSize: 15,
      cursor: loading ? "wait" : "pointer",
      boxShadow: "0 2px 6px rgba(15,41,66,0.22)"
    }
  }, loading ? "جارِ التحقق…" : mode === "signin" ? "دخول" : "إنشاء الحساب"))), /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      marginTop: 16,
      fontSize: 11.5,
      color: "#7A8CA3"
    }
  }, "\u0646\u0633\u062E\u0629 ", APP_VERSION)));
}
function AppLock({
  user,
  children
}) {
  const uid = user.uid;
  const [registered, setRegistered] = useState(hasBiometricRegistered(uid));
  const [unlocked, setUnlocked] = useState(() => sessionStorage.getItem(`selim_unlocked_${uid}`) === "1" || !hasBiometricRegistered(uid));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [supported, setSupported] = useState(true);
  useEffect(() => {
    isBiometricAvailableOnDevice().then(setSupported);
  }, []);
  const doUnlock = async () => {
    setBusy(true);
    setErr("");
    try {
      await verifyBiometric(uid);
      sessionStorage.setItem(`selim_unlocked_${uid}`, "1");
      setUnlocked(true);
    } catch (e) {
      setErr("تعذّر التحقق بالبصمة، جرّب تاني أو اخرج ودخول تاني بكلمة السر.");
    }
    setBusy(false);
  };
  if (registered && !unlocked) {
    return /*#__PURE__*/React.createElement("div", {
      style: {
        minHeight: "100vh",
        background: CREAM,
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24
      },
      dir: "rtl"
    }, /*#__PURE__*/React.createElement("style", null, `:root{--selim-logo:url("${LOGO_URI}");}`, FONTS), /*#__PURE__*/React.createElement(Card, {
      style: {
        padding: 34,
        width: "100%",
        maxWidth: 380,
        textAlign: "center"
      }
    }, /*#__PURE__*/React.createElement("img", {
      src: LOGO_URI,
      alt: "Selim Finance",
      style: {
        height: 46,
        margin: "0 auto 14px",
        display: "block"
      }
    }), /*#__PURE__*/React.createElement("div", {
      style: {
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
        fontSize: 15.2,
        fontWeight: 700,
        color: INK,
        marginBottom: 18
      }
    }, "\u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0645\u0642\u0641\u0648\u0644 \u0628\u0627\u0644\u0628\u0635\u0645\u0629"), err && /*#__PURE__*/React.createElement("div", {
      style: {
        background: "#faeceb",
        color: RED_INK,
        borderRadius: 7,
        padding: "8px 10px",
        fontSize: 12.5,
        marginBottom: 14
      }
    }, err), /*#__PURE__*/React.createElement(PrimaryBtn, {
      icon: Fingerprint,
      onClick: doUnlock,
      disabled: busy,
      style: {
        width: "100%",
        justifyContent: "center"
      }
    }, busy ? "جارِ التحقق…" : "افتح بالبصمة"), /*#__PURE__*/React.createElement("button", {
      onClick: () => auth.signOut(),
      style: {
        background: "none",
        border: "none",
        color: "#5A6A80",
        fontSize: 12.5,
        marginTop: 16,
        cursor: "pointer",
        fontFamily: "inherit",
        textDecoration: "underline"
      }
    }, "\u062A\u0633\u062C\u064A\u0644 \u062E\u0631\u0648\u062C \u0648\u0627\u0644\u062F\u062E\u0648\u0644 \u0628\u062D\u0633\u0627\u0628 \u062A\u0627\u0646\u064A")));
  }
  return React.cloneElement(children, {
    biometric: {
      registered,
      supported,
      onRegister: async () => {
        await registerBiometric(uid, user.email);
        setRegistered(true);
        sessionStorage.setItem(`selim_unlocked_${uid}`, "1");
      },
      onDisable: () => {
        disableBiometric(uid);
        setRegistered(false);
      }
    }
  });
}
function Root() {
  const [user, setUser] = useState(undefined);
  useEffect(() => {
    const unsub = auth.onAuthStateChanged(setUser);
    return unsub;
  }, []);
  if (user === undefined) {
    return /*#__PURE__*/React.createElement("div", {
      style: {
        minHeight: "100vh",
        background: CREAM,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
        color: "#5A6A80"
      }
    }, "\u062C\u0627\u0631\u0650 \u0627\u0644\u062A\u062D\u0645\u064A\u0644\u2026");
  }
  if (!user) return /*#__PURE__*/React.createElement(AuthScreen, null);
  return /*#__PURE__*/React.createElement(VerifyEmailGate, {
    user: user
  }, /*#__PURE__*/React.createElement(AppLock, {
    user: user
  }, /*#__PURE__*/React.createElement(MainApp, {
    user: user
  })));
}
class ErrorBoundary extends React.Component {
  constructor(p) {
    super(p);
    this.state = {
      err: null
    };
  }
  static getDerivedStateFromError(err) {
    return {
      err
    };
  }
  componentDidCatch(err, info) {
    console.error("خطأ في التطبيق:", err, info);
  }
  render() {
    if (this.state.err) {
      return /*#__PURE__*/React.createElement("div", {
        dir: "rtl",
        style: {
          minHeight: "100vh",
          background: CREAM,
          fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
          padding: 24,
          display: "flex",
          alignItems: "center",
          justifyContent: "center"
        }
      }, /*#__PURE__*/React.createElement("div", {
        style: {
          background: "#fff",
          border: `1px solid ${RULE}`,
          borderRadius: 12,
          padding: 22,
          maxWidth: 460,
          width: "100%"
        }
      }, /*#__PURE__*/React.createElement("div", {
        style: {
          fontFamily: "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif",
          fontSize: 17.6,
          fontWeight: 700,
          color: RED_INK,
          marginBottom: 8
        }
      }, "\u062D\u0635\u0644 \u062E\u0637\u0623 \u063A\u064A\u0631 \u0645\u062A\u0648\u0642\u0639"), /*#__PURE__*/React.createElement("p", {
        style: {
          fontSize: 13,
          color: "#45566B",
          lineHeight: 1.9,
          marginBottom: 14
        }
      }, "\u0628\u064A\u0627\u0646\u0627\u062A\u0643 \u0645\u062D\u0641\u0648\u0638\u0629 \u0648\u0645\u0627 \u0636\u0627\u0639\u0634 \u0645\u0646\u0647\u0627 \u062D\u0627\u062C\u0629. \u062C\u0631\u0651\u0628 \u062A\u062D\u062F\u064A\u062B \u0627\u0644\u062A\u0637\u0628\u064A\u0642\u060C \u0648\u0644\u0648 \u0627\u0644\u062E\u0637\u0623 \u0627\u0633\u062A\u0645\u0631 \u0627\u0628\u0639\u062A \u0627\u0644\u0631\u0633\u0627\u0644\u0629 \u0627\u0644\u0644\u064A \u062A\u062D\u062A."), /*#__PURE__*/React.createElement("div", {
        style: {
          background: "#faeceb",
          color: RED_INK,
          borderRadius: 8,
          padding: 10,
          fontSize: 11,
          direction: "ltr",
          textAlign: "left",
          maxHeight: 160,
          overflowY: "auto",
          marginBottom: 14
        }
      }, String(this.state.err && (this.state.err.stack || this.state.err.message || this.state.err))), /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          gap: 8,
          flexWrap: "wrap"
        }
      }, /*#__PURE__*/React.createElement(PrimaryBtn, {
        icon: RefreshCw,
        onClick: forceUpdate,
        style: {
          flex: 1
        }
      }, "\u062A\u062D\u062F\u064A\u062B \u0627\u0644\u062A\u0637\u0628\u064A\u0642"), /*#__PURE__*/React.createElement(GhostBtn, {
        onClick: () => {
          window.location.reload();
        }
      }, "\u0625\u0639\u0627\u062F\u0629 \u062A\u062D\u0645\u064A\u0644")), /*#__PURE__*/React.createElement("div", {
        style: {
          fontSize: 10.5,
          color: "#64748B",
          marginTop: 10,
          textAlign: "center"
        }
      }, "\u0646\u0633\u062E\u0629 ", APP_VERSION)));
    }
    return this.props.children;
  }
}
/* ===== v12 UI layer (كانت ملف v12.js — نفس الكود، مكانه هنا عشان الرفع يبقى 3 ملفات) ===== */
/* ================= Selim v12 — واجهة جديدة =================
   ملف مستقل: بيضيف الشاشات الجديدة ويستخدم نفس بيانات وحسابات app.js.
   مفيش أي تغيير في التخزين أو الحسابات — عرض بس.                       */

const H = React.createElement;
/* ================= 9.1 — طبقة طباعة القوائم (PDF) =================
   مستندات A4 مستقلة عن شاشات التطبيق: عرض ثابت، خط كبير، كروت كحلي للأرقام
   المهمة، وإجماليات بارزة. الشاشة زي ما هي — المستندات دي بتترسم أوف-سكرين
   وقت التصدير بس، وبتستخدم نفس الأرقام المحسوبة (نفس props المكوّنات). */
const PD = {
  ink: "#0E2A52", deep: "#0A1B33", blue: "#1F5FBF", soft: "#EDF3FC",
  tint: "#DCE8FA", line: "#DDE5EF", muted: "#5B6B84", brick: "#B4472C", white: "#FFFFFF"
};
const pdNum = n => (n === null || n === undefined || isNaN(n)) ? "—" :
  (n < 0 ? "(" : "") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (n < 0 ? ")" : "");
const pdPct = (v, base) => (base && isFinite(base) && base !== 0) ? (v / base * 100).toFixed(1) + "%" : "";
const PD_CSS = `
.pdoc{background:#fff;color:${PD.ink};font-family:Arial,'Liberation Sans','Noto Sans Arabic','Helvetica Neue',sans-serif;direction:rtl;box-sizing:border-box}
.pdoc *{box-sizing:border-box}
.pd-head{display:flex;align-items:flex-end;justify-content:space-between;background:${PD.ink};color:#fff;padding:14px 18px 13px;border-radius:4px 4px 0 0}
.pd-co{font-size:21px;font-weight:700;letter-spacing:0}
.pd-tt{font-size:16px;font-weight:600;opacity:.95;margin-top:3px}
.pd-sub{font-size:13px;opacity:.85;text-align:left;line-height:1.7}
.pd-kpis{display:grid;gap:10px;margin:10px 0 10px}
.pd-kpi{background:${PD.ink};color:#fff;border-radius:10px;padding:10px 13px 9px}
.pd-kpi.alt{background:${PD.blue}}
.pd-kpi.brk{background:${PD.brick}}
.pd-kpi-l{font-size:12.5px;font-weight:600;opacity:.88}
.pd-kpi-v{font-size:23px;font-weight:700;margin-top:3px;direction:ltr;text-align:right;letter-spacing:.2px}
.pd-kpi-s{font-size:12px;opacity:.82;margin-top:2px;direction:ltr;text-align:right}
.pd-t{width:100%;border-collapse:collapse}
.pd-t thead th{background:${PD.soft};color:${PD.ink};font-size:13.5px;font-weight:700;padding:8px 10px;border-bottom:2px solid ${PD.ink};text-align:right}
.pd-t th.lbl,.pd-t td.lbl{white-space:nowrap}
.pd-t thead th.n{text-align:right;direction:ltr;width:210px}
.pd-t thead th.p{text-align:right;direction:ltr;width:auto}
.pd-sec td{background:${PD.soft};color:${PD.ink};font-size:15px;font-weight:700;padding:8px 10px;border-top:1px solid ${PD.line};border-bottom:1px solid ${PD.line}}
.pd-it td{font-size:16px;padding:6px 10px;border-bottom:1px solid #EFF3F8}
.pd-it td.i{color:${PD.muted};width:28px;text-align:center;font-size:12.5px}
.pd-it td.n{text-align:right;direction:ltr;white-space:nowrap;font-variant-numeric:tabular-nums;font-weight:600}
.pd-it td.p{text-align:right;direction:ltr;white-space:nowrap;color:${PD.muted};font-size:13px}
.pd-it.neg td.n{color:${PD.brick}}
.pd-sub-t td{background:#F7FAFF;border-top:1.5px solid ${PD.ink};border-bottom:1px solid ${PD.line};font-size:16.5px;font-weight:700;padding:7px 10px}
.pd-sub-t td.n{text-align:right;direction:ltr;white-space:nowrap;font-variant-numeric:tabular-nums}
.pd-sub-t td.p{text-align:right;direction:ltr;white-space:nowrap;font-size:13px;color:${PD.muted}}
.pd-sub-t.hi td{background:${PD.tint};border-top:2px solid ${PD.ink};border-bottom:2px solid ${PD.ink}}
.pd-grand td{background:${PD.ink};color:#fff;font-size:17px;font-weight:700;padding:9px 10px}
.pd-grand td.n{text-align:right;direction:ltr;white-space:nowrap;font-variant-numeric:tabular-nums;font-size:18px}
.pd-grand td.p{text-align:right;direction:ltr;white-space:nowrap;font-size:13px;opacity:.85}
.pd-note{margin-top:9px;font-size:11px;color:${PD.muted};line-height:1.75}
.pd-cols{display:grid;grid-template-columns:1fr 1fr;gap:18px}
.pd-grp{border:1px solid ${PD.line};border-radius:10px;overflow:hidden;margin-bottom:12px}
.pd-grp-h{background:${PD.soft};color:${PD.ink};font-size:15px;font-weight:700;padding:8px 12px;border-bottom:1px solid ${PD.line}}
.pd-grp-r{display:flex;justify-content:space-between;gap:10px;padding:6px 12px;font-size:14.5px;border-bottom:1px solid #F1F5FA}
.pd-grp-r:last-of-type{border-bottom:0}
.pd-grp-n{color:${PD.ink}}
.pd-grp-v{direction:ltr;font-variant-numeric:tabular-nums;font-weight:600;white-space:nowrap}
.pd-grp-r.neg .pd-grp-v{color:${PD.brick}}
.pd-grp-e{padding:8px 12px;font-size:12px;color:${PD.muted}}
.pd-grp-t{display:flex;justify-content:space-between;padding:8px 12px;font-size:15px;font-weight:700;background:#F7FAFF;border-top:1.5px solid ${PD.ink}}
.pd-grp-t span:last-child{direction:ltr;font-variant-numeric:tabular-nums}
.pd-grandline{display:flex;justify-content:space-between;background:${PD.ink};color:#fff;font-size:16px;font-weight:700;padding:10px 14px;border-radius:8px}
.pd-grandline span:last-child{direction:ltr;font-variant-numeric:tabular-nums;font-size:17px}
.pd-notes{margin-top:14px;border:1px solid ${PD.line};border-radius:10px;padding:10px 14px}
.pd-notes-h{font-size:14px;font-weight:700;color:${PD.ink};margin-bottom:4px}
.pd-note-r{font-size:13px;color:${PD.muted};line-height:1.65}
.pd-cs{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.pd-cs2{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}
.pd-cs2 .pd-t-cs td.n{width:140px}
.pd-cs-block{break-inside:avoid}
.pd-t-cs .pd-it td{font-size:14.5px;padding:5px 10px}
.pd-dist{margin-top:12px;border:1px solid ${PD.line};border-radius:8px;overflow:hidden}
.pd-dist-h{background:${PD.soft};color:${PD.ink};font-size:14.5px;font-weight:700;padding:7px 12px;border-bottom:1px solid ${PD.line}}
.pd-t-dist thead th{font-size:13px;padding:6px 10px}
.pd-t-dist .pd-it td{font-size:14px;padding:5px 10px}
/* 9.5: قائمة توزيع الأرباح — خط أكبر وصفوف أطول تملأ الورقة الأفقية */
.pd-distx thead th{font-size:16px;padding:11px 10px}
.pd-distx .pd-it td{font-size:19.5px;padding:12px 10px}
.pd-distx .pd-it td.i{font-size:15px;width:36px}
.pd-distx .pd-it td.p{font-size:15.5px}
.pd-distx .pd-grand td{font-size:20px;padding:13px 10px}
.pd-distx .pd-grand td.n{font-size:21px}
.pd-distx .pd-grand td.p{font-size:15.5px}
.pd-distx .pd-notes{margin-top:14px;padding:12px 16px}
.pd-distx .pd-notes-h{font-size:15.5px;margin-bottom:6px}
.pd-distx .pd-note-r{font-size:14.5px;line-height:1.7}
/* 9.9: أرباح وزكاة الشركاء — نفس المعالجة: صفوف أطول وخط أكبر تملأ الورقة الأفقية */
.pd-partx thead th{font-size:16px;padding:11px 10px}
.pd-partx .pd-it td{font-size:19.5px;padding:12px 10px}
.pd-partx .pd-grand td{font-size:20px;padding:13px 10px}
.pd-partx .pd-grand td.n{font-size:21px}
.pd-bs{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}
.pd-bs-h{background:${PD.soft};color:${PD.ink};font-size:15px;font-weight:700;padding:6px 10px;border-bottom:2px solid ${PD.ink};text-align:center}
.pd-bs-t{width:100%;border-collapse:collapse}
.pd-bs-t td{padding:2.5px 9px;font-size:14px;line-height:1.3;border-bottom:1px solid #EFF3F8}
.pd-bs-t td.n{text-align:right;direction:ltr;white-space:nowrap;font-variant-numeric:tabular-nums;font-weight:600;width:132px}
.pd-bs-sec td{background:${PD.ink};color:#fff;font-size:14.5px;font-weight:700;padding:4px 9px;border-bottom:0}
.pd-bs-grp td{background:${PD.soft};color:${PD.ink};font-size:14px;font-weight:700;padding:3.5px 9px;border-bottom:1px solid ${PD.line}}
.pd-bs-it td{font-size:14px}
.pd-bs-sub td{background:#F7FAFF;font-size:14.5px;font-weight:700;border-top:1.5px solid ${PD.ink};border-bottom:1px solid ${PD.line}}
.pd-bs-note td{font-size:11.5px;color:${PD.muted};line-height:1.45}
.pd-bs-total td{background:${PD.ink};color:#fff;font-size:15px;font-weight:700;padding:5px 9px}
.pd-bs-foot{margin-top:9px;border:1px solid ${PD.line};border-radius:8px;padding:6px 10px;font-size:12.5px;color:${PD.ink};background:#F7FAFF;text-align:center}
`;
function PdStyle() {
  return H("style", { dangerouslySetInnerHTML: { __html: PD_CSS } });
}
function PdDoc({ width, company, title, subtitle, kpis, children }) {
  return H("div", { className: "pdoc", dir: "rtl", style: { width: width || 1000 } },
    H(PdStyle),
    H("div", { className: "pd-head" },
      H("div", null, H("div", { className: "pd-co" }, company), H("div", { className: "pd-tt" }, title)),
      H("div", { className: "pd-sub" }, subtitle)),
    kpis && kpis.length ? H("div", { className: "pd-kpis", style: { gridTemplateColumns: "repeat(" + kpis.length + ",1fr)" } },
      kpis.map((k, i) => H("div", { key: i, className: "pd-kpi" + (k.tone ? " " + k.tone : "") },
        H("div", { className: "pd-kpi-l" }, k.label),
        H("div", { className: "pd-kpi-v" }, k.value),
        k.sub ? H("div", { className: "pd-kpi-s" }, k.sub) : null))) : null,
    H("div", null, children));
}
function PdIncome({ f, title, periodLabel, sourceLabel, companyName, partners }) {
  const ns = f.netSales || 0;
  const rows = [];
  const sec = label => rows.push({ k: "sec", label });
  const item = (label, val, showPct, idx) => rows.push({ k: "it", label, val, showPct, idx, neg: val < 0 });
  const tot = (label, val, hi) => rows.push({ k: "tot", label, val, hi, showPct: true });
  sec("الإيرادات");
  item("إجمالي المبيعات", f.grossSales, true, "1");
  item("(−) مردودات المبيعات", -Math.abs(f.salesReturns || 0), true, "2");
  item("(−) خصومات مسموح بها", -Math.abs(f.salesDiscounts || 0), true, "3");
  tot("صافي المبيعات", f.netSales);
  sec("تكلفة البضاعة المباعة");
  item("مخزون بداية الفترة", f.openInv, false, "");
  item("(+) المشتريات", f.purchases, false, "");
  item("(−) مخزون آخر الفترة", -Math.abs(f.closingInventory || 0), false, "");
  tot("إجمالي تكلفة البضاعة المباعة", f.cogs);
  tot("إجمالي الربح", f.grossProfit, true);
  sec("المصروفات التشغيلية");
  (f.opexRows || []).forEach((r, i) => item(r.name, r.amount, true, String(i + 1)));
  tot("إجمالي المصروفات", f.opex);
  tot("صافي الربح التشغيلي", f.operatingProfit, true);
  if ((f.otherIncomeRows || []).length || f.otherExpense || f.tax) {
    sec("بنود أخرى");
    (f.otherIncomeRows || []).forEach((r, i) => item(r.name, r.amount, false, String(i + 1)));
    if (f.otherExpense) item("مصروفات أخرى", -Math.abs(f.otherExpense), false, "");
    if (f.tax) item("ضريبة الدخل", -Math.abs(f.tax), false, "");
  }
  const kpis = [
    { label: "صافي المبيعات", value: pdNum(f.netSales), sub: "إجمالي المبيعات " + pdNum(f.grossSales) },
    { label: "إجمالي الربح", value: pdNum(f.grossProfit), sub: pdPct(f.grossProfit, ns) + " من صافي المبيعات" },
    { label: "الربح التشغيلي", value: pdNum(f.operatingProfit), sub: pdPct(f.operatingProfit, ns) + " من صافي المبيعات" },
    { label: "صافي الربح", value: pdNum(f.netProfit), sub: pdPct(f.netProfit, ns) + " من صافي المبيعات", tone: "alt" }
  ];
  return H(PdDoc, {
    width: 800,
    company: companyName,
    title: title || "قائمة الدخل",
    subtitle: [periodLabel, sourceLabel].filter(Boolean).join(" — "),
    kpis
  },
    H("table", { className: "pd-t" },
      H("thead", null, H("tr", null,
        H("th", { style: { width: 26 } }, "م"),
        H("th", { className: "lbl" }, "البيان"),
        H("th", { className: "n" }, "القيمة ج.م"),
        H("th", { className: "p" }, "النسبة"))),
      H("tbody", null, rows.map((r, i) => {
        if (r.k === "sec") return H("tr", { key: i, className: "pd-sec" }, H("td", { colSpan: 5 }, r.label));
        if (r.k === "tot") return H("tr", { key: i, className: "pd-sub-t" + (r.hi ? " hi" : "") },
          H("td", { colSpan: 2 }, r.label),
          H("td", { className: "n" }, pdNum(r.val)),
          H("td", { className: "p" }, r.showPct ? pdPct(r.val, ns) : ""));
        return H("tr", { key: i, className: "pd-it" + (r.neg ? " neg" : "") },
          H("td", { className: "i" }, r.idx || ""),
          H("td", { className: "lbl" }, r.label),
          H("td", { className: "n" }, pdNum(r.val)),
          H("td", { className: "p" }, r.showPct ? pdPct(r.val, ns) : ""));
      }),
      H("tr", { className: "pd-grand" },
        H("td", { colSpan: 2 }, "صافي الربح"),
        H("td", { className: "n" }, pdNum(f.netProfit)),
        H("td", { className: "p" }, pdPct(f.netProfit, ns))))),
    /* 9.5: قسم توزيع الأرباح على الشركاء اللي كان في آخر قائمة الدخل القديمة —
       اتشال بالغلط لما اتغيّر شكل المستند، ورجع بنفس الأعمدة */
    (partners && partners.length) ? H("div", { className: "pd-dist" },
      H("div", { className: "pd-dist-h" }, "توزيع الأرباح على الشركاء"),
      H("table", { className: "pd-t pd-t-dist" },
        H("thead", null, H("tr", null,
          H("th", { style: { width: 26 } }, "م"),
          H("th", { className: "lbl" }, "الشريك"),
          H("th", { className: "p" }, "النسبة"),
          H("th", { className: "n" }, "نصيبه من الربح"))),
        H("tbody", null,
          partners.map((p, i) => H("tr", { key: i, className: "pd-it" },
            H("td", { className: "i" }, i + 1),
            H("td", { className: "lbl" }, p.name),
            H("td", { className: "p" }, (p.pct * 100).toFixed(2) + "%"),
            H("td", { className: "n" }, pdNum(f.netProfit * p.pct)))),
          H("tr", { className: "pd-sub-t" },
            H("td", { colSpan: 2 }, "إجمالي الموزّع على الشركاء"),
            H("td", { className: "p" }, "100%"),
            H("td", { className: "n" }, pdNum((partners || []).reduce((s2, p) => s2 + f.netProfit * p.pct, 0))))))) : null
  );
}

function PdGroup({ title, rows, total, totalLabel, emptyText }) {
  return H("div", { className: "pd-grp" },
    H("div", { className: "pd-grp-h" }, title),
    (rows || []).length ? (rows || []).map((r, i) => H("div", { className: "pd-grp-r" + (r.amount < 0 ? " neg" : ""), key: i },
      H("span", { className: "pd-grp-n" }, r.name),
      H("span", { className: "pd-grp-v" }, pdNum(r.amount)))) : H("div", { className: "pd-grp-e" }, emptyText || "لا يوجد"),
    H("div", { className: "pd-grp-t" }, H("span", null, totalLabel || "الإجمالي"), H("span", null, pdNum(total))));
}
function PdBalance({ f, periodLabel, companyName }) {
  /* 9.3: المركز المالي رجع لبنية النسخة القديمة اللي بيعتمدها: مجموعات مرقّمة،
     وكل بند بسطر إجمالي واحد (ذمم العملاء سطر، الموردون سطر، المخازن سطر…)،
     والخزائن بس هي اللي بند لكل صندوق. مفيش كروت فوق ولا تفصيل لأسماء العملاء. */
  const bg = f.balanceGroups || {};
  const eq = f.equityAccountRows || [];
  const capital = eq.filter(r => equityBucketOf(r) === "capital");
  const retained = eq.filter(r => equityBucketOf(r) === "retained");
  const drawings = eq.filter(r => equityBucketOf(r) === "partners");
  const sum = a => (a || []).reduce((x, r) => x + r.amount, 0);
  const strip = t => String(t || "").replace(/^[أ-ي]+ً?:\s*/, "");
  const sec = text => ({ t: "sec", text });
  const grp = k => {
    const g = bg[k];
    if (!g || !(g.rows || []).length) return [];
    return [
      { t: "grp", text: g.title },
      ...(g.rows || []).map(r => ({ t: "it", name: r.name, v: r.amount })),
      { t: "sub", text: "إجمالي " + strip(g.title), v: g.total }
    ];
  };
  const grps = keys => keys.flatMap(k => grp(k));
  const assetsRows = [
    sec("الأصول الثابتة"),
    ...((bg.noncurrent && (bg.noncurrent.rows || []).length) ? (bg.noncurrent.rows || []).map(r => ({ t: "it", name: r.name, v: r.amount })) : [{ t: "it", name: "لا توجد أصول ثابتة مسجّلة", v: null }]),
    { t: "sub", text: "إجمالي الأصول الثابتة", v: f.nonCurrentAssets },
    sec("الأصول المتداولة"),
    ...grps(["treasury", "custody", "banks", "receivables", "supplierPrepaid", "inventory", "advances", "deposits", "otherDebtors"]),
    { t: "sub", text: "إجمالي الأصول المتداولة", v: f.currentAssets }
  ];
  const capSum = sum(capital);
  const retRows = f.priorYearsRetained ? [...retained, { name: "أرباح محتجزة من فترات سابقة (من الأرصدة الافتتاحية في الميزان)", amount: f.priorYearsRetained }] : (retained.length ? retained : [{ name: "أرباح محتجزة من سنوات سابقة", amount: 0 }]);
  const liabRows = [
    sec("الخصوم"),
    ...grps(["suppliersPayable", "customerPrepaidLiab", "otherCreditors"]),
    { t: "sub", text: "إجمالي الخصوم", v: f.totalLiab },
    sec("حقوق الملكية"),
    { t: "grp", text: "رأس المال" },
    ...capital.map(r => ({ t: "it", name: r.name, v: r.amount })),
    { t: "sub", text: "إجمالي رأس المال", v: capSum },
    { t: "grp", text: "أرباح محتجزة سنوات سابقة" },
    ...retRows.map(r => ({ t: "it", name: r.name, v: r.amount })),
    { t: "sub", text: "إجمالي أرباح محتجزة سنوات سابقة", v: sum(retained) + (f.priorYearsRetained || 0) },
    ...(f.profitClosed ? [{ t: "note", text: "ربح الفترة (" + pdNum(f.netProfit) + ") مقفّل على جاري الشركاء — ظاهر كمعلومة بس ومش محسوب في حقوق الملكية" }] : [{ t: "plain", text: "أرباح الفترة الجارية (من بداية السنة)", v: f.netProfit }]),
    ...(drawings.length ? [{ t: "grp", text: "جاري الشركاء" }, ...drawings.map(r => ({ t: "it", name: r.name, v: r.amount })), { t: "sub", text: "إجمالي جاري الشركاء", v: sum(drawings) }] : []),
    { t: "sub", text: "إجمالي حقوق الملكية", v: f.totalEquity }
  ];
  const diff = f.balanceDiff || 0;
  const Tbl = ({ rows, totalLabel, total }) => H("table", { className: "pd-bs-t" },
    H("tbody", null,
      rows.map((x, i) => {
        if (x.t === "sec") return H("tr", { className: "pd-bs-sec", key: i }, H("td", { colSpan: 2 }, x.text));
        if (x.t === "grp") return H("tr", { className: "pd-bs-grp", key: i }, H("td", { colSpan: 2 }, x.text));
        if (x.t === "note") return H("tr", { className: "pd-bs-note", key: i }, H("td", { colSpan: 2 }, x.text));
        if (x.t === "sub") return H("tr", { className: "pd-bs-sub", key: i }, H("td", null, x.text), H("td", { className: "n" }, pdNum(x.v)));
        if (x.t === "plain") return H("tr", { className: "pd-bs-it", key: i }, H("td", null, x.text), H("td", { className: "n" }, pdNum(x.v)));
        return H("tr", { className: "pd-bs-it", key: i }, H("td", null, x.name), H("td", { className: "n" }, x.v === null || x.v === undefined ? "" : pdNum(x.v)));
      }),
      H("tr", { className: "pd-bs-total" }, H("td", null, totalLabel), H("td", { className: "n" }, pdNum(total)))));
  return H(PdDoc, { width: 1160, company: companyName, title: "المركز المالي", subtitle: periodLabel },
    H("div", { className: "pd-bs" },
      H("div", null,
        H("div", { className: "pd-bs-h" }, "الأصول"),
        H(Tbl, { rows: assetsRows, totalLabel: "إجمالي الأصول", total: f.totalAssets })),
      H("div", null,
        H("div", { className: "pd-bs-h" }, "الخصوم وحقوق الملكية"),
        H(Tbl, { rows: liabRows, totalLabel: "إجمالي الخصوم وحقوق الملكية", total: (f.totalLiab || 0) + (f.totalEquity || 0) }))),
    H("div", { className: "pd-bs-foot" },
      Math.abs(diff) < 0.01 ? "✔ فرق الميزانية = صفر (الأصول = الخصوم + حقوق الملكية)" : "⚠ فرق الميزانية = " + pdNum(diff) + " — محتاج مراجعة"));
}
function PdDash({ company, year, monthly, activeMonths, annual, notes }) {
  const lastTwo = (activeMonths || []).slice(-2);
  const delta = lastTwo.length === 2 && lastTwo[0].netSales ? (lastTwo[1].netSales - lastTwo[0].netSales) / Math.abs(lastTwo[0].netSales) : null;
  const kpis = [
    { label: "صافي المبيعات " + year, value: pdNum(annual.netSales), sub: "مبيعات " + pdNum(annual.grossSales) },
    { label: "إجمالي الربح", value: pdNum(annual.grossProfit), sub: pdPct(annual.grossProfit, annual.netSales) + " من صافي المبيعات" },
    { label: "المصروفات التشغيلية", value: pdNum(annual.opex), sub: pdPct(annual.opex, annual.netSales) + " من صافي المبيعات" },
    { label: "صافي الربح", value: pdNum(annual.netProfit), sub: (delta === null ? pdPct(annual.netProfit, annual.netSales) : "آخر شهر " + (delta >= 0 ? "+" : "") + (delta * 100).toFixed(1) + "%"), tone: "alt" }
  ];
  const rows = (monthly || []).filter(m => !m.empty);
  /* 9.5: عمود المشتريات (بند المشتريات من الميزان الشهري). لو الشهر مالوش
     قيمة بيطلع شرطة — مش صفر مضلل */
  const num = v => (v === null || v === undefined || v === "" || isNaN(Number(v))) ? "—" : pdNum(v);
  return H(PdDoc, { width: 1160, company: company.name, title: "لوحة القيادة — الأداء السنوي", subtitle: "سنة " + year + " — " + rows.length + " شهر مرفوع", kpis },
    H("table", { className: "pd-t" },
      H("thead", null, H("tr", null,
        H("th", { className: "lbl" }, "الشهر"),
        H("th", { className: "n" }, "صافي المبيعات"),
        H("th", { className: "n" }, "إجمالي الربح"),
        H("th", { className: "p" }, "هامش الربح"),
        H("th", { className: "n" }, "المصروفات"),
        H("th", { className: "n" }, "صافي الربح"),
        H("th", { className: "p" }, "هامش صافي الربح"),
        H("th", { className: "n" }, "المشتريات"))),
      H("tbody", null,
        rows.map((m, i) => H("tr", { className: "pd-it", key: i },
          H("td", { className: "lbl", style: { fontWeight: 700 } }, m.name),
          H("td", { className: "n" }, num(m.netSales)),
          H("td", { className: "n" }, num(m.grossProfit)),
          H("td", { className: "p" }, pdPct(m.grossProfit, m.netSales)),
          H("td", { className: "n" }, num(m.opex)),
          H("td", { className: "n" }, num(m.netProfit)),
          H("td", { className: "p" }, pdPct(m.netProfit, m.netSales)),
          H("td", { className: "n" }, num(m.purchases)))),
        H("tr", { className: "pd-grand" },
          H("td", null, "الإجمالي"),
          H("td", { className: "n" }, num(annual.netSales)),
          H("td", { className: "n" }, num(annual.grossProfit)),
          H("td", { className: "p" }, pdPct(annual.grossProfit, annual.netSales)),
          H("td", { className: "n" }, num(annual.opex)),
          H("td", { className: "n" }, num(annual.netProfit)),
          H("td", { className: "p" }, pdPct(annual.netProfit, annual.netSales)),
          H("td", { className: "n" }, num(annual.purchases))))),
    (notes || []).length ? H("div", { className: "pd-notes" },
      H("div", { className: "pd-notes-h" }, "ملاحظات على الأداء"),
      notes.map((n, i) => H("div", { className: "pd-note-r", key: i }, "• " + (n.text || n)))) : null
  );
}
function PdCS({ groups, asOfLabel, companyName, which }) {
  const cd = groups.customerDebt, cp = groups.customerPrepaid, sd = groups.supplierDebt, sp = groups.supplierPrepaid;
  const showC = which !== "suppliers", showS = which !== "customers";
  const netC = round2((cd.total || 0) - (cp.total || 0));
  const netS = round2((sd.total || 0) - (sp.total || 0));
  const kpis = [];
  if (showC) kpis.push({ label: "أرصدة العملاء", value: pdNum(netC), sub: (cd.rows || []).length + " حساب" });
  if (showS) kpis.push({ label: "أرصدة الموردين", value: pdNum(netS), sub: (sd.rows || []).length + " حساب" });
  /* 9.2: في كشف نوع واحد الكارت التاني كان بيكرّر نفس الإجمالي — بيتحط في المجمّع بس */
  if (showC && showS) kpis.push({ label: "إجمالي الأرصدة", value: pdNum((showC ? netC : 0) + (showS ? netS : 0)), sub: "كما في " + asOfLabel });
  const Table = ({ title, rows, total }) => H("div", { className: "pd-cs-block" },
    H("div", { className: "pd-grp-h" }, title),
    H("table", { className: "pd-t pd-t-cs" },
      H("thead", null, H("tr", null, H("th", { style: { width: 34 } }, "م"), H("th", { className: "lbl" }, "اسم الحساب"), H("th", { className: "n" }, "الرصيد"))),
      H("tbody", null,
        (rows || []).map((r, i) => H("tr", { className: "pd-it", key: i },
          H("td", { className: "i" }, String(i + 1)),
          H("td", { className: "lbl" }, r.name),
          H("td", { className: "n" }, pdNum(r.amount)))),
        H("tr", { className: "pd-sub-t" }, H("td", { colSpan: 2 }, "الإجمالي"), H("td", { className: "n" }, pdNum(total))))));
  /* 9.6: كشف العملاء بجدولين جنب بعض (٣ أعمدة لكل واحد: م / اسم العميل / المبلغ)
     والترقيم متسلسل عبرهم — الورقة الأفقي بتشيل ضعف السطور في نفس المساحة */
  const TwinTable = ({ title, rows, total, label }) => {
    const list = rows || [];
    const half = Math.ceil(list.length / 2);
    const part = (items, start) => H("table", { className: "pd-t pd-t-cs" },
      H("thead", null, H("tr", null,
        H("th", { style: { width: 34 } }, "م"),
        H("th", { className: "lbl" }, "اسم العميل"),
        H("th", { className: "n" }, "المبلغ"))),
      H("tbody", null, items.map((r, i) => H("tr", { className: "pd-it", key: i },
        H("td", { className: "i" }, String(start + i)),
        H("td", { className: "lbl" }, r.name),
        H("td", { className: "n" }, pdNum(r.amount))))));
    return H("div", null,
      H("div", { className: "pd-grp-h" }, title),
      H("div", { className: "pd-cs2" }, part(list.slice(0, half), 1), part(list.slice(half), half + 1)),
      H("div", { className: "pd-grandline", style: { marginTop: 10 } }, H("span", null, "إجمالي " + (label || "أرصدة العملاء")), H("span", null, pdNum(total))));
  };
  if (which === "customers" && (cd.rows || []).length > 1) {
    /* 10.1: كشف العملاء بقى جدول واحد بعرض الورقة كله. الجدولين جنب بعض (9.6)
       كانوا بيزنقوا الأسماء والأرقام في نص الصفحة والأرقام تبقى صغيرة. */
    return H(PdDoc, { width: 820, company: companyName, title: "كشف أرصدة العملاء", subtitle: "كما في " + asOfLabel, kpis },
      H("div", { className: "pd-cs", style: { gridTemplateColumns: "1fr" } },
        H(Table, { title: "العملاء — مدينون لنا", rows: cd.rows, total: cd.total }),
        (cp.rows || []).length ? H(Table, { title: "دفعات مقدمة من العملاء (أرصدة دائنة)", rows: cp.rows, total: cp.total }) : null));
  }
  return H(PdDoc, { width: 820, company: companyName, title: which === "customers" ? "كشف أرصدة العملاء" : which === "suppliers" ? "كشف أرصدة الموردين" : "كشف أرصدة العملاء والموردين", subtitle: "كما في " + asOfLabel, kpis },
    H("div", { className: "pd-cs", style: { gridTemplateColumns: ((showC && showS) ? "1fr 1fr" : "1fr") } },
      showC ? H(Table, { title: "العملاء — مدينون لنا", rows: cd.rows, total: cd.total }) : null,
      showC && (cp.rows || []).length ? H(Table, { title: "دفعات مقدمة من العملاء (أرصدة دائنة)", rows: cp.rows, total: cp.total }) : null,
      showS ? H(Table, { title: "الموردون — مدينون عليهم", rows: sd.rows, total: sd.total }) : null,
      showS && (sp.rows || []).length ? H(Table, { title: "دفعات مقدمة للموردين (أرصدة مدينة)", rows: sp.rows, total: sp.total }) : null));
}
function PdPartners({ report, companyName, yearLabel }) {
  const ps = (report && report.partners) || [];
  const t = (report && report.totals) || {};
  const kpis = [
    { label: "الربح الموزع", value: pdNum(t.profitShare), sub: ps.length + " شريك" },
    { label: "جاري الشركاء", value: pdNum(t.currentBal), sub: "أرصدة جاري الشركاء" },
    { label: "صافي المستحق", value: pdNum(t.net), sub: "ربح + جاري + إضافة/سحب", tone: "alt" },
    { label: "زكاة السنة", value: pdNum(t.zakat), sub: "من تقرير الزكاة" }
  ];
  return H(PdDoc, { width: 1160, company: companyName, title: "أرباح الشركاء وزكاة السنة المالية", subtitle: "عن سنة " + yearLabel, kpis },
    H("table", { className: "pd-t pd-partx" },
      H("thead", null, H("tr", null,
        H("th", { className: "lbl" }, "الشريك"),
        H("th", { className: "p" }, "الحصة"),
        H("th", { className: "n" }, "نصيبه من الربح"),
        H("th", { className: "n" }, "جاري الشريك"),
        H("th", { className: "n" }, "إضافة / سحب يدوي"),
        H("th", { className: "n" }, "صافي المستحق له"),
        H("th", { className: "n" }, "زكاة السنة"))),
      H("tbody", null,
        ps.map((p, i) => H("tr", { className: "pd-it", key: i },
          H("td", { className: "lbl", style: { fontWeight: 700 } }, p.name),
          H("td", { className: "p" }, (p.pct * 100).toFixed(1) + "%"),
          H("td", { className: "n" }, pdNum(p.profitShare)),
          H("td", { className: "n" }, pdNum(p.currentBal)),
          H("td", { className: "n" }, pdNum(p.manual || 0)),
          H("td", { className: "n" }, pdNum(p.net)),
          H("td", { className: "n" }, pdNum(p.zakat)))),
        H("tr", { className: "pd-grand" },
          H("td", null, "الإجمالي"),
          H("td", { className: "p" }, "100%"),
          H("td", { className: "n" }, pdNum(t.profitShare)),
          H("td", { className: "n" }, pdNum(t.currentBal)),
          H("td", { className: "n" }, pdNum(t.manual)),
          H("td", { className: "n" }, pdNum(t.net)),
          H("td", { className: "n" }, pdNum(t.zakat)))))
  );
}

const V = {
  ink:"#0A1B33", deep:"#0E2A52", blue:"#1F5FBF", brick:"#B4472C",
  bg:"#F6F7F9", line:"#E8EBF0", muted:"#68788C", soft:"#F1F4F9", brickSoft:"#FBEDE8"
};
const money = n => (n===null||n===undefined||isNaN(n)) ? "—" : Math.abs(n).toLocaleString("en-US",{maximumFractionDigits:0});
const moneyNeg = n => (n<0?"(":"") + money(n) + (n<0?")":"");
const FONT = "Arial, 'Liberation Sans', 'Noto Sans Arabic', 'Helvetica Neue', sans-serif";

/* ---- CSS ---- */
const CSS = `
/* حركة الضغط الخفيفة (v8.1) */
body.v12on button:not(:disabled),body.v12on .v12row,body.v12on .v12tile,body.v12on .card-hover,body.v12on select{transition:transform .18s cubic-bezier(.2,.8,.2,1),box-shadow .18s ease,background-color .18s ease;-webkit-tap-highlight-color:transparent}
body.v12on button:not(:disabled):active,body.v12on .v12row:active,body.v12on .v12tile:active,body.v12on .card-hover:active{transform:scale(.965)}
body.v12on .v12fab:active{transform:scale(.9) rotate(90deg)}
body.v12on .v12row svg:last-child,body.v12on .v12row > span svg{transition:transform .2s cubic-bezier(.2,.8,.2,1)}
body.v12on .v12row:active > span svg{transform:translateX(-4px)}
body.v12on .v12nav button:active{transform:scale(.92)}
body.v12on .v12nav button.on svg{animation:v12pop .28s cubic-bezier(.2,.8,.2,1)}
@keyframes v12pop{0%{transform:scale(.8)}60%{transform:scale(1.12)}100%{transform:scale(1)}}
@media (hover:hover){body.v12on .v12row:hover,body.v12on .v12tile:hover{transform:translateY(-1px)}}
/* أقسام بتتفتح وتتقفل + شارة «اضغط هنا» (v8.2) */
.v12sec.v12sectog{display:flex;align-items:center;gap:7px;width:100%;background:none;border:0;padding:5px 2px 8px;font-family:${FONT};cursor:pointer;text-align:right;justify-content:flex-start;-webkit-tap-highlight-color:transparent}
.v12sec.v12sectog .s{margin-inline-end:auto}
.v12chev{display:inline-flex;align-items:center;color:#93A6C0;transition:transform .22s cubic-bezier(.2,.8,.2,1)}
.v12chev.on{transform:rotate(180deg)}
.v12hint{display:inline-flex;align-items:center;gap:3px;background:${V.brickSoft};color:${V.brick};border:1px solid #F1CFC2;border-radius:999px;padding:2.5px 7px;font-size:9.4px;font-weight:800;line-height:1;margin-inline-end:auto;flex:0 0 auto;white-space:nowrap}
.v12hint svg{animation:v12bob 1.6s ease-in-out infinite}
.v12hintin{margin-inline-end:0;margin-inline-start:2px;font-size:8.8px;padding:2px 6px}
@keyframes v12bob{0%,100%{transform:translateY(-1px)}50%{transform:translateY(2px)}}
.v12fold{display:grid;grid-template-rows:0fr;transition:grid-template-rows .24s cubic-bezier(.2,.8,.2,1)}
.v12fold.on{grid-template-rows:1fr}
.v12fold>div{overflow:hidden;min-height:0}
@media (prefers-reduced-motion:reduce){body.v12on *,body.v12on *:before{transition:none !important;animation:none !important}body.v12on button:active,body.v12on .v12row:active,body.v12on .v12tile:active{transform:none !important}}

body.v12on #root > div > div.no-print div[style*="overflow-x: auto"]{display:none !important}
body.v12on #root > div > div.no-print > div[style*="position: fixed"]{display:none !important}
body.v12on [role="status"] span[style*="display: block"]{display:none !important}
body.v12on [role="status"]{padding:5px 14px !important;font-size:11px !important;line-height:1.5 !important}
body.v12on .v12sticky{top:0 !important;background:transparent !important;padding-top:0 !important;padding-bottom:0 !important}


body.v12on .v12sticky ~ .no-print{display:none !important}
body.v12on #root > div > div.no-print > div:last-child{display:none !important}
.v12nav{position:fixed;bottom:10px;left:50%;transform:translateX(-50%);width:calc(100% - 24px);max-width:520px;z-index:60;background:#fff;border:1px solid #E8EBF0;border-radius:24px;box-shadow:0 14px 32px rgba(10,27,51,.14);display:flex;align-items:stretch;gap:4px;padding:7px 8px calc(7px + env(safe-area-inset-bottom,0px));font-family:${FONT}}
.v12nav button{flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;background:none;border:0;padding:8px 3px;border-radius:18px;color:#5B6B84;font:600 10.5px/1.25 ${FONT};cursor:pointer;white-space:nowrap;overflow:hidden}
.v12nav button.on{background:#EAF1FB;color:#1F5FBF;font-weight:800}
.v12nav button:disabled{color:#B8C3D3;cursor:not-allowed}
.selim-draftbar{margin:0 0 12px;padding:12px 14px;border-radius:16px;background:#EAF1FB;border:1px solid #D3E1F7;font-family:${FONT}}
.selim-draftbar-t{font:800 12.5px/1.4 ${FONT};color:#0E2A52}
.selim-draftbar-s{font:600 11.5px/1.6 ${FONT};color:#5B6B84;margin-top:2px}
.selim-draftbar-b{display:flex;gap:8px;margin-top:10px}
.selim-draftbar-b button{flex:1 1 0;padding:9px 12px;border-radius:12px;font:800 12px/1 ${FONT};cursor:pointer;border:1.5px solid #1F5FBF;background:#fff;color:#1F5FBF}
.selim-draftbar-b button.prim{background:#0E2A52;border-color:#0E2A52;color:#fff}
.v12json{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;margin-top:10px;padding:12px 14px;border-radius:16px;border:1.5px dashed #C7D8F2;background:#fff;color:#0E2A52;font:700 12.5px ${FONT};cursor:pointer}
.v12json:disabled{opacity:.65;cursor:wait}
.v12wrap{max-width:760px;margin:0 auto;padding:14px 14px calc(var(--selim-navh, 96px) + 62px);font-family:${FONT}}
.v12hdr{background:#fff;border-radius:0 0 26px 26px;box-shadow:0 6px 22px rgba(10,27,51,.06);padding:calc(12px + env(safe-area-inset-top)) 14px 14px}
.v12hdr .row{display:flex;align-items:center;gap:9px;max-width:760px;margin:0 auto}
.v12hdr .t1{font-size:17px;font-weight:700;color:${V.ink};line-height:1.25}
.v12hdr .t2{font-size:10.8px;color:${V.muted};margin-top:2px;font-weight:500}
.v12icb{width:36px;height:36px;border-radius:13px;background:${V.soft};color:${V.ink};display:flex;align-items:center;justify-content:center;border:0;cursor:pointer;flex:0 0 36px}
.v12logo{width:36px;height:36px;border-radius:13px;background:${V.deep};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:17px;flex:0 0 36px}
.v12years{display:flex;gap:7px;margin:2px 0 14px}
.v12years button{flex:1;border:0;padding:9px 0;border-radius:13px;font-family:${FONT};font-size:12.5px;font-weight:600;color:${V.muted};background:#fff;box-shadow:0 1px 6px rgba(10,27,51,.05);cursor:pointer}
.v12years button.on{background:${V.deep};color:#fff;box-shadow:0 8px 18px rgba(14,42,82,.22)}
.v12sec{display:flex;align-items:baseline;justify-content:space-between;margin:2px 2px 9px}
.v12sec .h{font-size:13.6px;font-weight:700;color:${V.ink}}
.v12sec .s{font-size:10.6px;color:${V.muted};font-weight:500}
.v12grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
@media(min-width:700px){.v12grid{grid-template-columns:repeat(4,1fr)}}
.v12tile{background:#fff;border:0;border-radius:16px;padding:10px 9px 9px;box-shadow:0 2px 10px rgba(10,27,51,.05);cursor:pointer;text-align:right;font-family:${FONT};position:relative}
.v12tile .m{font-size:12.4px;font-weight:700;color:${V.ink}}
.v12tile .v{font-size:10.8px;font-weight:700;color:${V.deep};margin-top:3px;font-variant-numeric:tabular-nums;direction:ltr;text-align:right}
.v12tile .d{display:flex;gap:3px;margin-top:7px}
.v12tile .d i{width:6px;height:6px;border-radius:50%;background:#D7E2F2;display:block}
.v12tile .d i.ok{background:${V.blue}}
.v12tile .d i.warn{background:${V.brick}}
.v12tile.empty{background:transparent;box-shadow:none;border:1.4px dashed #D8DFE9;color:#93A6C0}
.v12tile.empty .m{color:#93A6C0;font-size:11px;font-weight:600}
.v12act{display:flex;align-items:center;gap:11px;background:#fff;border-radius:20px;padding:12px 13px;margin-top:9px;box-shadow:0 2px 12px rgba(10,27,51,.06);cursor:pointer;border:0;width:100%;font-family:${FONT};text-align:right}
.v12act .ib{width:38px;height:38px;border-radius:13px;display:flex;align-items:center;justify-content:center;flex:0 0 38px}
.v12act .nm{font-size:13.2px;font-weight:700;color:${V.ink}}
.v12act .mt{font-size:10.4px;color:${V.muted};margin-top:2px;font-weight:500}
.v12hero{margin:12px 0 0;border-radius:24px;padding:16px 16px;color:#fff;background:linear-gradient(150deg,#0B2040 0%,#123A73 100%);box-shadow:0 18px 40px rgba(11,32,64,.26)}
.v12hero .lb{font-size:10.8px;color:#BFD4F1;font-weight:600}
.v12hero .big{font-size:30px;font-weight:700;margin-top:2px;letter-spacing:-.4px;font-variant-numeric:tabular-nums;direction:ltr;text-align:right}
.v12hero .big small{font-size:13px;font-weight:600;color:#CFE0F8;margin-inline-start:5px}
.v12hero .sub{display:flex;gap:18px;margin-top:11px;padding-top:10px;border-top:1px solid rgba(255,255,255,.16)}
.v12hero .sub div{font-size:10.2px;color:#BFD4F1;font-weight:500}
.v12hero .sub b{display:block;font-size:13px;color:#fff;font-weight:700;margin-top:2px;font-variant-numeric:tabular-nums;direction:ltr}
.v12seg{display:flex;gap:4px;margin:14px 0 10px;background:#ECEFF4;border-radius:16px;padding:4px}
.v12seg button{flex:1;border:0;background:transparent;font-family:${FONT};font-size:12.4px;font-weight:600;color:#61748C;padding:9px 0;border-radius:12px;cursor:pointer}
.v12seg button.on{background:#fff;color:${V.deep};box-shadow:0 2px 8px rgba(10,27,51,.10)}
.v12list{background:#fff;border-radius:18px;box-shadow:0 2px 12px rgba(10,27,51,.06);overflow:hidden}
.v12row{display:flex;align-items:center;gap:10px;padding:11px 12px;border-bottom:1px solid #F1F4F9;cursor:pointer;background:none;border-left:0;border-right:0;border-top:0;width:100%;font-family:${FONT};text-align:right}
.v12row:last-child{border-bottom:0}
.v12row .ib{width:32px;height:32px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex:0 0 32px}
.v12row .nm{font-size:12.6px;font-weight:600;color:${V.ink};flex:1}
.v12row .sub{font-size:10px;color:${V.muted};font-weight:500;margin-top:1px}
.v12row .vl{font-size:11.8px;font-weight:700;color:${V.deep};font-variant-numeric:tabular-nums;direction:ltr}
.v12grp{font-size:11px;font-weight:700;color:${V.brick};margin:14px 4px 7px}
.v12mini{display:flex;gap:8px;background:#fff;border-radius:16px;padding:10px 12px;box-shadow:0 4px 14px rgba(10,27,51,.06);margin:0 0 10px}.v12mini>div{flex:1;min-width:0;text-align:center}.v12mini span{display:block;font-size:10.4px;color:#68788C;font-weight:600;margin-bottom:2px}.v12mini b{display:block;font-size:13px;font-weight:800;color:#0E2A52;font-variant-numeric:tabular-nums}.v12ctx{display:flex;align-items:center;gap:8px;background:#fff;border-radius:18px;padding:8px 10px;box-shadow:0 4px 14px rgba(10,27,51,.06);margin:0 0 10px;position:sticky;top:6px;z-index:20}
.v12ctx .co{display:flex;align-items:center;gap:6px;border:0;background:none;font-family:${FONT};font-weight:700;font-size:13px;color:${V.ink};padding:4px 6px;border-radius:10px;max-width:52%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.v12ctx .mon{margin-right:auto;display:flex;align-items:center;gap:4px;background:${V.soft};border-radius:12px;padding:3px 4px}
.v12ctx .mon b{font-size:12px;font-weight:700;color:${V.deep};padding:0 4px;white-space:nowrap}
.v12ctxb{border:0;background:#fff;color:${V.deep};width:26px;height:26px;border-radius:9px;display:flex;align-items:center;justify-content:center;cursor:pointer}
.v12ctxb:disabled{opacity:.3}
.v12pipe{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0 0}
.v12st{border:1.5px solid ${V.line};background:#fff;border-radius:16px;padding:9px 6px;text-align:center;font-family:${FONT};cursor:pointer}
.v12st .i{display:flex;justify-content:center;color:${V.muted}}
.v12st .t{font-size:11.5px;font-weight:700;color:${V.ink};margin-top:3px}
.v12st .d{font-size:10px;color:${V.muted};margin-top:1px}
.v12st.ok{border-color:#CFE0F7;background:#F3F8FE}.v12st.ok .i{color:#1B4A93}
.v12st.warn{border-color:#F3D3C8;background:${V.brickSoft}}.v12st.warn .i{color:${V.brick}}
.v12st.idle{opacity:.75}
.v12strip{display:flex;align-items:flex-end;gap:4px;height:64px;padding:0 2px;margin:2px 0 0}
.v12strip .sb{flex:1;border:0;background:none;padding:0;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:3px;height:100%;cursor:pointer}
.v12strip .sb i{display:block;width:100%;border-radius:5px 5px 2px 2px;background:linear-gradient(180deg,#3E7AD1,#1F5FBF)}
.v12strip .sb.on i{background:linear-gradient(180deg,#C9563A,#B4472C)}
.v12strip .sb.empty i{background:#F4F7FB;border:1px dashed #D6DFEB}
.v12strip .sb span{font-size:8.5px;color:#9AA8BA}
.v12strip .sb.on span{color:${V.brick};font-weight:700}
.v12fam{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:6px 0 0}
.v12tile2{border:1px solid ${V.line};background:#fff;border-radius:16px;padding:10px 6px;text-align:center;font-family:${FONT};cursor:pointer}
.v12tile2 .ti{width:34px;height:34px;border-radius:12px;margin:0 auto 6px;display:flex;align-items:center;justify-content:center}
.v12tile2 .tt{font-size:10.5px;font-weight:700;color:${V.ink};line-height:1.3}
.v12search{display:flex;align-items:center;gap:8px;background:#fff;border:1.5px solid ${V.line};border-radius:14px;padding:9px 12px;margin:10px 0 0}
.v12exrow{display:flex;gap:12px;padding:2px 14px 12px;align-items:center}
.v12a4{width:74px;height:104px;background:#fff;border:1px solid ${V.line};border-radius:6px;box-shadow:0 6px 16px rgba(10,27,51,.10);padding:8px 7px;display:flex;flex-direction:column;gap:4px;flex:0 0 auto}
.v12a4 i{display:block;height:4px;border-radius:2px;background:#E7EDF6}
.v12a4 i.h{height:7px;background:#C9D8EC;width:62%}
.v12a4 span{margin-top:auto;font-size:7.5px;color:#9AA8BA;text-align:center}
.v12exinfo .k{font-size:12px;font-weight:700;color:${V.ink}}
.v12exinfo .s{font-size:10.5px;color:${V.muted};margin-top:2px}
.v12search input{border:0;outline:0;font-family:${FONT};font-size:12.5px;flex:1;background:none;color:${V.ink}}
.v12empty2{padding:18px 6px;text-align:center;font-size:12px;color:${V.muted}}
.v12mbar{background:#fff;border-radius:0 0 26px 26px;box-shadow:0 6px 22px rgba(10,27,51,.06);padding:10px 14px}
.v12stepper{display:flex;align-items:center;gap:8px;background:${V.soft};border-radius:14px;padding:5px 6px}
.v12stepper button{width:24px;height:24px;border:0;background:transparent;color:${V.deep};cursor:pointer;display:flex;align-items:center;justify-content:center}
.v12stepper .cur{font-size:13.4px;font-weight:700;color:${V.ink};min-width:84px;text-align:center}
.v12rbar{position:sticky;top:0;z-index:40;background:#fff;box-shadow:0 6px 22px rgba(10,27,51,.07);border-radius:0 0 24px 24px;padding:10px 14px}
.v12rbar .r1{display:flex;align-items:center;gap:9px;max-width:1180px;margin:0 auto}
.v12rbar .ttl{flex:1;min-width:0}
.v12rbar .n{font-size:15px;font-weight:700;color:${V.ink};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v12rbar .p{font-size:10.4px;color:${V.muted};margin-top:2px;font-weight:500}
.v12rbar .r2{display:flex;align-items:center;gap:7px;max-width:1180px;margin:9px auto 0;flex-wrap:wrap}
.v12pill{display:inline-flex;align-items:center;gap:6px;background:${V.soft};color:${V.ink};border-radius:12px;padding:6px 10px;font-size:10.8px;font-weight:600;border:0;font-family:${FONT};cursor:pointer}
.v12pill.br{background:${V.brickSoft};color:${V.brick}}
.v12sw{width:32px;height:19px;border-radius:20px;background:#DCE2EB;position:relative;transition:.2s;flex:0 0 32px}
.v12sw i{position:absolute;top:2px;right:2px;width:15px;height:15px;border-radius:50%;background:#fff;transition:.2s;display:block}
.v12sw.on{background:${V.brick}}
.v12sw.on i{right:15px}
.v12fab{position:fixed;bottom:calc(var(--selim-navh, 96px) + 14px);left:16px;z-index:55;width:56px;height:56px;border-radius:20px;border:0;background:linear-gradient(135deg,#C05536,#A03D25);color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 10px 22px rgba(180,71,44,.34);cursor:pointer}
.v12scrim{position:fixed;inset:0;background:rgba(8,31,66,.42);z-index:80}
.v12sheet{position:fixed;left:0;right:0;bottom:0;z-index:81;background:#fff;border-radius:24px 24px 0 0;padding:8px 16px 18px;box-shadow:0 -14px 40px rgba(8,31,66,.22);max-height:86vh;overflow:auto}
.v12grab{width:38px;height:4px;border-radius:4px;background:#D7E2F2;margin:4px auto 12px}
.v12sh{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
.v12sh .t{font-size:14px;font-weight:700;color:${V.ink}}
.v12note{font-size:10.4px;color:${V.muted};margin-top:10px;line-height:1.6}
.v12empty{background:#fff;border-radius:18px;padding:18px;text-align:center;color:${V.muted};font-size:12px;box-shadow:0 2px 12px rgba(10,27,51,.05)}
body.v12on .v12sticky ~ div{max-width:100% !important;overflow-x:auto;-webkit-overflow-scrolling:touch}
@media screen and (max-width:760px){
body.v12on #root .v12bs{display:grid !important;grid-template-columns:1fr !important;gap:10px !important;min-width:0 !important}
body.v12on #root .v12bs > div{display:contents !important}
body.v12on #root .v12bs [data-col="A"]{order:1}
body.v12on #root .v12bs [data-col="L"]{order:2}
body.v12on .v12sticky ~ div div[style*="min-width: 560px"]{min-width:0 !important;width:100% !important}
body.v12on .v12sticky ~ div .tbl-scroll{position:relative;overflow-x:auto;-webkit-overflow-scrolling:touch;box-shadow:inset -14px 0 12px -12px rgba(10,27,51,.18)}
body.v12on .v12sticky ~ div .tbl-scroll:before{content:"";position:absolute;top:0;bottom:0;right:0;width:3px;background:linear-gradient(180deg,#1F5FBF,#4C8BE0);opacity:.35;border-radius:3px}
}
.v12clist{display:grid;grid-template-columns:1fr;gap:12px}
.v12cc{background:#fff;border-radius:20px;box-shadow:0 3px 16px rgba(10,27,51,.07);padding:15px 16px;font-family:${FONT}}
.v12cc .top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.v12cc .n{font-size:16.5px;font-weight:800;color:#0A1B33;letter-spacing:-.2px}
.v12cc .m{font-size:11.5px;color:#68788C;margin-top:4px;display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.v12cc .chip{background:#EAF1FB;color:#1F5FBF;font-weight:700;border-radius:999px;padding:2px 9px;font-size:10.6px}
.v12cc .acts{display:flex;gap:7px;margin-top:13px;flex-wrap:wrap}
.v12cc .acts button{border:0;border-radius:13px;padding:9px 15px;font:700 12.3px ${FONT};cursor:pointer}
.v12cc .acts .p{background:linear-gradient(135deg,#1F5FBF,#154B9B);color:#fff;box-shadow:0 6px 14px rgba(31,95,191,.26)}
.v12cc .acts .s{background:#F1F4F9;color:#0E2A52}
.v12cc .acts .d{background:#FBEDE8;color:#B4472C;margin-inline-start:auto}
.v12add{width:100%;margin-top:14px;border:1.5px dashed #C3D0E2;background:#fff;border-radius:18px;padding:15px;font:700 13px ${FONT};color:#1F5FBF;cursor:pointer}
@media(min-width:900px){.v12clist{grid-template-columns:1fr 1fr}}
@media(min-width:900px){
.v12hdr{max-width:760px;margin:16px auto 0;border-radius:24px}
.v12wrap{padding-top:18px}
}

/* 8.32: أيقونات بلونين وكروت أوضح */
.ib{display:flex;align-items:center;justify-content:center;width:50px !important;height:50px !important;flex:0 0 50px !important;border-radius:17px !important;background:linear-gradient(145deg,#1F5FBF,#123E7F) !important;color:#fff !important;box-shadow:0 6px 14px rgba(15,107,85,.28),inset 0 1px 0 rgba(255,255,255,.25)}
.ib svg{width:25px;height:25px;stroke-width:1.9}
.ib svg path{fill:currentColor;fill-opacity:.22}
.ib.gold{background:linear-gradient(145deg,#C05536,#A03D25) !important;color:#FFFFFF !important;box-shadow:0 6px 14px rgba(180,71,44,.3)}
.v12row .ib{width:40px !important;height:40px !important;flex:0 0 40px !important;border-radius:13px !important;background:#E4EDFB !important;color:#1F5FBF !important;box-shadow:none}
.v12row .ib svg{width:21px;height:21px}
.v12act{border:1px solid #DCE4EC !important;border-radius:22px !important;box-shadow:0 8px 22px rgba(10,27,51,.08) !important;transition:transform .12s}
.v12act:active,.v12tile:active{transform:scale(.97)}
.v12hero{position:relative;overflow:hidden;border-radius:28px;padding:20px 18px}
.v12hero::after{content:"";position:absolute;left:-55px;top:-65px;width:170px;height:170px;border-radius:50%;border:26px solid rgba(255,255,255,.07);pointer-events:none}
.v12hero .big{font-size:34px}
.v12list{border:1px solid #DCE4EC;border-radius:22px}
.v12row{padding:13px 14px}
.v12tile{border:1px solid #DCE4EC;border-top:4px solid #1F5FBF;border-radius:16px;padding:10px 9px}
.v12tile.empty{border:1.5px dashed #C6D4E6}
.v12fab{background:#E8A93A !important;color:#2B1D00 !important;border-radius:20px !important}
.v12icb{border-radius:14px}
.v12nav button.on{background:#1F5FBF;color:#fff;border-radius:16px}
.selim-bnav.hide{display:none !important}
.v12nav button.up{background:#E4EDFB;color:#1F5FBF;border-radius:16px;font-weight:800}
.v12nav button.up.on{background:#0E2A52;color:#fff;box-shadow:0 6px 14px rgba(14,42,82,.28)}
.v12arch{display:flex;align-items:center;gap:8px;width:100%;background:#fff;border:1px solid #E8EBF0;border-radius:16px;padding:10px 12px;margin-top:10px;color:#0E2A52;font-weight:700;font-size:12px;cursor:pointer;font-family:${FONT}}
.v12arch .i{width:30px;height:30px;border-radius:10px;background:#E4EDFB;color:#1F5FBF;display:flex;align-items:center;justify-content:center;flex:0 0 30px}
.v12arch .s{font-size:10.5px;font-weight:600;color:#68788C}
.v12nav button svg{width:20px;height:20px;flex:0 0 20px}
`;

/* ---- icons ---- */
const I = (d,size=18)=>H("svg",{width:size,height:size,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:1.8,strokeLinecap:"round",strokeLinejoin:"round"},H("path",{d:d}));
function icb(path, onClick, title){ return H("button",{className:"v12icb",onClick,title,type:"button"}, H("svg",{width:18,height:18,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:1.8,strokeLinecap:"round",strokeLinejoin:"round"}, H("path",{d:path}))); }
const P = {
  back:"M9 5l7 7-7 7", chev:"M15 5l-7 7 7 7", plus:"M12 5v14M5 12h14",
  search:"M11 11m-6.2 0a6.2 6.2 0 1 0 12.4 0a6.2 6.2 0 1 0 -12.4 0M20 20l-4.2-4.2",
  file:"M6 3.5h7l5 5V20a1 1 0 01-1 1H6a1 1 0 01-1-1V4.5a1 1 0 011-1zM13 3.5V9h5",
  bank:"M3.5 9.5L12 4l8.5 5.5M5.5 10.5v7M10 10.5v7M14 10.5v7M18.5 10.5v7M3.5 20h17",
  grid:"M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  scale:"M12 4v16M6 8h12M6 8l-2.5 6h5L6 8zM18 8l-2.5 6h5L18 8zM8 20h8",
  users:"M9 12a3.2 3.2 0 100-6.4A3.2 3.2 0 009 12zM3.5 20c0-3.3 2.5-5.5 5.5-5.5s5.5 2.2 5.5 5.5",
  export:"M12 16V4M8 8l4-4 4 4M5 15v3.5A1.5 1.5 0 006.5 20h11A1.5 1.5 0 0019 18.5V15",
  upload:"M12 16V4M8 8l4-4 4 4M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3",
  trend:"M4 16l5-5 3.5 3L20 7M15 7h5v5", calc:"M5 3.5h14v17H5zM8.5 8h7M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01",
  check:"M5 12.5l4.5 4.5L19 7", layers:"M12 3.5l8 4.5-8 4.5-8-4.5 8-4.5zM4 12.5l8 4.5 8-4.5M4 16.5l8 4.5 8-4.5"
};
const ICON_BY_KEY = {
  home:"grid", income_monthly:"file", income_annual:"layers", balance:"scale", compare:"trend",
  equity:"trend", debtors_top:"users", debtors_compare:"users", customers_suppliers:"layers",
  expense_review:"calc", branch_income:"build", partners:"users", fixed_assets:"scale", profit_dist:"calc"
};

/* ---- companies home ---- */
function useV12(){
  React.useEffect(function(){
    document.body.classList.add("v12on");
    return function(){ document.body.classList.remove("v12on"); };
  }, []);
}
function V12Nav(p){
  const a = p.active;
  const items = [
    ["home", "الشهر", P.grid, p.onHome],
    ["library", "التقارير", P.file, p.onLibrary],
    ["upload", "رفع ميزان", P.plus, p.onUpload],
    ["zakat", "الزكاة", P.bank, p.onZakat],
    ["companies", "الشركات", P.layers, p.onCompanies]
  ];
  return H("nav", { className: "v12nav no-print" }, items.map(function(it){
    return H("button", { key: it[0], className: (a === it[0] ? "on " : "") + (it[0] === "upload" ? "up" : ""), onClick: it[3] || null, disabled: !it[3] },
      H("svg", { width: 19, height: 19, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: it[2] })),
      it[1]);
  }));
}

function V12Companies(p){
  useV12();
  const list = p.companies || [];
  const roleOf = c => {
    try { return typeof getRole === "function" ? getRole(c, p.user) : "owner"; } catch (e) { return "owner"; }
  };
  const ask = (msg, def) => {
    const v = window.prompt(msg, def || "");
    return v === null ? null : v.trim();
  };
  return H("div", null,
    H("div", { className: "v12hdr" },
      H("div", { className: "row" },
        H("div", { style: { flex: 1, minWidth: 0 } },
          H("div", { className: "t1" }, "الشركات والفروع"),
          H("div", { className: "t2" }, list.length + " شركة · كل شركة بقوائمها وزكاتها · نسخة " + APP_VERSION)),
        H("button", { className: "v12icb", title: "إضافة شركة", onClick: function(){
          const nm = ask("اسم الشركة أو الفرع الجديد:");
          if (nm) p.onAdd(nm);
        } }, H("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" }, H("path", { d: P.plus }))))),
    H("div", { className: "v12wrap" },
      H("div", { className: "v12clist" }, list.map(function(c){
        const role = roleOf(c);
        const owner = role === "owner";
        const pc = c.periodCount !== undefined ? c.periodCount : ((c.periods || []).length);
        return H("div", { className: "v12cc", key: c.id },
          H("div", { className: "top" },
            H("div", { style: { minWidth: 0 } },
              H("div", { className: "n" }, c.name),
              H("div", { className: "m" },
                H("span", { className: "chip" }, role === "owner" ? "مالك" : role === "editor" ? "تعديل" : "مشاهدة"),
                H("span", null, pc ? (pc + " فترة مرفوعة") : "بدون بيانات بعد")))),
          H("div", { className: "acts" },
            H("button", { className: "p", onClick: function(){ p.onOpen(c.id); } }, "فتح"),
            H("button", { className: "s", onClick: function(){ p.onOpenZakat(c.id); } }, "الزكاة"),
            owner ? H("button", { className: "s", onClick: function(){
              const em = ask("إيميل الشخص اللي عايز تشاركه:");
              if (!em) return;
              const edit = window.confirm("موافق = صلاحية تعديل، إلغاء = مشاهدة فقط.");
              p.onShare(c.id, em, edit ? "editor" : "viewer");
            } }, "مشاركة") : null,
            owner ? H("button", { className: "s", onClick: function(){
              const nm = ask("الاسم الجديد:", c.name);
              if (nm && nm !== c.name) p.onRename(c.id, nm);
            } }, "تسمية") : null,
            owner ? H("button", { className: "d", onClick: function(){
              if (window.confirm("متأكد من حذف " + c.name + "؟")) p.onDelete(c.id);
            } }, "حذف") : null));
      })),
      H("button", { className: "v12add", onClick: function(){
        const nm = ask("اسم الشركة أو الفرع الجديد:");
        if (nm) p.onAdd(nm);
      } }, "+ إضافة شركة أو فرع"),
      /* 8.19: تنزيل نسخة JSON — زرار عادي هنا بس، مش عائم على كل الشاشات */
      H("button", { className: "v12json", id: "jsonExportBtn819", onClick: function(ev){
        if (typeof window.selimExportJSON816 === "function") window.selimExportJSON816(ev.currentTarget);
      } }, "\u2B07 \u0646\u0632\u0651\u0644 \u0646\u0633\u062e\u0629 JSON \u0645\u0646 \u0628\u064a\u0627\u0646\u0627\u062a\u0643")));
}

/* ===== 9.0: شريط السياق، خط الفترة، شريط الشهور، وصفوف النتيجة ===== */
function ZakatScreen(p){
  return H("div", null,
    H("div", { style: { maxWidth: 1180, margin: "0 auto", padding: "12px 14px 0" } },
      V12CtxBar({ company: p.company, period: p.period, onCompanies: p.onCompanies, onPrev: p.onPrev, onNext: p.onNext })),
    H(ZakatModule, { data: p.data, setData: p.setData, readOnly: p.readOnly, savedClass: p.savedClass, companyName: p.companyName }));
}

function V12Chev(dir){
  return H("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round" },
    H("path", { d: dir === "next" ? P.back : P.chev }));
}
function V12CtxBar(p){
  const per = p.period;
  const label = per ? (MONTH_NAMES[per.month - 1] + " " + per.year) : (p.year ? ("سنة " + p.year) : "—");
  return H("div", { className: "v12ctx no-print" },
    H("button", { className: "co", onClick: p.onCompanies || null, disabled: !p.onCompanies, title: "الشركات والفروع" },
      H("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P.layers })),
      H("span", null, p.company ? p.company.name : "")),
    H("div", { className: "mon" },
      p.mode === "year" ? null : H("button", { className: "v12ctxb", onClick: p.onPrev || null, disabled: !p.onPrev, title: "الشهر السابق", "aria-label": "الشهر السابق" }, V12Chev("prev")),
      H("b", null, label),
      p.mode === "year" ? null : H("button", { className: "v12ctxb", onClick: p.onNext || null, disabled: !p.onNext, title: "الشهر التالي", "aria-label": "الشهر التالي" }, V12Chev("next"))));
}
function V12Hero(p){
  const f = p.figures || {};
  const per = p.period;
  return H("div", { className: "v12hero" },
    H("div", { className: "lb" }, per ? ("صافي ربح " + MONTH_NAMES[per.month - 1]) : "صافي الربح"),
    H("div", { className: "big" }, money(f.netProfit), H("small", null, "ج.م")),
    H("div", { className: "sub" },
      H("div", null, "إجمالي الأصول", H("b", null, money(f.totalAssets))),
      H("div", null, "صافي المبيعات", H("b", null, money(f.netSales)))));
}
function V12Pipe(p){
  const rows = p.rows || [];
  const total = rows.length;
  const classified = rows.filter(function(r){ return !!r.category; }).length;
  const has = total > 0;
  const clsDone = has && classified === total;
  const st = function(cls, icon, t, d, on){
    return H("button", { className: "v12st " + cls, onClick: on || null, disabled: !on, title: t },
      H("div", { className: "i" }, H("svg", { width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P[icon] || P.file }))),
      H("div", { className: "t" }, t),
      H("div", { className: "d" }, d));
  };
  return H("div", null,
    H("div", { className: "v12pipe" },
      st(has ? "ok" : "warn", has ? "check" : "upload", "الميزان", has ? "مرفوع" : "ناقص", p.onTrial),
      st(!has ? "idle" : clsDone ? "ok" : "warn", clsDone ? "check" : "calc", "التصنيف", !has ? "بعد الميزان" : clsDone ? "مكتمل" : (total - classified) + " حساب", p.onClassify),
      st(clsDone ? "ok" : "idle", clsDone ? "check" : "file", "القوائم", clsDone ? "جاهزة" : "بعد التصنيف", p.onLibrary)),
    p.action || null);
}
function V12MonthStrip(p){
  const ms = p.months || [];
  const mx = ms.reduce(function(a, x){ return Math.max(a, Math.abs((x.net || 0))); }, 1) || 1;
  return H("div", { className: "v12strip" }, ms.map(function(x){
    const h = x.per ? Math.max(16, Math.round(Math.abs(x.net || 0) / mx * 100)) : 8;
    return H("button", {
      key: x.m,
      className: "sb" + (x.m === p.current ? " on" : "") + (x.per ? "" : " empty"),
      onClick: function(){ if (x.per && p.onPick) p.onPick(x.per.id); else if (!x.per && p.onUpload) p.onUpload(); },
      title: MONTH_NAMES[x.m - 1] + (x.per ? " — " + money(x.net) : " — مش مرفوع")
    }, H("i", { style: { height: h + "%" } }), H("span", null, x.m));
  }));
}
function V12ResultRows(p){
  const r = function(k, label, icon, tint, fg){
    return H("button", { key: k, className: "v12row", onClick: function(){ p.onReport(k); } },
      H("div", { className: "ib", style: { background: tint, color: fg } },
        H("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P[icon] || P.file }))),
      H("div", { className: "nm" }, label),
      H("span", { style: { color: "#C3D0E2" } }, H("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P.chev }))));
  };
  return H("div", { className: "v12list", style: { marginTop: 10 } },
    r("income_monthly", "قائمة الدخل الشهري", "file", "#EAF1FB", V.blue),
    r("balance", "المركز المالي", "scale", V.brickSoft, V.brick),
    r("equity", "التغير في حقوق الملكية", "trend", "#E9EFF8", V.deep),
    H("button", { className: "v12row", style: { background: "#F7FAFF" }, onClick: p.onLibrary },
      H("div", { className: "ib", style: { background: "#E7EEF9", color: V.deep } },
        H("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P.grid }))),
      H("div", { className: "nm", style: { color: V.deep } }, "كل التقارير · " + STMT_TABS.length),
      H("span", { style: { color: V.deep } }, H("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P.chev })))));
}

function V12CompanyHome(p){
  useV12();
  const [openMonths, setOpenMonths] = React.useState(function(){ try { return localStorage.getItem("selim_months_open") !== "0"; } catch (e) { return true; } });
  const toggleMonths = function(){ setOpenMonths(function(o){ const n = !o; try { localStorage.setItem("selim_months_open", n ? "1" : "0"); } catch (e) {} return n; }); };
  const periods = p.periods || [];
  const years = (p.availableYears && p.availableYears.length) ? p.availableYears : [p.year];
  const cogsMethod = p.company && p.company.cogsMethod;
  const monthData = React.useMemo(() => {
    const yp = periods.filter(x => x.year === p.year);
    const byMonth = {};
    yp.forEach(x => { byMonth[x.month] = x; });
    const out = [];
    for (let m = 1; m <= 12; m++) {
      const per = byMonth[m];
      let net = null, classified = false, fig = null;
      if (per && per.rows) {
        try {
          fig = computeFigures(per.rows, per.openingInventory || 0, cogsMethod);
          net = fig.netProfit;
          classified = per.rows.length > 0 && per.rows.every(r => !!r.category);
        } catch (e) { net = null; }
      }
      out.push({ m: m, per: per, net: net, classified: classified, fig: fig });
    }
    return { months: out, count: yp.length };
  }, [periods, p.year, cogsMethod]);
  const sortedYear = periods.filter(x => x.year === p.year).slice().sort(function(a, b){ return a.month - b.month; });
  const active = (p.activeId && sortedYear.find(function(x){ return x.id === p.activeId; })) || sortedYear[sortedYear.length - 1] || null;
  const activeIdx = active ? sortedYear.findIndex(function(x){ return x.id === active.id; }) : -1;
  const cur = active ? monthData.months[active.month - 1] : null;
  const figures = cur && cur.fig ? cur.fig : {};
  const rows = active ? (active.rows || []) : [];
  const total = rows.length, classified = rows.filter(function(r){ return !!r.category; }).length;
  const clsDone = total > 0 && classified === total;
  const action = !active
    ? H("button", { className: "v12act", style: { background: V.brick, color: "#fff", justifyContent: "center", marginTop: 10 }, onClick: p.onUpload }, "ارفع ميزان الشهر")
    : !clsDone
      ? H("button", { className: "v12act", style: { background: V.brick, color: "#fff", justifyContent: "center", marginTop: 10 }, onClick: function(){ p.onClassify(active.id); } }, "كمّل تصنيف " + (total - classified) + " حساب")
      : null;
  const tiles = monthData.months.map(x => {
    const per = x.per, net = x.net, classified2 = x.classified;
    return H("button", { key: x.m, className: "v12tile" + (per ? "" : " empty"), onClick: () => per ? p.onOpenMonth(per.id) : p.onUpload() },
      H("div", { className: "m" }, MONTH_NAMES[x.m - 1]),
      per ? H("div", { className: "v" }, money(net)) : null,
      H("div", { className: "d" },
        H("i", { className: per ? "ok" : "" }),
        H("i", { className: per ? (classified2 ? "ok" : "warn") : "" }),
        H("i", { className: per ? "ok" : "" })));
  });
  const count = monthData.count;
  return H("div", null,
    H("div", { className: "v12wrap" },
      years.length > 1 ? H("div", { className: "v12years" }, years.map(y => H("button", { key: y, className: y === p.year ? "on" : "", onClick: () => p.onPickYear(y) }, y))) : null,
      V12CtxBar({ company: p.company, period: active, onCompanies: p.onCompanies, onPrev: activeIdx > 0 ? function(){ p.onOpenMonth(sortedYear[activeIdx - 1].id); } : null, onNext: activeIdx >= 0 && activeIdx < sortedYear.length - 1 ? function(){ p.onOpenMonth(sortedYear[activeIdx + 1].id); } : null }),
      V12Hero({ period: active, figures: figures }),
      H("div", { className: "v12list", style: { marginTop: 10, padding: "10px 12px 6px" } },
        H("div", { style: { display: "flex", alignItems: "baseline", gap: 8 } },
          H("div", { style: { fontSize: 12, fontWeight: 700, color: V.ink } }, "شهور " + p.year),
          H("div", { style: { fontSize: 10.5, color: V.muted } }, count + " من 12")),
        V12MonthStrip({ months: monthData.months, current: active ? active.month : 0, onPick: p.onOpenMonth, onUpload: p.onUpload })),
      V12Pipe({ rows: rows, onTrial: active ? function(){ p.onOpenMonth(active.id); } : p.onUpload, onClassify: active ? function(){ p.onClassify(active.id); } : null, onLibrary: p.onLibrary, action: action }),
      V12ResultRows({ onReport: p.onReport, onLibrary: p.onLibrary }),
      H("button", { className: "v12sec v12sectog", onClick: toggleMonths, "aria-expanded": openMonths, style: { marginTop: 12 } },
        H("div", { className: "h" }, "كل الشهور"),
        H("div", { className: "s" }, count + " من 12 مرفوعة"),
        openMonths ? null : H("span", { className: "v12hint" }, "اضغط هنا",
          H("svg", { width: 11, height: 11, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.6, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: "M6 9l6 6 6-6" }))),
        H("span", { className: "v12chev" + (openMonths ? " on" : "") },
          H("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: "M6 9l6 6 6-6" })))),
      H("div", { className: "v12fold" + (openMonths ? " on" : "") }, H("div", null, H("div", { className: "v12grid" }, tiles))),
      H("button", { className: "v12act", onClick: p.onZakat, style: { marginTop: 10 } },
        H("div", { className: "ib gold", style: { background: V.brickSoft, color: V.brick } }, H("svg", { width: 19, height: 19, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P.bank }))),
        H("div", { style: { flex: 1 } }, H("div", { className: "nm" }, "الزكاة " + p.year), H("div", { className: "mt" }, "الوعاء والنصاب وحصص الشركاء")),
        H("span", { style: { color: "#B9C7DA" } }, H("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P.chev })))),
      p.onArchiveYear && p.archiveYears && p.archiveYears.length ? H("div", null, p.archiveYears.map(function(yr){
        var n = periods.filter(function(x){ return x.year === yr; }).length;
        return H("button", { key: yr, className: "v12arch", onClick: function(){ p.onArchiveYear(yr); } },
          H("div", { className: "i" }, H("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: "M3 7h18v4H3zM5 11v9h14v-9M10 15h4" }))),
          H("div", { style: { flex: 1, textAlign: "right" } },
            H("div", null, "أرشفة سنة " + yr),
            H("div", { className: "s" }, n + " شهر — نقل السنة كلها للأرشيف واسترجاعها في أي وقت")));
      })) : null,
      H("div", { className: "v12note" }, "كل شهر بيحتفظ بميزانه وتصنيفه وقوائمه. اختار شهر من الشريط أو من «كل الشهور».")));
}

/* ---- month screen ---- */
function V12Month(p){
  useV12();
  const per = p.period;
  const f = p.figures || {};
  const tab = p.tab || "rep";
  const rows = (per && per.rows) || [];
  const catNames = { revenue:"إيرادات", sales_returns:"مردودات", sales_discounts:"خصومات", cogs:"تكلفة مبيعات", opex:"مصروفات", asset_current:"أصول متداولة", asset_noncurrent:"أصول غير متداولة", liability_current:"التزامات", equity:"حقوق ملكية", tax:"ضرائب", other_income:"إيرادات أخرى", other_expense:"مصروفات أخرى", ignore:"مستبعد" };
  const counts = {};
  rows.forEach(r => { const k = r.category || "غير مصنّف"; counts[k] = (counts[k] || 0) + 1; });
  const classifiedCount = rows.filter(r => !!r.category).length;
  const pct = rows.length ? Math.round(classifiedCount * 100 / rows.length) : 0;
  const total = rows.length, classified = classifiedCount;
  const clsDone = total > 0 && classified === total;
  const action = !per ? null : !clsDone
    ? H("button", { className: "v12act", style: { background: V.brick, color: "#fff", justifyContent: "center", marginTop: 10 }, onClick: function(){ p.onTab("cls"); } }, "كمّل تصنيف " + (total - classified) + " حساب")
    : null;
  return H("div", null,
    H("div", { className: "v12wrap" },
      V12CtxBar({ company: p.company, period: per, onCompanies: p.onCompanies, onPrev: p.onPrev, onNext: p.onNext }),
      H("div", { className: "v12mini" },
        H("div", null, H("span", null, "صافي الربح"), H("b", null, money(f.netProfit || 0))),
        H("div", null, H("span", null, "صافي المبيعات"), H("b", null, money(f.netSales || 0))),
        H("div", null, H("span", null, "إجمالي الأصول"), H("b", null, money(f.totalAssets || 0)))),
      V12Pipe({ rows: rows, onTrial: function(){ p.onTab("trial"); }, onClassify: function(){ p.onTab("cls"); }, onLibrary: p.onLibrary, action: action }),
      tab === "rep" ? null : null,
      tab === "trial" ? (rows.length ? H("div", { className: "v12list", style: { padding: "4px 12px 8px", marginTop: 10 } },
        H("table", { style: { width: "100%", borderCollapse: "collapse", fontSize: 11.6 } },
          H("tbody", null, rows.map((r, i) => H("tr", { key: i },
            H("td", { style: { padding: "7px 4px", borderBottom: "1px solid #F1F4F9", color: V.ink } }, r.name),
            H("td", { style: { padding: "7px 4px", borderBottom: "1px solid #F1F4F9", textAlign: "left", fontVariantNumeric: "tabular-nums", direction: "ltr", whiteSpace: "nowrap", color: V.deep, fontWeight: 600 } }, moneyNeg((r.debit || 0) - (r.credit || 0))))))
        )) : H("div", { className: "v12empty" }, "مفيش ميزان محفوظ للشهر ده.")) : null,
      tab === "cls" ? H("div", { style: { marginTop: 10 } },
        H("div", { style: { background: "#fff", borderRadius: 18, padding: "13px 14px", boxShadow: "0 2px 12px rgba(10,27,51,.06)" } },
          H("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline" } },
            H("div", { style: { fontSize: 12.6, fontWeight: 700, color: V.ink } }, "التصنيف"),
            H("div", { style: { fontSize: 11, fontWeight: 700, color: pct === 100 ? "#1F5FBF" : V.brick } }, pct === 100 ? "مكتمل" : (rows.length - classifiedCount) + " حساب محتاج تصنيف")),
          H("div", { style: { height: 7, borderRadius: 6, background: "#EAF1FB", marginTop: 9, overflow: "hidden" } },
            H("div", { style: { width: pct + "%", height: "100%", background: "linear-gradient(90deg,#1F5FBF,#4C8BE0)" } })),
          H("div", { style: { fontSize: 10.4, color: V.muted, marginTop: 6 } }, classifiedCount + " من " + rows.length + " حساب مصنّف")),
        H("div", { className: "v12list", style: { marginTop: 10 } },
          Object.keys(counts).map(k => H("div", { key: k, className: "v12row", style: { cursor: "default" } },
            H("div", { className: "nm" }, catNames[k] || k),
            H("div", { className: "vl", style: { color: k === "غير مصنّف" ? V.brick : V.deep } }, counts[k]))))) : null));
}

/* ---- library ---- */
function V12Library(p){
  useV12();
  const [q, setQ] = React.useState("");
  const byKey = {};
  (typeof STMT_TABS !== "undefined" ? STMT_TABS : []).forEach(t => { byKey[t.key] = t; });
  const fams = (typeof STMT_FAMILIES !== "undefined") ? STMT_FAMILIES : [];
  const norm = function(v){ return String(v || "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[\u064B-\u0652]/g, "").trim(); };
  const nq = norm(q);
  const hit = function(label){ return !nq || norm(label).indexOf(nq) >= 0; };
  const readRecent = function(){ try { const a = JSON.parse(localStorage.getItem("selim_recent") || "[]"); return Array.isArray(a) ? a.filter(k => byKey[k]).slice(0, 4) : []; } catch (e) { return []; } };
  const [recent, setRecent] = React.useState(readRecent);
  const pick = function(k){
    try {
      const cur = readRecent().filter(x => x !== k);
      cur.unshift(k);
      localStorage.setItem("selim_recent", JSON.stringify(cur.slice(0, 4)));
      setRecent(cur.slice(0, 4));
    } catch (e) {}
    p.onPick(k);
  };
  const tile = function(k){
    const t = byKey[k];
    if (!t) return null;
    const ic = ICON_BY_KEY[k] || "file";
    const tint = k === "balance" || k === "partners" ? V.brickSoft : (k === "home" ? "#E7EEF9" : "#EAF1FB");
    const fg = k === "balance" || k === "partners" ? V.brick : (k === "home" ? V.deep : V.blue);
    return H("button", { key: k, className: "v12tile2", onClick: function(){ pick(k); } },
      H("div", { className: "ti", style: { background: tint, color: fg } },
        H("svg", { width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P[ic] || P.file }))),
      H("div", { className: "tt" }, t.label));
  };
  const groups = fams.map(function(f){
    const keys = f.keys.filter(function(k){ return byKey[k] && hit(byKey[k].label); });
    if (!keys.length) return null;
    return H("div", { key: f.title },
      H("div", { className: "v12grp" }, f.title),
      H("div", { className: "v12fam" }, keys.map(tile)));
  }).filter(Boolean);
  return H("div", null,
    H("div", { className: "v12hdr" },
      H("div", { className: "row" },
        icb(P.back, p.onBack, "رجوع"),
        H("div", { style: { flex: 1, minWidth: 0 } },
          H("div", { className: "t1" }, "التقارير"),
          H("div", { className: "t2" }, (p.company ? p.company.name : "") + " · " + STMT_TABS.length + " تقرير في " + fams.length + " عائلات")))),
    H("div", { className: "v12wrap" },
      H("div", { className: "v12search" },
        H("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P.search })),
        H("input", { value: q, onChange: function(e){ setQ(e.target.value); }, placeholder: "ابحث باسم التقرير…", "aria-label": "ابحث في التقارير" })),
      !nq && recent.length ? H("div", null,
        H("div", { className: "v12grp" }, "آخر ما فتحت"),
        H("div", { className: "v12fam" }, recent.map(tile))) : null,
      groups.length ? groups : H("div", { className: "v12empty2" }, "مفيش تقرير بالاسم ده.")));
}

/* ---- report bar ---- */
function V12ReportBar(p){
  useV12();
  const [sheet, setSheet] = React.useState(false);
  const on = !!p.compareOn;
  return H("div", null,
    H("div", { className: "v12rbar no-print" },
      H("div", { className: "r1" },
        icb(P.back, p.onBack, "رجوع"),
        H("div", { className: "ttl" },
          H("div", { className: "n" }, p.title || ""),
          H("div", { className: "p" }, (p.companyName || "") + (p.periodLabel ? " · " + p.periodLabel : ""))),
        icb(P.export, () => setSheet(true), "تصدير")),
      H("div", { className: "r2" },
        H("button", { className: "v12pill", onClick: p.onOpenLibrary }, H("svg",{width:13,height:13,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:1.8,strokeLinecap:"round",strokeLinejoin:"round"}, H("path",{d:P.grid})), p.periodLabel || ""),
        H("button", { className: "v12pill" + (on ? " br" : ""), onClick: p.onToggleCompare },
          H("span", { className: "v12sw" + (on ? " on" : "") }, H("i", null)), "مقارنة"),
        H("button", { className: "v12pill", onClick: p.onOpenLibrary }, "تقرير تاني"))),
    sheet ? H("div", null,
      H("div", { className: "v12scrim", onClick: () => setSheet(false) }),
      H("div", { className: "v12sheet" },
        H("div", { className: "v12grab" }),
        H("div", { className: "v12sh" }, H("div", { className: "t" }, "تصدير"), H("button", { className: "v12icb", onClick: () => setSheet(false) }, "✕")),
        H("div", { className: "v12exrow" },
          H("div", { className: "v12a4", "aria-hidden": "true" },
            H("i", { className: "h" }), H("i", null), H("i", null), H("i", null), H("i", { style: { width: "78%" } }),
            H("i", null), H("i", { style: { width: "64%" } }), H("i", null), H("i", { style: { width: "86%" } }),
            H("span", null, "A4 · تلقائي")),
          H("div", { className: "v12exinfo" },
            H("div", { className: "k" }, "ورق A4 · اتجاه أوتوماتيك"),
            H("div", { className: "s" }, "خط أوضح · من غير علامة مائية"),
            H("div", { className: "s" }, "التقرير الحالي، أو كل القوائم، أو الشهر كله"))),
        H("div", null, p.children))) : null);
}


/* ============================================================
   10.0 — التصور المدموج: شركات ← وقت ← شهر ← تقرير واحد بتابات
   ============================================================ */
const V13C = {
  navy: "#0E2A52", blue: "#1F5FBF", brick: "#B4472C", ink: "#0A1B33",
  muted: "#68788C", line: "#DCE4EC", soft: "#EAF1FB", brickSoft: "#FBEDE8", cream: "#F3F6FC"
};
const V13_REPORT_GROUPS = [
  { key: "income", label: "الدخل", keys: ["income_monthly", "income_annual", "branch_income"] },
  { key: "balance", label: "المركز المالي", keys: ["balance", "equity", "fixed_assets"] },
  { key: "dash", label: "لوحة القيادة", keys: ["home", "compare", "expense_review"] },
  { key: "cust", label: "العملاء", keys: ["debtors_top", "debtors_compare"] },
  { key: "supp", label: "الموردين", keys: ["customers_suppliers"] },
  { key: "partners", label: "أرباح وزكاة", keys: ["partners", "profit_dist"] }
];
function v13Group(key) {
  return V13_REPORT_GROUPS.find(function (g) { return g.keys.indexOf(key) >= 0; }) || V13_REPORT_GROUPS[0];
}
function V13TabBar(props) {
  const g = v13Group(props.stmtTab);
  return H("div", { className: "v13tabs no-print", role: "tablist" },
    V13_REPORT_GROUPS.map(function (x) {
      return H("button", {
        key: x.key, role: "tab", "aria-selected": x.key === g.key ? "true" : "false",
        className: "v13tab" + (x.key === g.key ? " on" : ""),
        onClick: function () { if (x.key !== g.key) props.setStmtTab(x.keys[0]); }
      }, x.label);
    }),
    g.keys.length > 1 ? H("div", { className: "v13sub" }, g.keys.map(function (k) {
      const t = STMT_TABS.find(function (z) { return z.key === k; }) || { label: k };
      return H("button", {
        key: k, className: "v13sbtn" + (k === props.stmtTab ? " on" : ""),
        onClick: function () { props.setStmtTab(k); }
      }, t.label);
    })) : null);
}
function V13HeaderIcons(props) {
  if (!props.show) return null;
  const btn = function (path, title, onClick) {
    return H("button", { className: "v13hic", onClick: onClick, title: title, "aria-label": title, type: "button" },
      H("svg", { width: 19, height: 19, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: path })));
  };
  return H("div", { className: "v13hicons no-print" },
    btn(P.upload, "رفع ميزان", props.onUpload),
    btn(P.search, "بحث في التقارير", props.onSearch),
    btn(P.bank, "الزكاة", props.onZakat));
}
function V13MonthLine(props) {
  const ms = props.months || [];
  return H("div", { className: "v13mgrid" }, ms.map(function (x) {
    const on = x.m === props.current;
    const empty = !x.per;
    const label = MONTH_NAMES[x.m - 1];
    const val = x.per && typeof x.net === "number" ? money(x.net) : (x.per ? "—" : "");
    return H("button", {
      key: x.m,
      className: "v13mc" + (on ? " on" : "") + (empty ? " miss" : ""),
      onClick: function () { if (props.onPick) props.onPick(x); },
      title: label + (x.per ? " — صافي " + money(x.net) : " — مش مرفوع")
    }, H("span", { className: "mn" }, label), H("span", { className: "mv" }, empty ? "مش مرفوع" : val));
  }));
}
function V13Companies(props) {
  useV12();
  const list = props.companies || [];
  const roleOf = function (c) { try { return typeof getRole === "function" ? getRole(c, props.user) : "owner"; } catch (e) { return "owner"; } };
  const ask = function (msg, def) { const v = window.prompt(msg, def || ""); return v === null ? null : v.trim(); };
  const [menu, setMenu] = React.useState(null);
  /* 10.0.1: الشركة اللي اتفتحت قبل كده بس هي اللي عليها ملخّص مخزّن، والباقي
     كان بيطلع «—» في الرئيسية. هنا بنقرا فترات أي شركة ناقصة ملخّص مرة واحدة
     (قراءة بس، مفيش كتابة) ونحسب آخر شهر وصافي ربحه للعرض. */
  const [extra, setExtra] = React.useState({});
  const askedRef = React.useRef({});
  React.useEffect(function () {
    let cancelled = false;
    list.forEach(function (c) {
      if (typeof c.lastNet === "number" && c.lastMonth) return;
      if (askedRef.current[c.id]) return;
      askedRef.current[c.id] = true;
      db.collection("companies").doc(c.id).collection("periods").get().then(function (snap) {
        if (cancelled) return;
        const arr = snap.docs.map(function (d) { return d.data(); });
        arr.sort(function (a, b) { return (a.year - b.year) || (a.month - b.month); });
        const latest = arr[arr.length - 1];
        let net = null;
        if (latest && latest.rows) {
          try {
            net = Math.round(computeFigures(latest.rows, latest.openingInventory || 0, c.cogsMethod).netProfit || 0);
          } catch (e) { net = null; }
        }
        setExtra(function (prev) {
          const nx = Object.assign({}, prev);
          nx[c.id] = { count: arr.length, year: latest ? latest.year : null, month: latest ? latest.month : null, net: net };
          return nx;
        });
      }).catch(function () {});
    });
    return function () { cancelled = true; };
  }, [list]);
  const row = function (c) {
    const role = roleOf(c);
    const ex = extra[c.id] || null;
    const stored = typeof c.lastNet === "number" && c.lastMonth ? { net: c.lastNet, month: c.lastMonth, year: c.lastYear } : null;
    const sum = stored || (ex && ex.month && typeof ex.net === "number" ? ex : null);
    const pc = c.periodCount !== undefined ? c.periodCount : (ex ? ex.count : ((c.periods || []).length));
    const hasNet = !!sum;
    const meta = (pc ? pc + " فترة" : "بدون بيانات بعد") + (hasNet ? " · آخرها " + MONTH_NAMES[sum.month - 1] + " " + sum.year : "");
    return H("div", { className: "v13crow", key: c.id },
      H("button", { className: "v13cmain", onClick: function () { props.onOpen(c.id); } },
        H("div", { className: "v13cico" }, H("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P.file }))),
        H("div", { className: "v13cbody" },
          H("div", { className: "v13cn" }, c.name),
          H("div", { className: "v13cm" }, meta + (role === "owner" ? "" : role === "editor" ? " · تعديل" : " · مشاهدة"))),
        H("div", { className: "v13cval" },
          hasNet ? H("b", null, money(sum.net)) : H("b", { className: "dim" }, "—"),
          H("span", null, "صافي الربح"))),
      H("button", { className: "v13cdots", title: "خيارات", onClick: function () { setMenu(menu === c.id ? null : c.id); } }, "⋯"),
      menu === c.id ? H("div", { className: "v13cmenu" },
        H("button", { onClick: function () { setMenu(null); props.onOpenZakat(c.id); } }, "الزكاة"),
        role === "owner" ? H("button", { onClick: function () {
          setMenu(null);
          const em = ask("إيميل الشخص اللي عايز تشاركه:");
          if (!em) return;
          const edit = window.confirm("موافق = صلاحية تعديل، إلغاء = مشاهدة فقط.");
          props.onShare(c.id, em, edit ? "editor" : "viewer");
        } }, "مشاركة") : null,
        role === "owner" ? H("button", { onClick: function () {
          setMenu(null);
          const nm = ask("الاسم الجديد:", c.name);
          if (nm && nm !== c.name) props.onRename(c.id, nm);
        } }, "تسمية") : null,
        role === "owner" ? H("button", { className: "danger", onClick: function () {
          setMenu(null);
          if (window.confirm("متأكد من حذف " + c.name + "؟")) props.onDelete(c.id);
        } }, "حذف") : null) : null);
  };
  return H("div", null,
    H("div", { className: "v12hdr" },
      H("div", { className: "row" },
        H("div", { style: { flex: 1, minWidth: 0 } },
          H("div", { className: "t1" }, "الشركات"),
          H("div", { className: "t2" }, list.length + " شركة · كل شركة بشهورها وتقاريرها · نسخة " + APP_VERSION)),
        H("button", { className: "v12icb", title: "إضافة شركة", onClick: function () {
          const nm = ask("اسم الشركة أو الفرع الجديد:");
          if (nm) props.onAdd(nm);
        } }, H("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" }, H("path", { d: P.plus }))))),
    H("div", { className: "v12wrap" },
      H("div", { className: "v13clist" }, list.map(row)),
      H("button", { className: "v12add", onClick: function () {
        const nm = ask("اسم الشركة أو الفرع الجديد:");
        if (nm) props.onAdd(nm);
      } }, "+ إضافة شركة أو فرع"),
      H("button", { className: "v12json", id: "jsonExportBtn819", onClick: function (ev) {
        if (typeof window.selimExportJSON816 === "function") window.selimExportJSON816(ev.currentTarget);
      } }, "\u2B07 \u0646\u0632\u0651\u0644 \u0646\u0633\u062E\u0629 JSON \u0645\u0646 \u0628\u064A\u0627\u0646\u0627\u062A\u0643")));
}
function V13CompanyHome(props) {
  useV12();
  const periods = props.periods || [];
  const cogsMethod = props.company && props.company.cogsMethod;
  const months = React.useMemo(function () {
    const yp = periods.filter(function (x) { return x.year === props.year; });
    const byMonth = {};
    yp.forEach(function (x) { byMonth[x.month] = x; });
    const out = [];
    for (let m = 1; m <= 12; m++) {
      const per = byMonth[m];
      let net = null, fig = null, classified = false;
      if (per && per.rows) {
        try {
          fig = computeFigures(per.rows, per.openingInventory || 0, cogsMethod);
          net = fig.netProfit;
          classified = per.rows.length > 0 && per.rows.every(function (r) { return !!r.category; });
        } catch (e) { net = null; }
      }
      out.push({ m: m, per: per, net: net, classified: classified, fig: fig });
    }
    return out;
  }, [periods, props.year, cogsMethod]);
  const sorted = periods.filter(function (x) { return x.year === props.year; }).slice().sort(function (a, b) { return a.month - b.month; });
  const active = (props.activeId && sorted.find(function (x) { return x.id === props.activeId; })) || sorted[sorted.length - 1] || null;
  const cur = active ? months[active.month - 1] : null;
  const fig = cur && cur.fig ? cur.fig : {};
  const idx = active ? sorted.findIndex(function (x) { return x.id === active.id; }) : -1;
  const prev = idx > 0 ? months[sorted[idx - 1].month - 1] : null;
  const pct = (prev && typeof prev.net === "number" && prev.net !== 0 && typeof fig.netProfit === "number")
    ? Math.round((fig.netProfit - prev.net) / Math.abs(prev.net) * 1000) / 10 : null;
  const rows = active ? (active.rows || []) : [];
  const classified = rows.filter(function (r) { return !!r.category; }).length;
  const years = (props.availableYears && props.availableYears.length) ? props.availableYears : [props.year];
  const pick = function (x) {
    if (x.per) {
      const go = props.onPickMonth || props.onOpenMonth;
      if (go) go(x.per.id);
    } else if (props.onUpload) props.onUpload();
  };
  const reportRow = function (g) {
    return H("button", { className: "v13rr", key: g.key, onClick: function () { props.onReport(g.keys[0]); } },
      H("div", { className: "v13rico" }, H("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P[ICON_BY_KEY[g.keys[0]]] || P.file }))),
      H("div", { className: "v13rnm" }, g.label),
      H("span", { className: "v13chev" }, H("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: P.chev }))));
  };
  return H("div", null,
    H("div", { className: "v12wrap" },
      years.length > 1 ? H("div", { className: "v12years" }, years.map(function (y) {
        return H("button", { key: y, className: y === props.year ? "on" : "", onClick: function () { props.onPickYear(y); } }, y);
      })) : null,
      H("div", { className: "v13mlab" }, "شهور " + props.year),
      V13MonthLine({ months: months, current: active ? active.month : 0, onPick: pick }),
      active ? H("div", { className: "v13hero" },
        H("div", { className: "lb" }, "صافي ربح " + MONTH_NAMES[active.month - 1] + " " + active.year),
        H("div", { className: "val" }, money(fig.netProfit || 0), H("small", null, " ج.م")),
        H("div", { className: "sub" },
          pct === null ? "مفيش شهر قبله في نفس السنة للمقارنة" : (pct >= 0 ? "+ " : "") + pct + "% عن " + MONTH_NAMES[sorted[idx - 1].month - 1],
          H("span", { className: "dot" }, "·"),
          rows.length ? "الميزان مرفوع" : "الميزان مش مرفوع")) : null,
      H("div", { className: "v13reps" },
        H("div", { className: "v13rlab" }, active ? "تقارير " + MONTH_NAMES[active.month - 1] : "التقارير"),
        V13_REPORT_GROUPS.map(reportRow)),
      H("div", { className: "v13status" },
        H("div", null, H("b", null, rows.length ? "الميزان مرفوع" : "الميزان ناقص"), H("span", null, rows.length ? " · " + classified + " من " + rows.length + " حساب مصنّف" : "")),
        H("div", { className: "acts" },
          active ? H("button", { onClick: function () { props.onTrial(active.id); } }, "ميزان الشهر") : null,
          active && classified < rows.length ? H("button", { className: "br", onClick: function () { props.onClassify(active.id); } }, "كمّل التصنيف") : null)),
      props.archiveYears && props.archiveYears.length ? H("div", null, props.archiveYears.map(function (yr) {
        const n = periods.filter(function (x) { return x.year === yr; }).length;
        return H("button", { key: yr, className: "v12arch", onClick: function () { props.onArchiveYear(yr); } },
          H("div", { className: "i" }, H("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, H("path", { d: "M3 7h18v4H3zM5 11v9h14v-9M10 15h4" }))),
          H("div", { style: { flex: 1, textAlign: "right" } },
            H("div", null, "أرشفة سنة " + yr),
            H("div", { className: "s" }, n + " شهر — نقل السنة كلها للأرشيف واسترجاعها في أي وقت")));
      })) : null,
      H("div", { className: "v12note" }, "الشهور هي التنقل: اختار شهر تلاقي تقاريره، وافتح التقرير تلاقي الست تابات فوق.")));
}
const V13CSS = `
.v13hicons{display:flex;gap:6px;margin:6px auto 0;max-width:1180px;padding:0 14px}
.v13hic{background:rgba(255,255,255,.12);border:0;border-radius:12px;color:#F3F6FC;width:42px;height:42px;display:flex;align-items:center;justify-content:center;cursor:pointer}
.v13hic:active{background:rgba(255,255,255,.24)}
.v13tabs{display:flex;flex-wrap:wrap;gap:5px;padding:2px 0 6px}
.v13tab{flex:0 1 auto;border:1px solid #DCE4EC;background:#fff;color:#0E2A52;border-radius:11px;padding:7px 9px;font:700 11.4px ${FONT};cursor:pointer;white-space:nowrap}
.v13tab.on{background:#0E2A52;border-color:#0E2A52;color:#fff}
.v13sub{display:flex;gap:6px;overflow-x:auto;padding:2px 0 2px;width:100%;-webkit-overflow-scrolling:touch}
.v13sbtn{flex:0 0 auto;border:1px solid #E3E9F2;background:#F5F8FC;color:#3C5876;border-radius:10px;padding:6px 10px;font:700 11.2px ${FONT};cursor:pointer;white-space:nowrap}
.v13sbtn.on{background:#EAF1FB;border-color:#BBD2F2;color:#1F5FBF}
.v13mlab{font:800 12px ${FONT};color:#0E2A52;margin:4px 2px 8px}
.v13mgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(78px,1fr));gap:7px}
.v13mc{display:flex;flex-direction:column;align-items:center;gap:3px;background:#fff;border:1px solid #DCE4EC;border-radius:14px;padding:9px 4px;cursor:pointer;font-family:${FONT}}
.v13mc .mn{font:700 12px ${FONT};color:#3C5876}
.v13mc .mv{font:800 10.6px ${FONT};color:#0E2A52;direction:ltr;font-variant-numeric:tabular-nums}
.v13mc.on{background:#0E2A52;border-color:#0E2A52}
.v13mc.on .mn,.v13mc.on .mv{color:#fff}
.v13mc.miss{background:#FBEDE8;border-color:#EFD8CC}
.v13mc.miss .mn{color:#B4472C}
.v13mc.miss .mv{color:#B4472C;font-weight:700}
.v13hero{margin-top:12px;background:linear-gradient(135deg,#0E2A52,#154B9B);color:#fff;border-radius:22px;padding:16px 16px 14px}
.v13hero .lb{font:700 12.4px ${FONT};color:#C6D8EE}
.v13hero .val{font:800 30px ${FONT};margin-top:4px;font-variant-numeric:tabular-nums;direction:ltr;text-align:right}
.v13hero .val small{font:700 12px ${FONT};color:#C6D8EE;direction:rtl}
.v13hero .sub{font:600 11.4px ${FONT};color:#AFC6E2;margin-top:6px;display:flex;gap:7px;flex-wrap:wrap;align-items:center}
.v13hero .dot{opacity:.6}
.v13reps{margin-top:12px;background:#fff;border:1px solid #DCE4EC;border-radius:20px;overflow:hidden}
.v13rlab{font:800 12px ${FONT};color:#68788C;padding:11px 14px 6px}
.v13rr{display:flex;align-items:center;gap:11px;width:100%;background:none;border:0;border-top:1px solid #EFF3F9;padding:12px 14px;cursor:pointer;font-family:${FONT};text-align:right}
.v13rr:first-of-type{border-top:0}
.v13rico{width:34px;height:34px;border-radius:11px;background:#EAF1FB;color:#1F5FBF;display:flex;align-items:center;justify-content:center;flex:0 0 34px}
.v13rnm{flex:1;font:700 13.4px ${FONT};color:#0A1B33}
.v13chev{color:#C3D0E2;display:flex;align-items:center}
.v13status{margin-top:12px;background:#fff;border:1px solid #DCE4EC;border-radius:18px;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font:600 11.6px ${FONT};color:#68788C}
.v13status b{color:#0A1B33}
.v13status .acts{display:flex;gap:7px}
.v13status .acts button{border:1px solid #DCE4EC;background:#F5F8FC;color:#0E2A52;border-radius:11px;padding:7px 11px;font:700 11.4px ${FONT};cursor:pointer}
.v13status .acts button.br{background:#FBEDE8;border-color:#EFD8CC;color:#B4472C}
.v13clist{display:flex;flex-direction:column;gap:9px}
.v13crow{position:relative;background:#fff;border:1px solid #DCE4EC;border-radius:18px;display:flex;align-items:center}
.v13cmain{flex:1;display:flex;align-items:center;gap:11px;background:none;border:0;padding:13px 14px;cursor:pointer;font-family:${FONT};text-align:right;min-width:0}
.v13cico{width:38px;height:38px;border-radius:12px;background:#EAF1FB;color:#1F5FBF;display:flex;align-items:center;justify-content:center;flex:0 0 38px}
.v13cbody{flex:1;min-width:0}
.v13cn{font:800 14.6px ${FONT};color:#0A1B33}
.v13cm{font:600 10.8px ${FONT};color:#68788C;margin-top:3px}
.v13cval{text-align:left;display:flex;flex-direction:column;gap:2px;flex:0 0 auto}
.v13cval b{font:800 14.2px ${FONT};color:#0E2A52;direction:ltr;font-variant-numeric:tabular-nums}
.v13cval b.dim{color:#C3D0E2}
.v13cval span{font:600 9.8px ${FONT};color:#8C9AAB}
.v13cdots{background:none;border:0;color:#8C9AAB;font-size:19px;padding:8px 10px;cursor:pointer;align-self:flex-start}
.v13cmenu{position:absolute;top:44px;left:10px;z-index:40;background:#fff;border:1px solid #DCE4EC;border-radius:14px;box-shadow:0 14px 34px rgba(10,27,51,.16);display:flex;flex-direction:column;overflow:hidden;min-width:132px}
.v13cmenu button{background:none;border:0;border-top:1px solid #F0F4F9;padding:10px 14px;text-align:right;font:700 12px ${FONT};color:#0E2A52;cursor:pointer}
.v13cmenu button:first-child{border-top:0}
.v13cmenu button.danger{color:#B4472C}
`;
try {
  if (!document.getElementById("v13css")) {
    const st13 = document.createElement("style");
    st13.id = "v13css";
    st13.textContent = V13CSS;
    document.head.appendChild(st13);
  }
} catch (e) {}

try {
  if (!document.getElementById("v12css")) {
    const st = document.createElement("style");
    st.id = "v12css";
    st.textContent = CSS;
    document.head.appendChild(st);
  }
} catch (e) {}

function withNav(Comp, active){
  return function(props){
    return H("div", null,
      H(Comp, props),
      H(V12Nav, {
        active: active,
        onHome: props.onNavHome || (active === "home" ? function(){} : null),
        onLibrary: props.onLibrary || props.onOpenLibrary || (active === "library" ? function(){} : null),
        onZakat: props.onZakat,
        onUpload: props.onUpload,
        onCompanies: props.onCompanies
      }));
  };
}
window.V12Companies = V12Companies;
window.V13Companies = V13Companies;
window.V13CompanyHome = V13CompanyHome;
window.V13TabBar = V13TabBar;
window.V13HeaderIcons = V13HeaderIcons;
window.V12CompanyHome = withNav(V12CompanyHome, "home");
window.V12Month = withNav(V12Month, "home");
window.V12Library = withNav(V12Library, "library");
window.V12ReportBar = V12ReportBar;
window.V12CSS = CSS;


const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(/*#__PURE__*/React.createElement(ErrorBoundary, null, /*#__PURE__*/React.createElement(Root, null), /*#__PURE__*/React.createElement("div", {
  className: "print-footer"
}, /*#__PURE__*/React.createElement("span", null, PREPARER_LINE), /*#__PURE__*/React.createElement("span", null, `تاريخ التقرير: ${reportDateText()}`))));
