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

  // =====================================================================
  // 2. BEAUTIFUL VECTOR PERSIAN PDF INVOICE GENERATOR
  // =====================================================================
  function buildInvoicePrintHtml(invoice = {}) {
    const title = invoice.isProforma ? 'پیش‌فاکتور فروش' : 'فاکتور فروش رسمی';
    const invNo = escapeHtml(invoice.invoiceNo || '—');
    const date = escapeHtml(invoice.date || '—');
    const customerName = escapeHtml(invoice.customerName || 'مشتری محترم');
    const note = escapeHtml(invoice.note || '');
    const lines = Array.isArray(invoice.lines) ? invoice.lines : [];
    const totalAmount = parseAmountSafe(invoice.totalAmount);
    const prevBalance = parseAmountSafe(invoice.previousBalance);
    const newBalance = Number.isFinite(Number(invoice.newBalance))
      ? parseAmountSafe(invoice.newBalance)
      : prevBalance + (invoice.isProforma ? 0 : totalAmount);

    const rowsHtml = lines.map((ln, idx) => {
      const name = escapeHtml(ln.name || ln.itemName || 'کالا');
      const qty = Number(ln.qty || 1);
      const holes = Number(ln.holes || 0);
      const unitLabel = escapeHtml(ln.unit || 'عدد');
      const unitPrice = parseAmountSafe(ln.unitPrice);
      const lineTotal = parseAmountSafe(ln.lineTotal || (holes > 0 ? qty * holes * unitPrice : qty * unitPrice));
      const qtyCell = holes > 0
        ? `${formatFaNum(qty)} ${unitLabel} × ${formatFaNum(holes)} حفره`
        : `${formatFaNum(qty)} ${unitLabel}`;
      return `
        <tr>
          <td style="text-align:center;">${formatFaNum(idx + 1)}</td>
          <td>${name}</td>
          <td style="text-align:center;">${qtyCell}</td>
          <td style="text-align:left;">${formatFaNum(unitPrice)}</td>
          <td style="text-align:left;font-weight:700;">${formatFaNum(lineTotal)}</td>
        </tr>`;
    }).join('');

    return `
      <div class="aban-vector-invoice" dir="rtl" style="font-family:'Vazirmatn',Tahoma,sans-serif;color:#0f172a;background:#fff;padding:24px;max-width:794px;margin:0 auto;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0d9488;padding-bottom:14px;margin-bottom:16px;">
          <div>
            <h1 style="margin:0;font-size:22px;color:#0f766e;">آبان کلکتور</h1>
            <div style="font-size:12px;color:#475569;margin-top:4px;">تولید و فروش تخصصی کلکتور و تجهیزات برنجی تأسیسات</div>
          </div>
          <div style="text-align:left;font-size:13px;line-height:1.9;">
            <div style="font-weight:800;font-size:15px;color:#0f172a;">${title}</div>
            <div>شماره: <strong>${invNo}</strong></div>
            <div>تاریخ: <strong>${date}</strong></div>
          </div>
        </div>

        <div style="background:#f1f5f9;border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:13px;">
          <strong>طرف حساب / مشتری:</strong> ${customerName}
        </div>

        <table style="width:100%;border-collapse:collapse;font-size:12.5px;margin-bottom:16px;">
          <thead>
            <tr style="background:#0f766e;color:#fff;">
              <th style="padding:8px;border:1px solid #0f766e;width:44px;">ردیف</th>
              <th style="padding:8px;border:1px solid #0f766e;text-align:right;">شرح کالا</th>
              <th style="padding:8px;border:1px solid #0f766e;width:140px;">تعداد / حفره</th>
              <th style="padding:8px;border:1px solid #0f766e;text-align:left;width:120px;">فی واحد (تومان)</th>
              <th style="padding:8px;border:1px solid #0f766e;text-align:left;width:130px;">جمع کل (تومان)</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml || '<tr><td colspan="5" style="text-align:center;padding:14px;border:1px solid #cbd5e1;">ردیفی ثبت نشده است</td></tr>'}
          </tbody>
        </table>

        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-top:12px;">
          <div style="flex:1;font-size:12px;color:#475569;line-height:1.7;">
            ${note ? `<div><strong>توضیحات / پرداخت:</strong> ${note}</div>` : ''}
          </div>
          <div style="min-width:260px;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;font-size:13px;">
            <div style="display:flex;justify-content:space-between;padding:8px 12px;background:#f0fdfa;font-weight:800;color:#0f766e;">
              <span>جمع این فاکتور:</span><span>${formatFaNum(totalAmount)} تومان</span>
            </div>
            <div style="display:flex;justify-content:space-between;padding:7px 12px;border-top:1px solid #e2e8f0;">
              <span>مانده قبلی:</span><span>${formatFaNum(prevBalance)} تومان</span>
            </div>
            <div style="display:flex;justify-content:space-between;padding:8px 12px;border-top:1px solid #e2e8f0;font-weight:800;">
              <span>مانده جدید:</span><span>${formatFaNum(newBalance)} تومان</span>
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
    buildInvoicePrintHtml,
    exportInvoicePdf,
    compressImageDataUrl,
    scanReceiptOrCheckWithGemini,
    buildAttachmentNote,
    createCheckMaturityReminder
  };
})();
