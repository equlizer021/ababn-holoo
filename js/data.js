/**
 * Aban Collector Accounting & Invoice Portal
 * Exact Google Sheets Schema Helpers, Delivery/Note Parsers & Realistic Brass Fittings Demo Data
 */

window.AbanData = (function () {
  const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

  function toPersianDigits(val) {
    if (val === null || val === undefined) return '';
    return String(val).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);
  }

  function toEnglishDigits(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632));
  }

  function parseAmount(val) {
    if (typeof val === 'number') return isFinite(val) ? Math.round(val) : 0;
    if (!val) return 0;
    const cleaned = toEnglishDigits(String(val)).replace(/[^0-9.-]/g, '');
    const num = Number(cleaned);
    return isFinite(num) ? Math.round(num) : 0;
  }

  function formatNumber(val, persian = true) {
    const num = parseAmount(val);
    const formatted = num.toLocaleString('en-US');
    return persian ? toPersianDigits(formatted) : formatted;
  }

  function formatToman(val, withUnit = true) {
    const formatted = formatNumber(val, true);
    return withUnit ? `${formatted} تومان` : formatted;
  }

  function getTodayJalali() {
    try {
      const parts = new Intl.DateTimeFormat('fa-IR-u-nu-latn', {
        timeZone: 'Asia/Tehran',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(new Date());
      const y = parts.find((p) => p.type === 'year')?.value || '1405';
      const m = parts.find((p) => p.type === 'month')?.value || '09';
      const d = parts.find((p) => p.type === 'day')?.value || '25';
      return `${y}/${m.padStart(2, '0')}/${d.padStart(2, '0')}`;
    } catch (e) {
      return '1405/09/25';
    }
  }

  /**
   * Formats raw dates (including ISO strings like 1405-10-07T20:34:16.000Z or 2026-12-28T...)
   * into a clean short Jalali date like "۱۴۰۵/۱۰/۰۷" (or "1405/10/07" when persian=false).
   */
  function formatShortJalaliDate(rawVal, persian = true) {
    const raw = toEnglishDigits(String(rawVal ?? '')).trim();
    if (!raw || raw === '—' || raw === '-') return '—';

    // 1. Direct Jalali date (with optional T... ISO timestamp or space time): 1405-10-07T20:34:16.000Z or 1405/10/7
    const jalaliMatch = raw.match(/^(1[34]\d{2})[-/](\d{1,2})[-/](\d{1,2})/);
    if (jalaliMatch) {
      const y = jalaliMatch[1];
      const m = jalaliMatch[2].padStart(2, '0');
      const d = jalaliMatch[3].padStart(2, '0');
      const formatted = `${y}/${m}/${d}`;
      return persian ? toPersianDigits(formatted) : formatted;
    }

    // 2. Gregorian ISO date (e.g. 2026-12-28T20:34:16.000Z or 2026-12-28)
    const gregMatch = raw.match(/^(19\d{2}|20\d{2})[-/](\d{1,2})[-/](\d{1,2})/);
    if (gregMatch) {
      const dt = new Date(raw);
      if (!Number.isNaN(dt.getTime())) {
        try {
          const parts = new Intl.DateTimeFormat('fa-IR-u-nu-latn', {
            timeZone: 'Asia/Tehran',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
          }).formatToParts(dt);
          const y = parts.find((p) => p.type === 'year')?.value || '1405';
          const m = parts.find((p) => p.type === 'month')?.value || '01';
          const d = parts.find((p) => p.type === 'day')?.value || '01';
          const formatted = `${y}/${m.padStart(2, '0')}/${d.padStart(2, '0')}`;
          return persian ? toPersianDigits(formatted) : formatted;
        } catch (e) {
          // fallback below
        }
      }
    }

    // 3. Fallback: strip ISO time tail if present
    const stripped = raw.split('T')[0].replace(/-/g, '/').trim();
    return persian ? toPersianDigits(stripped) : stripped;
  }

  function getCurrentTimeHHMM() {
    try {
      const now = new Date();
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      return `${hh}:${mm}`;
    } catch (e) {
      return '12:00';
    }
  }

  function getNowJalaliTimestamp() {
    return `${getTodayJalali()} ساعت ${getCurrentTimeHHMM()}`;
  }

  // =========================================================================
  // INVOICE, DELIVERY STATUS & NOTE HELPERS
  // =========================================================================
  function isInvoiceTransaction(tx) {
    if (!tx) return false;
    const type = String(tx['نوع تراکنش'] || '');
    return type.includes('فاکتور');
  }

  function extractInvoiceCode(tx, fallbackIndex = 0) {
    const desc = toEnglishDigits(String(tx?.['توضیحات / شماره پیگیری'] || ''));
    const hashMatch = desc.match(/#\s*([A-Za-z0-9-]+)/);
    if (hashMatch) {
      return `#${hashMatch[1]}`;
    }
    const numMatch = desc.match(/فاکتور\s*شماره\s*(\d+)/);
    if (numMatch) {
      return `#${numMatch[1]}`;
    }
    return `INV-${1001 + fallbackIndex}`;
  }

  function parseDeliveryStatus(tx) {
    const explicit = String(tx?.['وضعیت تحویل'] || '').trim();
    const desc = String(tx?.['توضیحات / شماره پیگیری'] || '');

    // Match tag pattern: [تحویل داده شد] or [تحویل داده شد - 1405/09/25 ساعت 14:30]
    const tagMatch = desc.match(/\[تحویل داده شد(?:\s*[-–:]\s*([^\]]+))?\]/);
    if (tagMatch || explicit === 'تحویل داده شد' || explicit.includes('تحویل شد')) {
      return {
        delivered: true,
        timestamp: tagMatch && tagMatch[1] ? tagMatch[1].trim() : (tx?.deliveryTimestamp || '')
      };
    }
    return {
      delivered: false,
      timestamp: ''
    };
  }

  function buildDeliveredDescription(currentDesc, timestampStr) {
    const clean = String(currentDesc || '').trim();
    if (/\[تحویل داده شد/.test(clean)) {
      return clean;
    }
    const ts = timestampStr || getNowJalaliTimestamp();
    const tag = `[تحویل داده شد - ${ts}]`;
    return clean ? `${clean} ${tag}` : tag;
  }

  function appendNoteToDescription(currentDesc, noteText, dateStr) {
    const cleanDesc = String(currentDesc || '').trim();
    const cleanNote = String(noteText || '').trim();
    if (!cleanNote) return cleanDesc;
    const d = dateStr || getTodayJalali();
    const formattedNote = `یادداشت (${toPersianDigits(d)}): ${cleanNote}`;
    return cleanDesc ? `${cleanDesc} | ${formattedNote}` : formattedNote;
  }

  /**
   * Strips delivery bracket tags for clean human-readable display while extracting notes
   */
  function parseCleanDescriptionAndNotes(desc) {
    const raw = String(desc || '').trim();
    const withoutDeliveryTag = raw.replace(/\s*\[تحویل داده شد(?:\s*[-–:]\s*[^\]]+)?\]\s*/g, ' ').trim();
    const parts = withoutDeliveryTag
      .split(/\s*\|\s*/)
      .map((p) => p.trim())
      .filter(Boolean);

    const notes = [];
    const mainParts = [];

    parts.forEach((p) => {
      if (p.startsWith('یادداشت') || p.startsWith('توضیح:')) {
        notes.push(p);
      } else {
        mainParts.push(p);
      }
    });

    return {
      cleanSummary: mainParts.join(' | ') || withoutDeliveryTag || '—',
      notes
    };
  }

  /**
   * Reconstructs printable line items from a transaction's description & total amount
   * so any historical invoice from Google Sheets can be reprinted cleanly in A4/A5!
   */
  function reconstructInvoiceLines(tx, catalogItems = []) {
    const totalAmount = parseAmount(tx?.['مبلغ (تومان)']);
    const { cleanSummary } = parseCleanDescriptionAndNotes(tx?.['توضیحات / شماره پیگیری'] || '');

    // Remove leading "فاکتور #1041 |" prefix if present
    const body = cleanSummary.replace(/^فاکتور\s*#?[A-Za-z0-9-]+\s*(\|\s*)?/, '').trim();
    // Split items by " + " or "،"
    const rawSegments = body
      .split(/\s*\+\s*|\s*،\s*/)
      .map((s) => s.split(' — ')[0].trim())
      .filter(Boolean);

    if (rawSegments.length === 0) {
      return [
        {
          itemName: tx?.['نوع تراکنش'] || 'فاکتور فروش اقلام برنجی آبان کلکتور',
          qtyText: '۱ فقره',
          unitPriceFormatted: formatNumber(totalAmount),
          rowTotalFormatted: formatNumber(totalAmount)
        }
      ];
    }

    const parsedLines = rawSegments.map((seg) => {
      const eng = toEnglishDigits(seg);
      // Case 1: Collector with branches × ports = total حفره
      const portMatch = eng.match(/^(.+?)\s*\((\d+)\s*(?:شاخه|عدد)\s*[×x*]\s*(\d+)\s*حفره\s*=\s*(\d+)\s*حفره\)/i);
      if (portMatch) {
        const name = portMatch[1].trim();
        const branches = Number(portMatch[2]);
        const portsPer = Number(portMatch[3]);
        const totalPorts = Number(portMatch[4]);
        const cat = catalogItems.find((it) => name.includes(it['نام کالا / خدمات']) || it['نام کالا / خدمات'].includes(name));
        const unitPrice = cat ? parseAmount(cat['قیمت واحد (تومان)']) : 0;
        return {
          itemName: `${name} (${toPersianDigits(branches)} عدد × ${toPersianDigits(portsPer)} حفره)`,
          qtyNum: totalPorts,
          unit: 'حفره',
          unitPrice,
          estimatedTotal: totalPorts * unitPrice
        };
      }

      // Case 2: Standard item e.g. "درپوش کلکتور (60 عدد)" or "60 عدد درپوش کلکتور"
      const parenQty = eng.match(/^(.+?)\s*\((\d+)\s*(عدد|حفره|شاخه|بسته)\)/);
      if (parenQty) {
        const name = parenQty[1].trim();
        const qty = Number(parenQty[2]);
        const unit = parenQty[3];
        const cat = catalogItems.find((it) => name.includes(it['نام کالا / خدمات']) || it['نام کالا / خدمات'].includes(name));
        const unitPrice = cat ? parseAmount(cat['قیمت واحد (تومان)']) : 0;
        return {
          itemName: name,
          qtyNum: qty,
          unit,
          unitPrice,
          estimatedTotal: qty * unitPrice
        };
      }

      const prefixQty = eng.match(/^(\d+)\s*(عدد|حفره|شاخه)\s+(.+)$/);
      if (prefixQty) {
        const qty = Number(prefixQty[1]);
        const unit = prefixQty[2];
        const name = prefixQty[3].trim();
        const cat = catalogItems.find((it) => name.includes(it['نام کالا / خدمات']) || it['نام کالا / خدمات'].includes(name));
        const unitPrice = cat ? parseAmount(cat['قیمت واحد (تومان)']) : 0;
        return {
          itemName: name,
          qtyNum: qty,
          unit,
          unitPrice,
          estimatedTotal: qty * unitPrice
        };
      }

      return {
        itemName: seg,
        qtyNum: 1,
        unit: 'فقره',
        unitPrice: 0,
        estimatedTotal: 0
      };
    });

    // Reconcile line totals cleanly with exact invoice totalAmount
    if (parsedLines.length === 1) {
      const only = parsedLines[0];
      const unitP = only.qtyNum > 0 ? Math.round(totalAmount / only.qtyNum) : totalAmount;
      return [
        {
          itemName: only.itemName,
          qtyText: `${formatNumber(only.qtyNum)} ${only.unit}`,
          unitPriceFormatted: formatNumber(unitP),
          rowTotalFormatted: formatNumber(totalAmount)
        }
      ];
    }

    let knownSum = 0;
    let unknownIndices = [];
    parsedLines.forEach((l, idx) => {
      if (l.estimatedTotal > 0) knownSum += l.estimatedTotal;
      else unknownIndices.push(idx);
    });

    if (unknownIndices.length === 1 && totalAmount > knownSum) {
      const rem = totalAmount - knownSum;
      const target = parsedLines[unknownIndices[0]];
      target.estimatedTotal = rem;
      target.unitPrice = target.qtyNum > 0 ? Math.round(rem / target.qtyNum) : rem;
    }

    return parsedLines.map((l) => ({
      itemName: l.itemName,
      qtyText: `${formatNumber(l.qtyNum)} ${l.unit}`,
      unitPriceFormatted: l.unitPrice > 0 ? formatNumber(l.unitPrice) : 'طبق توافق',
      rowTotalFormatted: l.estimatedTotal > 0 ? formatNumber(l.estimatedTotal) : 'در جمع کل'
    }));
  }

  // =========================================================================
  // PRE-CONFIGURED OFFICIAL 6 ITEMS, VARIANTS/SIZES & REALISTIC DEMO DATASET
  // =========================================================================
  const VARIANTS_STORAGE_KEY = 'aban_product_variants_v1';
  const CUSTOM_PRODUCTS_KEY = 'aban_custom_products_v1';
  const INVOICE_SNAPSHOTS_KEY = 'aban_invoice_snapshots_v1';
  const SETTLED_INVOICES_KEY = 'aban_settled_invoices_v1';
  const DELETED_INVOICES_KEY = 'aban_deleted_invoices_v1';

  function saveInvoiceSnapshot(invoiceNo, lines = [], meta = {}) {
    const key = toEnglishDigits(String(invoiceNo || '').replace(/^#|^INV-/i, '')).trim();
    if (!key || !Array.isArray(lines) || lines.length === 0) return;
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(INVOICE_SNAPSHOTS_KEY);
      const map = raw ? JSON.parse(raw) : {};
      map[key] = {
        lines: lines.map((l) => {
          const qty = Math.max(1, Number(l.qty) || 1);
          const unitPrice = parseAmount(l.unitPrice);
          const grossTotal = qty * unitPrice;
          const discountPercent = Math.min(100, Math.max(0, Number(l.discountPercent) || 0));
          const discountAmount = discountPercent > 0
            ? Math.round((grossTotal * discountPercent) / 100)
            : parseAmount(l.discountAmount || 0);
          const lineTotal = Math.max(0, grossTotal - discountAmount);
          return {
            name: String(l.name || l.itemName || 'کالا').trim(),
            baseName: String(l.baseName || '').trim(),
            size: String(l.size || l.variantLabel || '').trim(),
            variantLabel: String(l.variantLabel || l.size || '').trim(),
            holes: Number(l.holes ?? l.holeCount) || 0,
            holeCount: Number(l.holeCount ?? l.holes) || 0,
            ratePerHole: Number(l.ratePerHole) || 0,
            qty,
            unit: 'عدد',
            unitPrice,
            grossTotal,
            discountPercent,
            discountAmount,
            lineTotal
          };
        }),
        totalAmount: parseAmount(meta.totalAmount || 0),
        savedAt: Date.now()
      };
      localStorage.setItem(INVOICE_SNAPSHOTS_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function getInvoiceSnapshot(invoiceNo) {
    const key = toEnglishDigits(String(invoiceNo || '').replace(/^#|^INV-/i, '')).trim();
    if (!key) return null;
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(INVOICE_SNAPSHOTS_KEY);
      if (!raw) return null;
      const map = JSON.parse(raw);
      return map && map[key] ? map[key] : null;
    } catch (e) {
      return null;
    }
  }

  function deleteInvoiceSnapshot(invoiceNo) {
    const key = toEnglishDigits(String(invoiceNo || '').replace(/^#|^INV-/i, '')).trim();
    if (!key) return;
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(INVOICE_SNAPSHOTS_KEY);
      if (!raw) return;
      const map = JSON.parse(raw);
      if (map && map[key]) {
        delete map[key];
        localStorage.setItem(INVOICE_SNAPSHOTS_KEY, JSON.stringify(map));
      }
    } catch (e) {}
  }

  function markInvoiceDeleted(invoiceNo) {
    const key = toEnglishDigits(String(invoiceNo || '').replace(/^#|^INV-/i, '')).trim();
    if (!key) return;
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(DELETED_INVOICES_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr) && !arr.includes(key)) {
        arr.push(key);
        localStorage.setItem(DELETED_INVOICES_KEY, JSON.stringify(arr));
      }
    } catch (e) {}
  }

  function isInvoiceDeleted(invoiceNo) {
    const key = toEnglishDigits(String(invoiceNo || '').replace(/^#|^INV-/i, '')).trim();
    if (!key) return false;
    try {
      if (typeof localStorage === 'undefined') return false;
      const raw = localStorage.getItem(DELETED_INVOICES_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) && arr.includes(key);
    } catch (e) {
      return false;
    }
  }

  function markInvoiceSettled(invoiceNo) {
    const key = toEnglishDigits(String(invoiceNo || '').replace(/^#|^INV-/i, '')).trim();
    if (!key) return;
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(SETTLED_INVOICES_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr) && !arr.includes(key)) {
        arr.push(key);
        localStorage.setItem(SETTLED_INVOICES_KEY, JSON.stringify(arr));
      }
    } catch (e) {}
  }

  function isInvoiceMarkedSettled(invoiceNo) {
    const key = toEnglishDigits(String(invoiceNo || '').replace(/^#|^INV-/i, '')).trim();
    if (!key) return false;
    try {
      if (typeof localStorage === 'undefined') return false;
      const raw = localStorage.getItem(SETTLED_INVOICES_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) && arr.includes(key);
    } catch (e) {
      return false;
    }
  }

  const OFFICIAL_SIX_PRODUCTS = [
    { code: 'P-101', name: 'کلکتور', defaultPrice: 4650000, isCollector: true },
    { code: 'P-102', name: 'بالاتنه', defaultPrice: 780000, isCollector: false },
    { code: 'P-103', name: 'مغزی', defaultPrice: 290000, isCollector: false },
    { code: 'P-104', name: 'دنباله', defaultPrice: 340000, isCollector: false },
    { code: 'P-105', name: 'تبدیل', defaultPrice: 195000, isCollector: false },
    { code: 'P-106', name: 'درپوش کلکتور', defaultPrice: 520000, isCollector: false }
  ];

  const DEFAULT_PRODUCT_VARIANTS = {
    'کلکتور': [
      { id: 'v-col-1', label: '۱ اینچ', price: 434000 },
      { id: 'v-col-125', label: '۱ و ۱/۴ اینچ', price: 540000 }
    ],
    'بالاتنه': [
      { id: 'v-bal-1', label: '۱ اینچ', price: 780000 },
      { id: 'v-bal-125', label: '۱ و ۱/۴ اینچ', price: 920000 }
    ],
    'مغزی': [
      { id: 'v-mag-12', label: '۱/۲ اینچ', price: 290000 },
      { id: 'v-mag-34', label: '۳/۴ اینچ', price: 340000 }
    ],
    'دنباله': [
      { id: 'v-don-12', label: '۱/۲ اینچ', price: 340000 },
      { id: 'v-don-34', label: '۳/۴ اینچ', price: 410000 }
    ],
    'تبدیل': [
      { id: 'v-tab-3412', label: '۳/۴ به ۱/۲ اینچ', price: 195000 },
      { id: 'v-tab-134', label: '۱ به ۳/۴ اینچ', price: 245000 }
    ],
    'درپوش کلکتور': [
      { id: 'v-cap-1', label: '۱ اینچ', price: 120000 },
      { id: 'v-cap-125', label: '۱ و ۱/۴ اینچ', price: 165000 }
    ]
  };

  function getCustomProducts() {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CUSTOM_PRODUCTS_KEY) : null;
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter((p) => p && p.name) : [];
    } catch (e) {
      return [];
    }
  }

  function saveCustomProducts(list) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(CUSTOM_PRODUCTS_KEY, JSON.stringify(Array.isArray(list) ? list : []));
      }
    } catch (e) {}
  }

  function isCollectorProduct(name) {
    const clean = String(name || '').trim();
    if (clean.includes('کلکتور') && !clean.includes('درپوش')) return true;
    const custom = getCustomProducts().find((p) => p.name === clean);
    return Boolean(custom && custom.isHoleBased);
  }

  function addCustomProduct({ name, unit = 'عدد', isHoleBased = false, variants = [] } = {}) {
    const cleanName = String(name || '').trim();
    if (!cleanName) return null;
    const cleanUnit = String(unit || 'عدد').trim() || 'عدد';
    const cleanVariants = (Array.isArray(variants) ? variants : [])
      .map((v, i) => ({
        id: `var_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
        label: String(v?.label || '').trim(),
        price: Math.max(0, parseAmount(v?.price))
      }))
      .filter((v) => v.label.length > 0 && v.price > 0);

    const existingList = getCustomProducts();
    const code = `P-${201 + existingList.length}`;
    const defaultPrice = cleanVariants[0]?.price || 0;
    const prod = {
      code,
      name: cleanName,
      unit: cleanUnit,
      isHoleBased: Boolean(isHoleBased),
      defaultPrice
    };
    const idx = existingList.findIndex((p) => p.name === cleanName);
    if (idx >= 0) existingList[idx] = { ...existingList[idx], ...prod, code: existingList[idx].code };
    else existingList.push(prod);
    saveCustomProducts(existingList);

    const map = getProductVariantsMap();
    map[cleanName] = cleanVariants;
    saveProductVariantsMap(map);

    return {
      product: idx >= 0 ? existingList[idx] : prod,
      variants: cleanVariants
    };
  }

  function cloneDefaultVariants() {
    const out = {};
    for (const key of Object.keys(DEFAULT_PRODUCT_VARIANTS)) {
      out[key] = DEFAULT_PRODUCT_VARIANTS[key].map((v) => ({ ...v }));
    }
    return out;
  }

  function getProductVariantsMap() {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(VARIANTS_STORAGE_KEY) : null;
      if (!raw) return cloneDefaultVariants();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return cloneDefaultVariants();
      const merged = cloneDefaultVariants();
      for (const key of Object.keys(parsed)) {
        if (Array.isArray(parsed[key])) {
          merged[key] = parsed[key]
            .map((v, i) => ({
              id: String(v?.id || `v-${key}-${i + 1}`),
              label: String(v?.label || '').trim(),
              price: Math.max(0, parseAmount(v?.price))
            }))
            .filter((v) => v.label.length > 0);
        }
      }
      return merged;
    } catch (e) {
      return cloneDefaultVariants();
    }
  }

  function saveProductVariantsMap(map) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(VARIANTS_STORAGE_KEY, JSON.stringify(map));
      }
    } catch (e) {}
  }

  function getVariantsForProduct(productName) {
    const map = getProductVariantsMap();
    const list = map[String(productName || '').trim()];
    return Array.isArray(list) ? list : [];
  }

  function addProductVariant(productName, { label, price }) {
    const key = String(productName || '').trim();
    const cleanLabel = String(label || '').trim();
    const cleanPrice = Math.max(0, parseAmount(price));
    if (!key || !cleanLabel) return null;
    const map = getProductVariantsMap();
    if (!Array.isArray(map[key])) map[key] = [];
    const newVar = {
      id: `var_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: cleanLabel,
      price: cleanPrice
    };
    map[key].push(newVar);
    saveProductVariantsMap(map);
    return newVar;
  }

  function updateProductVariant(productName, variantId, { label, price }) {
    const key = String(productName || '').trim();
    const map = getProductVariantsMap();
    const list = Array.isArray(map[key]) ? map[key] : [];
    const target = list.find((v) => v.id === variantId);
    if (!target) return null;
    if (label !== undefined && String(label).trim()) target.label = String(label).trim();
    if (price !== undefined) target.price = Math.max(0, parseAmount(price));
    saveProductVariantsMap(map);
    return target;
  }

  function deleteProductVariant(productName, variantId) {
    const key = String(productName || '').trim();
    const map = getProductVariantsMap();
    if (!Array.isArray(map[key])) return false;
    const before = map[key].length;
    map[key] = map[key].filter((v) => v.id !== variantId);
    saveProductVariantsMap(map);
    return map[key].length < before;
  }

  function formatItemDisplayName(baseName, variantLabel = '', holeCount = 0) {
    const base = String(baseName || '').trim();
    const vLabel = String(variantLabel || '').trim();
    const holes = Math.max(0, Number(holeCount) || 0);
    let out = vLabel ? `${base} ${vLabel}` : base;
    if (holes > 0 && isCollectorProduct(base)) {
      out = `${out} · ${toPersianDigits(holes)} حفره`;
    }
    return out;
  }

  function getCoreDefaultItems() {
    return OFFICIAL_SIX_PRODUCTS.map((p) => ({
      'کد کالا': p.code,
      'نام کالا / خدمات': p.name,
      'واحد': 'عدد',
      'قیمت واحد (تومان)': p.defaultPrice,
      'تاریخ آخرین تغییر قیمت': '1405/10/01'
    }));
  }

  /**
   * Maps any live sheet items array onto the exact 6 official products (preserving live prices & codes from Google Sheets).
   */
  function getOfficialCatalogItems(rawItems = []) {
    const list = Array.isArray(rawItems) ? rawItems : [];
    const norm = (s) =>
      toEnglishDigits(String(s || ''))
        .replace(/[آأإٱ]/g, 'ا')
        .replace(/[يىئ]/g, 'ی')
        .replace(/ك/g, 'ک')
        .replace(/[ةۀ]/g, 'ه')
        .replace(/[\u200c\s]+/g, ' ')
        .trim()
        .toLowerCase();

    const officialList = OFFICIAL_SIX_PRODUCTS.map((official) => {
      const targetNorm = norm(official.name);
      // 1. Exact name match
      let found = list.find((it) => norm(it['نام کالا / خدمات']) === targetNorm);
      // 2. Safe canonical fallback (ensure درپوش کلکتور never collides with کلکتور)
      if (!found) {
        found = list.find((it) => {
          const n = norm(it['نام کالا / خدمات']);
          if (!n) return false;
          if (official.name === 'درپوش کلکتور') return n.includes('درپوش');
          if (official.name === 'کلکتور') return n.includes('کلکتور') && !n.includes('درپوش');
          return n.includes(targetNorm);
        });
      }
      const price = found ? parseAmount(found['قیمت واحد (تومان)']) : official.defaultPrice;
      return {
        'کد کالا': found?.['کد کالا'] || official.code,
        'نام کالا / خدمات': official.name,
        'واحد': 'عدد',
        'قیمت واحد (تومان)': price > 0 ? price : official.defaultPrice,
        'تاریخ آخرین تغییر قیمت': found?.['تاریخ آخرین تغییر قیمت'] || getTodayJalali()
      };
    });

    // Append user-created custom products (preserving them across Google Sheets refreshes)
    const customList = getCustomProducts().map((cp) => {
      const found = list.find((it) => norm(it['نام کالا / خدمات']) === norm(cp.name));
      const vars = getVariantsForProduct(cp.name);
      const price = found
        ? parseAmount(found['قیمت واحد (تومان)'])
        : (vars[0]?.price || cp.defaultPrice || 0);
      return {
        'کد کالا': found?.['کد کالا'] || cp.code,
        'نام کالا / خدمات': cp.name,
        'واحد': cp.unit || 'عدد',
        'قیمت واحد (تومان)': price,
        'تاریخ آخرین تغییر قیمت': found?.['تاریخ آخرین تغییر قیمت'] || getTodayJalali(),
        isCustom: true,
        isHoleBased: Boolean(cp.isHoleBased)
      };
    });

    return [...officialList, ...customList];
  }

  function getDemoDataset() {
    const items = getCoreDefaultItems();

    const customers = [
      {
        'کد مشتری': 'C-113',
        'نام مشتری': 'جناب عابدانی (مهر اتصال)',
        'شماره تماس': '09123456789',
        'مانده بدهی فعلی (تومان)': 14500000,
        'تاریخ آخرین تراکنش': '1405/10/07'
      },
      {
        'کد مشتری': 'C-001',
        'نام مشتری': 'علی رسایی',
        'شماره تماس': '09121184420',
        'مانده بدهی فعلی (تومان)': 8200000,
        'تاریخ آخرین تراکنش': '1405/10/07'
      },
      {
        'کد مشتری': 'C-103',
        'نام مشتری': 'فروشگاه دهنوی',
        'شماره تماس': '09133117650',
        'مانده بدهی فعلی (تومان)': 0,
        'تاریخ آخرین تراکنش': '1405/10/06'
      },
      {
        'کد مشتری': 'C-105',
        'نام مشتری': 'بهروز حسینی',
        'شماره تماس': '09128890312',
        'مانده بدهی فعلی (تومان)': 2600000,
        'تاریخ آخرین تراکنش': '1405/10/05'
      },
      {
        'کد مشتری': 'C-112',
        'نام مشتری': 'علی رسولی',
        'شماره تماس': '09155029841',
        'مانده بدهی فعلی (تومان)': 0,
        'تاریخ آخرین تراکنش': '1405/10/04'
      }
    ];

    const transactions = [
      {
        'تاریخ': '1405/10/07',
        'نام مشتری': 'جناب عابدانی (مهر اتصال)',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 14500000,
        'مانده قبلی': 0,
        'مانده جدید': 14500000,
        'توضیحات / شماره پیگیری': 'فاکتور #1024 | کلکتور (۳ عدد) + درپوش کلکتور (۱ عدد)'
      },
      {
        'تاریخ': '1405/10/07',
        'نام مشتری': 'علی رسایی',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 8200000,
        'مانده قبلی': 0,
        'مانده جدید': 8200000,
        'توضیحات / شماره پیگیری': 'فاکتور #1023 | بالاتنه (۱۰ عدد) + تبدیل (۲ عدد)'
      },
      {
        'تاریخ': '1405/10/06',
        'نام مشتری': 'فروشگاه دهنوی',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 5170000,
        'مانده قبلی': 0,
        'مانده جدید': 5170000,
        'توضیحات / شماره پیگیری': 'فاکتور #1022 | کلکتور (۱ عدد) + درپوش کلکتور (۱ عدد) [تحویل داده شد - 1405/10/06 ساعت 14:20]'
      },
      {
        'تاریخ': '1405/10/06',
        'نام مشتری': 'فروشگاه دهنوی',
        'نوع تراکنش': 'دریافت وجه',
        'مبلغ (تومان)': 5170000,
        'مانده قبلی': 5170000,
        'مانده جدید': 0,
        'توضیحات / شماره پیگیری': 'تسویه کامل فاکتور #1022 - پیگیری 884920'
      },
      {
        'تاریخ': '1405/10/05',
        'نام مشتری': 'بهروز حسینی',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 2600000,
        'مانده قبلی': 0,
        'مانده جدید': 2600000,
        'توضیحات / شماره پیگیری': 'فاکتور #1021 | درپوش کلکتور (۵ عدد)'
      }
    ];

    return { customers, transactions, items };
  }

  function normalizeCustomer(raw, idx) {
    if (Array.isArray(raw)) {
      return {
        'کد مشتری': String(raw[0] || `C-${101 + idx}`).trim(),
        'نام مشتری': String(raw[1] || '').trim(),
        'شماره تماس': toEnglishDigits(String(raw[2] || '')).trim(),
        'مانده بدهی فعلی (تومان)': parseAmount(raw[3]),
        'تاریخ آخرین تراکنش': toEnglishDigits(String(raw[4] || '')).trim() || '—'
      };
    }
    return {
      'کد مشتری': String(raw['کد مشتری'] ?? raw.code ?? raw.customerCode ?? `C-${101 + idx}`).trim(),
      'نام مشتری': String(raw['نام مشتری'] ?? raw.name ?? raw.customerName ?? '').trim(),
      'شماره تماس': toEnglishDigits(String(raw['شماره تماس'] ?? raw.phone ?? '')).trim(),
      'مانده بدهی فعلی (تومان)': parseAmount(
        raw['مانده بدهی فعلی (تومان)'] ?? raw['مانده بدهی فعلی'] ?? raw.balance ?? raw.currentDebt ?? 0
      ),
      'تاریخ آخرین تراکنش':
        toEnglishDigits(String(raw['تاریخ آخرین تراکنش'] ?? raw.lastTransactionDate ?? raw.date ?? '')).trim() || '—'
    };
  }

  function normalizeTransaction(raw, idx) {
    if (Array.isArray(raw)) {
      return {
        _rowIndex: idx,
        'تاریخ': toEnglishDigits(String(raw[0] || '')).trim(),
        'نام مشتری': String(raw[1] || '').trim(),
        'نوع تراکنش': String(raw[2] || 'فاکتور فروش').trim(),
        'مبلغ (تومان)': parseAmount(raw[3]),
        'مانده قبلی': parseAmount(raw[4]),
        'مانده جدید': parseAmount(raw[5]),
        'توضیحات / شماره پیگیری': String(raw[6] || '').trim(),
        'وضعیت تحویل': raw[7] ? String(raw[7]).trim() : undefined
      };
    }
    let parsedSnapshot = Array.isArray(raw.itemsSnapshot) ? raw.itemsSnapshot : null;
    if (!parsedSnapshot && typeof raw.itemsJson === 'string' && raw.itemsJson.trim().startsWith('[')) {
      try { parsedSnapshot = JSON.parse(raw.itemsJson); } catch (e) {}
    }
    return {
      _rowIndex: typeof raw._rowIndex === 'number' ? raw._rowIndex : idx,
      'تاریخ': toEnglishDigits(String(raw['تاریخ'] ?? raw.date ?? '')).trim(),
      'نام مشتری': String(raw['نام مشتری'] ?? raw.customerName ?? raw.customer ?? '').trim(),
      'نوع تراکنش': String(raw['نوع تراکنش'] ?? raw.type ?? 'فاکتور فروش').trim(),
      'مبلغ (تومان)': parseAmount(raw['مبلغ (تومان)'] ?? raw['مبلغ'] ?? raw.amount ?? 0),
      'مانده قبلی': parseAmount(
        raw['مانده قبلی (تومان)'] ?? raw['مانده قبلی'] ?? raw.previousBalance ?? raw.prevBalance ?? 0
      ),
      'مانده جدید': parseAmount(
        raw['مانده جدید (تومان)'] ?? raw['مانده جدید'] ?? raw.newBalance ?? 0
      ),
      'توضیحات / شماره پیگیری': String(
        raw['توضیحات / شماره پیگیری'] ?? raw['توضیحات'] ?? raw.description ?? ''
      ).trim(),
      'وضعیت تحویل': raw['وضعیت تحویل'] ?? raw.deliveryStatus ?? undefined,
      itemsSnapshot: parsedSnapshot
    };
  }

  function normalizeItem(raw, idx) {
    if (Array.isArray(raw)) {
      return {
        'کد کالا': String(raw[0] || `P-${101 + idx}`).trim(),
        'نام کالا / خدمات': String(raw[1] || '').trim(),
        'واحد': String(raw[2] || 'عدد').trim(),
        'قیمت واحد (تومان)': parseAmount(raw[3]),
        'تاریخ آخرین تغییر قیمت': toEnglishDigits(String(raw[4] || '')).trim() || getTodayJalali()
      };
    }
    return {
      'کد کالا': String(raw['کد کالا'] ?? raw.code ?? `P-${101 + idx}`).trim(),
      'نام کالا / خدمات': String(raw['نام کالا / خدمات'] ?? raw['نام کالا'] ?? raw.name ?? '').trim(),
      'واحد': String(raw['واحد'] ?? raw.unit ?? 'عدد').trim() || 'عدد',
      'قیمت واحد (تومان)': parseAmount(raw['قیمت واحد (تومان)'] ?? raw['قیمت واحد'] ?? raw.price ?? 0),
      'تاریخ آخرین تغییر قیمت':
        toEnglishDigits(
          String(raw['تاریخ آخرین تغییر قیمت'] ?? raw['تاریخ آخرین تغییر'] ?? raw.updatedAt ?? raw.date ?? '')
        ).trim() || getTodayJalali()
    };
  }

  function normalizeDataset(payload) {
    const customersRaw = Array.isArray(payload.customers) ? payload.customers : [];
    const transactionsRaw = Array.isArray(payload.transactions) ? payload.transactions : [];
    const itemsRaw = Array.isArray(payload.items) ? payload.items : [];

    const customers = customersRaw
      .map(normalizeCustomer)
      .filter((c) => c['نام مشتری'] && c['نام مشتری'] !== 'نام مشتری');

    const transactions = transactionsRaw
      .map(normalizeTransaction)
      .filter((t) => t['نام مشتری'] && t['نام مشتری'] !== 'نام مشتری')
      .map((t, idx) => ({ ...t, _rowIndex: idx }));

    let items = itemsRaw
      .map(normalizeItem)
      .filter((it) => it['نام کالا / خدمات'] && it['نام کالا / خدمات'] !== 'نام کالا / خدمات');

    items = getOfficialCatalogItems(items);

    return { customers, transactions, items };
  }

  return {
    toPersianDigits,
    toEnglishDigits,
    parseAmount,
    formatNumber,
    formatToman,
    getTodayJalali,
    formatShortJalaliDate,
    getNowJalaliTimestamp,
    isInvoiceTransaction,
    extractInvoiceCode,
    parseDeliveryStatus,
    buildDeliveredDescription,
    appendNoteToDescription,
    parseCleanDescriptionAndNotes,
    reconstructInvoiceLines,
    OFFICIAL_SIX_PRODUCTS,
    isCollectorProduct,
    getCustomProducts,
    addCustomProduct,
    getProductVariantsMap,
    saveProductVariantsMap,
    getVariantsForProduct,
    addProductVariant,
    updateProductVariant,
    deleteProductVariant,
    formatItemDisplayName,
    saveInvoiceSnapshot,
    getInvoiceSnapshot,
    deleteInvoiceSnapshot,
    markInvoiceSettled,
    isInvoiceMarkedSettled,
    markInvoiceDeleted,
    isInvoiceDeleted,
    getCoreDefaultItems,
    getOfficialCatalogItems,
    getDemoDataset,
    normalizeDataset
  };
})();
