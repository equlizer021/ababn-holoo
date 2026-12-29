/**
 * ابزارهای PDF و اسناد مالی آبان کلکتور (AbanPdfTools)
 * 1. Blu Bank PDF Statement Importer (PDF.js + Gemini multimodal fallback + fuzzy match + anti-duplicate)
 * 2. Beautiful Vector Persian PDF Invoice Generator (#dedicated-print-mount + window.print())
 * 3. Payment Attachment + AI Receipt / Check Scanner (Gemini Vision + check-maturity reminder + image compression)
 */
(function () {
  'use strict';

  const GEMINI_DOC_MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash'];
  const REMINDERS_KEY = 'ABAN_AI_REMINDERS';
  const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  const PDFJS_WORKER_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
  const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

  function toLatinDigits(str) {
    let out = String(str || '');
    for (let i = 0; i < 10; i += 1) {
      out = out.replaceAll(PERSIAN_DIGITS[i], String(i)).replaceAll(ARABIC_DIGITS[i], String(i));
    }
    return out;
  }

  function normalizeFa(str) {
    return toLatinDigits(str)
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/ة/g, 'ه')
      .replace(/\u200c/g, ' ')
      .replace(/[ًٌٍَُِّْ]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseAmountSafe(val) {
    if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
    const cleaned = toLatinDigits(String(val || '')).replace(/[^\d.-]/g, '');
    const num = Number(cleaned);
    return Number.isFinite(num) ? Math.round(num) : 0;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatFaNum(n) {
    return Number(n || 0).toLocaleString('fa-IR');
  }

  function safeJsonParse(rawText) {
    const cleaned = String(rawText || '').trim().replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch (e) {
      const m = cleaned.match(/[\[{][\s\S]*[\]}]/);
      if (m) return JSON.parse(m[0]);
      throw new Error('پاسخ مدل قابل پردازش نبود.');
    }
  }

  // =====================================================================
  // 1. BLU BANK PDF STATEMENT IMPORTER
  // =====================================================================
  function loadPdfJsIfNeeded() {
    if (typeof window === 'undefined' || window.pdfjsLib) return Promise.resolve(window.pdfjsLib || null);
    return new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = PDFJS_CDN;
      script.async = true;
      script.onload = () => {
        if (window.pdfjsLib && window.pdfjsLib.GlobalWorkerOptions) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
        }
        resolve(window.pdfjsLib || null);
      };
      script.onerror = () => resolve(null);
      document.head.appendChild(script);
    });
  }

  async function extractTextFromPdfFile(file) {
    try {
      const pdfjs = await loadPdfJsIfNeeded();
      if (!pdfjs) return '';
      const buf = await file.arrayBuffer();
      const doc = await pdfjs.getDocument({ data: buf }).promise;
      let fullText = '';
      for (let i = 1; i <= doc.numPages; i += 1) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        fullText += content.items.map((it) => it.str || '').join(' ') + '\n';
      }
      return fullText.trim();
    } catch (e) {
      return '';
    }
  }

  function parseBluBankText(rawText) {
    const text = normalizeFa(rawText);
    if (!text) return [];
    const lines = String(rawText || '')
      .split(/\r?\n/)
      .map((l) => normalizeFa(l))
      .filter((l) => l.length >= 8);

    const entries = [];
    const dateRe = /(14\d{2}\/\d{1,2}\/\d{1,2})/;
    const amountRe = /([+-]?\s*\d{1,3}(?:[,\u066C]\d{3})+|\d{5,})/;
    const trackRe = /(?:پیگیری|ارجاع|ref|tracking)[:\s#-]*([A-Za-z0-9]{6,20})/i;

    for (const line of lines) {
      const dm = line.match(dateRe);
      if (!dm) continue;
      const date = dm[1];
      const rest = line.replace(date, '').trim();
      const am = rest.match(amountRe);
      if (!am) continue;
      const amount = Math.abs(parseAmountSafe(am[1]));
      if (amount < 1000) continue;

      const tm = rest.match(trackRe);
      const trackingId = tm ? tm[1] : '';
      const isDebit = /برداشت|خرید|انتقال به|کسر|-/.test(rest) && !/واریز|دریافت|برگشت به حساب/.test(rest);
      const type = isDebit ? 'debit' : 'payment_in';

      let counterparty = rest
        .replace(am[0], '')
        .replace(tm ? tm[0] : '', '')
        .replace(/(?:واریز|دریافت|برداشت|انتقال|از|به|ریال|تومان|شماره پیگیری|شماره ارجاع)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);

      entries.push({
        date,
        amount,
        counterparty: counterparty || 'نامشخص',
        trackingId,
        type,
        description: line.slice(0, 140)
      });
    }
    return entries;
  }

  async function extractBluBankWithGemini(base64Data, mimeType, apiKey) {
    const key = String(apiKey || (typeof AbanAPI !== 'undefined' && AbanAPI.getGeminiApiKey ? AbanAPI.getGeminiApiKey() : '')).trim();
    if (!key) throw new Error('GEMINI_KEY_MISSING');

    const prompt = [
      'این صورت‌حساب بانکی (بلوبانک) را دقیق استخراج کن و فقط یک JSON Array برگردان.',
      'هر آیتم باید دقیقاً این کلیدها را داشته باشد:',
      '{ "date": "1405/09/30", "amount": 15000000, "counterparty": "نام طرف حساب", "trackingId": "شماره پیگیری یا خالی", "type": "payment_in" | "debit", "description": "شرح کوتاه" }',
      'نکته: مبالغ اگر به ریال هستند به تومان تبدیل کن (تقسیم بر 10) و عدد صحیح برگردان.'
    ].join('\n');

    let lastErr = null;
    for (const modelId of GEMINI_DOC_MODELS) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(key)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: prompt },
              { inlineData: { mimeType: mimeType || 'application/pdf', data: base64Data } }
            ]
          }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json' }
        })
      });
      if (!res.ok) {
        lastErr = new Error(`خطای Gemini (${res.status}) در خواندن PDF`);
        if (res.status === 404) continue;
        throw lastErr;
      }
      const data = await res.json();
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
      const parsed = safeJsonParse(raw);
      return Array.isArray(parsed) ? parsed.map((e) => ({
        date: toLatinDigits(e.date || ''),
        amount: Math.abs(parseAmountSafe(e.amount)),
        counterparty: String(e.counterparty || 'نامشخص').trim(),
        trackingId: toLatinDigits(e.trackingId || '').trim(),
        type: e.type === 'debit' ? 'debit' : 'payment_in',
        description: String(e.description || '').trim()
      })) : [];
    }
    throw lastErr || new Error('خطا در پردازش PDF بلوبانک');
  }

  function matchBluBankEntriesToCustomers(entries = [], customers = []) {
    return entries.map((entry) => {
      const q = normalizeFa(entry.counterparty || '');
      const tokens = q.split(' ').filter((t) => t.length >= 2);
      let best = null;
      let bestScore = 0;

      for (const c of customers) {
        const name = String(c['نام مشتری'] || '').trim();
        const cn = normalizeFa(name);
        if (!cn || !q) continue;
        let score = 0;
        if (cn === q) score = 100;
        else if (cn.includes(q) || q.includes(cn)) score = 10;
        else {
          for (const tk of tokens) {
            if (cn.includes(tk)) score += 2;
          }
        }
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }

      return {
        ...entry,
        matchedCustomer: bestScore >= 2 ? best['نام مشتری'] : '',
        matchedCustomerCode: bestScore >= 2 ? (best['کد مشتری'] || '') : '',
        matchConfidence: bestScore >= 10 ? 'high' : bestScore >= 2 ? 'medium' : 'none'
      };
    });
  }

  function detectDuplicateEntries(entries = [], existingTransactions = []) {
    return entries.map((entry) => {
      const eTrack = toLatinDigits(entry.trackingId || '').trim();
      const eDate = toLatinDigits(entry.date || '').trim();
      const eAmt = Math.abs(parseAmountSafe(entry.amount));
      const eParty = normalizeFa(entry.matchedCustomer || entry.counterparty || '');

      const dup = existingTransactions.find((tx) => {
        const note = toLatinDigits(tx['شرح / پیگیری'] || tx['توضیحات'] || '');
        const txDate = toLatinDigits(tx['تاریخ'] || '').trim();
        const txAmt = Math.abs(parseAmountSafe(tx['مبلغ (تومان)']));
        const txParty = normalizeFa(tx['نام مشتری'] || '');

        if (eTrack && eTrack.length >= 6 && note.includes(eTrack)) return true;
        if (eDate && eAmt > 0 && txDate === eDate && Math.abs(txAmt - eAmt) <= 10) {
          if (!eParty || !txParty || txParty.includes(eParty) || eParty.includes(txParty)) return true;
        }
        return false;
      });

      return { ...entry, isDuplicate: Boolean(dup) };
    });
  }

  function toPersianDigits(val) {
    if (val === null || val === undefined) return '';
    return String(val).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);
  }

  function stripCustomerCodeFromName(rawName) {
    return String(rawName || '')
      .replace(/\s*[-–—|·]\s*C[-\s]?\d+\b/gi, '')
      .replace(/\(\s*C[-\s]?\d+\s*\)/gi, '')
      .replace(/\[\s*C[-\s]?\d+\s*\]/gi, '')
      .replace(/\bC-\d+\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // =====================================================================
  // 2. OFFICIAL A4 PERSIAN PDF & PNG INVOICE GENERATOR (NO CUSTOMER CODE)
  // =====================================================================
  function normalizeInvoiceForRender(invoice = {}) {
    const rawNo = String(invoice.invoiceNo || invoice.invoiceNumber || '۱۱۰۳').replace(/^#|^INV-/i, '').trim();
    const invNoFa = toPersianDigits(rawNo || '۱۱۰۳');
    const rawDate = invoice.date || (window.AbanData ? AbanData.getTodayJalali() : '1405/10/07');
    const dateFa = window.AbanData && typeof AbanData.formatShortJalaliDate === 'function'
      ? AbanData.formatShortJalaliDate(rawDate, true)
      : toPersianDigits(String(rawDate).split('T')[0].replace(/-/g, '/'));
    const cleanBuyer = stripCustomerCodeFromName(invoice.customerName || 'مشتری گرامی') || 'مشتری گرامی';
    const note = String(invoice.note || '').trim();
    const rawLines = Array.isArray(invoice.lines) ? invoice.lines : [];
    const lines = rawLines.map((ln, idx) => {
      const baseName = String(ln.displayName || ln.name || ln.itemName || 'کالا').trim();
      const name =
        !ln.displayName && (ln.variantLabel || ln.holeCount) && window.AbanData && typeof AbanData.formatItemDisplayName === 'function'
          ? (baseName.includes(String(ln.variantLabel || '')) && (!ln.holeCount || baseName.includes('حفره'))
              ? baseName
              : AbanData.formatItemDisplayName(baseName, ln.variantLabel, ln.holeCount))
          : baseName;
      const qty = Math.max(1, Number(ln.qty ?? ln.totalQty ?? 1) || 1);
      const unitPrice = parseAmountSafe(ln.unitPrice);
      const grossTotal = qty * unitPrice;
      const discountPercent = Math.min(100, Math.max(0, Number(ln.discountPercent ?? ln.discount_percent ?? 0) || 0));
      const discountAmount = discountPercent > 0
        ? Math.round((grossTotal * discountPercent) / 100)
        : Math.max(0, parseAmountSafe(ln.discountAmount ?? 0));
      const computedLineTotal = Math.max(0, grossTotal - discountAmount);
      const lineTotal = discountAmount > 0 ? computedLineTotal : (parseAmountSafe(ln.lineTotal ?? ln.rowTotal ?? computedLineTotal));
      return {
        rowNo: idx + 1,
        name,
        qty,
        unit: 'عدد',
        unitPrice,
        grossTotal,
        discountPercent,
        discountAmount,
        lineTotal
      };
    });
    const hasAnyDiscount = lines.some((l) => l.discountPercent > 0 || l.discountAmount > 0);
    const subtotalBeforeDiscount = lines.reduce((s, l) => s + l.grossTotal, 0);
    const totalDiscount = lines.reduce((s, l) => s + l.discountAmount, 0);
    const computedSum = lines.reduce((s, l) => s + l.lineTotal, 0);
    const totalAmount = hasAnyDiscount ? computedSum : (parseAmountSafe(invoice.totalAmount) || computedSum);
    return {
      invNoFa,
      rawNo: toLatinDigits(rawNo || '1103'),
      dateFa,
      cleanBuyer,
      note,
      lines,
      hasAnyDiscount,
      subtotalBeforeDiscount,
      totalDiscount,
      totalAmount,
      logoSrc: invoice.logoSrc || 'assets/logo.png'
    };
  }

  function formatDiscountPercentFa(pct) {
    const n = Number(pct || 0);
    if (n <= 0) return '—';
    const str = Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
    return `${toPersianDigits(str)}٪`;
  }

  function buildInvoicePrintHtml(invoice = {}) {
    const d = normalizeInvoiceForRender(invoice);
    const minRows = Math.max(8, d.lines.length);
    let rowsHtml = '';

    for (let i = 0; i < minRows; i += 1) {
      const ln = d.lines[i];
      if (ln) {
        rowsHtml += `
          <tr>
            <td class="c-center">${toPersianDigits(ln.rowNo)}</td>
            <td class="c-right c-bold">${escapeHtml(ln.name)}</td>
            <td class="c-center">${formatFaNum(ln.qty)}</td>
            <td class="c-center">عدد</td>
            <td class="c-num">${formatFaNum(ln.unitPrice)}</td>
            ${d.hasAnyDiscount ? `<td class="c-center">${formatDiscountPercentFa(ln.discountPercent)}</td>` : ''}
            <td class="c-num c-bold">${formatFaNum(ln.lineTotal)}</td>
          </tr>`;
      } else {
        rowsHtml += `
          <tr class="empty-ruled-row">
            <td>&nbsp;</td><td></td><td></td><td></td><td></td>${d.hasAnyDiscount ? '<td></td>' : ''}<td></td>
          </tr>`;
      }
    }

    return `
      <div class="aban-a4-invoice" dir="rtl">
        <style>
          .aban-a4-invoice {
            position: relative;
            font-family: 'Vazirmatn', system-ui, Tahoma, sans-serif;
            font-feature-settings: "rlig" 1, "calt" 1;
            font-variant-numeric: tabular-nums;
            color: #0F172A;
            background: #FFFFFF;
            max-width: 794px;
            margin: 0 auto;
            border: 1px solid #E2E8F0;
            box-sizing: border-box;
            overflow: hidden;
          }
          .aban-a4-topbar {
            height: 8px;
            background: #1F5F7A;
            width: 100%;
          }
          .aban-a4-inner {
            padding: 28px 32px 34px;
            position: relative;
          }
          .aban-a4-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            margin-bottom: 22px;
          }
          .aban-a4-brand {
            display: flex;
            align-items: center;
            gap: 12px;
          }
          .aban-a4-brand img {
            width: 48px;
            height: 48px;
            object-fit: contain;
          }
          .aban-a4-brand-title {
            font-size: 22px;
            font-weight: 800;
            color: #0F172A;
            line-height: 1.25;
            margin: 0;
          }
          .aban-a4-brand-sub {
            font-size: 12px;
            font-weight: 500;
            color: #475569;
            margin-top: 2px;
          }
          .aban-a4-meta {
            text-align: left;
            font-size: 13px;
            color: #1E293B;
            line-height: 1.85;
          }
          .aban-a4-buyer {
            background: #F8FAFC;
            border: 1px solid #CBD5E1;
            border-radius: 4px;
            padding: 11px 16px;
            margin-bottom: 18px;
            font-size: 13.5px;
            font-weight: 600;
            color: #0F172A;
          }
          .aban-a4-table-wrap {
            position: relative;
            margin-bottom: 18px;
          }
          .aban-a4-watermark {
            position: absolute;
            inset: 0;
            display: flex;
            align-items: center;
            justify-content: center;
            pointer-events: none;
            z-index: 0;
          }
          .aban-a4-watermark img {
            width: 250px;
            height: 250px;
            object-fit: contain;
            opacity: 0.045;
          }
          .aban-a4-table {
            position: relative;
            z-index: 1;
            width: 100%;
            border-collapse: collapse;
            font-size: 12.5px;
          }
          .aban-a4-table th {
            background: #EFF6F9;
            color: #0F172A;
            font-weight: 700;
            padding: 9px 8px;
            border: 1px solid #CBD5E1;
            white-space: nowrap;
          }
          .aban-a4-table td {
            padding: 9px 10px;
            border: 1px solid #CBD5E1;
            color: #0F172A;
            height: 34px;
          }
          .aban-a4-table .c-center { text-align: center; }
          .aban-a4-table .c-right { text-align: right; }
          .aban-a4-table .c-num { text-align: center; font-variant-numeric: tabular-nums; }
          .aban-a4-table .c-bold { font-weight: 700; }
          .aban-a4-footer-row {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 16px;
            margin-top: 6px;
          }
          .aban-a4-note {
            font-size: 12px;
            color: #475569;
            flex: 1;
          }
          .aban-a4-totals-stack {
            display: flex;
            flex-direction: column;
            align-items: flex-end;
            gap: 5px;
            margin-right: auto;
          }
          .aban-a4-subtotal-line {
            font-size: 12.5px;
            font-weight: 600;
            color: #475569;
            white-space: nowrap;
          }
          .aban-a4-total-box {
            border: 1.5px solid #1F5F7A;
            background: #F0F7FA;
            border-radius: 4px;
            padding: 10px 18px;
            font-size: 13.5px;
            font-weight: 800;
            color: #0F172A;
            margin-top: 3px;
            white-space: nowrap;
          }
          .aban-a4-total-box span {
            color: #1F5F7A;
          }
          .aban-a4-signatures {
            display: flex;
            justify-content: space-around;
            gap: 32px;
            margin-top: 44px;
            padding-top: 8px;
            text-align: center;
            font-size: 12.5px;
            font-weight: 700;
            color: #1E293B;
          }
          .aban-a4-sig-col {
            width: 200px;
          }
          .aban-a4-sig-dots {
            margin-top: 34px;
            border-bottom: 1.5px dotted #94A3B8;
            height: 1px;
          }
        </style>
        <div class="aban-a4-topbar"></div>
        <div class="aban-a4-inner">
          <div class="aban-a4-header">
            <div class="aban-a4-brand">
              <img src="${escapeHtml(d.logoSrc)}" alt="آبان کلکتور" />
              <div>
                <h1 class="aban-a4-brand-title">آبان کلکتور</h1>
                <div class="aban-a4-brand-sub">تولید و فروش اتصالات و کلکتور برنجی</div>
              </div>
            </div>
            <div class="aban-a4-meta">
              <div>شماره فاکتور: <strong>${escapeHtml(d.invNoFa)}</strong></div>
              <div>تاریخ: <strong>${escapeHtml(d.dateFa)}</strong></div>
            </div>
          </div>

          <div class="aban-a4-buyer">
            خریدار: ${escapeHtml(d.cleanBuyer)}
          </div>

          <div class="aban-a4-table-wrap">
            <div class="aban-a4-watermark">
              <img src="${escapeHtml(d.logoSrc)}" alt="" />
            </div>
            <table class="aban-a4-table">
              <thead>
                <tr>
                  <th style="width:44px;">ردیف</th>
                  <th class="c-right">شرح کالا</th>
                  <th style="width:62px;">تعداد</th>
                  <th style="width:58px;">واحد</th>
                  <th style="width:128px;">قیمت واحد (تومان)</th>
                  ${d.hasAnyDiscount ? '<th style="width:66px;">تخفیف</th>' : ''}
                  <th style="width:136px;">مبلغ کل (تومان)</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
          </div>

          <div class="aban-a4-footer-row">
            <div class="aban-a4-note">${d.note ? `توضیحات: ${escapeHtml(d.note)}` : ''}</div>
            <div class="aban-a4-totals-stack">
              ${d.hasAnyDiscount ? `
                <div class="aban-a4-subtotal-line">جمع قبل از تخفیف: ${formatFaNum(d.subtotalBeforeDiscount)} تومان</div>
                <div class="aban-a4-subtotal-line">مجموع تخفیف: ${formatFaNum(d.totalDiscount)} تومان</div>
              ` : ''}
              <div class="aban-a4-total-box">
                جمع کل قابل پرداخت: <span>${formatFaNum(d.totalAmount)} تومان</span>
              </div>
            </div>
          </div>

          <div class="aban-a4-signatures">
            <div class="aban-a4-sig-col">
              <div>مهر و امضای فروشنده</div>
              <div class="aban-a4-sig-dots"></div>
            </div>
            <div class="aban-a4-sig-col">
              <div>امضای خریدار</div>
              <div class="aban-a4-sig-dots"></div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function exportInvoicePdf(invoice) {
    const mount = typeof document !== 'undefined' ? document.getElementById('dedicated-print-mount') : null;
    if (!mount) return false;
    mount.innerHTML = buildInvoicePrintHtml(invoice);
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      setTimeout(() => window.print(), 120);
    }
    return true;
  }

  function loadImageSafe(src) {
    return new Promise((resolve) => {
      if (typeof Image === 'undefined') { resolve(null); return; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  async function renderInvoiceToPngBlob(invoice = {}) {
    if (typeof document === 'undefined') return null;
    const d = normalizeInvoiceForRender(invoice);
    const W = 1190;
    const minRows = Math.max(8, d.lines.length);
    const rowH = 56;
    const tableTop = 278;
    const tableH = 58 + minRows * rowH;
    const H = Math.max(1520, tableTop + tableH + 310);

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (document.fonts && document.fonts.ready) {
      try { await document.fonts.ready; } catch (e) {}
    }
    const logoImg = await loadImageSafe(d.logoSrc);

    // White A4 background + top teal bar
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#1F5F7A';
    ctx.fillRect(0, 0, W, 14);

    const padX = 64;
    const rightX = W - padX;
    const leftX = padX;

    // Right Brand + Logo
    if (logoImg) {
      ctx.drawImage(logoImg, rightX - 78, 52, 78, 78);
    }
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#0F172A';
    ctx.font = '800 34px Vazirmatn, Tahoma, sans-serif';
    ctx.fillText('آبان کلکتور', rightX - (logoImg ? 96 : 0), 86);
    ctx.fillStyle = '#475569';
    ctx.font = '500 19px Vazirmatn, Tahoma, sans-serif';
    ctx.fillText('تولید و فروش اتصالات و کلکتور برنجی', rightX - (logoImg ? 96 : 0), 118);

    // Left Invoice Meta
    ctx.textAlign = 'left';
    ctx.fillStyle = '#1E293B';
    ctx.font = '600 21px Vazirmatn, Tahoma, sans-serif';
    ctx.fillText(`شماره فاکتور: ${d.invNoFa}`, leftX, 82);
    ctx.fillText(`تاریخ: ${d.dateFa}`, leftX, 118);

    // Buyer Box (STRICTLY NO CUSTOMER CODE)
    const buyerY = 172;
    const boxW = W - padX * 2;
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(leftX, buyerY, boxW, 68);
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(leftX, buyerY, boxW, 68);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 22px Vazirmatn, Tahoma, sans-serif';
    ctx.fillText(`خریدار: ${d.cleanBuyer}`, rightX - 22, buyerY + 42);

    // Center 4.5% Watermark
    if (logoImg) {
      ctx.save();
      ctx.globalAlpha = 0.045;
      const wmSize = 390;
      ctx.drawImage(logoImg, (W - wmSize) / 2, tableTop + (tableH - wmSize) / 2, wmSize, wmSize);
      ctx.restore();
    }

    // RTL 6-Column or 7-Column (with تخفیف) Table
    const colWidths = d.hasAnyDiscount
      ? [70, boxW - (70 + 96 + 90 + 205 + 100 + 220), 96, 90, 205, 100, 220]
      : [78, boxW - (78 + 110 + 100 + 220 + 235), 110, 100, 220, 235];
    const headers = d.hasAnyDiscount
      ? ['ردیف', 'شرح کالا', 'تعداد', 'واحد', 'قیمت واحد (تومان)', 'تخفیف', 'مبلغ کل (تومان)']
      : ['ردیف', 'شرح کالا', 'تعداد', 'واحد', 'قیمت واحد (تومان)', 'مبلغ کل (تومان)'];

    // Header background
    ctx.fillStyle = '#EFF6F9';
    ctx.fillRect(leftX, tableTop, boxW, 58);
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(leftX, tableTop, boxW, tableH);

    // Vertical column lines & header labels
    let curRight = rightX;
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 20px Vazirmatn, Tahoma, sans-serif';
    for (let c = 0; c < colWidths.length; c += 1) {
      const cw = colWidths[c];
      const cellCenter = curRight - cw / 2;
      if (c === 1) {
        ctx.textAlign = 'right';
        ctx.fillText(headers[c], curRight - 18, tableTop + 37);
      } else {
        ctx.textAlign = 'center';
        ctx.fillText(headers[c], cellCenter, tableTop + 37);
      }
      curRight -= cw;
      if (c < colWidths.length - 1) {
        ctx.beginPath();
        ctx.moveTo(curRight, tableTop);
        ctx.lineTo(curRight, tableTop + tableH);
        ctx.stroke();
      }
    }

    // Rows
    for (let r = 0; r < minRows; r += 1) {
      const ry = tableTop + 58 + r * rowH;
      ctx.beginPath();
      ctx.moveTo(leftX, ry);
      ctx.lineTo(rightX, ry);
      ctx.stroke();

      const ln = d.lines[r];
      if (!ln) continue;

      let rx = rightX;
      const vals = d.hasAnyDiscount
        ? [
            toPersianDigits(ln.rowNo),
            ln.name,
            formatFaNum(ln.qty),
            'عدد',
            formatFaNum(ln.unitPrice),
            formatDiscountPercentFa(ln.discountPercent),
            formatFaNum(ln.lineTotal)
          ]
        : [
            toPersianDigits(ln.rowNo),
            ln.name,
            formatFaNum(ln.qty),
            'عدد',
            formatFaNum(ln.unitPrice),
            formatFaNum(ln.lineTotal)
          ];
      const lastColIdx = colWidths.length - 1;
      for (let c = 0; c < colWidths.length; c += 1) {
        const cw = colWidths[c];
        ctx.fillStyle = '#0F172A';
        ctx.font = (c === 1 || c === lastColIdx) ? '700 20px Vazirmatn, Tahoma, sans-serif' : '500 20px Vazirmatn, Tahoma, sans-serif';
        if (c === 1) {
          ctx.textAlign = 'right';
          ctx.fillText(vals[c], rx - 18, ry + 36);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(vals[c], rx - cw / 2, ry + 36);
        }
        rx -= cw;
      }
    }

    // Payable Total Stack (Left)
    let totY = tableTop + tableH + 28;
    if (d.hasAnyDiscount) {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#475569';
      ctx.font = '600 19px Vazirmatn, Tahoma, sans-serif';
      ctx.fillText(`جمع قبل از تخفیف: ${formatFaNum(d.subtotalBeforeDiscount)} تومان`, leftX, totY + 20);
      ctx.fillText(`مجموع تخفیف: ${formatFaNum(d.totalDiscount)} تومان`, leftX, totY + 50);
      totY += 68;
    }
    const totText = `جمع کل قابل پرداخت: ${formatFaNum(d.totalAmount)} تومان`;
    ctx.font = '800 22px Vazirmatn, Tahoma, sans-serif';
    const totW = Math.max(410, ctx.measureText(totText).width + 54);
    ctx.fillStyle = '#F0F7FA';
    ctx.fillRect(leftX, totY, totW, 64);
    ctx.strokeStyle = '#1F5F7A';
    ctx.lineWidth = 2.2;
    ctx.strokeRect(leftX, totY, totW, 64);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#1F5F7A';
    ctx.fillText(totText, leftX + totW / 2, totY + 40);

    // Signatures
    const sigY = totY + 145;
    ctx.fillStyle = '#1E293B';
    ctx.font = '700 20px Vazirmatn, Tahoma, sans-serif';
    ctx.textAlign = 'center';
    const rightSigX = W * 0.72;
    const leftSigX = W * 0.28;
    ctx.fillText('مهر و امضای فروشنده', rightSigX, sigY);
    ctx.fillText('امضای خریدار', leftSigX, sigY);

    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(rightSigX - 130, sigY + 55);
    ctx.lineTo(rightSigX + 130, sigY + 55);
    ctx.moveTo(leftSigX - 130, sigY + 55);
    ctx.lineTo(leftSigX + 130, sigY + 55);
    ctx.stroke();
    ctx.setLineDash([]);

    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/png', 0.96);
    });
  }

  async function shareInvoiceFile(invoice = {}) {
    const d = normalizeInvoiceForRender(invoice);
    const blob = await renderInvoiceToPngBlob(invoice);
    const fileName = `factor-${d.rawNo}.png`;

    if (blob && typeof File !== 'undefined' && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        const file = new File([blob], fileName, { type: 'image/png' });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: `فاکتور ${d.invNoFa} — آبان کلکتور`,
            text: `فاکتور فروش آبان کلکتور — خریدار: ${d.cleanBuyer} — مبلغ کل: ${formatFaNum(d.totalAmount)} تومان`,
            files: [file]
          });
          return { ok: true, method: 'web_share' };
        }
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return { ok: false, cancelled: true };
        }
      }
    }

    // Fallback: Direct clean PNG download
    if (blob && typeof document !== 'undefined') {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      return { ok: true, method: 'download_png' };
    }

    exportInvoicePdf(invoice);
    return { ok: true, method: 'print_pdf' };
  }

  // =====================================================================
  // 3. PAYMENT ATTACHMENT + AI RECEIPT / CHECK SCANNER
  // =====================================================================
  function compressImageDataUrl(file, maxWidth = 900, quality = 0.65) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('خطا در خواندن فایل تصویر'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('فایل تصویر معتبر نیست'));
        img.onload = () => {
          const scale = img.width > maxWidth ? maxWidth / img.width : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function scanReceiptOrCheckWithGemini(base64Data, mimeType, apiKey) {
    const key = String(apiKey || (typeof AbanAPI !== 'undefined' && AbanAPI.getGeminiApiKey ? AbanAPI.getGeminiApiKey() : '')).trim();
    if (!key) throw new Error('GEMINI_KEY_MISSING');

    const prompt = [
      'این تصویر یا PDF را بررسی کن که «فیش واریزی بانکی» است یا «چک صیادی» و فقط یک JSON Object با کلیدهای زیر برگردان:',
      '{',
      '  "docType": "receipt" | "check",',
      '  "amount": 15000000,',
      '  "date": "1405/09/30",',
      '  "dueDate": "تاریخ سررسید چک یا خالی",',
      '  "trackingId": "شماره پیگیری/ارجاع فیش یا خالی",',
      '  "checkNumber": "شماره چک یا خالی",',
      '  "sayadiId": "شناسه صیادی 16 رقمی یا خالی",',
      '  "partyName": "نام واریزکننده یا صادرکننده چک",',
      '  "bankName": "نام بانک"',
      '}',
      'اگر مبلغ به ریال است به تومان تبدیل کن (تقسیم بر 10) و فقط عدد صحیح بگذار.'
    ].join('\n');

    let lastErr = null;
    for (const modelId of GEMINI_DOC_MODELS) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(key)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: prompt },
              { inlineData: { mimeType: mimeType || 'image/jpeg', data: base64Data } }
            ]
          }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json' }
        })
      });
      if (!res.ok) {
        lastErr = new Error(`خطای Gemini Vision (${res.status})`);
        if (res.status === 404) continue;
        throw lastErr;
      }
      const data = await res.json();
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
      const parsed = safeJsonParse(raw);
      return {
        docType: parsed.docType === 'check' ? 'check' : 'receipt',
        amount: Math.abs(parseAmountSafe(parsed.amount)),
        date: toLatinDigits(parsed.date || '').trim(),
        dueDate: toLatinDigits(parsed.dueDate || '').trim(),
        trackingId: toLatinDigits(parsed.trackingId || '').trim(),
        checkNumber: toLatinDigits(parsed.checkNumber || '').trim(),
        sayadiId: toLatinDigits(parsed.sayadiId || '').replace(/\D/g, '').slice(0, 16),
        partyName: String(parsed.partyName || '').trim(),
        bankName: String(parsed.bankName || '').trim(),
        _model: modelId
      };
    }
    throw lastErr || new Error('خطا در اسکن تصویر/PDF');
  }

  function buildAttachmentNote(scan) {
    if (!scan) return '';
    if (scan.docType === 'check') {
      const parts = ['چک صیادی'];
      if (scan.checkNumber) parts.push(`شماره چک: ${scan.checkNumber}`);
      if (scan.sayadiId) parts.push(`صیادی: ${scan.sayadiId}`);
      if (scan.dueDate) parts.push(`سررسید: ${scan.dueDate}`);
      if (scan.bankName) parts.push(`بانک: ${scan.bankName}`);
      return parts.join(' | ');
    }
    const parts = ['فیش واریزی'];
    if (scan.trackingId) parts.push(`پیگیری: ${scan.trackingId}`);
    if (scan.bankName) parts.push(`بانک: ${scan.bankName}`);
    if (scan.date) parts.push(`تاریخ فیش: ${scan.date}`);
    return parts.join(' | ');
  }

  function createCheckMaturityReminder(scan, customerName = '') {
    if (!scan || scan.docType !== 'check' || !scan.dueDate) return null;
    const text = `موعد وصول چک ${customerName || scan.partyName || 'مشتری'}${scan.amount ? ` (${formatFaNum(scan.amount)} تومان)` : ''}${scan.checkNumber ? ` - شماره ${scan.checkNumber}` : ''}`;
    const reminder = {
      id: `chk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: text,
      dueDate: scan.dueDate,
      sayadiId: scan.sayadiId || '',
      type: 'check_maturity',
      done: false,
      createdAt: new Date().toISOString()
    };
    try {
      const raw = localStorage.getItem(REMINDERS_KEY);
      const list = raw ? JSON.parse(raw) : [];
      const arr = Array.isArray(list) ? list : [];
      arr.push(reminder);
      localStorage.setItem(REMINDERS_KEY, JSON.stringify(arr));
    } catch (e) {}
    return reminder;
  }

  window.AbanPdfTools = {
    loadPdfJsIfNeeded,
    extractTextFromPdfFile,
    parseBluBankText,
    extractBluBankWithGemini,
    matchBluBankEntriesToCustomers,
    detectDuplicateEntries,
    stripCustomerCodeFromName,
    normalizeInvoiceForRender,
    buildInvoicePrintHtml,
    exportInvoicePdf,
    renderInvoiceToPngBlob,
    shareInvoiceFile,
    compressImageDataUrl,
    scanReceiptOrCheckWithGemini,
    buildAttachmentNote,
    createCheckMaturityReminder
  };
})();
