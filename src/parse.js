import { round2, equityBucketOf, arMatch, cleanAccName, parseAmountCell, parseSignedNum, numericFromCell, guessCategory, computeFigures, acctKey, isInventoryRow } from "./calc.js";
/* قراءة ملفات الإكسل وحساب الزكاة — كود خالص من غير React ولا DOM.
 *
 * ده المكان اللي البيانات بتدخل منه للتطبيق: أي غلط هنا معناه أرقام غلط في
 * كل القوائم بعد كده، من غير أي مؤشر إن فيه حاجة حصلت.
 * الاختبارات في tests/parse.test.js و tests/zakat.test.js.
 */

// معرّفات المستندات في Firestore: Math.random بـ8 محارف مش مضمونة التفرّد،
// وتصادم واحد معناه فترة بتكتب فوق فترة تانية. crypto.randomUUID أقوى بكتير،
// والبديل بيستخدم getRandomValues (مدعوم في كل المتصفحات اللي بيشتغل عليها التطبيق).
export const uid = () => {
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      const b = crypto.getRandomValues(new Uint8Array(16));
      return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
    }
  } catch (e) {}
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
};
export function detectFlatColumns(rows) {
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
export function detectTreeColumns(rows) {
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
export function buildTreeRows(rawRows, h) {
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
export function leavesToRows(parsed, classMap, savedMap) {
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
export function buildFlatRows(rawRows, mapping) {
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
export function rowsToLeaves(rows) {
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
export function parentsFromLeaves(leaves) {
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
export function buildFlatParsed(rawRows, mapping) {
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
export function seedClassMapFrom(parsed, savedMap, autoGuess) {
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
export function splitPartners(list, splits) {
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
export function zakatPartners(f, splits) {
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
export function computeZakatDetail(zakatData) {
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
export function computeZakatTotal(zakatData) {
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
export function buildZakatItems(f, rows, mkId) {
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
export function zakatParentCode(code) {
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
export function suggestZakatAccounts(item, accounts, nameRule) {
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
export function partnerKey(name) {
  const t = String(name || "").replace(/[ًٌٍَُِّْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");
  return t.replace(/رأس|راس|المال|جاري|جارى|حساب|مسحوبات|مسحوب|سحب|الشريك|شريك|الشركاء|السيد|الاستاذ|توزيعات|توزيع|مدفوعات|للشريك/g, " ").replace(/(^|\s)مال(?=\s|$)/g, " ").replace(/[^\u0621-\u064Aa-zA-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
const keysMatch = (a, b) => a && b && (a === b || a.includes(b) || b.includes(a));
export function computePartnersReport({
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
export function computeProfitDistribution({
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
