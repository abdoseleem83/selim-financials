/* دوال الحساب والتحليل — كود خالص من غير React ولا DOM.
 *
 * اتفصلت هنا عشان تبقى قابلة للاختبار: ده تطبيق بيطلع قوائم مالية وزكاة،
 * وأي غلط في الدوال دي بيطلع أرقام غلط في مستندات رسمية.
 * الاختبارات في tests/calc.test.js — شغّلها بـ npm test.
 *
 * الملف ده وحدة ES عشان الاختبارات تستوردها، وسكربت البناء بيدمجه مع
 * app.src.jsx في app.js (بيشيل كلمة export وقت البناء).
 */

export const MONTH_NAMES = ["يناير", "فبراير", "مارس", "ابريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];

// تنسيق الأرقام: السالب بين قوسين زي التقارير المحاسبية
export const fmt = n => {
  if (n === null || n === undefined || isNaN(n)) return "—";
  const abs = Math.abs(n);
  const s = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return n < 0 ? `(${s})` : s;
};
export const DEBIT_NATURE = new Set(["asset_current", "asset_noncurrent", "sales_returns", "sales_discounts", "purchases", "cogs", "opex", "other_expense", "tax"]);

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
export function normAr(str) {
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
export function arMatch(re, text) {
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
export function acctKey(r) {
  if (!r) return "n:";
  return r.code ? "c:" + String(r.code).trim() : "n:" + String(r.name || "").trim();
}
export function guessCategory(name = "", code = "", context = "", nature = null) {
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
export function equityBucketOf(r) {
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
export function profitClosedInPartners(periodRows, equityAccountRows, ytdProfit, hasOpening) {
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
export function normalizeDigits(str) {
  return String(str).replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0)).replace(/[\u066B]/g, ".") // الفاصلة العشرية العربية
  .replace(/[\u066C\u00A0\u2009\u202F]/g, ""); // فاصلة الآلاف العربية والمسافات غير القابلة للكسر
}
export function numericFromCell(raw) {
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
export function parseAmountCell(raw) {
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
export function cleanAccName(raw) {
  // لازم trim الأول: خلايا الإكسل بتيجي بمسافات زايدة كتير، والقوس الأخير
  // في "[1010] " مكانش بيتشال لأن ]$ مش بيطابق قبل ما المسافة تتشال —
  // فاسم الحساب كان بيفضل فيه ] تايهة ومايطابقش التصنيف المحفوظ عليه
  return String(raw ?? "").trim().replace(/^\[/, "").replace(/\]$/, "").replace(/-+\s*$/, "").trim();
}
export function parseSignedNum(raw) {
  if (raw === null || raw === undefined || raw === "") return 0;
  let s = normalizeDigits(String(raw).trim());
  s = s.replace(/\s*\b(dr|cr)\.?$/i, "");
  const last = s.slice(-1);
  if (last === "م" || last === "د") s = s.slice(0, -1).trim();
  const v = numericFromCell(s);
  return isNaN(v) ? 0 : v;
}
/* 8.30: حساب مخزون = بنفس منطق الميزانية: التصنيف اليدوي، ثم الأب في الشجرة، ثم اسم الحساب */
export function isInventoryRow(r) {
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
export function isDepreciationName(n) {
  return arMatch(/إهلاك|استهلاك/, n || "") && !arMatch(/استهلاك\s*(ال)?(كهربا|مياه|ماء|غاز|وقود|سولار|بنزين|تليفون|انترنت|إنترنت)/, n || "");
}

/* 8.30: ترتيب ملفات الرفع المجمع: السنة ثم اسم الشهر لو موجودين في اسم الملف */
export function fileMonthKey(name) {
  const t = normAr(normalizeDigits(name));
  const m = ["يناير", "فبراير", "مارس", "ابريل", "مايو", "يونيو", "يوليو", "اغسطس", "سبتمبر", "اكتوبر", "نوفمبر", "ديسمبر"].findIndex(x => t.includes(normAr(x)));
  const y = /20\d\d/.exec(t);
  return m < 0 ? 0 : (y ? Number(y[0]) : 0) * 100 + m + 1;
}

export function computeFigures(rows, openingInventory, forcedCogsMethod) {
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
export function mergeFigures(list) {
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
export function periodFigures(sortedPeriods, period, yearOpeningInv, forcedCogsMethod) {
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
export function yearFigures(sortedPeriods, year, yearOpeningInv, forcedCogsMethod) {
  const ps = sortedPeriods.filter(p => p.year === year);
  if (!ps.length) return null;
  return mergeFigures(ps.map(p => periodFigures(sortedPeriods, p, yearOpeningInv, forcedCogsMethod)));
}
export function round2(n) {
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
export function isAccDepName(name) {
  return arMatch(ACC_DEP_RE, name || "");
}
export function fixedAssetsMovement(periods) {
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

