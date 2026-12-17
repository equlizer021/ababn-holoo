/**
 * پنل مدیریت و حسابداری آبان کلکتور
 * Main Application Controller (RTL Persian SPA)
 */

(function () {
  'use strict';

  const VIEW_META = {
    dashboard: {
      title: 'داشبورد فرماندهی آبان کلکتور',
      subtitle: 'نمای لحظه‌ای مطالبات، فروش کلکتورهای برنجی و گردش خزانه'
    },
    invoice: {
      title: 'صدور فاکتور و پیش‌فاکتور هوشمند',
      subtitle: 'محاسبه‌گر تخصصی شاخه و حفره کلکتور برنجی با پیش‌نمایش چاپی رسمی'
    },
    deliveries: {
      title: 'فاکتورهای مشتریان و وضعیت تحویل',
      subtitle: 'رهگیری لحظه‌ای ارسال سفارش‌ها، ثبت تحویل یک‌کلیکی و چاپ مجدد فاکتورهای رسمی'
    },
    customers: {
      title: 'دفتر کل و مدیریت مشتریان',
      subtitle: 'پایگاه داده مشتریان، مشاهده ریز فاکتورها، افزودن یادداشت و ثبت دریافتی'
    },
    catalog: {
      title: 'مدیریت نرخ‌نامه و محصولات برنجی',
      subtitle: 'ویرایش لحظه‌ای قیمت کلکتورها و اتصالات + تعدیل درصدی گروهی'
    },
    transactions: {
      title: 'گردش حساب جامع و خروجی نرم‌افزار هلو',
      subtitle: 'دفتر روزنامه کل تراکنش‌ها با قابلیت فیلتر پیشرفته و خروجی استاندارد اکسل / CSV'
    }
  };

  const PERSIAN_MONTHS = {
    '01': 'فروردین',
    '02': 'اردیبهشت',
    '03': 'خرداد',
    '04': 'تیر',
    '05': 'مرداد',
    '06': 'شهریور',
    '07': 'مهر',
    '08': 'آبان',
    '09': 'آذر',
    '10': 'دی',
    '11': 'بهمن',
    '12': 'اسفند'
  };

  const state = {
    mode: 'demo', // 'live' | 'demo'
    currentView: 'dashboard',
    customers: [],
    transactions: [],
    items: [],

    // Security PIN buffer
    pinInput: '',

    // Invoice Builder state
    invoice: {
      docType: 'final', // 'final' | 'proforma'
      selectedCustomerCode: '',
      invoiceNumber: '1105',
      date: AbanData.getTodayJalali(),
      discount: 0,
      shipping: 0,
      notes: '',
      showPrevBalance: true,
      lines: []
    },

    // Customer Invoices & Delivery Tracker Filters
    deliveryFilter: 'all', // 'all' | 'pending' | 'delivered'
    deliveryCustomerFilter: 'all',
    deliverySearch: '',
    justDeliveredTxIdx: null,

    // CRM & Transactions Filters
    customerFilter: 'all',
    customerSearch: '',
    txSearch: '',
    txTypeFilter: 'all',
    txDateFrom: '',
    txDateTo: '',

    // Active Customer Drawer & Expanded Inline Invoice Details
    drawerCustomerCode: null,
    expandedDrawerTxIndices: new Set(),
    addCustomerReturnToInvoice: false,

    // Reprint Modal Active HTML
    reprintActiveHtml: null,

    // Chart.js instances
    charts: {
      salesFlow: null,
      collectorCompare: null
    }
  };

  // =========================================================================
  // UTILITY & TOAST HELPERS
  // =========================================================================
  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function showToast(message, type = 'success') {
    const container = $('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    const iconSvg =
      type === 'error'
        ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#F43F5E" stroke-width="2.3"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>'
        : type === 'info'
        ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#00E5FF" stroke-width="2.3"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
        : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#10B981" stroke-width="2.3"><polyline points="20 6 9 17 4 12"/></svg>';

    toast.innerHTML = `${iconSvg}<span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(-20px)';
      toast.style.transition = 'all 0.28s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3600);
  }

  function isPaymentTransaction(typeStr) {
    const t = String(typeStr || '');
    return (
      t.includes('دریافت') ||
      t.includes('واریز') ||
      t.includes('تسویه') ||
      t.includes('بستانکار') ||
      t.includes('برگشت')
    );
  }

  // Animated Counter (0 -> target over 700ms)
  function animateCounter(el, targetValue, duration = 700) {
    if (!el) return;
    const end = Math.max(0, Math.round(Number(targetValue) || 0));
    const startTime = performance.now();

    function frame(now) {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = Math.round(end * eased);
      el.textContent = AbanData.formatNumber(current, true);
      if (progress < 1) {
        requestAnimationFrame(frame);
      } else {
        el.textContent = AbanData.formatNumber(end, true);
      }
    }

    requestAnimationFrame(frame);
  }

  // =========================================================================
  // 1. SECURITY PIN LOCK SCREEN
  // =========================================================================
  function renderPinDots(isError = false) {
    const targetPin = AbanAPI.getConfig().pin || '1405';
    const dotsContainer = $('pin-dots');
    if (!dotsContainer) return;

    dotsContainer.innerHTML = '';
    const totalDots = Math.max(targetPin.length, 4);
    for (let i = 0; i < totalDots; i++) {
      const dot = document.createElement('span');
      dot.className = 'pin-dot';
      if (i < state.pinInput.length) dot.classList.add('filled');
      if (isError) dot.classList.add('error');
      dotsContainer.appendChild(dot);
    }
  }

  function handlePinDigit(digit) {
    const lockScreen = $('lock-screen');
    if (!lockScreen || lockScreen.classList.contains('unlocked')) return;

    const targetPin = AbanAPI.getConfig().pin || '1405';
    $('lock-error-msg').textContent = '';

    if (state.pinInput.length >= targetPin.length) return;
    state.pinInput += String(digit);
    renderPinDots(false);

    if (state.pinInput.length === targetPin.length) {
      if (state.pinInput === targetPin) {
        sessionStorage.setItem('aban_portal_unlocked', 'true');
        setTimeout(() => {
          lockScreen.classList.add('unlocked');
          state.pinInput = '';
          renderPinDots(false);
        }, 140);
      } else {
        renderPinDots(true);
        $('lock-error-msg').textContent = 'رمز امنیتی اشتباه است. مجدداً تلاش کنید.';
        const card = $('lock-card');
        card.classList.remove('shake');
        void card.offsetWidth;
        card.classList.add('shake');
        setTimeout(() => {
          state.pinInput = '';
          renderPinDots(false);
        }, 520);
      }
    }
  }

  function initLockScreen() {
    const lockScreen = $('lock-screen');
    renderPinDots(false);

    if (sessionStorage.getItem('aban_portal_unlocked') === 'true') {
      lockScreen.classList.add('unlocked');
    }

    document.querySelectorAll('.pin-key').forEach((btn) => {
      btn.addEventListener('click', () => {
        const digit = btn.getAttribute('data-digit');
        const action = btn.getAttribute('data-action');
        if (digit !== null) {
          handlePinDigit(digit);
        } else if (action === 'clear') {
          state.pinInput = '';
          $('lock-error-msg').textContent = '';
          renderPinDots(false);
        } else if (action === 'backspace') {
          state.pinInput = state.pinInput.slice(0, -1);
          $('lock-error-msg').textContent = '';
          renderPinDots(false);
        }
      });
    });

    document.addEventListener('keydown', (e) => {
      if (lockScreen.classList.contains('unlocked')) return;
      const engKey = AbanData.toEnglishDigits(e.key);
      if (/^[0-9]$/.test(engKey)) {
        e.preventDefault();
        handlePinDigit(engKey);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        state.pinInput = state.pinInput.slice(0, -1);
        renderPinDots(false);
      } else if (e.key === 'Escape') {
        state.pinInput = '';
        renderPinDots(false);
      }
    });

    const handleLockApp = () => {
      sessionStorage.removeItem('aban_portal_unlocked');
      state.pinInput = '';
      $('lock-error-msg').textContent = '';
      renderPinDots(false);
      lockScreen.classList.remove('unlocked');
      showToast('پنل با موفقیت قفل شد', 'info');
    };
    $('btn-lock-app')?.addEventListener('click', handleLockApp);
    $('mobile-lock-trigger')?.addEventListener('click', handleLockApp);
  }

  // =========================================================================
  // 2. NAVIGATION & SLIDING ACTIVE INDICATOR PILL
  // =========================================================================
  function updateSidebarPill() {
    const sidebar = $('sidebar');
    if (!sidebar || sidebar.offsetParent === null || window.innerWidth <= 1024) return;
    const activeBtn = document.querySelector('#desktop-nav .nav-btn.active');
    const pill = $('nav-active-pill');
    if (!activeBtn || !pill || activeBtn.offsetHeight === 0) return;
    pill.style.transform = `translateY(${activeBtn.offsetTop}px)`;
    pill.style.height = `${activeBtn.offsetHeight}px`;
  }

  function switchView(viewId) {
    if (!VIEW_META[viewId]) return;
    state.currentView = viewId;

    document.querySelectorAll('#desktop-nav .nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view') === viewId);
    });

    document.querySelectorAll('#mobile-nav .mobile-nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view') === viewId);
    });

    updateSidebarPill();

    $('current-view-title').textContent = VIEW_META[viewId].title;
    $('current-view-subtitle').textContent = VIEW_META[viewId].subtitle;

    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewId}`);
    });

    if (window.innerWidth <= 1024) {
      window.scrollTo(0, 0);
    }

    if (viewId === 'dashboard') {
      renderDashboard();
    } else if (viewId === 'invoice') {
      renderInvoiceBuilder();
    } else if (viewId === 'deliveries') {
      renderDeliveriesView();
    } else if (viewId === 'customers') {
      renderCustomersTable();
    } else if (viewId === 'catalog') {
      renderCatalogCards();
    } else if (viewId === 'transactions') {
      renderTransactionsTable();
    }
  }

  // =========================================================================
  // 3. DATA LOADING & CONNECTION STATUS
  // =========================================================================
  function updateConnectionUI(mode) {
    if (mode !== 'live' && mode !== 'demo') return;
    state.mode = mode;
    const banner = $('demo-banner');
    const dot = $('conn-status-dot');
    const label = $('conn-status-label');

    if (mode === 'demo') {
      banner.classList.remove('hidden');
      document.body.classList.add('has-demo-banner');
      dot.classList.add('demo');
      label.textContent = 'حالت نمایشی (دمو)';
    } else {
      banner.classList.add('hidden');
      document.body.classList.remove('has-demo-banner');
      dot.classList.remove('demo');
      label.textContent = 'متصل به گوگل شیت';
    }
    setTimeout(updateSidebarPill, 50);
  }

  function computeNextInvoiceNumber() {
    let maxInv = 1100;
    state.transactions.forEach((tx) => {
      const desc = AbanData.toEnglishDigits(tx['توضیحات / شماره پیگیری'] || '');
      const match = desc.match(/#(\d{3,6})/);
      if (match) {
        maxInv = Math.max(maxInv, Number(match[1]));
      }
    });
    state.invoice.invoiceNumber = String(maxInv + 1);
    const invInput = $('invoice-number-input');
    if (invInput) invInput.value = state.invoice.invoiceNumber;
  }

  async function loadAllData(showNotification = false) {
    const skeleton = $('skeleton-loader');
    if (skeleton) skeleton.classList.add('loading');

    try {
      const res = await AbanAPI.getAll();
      state.customers = res.customers || [];
      state.transactions = (res.transactions || []).map((t, i) => ({
        ...t,
        _rowIndex: typeof t._rowIndex === 'number' ? t._rowIndex : i
      }));
      state.items = res.items || [];

      updateConnectionUI(res.mode);
      computeNextInvoiceNumber();

      if (state.invoice.lines.length === 0 && state.items.length > 0) {
        addDefaultInvoiceLine();
      }

      if (!state.invoice.selectedCustomerCode && state.customers.length > 0) {
        selectInvoiceCustomer(state.customers[0]['کد مشتری']);
      }

      renderAllViews();

      if (showNotification) {
        if (res.mode === 'live') {
          showToast('اطلاعات با موفقیت از گوگل شیت همگام‌سازی شد', 'success');
        } else {
          showToast('حالت نمایشی فعال است (نمونه داده‌های آبان کلکتور)', 'info');
        }
      }
    } finally {
      if (skeleton) skeleton.classList.remove('loading');
    }
  }

  function renderAllViews() {
    renderDashboard();
    renderInvoiceBuilder();
    renderDeliveriesView();
    renderCustomersTable();
    renderCatalogCards();
    renderTransactionsTable();
    if (state.drawerCustomerCode) {
      renderCustomerDrawer(state.drawerCustomerCode);
    }
  }

  // =========================================================================
  // 4. MODULE 1: EXECUTIVE DASHBOARD & CHARTS
  // =========================================================================
  function analyzeCollectorPortsFromTransactions() {
    let ports1Inch = 0;
    let ports125Inch = 0;

    state.transactions.forEach((tx) => {
      if (isPaymentTransaction(tx['نوع تراکنش'])) return;
      const rawDesc = AbanData.toEnglishDigits(tx['توضیحات / شماره پیگیری'] || '');

      const segments = rawDesc.split(/[|،+,]/);
      segments.forEach((seg) => {
        if (seg.includes('یادداشت')) return;
        const equalMatch = seg.match(/=\s*(\d+)\s*حفره/);
        const directMatch = seg.match(/(\d+)\s*حفره/);
        let ports = 0;
        if (equalMatch) {
          ports = Number(equalMatch[1]);
        } else if (directMatch) {
          ports = Number(directMatch[1]);
        }
        if (ports > 0) {
          if (seg.includes('چهارم') || seg.includes('1/4') || seg.includes('1.25') || seg.includes('۱¼')) {
            ports125Inch += ports;
          } else {
            ports1Inch += ports;
          }
        }
      });
    });

    if (ports1Inch === 0 && ports125Inch === 0 && state.transactions.length > 0) {
      ports1Inch = 420;
      ports125Inch = 260;
    }

    return {
      ports1Inch,
      ports125Inch,
      totalPorts: ports1Inch + ports125Inch
    };
  }

  function renderDashboard() {
    const totalReceivables = state.customers.reduce((sum, c) => {
      const debt = AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']);
      return debt > 0 ? sum + debt : sum;
    }, 0);

    const debtorCount = state.customers.filter(
      (c) => AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']) > 0
    ).length;

    const invoiceTxs = state.transactions.filter(
      (t) => !isPaymentTransaction(t['نوع تراکنش']) && t['نوع تراکنش'] !== 'مانده اول دوره'
    );
    const totalSales = invoiceTxs.reduce((sum, t) => sum + AbanData.parseAmount(t['مبلغ (تومان)']), 0);

    const { ports1Inch, ports125Inch, totalPorts } = analyzeCollectorPortsFromTransactions();
    const activeCustomers = state.customers.length;

    animateCounter($('kpi-receivables'), totalReceivables, 700);
    animateCounter($('kpi-sales'), totalSales, 700);
    animateCounter($('kpi-ports'), totalPorts, 700);
    animateCounter($('kpi-customers'), activeCustomers, 700);

    $('kpi-receivables-sub').textContent = `از مجموع ${AbanData.toPersianDigits(debtorCount)} مشتری دارای مانده بدهکار`;
    $('kpi-sales-sub').textContent = `طی ${AbanData.toPersianDigits(invoiceTxs.length)} فاکتور فروش ثبت‌شده`;
    $('kpi-ports-sub').textContent = `۱ اینچ: ${AbanData.formatNumber(ports1Inch)} | ۱¼ اینچ: ${AbanData.formatNumber(ports125Inch)} حفره`;
    $('kpi-customers-sub').textContent = `${AbanData.toPersianDigits(activeCustomers - debtorCount)} مشتری تسویه کامل`;

    const topDebtors = [...state.customers]
      .sort(
        (a, b) =>
          AbanData.parseAmount(b['مانده بدهی فعلی (تومان)']) -
          AbanData.parseAmount(a['مانده بدهی فعلی (تومان)'])
      )
      .slice(0, 5);

    const debtorsEl = $('top-debtors-list');
    if (topDebtors.length === 0) {
      debtorsEl.innerHTML = `<div style="color:var(--text-muted);text-align:center;padding:24px;">مشتری بدهکاری ثبت نشده است</div>`;
    } else {
      debtorsEl.innerHTML = topDebtors
        .map((c, idx) => {
          const debt = AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']);
          const badgeClass = debt > 0 ? 'badge-rose' : 'badge-emerald';
          const debtText = debt > 0 ? AbanData.formatToman(debt) : 'تسویه شده';
          return `
            <div class="list-item-row clickable" data-open-customer="${escapeHtml(c['کد مشتری'])}">
              <div class="row-main">
                <span class="rank-circle">${AbanData.toPersianDigits(idx + 1)}</span>
                <div style="min-width:0;">
                  <div class="row-title">${escapeHtml(c['نام مشتری'])}</div>
                  <div class="row-meta">${escapeHtml(c['کد مشتری'])} • آخرین گردش: ${AbanData.toPersianDigits(c['تاریخ آخرین تراکنش'])}</div>
                </div>
              </div>
              <div class="row-end">
                <span class="badge ${badgeClass}">${debtText}</span>
              </div>
            </div>
          `;
        })
        .join('');
    }

    const latestTxs = [...state.transactions].slice(-5).reverse();
    const latestEl = $('latest-transactions-list');
    if (latestTxs.length === 0) {
      latestEl.innerHTML = `<div style="color:var(--text-muted);text-align:center;padding:24px;">تراکنشی ثبت نشده است</div>`;
    } else {
      latestEl.innerHTML = latestTxs
        .map((tx) => {
          const isPay = isPaymentTransaction(tx['نوع تراکنش']);
          const badgeClass = isPay ? 'badge-emerald' : 'badge-brass';
          const sign = isPay ? '−' : '+';
          const matchedCustomer = state.customers.find((c) => c['نام مشتری'] === tx['نام مشتری']);
          const custAttr = matchedCustomer ? `data-open-customer="${escapeHtml(matchedCustomer['کد مشتری'])}"` : '';
          const { cleanSummary } = AbanData.parseCleanDescriptionAndNotes(tx['توضیحات / شماره پیگیری']);

          return `
            <div class="list-item-row ${matchedCustomer ? 'clickable' : ''}" ${custAttr}>
              <div class="row-main">
                <span class="badge ${badgeClass}">${escapeHtml(tx['نوع تراکنش'])}</span>
                <div style="min-width:0;">
                  <div class="row-title">${escapeHtml(tx['نام مشتری'])}</div>
                  <div class="row-meta">${AbanData.toPersianDigits(tx['تاریخ'])} • ${escapeHtml(cleanSummary)}</div>
                </div>
              </div>
              <div class="row-end" style="font-weight:800; color:${isPay ? 'var(--emerald)' : 'var(--brass-bright)'};">
                ${sign} ${AbanData.formatToman(tx['مبلغ (تومان)'])}
              </div>
            </div>
          `;
        })
        .join('');
    }

    document.querySelectorAll('#view-dashboard [data-open-customer]').forEach((row) => {
      row.addEventListener('click', () => {
        openCustomerDrawer(row.getAttribute('data-open-customer'));
      });
    });

    renderDashboardCharts(ports1Inch, ports125Inch);
  }

  function renderDashboardCharts(ports1Inch, ports125Inch) {
    if (typeof window.Chart === 'undefined') {
      setTimeout(() => renderDashboardCharts(ports1Inch, ports125Inch), 250);
      return;
    }

    Chart.defaults.font.family = "'Vazirmatn', sans-serif";
    Chart.defaults.color = '#9AA5B8';

    const monthBuckets = {};
    state.transactions.forEach((tx) => {
      const dateStr = AbanData.toEnglishDigits(tx['تاریخ'] || '');
      const parts = dateStr.split('/');
      const monthKey = parts.length >= 2 ? `${parts[0]}/${parts[1].padStart(2, '0')}` : '1405/09';
      if (!monthBuckets[monthKey]) {
        monthBuckets[monthKey] = { sales: 0, payments: 0 };
      }
      const amtMillion = AbanData.parseAmount(tx['مبلغ (تومان)']) / 1000000;
      if (isPaymentTransaction(tx['نوع تراکنش'])) {
        monthBuckets[monthKey].payments += amtMillion;
      } else if (tx['نوع تراکنش'] !== 'مانده اول دوره') {
        monthBuckets[monthKey].sales += amtMillion;
      }
    });

    const sortedMonths = Object.keys(monthBuckets).sort().slice(-6);
    const monthLabels = sortedMonths.map((mk) => {
      const m = mk.split('/')[1];
      return PERSIAN_MONTHS[m] || AbanData.toPersianDigits(mk);
    });
    const salesData = sortedMonths.map((mk) => Number(monthBuckets[mk].sales.toFixed(2)));
    const paymentData = sortedMonths.map((mk) => Number(monthBuckets[mk].payments.toFixed(2)));

    const salesCtx = $('salesFlowChart');
    if (salesCtx) {
      if (state.charts.salesFlow) state.charts.salesFlow.destroy();
      state.charts.salesFlow = new Chart(salesCtx, {
        type: 'bar',
        data: {
          labels: monthLabels,
          datasets: [
            {
              label: 'فروش فاکتور شده (میلیون تومان)',
              data: salesData,
              backgroundColor: 'rgba(212, 175, 55, 0.78)',
              borderColor: '#E6C252',
              borderWidth: 1.5,
              borderRadius: 8,
              barPercentage: 0.65
            },
            {
              label: 'دریافتی و تسویه (میلیون تومان)',
              data: paymentData,
              backgroundColor: 'rgba(0, 229, 255, 0.65)',
              borderColor: '#00E5FF',
              borderWidth: 1.5,
              borderRadius: 8,
              barPercentage: 0.65
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              position: 'top',
              labels: { color: '#E2E8F0', usePointStyle: true, padding: 16 }
            },
            tooltip: {
              rtl: true,
              backgroundColor: 'rgba(14, 18, 28, 0.95)',
              borderColor: 'rgba(212, 175, 55, 0.45)',
              borderWidth: 1,
              callbacks: {
                label: (ctx) =>
                  ` ${ctx.dataset.label}: ${AbanData.toPersianDigits(ctx.parsed.y)} میلیون تومان`
              }
            }
          },
          scales: {
            x: {
              grid: { color: 'rgba(255, 255, 255, 0.04)' }
            },
            y: {
              beginAtZero: true,
              grid: { color: 'rgba(255, 255, 255, 0.06)' },
              ticks: {
                callback: (v) => AbanData.toPersianDigits(v)
              }
            }
          }
        }
      });
    }

    const compareCtx = $('collectorCompareChart');
    if (compareCtx) {
      if (state.charts.collectorCompare) state.charts.collectorCompare.destroy();
      state.charts.collectorCompare = new Chart(compareCtx, {
        type: 'doughnut',
        data: {
          labels: ['کلکتور یک اینچ (P-101)', 'کلکتور یک و یک چهارم اینچ (P-102)'],
          datasets: [
            {
              data: [ports1Inch, ports125Inch],
              backgroundColor: ['rgba(212, 175, 55, 0.86)', 'rgba(0, 229, 255, 0.82)'],
              borderColor: ['#111622', '#111622'],
              borderWidth: 3,
              hoverOffset: 8
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '66%',
          plugins: {
            legend: {
              position: 'bottom',
              labels: { color: '#E2E8F0', usePointStyle: true, padding: 16 }
            },
            tooltip: {
              rtl: true,
              backgroundColor: 'rgba(14, 18, 28, 0.95)',
              borderColor: 'rgba(0, 229, 255, 0.45)',
              borderWidth: 1,
              callbacks: {
                label: (ctx) =>
                  ` ${ctx.label}: ${AbanData.formatNumber(ctx.parsed)} حفره`
              }
            }
          }
        }
      });
    }
  }

  // =========================================================================
  // 5. MODULE 2: SMART INVOICE & PROFORMA BUILDER
  // =========================================================================
  function createLineFromItem(item) {
    const isPort = item['واحد'] === 'حفره';
    return {
      id: 'L-' + Math.random().toString(36).slice(2, 9),
      itemCode: item['کد کالا'],
      itemName: item['نام کالا / خدمات'],
      unit: item['واحد'],
      unitPrice: AbanData.parseAmount(item['قیمت واحد (تومان)']),
      branches: isPort ? 10 : 1,
      portsPerBranch: isPort ? 7 : 1,
      qty: isPort ? 70 : 10
    };
  }

  function addDefaultInvoiceLine() {
    const firstItem = state.items[0] || AbanData.getCoreDefaultItems()[0];
    state.invoice.lines.push(createLineFromItem(firstItem));
  }

  function selectInvoiceCustomer(customerCode) {
    state.invoice.selectedCustomerCode = customerCode;
    const cust = state.customers.find((c) => c['کد مشتری'] === customerCode);
    const searchInput = $('invoice-customer-search');
    if (searchInput && cust) {
      searchInput.value = `${cust['نام مشتری']} (${cust['کد مشتری']})`;
    }
    renderLiveInvoicePreview();
  }

  function renderCustomerDropdownOptions(query = '') {
    const dropdown = $('invoice-customer-dropdown');
    if (!dropdown) return;

    const q = AbanData.toEnglishDigits(query.trim()).toLowerCase();
    const filtered = state.customers.filter((c) => {
      if (!q) return true;
      return (
        c['نام مشتری'].toLowerCase().includes(q) ||
        c['کد مشتری'].toLowerCase().includes(q) ||
        AbanData.toEnglishDigits(c['شماره تماس']).includes(q)
      );
    });

    if (filtered.length === 0) {
      dropdown.innerHTML = `<div style="padding:12px 14px; color:var(--text-muted); font-size:0.83rem;">مشتری یافت نشد — از دکمه «+ مشتری جدید» استفاده کنید</div>`;
      return;
    }

    dropdown.innerHTML = filtered
      .map((c) => {
        const debt = AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']);
        return `
          <div class="searchable-option" data-pick-customer="${escapeHtml(c['کد مشتری'])}">
            <div>
              <strong>${escapeHtml(c['نام مشتری'])}</strong>
              <span style="color:var(--text-secondary); font-size:0.76rem; margin-right:6px;">(${escapeHtml(c['کد مشتری'])})</span>
            </div>
            <span class="badge ${debt > 0 ? 'badge-rose' : 'badge-emerald'}">
              ${debt > 0 ? AbanData.formatToman(debt) : 'تسویه'}
            </span>
          </div>
        `;
      })
      .join('');

    dropdown.querySelectorAll('[data-pick-customer]').forEach((opt) => {
      opt.addEventListener('click', () => {
        const code = opt.getAttribute('data-pick-customer');
        selectInvoiceCustomer(code);
        dropdown.classList.remove('open');
      });
    });
  }

  function renderInvoiceBuilder() {
    const invDateEl = $('invoice-date-input');
    if (invDateEl && !invDateEl.value) {
      invDateEl.value = state.invoice.date;
    }

    const cust = state.customers.find((c) => c['کد مشتری'] === state.invoice.selectedCustomerCode);
    const searchInput = $('invoice-customer-search');
    if (cust && searchInput && document.activeElement !== searchInput) {
      searchInput.value = `${cust['نام مشتری']} (${cust['کد مشتری']})`;
    }

    const isFinal = state.invoice.docType === 'final';
    $('mode-btn-final').className = `mode-tab ${isFinal ? 'active-final' : ''}`;
    $('mode-btn-proforma').className = `mode-tab ${!isFinal ? 'active-proforma' : ''}`;
    $('btn-submit-invoice-label').textContent = isFinal
      ? 'ثبت قطعی فاکتور در گوگل شیت'
      : 'چاپ و دریافت PDF پیش‌فاکتور (بدون ثبت بدهی)';

    const container = $('invoice-lines-container');
    if (!container) return;

    container.innerHTML = state.invoice.lines
      .map((line, idx) => {
        const isPort = line.unit === 'حفره';
        const effectiveQty = isPort
          ? Math.max(0, Number(line.branches) || 0) * Math.max(0, Number(line.portsPerBranch) || 0)
          : Math.max(0, Number(line.qty) || 0);
        const rowSum = effectiveQty * (Number(line.unitPrice) || 0);

        const optionsHtml = state.items
          .map(
            (it) => `
            <option value="${escapeHtml(it['کد کالا'])}" ${it['کد کالا'] === line.itemCode ? 'selected' : ''}>
              ${escapeHtml(it['نام کالا / خدمات'])} (${escapeHtml(it['واحد'])} - ${AbanData.formatNumber(it['قیمت واحد (تومان)'])} ت)
            </option>
          `
          )
          .join('');

        return `
          <div class="invoice-line-card ${isPort ? 'is-collector-port' : ''}" data-line-id="${line.id}">
            <div class="line-top-row">
              <div class="form-group">
                <label class="form-label">ردیف ${AbanData.toPersianDigits(idx + 1)} — انتخاب کالا</label>
                <select class="select-control line-item-select" data-idx="${idx}">
                  ${optionsHtml}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label">قیمت واحد (${escapeHtml(line.unit)} / تومان)</label>
                <input
                  type="number"
                  class="input-control line-price-input"
                  data-idx="${idx}"
                  value="${line.unitPrice}"
                  min="0"
                  step="1000"
                />
              </div>
              <button
                type="button"
                class="btn btn-danger-ghost btn-icon line-remove-btn"
                data-idx="${idx}"
                title="حذف ردیف"
                ${state.invoice.lines.length === 1 ? 'disabled style="opacity:0.4;cursor:not-allowed;"' : ''}
              >✕</button>
            </div>

            ${
              isPort
                ? `
              <div class="line-calc-row">
                <div class="form-group">
                  <label class="form-label">تعداد شاخه</label>
                  <input
                    type="number"
                    class="input-control line-branches-input"
                    data-idx="${idx}"
                    value="${line.branches}"
                    min="1"
                  />
                </div>
                <div class="form-group">
                  <label class="form-label">تعداد حفره هر شاخه (مثلاً ۷)</label>
                  <input
                    type="number"
                    class="input-control line-ports-input"
                    data-idx="${idx}"
                    value="${line.portsPerBranch}"
                    min="1"
                  />
                </div>
                <div class="port-formula-chip" data-formula-idx="${idx}">
                  <span>کل حفره:</span>
                  <span>${AbanData.toPersianDigits(line.branches)} × ${AbanData.toPersianDigits(line.portsPerBranch)} = ${AbanData.formatNumber(effectiveQty)} حفره</span>
                </div>
              </div>
            `
                : `
              <div class="line-calc-row single-unit">
                <div class="form-group">
                  <label class="form-label">تعداد (${escapeHtml(line.unit)})</label>
                  <input
                    type="number"
                    class="input-control line-qty-input"
                    data-idx="${idx}"
                    value="${line.qty}"
                    min="1"
                  />
                </div>
                <div style="font-size:0.79rem; color:var(--text-secondary); padding-bottom:10px;">
                  محاسبه مستقیم بر اساس تعداد ${escapeHtml(line.unit)} × قیمت واحد
                </div>
              </div>
            `
            }

            <div class="line-total-strip">
              <span style="color:var(--text-secondary);">جمع ردیف (${AbanData.formatNumber(effectiveQty)} ${escapeHtml(line.unit)}):</span>
              <span class="line-total-amount" data-rowsum-idx="${idx}">${AbanData.formatToman(rowSum)}</span>
            </div>
          </div>
        `;
      })
      .join('');

    container.querySelectorAll('.line-item-select').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        const idx = Number(e.target.getAttribute('data-idx'));
        const picked = state.items.find((it) => it['کد کالا'] === e.target.value);
        if (picked) {
          state.invoice.lines[idx] = createLineFromItem(picked);
          renderInvoiceBuilder();
        }
      });
    });

    container.querySelectorAll('.line-price-input').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const idx = Number(e.target.getAttribute('data-idx'));
        state.invoice.lines[idx].unitPrice = Math.max(0, Number(e.target.value) || 0);
        updateSingleLineCalculatedUI(idx);
        renderLiveInvoicePreview();
      });
    });

    container.querySelectorAll('.line-branches-input').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const idx = Number(e.target.getAttribute('data-idx'));
        state.invoice.lines[idx].branches = Math.max(0, Number(e.target.value) || 0);
        updateSingleLineCalculatedUI(idx);
        renderLiveInvoicePreview();
      });
    });

    container.querySelectorAll('.line-ports-input').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const idx = Number(e.target.getAttribute('data-idx'));
        state.invoice.lines[idx].portsPerBranch = Math.max(0, Number(e.target.value) || 0);
        updateSingleLineCalculatedUI(idx);
        renderLiveInvoicePreview();
      });
    });

    container.querySelectorAll('.line-qty-input').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const idx = Number(e.target.getAttribute('data-idx'));
        state.invoice.lines[idx].qty = Math.max(0, Number(e.target.value) || 0);
        updateSingleLineCalculatedUI(idx);
        renderLiveInvoicePreview();
      });
    });

    container.querySelectorAll('.line-remove-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.invoice.lines.length <= 1) return;
        const idx = Number(btn.getAttribute('data-idx'));
        state.invoice.lines.splice(idx, 1);
        renderInvoiceBuilder();
      });
    });

    renderLiveInvoicePreview();
  }

  function updateSingleLineCalculatedUI(idx) {
    const line = state.invoice.lines[idx];
    if (!line) return;
    const isPort = line.unit === 'حفره';
    const effectiveQty = isPort
      ? Math.max(0, Number(line.branches) || 0) * Math.max(0, Number(line.portsPerBranch) || 0)
      : Math.max(0, Number(line.qty) || 0);
    const rowSum = effectiveQty * (Number(line.unitPrice) || 0);

    const formulaEl = document.querySelector(`[data-formula-idx="${idx}"]`);
    if (formulaEl) {
      formulaEl.innerHTML = `
        <span>کل حفره:</span>
        <span>${AbanData.toPersianDigits(line.branches)} × ${AbanData.toPersianDigits(line.portsPerBranch)} = ${AbanData.formatNumber(effectiveQty)} حفره</span>
      `;
    }
    const sumEl = document.querySelector(`[data-rowsum-idx="${idx}"]`);
    if (sumEl) {
      sumEl.textContent = AbanData.formatToman(rowSum);
    }
  }

  function calculateInvoiceTotals() {
    let subtotal = 0;
    let totalPortsInInvoice = 0;

    const computedLines = state.invoice.lines.map((line) => {
      const isPort = line.unit === 'حفره';
      const effectiveQty = isPort
        ? Math.max(0, Number(line.branches) || 0) * Math.max(0, Number(line.portsPerBranch) || 0)
        : Math.max(0, Number(line.qty) || 0);
      const rowTotal = effectiveQty * (Number(line.unitPrice) || 0);
      subtotal += rowTotal;
      if (isPort) totalPortsInInvoice += effectiveQty;
      return {
        ...line,
        isPort,
        effectiveQty,
        rowTotal
      };
    });

    const discount = Math.max(0, AbanData.parseAmount($('invoice-discount-input')?.value || 0));
    const shipping = Math.max(0, AbanData.parseAmount($('invoice-shipping-input')?.value || 0));
    const invoicePayable = Math.max(0, subtotal - discount + shipping);

    const cust = state.customers.find((c) => c['کد مشتری'] === state.invoice.selectedCustomerCode);
    const prevBalance = cust ? AbanData.parseAmount(cust['مانده بدهی فعلی (تومان)']) : 0;
    const grandTotalWithDebt = invoicePayable + prevBalance;

    return {
      computedLines,
      subtotal,
      discount,
      shipping,
      invoicePayable,
      prevBalance,
      grandTotalWithDebt,
      totalPortsInInvoice,
      customer: cust
    };
  }

  function renderLiveInvoicePreview() {
    const previewContainer = $('live-invoice-preview');
    const printMount = $('dedicated-print-mount');
    if (!previewContainer) return;

    const calc = calculateInvoiceTotals();
    const isFinal = state.invoice.docType === 'final';
    const invNum = $('invoice-number-input')?.value || state.invoice.invoiceNumber;
    const invDate = $('invoice-date-input')?.value || AbanData.getTodayJalali();
    const notes = $('invoice-notes-input')?.value || '';
    const showPrev = $('invoice-show-prev-balance')?.checked ?? true;

    const rowsHtml = calc.computedLines
      .map((line, i) => {
        const detailText = line.isPort
          ? `${escapeHtml(line.itemName)} <span style="font-size:0.74rem;color:#374151;">(${AbanData.toPersianDigits(line.branches)} شاخه × ${AbanData.toPersianDigits(line.portsPerBranch)} حفره)</span>`
          : escapeHtml(line.itemName);

        return `
          <tr>
            <td style="text-align:center;">${AbanData.toPersianDigits(i + 1)}</td>
            <td><strong>${detailText}</strong></td>
            <td style="text-align:center;">${AbanData.formatNumber(line.effectiveQty)} ${escapeHtml(line.unit)}</td>
            <td>${AbanData.formatNumber(line.unitPrice)}</td>
            <td><strong>${AbanData.formatNumber(line.rowTotal)}</strong></td>
          </tr>
        `;
      })
      .join('');

    const paperHtml = `
      <div class="official-invoice-paper" id="official-print-sheet">
        <div class="paper-header">
          <div class="paper-brand">
            <h3>گروه صنعتی و تولیدی آبان کلکتور</h3>
            <p>تولید و پخش تخصصی کلکتورهای برنجی و اتصالات تاسیساتی استاندارد</p>
          </div>
          <div class="paper-meta">
            <span class="paper-doc-badge ${isFinal ? '' : 'proforma'}">
              ${isFinal ? 'فاکتور رسمی فروش' : 'پیش‌فاکتور فروش (اعتبار ۴۸ ساعت)'}
            </span>
            <div>شماره سند: <strong>${AbanData.toPersianDigits(invNum)}</strong></div>
            <div>تاریخ صدور: <strong>${AbanData.toPersianDigits(invDate)}</strong></div>
          </div>
        </div>

        <div class="paper-customer-box">
          <div>خریدار محترم: <strong>${escapeHtml(calc.customer ? calc.customer['نام مشتری'] : '— انتخاب نشده —')}</strong></div>
          <div>کد اشتراک: <strong>${escapeHtml(calc.customer ? calc.customer['کد مشتری'] : '—')}</strong></div>
          <div>تلفن: <strong dir="ltr">${AbanData.toPersianDigits(calc.customer ? calc.customer['شماره تماس'] : '—')}</strong></div>
        </div>

        <div class="table-responsive">
          <table class="paper-table">
            <thead>
              <tr>
                <th style="width:38px; text-align:center;">ردیف</th>
                <th>شرح کالا و مشخصات فنی (شاخه / حفره)</th>
                <th style="width:92px; text-align:center;">مقدار کل</th>
                <th style="width:105px;">فی واحد (تومان)</th>
                <th style="width:120px;">مبلغ کل (تومان)</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>

        <div class="paper-totals-grid">
          <div class="paper-notes">
            <strong>توضیحات و شرایط تسویه:</strong>
            <div style="margin-top:4px;">
              ${notes ? escapeHtml(notes) : 'کلیه اقلام برنجی دارای ضمانت اصالت آلیاژ و تست آب‌بندی آبان کلکتور می‌باشند.'}
            </div>
            ${
              calc.totalPortsInInvoice > 0
                ? `<div style="margin-top:6px; font-weight:700; color:#1F2937;">جمع کل حفره‌های کلکتور در این فاکتور: ${AbanData.formatNumber(calc.totalPortsInInvoice)} حفره</div>`
                : ''
            }
          </div>

          <table class="paper-sum-table">
            <tr>
              <td>جمع اقلام فاکتور:</td>
              <td style="text-align:left; font-weight:700;">${AbanData.formatToman(calc.subtotal)}</td>
            </tr>
            ${
              calc.discount > 0
                ? `<tr>
                    <td style="color:#059669;">کسر می‌شود (تخفیف):</td>
                    <td style="text-align:left; color:#059669; font-weight:700;">${AbanData.formatToman(calc.discount)}</td>
                   </tr>`
                : ''
            }
            ${
              calc.shipping > 0
                ? `<tr>
                    <td>هزینه ارسال و خدمات:</td>
                    <td style="text-align:left; font-weight:700;">${AbanData.formatToman(calc.shipping)}</td>
                   </tr>`
                : ''
            }
            <tr class="${!showPrev || !isFinal ? 'grand-row' : ''}">
              <td><strong>مبلغ خالص این فاکتور:</strong></td>
              <td style="text-align:left;"><strong>${AbanData.formatToman(calc.invoicePayable)}</strong></td>
            </tr>
            ${
              showPrev && isFinal
                ? `
                <tr>
                  <td>مانده حساب قبلی:</td>
                  <td style="text-align:left; font-weight:700;">${AbanData.formatToman(calc.prevBalance)}</td>
                </tr>
                <tr class="grand-row">
                  <td>مانده کل قابل پرداخت:</td>
                  <td style="text-align:left;">${AbanData.formatToman(calc.grandTotalWithDebt)}</td>
                </tr>
              `
                : ''
            }
          </table>
        </div>

        <div class="paper-signatures">
          <span>مهر و امضای فروشنده (آبان کلکتور)</span>
          <span>مهر و امضای خریدار / تحویل‌گیرنده</span>
        </div>
      </div>
    `;

    previewContainer.innerHTML = paperHtml;
    if (printMount && !state.reprintActiveHtml) {
      printMount.innerHTML = paperHtml;
    }
  }

  async function submitInvoiceAction() {
    const calc = calculateInvoiceTotals();

    if (!calc.customer) {
      showToast('لطفاً ابتدا مشتری را انتخاب یا تعریف کنید', 'error');
      return;
    }
    if (calc.invoicePayable <= 0) {
      showToast('مبلغ فاکتور باید بیشتر از صفر باشد', 'error');
      return;
    }

    if (state.invoice.docType === 'proforma') {
      state.reprintActiveHtml = null;
      renderLiveInvoicePreview();
      showToast('پیش‌فاکتور آماده چاپ است (بدون تغییر در بدهی مشتری)', 'info');
      window.print();
      return;
    }

    const invNum = ($('invoice-number-input')?.value || state.invoice.invoiceNumber).trim();
    const invDate = AbanData.toEnglishDigits(($('invoice-date-input')?.value || AbanData.getTodayJalali()).trim());
    const notes = ($('invoice-notes-input')?.value || '').trim();

    const lineSummaries = calc.computedLines.map((l) => {
      if (l.isPort) {
        return `${l.itemName} (${AbanData.toPersianDigits(l.branches)} شاخه × ${AbanData.toPersianDigits(l.portsPerBranch)} حفره = ${l.effectiveQty} حفره)`;
      }
      return `${l.itemName} (${AbanData.toPersianDigits(l.effectiveQty)} ${l.unit})`;
    });

    const description = `فاکتور #${invNum} | ${lineSummaries.join(' + ')}${notes ? ' | یادداشت (' + AbanData.toPersianDigits(invDate) + '): ' + notes : ''}`;

    const btn = $('btn-submit-invoice');
    btn.disabled = true;

    try {
      const res = await AbanAPI.recordTransaction(
        {
          customerCode: calc.customer['کد مشتری'],
          type: 'فاکتور فروش',
          amount: calc.invoicePayable,
          description,
          date: invDate
        },
        state
      );

      calc.customer['مانده بدهی فعلی (تومان)'] = res.newBalance;
      calc.customer['تاریخ آخرین تراکنش'] = invDate;
      res.transaction._rowIndex = state.transactions.length;
      state.transactions.push(res.transaction);

      updateConnectionUI(res.mode);
      computeNextInvoiceNumber();

      showToast(
        `فاکتور #${AbanData.toPersianDigits(invNum)} به مبلغ ${AbanData.formatToman(calc.invoicePayable)} ثبت شد و به بخش «فاکتورهای مشتریان» اضافه گردید`,
        'success'
      );

      renderAllViews();
    } catch (err) {
      showToast('خطا در ثبت فاکتور: ' + (err.message || ''), 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // =========================================================================
  // 5.5. OFFICIAL REPRINT BUILDER FOR HISTORICAL INVOICES & TRANSACTIONS
  // =========================================================================
  function buildHistoricalInvoicePaperHtml(tx, txArrayIndex) {
    const cust = state.customers.find((c) => c['نام مشتری'] === tx['نام مشتری']);
    const isInvoice = AbanData.isInvoiceTransaction(tx);
    const docCode = isInvoice
      ? AbanData.extractInvoiceCode(tx, txArrayIndex)
      : `DOC-${1001 + txArrayIndex}`;
    const deliveryInfo = AbanData.parseDeliveryStatus(tx);
    const { cleanSummary, notes } = AbanData.parseCleanDescriptionAndNotes(tx['توضیحات / شماره پیگیری']);
    const lines = isInvoice
      ? AbanData.reconstructInvoiceLines(tx, state.items)
      : [
          {
            itemName: `${tx['نوع تراکنش']} — ${cleanSummary}`,
            qtyText: '۱ سند',
            unitPriceFormatted: AbanData.formatNumber(tx['مبلغ (تومان)']),
            rowTotalFormatted: AbanData.formatNumber(tx['مبلغ (تومان)'])
          }
        ];

    const rowsHtml = lines
      .map(
        (l, idx) => `
        <tr>
          <td style="text-align:center;">${AbanData.toPersianDigits(idx + 1)}</td>
          <td><strong>${escapeHtml(l.itemName)}</strong></td>
          <td style="text-align:center;">${escapeHtml(l.qtyText)}</td>
          <td>${escapeHtml(l.unitPriceFormatted)}</td>
          <td><strong>${escapeHtml(l.rowTotalFormatted)}</strong></td>
        </tr>
      `
      )
      .join('');

    const notesBlockHtml = notes.length
      ? notes.map((n) => `<div style="margin-top:3px;">• ${escapeHtml(n)}</div>`).join('')
      : `<div style="margin-top:3px;">${escapeHtml(cleanSummary)}</div>`;

    const deliveryLineHtml = isInvoice
      ? `<div style="margin-top:6px; font-weight:800; color:${deliveryInfo.delivered ? '#047857' : '#B45309'};">
          وضعیت تحویل کالا: ${
            deliveryInfo.delivered
              ? `تحویل داده شد ✅ ${deliveryInfo.timestamp ? '(' + AbanData.toPersianDigits(deliveryInfo.timestamp) + ')' : ''}`
              : 'در انتظار ارسال / تحویل'
          }
         </div>`
      : '';

    return `
      <div class="official-invoice-paper">
        <div class="paper-header">
          <div class="paper-brand">
            <h3>گروه صنعتی و تولیدی آبان کلکتور</h3>
            <p>تولید و پخش تخصصی کلکتورهای برنجی و اتصالات تاسیساتی استاندارد</p>
          </div>
          <div class="paper-meta">
            <span class="paper-doc-badge">
              ${isInvoice ? 'فاکتور رسمی فروش (نسخه المثنی)' : escapeHtml(tx['نوع تراکنش'])}
            </span>
            <div>شماره سند: <strong dir="ltr">${escapeHtml(docCode)}</strong></div>
            <div>تاریخ ثبت: <strong>${AbanData.toPersianDigits(tx['تاریخ'])}</strong></div>
          </div>
        </div>

        <div class="paper-customer-box">
          <div>طرف حساب: <strong>${escapeHtml(tx['نام مشتری'])}</strong></div>
          <div>کد مشتری: <strong>${escapeHtml(cust ? cust['کد مشتری'] : '—')}</strong></div>
          <div>تلفن: <strong dir="ltr">${AbanData.toPersianDigits(cust ? cust['شماره تماس'] : '—')}</strong></div>
        </div>

        <div class="table-responsive">
          <table class="paper-table">
            <thead>
              <tr>
                <th style="width:38px; text-align:center;">ردیف</th>
                <th>شرح کالا / خدمات و مشخصات فنی</th>
                <th style="width:95px; text-align:center;">مقدار</th>
                <th style="width:110px;">فی واحد (تومان)</th>
                <th style="width:125px;">مبلغ (تومان)</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>

        <div class="paper-totals-grid">
          <div class="paper-notes">
            <strong>شرح سند و یادداشت‌های ثبت‌شده:</strong>
            ${notesBlockHtml}
            ${deliveryLineHtml}
          </div>

          <table class="paper-sum-table">
            <tr>
              <td>مبلغ این سند:</td>
              <td style="text-align:left; font-weight:800;">${AbanData.formatToman(tx['مبلغ (تومان)'])}</td>
            </tr>
            <tr>
              <td>مانده حساب قبلی:</td>
              <td style="text-align:left; font-weight:700;">${AbanData.formatToman(tx['مانده قبلی'])}</td>
            </tr>
            <tr class="grand-row">
              <td>مانده نهایی پس از سند:</td>
              <td style="text-align:left;">${AbanData.formatToman(tx['مانده جدید'])}</td>
            </tr>
          </table>
        </div>

        <div class="paper-signatures">
          <span>مهر و امضای فروشنده (آبان کلکتور)</span>
          <span>مهر و امضای خریدار / تحویل‌گیرنده</span>
        </div>
      </div>
    `;
  }

  function openReprintModal(txArrayIndex) {
    const tx = state.transactions[txArrayIndex];
    if (!tx) return;

    const docCode = AbanData.isInvoiceTransaction(tx)
      ? AbanData.extractInvoiceCode(tx, txArrayIndex)
      : `DOC-${1001 + txArrayIndex}`;

    const paperHtml = buildHistoricalInvoicePaperHtml(tx, txArrayIndex);
    state.reprintActiveHtml = paperHtml;

    $('reprint-modal-title').textContent = `پیش‌نمایش و چاپ فاکتور ${docCode} — ${tx['نام مشتری']}`;
    $('reprint-preview-container').innerHTML = paperHtml;
    $('dedicated-print-mount').innerHTML = paperHtml;

    openModal('reprint-modal');
  }

  // =========================================================================
  // 5.8. NEW MODULE: CUSTOMER INVOICES & DELIVERY TRACKER (فاکتورهای مشتریان)
  // =========================================================================
  function populateDeliveryCustomerDropdown() {
    const sel = $('delivery-customer-filter');
    if (!sel) return;

    const currentVal = state.deliveryCustomerFilter;
    const options = ['<option value="all">همه مشتریان</option>'];
    state.customers.forEach((c) => {
      const selected = c['نام مشتری'] === currentVal ? 'selected' : '';
      options.push(
        `<option value="${escapeHtml(c['نام مشتری'])}" ${selected}>${escapeHtml(c['نام مشتری'])} (${escapeHtml(c['کد مشتری'])})</option>`
      );
    });
    sel.innerHTML = options.join('');
  }

  function renderDeliveriesView() {
    const listContainer = $('delivery-invoices-list');
    if (!listContainer) return;

    populateDeliveryCustomerDropdown();

    // Gather all invoice transactions with their exact index in state.transactions
    const allInvoices = [];
    state.transactions.forEach((tx, idx) => {
      if (AbanData.isInvoiceTransaction(tx)) {
        const delivery = AbanData.parseDeliveryStatus(tx);
        allInvoices.push({
          tx,
          txIdx: idx,
          invoiceCode: AbanData.extractInvoiceCode(tx, idx),
          delivered: delivery.delivered,
          deliveryTimestamp: delivery.timestamp
        });
      }
    });

    const totalCount = allInvoices.length;
    const deliveredCount = allInvoices.filter((item) => item.delivered).length;
    const pendingCount = totalCount - deliveredCount;

    if ($('deliv-stat-all')) $('deliv-stat-all').textContent = AbanData.formatNumber(totalCount);
    if ($('deliv-stat-pending')) $('deliv-stat-pending').textContent = AbanData.formatNumber(pendingCount);
    if ($('deliv-stat-delivered')) $('deliv-stat-delivered').textContent = AbanData.formatNumber(deliveredCount);

    // Update filter pill labels with live counts
    document.querySelectorAll('#delivery-status-pills .filter-pill').forEach((pill) => {
      const f = pill.getAttribute('data-delivery-filter');
      pill.classList.toggle('active', f === state.deliveryFilter);
      if (f === 'all') pill.textContent = `همه فاکتورها (${AbanData.toPersianDigits(totalCount)})`;
      if (f === 'pending') pill.textContent = `در انتظار تحویل (${AbanData.toPersianDigits(pendingCount)})`;
      if (f === 'delivered') pill.textContent = `تحویل داده شد (${AbanData.toPersianDigits(deliveredCount)})`;
    });

    const q = AbanData.toEnglishDigits(state.deliverySearch.trim()).toLowerCase();

    const filtered = allInvoices
      .filter((item) => {
        if (state.deliveryFilter === 'pending' && item.delivered) return false;
        if (state.deliveryFilter === 'delivered' && !item.delivered) return false;
        if (
          state.deliveryCustomerFilter !== 'all' &&
          item.tx['نام مشتری'] !== state.deliveryCustomerFilter
        ) {
          return false;
        }
        if (!q) return true;
        const descEng = AbanData.toEnglishDigits(item.tx['توضیحات / شماره پیگیری'] || '').toLowerCase();
        return (
          (item.tx['نام مشتری'] || '').toLowerCase().includes(q) ||
          item.invoiceCode.toLowerCase().includes(q) ||
          descEng.includes(q)
        );
      })
      .reverse(); // Newest invoices at the top

    if (filtered.length === 0) {
      listContainer.innerHTML = `
        <div style="text-align:center; padding:38px 18px; color:var(--text-muted); border:1px dashed var(--glass-border-subtle); border-radius:16px;">
          فاکتوری منطبق با فیلتر انتخاب‌شده یافت نشد.
        </div>
      `;
      return;
    }

    listContainer.innerHTML = filtered
      .map((item) => {
        const { tx, txIdx, invoiceCode, delivered, deliveryTimestamp } = item;
        const { cleanSummary, notes } = AbanData.parseCleanDescriptionAndNotes(tx['توضیحات / شماره پیگیری']);
        const matchedCustomer = state.customers.find((c) => c['نام مشتری'] === tx['نام مشتری']);
        const justAnimatedClass = state.justDeliveredTxIdx === txIdx ? 'just-delivered' : '';

        const statusBadgeHtml = delivered
          ? `<span class="badge badge-emerald">تحویل داده شد ✅ ${
              deliveryTimestamp ? '• ' + AbanData.toPersianDigits(deliveryTimestamp) : ''
            }</span>`
          : `<span class="badge badge-amber">در انتظار تحویل</span>`;

        const notesHtml = notes.length
          ? `<div class="invoice-notes-list">
              ${notes.map((n) => `<span class="invoice-note-chip">📝 ${escapeHtml(n)}</span>`).join('')}
             </div>`
          : '';

        return `
          <div class="delivery-invoice-card ${delivered ? 'is-delivered' : ''} ${justAnimatedClass}" data-invoice-card="${txIdx}">
            <div class="delivery-card-header">
              <div class="delivery-card-identity">
                <span class="invoice-code-pill">${escapeHtml(invoiceCode)}</span>
                <button
                  type="button"
                  class="delivery-customer-btn"
                  ${matchedCustomer ? `data-open-cust-from-deliv="${escapeHtml(matchedCustomer['کد مشتری'])}"` : ''}
                  title="مشاهده پرونده مالی مشتری"
                >
                  ${escapeHtml(tx['نام مشتری'])}
                </button>
                <span style="font-size:0.8rem; color:var(--text-secondary);">
                  📅 ${AbanData.toPersianDigits(tx['تاریخ'])}
                </span>
              </div>

              <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                ${statusBadgeHtml}
                <div style="font-size:1.08rem; font-weight:900; color:var(--brass-bright);">
                  ${AbanData.formatToman(tx['مبلغ (تومان)'])}
                </div>
              </div>
            </div>

            <div class="delivery-card-body">
              <div class="delivery-desc-box">
                <div>${escapeHtml(cleanSummary)}</div>
                ${notesHtml}
              </div>
            </div>

            <div class="delivery-card-actions">
              <div style="font-size:0.77rem; color:var(--text-muted);">
                مانده پس از فاکتور: ${AbanData.formatToman(tx['مانده جدید'])}
              </div>

              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                ${
                  !delivered
                    ? `<button type="button" class="btn-mark-delivered" data-mark-delivered="${txIdx}">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                          <polyline points="20 6 9 17 4 12"></polyline>
                        </svg>
                        <span>ثبت تحویل داده شد</span>
                       </button>`
                    : `<span style="font-size:0.8rem; font-weight:700; color:var(--emerald); padding:0 6px;">
                        سفارش تحویل مشتری گردیده است
                       </span>`
                }

                <button type="button" class="btn btn-ghost btn-sm" data-reprint-invoice="${txIdx}">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="6 9 6 2 18 2 18 9"></polyline>
                    <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path>
                    <rect x="6" y="14" width="12" height="8"></rect>
                  </svg>
                  <span>چاپ مجدد فاکتور</span>
                </button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    // Clear one-shot animation marker after rendering
    if (state.justDeliveredTxIdx !== null) {
      setTimeout(() => {
        state.justDeliveredTxIdx = null;
      }, 700);
    }

    listContainer.querySelectorAll('[data-mark-delivered]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const txIdx = Number(btn.getAttribute('data-mark-delivered'));
        handleMarkInvoiceDelivered(txIdx, btn);
      });
    });

    listContainer.querySelectorAll('[data-reprint-invoice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const txIdx = Number(btn.getAttribute('data-reprint-invoice'));
        openReprintModal(txIdx);
      });
    });

    listContainer.querySelectorAll('[data-open-cust-from-deliv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openCustomerDrawer(btn.getAttribute('data-open-cust-from-deliv'));
      });
    });
  }

  async function handleMarkInvoiceDelivered(txIdx, triggerBtn = null) {
    const tx = state.transactions[txIdx];
    if (!tx) return;

    const already = AbanData.parseDeliveryStatus(tx);
    if (already.delivered) return;

    if (triggerBtn) triggerBtn.disabled = true;

    const timestamp = AbanData.getNowJalaliTimestamp();
    const prevDesc = tx['توضیحات / شماره پیگیری'] || '';
    const updatedDesc = AbanData.buildDeliveredDescription(prevDesc, timestamp);

    // Optimistic immediate UI update with animation
    tx['توضیحات / شماره پیگیری'] = updatedDesc;
    tx['وضعیت تحویل'] = 'تحویل داده شد';
    state.justDeliveredTxIdx = txIdx;

    renderDeliveriesView();
    renderTransactionsTable();
    if (state.drawerCustomerCode) {
      renderCustomerDrawer(state.drawerCustomerCode);
    }

    const invCode = AbanData.extractInvoiceCode(tx, txIdx);
    showToast(`وضعیت فاکتور ${invCode} (${tx['نام مشتری']}) به «تحویل داده شد ✅» تغییر یافت`, 'success');

    try {
      await AbanAPI.updateTransactionDelivery({
        rowIndex: typeof tx._rowIndex === 'number' ? tx._rowIndex : txIdx,
        date: tx['تاریخ'],
        customerName: tx['نام مشتری'],
        type: tx['نوع تراکنش'],
        amount: tx['مبلغ (تومان)'],
        previousDescription: prevDesc,
        timestamp
      });
    } catch (err) {
      // Already persisted locally by AbanAPI fallback
    }
  }

  async function handleSaveTransactionNote(txIdx, noteText, submitBtn = null) {
    const tx = state.transactions[txIdx];
    const cleanNote = String(noteText || '').trim();
    if (!tx || !cleanNote) {
      showToast('لطفاً متن توضیح یا یادداشت را وارد نمایید', 'error');
      return;
    }

    if (submitBtn) submitBtn.disabled = true;

    const today = AbanData.getTodayJalali();
    const prevDesc = tx['توضیحات / شماره پیگیری'] || '';
    const updatedDesc = AbanData.appendNoteToDescription(prevDesc, cleanNote, today);

    // Immediate UI update
    tx['توضیحات / شماره پیگیری'] = updatedDesc;
    state.expandedDrawerTxIndices.add(txIdx);

    renderDeliveriesView();
    renderTransactionsTable();
    renderDashboard();
    if (state.drawerCustomerCode) {
      renderCustomerDrawer(state.drawerCustomerCode);
    }

    showToast('توضیح جدید با موفقیت به فاکتور اضافه و ذخیره شد', 'success');

    try {
      await AbanAPI.updateTransactionNote({
        rowIndex: typeof tx._rowIndex === 'number' ? tx._rowIndex : txIdx,
        date: tx['تاریخ'],
        customerName: tx['نام مشتری'],
        type: tx['نوع تراکنش'],
        amount: tx['مبلغ (تومان)'],
        previousDescription: prevDesc,
        note: cleanNote,
        noteDate: today
      });
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  // =========================================================================
  // 6. MODULE 3: CUSTOMER LEDGER & UPGRADED SLIDE-OVER DRAWER
  // =========================================================================
  function renderCustomersTable() {
    const tbody = $('customers-table-body');
    if (!tbody) return;

    const q = AbanData.toEnglishDigits(state.customerSearch.trim()).toLowerCase();

    const filtered = state.customers.filter((c) => {
      const debt = AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']);
      if (state.customerFilter === 'debtor' && debt <= 0) return false;
      if (state.customerFilter === 'settled' && debt > 0) return false;

      if (!q) return true;
      return (
        c['نام مشتری'].toLowerCase().includes(q) ||
        c['کد مشتری'].toLowerCase().includes(q) ||
        AbanData.toEnglishDigits(c['شماره تماس']).includes(q)
      );
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" style="text-align:center; padding:32px; color:var(--text-muted);">
            مشتری منطبق با فیلتر فعلی یافت نشد.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filtered
      .map((c) => {
        const debt = AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']);
        const statusBadge =
          debt > 0
            ? `<span class="badge badge-rose">بدهکار</span>`
            : debt < 0
            ? `<span class="badge badge-cyan">بستانکار</span>`
            : `<span class="badge badge-emerald">تسویه کامل</span>`;

        return `
          <tr class="clickable-row" data-cust-row="${escapeHtml(c['کد مشتری'])}">
            <td><span class="product-code">${escapeHtml(c['کد مشتری'])}</span></td>
            <td><strong>${escapeHtml(c['نام مشتری'])}</strong></td>
            <td dir="ltr" style="text-align:right;">${AbanData.toPersianDigits(c['شماره تماس'] || '—')}</td>
            <td style="font-weight:800; color:${debt > 0 ? '#FDA4AF' : 'var(--emerald)'};">
              ${AbanData.formatToman(Math.abs(debt))}
            </td>
            <td>${statusBadge}</td>
            <td>${AbanData.toPersianDigits(c['تاریخ آخرین تراکنش'] || '—')}</td>
            <td>
              <div style="display:flex; gap:6px;">
                <button type="button" class="btn btn-cyan btn-sm" data-cust-ledger="${escapeHtml(c['کد مشتری'])}">
                  پرونده و فاکتورها
                </button>
                <button type="button" class="btn btn-ghost btn-sm" data-cust-invoice="${escapeHtml(c['کد مشتری'])}">
                  صدور فاکتور
                </button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-cust-row]').forEach((tr) => {
      tr.addEventListener('click', (e) => {
        if (e.target.closest('[data-cust-invoice]')) return;
        openCustomerDrawer(tr.getAttribute('data-cust-row'));
      });
    });

    tbody.querySelectorAll('[data-cust-invoice]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const code = btn.getAttribute('data-cust-invoice');
        selectInvoiceCustomer(code);
        switchView('invoice');
      });
    });
  }

  function openCustomerDrawer(customerCode) {
    if (state.drawerCustomerCode !== customerCode) {
      state.expandedDrawerTxIndices.clear();
    }
    state.drawerCustomerCode = customerCode;
    renderCustomerDrawer(customerCode);
    $('drawer-backdrop').classList.add('open');
    $('customer-drawer').classList.add('open');
  }

  function closeCustomerDrawer() {
    state.drawerCustomerCode = null;
    $('drawer-backdrop').classList.remove('open');
    $('customer-drawer').classList.remove('open');
  }

  function renderCustomerDrawer(customerCode) {
    const cust = state.customers.find((c) => c['کد مشتری'] === customerCode);
    if (!cust) return;

    const debt = AbanData.parseAmount(cust['مانده بدهی فعلی (تومان)']);
    $('drawer-customer-code').textContent = cust['کد مشتری'];
    $('drawer-customer-name').textContent = cust['نام مشتری'];
    $('drawer-customer-phone').textContent = `شماره تماس: ${AbanData.toPersianDigits(cust['شماره تماس'] || '—')} • آخرین تراکنش: ${AbanData.toPersianDigits(cust['تاریخ آخرین تراکنش'])}`;
    $('drawer-customer-balance').textContent =
      debt > 0
        ? `${AbanData.formatToman(debt)} (بدهکار)`
        : debt < 0
        ? `${AbanData.formatToman(Math.abs(debt))} (بستانکار)`
        : '۰ تومان (تسویه شده)';
    $('drawer-customer-balance').style.color = debt > 0 ? '#FDA4AF' : 'var(--emerald)';

    $('payment-date-input').value = AbanData.getTodayJalali();

    // Collect customer's transactions preserving global array index for accurate updates/reprints
    const custTxEntries = [];
    state.transactions.forEach((tx, idx) => {
      if (tx['نام مشتری'] === cust['نام مشتری']) {
        custTxEntries.push({ tx, txIdx: idx });
      }
    });
    custTxEntries.reverse();

    const txContainer = $('drawer-transactions-list');
    if (custTxEntries.length === 0) {
      txContainer.innerHTML = `<div style="padding:22px; text-align:center; color:var(--text-muted); border:1px dashed var(--glass-border-subtle); border-radius:12px;">هیچ گردش حسابی برای این مشتری ثبت نشده است.</div>`;
      return;
    }

    txContainer.innerHTML = custTxEntries
      .map(({ tx, txIdx }) => {
        const isPay = isPaymentTransaction(tx['نوع تراکنش']);
        const isInv = AbanData.isInvoiceTransaction(tx);
        const isExpanded = state.expandedDrawerTxIndices.has(txIdx);
        const docCode = isInv ? AbanData.extractInvoiceCode(tx, txIdx) : `DOC-${1001 + txIdx}`;
        const delivery = AbanData.parseDeliveryStatus(tx);
        const { cleanSummary, notes } = AbanData.parseCleanDescriptionAndNotes(tx['توضیحات / شماره پیگیری']);

        const deliveryChipHtml = isInv
          ? delivery.delivered
            ? `<span class="badge badge-emerald">تحویل داده شد ✅</span>`
            : `<span class="badge badge-amber">در انتظار تحویل</span>`
          : '';

        const notesListHtml = notes.length
          ? `<div class="invoice-notes-list">
              ${notes.map((n) => `<div class="invoice-note-chip">📝 ${escapeHtml(n)}</div>`).join('')}
             </div>`
          : '';

        return `
          <div class="ledger-tx-card ${isExpanded ? 'expanded' : ''}" data-ledger-card="${txIdx}">
            <div class="ledger-tx-summary" data-toggle-ledger-tx="${txIdx}">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
                  <span class="badge ${isPay ? 'badge-emerald' : 'badge-brass'}">${escapeHtml(tx['نوع تراکنش'])}</span>
                  ${isInv ? `<span class="invoice-code-pill" style="font-size:0.75rem; padding:2px 7px;">${escapeHtml(docCode)}</span>` : ''}
                  ${deliveryChipHtml}
                </div>
                <strong style="color:${isPay ? 'var(--emerald)' : 'var(--brass-bright)'};">
                  ${isPay ? '−' : '+'} ${AbanData.formatToman(tx['مبلغ (تومان)'])}
                </strong>
              </div>

              <div style="font-size:0.81rem; color:var(--text-primary);">${escapeHtml(cleanSummary)}</div>

              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:2px;">
                <span style="font-size:0.75rem; color:var(--text-muted);">
                  📅 ${AbanData.toPersianDigits(tx['تاریخ'])} • مانده جدید: ${AbanData.formatToman(tx['مانده جدید'])}
                </span>
                <span class="ledger-expand-pill">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                    <circle cx="12" cy="12" r="3"></circle>
                  </svg>
                  <span>${isExpanded ? 'بستن جزئیات' : 'مشاهده فاکتور و جزئیات'}</span>
                </span>
              </div>
            </div>

            <!-- Inline Expandable Full Breakdown & Note Appender -->
            <div class="ledger-tx-details">
              <div class="ledger-breakdown-grid">
                <div class="ledger-breakdown-item">
                  <span style="color:var(--text-muted); font-size:0.73rem;">شماره سند و تاریخ</span>
                  <strong>${escapeHtml(docCode)} — ${AbanData.toPersianDigits(tx['تاریخ'])}</strong>
                </div>
                <div class="ledger-breakdown-item">
                  <span style="color:var(--text-muted); font-size:0.73rem;">مبلغ کل تراکنش</span>
                  <strong style="color:var(--brass-bright);">${AbanData.formatToman(tx['مبلغ (تومان)'])}</strong>
                </div>
                <div class="ledger-breakdown-item">
                  <span style="color:var(--text-muted); font-size:0.73rem;">مانده قبلی ← مانده جدید</span>
                  <strong>${AbanData.formatNumber(tx['مانده قبلی'])} ← ${AbanData.formatToman(tx['مانده جدید'])}</strong>
                </div>
                <div class="ledger-breakdown-item">
                  <span style="color:var(--text-muted); font-size:0.73rem;">وضعیت تحویل سفارش</span>
                  <strong>${
                    isInv
                      ? delivery.delivered
                        ? `تحویل داده شد ✅ ${delivery.timestamp ? '(' + AbanData.toPersianDigits(delivery.timestamp) + ')' : ''}`
                        : 'در انتظار تحویل ⏳'
                      : 'سند مالی / دریافت وجه'
                  }</strong>
                </div>
              </div>

              <div style="background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.07); border-radius:10px; padding:10px 12px; font-size:0.81rem;">
                <div style="color:var(--brass-bright); font-weight:700; margin-bottom:4px;">شرح کامل اقلام و توضیحات / شماره پیگیری:</div>
                <div style="color:var(--text-primary); line-height:1.6;">${escapeHtml(cleanSummary)}</div>
                ${notesListHtml}
              </div>

              <!-- Add / Append Custom Note Form -->
              <div style="border-top:1px dashed rgba(255,255,255,0.1); padding-top:10px;">
                <label class="form-label" style="display:block; margin-bottom:6px; color:var(--cyan-accent);">
                  افزودن توضیح به فاکتور (شماره بارنامه، نام راننده، توضیح تسویه یا اصلاحیه):
                </label>
                <div class="ledger-note-form">
                  <input
                    type="text"
                    class="input-control"
                    id="ledger-note-input-${txIdx}"
                    placeholder="مثلاً: ارسال با باربری جهانگیر - راننده آقای کریمی..."
                  />
                  <button type="button" class="btn btn-cyan btn-sm" data-save-tx-note="${txIdx}" style="height:40px; padding:0 16px;">
                    ذخیره توضیح
                  </button>
                </div>
              </div>

              <!-- Quick Actions inside Expanded Invoice Card -->
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding-top:4px;">
                <div>
                  ${
                    isInv && !delivery.delivered
                      ? `<button type="button" class="btn-mark-delivered" style="padding:6px 13px; font-size:0.79rem;" data-drawer-mark-delivered="${txIdx}">
                          ✓ ثبت تحویل داده شد
                         </button>`
                      : ''
                  }
                </div>
                <button type="button" class="btn btn-brass btn-sm" data-drawer-print-tx="${txIdx}">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                    <polyline points="6 9 6 2 18 2 18 9"></polyline>
                    <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path>
                    <rect x="6" y="14" width="12" height="8"></rect>
                  </svg>
                  <span>چاپ این فاکتور</span>
                </button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    // Toggle expand/collapse on click
    txContainer.querySelectorAll('[data-toggle-ledger-tx]').forEach((headerEl) => {
      headerEl.addEventListener('click', () => {
        const txIdx = Number(headerEl.getAttribute('data-toggle-ledger-tx'));
        if (state.expandedDrawerTxIndices.has(txIdx)) {
          state.expandedDrawerTxIndices.delete(txIdx);
        } else {
          state.expandedDrawerTxIndices.add(txIdx);
        }
        renderCustomerDrawer(customerCode);
      });
    });

    // Save Note button & Enter key support
    txContainer.querySelectorAll('[data-save-tx-note]').forEach((btn) => {
      const txIdx = Number(btn.getAttribute('data-save-tx-note'));
      const inputEl = $(`ledger-note-input-${txIdx}`);

      btn.addEventListener('click', () => {
        handleSaveTransactionNote(txIdx, inputEl?.value, btn);
      });

      if (inputEl) {
        inputEl.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleSaveTransactionNote(txIdx, inputEl.value, btn);
          }
        });
      }
    });

    // Print this invoice button
    txContainer.querySelectorAll('[data-drawer-print-tx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const txIdx = Number(btn.getAttribute('data-drawer-print-tx'));
        openReprintModal(txIdx);
      });
    });

    // Mark delivered right from drawer
    txContainer.querySelectorAll('[data-drawer-mark-delivered]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const txIdx = Number(btn.getAttribute('data-drawer-mark-delivered'));
        handleMarkInvoiceDelivered(txIdx, btn);
      });
    });
  }

  async function copyCustomerTextStatement() {
    const cust = state.customers.find((c) => c['کد مشتری'] === state.drawerCustomerCode);
    if (!cust) return;

    const debt = AbanData.parseAmount(cust['مانده بدهی فعلی (تومان)']);
    const recentTxs = state.transactions
      .filter((t) => t['نام مشتری'] === cust['نام مشتری'])
      .slice(-5);

    const txLines = recentTxs.length
      ? recentTxs
          .map((t) => {
            const icon = isPaymentTransaction(t['نوع تراکنش']) ? '🟢' : '🔸';
            return `${icon} ${AbanData.toPersianDigits(t['تاریخ'])} | ${t['نوع تراکنش']}: ${AbanData.formatToman(t['مبلغ (تومان)'])}\n   (${t['توضیحات / شماره پیگیری'] || 'بدون شرح'})`;
          })
          .join('\n')
      : 'گردشی ثبت نشده است.';

    const statementText = [
      `📋 *صورتحساب رسمی گروه صنعتی آبان کلکتور*`,
      `────────────────────`,
      `👤 مشتری گرامی: *${cust['نام مشتری']}* (${cust['کد مشتری']})`,
      `📅 تاریخ گزارش: ${AbanData.toPersianDigits(AbanData.getTodayJalali())}`,
      ``,
      `📊 *آخرین گردش‌های ثبت‌شده:*`,
      txLines,
      `────────────────────`,
      debt > 0
        ? `💳 *مانده بدهی قابل پرداخت:* ${AbanData.formatToman(debt)}`
        : `✅ *وضعیت حساب:* تسویه کامل (۰ تومان)`,
      `با تشکر از همراهی شما — واحد مالی آبان کلکتور`
    ].join('\n');

    try {
      await navigator.clipboard.writeText(statementText);
      showToast('متن صورتحساب کپی شد (آماده ارسال در تلگرام یا واتساپ)', 'success');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = statementText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('متن صورتحساب کپی شد', 'success');
    }
  }

  // =========================================================================
  // 7. MODULE 4: CATALOG & PRICE MANAGER
  // =========================================================================
  function renderCatalogCards() {
    const grid = $('catalog-cards-grid');
    if (!grid) return;

    grid.innerHTML = state.items
      .map((item) => {
        const isPort = item['واحد'] === 'حفره';
        const price = AbanData.parseAmount(item['قیمت واحد (تومان)']);
        return `
          <div class="glass-card hoverable product-card">
            <div>
              <div class="product-card-top">
                <span class="product-code">${escapeHtml(item['کد کالا'])}</span>
                <span class="badge ${isPort ? 'badge-cyan' : 'badge-brass'}">
                  واحد فروش: ${escapeHtml(item['واحد'])}
                </span>
              </div>
              <h4 class="product-name">${escapeHtml(item['نام کالا / خدمات'])}</h4>
              <div style="font-size:0.76rem; color:var(--text-muted); margin-top:4px;">
                آخرین بروزرسانی قیمت: ${AbanData.toPersianDigits(item['تاریخ آخرین تغییر قیمت'] || '—')}
              </div>
            </div>

            <div class="product-price-display">
              <span style="font-size:0.8rem; color:var(--text-secondary);">نرخ فعلی هر ${escapeHtml(item['واحد'])}:</span>
              <div>
                <span class="product-price-val">${AbanData.formatNumber(price)}</span>
                <span style="font-size:0.76rem; color:var(--text-secondary);">تومان</span>
              </div>
            </div>

            <div class="inline-price-editor">
              <input
                type="number"
                class="input-control brass-focus"
                id="price-edit-${escapeHtml(item['کد کالا'])}"
                value="${price}"
                min="0"
                step="1000"
                aria-label="قیمت جدید ${escapeHtml(item['نام کالا / خدمات'])}"
              />
              <button
                type="button"
                class="btn btn-brass btn-sm"
                data-save-price="${escapeHtml(item['کد کالا'])}"
              >
                ثبت قیمت
              </button>
            </div>
          </div>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-save-price]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const code = btn.getAttribute('data-save-price');
        const inp = $(`price-edit-${code}`);
        const newPrice = AbanData.parseAmount(inp?.value);
        if (newPrice <= 0) {
          showToast('قیمت وارد شده معتبر نیست', 'error');
          return;
        }

        btn.disabled = true;
        const today = AbanData.getTodayJalali();
        const res = await AbanAPI.updateItemPrice({
          code,
          price: newPrice,
          date: today
        });

        const target = state.items.find((it) => it['کد کالا'] === code);
        if (target) {
          target['قیمت واحد (تومان)'] = newPrice;
          target['تاریخ آخرین تغییر قیمت'] = today;
        }
        updateConnectionUI(res.mode);
        renderCatalogCards();
        renderInvoiceBuilder();
        showToast(
          `نرخ «${target ? target['نام کالا / خدمات'] : code}» به ${AbanData.formatToman(newPrice)} بروزرسانی شد`,
          'success'
        );
      });
    });
  }

  async function applyBulkPercentPriceChange() {
    const pct = Number($('bulk-percent-input')?.value);
    const unitFilter = $('bulk-target-filter')?.value || 'all';

    if (!isFinite(pct) || pct === 0) {
      showToast('لطفاً درصد تغییر معتبر (مثلاً ۵ یا -۳) وارد کنید', 'error');
      return;
    }

    const targets = state.items.filter((it) => unitFilter === 'all' || it['واحد'] === unitFilter);
    if (targets.length === 0) {
      showToast('کالایی برای اعمال تغییر یافت نشد', 'error');
      return;
    }

    const btn = $('btn-apply-bulk-percent');
    btn.disabled = true;
    const today = AbanData.getTodayJalali();

    try {
      for (const item of targets) {
        const oldPrice = AbanData.parseAmount(item['قیمت واحد (تومان)']);
        const rawNew = oldPrice * (1 + pct / 100);
        const roundedNew = Math.max(1000, Math.round(rawNew / 1000) * 1000);
        item['قیمت واحد (تومان)'] = roundedNew;
        item['تاریخ آخرین تغییر قیمت'] = today;
        await AbanAPI.updateItemPrice({
          code: item['کد کالا'],
          price: roundedNew,
          date: today
        });
      }

      renderCatalogCards();
      renderInvoiceBuilder();
      const dirText = pct > 0 ? `افزایش ${AbanData.toPersianDigits(pct)}٪` : `کاهش ${AbanData.toPersianDigits(Math.abs(pct))}٪`;
      showToast(`${dirText} روی ${AbanData.toPersianDigits(targets.length)} قلم کالا اعمال و ذخیره شد`, 'success');
    } finally {
      btn.disabled = false;
    }
  }

  // =========================================================================
  // 8. MODULE 5: TRANSACTIONS LOG & HOLOO ACCOUNTING CSV EXPORT
  // =========================================================================
  function getFilteredTransactions() {
    const q = AbanData.toEnglishDigits(state.txSearch.trim()).toLowerCase();
    const fromDate = AbanData.toEnglishDigits(state.txDateFrom.trim());
    const toDate = AbanData.toEnglishDigits(state.txDateTo.trim());

    return state.transactions.filter((tx) => {
      const isPay = isPaymentTransaction(tx['نوع تراکنش']);
      if (state.txTypeFilter === 'invoice' && isPay) return false;
      if (state.txTypeFilter === 'payment' && !isPay) return false;

      const txDate = AbanData.toEnglishDigits(tx['تاریخ'] || '');
      if (fromDate && txDate < fromDate) return false;
      if (toDate && txDate > toDate) return false;

      if (!q) return true;
      return (
        (tx['نام مشتری'] || '').toLowerCase().includes(q) ||
        (tx['نوع تراکنش'] || '').toLowerCase().includes(q) ||
        AbanData.toEnglishDigits(tx['توضیحات / شماره پیگیری'] || '')
          .toLowerCase()
          .includes(q)
      );
    });
  }

  function renderTransactionsTable() {
    const tbody = $('transactions-table-body');
    const summaryStrip = $('tx-summary-strip');
    if (!tbody) return;

    const filtered = getFilteredTransactions().slice().reverse();

    let sumDebit = 0;
    let sumCredit = 0;
    filtered.forEach((tx) => {
      const amt = AbanData.parseAmount(tx['مبلغ (تومان)']);
      if (isPaymentTransaction(tx['نوع تراکنش'])) sumCredit += amt;
      else sumDebit += amt;
    });

    if (summaryStrip) {
      summaryStrip.innerHTML = `
        <span>تعداد اسناد نمایش داده شده: <strong style="color:var(--text-primary);">${AbanData.toPersianDigits(filtered.length)} سند</strong></span>
        <span>•</span>
        <span>جمع بدهکار (فروش): <strong style="color:var(--brass-bright);">${AbanData.formatToman(sumDebit)}</strong></span>
        <span>•</span>
        <span>جمع بستانکار (دریافتی): <strong style="color:var(--emerald);">${AbanData.formatToman(sumCredit)}</strong></span>
      `;
    }

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" style="text-align:center; padding:32px; color:var(--text-muted);">
            تراکنشی با مشخصات جستجو شده یافت نشد.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filtered
      .map((tx) => {
        const isPay = isPaymentTransaction(tx['نوع تراکنش']);
        return `
          <tr>
            <td style="white-space:nowrap;">${AbanData.toPersianDigits(tx['تاریخ'])}</td>
            <td><strong>${escapeHtml(tx['نام مشتری'])}</strong></td>
            <td>
              <span class="badge ${isPay ? 'badge-emerald' : 'badge-brass'}">
                ${escapeHtml(tx['نوع تراکنش'])}
              </span>
            </td>
            <td style="font-weight:800; color:${isPay ? 'var(--emerald)' : 'var(--brass-bright)'};">
              ${AbanData.formatToman(tx['مبلغ (تومان)'])}
            </td>
            <td>${AbanData.formatNumber(tx['مانده قبلی'])}</td>
            <td style="font-weight:700;">${AbanData.formatNumber(tx['مانده جدید'])}</td>
            <td style="max-width:360px; color:var(--text-secondary); font-size:0.82rem;">
              ${escapeHtml(tx['توضیحات / شماره پیگیری'] || '—')}
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function exportHolooStandardCSV() {
    const rows = getFilteredTransactions();
    if (rows.length === 0) {
      showToast('تراکنشی برای خروجی گرفتن وجود ندارد', 'error');
      return;
    }

    const headers = [
      'ردیف',
      'تاریخ',
      'کد طرف حساب',
      'نام مشتری',
      'نوع تراکنش',
      'بدهکار (تومان)',
      'بستانکار (تومان)',
      'مبلغ (تومان)',
      'مانده قبلی',
      'مانده جدید',
      'وضعیت تحویل',
      'توضیحات / شماره پیگیری'
    ];

    const csvEscape = (val) => {
      const s = String(val ?? '').replace(/"/g, '""');
      return `"${s}"`;
    };

    const lines = [headers.map(csvEscape).join(',')];

    rows.forEach((tx, idx) => {
      const isPay = isPaymentTransaction(tx['نوع تراکنش']);
      const amt = AbanData.parseAmount(tx['مبلغ (تومان)']);
      const matchedCust = state.customers.find((c) => c['نام مشتری'] === tx['نام مشتری']);
      const custCode = matchedCust ? matchedCust['کد مشتری'] : '';
      const deliv = AbanData.isInvoiceTransaction(tx)
        ? AbanData.parseDeliveryStatus(tx).delivered
          ? 'تحویل داده شد'
          : 'در انتظار تحویل'
        : '—';

      const rowArr = [
        idx + 1,
        tx['تاریخ'],
        custCode,
        tx['نام مشتری'],
        tx['نوع تراکنش'],
        isPay ? 0 : amt,
        isPay ? amt : 0,
        amt,
        AbanData.parseAmount(tx['مانده قبلی']),
        AbanData.parseAmount(tx['مانده جدید']),
        deliv,
        tx['توضیحات / شماره پیگیری']
      ];
      lines.push(rowArr.map(csvEscape).join(','));
    });

    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    const dateSlug = AbanData.getTodayJalali().replace(/\//g, '-');
    a.href = url;
    a.download = `AbanCollector_Holoo_Export_${dateSlug}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    showToast('فایل اکسل / CSV استاندارد هلو با موفقیت دانلود شد', 'success');
  }

  // =========================================================================
  // 9. MODALS & EVENT BINDINGS
  // =========================================================================
  function openModal(modalId) {
    const modal = $(modalId);
    if (!modal) return;
    if (modalId === 'settings-modal') {
      const cfg = AbanAPI.getConfig();
      $('setting-api-url').value = cfg.apiUrl;
      $('setting-api-key').value = cfg.apiKey;
      $('setting-pin-code').value = cfg.pin;
      $('setting-force-demo').checked = cfg.forceDemo;
    }
    modal.classList.add('open');
  }

  function closeModal(modalId) {
    const modal = $(modalId);
    if (modal) modal.classList.remove('open');
    if (modalId === 'reprint-modal') {
      state.reprintActiveHtml = null;
      renderLiveInvoicePreview();
    }
  }

  function bindEvents() {
    $('today-jalali-label').textContent = AbanData.toPersianDigits(AbanData.getTodayJalali());
    $('invoice-date-input').value = AbanData.getTodayJalali();

    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
    });

    document.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-goto')));
    });

    $('quick-new-invoice-btn').addEventListener('click', () => switchView('invoice'));

    window.addEventListener('resize', updateSidebarPill);

    $('btn-sync-now')?.addEventListener('click', () => loadAllData(true));
    $('mobile-sync-trigger')?.addEventListener('click', () => loadAllData(true));
    $('btn-open-settings')?.addEventListener('click', () => openModal('settings-modal'));
    $('mobile-settings-trigger')?.addEventListener('click', () => openModal('settings-modal'));
    $('banner-settings-btn').addEventListener('click', () => openModal('settings-modal'));

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          closeModal(overlay.id);
        }
      });
    });

    // Execute Print from Reprint Modal
    $('btn-execute-reprint').addEventListener('click', () => {
      if (state.reprintActiveHtml) {
        $('dedicated-print-mount').innerHTML = state.reprintActiveHtml;
      }
      window.print();
    });

    // Save Connection & Security Settings
    $('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      AbanAPI.saveConfig({
        apiUrl: $('setting-api-url').value,
        apiKey: $('setting-api-key').value,
        pin: $('setting-pin-code').value,
        forceDemo: $('setting-force-demo').checked
      });
      renderPinDots(false);
      closeModal('settings-modal');
      await loadAllData(true);
    });

    $('btn-reset-demo-data').addEventListener('click', async () => {
      AbanAPI.resetDemoStorage();
      closeModal('settings-modal');
      await loadAllData(false);
      showToast('داده‌های نمونه آبان کلکتور به حالت اولیه بازنشانی شد', 'info');
    });

    // Invoice Builder Events
    $('mode-btn-final').addEventListener('click', () => {
      state.invoice.docType = 'final';
      renderInvoiceBuilder();
    });
    $('mode-btn-proforma').addEventListener('click', () => {
      state.invoice.docType = 'proforma';
      renderInvoiceBuilder();
    });

    const custSearchInput = $('invoice-customer-search');
    const custDropdown = $('invoice-customer-dropdown');

    custSearchInput.addEventListener('focus', () => {
      renderCustomerDropdownOptions('');
      custDropdown.classList.add('open');
    });

    custSearchInput.addEventListener('input', (e) => {
      renderCustomerDropdownOptions(e.target.value);
      custDropdown.classList.add('open');
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#invoice-customer-combobox')) {
        custDropdown.classList.remove('open');
      }
    });

    $('btn-inline-add-customer').addEventListener('click', () => {
      state.addCustomerReturnToInvoice = true;
      openModal('customer-modal');
    });

    $('btn-add-invoice-line').addEventListener('click', () => {
      const nextItem = state.items[state.invoice.lines.length % state.items.length] || state.items[0];
      if (nextItem) {
        state.invoice.lines.push(createLineFromItem(nextItem));
        renderInvoiceBuilder();
      }
    });

    [
      'invoice-number-input',
      'invoice-date-input',
      'invoice-discount-input',
      'invoice-shipping-input',
      'invoice-notes-input'
    ].forEach((id) => {
      $(id).addEventListener('input', renderLiveInvoicePreview);
    });
    $('invoice-show-prev-balance').addEventListener('change', renderLiveInvoicePreview);

    $('btn-submit-invoice').addEventListener('click', submitInvoiceAction);
    $('btn-print-invoice').addEventListener('click', () => {
      state.reprintActiveHtml = null;
      renderLiveInvoicePreview();
      window.print();
    });
    $('btn-print-invoice-top').addEventListener('click', () => {
      state.reprintActiveHtml = null;
      renderLiveInvoicePreview();
      window.print();
    });
    $('btn-reset-invoice').addEventListener('click', () => {
      state.invoice.lines = [];
      addDefaultInvoiceLine();
      $('invoice-discount-input').value = '0';
      $('invoice-shipping-input').value = '0';
      $('invoice-notes-input').value = '';
      renderInvoiceBuilder();
      showToast('فرم صدور فاکتور آماده ثبت جدید شد', 'info');
    });

    // New Module: Customer Invoices & Delivery Tracker Events
    $('delivery-search-input').addEventListener('input', (e) => {
      state.deliverySearch = e.target.value;
      renderDeliveriesView();
    });

    $('delivery-customer-filter').addEventListener('change', (e) => {
      state.deliveryCustomerFilter = e.target.value;
      renderDeliveriesView();
    });

    document.querySelectorAll('#delivery-status-pills .filter-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        state.deliveryFilter = pill.getAttribute('data-delivery-filter');
        renderDeliveriesView();
      });
    });

    // Module 3: Customers Search, Filter & Add Modal
    $('customer-search-input').addEventListener('input', (e) => {
      state.customerSearch = e.target.value;
      renderCustomersTable();
    });

    document.querySelectorAll('#customer-filter-pills .filter-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        document
          .querySelectorAll('#customer-filter-pills .filter-pill')
          .forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        state.customerFilter = pill.getAttribute('data-filter');
        renderCustomersTable();
      });
    });

    $('btn-open-add-customer').addEventListener('click', () => {
      state.addCustomerReturnToInvoice = false;
      openModal('customer-modal');
    });

    $('add-customer-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('new-cust-name').value.trim();
      const phone = $('new-cust-phone').value.trim();
      const initialBalance = AbanData.parseAmount($('new-cust-balance').value);
      const today = AbanData.getTodayJalali();

      if (!name) return;

      const res = await AbanAPI.addCustomer(
        { name, phone, initialBalance, date: today },
        state.customers
      );

      state.customers.push(res.customer);
      if (initialBalance > 0) {
        state.transactions.push({
          _rowIndex: state.transactions.length,
          'تاریخ': today,
          'نام مشتری': res.customer['نام مشتری'],
          'نوع تراکنش': 'مانده اول دوره',
          'مبلغ (تومان)': initialBalance,
          'مانده قبلی': 0,
          'مانده جدید': initialBalance,
          'توضیحات / شماره پیگیری': 'ثبت مانده بدهی اولیه هنگام تعریف مشتری'
        });
      }

      updateConnectionUI(res.mode);
      $('add-customer-form').reset();
      $('new-cust-balance').value = '0';
      closeModal('customer-modal');

      if (state.addCustomerReturnToInvoice) {
        selectInvoiceCustomer(res.customer['کد مشتری']);
      }

      renderAllViews();
      showToast(`مشتری «${res.customer['نام مشتری']}» با کد ${res.customer['کد مشتری']} ثبت شد`, 'success');
    });

    // Slide-Over Customer Drawer Events
    $('btn-close-drawer').addEventListener('click', closeCustomerDrawer);
    $('drawer-backdrop').addEventListener('click', closeCustomerDrawer);
    $('btn-copy-statement').addEventListener('click', copyCustomerTextStatement);
    $('btn-drawer-new-invoice').addEventListener('click', () => {
      if (state.drawerCustomerCode) {
        selectInvoiceCustomer(state.drawerCustomerCode);
        closeCustomerDrawer();
        switchView('invoice');
      }
    });

    $('drawer-payment-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.drawerCustomerCode) return;

      const amount = AbanData.parseAmount($('payment-amount-input').value);
      const date = AbanData.toEnglishDigits($('payment-date-input').value.trim() || AbanData.getTodayJalali());
      const desc = $('payment-desc-input').value.trim();

      if (amount <= 0) {
        showToast('مبلغ دریافتی باید بیشتر از صفر باشد', 'error');
        return;
      }

      const cust = state.customers.find((c) => c['کد مشتری'] === state.drawerCustomerCode);
      if (!cust) return;

      const res = await AbanAPI.recordTransaction(
        {
          customerCode: cust['کد مشتری'],
          type: 'دریافت وجه',
          amount,
          description: desc,
          date
        },
        state
      );

      cust['مانده بدهی فعلی (تومان)'] = res.newBalance;
      cust['تاریخ آخرین تراکنش'] = date;
      res.transaction._rowIndex = state.transactions.length;
      state.transactions.push(res.transaction);

      $('payment-amount-input').value = '';
      $('payment-desc-input').value = '';

      updateConnectionUI(res.mode);
      renderAllViews();
      showToast(`دریافت وجه ${AbanData.formatToman(amount)} از ${cust['نام مشتری']} ثبت شد`, 'success');
    });

    // Module 4: Catalog Bulk & Add Item Modal
    $('btn-apply-bulk-percent').addEventListener('click', applyBulkPercentPriceChange);
    $('btn-open-add-item').addEventListener('click', () => openModal('item-modal'));

    $('add-item-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('new-item-name').value.trim();
      const unit = $('new-item-unit').value;
      const price = AbanData.parseAmount($('new-item-price').value);
      const today = AbanData.getTodayJalali();

      if (!name || price <= 0) return;

      const res = await AbanAPI.addItem({ name, unit, price, date: today }, state.items);
      state.items.push(res.item);
      updateConnectionUI(res.mode);
      $('add-item-form').reset();
      closeModal('item-modal');
      renderCatalogCards();
      renderInvoiceBuilder();
      showToast(`کالای «${res.item['نام کالا / خدمات']}» (${res.item['کد کالا']}) به نرخ‌نامه اضافه شد`, 'success');
    });

    // Module 5: Transactions Filters & Holoo CSV Export
    $('tx-search-input').addEventListener('input', (e) => {
      state.txSearch = e.target.value;
      renderTransactionsTable();
    });
    $('tx-type-filter').addEventListener('change', (e) => {
      state.txTypeFilter = e.target.value;
      renderTransactionsTable();
    });
    $('tx-date-from').addEventListener('input', (e) => {
      state.txDateFrom = e.target.value;
      renderTransactionsTable();
    });
    $('tx-date-to').addEventListener('input', (e) => {
      state.txDateTo = e.target.value;
      renderTransactionsTable();
    });
    $('btn-export-holoo-csv').addEventListener('click', exportHolooStandardCSV);
  }

  // =========================================================================
  // PUBLIC BRIDGE FOR BUILT-IN AI VOICE & TEXT ACCOUNTING ASSISTANT
  // =========================================================================
  window.AbanApp = {
    getState() {
      return state;
    },
    showToast,
    syncAfterExternalWrite({ mode, refreshInvoiceNumber = false } = {}) {
      if (mode) updateConnectionUI(mode);
      if (refreshInvoiceNumber) computeNextInvoiceNumber();
      renderAllViews();
    },
    async reloadFromBackend(showNotif = false) {
      await loadAllData(showNotif);
    },
    loadProformaIntoBuilder({ customerCode, lines = [], discount = 0, shipping = 0, note = '' }) {
      state.invoice.docType = 'proforma';
      if (customerCode) {
        selectInvoiceCustomer(customerCode);
      }
      if (Array.isArray(lines) && lines.length > 0) {
        state.invoice.lines = lines.map((l) => ({
          id: 'L-' + Math.random().toString(36).slice(2, 9),
          itemCode: l.itemCode,
          itemName: l.itemName,
          unit: l.unit,
          unitPrice: l.unitPrice,
          branches: l.isPort ? l.branches : 1,
          portsPerBranch: l.isPort ? l.holesPerBranch : 1,
          qty: l.isPort ? l.totalQty : l.qty
        }));
      }
      if ($('invoice-discount-input')) $('invoice-discount-input').value = String(discount || 0);
      if ($('invoice-shipping-input')) $('invoice-shipping-input').value = String(shipping || 0);
      if ($('invoice-notes-input')) $('invoice-notes-input').value = note || '';
      switchView('invoice');
      renderInvoiceBuilder();
    }
  };

  // =========================================================================
  // INITIALIZE PORTAL
  // =========================================================================
  document.addEventListener('DOMContentLoaded', () => {
    initLockScreen();
    bindEvents();
    updateSidebarPill();
    loadAllData(false);
  });
})();
