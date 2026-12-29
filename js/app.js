/**
 * آبان کلکتور — منطق اصلی رابط کاربری، سینک گوگل شیت، صدور فاکتور و مدیریت مشتریان/کالاها (v17.0)
 */
(function () {
  'use strict';

  const THEME_STORAGE_KEY = 'aban_theme_mode';

  const state = {
    mode: 'live',
    activeView: 'dashboard',
    showAllRecentInvoices: false,
    dashboardSearch: '',
    customerSearch: '',
    customerFilter: 'all',
    activeCustomerCode: '',
    customers: [],
    items: [],
    transactions: [],
    invoice: {
      invoiceNumber: '1105',
      selectedCustomerCode: '',
      lines: [],
      note: ''
    },
    vps: {
      productCode: '',
      productName: '',
      variantId: '',
      holeCount: 10,
      qty: 1,
      rateOverride: 0,
      discountPercent: 0
    },
    openCatalogVariantProduct: '',
    openCatalogAddFormProduct: '',
    pendingModalInvoice: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // =========================================================================
  // BESPOKE LINE-ART FITTING ICONS FOR THE 6 OFFICIAL PRODUCTS
  // =========================================================================
  function getProductSvgIcon(productName) {
    const n = String(productName || '').trim();
    if (n === 'کلکتور') {
      return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="9" width="18" height="6" rx="1.5"></rect>
        <line x1="7" y1="9" x2="7" y2="5"></line>
        <line x1="12" y1="9" x2="12" y2="5"></line>
        <line x1="17" y1="9" x2="17" y2="5"></line>
        <line x1="5.5" y1="5" x2="8.5" y2="5"></line>
        <line x1="10.5" y1="5" x2="13.5" y2="5"></line>
        <line x1="15.5" y1="5" x2="18.5" y2="5"></line>
        <line x1="7" y1="15" x2="7" y2="19"></line>
        <line x1="12" y1="15" x2="12" y2="19"></line>
        <line x1="17" y1="15" x2="17" y2="19"></line>
      </svg>`;
    }
    if (n === 'بالاتنه') {
      return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9 4h6"></path>
        <path d="M12 4v5"></path>
        <rect x="9" y="9" width="6" height="5" rx="1"></rect>
        <path d="M5 14h14v5H5z"></path>
      </svg>`;
    }
    if (n === 'مغزی') {
      return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="12 4 18 7.5 18 16.5 12 20 6 16.5 6 7.5 12 4"></polygon>
        <circle cx="12" cy="12" r="3"></circle>
      </svg>`;
    }
    if (n === 'دنباله') {
      return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
        <path d="M7 7h10v4H7z"></path>
        <path d="M9 11v8h6v-8"></path>
        <line x1="9" y1="14" x2="15" y2="14"></line>
        <line x1="9" y1="16.5" x2="15" y2="16.5"></line>
      </svg>`;
    }
    if (n === 'تبدیل') {
      return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
        <path d="M8 5h8v4l3 3v7H5v-7l3-3V5z"></path>
        <line x1="8" y1="9" x2="16" y2="9"></line>
        <line x1="5" y1="12" x2="19" y2="12"></line>
      </svg>`;
    }
    if (n === 'درپوش کلکتور') {
      return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="12 3 20 7.5 20 16.5 12 21 4 16.5 4 7.5 12 3"></polygon>
        <polyline points="4 7.5 12 12 20 7.5"></polyline>
        <line x1="12" y1="12" x2="12" y2="21"></line>
      </svg>`;
    }
    // Generic clean brass fitting / box icon for user-added custom products
    return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
      <polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline>
      <line x1="12" y1="22.08" x2="12" y2="12"></line>
    </svg>`;
  }

  // =========================================================================
  // THEME & TOAST HELPERS
  // =========================================================================
  function getSavedTheme() {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch (e) {
      return 'light';
    }
  }

  function applyTheme(theme) {
    const isDark = theme === 'dark';
    if (isDark) {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    } catch (e) {}

    const moon = document.querySelector('#btn-toggle-theme .icon-moon');
    const sun = document.querySelector('#btn-toggle-theme .icon-sun');
    if (moon && sun) {
      moon.classList.toggle('hidden', isDark);
      sun.classList.toggle('hidden', !isDark);
    }
    const toggle = $('setting-dark-mode-toggle');
    if (toggle) toggle.checked = isDark;
  }

  function showToast(message, type = 'info') {
    const host = $('toast-container');
    if (!host || !message) return;
    const div = document.createElement('div');
    div.className = `toast toast-${type}`;
    div.textContent = message;
    host.appendChild(div);
    setTimeout(() => {
      div.remove();
    }, 2800);
  }

  // =========================================================================
  // VIEW NAVIGATION & SECTION ACCENT
  // =========================================================================
  function switchView(viewName) {
    const allowed = ['dashboard', 'invoice', 'customers', 'catalog'];
    const next = allowed.includes(viewName) ? viewName : 'dashboard';
    state.activeView = next;
    document.body.setAttribute('data-section', next);

    document.querySelectorAll('.view-page').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${next}`);
    });
    document.querySelectorAll('.nav-slot[data-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view') === next);
    });
    const viewsHost = $('views-container');
    if (viewsHost) viewsHost.scrollTop = 0;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function openModal(id) {
    $(id)?.classList.remove('hidden');
  }

  function closeModal(id) {
    $(id)?.classList.add('hidden');
    if (id === 'pdf-preview-modal') {
      state.pendingModalInvoice = null;
    }
  }

  // =========================================================================
  // DATA SYNC & INVOICE NUMBERING
  // =========================================================================
  function updateConnectionUI(mode) {
    state.mode = mode === 'demo' ? 'demo' : 'live';
    const dot = $('conn-status-dot');
    const lbl = $('conn-status-label');
    const sDot = $('settings-sync-dot');
    const sTxt = $('settings-sync-text');

    if (state.mode === 'live') {
      dot?.classList.remove('demo', 'syncing');
      sDot?.classList.remove('demo');
      if (lbl) lbl.textContent = 'سینک‌شده';
      if (sTxt) sTxt.textContent = 'متصل · آخرین سینک: همین الان';
    } else {
      dot?.classList.add('demo');
      dot?.classList.remove('syncing');
      sDot?.classList.add('demo');
      if (lbl) lbl.textContent = 'حالت نمایشی';
      if (sTxt) sTxt.textContent = 'حالت نمایشی محلی · آماده اتصال به شیت';
    }
  }

  function computeNextInvoiceNumber() {
    let maxNo = 1020;
    for (const tx of state.transactions) {
      if (!AbanData.isInvoiceTransaction(tx)) continue;
      const desc = AbanData.toEnglishDigits(String(tx['توضیحات / شماره پیگیری'] || ''));
      const m = desc.match(/(?:#|فاکتور\s*#?)(\d{3,6})/);
      if (m) {
        maxNo = Math.max(maxNo, Number(m[1]));
      }
    }
    state.invoice.invoiceNumber = String(maxNo + 1);
    const lbl = $('invoice-number-label');
    if (lbl) lbl.textContent = AbanData.toPersianDigits(state.invoice.invoiceNumber);
  }

  async function loadAllData(showNotif = false) {
    $('conn-status-dot')?.classList.add('syncing');
    if ($('conn-status-label')) $('conn-status-label').textContent = 'در حال سینک...';

    try {
      const res = await AbanAPI.getAll();
      state.customers = Array.isArray(res.customers) ? res.customers : [];
      state.items = AbanData.getOfficialCatalogItems(res.items || []);
      state.transactions = (res.transactions || [])
        .map((t, i) => ({
          ...t,
          _rowIndex: typeof t._rowIndex === 'number' ? t._rowIndex : i
        }))
        .filter((t, i) => {
          if (!AbanData.isInvoiceTransaction(t)) return true;
          const code = AbanData.extractInvoiceCode(t, i).replace(/^#|^INV-/i, '');
          return !AbanData.isInvoiceDeleted(code);
        });

      updateConnectionUI(res.mode);
      computeNextInvoiceNumber();

      // Ensure at least 1 default item in invoice builder on first boot if empty
      if (state.invoice.lines.length === 0 && state.items.length > 0) {
        state.invoice.lines.push({
          itemCode: state.items[0]['کد کالا'],
          itemName: state.items[0]['نام کالا / خدمات'],
          unit: 'عدد',
          unitPrice: AbanData.parseAmount(state.items[0]['قیمت واحد (تومان)']),
          qty: 1
        });
      }

      renderAllViews();

      if (showNotif) {
        showToast(
          res.mode === 'live' ? 'همگام‌سازی با گوگل شیت انجام شد' : 'حالت نمایشی فعال است',
          res.mode === 'live' ? 'success' : 'info'
        );
      }
    } catch (err) {
      updateConnectionUI('demo');
      if (showNotif) showToast('خطا در ارتباط با شیت', 'error');
    }
  }

  // =========================================================================
  // VIEW 1: DASHBOARD RENDERER
  // =========================================================================
  function getInvoiceBadgeStatus(tx) {
    const codeRaw = AbanData.extractInvoiceCode(tx, tx._rowIndex || 0).replace(/^#|^INV-/i, '');
    if (AbanData.isInvoiceMarkedSettled(codeRaw)) {
      return { cls: 'paid', text: 'پرداخت شده' };
    }
    const settledInSheet = state.transactions.some((other) => {
      const t = String(other['نوع تراکنش'] || '');
      const d = AbanData.toEnglishDigits(String(other['توضیحات / شماره پیگیری'] || ''));
      return t.includes('دریافت') && codeRaw && d.includes(`#${codeRaw}`);
    });
    if (settledInSheet) {
      return { cls: 'paid', text: 'پرداخت شده' };
    }

    const custName = String(tx['نام مشتری'] || '').trim();
    const cust = state.customers.find((c) => c['نام مشتری'] === custName);
    const custDebt = cust ? AbanData.parseAmount(cust['مانده بدهی فعلی (تومان)']) : AbanData.parseAmount(tx['مانده جدید']);
    const deliv = AbanData.parseDeliveryStatus(tx);

    if (custDebt <= 0) {
      return { cls: 'paid', text: 'پرداخت شده' };
    }
    if (!deliv.delivered && String(tx['توضیحات / شماره پیگیری'] || '').includes('انتظار')) {
      return { cls: 'pending', text: 'در انتظار' };
    }
    if (custDebt > 0) {
      return { cls: 'warn', text: 'بدهکار' };
    }
    return { cls: 'pending', text: 'در انتظار' };
  }

  function renderDashboard() {
    const today = AbanData.getTodayJalali();
    const currentMonthPrefix = today.slice(0, 7); // YYYY/MM
    const invoiceTxs = state.transactions.filter((t) => AbanData.isInvoiceTransaction(t));

    // Today's sales (or latest active date in demo mode if today has 0)
    let targetDate = today;
    let todayInvoices = invoiceTxs.filter((t) => AbanData.formatShortJalaliDate(t['تاریخ'] || '', false) === today);
    if (todayInvoices.length === 0 && state.mode === 'demo' && invoiceTxs.length > 0) {
      targetDate = AbanData.formatShortJalaliDate(invoiceTxs[invoiceTxs.length - 1]['تاریخ'] || today, false);
      todayInvoices = invoiceTxs.filter((t) => AbanData.formatShortJalaliDate(t['تاریخ'] || '', false) === targetDate);
    }
    const todaySales = todayInvoices.reduce((s, t) => s + AbanData.parseAmount(t['مبلغ (تومان)']), 0);

    // Debtors total & count
    const debtors = state.customers.filter((c) => AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']) > 0);
    const totalDebt = debtors.reduce((s, c) => s + AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']), 0);

    // Monthly invoice count
    let monthInvoices = invoiceTxs.filter((t) => AbanData.formatShortJalaliDate(t['تاریخ'] || '', false).startsWith(currentMonthPrefix));
    if (monthInvoices.length === 0 && state.mode === 'demo') {
      monthInvoices = invoiceTxs;
    }

    if ($('kpi-today-sales')) $('kpi-today-sales').textContent = AbanData.formatNumber(todaySales);
    if ($('kpi-today-sales-sub')) $('kpi-today-sales-sub').textContent = `${AbanData.toPersianDigits(todayInvoices.length)} فاکتور صادر شده`;
    if ($('kpi-debtors-total')) $('kpi-debtors-total').textContent = AbanData.formatNumber(totalDebt);
    if ($('kpi-debtors-count')) $('kpi-debtors-count').textContent = `${AbanData.toPersianDigits(debtors.length)} مشتری بدهکار`;
    if ($('kpi-invoices-count')) $('kpi-invoices-count').textContent = AbanData.toPersianDigits(monthInvoices.length);

    // Recent Invoices List
    const listEl = $('recent-invoices-list');
    if (!listEl) return;

    const q = window.AbanInvoiceMiddleware
      ? AbanInvoiceMiddleware.normalizeFa(state.dashboardSearch)
      : state.dashboardSearch.trim().toLowerCase();

    let filtered = [...invoiceTxs].reverse();
    if (q) {
      filtered = filtered.filter((tx, idx) => {
        const code = AbanData.extractInvoiceCode(tx, idx);
        const hay = `${code} ${tx['نام مشتری'] || ''} ${tx['توضیحات / شماره پیگیری'] || ''} ${tx['تاریخ'] || ''}`;
        const normHay = window.AbanInvoiceMiddleware ? AbanInvoiceMiddleware.normalizeFa(hay) : hay.toLowerCase();
        return normHay.includes(q);
      });
    }

    const limit = state.showAllRecentInvoices ? 50 : 7;
    const shown = filtered.slice(0, limit);
    const toggleBtn = $('btn-show-all-invoices');
    if (toggleBtn) {
      toggleBtn.textContent = state.showAllRecentInvoices ? 'نمایش کمتر' : 'مشاهده همه';
    }

    if (shown.length === 0) {
      listEl.innerHTML = `<div class="empty-state-box">فاکتوری مطابق جستجو یافت نشد.</div>`;
      return;
    }

    listEl.innerHTML = shown
      .map((tx) => {
        const codeRaw = AbanData.extractInvoiceCode(tx, tx._rowIndex || 0).replace(/^#|^INV-/i, '');
        const codeFa = AbanData.toPersianDigits(codeRaw);
        const badge = getInvoiceBadgeStatus(tx);
        const amt = AbanData.formatToman(tx['مبلغ (تومان)']);
        const dateFa = AbanData.formatShortJalaliDate(tx['تاریخ'] || '', true);
        return `
          <div class="list-row-item" data-open-tx-pdf="${tx._rowIndex}">
            <div class="row-right">
              <div class="inv-recent-meta">
                <span class="inv-recent-code">فاکتور ${escapeHtml(codeFa)}</span>
                <span class="status-pill ${badge.cls}">${badge.text}</span>
              </div>
              <div class="row-primary-title">${escapeHtml(tx['نام مشتری'] || 'مشتری')}</div>
            </div>
            <div class="row-left">
              <span class="amount-val">${amt}</span>
              <span class="row-date">${escapeHtml(dateFa)}</span>
            </div>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-open-tx-pdf]').forEach((row) => {
      row.addEventListener('click', () => {
        const idx = Number(row.getAttribute('data-open-tx-pdf'));
        const tx = state.transactions.find((t) => t._rowIndex === idx) || state.transactions[idx];
        if (tx) openHistoricalInvoicePdfModal(tx);
      });
    });
  }

  function reconstructStructuredLinesFromTx(tx) {
    const codeRaw = AbanData.extractInvoiceCode(tx, tx._rowIndex || 0).replace(/^#|^INV-/i, '');
    const totalTx = AbanData.parseAmount(tx['مبلغ (تومان)']);

    // 1. Prefer immutable itemsSnapshot attached directly to the transaction (from state or Google Sheet JSON)
    if (Array.isArray(tx.itemsSnapshot) && tx.itemsSnapshot.length > 0) {
      return tx.itemsSnapshot.map((l) => ({ ...l }));
    }

    // 2. Prefer exact saved snapshot from localStorage — NEVER re-price or rename from base catalog!
    const snap = AbanData.getInvoiceSnapshot(codeRaw);
    if (snap && Array.isArray(snap.lines) && snap.lines.length > 0) {
      return snap.lines.map((l) => ({ ...l }));
    }

    // 2. Parse structured description from Google Sheets WITHOUT wiping size/hole details
    const desc = AbanData.toEnglishDigits(String(tx['توضیحات / شماره پیگیری'] || ''));
    const clean = desc.replace(/\s*\[تحویل داده شد[^\]]*\]/g, '').replace(/^فاکتور\s*#?[A-Za-z0-9-]+\s*\|\s*/, '');
    const parts = clean.split(/\s*\+\s*/).map((p) => p.split('|')[0].trim()).filter(Boolean);
    const lines = [];

    for (const seg of parts) {
      // Supports: "کلکتور ۱ اینچ · ۱۰ حفره (۱۰ عدد × ۴,۳۴۰,۰۰۰ - تخفیف ۱۵%)" or "کلکتور (۱۰ عدد)"
      const m = seg.match(/^(.+?)\s*\((\d+)\s*(?:عدد|حفره|شاخه)?([^)]*)\)/);
      if (m) {
        const fullItemName = m[1].trim();
        const qty = Math.max(1, Number(m[2]) || 1);
        const extraMeta = String(m[3] || '');

        let unitPrice = 0;
        let discountPercent = 0;

        const priceMatch = extraMeta.match(/(?:×|x|فی)\s*([0-9,٬]+)/i);
        if (priceMatch) {
          unitPrice = AbanData.parseAmount(priceMatch[1]);
        }
        const discMatch = extraMeta.match(/(\d+(?:\.\d+)?)\s*[%٪]/);
        if (discMatch) {
          discountPercent = Math.min(100, Math.max(0, Number(discMatch[1]) || 0));
        }

        // If unitPrice not in description, derive from variant & hole count if present in fullItemName
        if (unitPrice <= 0) {
          const isCol = AbanData.isCollectorProduct(fullItemName);
          const holeM = isCol ? AbanData.toEnglishDigits(fullItemName).match(/(\d+)\s*حفره/) : null;
          const holes = holeM ? Number(holeM[1]) : 0;
          const cat = window.AbanInvoiceMiddleware
            ? AbanInvoiceMiddleware.matchCatalogItem(fullItemName, state.items).best
            : state.items.find((i) => fullItemName.includes(i['نام کالا / خدمات']));
          const baseName = cat ? cat['نام کالا / خدمات'] : fullItemName;
          const variants = AbanData.getVariantsForProduct(baseName);
          const normTitle = window.AbanInvoiceMiddleware ? AbanInvoiceMiddleware.normalizeFa(fullItemName) : fullItemName;
          const matchedVar = variants.find((v) => {
            const nv = window.AbanInvoiceMiddleware ? AbanInvoiceMiddleware.normalizeFa(v.label) : v.label;
            return nv && normTitle.includes(nv);
          });

          if (isCol && holes > 0) {
            const perHole = matchedVar
              ? AbanData.parseAmount(matchedVar.price)
              : (variants[0] ? AbanData.parseAmount(variants[0].price) : AbanData.parseAmount(cat?.['قیمت واحد (تومان)']));
            unitPrice = perHole * holes;
          } else if (matchedVar) {
            unitPrice = AbanData.parseAmount(matchedVar.price);
          } else if (cat) {
            unitPrice = AbanData.parseAmount(cat['قیمت واحد (تومان)']);
          }
        }

        const gross = qty * unitPrice;
        const discAmt = discountPercent > 0 ? Math.round((gross * discountPercent) / 100) : 0;
        lines.push({
          name: fullItemName,
          qty,
          unit: 'عدد',
          unitPrice,
          grossTotal: gross,
          discountPercent,
          discountAmount: discAmt,
          lineTotal: Math.max(0, gross - discAmt)
        });
      }
    }

    if (lines.length === 0) {
      return [{
        name: 'اقلام اتصالات و کلکتور برنجی',
        qty: 1,
        unit: 'عدد',
        unitPrice: totalTx,
        grossTotal: totalTx,
        discountPercent: 0,
        discountAmount: 0,
        lineTotal: totalTx
      }];
    }

    // 3. Exact Reconciliation Guarantee: sum(lineTotal) MUST ALWAYS equal totalTx!
    const currentSum = lines.reduce((s, l) => s + l.lineTotal, 0);
    if (totalTx > 0 && currentSum !== totalTx) {
      if (lines.length === 1) {
        lines[0].lineTotal = totalTx;
        lines[0].grossTotal = totalTx;
        lines[0].unitPrice = Math.round(totalTx / lines[0].qty);
      } else {
        const totalQtyAll = lines.reduce((s, l) => s + l.qty, 0);
        const weightSum = currentSum > 0 ? currentSum : totalQtyAll;
        let allocated = 0;
        lines.forEach((l, idx) => {
          const isLast = idx === lines.length - 1;
          const share = currentSum > 0 ? l.lineTotal / weightSum : l.qty / weightSum;
          const targetTotal = isLast ? Math.max(0, totalTx - allocated) : Math.round(totalTx * share);
          allocated += targetTotal;
          l.lineTotal = targetTotal;
          l.grossTotal = targetTotal;
          l.discountPercent = 0;
          l.discountAmount = 0;
          l.unitPrice = l.qty > 0 ? Math.round(targetTotal / l.qty) : targetTotal;
        });
      }
    }
    return lines;
  }

  function openHistoricalInvoicePdfModal(tx) {
    const codeRaw = AbanData.extractInvoiceCode(tx, tx._rowIndex || 0).replace(/^#|^INV-/i, '');
    const badge = getInvoiceBadgeStatus(tx);
    const cust = state.customers.find((c) => c['نام مشتری'] === tx['نام مشتری']);
    const invoicePayload = {
      invoiceNo: codeRaw,
      date: AbanData.formatShortJalaliDate(tx['تاریخ'] || AbanData.getTodayJalali(), false),
      customerCode: cust ? cust['کد مشتری'] : '',
      customerName: tx['نام مشتری'] || 'مشتری گرامی',
      lines: reconstructStructuredLinesFromTx(tx),
      totalAmount: AbanData.parseAmount(tx['مبلغ (تومان)']),
      alreadyRecorded: true,
      fromDashboard: true,
      isDebtor: badge.cls === 'warn' || badge.cls === 'debtor',
      statusText: badge.text,
      txRowIndex: tx._rowIndex,
      rawDescription: tx['توضیحات / شماره پیگیری'] || ''
    };
    openOfficialPdfModal(invoicePayload);
  }

  // =========================================================================
  // VIEW 2: INVOICE BUILDER RENDERER
  // =========================================================================
  function getSelectedInvoiceCustomer() {
    if (!state.invoice.selectedCustomerCode) return null;
    return state.customers.find((c) => c['کد مشتری'] === state.invoice.selectedCustomerCode) || null;
  }

  function selectInvoiceCustomer(code) {
    state.invoice.selectedCustomerCode = code || '';
    const dropdown = $('invoice-customer-dropdown');
    dropdown?.classList.add('hidden');
    if ($('invoice-customer-search')) $('invoice-customer-search').value = '';
    renderInvoiceBuilder();
  }

  function renderCustomerDropdown(queryText = '') {
    const dropdown = $('invoice-customer-dropdown');
    if (!dropdown) return;
    const raw = String(queryText || '').trim();
    let list = state.customers;

    if (raw && window.AbanInvoiceMiddleware) {
      const m = AbanInvoiceMiddleware.matchCustomers(raw, state.customers);
      if (m.candidates && m.candidates.length > 0) {
        list = m.candidates.map((c) => c.customer);
      } else {
        const qNorm = AbanInvoiceMiddleware.normalizeFa(raw);
        list = state.customers.filter((c) =>
          AbanInvoiceMiddleware.normalizeFa(`${c['نام مشتری']} ${c['کد مشتری']}`).includes(qNorm)
        );
      }
    }

    if (list.length === 0) {
      dropdown.innerHTML = `<div class="combobox-option"><span>مشتری یافت نشد — با «+ مشتری جدید» اضافه کنید</span></div>`;
      dropdown.classList.remove('hidden');
      return;
    }

    dropdown.innerHTML = list
      .slice(0, 12)
      .map(
        (c) => `
        <div class="combobox-option" data-pick-cust="${escapeHtml(c['کد مشتری'])}">
          <strong>${escapeHtml(c['نام مشتری'])}</strong>
          <span class="muted-code">${escapeHtml(c['کد مشتری'])}</span>
        </div>`
      )
      .join('');

    dropdown.classList.remove('hidden');
    dropdown.querySelectorAll('[data-pick-cust]').forEach((el) => {
      el.addEventListener('click', () => {
        selectInvoiceCustomer(el.getAttribute('data-pick-cust'));
      });
    });
  }

  function computeLineFinancials(ln) {
    const qty = Math.max(1, Number(ln.qty) || 1);
    const unitPrice = Math.max(0, AbanData.parseAmount(ln.unitPrice));
    const grossTotal = qty * unitPrice;
    const discountPercent = Math.min(100, Math.max(0, Number(ln.discountPercent) || 0));
    const discountAmount = discountPercent > 0 ? Math.round((grossTotal * discountPercent) / 100) : 0;
    const lineTotal = Math.max(0, grossTotal - discountAmount);
    return { qty, unitPrice, grossTotal, discountPercent, discountAmount, lineTotal };
  }

  function parseDecimalPercent(raw) {
    const cleaned = AbanData.toEnglishDigits(String(raw ?? ''))
      .replace(/[٫،]/g, '.')
      .replace(/[^0-9.]/g, '');
    const num = parseFloat(cleaned);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.min(100, num);
  }

  function addLineToInvoice({
    itemCode,
    baseName,
    variantLabel = '',
    holeCount = 0,
    ratePerHole = 0,
    unitPrice,
    qty = 1,
    discountPercent = 0
  }) {
    const addQty = Math.max(1, Number(qty) || 1);
    const discPct = Math.min(100, Math.max(0, Number(discountPercent) || 0));
    const cleanUnit = Math.max(0, AbanData.parseAmount(unitPrice));
    const displayName = AbanData.formatItemDisplayName(baseName, variantLabel, holeCount);
    const existing = state.invoice.lines.find(
      (l) => l.itemName === displayName && l.unitPrice === cleanUnit && (Number(l.discountPercent) || 0) === discPct
    );
    if (existing) {
      existing.qty += addQty;
    } else {
      state.invoice.lines.push({
        itemCode: itemCode || '',
        baseName,
        itemName: displayName,
        variantLabel,
        holeCount: Number(holeCount) || 0,
        ratePerHole: Number(ratePerHole) || 0,
        unit: 'عدد',
        unitPrice: cleanUnit,
        discountPercent: discPct,
        customPrice: true,
        qty: addQty
      });
    }
  }

  function openVariantPickerSheet(productCode) {
    const item = state.items.find((i) => i['کد کالا'] === productCode);
    if (!item) return;
    const name = item['نام کالا / خدمات'];
    const basePrice = AbanData.parseAmount(item['قیمت واحد (تومان)']);
    const variants = AbanData.getVariantsForProduct(name);
    const firstVar = variants[0] || null;

    state.vps.productCode = productCode;
    state.vps.productName = name;
    state.vps.variantId = firstVar?.id || 'base';
    state.vps.holeCount = 10;
    state.vps.qty = 1;
    state.vps.rateOverride = firstVar ? AbanData.parseAmount(firstVar.price) : basePrice;
    state.vps.discountPercent = 0;

    renderVariantPickerSheet();
    openModal('variant-picker-sheet');
  }

  function computeVpsMath() {
    const item = state.items.find((i) => i['کد کالا'] === state.vps.productCode);
    const name = item ? item['نام کالا / خدمات'] : state.vps.productName;
    const isCollector = AbanData.isCollectorProduct(name);
    const holes = isCollector ? Math.max(1, Number(state.vps.holeCount) || 10) : 0;
    const qty = Math.max(1, Number(state.vps.qty) || 1);
    const rate = Math.max(0, AbanData.parseAmount(state.vps.rateOverride));
    const unitPrice = isCollector ? rate * holes : rate;
    const grossTotal = unitPrice * qty;
    const discountPercent = Math.min(100, Math.max(0, Number(state.vps.discountPercent) || 0));
    const discountAmount = discountPercent > 0 ? Math.round((grossTotal * discountPercent) / 100) : 0;
    const finalTotal = Math.max(0, grossTotal - discountAmount);
    return { item, name, isCollector, holes, qty, rate, unitPrice, grossTotal, discountPercent, discountAmount, finalTotal };
  }

  function syncVpsLiveDisplays() {
    const m = computeVpsMath();
    if ($('vps-live-unit-val')) {
      $('vps-live-unit-val').textContent = `قیمت هر عدد کلکتور: ${AbanData.formatToman(m.unitPrice)}`;
    }
    if ($('vps-holes-rate-sub')) {
      $('vps-holes-rate-sub').textContent = `نرخ هر حفره: ${AbanData.formatToman(m.rate)}`;
    }
    if ($('vps-qty-unit-sub')) {
      $('vps-qty-unit-sub').textContent = `قیمت واحد: ${AbanData.formatToman(m.unitPrice)}`;
    }
    if ($('vps-discount-amount-hint')) {
      $('vps-discount-amount-hint').textContent = m.discountAmount > 0
        ? `مبلغ تخفیف: ${AbanData.formatToman(m.discountAmount)}`
        : 'بدون تخفیف (۰ تومان)';
    }
    if ($('vps-summary-label')) {
      $('vps-summary-label').textContent = `جمع ردیف (${AbanData.toPersianDigits(m.qty)} عدد):`;
    }
    const beforeEl = $('vps-summary-before');
    if (beforeEl) {
      if (m.discountAmount > 0) {
        beforeEl.textContent = AbanData.formatNumber(m.grossTotal);
        beforeEl.classList.remove('hidden');
      } else {
        beforeEl.classList.add('hidden');
      }
    }
    if ($('vps-summary-total')) {
      $('vps-summary-total').textContent = AbanData.formatToman(m.finalTotal);
    }
    // Sync active state of discount quick-preset pills
    document.querySelectorAll('[data-vps-disc-preset]').forEach((btn) => {
      const p = Number(btn.getAttribute('data-vps-disc-preset'));
      btn.classList.toggle('active', m.discountPercent === p);
    });
    document.querySelectorAll('[data-vps-hole-preset]').forEach((btn) => {
      const p = Number(btn.getAttribute('data-vps-hole-preset'));
      btn.classList.toggle('active', m.holes === p);
    });
  }

  function renderVariantPickerSheet() {
    const m = computeVpsMath();
    if (!m.item) return;
    const variants = AbanData.getVariantsForProduct(m.name);
    const activeVar = variants.find((v) => v.id === state.vps.variantId) || variants[0] || { id: 'base', label: '', price: m.rate };

    if ($('vps-product-title')) $('vps-product-title').textContent = m.name;

    const body = $('vps-body');
    if (!body) return;

    const sizeCardsHtml = variants.length > 0
      ? variants
          .map(
            (v) => `
          <button type="button" class="vps-size-card ${v.id === activeVar.id ? 'selected' : ''}" data-vps-var="${escapeHtml(v.id)}">
            <strong>${escapeHtml(v.label)}</strong>
            <span>${AbanData.formatToman(v.price)}${m.isCollector ? ' / هر حفره' : ''}</span>
          </button>`
          )
          .join('')
      : `<div class="catalog-variants-hint">زیرمجموعه‌ای ثبت نشده؛ از نرخ قابل ویرایش زیر استفاده می‌شود.</div>`;

    const collectorHolesHtml = m.isCollector
      ? `
        <div>
          <span class="vps-section-label">تعداد حفره کلکتور</span>
          <div class="vps-stepper-row">
            <div class="vps-stepper-label">
              <strong>تعداد حفره</strong>
              <span id="vps-holes-rate-sub">نرخ هر حفره: ${AbanData.formatToman(m.rate)}</span>
            </div>
            <div class="qty-stepper">
              <button type="button" class="qty-stepper-btn" id="vps-hole-inc" aria-label="افزایش حفره">+</button>
              <div class="qty-stepper-input-wrap">
                <input type="text" inputmode="numeric" id="vps-hole-input" class="qty-stepper-input" value="${m.holes}" aria-label="تعداد حفره" />
                <span class="qty-stepper-unit">حفره</span>
              </div>
              <button type="button" class="qty-stepper-btn" id="vps-hole-dec" aria-label="کاهش حفره">−</button>
            </div>
          </div>
          <div class="hole-preset-pills" style="margin-top:8px;">
            ${[2, 4, 6, 8, 10, 12]
              .map(
                (p) => `
              <button type="button" class="hole-preset-btn ${p === m.holes ? 'active' : ''}" data-vps-hole-preset="${p}">
                ${AbanData.toPersianDigits(p)} حفره
              </button>`
              )
              .join('')}
          </div>
        </div>
      `
      : '';

    const rateCardHtml = `
      <div class="vps-rate-card">
        <span class="vps-section-label" style="margin-bottom:0;">
          ${m.isCollector ? 'نرخ هر حفره (قابل ویرایش)' : 'قیمت واحد (قابل ویرایش)'}
        </span>
        <div class="vps-rate-row">
          <div class="vps-rate-input-wrap">
            <input type="text" inputmode="numeric" id="vps-rate-input" class="vps-rate-input" value="${m.rate}" aria-label="ویرایش نرخ" />
            <span class="vps-rate-suffix">تومان</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="color:var(--text-muted);flex-shrink:0;">
              <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
            </svg>
          </div>
          ${m.isCollector ? `<span class="vps-rate-live-unit" id="vps-live-unit-val">قیمت هر عدد کلکتور: ${AbanData.formatToman(m.unitPrice)}</span>` : ''}
        </div>
      </div>
    `;

    body.innerHTML = `
      <div>
        <span class="vps-section-label">انتخاب سایز / زیرمجموعه</span>
        <div class="vps-size-grid">
          ${sizeCardsHtml}
        </div>
      </div>

      ${collectorHolesHtml}

      ${rateCardHtml}

      <div>
        <span class="vps-section-label">تعداد (واحد: عدد)</span>
        <div class="vps-stepper-row">
          <div class="vps-stepper-label">
            <strong>تعداد سفارش</strong>
            <span id="vps-qty-unit-sub">قیمت واحد: ${AbanData.formatToman(m.unitPrice)}</span>
          </div>
          <div class="qty-stepper">
            <button type="button" class="qty-stepper-btn" id="vps-qty-inc" aria-label="افزایش تعداد">+</button>
            <div class="qty-stepper-input-wrap">
              <input type="text" inputmode="numeric" id="vps-qty-input" class="qty-stepper-input" value="${m.qty}" aria-label="تعداد سفارش" />
              <span class="qty-stepper-unit">عدد</span>
            </div>
            <button type="button" class="qty-stepper-btn" id="vps-qty-dec" aria-label="کاهش تعداد">−</button>
          </div>
        </div>
      </div>

      <div class="vps-discount-card">
        <span class="vps-section-label" style="margin-bottom:0;">درصد تخفیف (اختصاصی این کالا)</span>
        <div class="vps-discount-row">
          <div class="vps-discount-presets">
            ${[5, 10, 15]
              .map(
                (p) => `
              <button type="button" class="vps-disc-pill ${m.discountPercent === p ? 'active' : ''}" data-vps-disc-preset="${p}">
                ${AbanData.toPersianDigits(p)}٪
              </button>`
              )
              .join('')}
          </div>
          <div class="vps-discount-input-wrap">
            <input type="text" inputmode="decimal" id="vps-disc-input" class="vps-discount-input" value="${m.discountPercent || 0}" aria-label="درصد تخفیف" />
            <span class="vps-rate-suffix">٪</span>
          </div>
        </div>
        <div class="vps-discount-amount-hint" id="vps-discount-amount-hint">
          ${m.discountAmount > 0 ? `مبلغ تخفیف: ${AbanData.formatToman(m.discountAmount)}` : 'بدون تخفیف (۰ تومان)'}
        </div>
      </div>
    `;

    syncVpsLiveDisplays();

    // Size selection updates rateOverride to that variant's rate
    body.querySelectorAll('[data-vps-var]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vid = btn.getAttribute('data-vps-var') || '';
        state.vps.variantId = vid;
        const picked = variants.find((v) => v.id === vid);
        if (picked) state.vps.rateOverride = AbanData.parseAmount(picked.price);
        renderVariantPickerSheet();
      });
    });

    // Hole presets & +/- & direct typing
    body.querySelectorAll('[data-vps-hole-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.vps.holeCount = Math.max(1, Number(btn.getAttribute('data-vps-hole-preset')) || 10);
        if ($('vps-hole-input')) $('vps-hole-input').value = String(state.vps.holeCount);
        syncVpsLiveDisplays();
      });
    });
    $('vps-hole-inc')?.addEventListener('click', () => {
      state.vps.holeCount = Math.min(50, (Number(state.vps.holeCount) || 10) + 1);
      if ($('vps-hole-input')) $('vps-hole-input').value = String(state.vps.holeCount);
      syncVpsLiveDisplays();
    });
    $('vps-hole-dec')?.addEventListener('click', () => {
      state.vps.holeCount = Math.max(1, (Number(state.vps.holeCount) || 10) - 1);
      if ($('vps-hole-input')) $('vps-hole-input').value = String(state.vps.holeCount);
      syncVpsLiveDisplays();
    });
    const holeInp = $('vps-hole-input');
    if (holeInp) {
      holeInp.addEventListener('focus', () => holeInp.select());
      holeInp.addEventListener('input', () => {
        const v = Math.max(1, Math.min(50, AbanData.parseAmount(holeInp.value) || 1));
        state.vps.holeCount = v;
        syncVpsLiveDisplays();
      });
    }

    // Editable rate input (live updates unit price & totals!)
    const rateInp = $('vps-rate-input');
    if (rateInp) {
      rateInp.addEventListener('focus', () => rateInp.select());
      rateInp.addEventListener('input', () => {
        state.vps.rateOverride = Math.max(0, AbanData.parseAmount(rateInp.value));
        syncVpsLiveDisplays();
      });
    }

    // Qty +/- & direct numeric input (select on focus)
    $('vps-qty-inc')?.addEventListener('click', () => {
      state.vps.qty = (Number(state.vps.qty) || 1) + 1;
      if ($('vps-qty-input')) $('vps-qty-input').value = String(state.vps.qty);
      syncVpsLiveDisplays();
    });
    $('vps-qty-dec')?.addEventListener('click', () => {
      state.vps.qty = Math.max(1, (Number(state.vps.qty) || 1) - 1);
      if ($('vps-qty-input')) $('vps-qty-input').value = String(state.vps.qty);
      syncVpsLiveDisplays();
    });
    const qtyInp = $('vps-qty-input');
    if (qtyInp) {
      qtyInp.addEventListener('focus', () => qtyInp.select());
      qtyInp.addEventListener('input', () => {
        const v = Math.max(1, AbanData.parseAmount(qtyInp.value) || 1);
        state.vps.qty = v;
        syncVpsLiveDisplays();
      });
    }

    // Discount presets & decimal input
    body.querySelectorAll('[data-vps-disc-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = Number(btn.getAttribute('data-vps-disc-preset')) || 0;
        state.vps.discountPercent = state.vps.discountPercent === p ? 0 : p;
        if ($('vps-disc-input')) $('vps-disc-input').value = String(state.vps.discountPercent);
        syncVpsLiveDisplays();
      });
    });
    const discInp = $('vps-disc-input');
    if (discInp) {
      discInp.addEventListener('focus', () => discInp.select());
      discInp.addEventListener('input', () => {
        state.vps.discountPercent = parseDecimalPercent(discInp.value);
        syncVpsLiveDisplays();
      });
    }
  }

  function renderInvoiceItemPicker() {
    const picker = $('invoice-item-picker');
    if (!picker) return;

    picker.innerHTML = state.items
      .map((it) => {
        const name = it['نام کالا / خدمات'];
        const code = it['کد کالا'];
        const variants = AbanData.getVariantsForProduct(name);
        const subText = `${AbanData.toPersianDigits(variants.length)} زیرمجموعه`;
        return `
          <button type="button" class="picker-prod-tile" data-open-vps="${escapeHtml(code)}">
            <span class="picker-prod-icon">${getProductSvgIcon(name)}</span>
            <span class="picker-prod-text">
              <strong>${escapeHtml(name)}</strong>
              <span>${subText}</span>
            </span>
          </button>
        `;
      })
      .join('');

    picker.querySelectorAll('[data-open-vps]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openVariantPickerSheet(btn.getAttribute('data-open-vps'));
      });
    });
  }

  function syncInvoiceTotalsUI() {
    let totalQty = 0;
    let grandTotal = 0;
    let hasDiscount = false;
    state.invoice.lines.forEach((ln, idx) => {
      const f = computeLineFinancials(ln);
      totalQty += f.qty;
      grandTotal += f.lineTotal;
      if (f.discountAmount > 0) hasDiscount = true;

      const rowTotEl = document.querySelector(`[data-line-final-total="${idx}"]`);
      if (rowTotEl) rowTotEl.textContent = AbanData.formatToman(f.lineTotal);
      const discBadge = document.querySelector(`[data-line-disc-badge="${idx}"]`);
      if (discBadge) {
        if (f.discountAmount > 0) {
          discBadge.textContent = `-${AbanData.formatToman(f.discountAmount)}`;
          discBadge.classList.remove('hidden');
        } else {
          discBadge.classList.add('hidden');
        }
      }
      document.querySelectorAll(`[data-line-disc-preset="${idx}"]`).forEach((btn) => {
        const p = Number(btn.getAttribute('data-pct'));
        btn.classList.toggle('active', f.discountPercent === p);
      });
    });

    if ($('invoice-total-qty-label')) {
      $('invoice-total-qty-label').textContent = `تعداد کل: ${AbanData.toPersianDigits(totalQty)} عدد`;
    }
    const stickyLbl = document.querySelector('.invoice-sticky-total span');
    if (stickyLbl) {
      stickyLbl.textContent = hasDiscount ? 'جمع کل پس از تخفیف:' : 'جمع کل فاکتور:';
    }
    if ($('invoice-grand-total')) {
      $('invoice-grand-total').textContent = AbanData.formatToman(grandTotal);
    }
  }

  function renderInvoiceBuilder() {
    const cust = getSelectedInvoiceCustomer();
    const searchWrap = $('invoice-customer-combobox');
    const selBox = $('selected-customer-box');

    if (cust) {
      searchWrap?.classList.add('hidden');
      selBox?.classList.remove('hidden');
      if ($('selected-customer-title')) {
        $('selected-customer-title').textContent = `${cust['نام مشتری']} - ${cust['کد مشتری']}`;
      }
      if ($('selected-customer-meta')) {
        const phoneFa = cust['شماره تماس'] ? ` | تلفن: ${AbanData.toPersianDigits(cust['شماره تماس'])}` : '';
        $('selected-customer-meta').textContent = `کد مشتری: ${cust['کد مشتری']}${phoneFa}`;
      }
    } else {
      searchWrap?.classList.remove('hidden');
      selBox?.classList.add('hidden');
    }

    // Sync live prices from state.items unless variant/collector/custom price is active
    state.invoice.lines.forEach((ln) => {
      if (ln.customPrice || ln.variantLabel || ln.holeCount > 0) return;
      const cat = state.items.find((i) => i['نام کالا / خدمات'] === ln.itemName || i['کد کالا'] === ln.itemCode);
      if (cat) {
        ln.unitPrice = AbanData.parseAmount(cat['قیمت واحد (تومان)']);
      }
    });

    const hasCustAndItems = Boolean(cust && state.invoice.lines.length > 0);
    if ($('invoice-step-label')) {
      $('invoice-step-label').textContent = hasCustAndItems ? 'مرحله ۲ از ۲' : 'مرحله ۱ از ۲';
    }
    if ($('invoice-step-bar')) {
      $('invoice-step-bar').style.width = hasCustAndItems ? '100%' : '50%';
    }
    if ($('invoice-number-label')) {
      $('invoice-number-label').textContent = AbanData.toPersianDigits(state.invoice.invoiceNumber);
    }

    renderInvoiceItemPicker();

    const linesEl = $('invoice-lines-container');
    if (!linesEl) return;

    if (state.invoice.lines.length === 0) {
      linesEl.innerHTML = `<div class="empty-state-box">هنوز کالایی اضافه نشده است؛ روی «+ افزودن کالا» بزنید.</div>`;
    } else {
      linesEl.innerHTML = state.invoice.lines
        .map((ln, idx) => {
          const f = computeLineFinancials(ln);
          const holeBreakdown = ln.holeCount > 0 && ln.ratePerHole > 0
            ? ` (${AbanData.toPersianDigits(ln.holeCount)} حفره × ${AbanData.formatNumber(ln.ratePerHole)})`
            : '';
          return `
            <div class="inv-line-card-row">
              <div class="inv-line-top">
                <div class="inv-line-info">
                  <strong>${escapeHtml(ln.itemName)}</strong>
                  <span class="inv-line-unit-price">قیمت واحد: ${AbanData.formatToman(f.unitPrice)}${holeBreakdown}</span>
                </div>
                <div style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;">
                  <button type="button" class="icon-mini-btn" data-edit-line-rate="${idx}" title="ویرایش نرخ" aria-label="ویرایش نرخ">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
                    </svg>
                  </button>
                  <button type="button" class="icon-mini-btn" data-remove-line="${idx}" title="حذف ردیف" aria-label="حذف ردیف">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="3 6 5 6 21 6"></polyline>
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                      <path d="M10 11v6"></path>
                      <path d="M14 11v6"></path>
                    </svg>
                  </button>
                </div>
              </div>

              <div class="inv-line-bottom">
                <div class="inv-line-ctrl-group">
                  <span class="inv-ctrl-caption">تعداد</span>
                  <div class="qty-stepper">
                    <button type="button" class="qty-stepper-btn" data-qty-inc="${idx}" aria-label="افزایش تعداد">+</button>
                    <div class="qty-stepper-input-wrap">
                      <input type="text" inputmode="numeric" class="qty-stepper-input" data-qty-input="${idx}" value="${f.qty}" aria-label="تعداد ${escapeHtml(ln.itemName)}" />
                      <span class="qty-stepper-unit">عدد</span>
                    </div>
                    <button type="button" class="qty-stepper-btn" data-qty-dec="${idx}" aria-label="کاهش تعداد">−</button>
                  </div>
                </div>

                <div class="inv-line-ctrl-group">
                  <span class="inv-ctrl-caption">تخفیف ٪</span>
                  <div class="inv-disc-inline-box">
                    <input type="text" inputmode="decimal" class="inv-disc-input" data-disc-input="${idx}" value="${f.discountPercent || 0}" aria-label="درصد تخفیف ${escapeHtml(ln.itemName)}" />
                    <span class="qty-stepper-unit">٪</span>
                  </div>
                </div>

                <div class="inv-line-final-col">
                  <span class="inv-ctrl-caption">مبلغ نهایی:</span>
                  <span class="inv-disc-badge ${f.discountAmount > 0 ? '' : 'hidden'}" data-line-disc-badge="${idx}">-${AbanData.formatToman(f.discountAmount)}</span>
                  <span class="inv-line-total" data-line-final-total="${idx}">${AbanData.formatToman(f.lineTotal)}</span>
                </div>
              </div>

              <div class="inv-line-disc-presets">
                ${[5, 10, 15]
                  .map(
                    (p) => `
                  <button type="button" class="vps-disc-pill ${f.discountPercent === p ? 'active' : ''}" data-line-disc-preset="${idx}" data-pct="${p}">
                    ${AbanData.toPersianDigits(p)}٪
                  </button>`
                  )
                  .join('')}
              </div>
            </div>
          `;
        })
        .join('');

      linesEl.querySelectorAll('[data-edit-line-rate]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-edit-line-rate'));
          const ln = state.invoice.lines[idx];
          if (!ln) return;
          if (ln.holeCount > 0) {
            const curHoleRate = ln.ratePerHole || Math.round(ln.unitPrice / ln.holeCount);
            const raw = window.prompt(`نرخ هر حفره برای «${ln.itemName}» (تومان):`, String(curHoleRate));
            if (raw === null) return;
            const parsed = AbanData.parseAmount(raw);
            if (parsed > 0) {
              ln.ratePerHole = parsed;
              ln.unitPrice = parsed * ln.holeCount;
              ln.customPrice = true;
              renderInvoiceBuilder();
            }
          } else {
            const raw = window.prompt(`قیمت واحد برای «${ln.itemName}» (تومان):`, String(ln.unitPrice));
            if (raw === null) return;
            const parsed = AbanData.parseAmount(raw);
            if (parsed > 0) {
              ln.unitPrice = parsed;
              ln.customPrice = true;
              renderInvoiceBuilder();
            }
          }
        });
      });

      linesEl.querySelectorAll('[data-remove-line]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-remove-line'));
          state.invoice.lines.splice(idx, 1);
          renderInvoiceBuilder();
        });
      });

      linesEl.querySelectorAll('[data-qty-inc]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-qty-inc'));
          if (state.invoice.lines[idx]) {
            state.invoice.lines[idx].qty = (Number(state.invoice.lines[idx].qty) || 1) + 1;
            const inp = linesEl.querySelector(`[data-qty-input="${idx}"]`);
            if (inp) inp.value = String(state.invoice.lines[idx].qty);
            syncInvoiceTotalsUI();
          }
        });
      });

      linesEl.querySelectorAll('[data-qty-dec]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-qty-dec'));
          if (!state.invoice.lines[idx]) return;
          if (state.invoice.lines[idx].qty > 1) {
            state.invoice.lines[idx].qty -= 1;
            const inp = linesEl.querySelector(`[data-qty-input="${idx}"]`);
            if (inp) inp.value = String(state.invoice.lines[idx].qty);
            syncInvoiceTotalsUI();
          } else {
            state.invoice.lines.splice(idx, 1);
            renderInvoiceBuilder();
          }
        });
      });

      linesEl.querySelectorAll('[data-qty-input]').forEach((inp) => {
        inp.addEventListener('focus', () => inp.select());
        inp.addEventListener('input', () => {
          const idx = Number(inp.getAttribute('data-qty-input'));
          if (!state.invoice.lines[idx]) return;
          const v = Math.max(1, AbanData.parseAmount(inp.value) || 1);
          state.invoice.lines[idx].qty = v;
          syncInvoiceTotalsUI();
        });
      });

      linesEl.querySelectorAll('[data-disc-input]').forEach((inp) => {
        inp.addEventListener('focus', () => inp.select());
        inp.addEventListener('input', () => {
          const idx = Number(inp.getAttribute('data-disc-input'));
          if (!state.invoice.lines[idx]) return;
          state.invoice.lines[idx].discountPercent = parseDecimalPercent(inp.value);
          syncInvoiceTotalsUI();
        });
      });

      linesEl.querySelectorAll('[data-line-disc-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-line-disc-preset'));
          const p = Number(btn.getAttribute('data-pct')) || 0;
          if (!state.invoice.lines[idx]) return;
          const cur = Number(state.invoice.lines[idx].discountPercent) || 0;
          state.invoice.lines[idx].discountPercent = cur === p ? 0 : p;
          const inp = linesEl.querySelector(`[data-disc-input="${idx}"]`);
          if (inp) inp.value = String(state.invoice.lines[idx].discountPercent);
          syncInvoiceTotalsUI();
        });
      });
    }

    syncInvoiceTotalsUI();
  }

  // =========================================================================
  // OFFICIAL PDF PREVIEW & CONFIRM MODAL (FIT-TO-WIDTH RESPONSIVE A4 SCALING)
  // =========================================================================
  function fitPdfPreviewScale() {
    const host = $('pdf-modal-paper-host');
    if (!host) return;
    const stage = host.querySelector('.pdf-scale-stage');
    const inner = host.querySelector('.pdf-scale-inner');
    if (!stage || !inner) return;

    const A4_PX = 794;
    const availW = Math.max(240, host.clientWidth - 16);
    const scale = Math.min(1, availW / A4_PX);

    inner.style.transform = `scale(${scale})`;
    const naturalH = Math.max(inner.scrollHeight || 960, 700);
    stage.style.width = `${Math.floor(A4_PX * scale)}px`;
    stage.style.height = `${Math.ceil(naturalH * scale)}px`;
  }

  function openOfficialPdfModal(invoicePayload) {
    state.pendingModalInvoice = invoicePayload;
    const host = $('pdf-modal-paper-host');
    if (host && window.AbanPdfTools) {
      host.innerHTML = `
        <div class="pdf-scale-stage">
          <div class="pdf-scale-inner">
            ${AbanPdfTools.buildInvoicePrintHtml(invoicePayload)}
          </div>
        </div>
      `;
    }
    const isDashboardSaved = Boolean(invoicePayload.fromDashboard && invoicePayload.alreadyRecorded);
    const isDebtor = Boolean(invoicePayload.isDebtor);

    const statusBadge = $('pdf-modal-debtor-badge');
    if (statusBadge) {
      if (isDashboardSaved) {
        statusBadge.textContent = isDebtor ? 'بدهکار' : 'پرداخت شده';
        statusBadge.classList.toggle('paid', !isDebtor);
        statusBadge.classList.remove('hidden');
      } else {
        statusBadge.classList.add('hidden');
      }
    }

    const confirmBtn = $('btn-confirm-and-print-pdf');
    if (confirmBtn) {
      confirmBtn.textContent = 'تایید، ثبت و صدور PDF';
      confirmBtn.classList.toggle('hidden', isDashboardSaved);
    }

    $('btn-settle-invoice-modal')?.classList.toggle('hidden', !(isDashboardSaved && isDebtor));
    $('btn-delete-invoice-modal')?.classList.toggle('hidden', !isDashboardSaved);
    $('btn-pdf-modal-back')?.classList.toggle('hidden', isDashboardSaved);

    openModal('pdf-preview-modal');
    requestAnimationFrame(() => {
      fitPdfPreviewScale();
      setTimeout(fitPdfPreviewScale, 120);
    });
  }

  async function handleSettleInvoiceFromModal() {
    const inv = state.pendingModalInvoice;
    if (!inv || !inv.isDebtor) return;

    const okConfirm = window.confirm(
      `آیا تسویه مبلغ ${AbanData.formatToman(inv.totalAmount)} برای فاکتور ${AbanData.toPersianDigits(inv.invoiceNo)} (${inv.customerName}) ثبت شود؟`
    );
    if (!okConfirm) return;

    const btn = $('btn-settle-invoice-modal');
    if (btn) btn.disabled = true;

    try {
      const cust = state.customers.find(
        (c) => (inv.customerCode && c['کد مشتری'] === inv.customerCode) || c['نام مشتری'] === inv.customerName
      );
      const custCode = inv.customerCode || (cust ? cust['کد مشتری'] : '');
      const today = AbanData.getTodayJalali();

      if (custCode) {
        const res = await AbanAPI.recordTransaction(
          {
            customerCode: custCode,
            type: 'دریافت وجه',
            amount: inv.totalAmount,
            description: `تسویه فاکتور #${inv.invoiceNo}`,
            date: today
          },
          state
        );
        if (cust) {
          cust['مانده بدهی فعلی (تومان)'] = res.newBalance;
          cust['تاریخ آخرین تراکنش'] = today;
        }
        if (res.transaction) {
          res.transaction._rowIndex = state.transactions.length;
          state.transactions.push(res.transaction);
        }
      }

      AbanData.markInvoiceSettled(inv.invoiceNo);
      inv.isDebtor = false;
      const statusBadge = $('pdf-modal-debtor-badge');
      if (statusBadge) {
        statusBadge.textContent = 'پرداخت شده';
        statusBadge.classList.add('paid');
      }
      $('btn-settle-invoice-modal')?.classList.add('hidden');

      renderAllViews();
      showToast(`تسویه فاکتور ${AbanData.toPersianDigits(inv.invoiceNo)} ثبت شد (پرداخت شده)`, 'success');
    } catch (err) {
      showToast(err?.message || 'خطا در ثبت تسویه فاکتور', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleDeleteInvoiceFromModal() {
    const inv = state.pendingModalInvoice;
    if (!inv || !inv.fromDashboard) return;

    const okConfirm = window.confirm(
      `آیا از حذف فاکتور ${AbanData.toPersianDigits(inv.invoiceNo)} (${inv.customerName} — ${AbanData.formatToman(inv.totalAmount)}) مطمئن هستید؟`
    );
    if (!okConfirm) return;

    const btn = $('btn-delete-invoice-modal');
    if (btn) btn.disabled = true;

    try {
      await AbanAPI.deleteTransaction(
        {
          invoiceNo: inv.invoiceNo,
          rowIndex: inv.txRowIndex,
          customerCode: inv.customerCode,
          customerName: inv.customerName,
          amount: inv.totalAmount,
          date: inv.date,
          description: inv.rawDescription,
          wasDebtor: Boolean(inv.isDebtor)
        },
        state
      );

      // Remove from local state.transactions & update customer debt immediately
      const targetIdx = state.transactions.findIndex((t, idx) => {
        if (typeof inv.txRowIndex === 'number' && t._rowIndex === inv.txRowIndex) return true;
        return AbanData.extractInvoiceCode(t, idx).replace(/^#|^INV-/i, '') === String(inv.invoiceNo);
      });
      if (targetIdx >= 0) {
        state.transactions.splice(targetIdx, 1);
      }

      if (inv.isDebtor && inv.totalAmount > 0) {
        const cust = state.customers.find(
          (c) => (inv.customerCode && c['کد مشتری'] === inv.customerCode) || c['نام مشتری'] === inv.customerName
        );
        if (cust) {
          const curDebt = AbanData.parseAmount(cust['مانده بدهی فعلی (تومان)']);
          cust['مانده بدهی فعلی (تومان)'] = Math.max(0, curDebt - inv.totalAmount);
        }
      }

      closeModal('pdf-preview-modal');
      renderAllViews();
      showToast(`فاکتور ${AbanData.toPersianDigits(inv.invoiceNo)} حذف شد`, 'info');
    } catch (err) {
      showToast(err?.message || 'خطا در حذف فاکتور', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleConfirmAndPrintFromModal() {
    const inv = state.pendingModalInvoice;
    if (!inv) return;

    const btn = $('btn-confirm-and-print-pdf');
    if (btn) btn.disabled = true;

    try {
      if (!inv.alreadyRecorded && inv.customerCode) {
        const itemsSnapshot = (inv.lines || []).map((l) => {
          const qty = Math.max(1, Number(l.qty) || 1);
          const unitPrice = AbanData.parseAmount(l.unitPrice);
          const grossTotal = qty * unitPrice;
          const discountPercent = Math.min(100, Math.max(0, Number(l.discountPercent) || 0));
          const discountAmount = discountPercent > 0
            ? Math.round((grossTotal * discountPercent) / 100)
            : AbanData.parseAmount(l.discountAmount || 0);
          const lineTotal = Math.max(0, grossTotal - discountAmount);
          return {
            name: String(l.name || l.itemName || 'کالا').trim(),
            size: String(l.size || l.variantLabel || '').trim(),
            holes: Number(l.holes ?? l.holeCount) || 0,
            qty,
            unit: 'عدد',
            unitPrice,
            grossTotal,
            discountPercent,
            discountAmount,
            lineTotal
          };
        });
        const lineDesc = itemsSnapshot
          .map((l) => {
            const qtyStr = AbanData.toPersianDigits(l.qty);
            const pricePart = l.unitPrice > 0 ? ` × ${AbanData.formatNumber(l.unitPrice)}` : '';
            const discPart = l.discountPercent > 0 ? ` - تخفیف ${AbanData.toPersianDigits(l.discountPercent)}%` : '';
            return `${l.name} (${qtyStr} عدد${pricePart}${discPart})`;
          })
          .join(' + ');
        const desc = `فاکتور #${inv.invoiceNo} | ${lineDesc}`;
        const res = await AbanAPI.recordTransaction(
          {
            customerCode: inv.customerCode,
            type: 'فاکتور فروش',
            amount: inv.totalAmount,
            description: desc,
            date: inv.date || AbanData.getTodayJalali(),
            invoiceNo: inv.invoiceNo,
            itemsSnapshot
          },
          state
        );
        const cust = state.customers.find((c) => c['کد مشتری'] === inv.customerCode);
        if (cust) {
          cust['مانده بدهی فعلی (تومان)'] = res.newBalance;
          cust['تاریخ آخرین تراکنش'] = inv.date || AbanData.getTodayJalali();
        }
        res.transaction._rowIndex = state.transactions.length;
        state.transactions.push(res.transaction);
        inv.alreadyRecorded = true;

        computeNextInvoiceNumber();
        state.invoice.lines = [];
        $('voice-draft-banner')?.classList.add('hidden');
        renderAllViews();
        showToast(`فاکتور ${AbanData.toPersianDigits(inv.invoiceNo)} ثبت شد`, 'success');
      }

      if (window.AbanPdfTools) {
        AbanPdfTools.exportInvoicePdf(inv);
      }
      closeModal('pdf-preview-modal');
    } catch (err) {
      showToast(err?.message || 'خطا در ثبت فاکتور', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // =========================================================================
  // VIEW 3: CUSTOMERS RENDERER & DETAIL MODAL
  // =========================================================================
  function renderCustomersView() {
    const listEl = $('customers-list-container');
    if (!listEl) return;

    let filtered = [...state.customers];
    if (state.customerFilter === 'debtor') {
      filtered = filtered.filter((c) => AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']) > 0);
    } else if (state.customerFilter === 'settled') {
      filtered = filtered.filter((c) => AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']) <= 0);
    }

    const rawQ = state.customerSearch.trim();
    if (rawQ) {
      const qNorm = window.AbanInvoiceMiddleware ? AbanInvoiceMiddleware.normalizeFa(rawQ) : rawQ.toLowerCase();
      filtered = filtered.filter((c) => {
        const hay = `${c['نام مشتری'] || ''} ${c['کد مشتری'] || ''} ${c['شماره تماس'] || ''}`;
        const normHay = window.AbanInvoiceMiddleware ? AbanInvoiceMiddleware.normalizeFa(hay) : hay.toLowerCase();
        return normHay.includes(qNorm);
      });
    }

    if ($('customers-count-label')) {
      $('customers-count-label').textContent = `${AbanData.toPersianDigits(filtered.length)} مشتری`;
    }

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="empty-state-box">مشتری مطابقی یافت نشد.</div>`;
      return;
    }

    listEl.innerHTML = filtered
      .map((c) => {
        const debt = AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']);
        const isDebtor = debt > 0;
        return `
          <div class="list-row-item" data-open-cust="${escapeHtml(c['کد مشتری'])}">
            <div class="row-right">
              <span class="muted-code">${escapeHtml(c['کد مشتری'])}</span>
              <div class="row-primary-title">${escapeHtml(c['نام مشتری'])}</div>
            </div>
            <div class="customer-row-left">
              <div class="row-left">
                <span class="amount-val">${isDebtor ? AbanData.formatToman(debt) : '۰ تومان'}</span>
                <span class="status-pill ${isDebtor ? 'debtor' : 'paid'}">${isDebtor ? 'بدهکار' : 'تسویه'}</span>
              </div>
              <svg class="chevron-left-icon" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 18 9 12 15 6"></polyline>
              </svg>
            </div>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-open-cust]').forEach((el) => {
      el.addEventListener('click', () => {
        openCustomerDetailModal(el.getAttribute('data-open-cust'));
      });
    });
  }

  function openCustomerDetailModal(code) {
    const cust = state.customers.find((c) => c['کد مشتری'] === code);
    if (!cust) return;
    state.activeCustomerCode = code;

    if ($('detail-cust-code')) $('detail-cust-code').textContent = cust['کد مشتری'];
    if ($('detail-cust-name')) $('detail-cust-name').textContent = cust['نام مشتری'];
    const debt = AbanData.parseAmount(cust['مانده بدهی فعلی (تومان)']);
    if ($('detail-cust-balance')) $('detail-cust-balance').textContent = AbanData.formatToman(debt);
    if ($('quick-payment-amount')) $('quick-payment-amount').value = debt > 0 ? String(debt) : '';

    const txBox = $('detail-cust-tx-list');
    if (txBox) {
      const txs = state.transactions.filter((t) => t['نام مشتری'] === cust['نام مشتری']).slice(-8).reverse();
      txBox.innerHTML = txs.length === 0
        ? `<div class="empty-state-box">تراکنشی ثبت نشده است.</div>`
        : txs.map((t) => `
            <div class="list-row-item" style="padding:10px 12px;">
              <div class="row-right">
                <strong style="font-size:0.83rem;">${escapeHtml(t['نوع تراکنش'])}</strong>
                <span class="row-date">${AbanData.formatShortJalaliDate(t['تاریخ'] || '', true)}</span>
              </div>
              <span class="amount-val" style="font-size:0.85rem;">${AbanData.formatToman(t['مبلغ (تومان)'])}</span>
            </div>
          `).join('');
    }
    openModal('customer-detail-modal');
  }

  // =========================================================================
  // VIEW 4: CATALOG / 6 OFFICIAL PRODUCTS ACCORDION (NO PRICE ON MAIN ROW)
  // =========================================================================
  function renderCatalogView() {
    const grid = $('catalog-cards-grid');
    if (!grid) return;

    const allCatalogItems = AbanData.getOfficialCatalogItems(state.items);
    state.items = allCatalogItems;

    const countLbl = $('catalog-count-label');
    if (countLbl) {
      countLbl.textContent = `${AbanData.toPersianDigits(allCatalogItems.length)} قلم کالا · برای مدیریت زیرمجموعه‌ها و قیمت‌ها روی هر کالا بزنید`;
    }

    grid.innerHTML = allCatalogItems
      .map((it) => {
        const name = it['نام کالا / خدمات'];
        const unitLabel = it['واحد'] || 'عدد';
        const variants = AbanData.getVariantsForProduct(name);
        const isCollector = AbanData.isCollectorProduct(name);
        const isExpanded = state.openCatalogVariantProduct === name;
        const isAddFormOpen = state.openCatalogAddFormProduct === name;

        const variantsPanelHtml = isExpanded
          ? `
            <div class="catalog-variants-panel">
              <div class="catalog-variants-hint">
                ${isCollector
                  ? 'نرخ هر زیرمجموعه کلکتور مستقل و به‌ازای هر ۱ حفره (تومان) است.'
                  : 'قیمت مستقل هر زیرمجموعه به‌ازای هر ۱ عدد (تومان):'}
              </div>
              ${variants.length === 0
                ? `<div class="catalog-variants-hint">هنوز زیرمجموعه‌ای ثبت نشده است.</div>`
                : variants
                    .map(
                      (v) => `
                    <div class="variant-row">
                      <div class="variant-row-info">
                        <strong>${escapeHtml(v.label)}</strong>
                        <span>${AbanData.formatToman(v.price)}${isCollector ? ' / هر حفره' : ''}</span>
                      </div>
                      <div class="variant-row-actions">
                        <button type="button" class="icon-mini-btn" data-edit-variant="${escapeHtml(v.id)}" data-var-prod="${escapeHtml(name)}" title="ویرایش زیرمجموعه" aria-label="ویرایش زیرمجموعه">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
                          </svg>
                        </button>
                        <button type="button" class="icon-mini-btn" data-del-variant="${escapeHtml(v.id)}" data-var-prod="${escapeHtml(name)}" title="حذف زیرمجموعه" aria-label="حذف زیرمجموعه">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                            <path d="M10 11v6"></path>
                            <path d="M14 11v6"></path>
                          </svg>
                        </button>
                      </div>
                    </div>`
                    )
                    .join('')}
              ${isAddFormOpen
                ? `
                  <form class="variant-add-form" data-add-variant-form="${escapeHtml(name)}">
                    <input type="text" class="text-control" name="varLabel" placeholder="نام زیرمجموعه / سایز (مثلاً ۱ اینچ)" required />
                    <input type="number" class="text-control" name="varPrice" placeholder="${isCollector ? 'نرخ هر حفره (تومان)' : 'قیمت واحد (تومان)'}" min="1000" step="1000" required />
                    <button type="submit" class="variant-add-btn">ذخیره</button>
                  </form>
                `
                : `
                  <button type="button" class="catalog-add-var-toggle-btn" data-open-add-variant="${escapeHtml(name)}">
                    + افزودن زیرمجموعه
                  </button>
                `
              }
            </div>
          `
          : '';

        return `
          <div class="catalog-item-card">
            <button
              type="button"
              class="catalog-item-main-row"
              data-toggle-variants="${escapeHtml(name)}"
              aria-expanded="${isExpanded ? 'true' : 'false'}"
            >
              <div class="catalog-item-right">
                <div class="catalog-fitting-icon">${getProductSvgIcon(name)}</div>
                <div>
                  <div class="catalog-item-title">${escapeHtml(name)}</div>
                  <div class="catalog-item-unit">
                    واحد: ${escapeHtml(unitLabel)}
                    <span class="catalog-variants-badge">${AbanData.toPersianDigits(variants.length)} زیرمجموعه</span>
                  </div>
                </div>
              </div>
              <div class="catalog-item-left">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="color: var(--text-sub); transform: ${isExpanded ? 'rotate(180deg)' : 'none'}; transition: transform 150ms;">
                  <polyline points="6 9 12 15 18 9"></polyline>
                </svg>
              </div>
            </button>
            ${variantsPanelHtml}
          </div>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-toggle-variants]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prodName = btn.getAttribute('data-toggle-variants');
        const next = state.openCatalogVariantProduct === prodName ? '' : prodName;
        state.openCatalogVariantProduct = next;
        if (!next) state.openCatalogAddFormProduct = '';
        renderCatalogView();
      });
    });

    grid.querySelectorAll('[data-open-add-variant]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.openCatalogAddFormProduct = btn.getAttribute('data-open-add-variant') || '';
        renderCatalogView();
      });
    });

    grid.querySelectorAll('[data-add-variant-form]').forEach((form) => {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const prodName = form.getAttribute('data-add-variant-form');
        const label = form.elements.varLabel?.value?.trim() || '';
        const price = AbanData.parseAmount(form.elements.varPrice?.value);
        if (!label || price <= 0) {
          showToast('نام زیرمجموعه و مبلغ معتبر وارد کنید', 'error');
          return;
        }
        AbanData.addProductVariant(prodName, { label, price });
        state.openCatalogAddFormProduct = '';
        showToast(`زیرمجموعه «${label}» برای ${prodName} اضافه شد`, 'success');
        renderCatalogView();
        renderInvoiceItemPicker();
      });
    });

    grid.querySelectorAll('[data-edit-variant]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const varId = btn.getAttribute('data-edit-variant');
        const prodName = btn.getAttribute('data-var-prod');
        const current = AbanData.getVariantsForProduct(prodName).find((v) => v.id === varId);
        if (!current) return;
        const newLabel = window.prompt('نام زیرمجموعه / سایز:', current.label);
        if (newLabel === null) return;
        const newPriceRaw = window.prompt(
          AbanData.isCollectorProduct(prodName) ? 'نرخ هر حفره (تومان):' : 'قیمت واحد (تومان):',
          String(current.price)
        );
        if (newPriceRaw === null) return;
        const parsedPrice = AbanData.parseAmount(newPriceRaw);
        if (!newLabel.trim() || parsedPrice <= 0) {
          showToast('مقادیر نامعتبر است', 'error');
          return;
        }
        AbanData.updateProductVariant(prodName, varId, { label: newLabel.trim(), price: parsedPrice });
        showToast('زیرمجموعه با موفقیت ویرایش شد', 'success');
        renderCatalogView();
        renderInvoiceItemPicker();
      });
    });

    grid.querySelectorAll('[data-del-variant]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const varId = btn.getAttribute('data-del-variant');
        const prodName = btn.getAttribute('data-var-prod');
        AbanData.deleteProductVariant(prodName, varId);
        showToast('زیرمجموعه حذف شد', 'info');
        renderCatalogView();
        renderInvoiceItemPicker();
      });
    });
  }

  // =========================================================================
  // ADD NEW PRODUCT MODAL CONTROLLER (کالای جدید + زیرمجموعه‌ها)
  // =========================================================================
  function appendNewProductVariantRow(label = '', price = '') {
    const list = $('new-prod-variants-list');
    if (!list) return;
    const row = document.createElement('div');
    row.className = 'new-prod-var-row';
    row.innerHTML = `
      <input type="text" class="text-control" data-np-label placeholder="نام سایز (مثلاً ۱ اینچ)" value="${escapeHtml(label)}" required />
      <div class="new-prod-price-wrap">
        <input type="text" inputmode="numeric" data-np-price placeholder="قیمت" value="${escapeHtml(price)}" required />
        <span>تومان</span>
      </div>
      <button type="button" class="icon-mini-btn" data-np-del title="حذف سایز" aria-label="حذف سایز">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          <path d="M10 11v6"></path>
          <path d="M14 11v6"></path>
        </svg>
      </button>
    `;
    row.querySelector('[data-np-del]')?.addEventListener('click', () => {
      if (list.children.length > 1) {
        row.remove();
      } else {
        row.querySelector('[data-np-label]').value = '';
        row.querySelector('[data-np-price]').value = '';
      }
    });
    list.appendChild(row);
  }

  function openAddProductModal() {
    $('add-product-form')?.reset();
    if ($('new-prod-unit')) $('new-prod-unit').value = 'عدد';
    if ($('new-prod-hole-based')) $('new-prod-hole-based').checked = false;
    const list = $('new-prod-variants-list');
    if (list) {
      list.innerHTML = '';
      appendNewProductVariantRow('', '');
    }
    openModal('add-product-modal');
    setTimeout(() => $('new-prod-name')?.focus(), 60);
  }

  function renderAllViews() {
    renderDashboard();
    renderInvoiceBuilder();
    renderCustomersView();
    renderCatalogView();
  }

  // =========================================================================
  // SETTINGS SHEET CONTROLLER (PRESERVES ALL EXISTING KEYS IN LOCALSTORAGE)
  // =========================================================================
  async function refreshTinyAsrBadgeUI() {
    const btn = $('btn-tinyasr-download');
    if (!btn || !window.AbanTinyASR) return;
    const cached = await AbanTinyASR.isModelCached();
    btn.textContent = cached ? 'آماده · ۳۴ مگابایت' : 'دانلود · ۳۴ مگابایت';
  }

  function openSettingsSheet() {
    const cfg = AbanAPI.getConfig();
    if ($('setting-api-url')) $('setting-api-url').value = cfg.apiUrl || '';
    if ($('ai-groq-key-input')) {
      $('ai-groq-key-input').value = AbanAPI.getGroqApiKey();
      $('ai-groq-key-input').type = 'password';
    }
    if ($('ai-gemini-key-input')) {
      $('ai-gemini-key-input').value = AbanAPI.getGeminiApiKey();
      $('ai-gemini-key-input').type = 'password';
    }
    if ($('setting-dark-mode-toggle')) {
      $('setting-dark-mode-toggle').checked = getSavedTheme() === 'dark';
    }
    refreshTinyAsrBadgeUI();
    $('settings-sheet')?.classList.remove('hidden');
  }

  function closeSettingsSheet() {
    $('settings-sheet')?.classList.add('hidden');
  }

  // =========================================================================
  // EVENT BINDINGS
  // =========================================================================
  function bindEvents() {
    // Bottom Nav Slots
    document.querySelectorAll('.nav-slot[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchView(btn.getAttribute('data-view'));
      });
    });

    // Topbar actions
    $('btn-sync-now')?.addEventListener('click', () => loadAllData(true));
    $('btn-toggle-theme')?.addEventListener('click', () => {
      applyTheme(getSavedTheme() === 'dark' ? 'light' : 'dark');
    });
    $('btn-open-settings')?.addEventListener('click', openSettingsSheet);
    $('btn-close-settings')?.addEventListener('click', closeSettingsSheet);

    // Dashboard events
    $('dashboard-search-input')?.addEventListener('input', (e) => {
      state.dashboardSearch = e.target.value || '';
      renderDashboard();
    });
    $('btn-show-all-invoices')?.addEventListener('click', () => {
      state.showAllRecentInvoices = !state.showAllRecentInvoices;
      renderDashboard();
    });

    // Invoice Builder events
    $('invoice-customer-search')?.addEventListener('focus', (e) => renderCustomerDropdown(e.target.value));
    $('invoice-customer-search')?.addEventListener('input', (e) => renderCustomerDropdown(e.target.value));
    document.addEventListener('click', (e) => {
      const box = $('invoice-customer-combobox');
      if (box && !box.contains(e.target)) {
        $('invoice-customer-dropdown')?.classList.add('hidden');
      }
    });
    $('btn-clear-selected-customer')?.addEventListener('click', () => selectInvoiceCustomer(''));
    $('btn-open-item-picker')?.addEventListener('click', () => {
      $('invoice-item-picker')?.classList.toggle('hidden');
    });
    $('btn-preview-issue-pdf')?.addEventListener('click', () => {
      const cust = getSelectedInvoiceCustomer();
      if (!cust) {
        showToast('ابتدا مشتری خریدار را انتخاب کنید', 'error');
        $('invoice-customer-search')?.focus();
        return;
      }
      if (state.invoice.lines.length === 0) {
        showToast('حداقل یک کالا به فاکتور اضافه کنید', 'error');
        $('invoice-item-picker')?.classList.remove('hidden');
        return;
      }
      const computedLines = state.invoice.lines.map((l) => {
        const f = computeLineFinancials(l);
        return {
          name: l.itemName,
          size: l.variantLabel || '',
          holes: Number(l.holeCount) || 0,
          qty: f.qty,
          unit: 'عدد',
          unitPrice: f.unitPrice,
          grossTotal: f.grossTotal,
          discountPercent: f.discountPercent,
          discountAmount: f.discountAmount,
          lineTotal: f.lineTotal
        };
      });
      const totalAmount = computedLines.reduce((s, l) => s + l.lineTotal, 0);
      openOfficialPdfModal({
        invoiceNo: state.invoice.invoiceNumber,
        date: AbanData.getTodayJalali(),
        customerCode: cust['کد مشتری'],
        customerName: cust['نام مشتری'],
        lines: computedLines,
        totalAmount,
        alreadyRecorded: false
      });
    });

    // Customers events
    $('customer-search-input')?.addEventListener('input', (e) => {
      state.customerSearch = e.target.value || '';
      renderCustomersView();
    });
    document.querySelectorAll('#customer-filter-pills .pill-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        state.customerFilter = tab.getAttribute('data-filter') || 'all';
        document.querySelectorAll('#customer-filter-pills .pill-tab').forEach((t) =>
          t.classList.toggle('active', t === tab)
        );
        renderCustomersView();
      });
    });
    $('btn-open-add-customer')?.addEventListener('click', () => openModal('customer-modal'));
    $('btn-inline-add-customer')?.addEventListener('click', () => openModal('customer-modal'));

    $('add-customer-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('new-cust-name')?.value?.trim();
      const phone = $('new-cust-phone')?.value?.trim() || '';
      const initialBalance = AbanData.parseAmount($('new-cust-balance')?.value || 0);
      if (!name) return;

      const res = await AbanAPI.addCustomer({ name, phone, initialBalance }, state.customers);
      state.customers.push(res.customer);
      if (state.activeView === 'invoice') {
        selectInvoiceCustomer(res.customer['کد مشتری']);
      }
      $('add-customer-form').reset();
      closeModal('customer-modal');
      renderAllViews();
      showToast(`مشتری «${res.customer['نام مشتری']}» ثبت شد`, 'success');
    });

    // Quick Payment inside Customer Detail Modal
    $('quick-payment-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cust = state.customers.find((c) => c['کد مشتری'] === state.activeCustomerCode);
      const amount = AbanData.parseAmount($('quick-payment-amount')?.value || 0);
      if (!cust || amount <= 0) return;

      const res = await AbanAPI.recordTransaction(
        {
          customerCode: cust['کد مشتری'],
          type: 'دریافت وجه',
          amount,
          description: 'دریافت وجه / تسویه حساب',
          date: AbanData.getTodayJalali()
        },
        state
      );
      cust['مانده بدهی فعلی (تومان)'] = res.newBalance;
      cust['تاریخ آخرین تراکنش'] = AbanData.getTodayJalali();
      res.transaction._rowIndex = state.transactions.length;
      state.transactions.push(res.transaction);
      renderAllViews();
      openCustomerDetailModal(cust['کد مشتری']);
      showToast('دریافت وجه ثبت شد', 'success');
    });

    $('btn-detail-new-invoice')?.addEventListener('click', () => {
      const code = state.activeCustomerCode;
      closeModal('customer-detail-modal');
      if (code) selectInvoiceCustomer(code);
      switchView('invoice');
    });

    // Catalog Rate Edit
    $('btn-toggle-bulk-rates')?.addEventListener('click', () => {
      const first = state.items[0];
      if (!first) return;
      if ($('price-modal-title')) $('price-modal-title').textContent = `ویرایش نرخ: ${first['نام کالا / خدمات']}`;
      if ($('edit-price-code')) $('edit-price-code').value = first['کد کالا'];
      if ($('edit-price-input')) $('edit-price-input').value = String(AbanData.parseAmount(first['قیمت واحد (تومان)']));
      openModal('price-modal');
    });

    $('edit-price-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = $('edit-price-code')?.value;
      const newPrice = AbanData.parseAmount($('edit-price-input')?.value);
      if (!code || newPrice <= 0) return;
      await AbanAPI.updateItemPrice({ code, price: newPrice });
      const item = state.items.find((i) => i['کد کالا'] === code);
      if (item) item['قیمت واحد (تومان)'] = newPrice;
      closeModal('price-modal');
      renderAllViews();
      showToast('نرخ کالا بروزرسانی شد', 'success');
    });

    // PDF Modal Confirm & Share
    $('btn-settle-invoice-modal')?.addEventListener('click', handleSettleInvoiceFromModal);
    $('btn-delete-invoice-modal')?.addEventListener('click', handleDeleteInvoiceFromModal);
    $('btn-confirm-and-print-pdf')?.addEventListener('click', handleConfirmAndPrintFromModal);
    $('btn-share-invoice-modal')?.addEventListener('click', async () => {
      if (!state.pendingModalInvoice || !window.AbanPdfTools) return;
      const res = await AbanPdfTools.shareInvoiceFile(state.pendingModalInvoice);
      if (res?.method === 'download_png') {
        showToast('تصویر فاکتور دانلود شد (آماده ارسال در واتساپ / تلگرام)', 'info');
      }
    });

    // Add New Product Modal events
    $('btn-open-add-product')?.addEventListener('click', openAddProductModal);
    $('btn-add-new-prod-variant-row')?.addEventListener('click', () => appendNewProductVariantRow('', ''));
    $('add-product-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('new-prod-name')?.value?.trim() || '';
      const unit = $('new-prod-unit')?.value?.trim() || 'عدد';
      const isHoleBased = Boolean($('new-prod-hole-based')?.checked);
      if (!name) {
        showToast('نام کالا را وارد کنید', 'error');
        return;
      }

      const rows = document.querySelectorAll('#new-prod-variants-list .new-prod-var-row');
      const variants = [];
      rows.forEach((r) => {
        const lbl = r.querySelector('[data-np-label]')?.value?.trim() || '';
        const prc = AbanData.parseAmount(r.querySelector('[data-np-price]')?.value || 0);
        if (lbl && prc > 0) {
          variants.push({ label: lbl, price: prc });
        }
      });

      if (variants.length === 0) {
        showToast('حداقل یک زیرمجموعه (سایز و قیمت معتبر) وارد کنید', 'error');
        return;
      }

      const saved = AbanData.addCustomProduct({ name, unit, isHoleBased, variants });
      if (!saved) return;

      try {
        await AbanAPI.addItem(
          {
            name,
            unit,
            price: variants[0].price,
            date: AbanData.getTodayJalali(),
            isHoleBased,
            variants
          },
          state.items
        );
      } catch (err) {}

      state.items = AbanData.getOfficialCatalogItems(state.items);
      state.openCatalogVariantProduct = name;
      closeModal('add-product-modal');
      renderCatalogView();
      renderInvoiceItemPicker();
      showToast(`کالای «${name}» با ${AbanData.toPersianDigits(variants.length)} زیرمجموعه ذخیره شد`, 'success');
    });

    // Settings Sheet controls
    $('ai-toggle-key-vis')?.addEventListener('click', () => {
      const inp = $('ai-groq-key-input');
      if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    $('ai-toggle-gemini-key-vis')?.addEventListener('click', () => {
      const inp = $('ai-gemini-key-input');
      if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    $('setting-dark-mode-toggle')?.addEventListener('change', (e) => {
      applyTheme(e.target.checked ? 'dark' : 'light');
    });
    $('btn-test-sheet-sync')?.addEventListener('click', async () => {
      const urlVal = $('setting-api-url')?.value?.trim();
      if (urlVal) AbanAPI.saveConfig({ apiUrl: urlVal, forceDemo: false });
      await loadAllData(true);
    });
    $('btn-tinyasr-download')?.addEventListener('click', async () => {
      const btn = $('btn-tinyasr-download');
      if (!btn || !window.AbanTinyASR) return;
      btn.disabled = true;
      try {
        await AbanTinyASR.downloadModelWithProgress(({ phase, percent }) => {
          if (phase === 'downloading') {
            btn.textContent = `دانلود ${AbanData.toPersianDigits(percent)}٪ · ۳۴ مگابایت`;
          } else if (phase === 'unpacking') {
            btn.textContent = 'در حال آماده‌سازی مدل...';
          } else if (phase === 'ready') {
            btn.textContent = 'آماده · ۳۴ مگابایت';
          }
        });
        showToast('مدل آفلاین TinyASR فارسی آماده شد', 'success');
      } catch (err) {
        btn.textContent = 'تلاش مجدد · ۳۴ مگابایت';
        showToast(err?.message || 'خطا در دانلود مدل TinyASR', 'error');
      } finally {
        btn.disabled = false;
      }
    });
    $('btn-save-all-settings')?.addEventListener('click', () => {
      const urlVal = $('setting-api-url')?.value?.trim();
      if (urlVal !== undefined && urlVal !== '') {
        AbanAPI.saveConfig({ apiUrl: urlVal });
      }
      const groqVal = $('ai-groq-key-input')?.value?.trim();
      if (groqVal !== undefined && groqVal !== '') {
        AbanAPI.saveGroqApiKey(groqVal);
      }
      const gemVal = $('ai-gemini-key-input')?.value?.trim();
      if (gemVal !== undefined && gemVal !== '') {
        AbanAPI.saveGeminiApiKey(gemVal);
      }
      applyTheme($('setting-dark-mode-toggle')?.checked ? 'dark' : 'light');
      closeSettingsSheet();
      showToast('تنظیمات ذخیره شد', 'success');
    });

    // Variant Picker Bottom Sheet confirm & backdrop
    $('btn-vps-add-to-invoice')?.addEventListener('click', () => {
      const m = computeVpsMath();
      if (!m.item) return;
      if (m.unitPrice <= 0) {
        showToast('لطفاً نرخ معتبر وارد کنید', 'error');
        return;
      }
      const variants = AbanData.getVariantsForProduct(m.name);
      const activeVar = variants.find((v) => v.id === state.vps.variantId) || variants[0];

      addLineToInvoice({
        itemCode: state.vps.productCode,
        baseName: m.name,
        variantLabel: activeVar ? activeVar.label : '',
        holeCount: m.holes,
        ratePerHole: m.isCollector ? m.rate : 0,
        unitPrice: m.unitPrice,
        qty: m.qty,
        discountPercent: m.discountPercent
      });

      closeModal('variant-picker-sheet');
      $('invoice-item-picker')?.classList.add('hidden');
      renderInvoiceBuilder();
      showToast('کالا به فاکتور اضافه شد', 'success');
    });

    // Modal & Bottom Sheet close buttons + backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });
    document.querySelectorAll('.modal-backdrop, .bottom-sheet-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) closeModal(bd.id);
      });
    });

    window.addEventListener('resize', () => {
      if (state.pendingModalInvoice) fitPdfPreviewScale();
    });
  }

  // =========================================================================
  // PUBLIC API FOR «عمو حسابدار» & MIDDLEWARE
  // =========================================================================
  window.AbanApp = {
    getState() {
      return state;
    },
    showToast,
    switchView,
    openOfficialPdfModal,
    fitPdfPreviewScale,
    syncAfterExternalWrite({ mode, refreshInvoiceNumber = false } = {}) {
      if (mode) updateConnectionUI(mode);
      if (refreshInvoiceNumber) computeNextInvoiceNumber();
      renderAllViews();
    },
    async reloadFromBackend(showNotif = false) {
      await loadAllData(showNotif);
    },
    loadInvoiceDraftIntoBuilder({ customerCode, lines = [], fromVoice = false } = {}) {
      if (customerCode) state.invoice.selectedCustomerCode = customerCode;
      if (Array.isArray(lines) && lines.length > 0) {
        state.invoice.lines = lines.map((l) => ({
          itemCode: l.code || l.itemCode || '',
          baseName: l.baseName || l.name || l.itemName || '',
          itemName: l.name || l.itemName || '',
          variantLabel: l.variantLabel || '',
          holeCount: Number(l.holeCount) || 0,
          ratePerHole: Number(l.ratePerHole) || 0,
          customPrice: true,
          unit: 'عدد',
          unitPrice: AbanData.parseAmount(l.unitPrice),
          discountPercent: Math.min(100, Math.max(0, Number(l.discountPercent) || 0)),
          qty: Math.max(1, Number(l.qty ?? l.totalQty ?? 1) || 1)
        }));
      }
      $('voice-draft-banner')?.classList.toggle('hidden', !fromVoice);
      switchView('invoice');
      renderInvoiceBuilder();
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    applyTheme(getSavedTheme());
    bindEvents();
    loadAllData(false);
  });
})();
