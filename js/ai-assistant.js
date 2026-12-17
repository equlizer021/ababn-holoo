/**
 * دستیار هوشمند صوتی و متنی حسابداری آبان کلکتور
 * Built-in Floating AI Voice & Text Accounting Assistant (Groq Whisper + GPT-OSS-20B + Deterministic Math)
 */

(function () {
  'use strict';

  const QUICK_CHIPS = [
    { label: 'استعلام قیمت کلکتور', mode: 'send', text: 'قیمت کلکتور یک اینچ و یک و یک چهارم اینچ چنده؟' },
    { label: 'ثبت فاکتور جدید', mode: 'prefill', text: 'فاکتور برای ' },
    { label: 'ثبت واریزی', mode: 'prefill', text: 'واریزی مبلغ ' },
    { label: 'افزودن مشتری جدید', mode: 'prefill', text: 'افزودن مشتری جدید به نام ' }
  ];

  const aiState = {
    isOpen: false,
    isBusy: false,
    isRecording: false,
    mediaRecorder: null,
    mediaStream: null,
    audioChunks: [],
    recordStartTime: 0,
    recordTimerId: null,
    recordingCancelled: false,
    pendingActions: new Map()
  };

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

  function normalizeFa(str) {
    return AbanData.toEnglishDigits(String(str || ''))
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/‌/g, ' ')
      .replace(/[^\u0600-\u06FFa-zA-Z0-9\s/-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function scrollChatToBottom() {
    const body = $('ai-chat-messages');
    if (body) {
      requestAnimationFrame(() => {
        body.scrollTop = body.scrollHeight;
      });
    }
  }

  // =========================================================================
  // FUZZY MATCHERS FOR CUSTOMERS & ITEMS
  // =========================================================================
  function findBestCustomer(customers, code, name) {
    if (code) {
      const cleanCode = AbanData.toEnglishDigits(String(code)).trim().toUpperCase();
      const byCode = customers.find((c) => String(c['کد مشتری']).toUpperCase() === cleanCode);
      if (byCode) return byCode;
    }
    const target = normalizeFa(name);
    if (!target) return null;

    // Exact or substring match
    let exact = customers.find((c) => normalizeFa(c['نام مشتری']) === target);
    if (exact) return exact;

    let sub = customers.find(
      (c) => normalizeFa(c['نام مشتری']).includes(target) || target.includes(normalizeFa(c['نام مشتری']))
    );
    if (sub) return sub;

    // Token overlap score
    const tokens = target.split(' ').filter((w) => w.length >= 2);
    let best = null;
    let bestScore = 0;
    customers.forEach((c) => {
      const cNorm = normalizeFa(c['نام مشتری']);
      let score = 0;
      tokens.forEach((tok) => {
        if (cNorm.includes(tok)) score += tok.length;
      });
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    });

    return bestScore >= 3 ? best : null;
  }

  function findBestItem(items, code, name) {
    if (code) {
      const cleanCode = AbanData.toEnglishDigits(String(code)).trim().toUpperCase();
      const byCode = items.find((it) => String(it['کد کالا']).toUpperCase() === cleanCode);
      if (byCode) return byCode;
    }
    const target = normalizeFa(name);
    if (!target) return null;

    // Special disambiguation for 1" vs 1.25" brass collectors
    if (target.includes('کلکتور')) {
      const isQuarter =
        target.includes('چهارم') ||
        target.includes('1/4') ||
        target.includes('1.25') ||
        target.includes('یک و ربع') ||
        target.includes('ربع');
      const matchedCol = items.find((it) => {
        const n = normalizeFa(it['نام کالا / خدمات']);
        return isQuarter ? n.includes('کلکتور') && n.includes('چهارم') : n.includes('کلکتور') && !n.includes('چهارم');
      });
      if (matchedCol) return matchedCol;
    }

    let exact = items.find((it) => normalizeFa(it['نام کالا / خدمات']) === target);
    if (exact) return exact;

    let sub = items.find(
      (it) => normalizeFa(it['نام کالا / خدمات']).includes(target) || target.includes(normalizeFa(it['نام کالا / خدمات']))
    );
    if (sub) return sub;

    const tokens = target.split(' ').filter((w) => w.length >= 2);
    let best = null;
    let bestScore = 0;
    items.forEach((it) => {
      const iNorm = normalizeFa(it['نام کالا / خدمات']);
      let score = 0;
      tokens.forEach((tok) => {
        if (iNorm.includes(tok)) score += tok.length;
      });
      if (score > bestScore) {
        bestScore = score;
        best = it;
      }
    });

    return bestScore >= 3 ? best : null;
  }

  // =========================================================================
  // DETERMINISTIC ACCOUNTING CALCULATOR (NO AI MATH!)
  // =========================================================================
  function buildDeterministicPlan(parsed, appState) {
    const intent = String(parsed?.intent || 'query').trim().toLowerCase();
    const todayJalali = AbanData.getTodayJalali(); // YYYY/MM/DD Latin digits, Asia/Tehran
    const { customers, items } = appState;

    // 1. INVOICE / PROFORMA
    if (intent === 'invoice' || intent === 'proforma') {
      const isProforma = intent === 'proforma';
      const customer = findBestCustomer(customers, parsed.customerCode, parsed.customerName);

      if (!isProforma && !customer) {
        return {
          error: `مشتری «${parsed.customerName || parsed.customerCode || 'نامشخص'}» در لیست مشتریان یافت نشد. ابتدا مشتری را تعریف کنید یا نام دقیق‌تر را بگویید.`
        };
      }

      const rawLines = Array.isArray(parsed.lines) ? parsed.lines : [];
      if (rawLines.length === 0) {
        return { error: 'هیچ قلم کالایی در دستور شما تشخیص داده نشد. لطفاً نام کالا و تعداد را مشخص کنید.' };
      }

      const computedLines = [];
      for (const rl of rawLines) {
        const matchedItem = findBestItem(items, rl.itemCode, rl.itemName);
        if (!matchedItem) {
          return {
            error: `کالای «${rl.itemName || rl.itemCode || 'نامشخص'}» در نرخ‌نامه آبان کلکتور پیدا نشد.`
          };
        }

        const unit = matchedItem['واحد'];
        const isPort = unit === 'حفره';
        const overridePrice = AbanData.parseAmount(rl.unit_price_override);
        const unitPrice = overridePrice > 0 ? overridePrice : AbanData.parseAmount(matchedItem['قیمت واحد (تومان)']);

        let branches = 1;
        let holesPerBranch = 1;
        let qty = 1;
        let totalQty = 1;
        let rowTotal = 0;

        if (isPort) {
          const parsedBranches = Math.max(0, Number(rl.branches) || 0);
          const parsedHoles = Math.max(0, Number(rl.holes_per_branch) || 0);
          const parsedFallbackQty = Math.max(0, Number(rl.qty) || 0);

          if (parsedBranches > 0 && parsedHoles > 0) {
            branches = parsedBranches;
            holesPerBranch = parsedHoles;
          } else if (parsedHoles > 0) {
            branches = 1;
            holesPerBranch = parsedHoles;
          } else if (parsedFallbackQty > 0) {
            branches = 1;
            holesPerBranch = parsedFallbackQty;
          } else {
            return {
              error: `برای «${matchedItem['نام کالا / خدمات']}» تعداد (عدد) و تعداد حفره هر عدد مشخص نشده است (مثلاً ۱۰ عدد ۷ حفره).`
            };
          }
          totalQty = branches * holesPerBranch;
          rowTotal = totalQty * unitPrice;
        } else {
          qty = Math.max(0, Number(rl.qty) || Number(rl.branches) || 0);
          if (qty <= 0) {
            return { error: `تعداد کالای «${matchedItem['نام کالا / خدمات']}» مشخص نشده است.` };
          }
          totalQty = qty;
          rowTotal = qty * unitPrice;
        }

        computedLines.push({
          itemCode: matchedItem['کد کالا'],
          itemName: matchedItem['نام کالا / خدمات'],
          unit,
          isPort,
          branches,
          holesPerBranch,
          qty,
          totalQty,
          unitPrice,
          rowTotal
        });
      }

      const subtotal = computedLines.reduce((sum, l) => sum + l.rowTotal, 0);
      const discount = Math.max(0, AbanData.parseAmount(parsed.discount));
      const shipping = Math.max(0, AbanData.parseAmount(parsed.shipping));
      const totalAmount = Math.max(0, subtotal - discount + shipping);

      const prevBalance = customer ? AbanData.parseAmount(customer['مانده بدهی فعلی (تومان)']) : 0;
      const newBalance = isProforma ? prevBalance : prevBalance + totalAmount;
      const nextInvNumber = appState.invoice?.invoiceNumber || '1105';
      const note = String(parsed.note || '').trim();

      const lineDescriptions = computedLines.map((l) => {
        if (l.isPort) {
          return `${l.itemName} (${AbanData.toPersianDigits(l.branches)} عدد × ${AbanData.toPersianDigits(l.holesPerBranch)} حفره = ${l.totalQty} حفره)`;
        }
        return `${l.itemName} (${AbanData.toPersianDigits(l.totalQty)} ${l.unit})`;
      });

      const fullDescription = `فاکتور #${nextInvNumber} | ${lineDescriptions.join(' + ')}${
        discount > 0 ? ` | تخفیف: ${AbanData.formatToman(discount)}` : ''
      }${shipping > 0 ? ` | ارسال: ${AbanData.formatToman(shipping)}` : ''}${
        note ? ` | یادداشت (${AbanData.toPersianDigits(todayJalali)}): ${note}` : ''
      }`;

      return {
        intent,
        requiresConfirmation: !isProforma,
        date: todayJalali,
        invoiceNumber: nextInvNumber,
        customer,
        customerNameFallback: customer ? customer['نام مشتری'] : (parsed.customerName || 'مشتری عمومی'),
        lines: computedLines,
        subtotal,
        discount,
        shipping,
        totalAmount,
        prevBalance,
        newBalance,
        note,
        description: fullDescription
      };
    }

    // 2. PAYMENT (واریزی / دریافت وجه)
    if (intent === 'payment') {
      const customer = findBestCustomer(customers, parsed.customerCode, parsed.customerName);
      if (!customer) {
        return {
          error: `مشتری «${parsed.customerName || parsed.customerCode || 'نامشخص'}» جهت ثبت واریزی یافت نشد.`
        };
      }
      const amount = AbanData.parseAmount(parsed.amount);
      if (amount <= 0) {
        return { error: 'مبلغ واریزی باید بیشتر از صفر باشد. لطفاً مبلغ دقیق را به تومان ذکر کنید.' };
      }
      const prevBalance = AbanData.parseAmount(customer['مانده بدهی فعلی (تومان)']);
      const newBalance = prevBalance - amount;
      const note = String(parsed.note || '').trim() || 'واریزی ثبت‌شده از طریق دستیار هوشمند';

      return {
        intent: 'payment',
        requiresConfirmation: true,
        date: todayJalali,
        customer,
        amount,
        prevBalance,
        newBalance,
        note
      };
    }

    // 3. UPDATE ITEM PRICE (تغییر قیمت کالا)
    if (intent === 'update_price') {
      const item = findBestItem(items, parsed.itemCode, parsed.itemName);
      if (!item) {
        return { error: `کالای «${parsed.itemName || parsed.itemCode || 'نامشخص'}» در نرخ‌نامه یافت نشد.` };
      }
      const newPrice = AbanData.parseAmount(parsed.new_price);
      if (newPrice <= 0) {
        return { error: 'قیمت جدید کالا باید بیشتر از صفر باشد.' };
      }
      const oldPrice = AbanData.parseAmount(item['قیمت واحد (تومان)']);
      return {
        intent: 'update_price',
        requiresConfirmation: true,
        date: todayJalali,
        item,
        oldPrice,
        newPrice
      };
    }

    // 4. ADD CUSTOMER (تعریف مشتری جدید)
    if (intent === 'add_customer') {
      const name = String(parsed.name || '').trim();
      if (!name) {
        return { error: 'لطفاً نام مشتری جدید را مشخص کنید.' };
      }
      const phone = AbanData.toEnglishDigits(String(parsed.phone || '').trim());
      const initialBalance = Math.max(0, AbanData.parseAmount(parsed.initial_balance));
      return {
        intent: 'add_customer',
        requiresConfirmation: true,
        date: todayJalali,
        name,
        phone,
        initialBalance
      };
    }

    // 5. ADD ITEM (افزودن کالای جدید)
    if (intent === 'add_item') {
      const name = String(parsed.name || '').trim();
      const unit = parsed.unit === 'حفره' ? 'حفره' : 'عدد';
      const price = AbanData.parseAmount(parsed.price);
      if (!name || price <= 0) {
        return { error: 'برای افزودن کالای جدید، نام کالا و قیمت واحد (تومان) الزامی است.' };
      }
      return {
        intent: 'add_item',
        requiresConfirmation: true,
        date: todayJalali,
        name,
        unit,
        price
      };
    }

    // 6. READ-ONLY QUERY (استعلام قیمت، مانده حساب، بدهکاران، گزارش کلی)
    return buildDeterministicQueryReply(parsed, appState, todayJalali);
  }

  function buildDeterministicQueryReply(parsed, appState, todayJalali) {
    const qType = String(parsed?.query_type || 'general').toLowerCase();
    const { customers, items } = appState;

    if (qType === 'price') {
      const specific = findBestItem(items, parsed.itemCode, parsed.itemName);
      if (specific && (parsed.itemCode || (parsed.itemName && !normalizeFa(parsed.itemName).includes('همه')))) {
        const extraCollectors =
          normalizeFa(parsed.itemName).includes('کلکتور') && !normalizeFa(parsed.itemName).includes('یک اینچ') && !normalizeFa(parsed.itemName).includes('چهارم')
            ? items.filter((it) => it['واحد'] === 'حفره')
            : [specific];

        const linesHtml = extraCollectors
          .map(
            (it) =>
              `<div class="ai-kv-row"><span>${escapeHtml(it['نام کالا / خدمات'])} (${escapeHtml(it['کد کالا'])})</span><strong>${AbanData.formatToman(it['قیمت واحد (تومان)'])} / هر ${escapeHtml(it['واحد'])}</strong></div>`
          )
          .join('');
        return {
          intent: 'query',
          requiresConfirmation: false,
          title: 'استعلام نرخ روز محصولات آبان کلکتور',
          bodyHtml: linesHtml
        };
      }

      // Full price list
      const allHtml = items
        .map(
          (it) =>
            `<div class="ai-kv-row"><span>${escapeHtml(it['نام کالا / خدمات'])} (${escapeHtml(it['واحد'])})</span><strong>${AbanData.formatToman(it['قیمت واحد (تومان)'])}</strong></div>`
        )
        .join('');
      return {
        intent: 'query',
        requiresConfirmation: false,
        title: `نرخ‌نامه کامل اقلام (${AbanData.toPersianDigits(todayJalali)})`,
        bodyHtml: allHtml
      };
    }

    if (qType === 'customer_balance') {
      const cust = findBestCustomer(customers, parsed.customerCode, parsed.customerName);
      if (!cust) {
        return {
          intent: 'query',
          requiresConfirmation: false,
          title: 'استعلام حساب مشتری',
          bodyHtml: `<div style="color:var(--text-secondary);">مشتری «${escapeHtml(parsed.customerName || 'نامشخص')}» در دفتر کل یافت نشد.</div>`
        };
      }
      const debt = AbanData.parseAmount(cust['مانده بدهی فعلی (تومان)']);
      return {
        intent: 'query',
        requiresConfirmation: false,
        title: `وضعیت حساب ${cust['نام مشتری']} (${cust['کد مشتری']})`,
        bodyHtml: `
          <div class="ai-kv-row"><span>شماره تماس:</span><strong dir="ltr">${AbanData.toPersianDigits(cust['شماره تماس'] || '—')}</strong></div>
          <div class="ai-kv-row"><span>مانده بدهی فعلی:</span><strong style="color:${debt > 0 ? '#FDA4AF' : 'var(--emerald)'};">${debt > 0 ? AbanData.formatToman(debt) : '۰ تومان (تسویه کامل)'}</strong></div>
          <div class="ai-kv-row"><span>آخرین تراکنش:</span><strong>${AbanData.toPersianDigits(cust['تاریخ آخرین تراکنش'] || '—')}</strong></div>
        `
      };
    }

    if (qType === 'debtors') {
      const debtors = [...customers]
        .filter((c) => AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']) > 0)
        .sort((a, b) => AbanData.parseAmount(b['مانده بدهی فعلی (تومان)']) - AbanData.parseAmount(a['مانده بدهی فعلی (تومان)']));

      const totalDebt = debtors.reduce((s, c) => s + AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']), 0);
      const listHtml = debtors.length
        ? debtors
            .slice(0, 6)
            .map(
              (c) =>
                `<div class="ai-kv-row"><span>${escapeHtml(c['نام مشتری'])}</span><strong style="color:#FDA4AF;">${AbanData.formatToman(c['مانده بدهی فعلی (تومان)'])}</strong></div>`
            )
            .join('') +
          `<div class="ai-kv-row ai-kv-total"><span>جمع کل مطالبات باز:</span><strong>${AbanData.formatToman(totalDebt)}</strong></div>`
        : '<div>در حال حاضر هیچ مشتری بدهکاری وجود ندارد.</div>';

      return {
        intent: 'query',
        requiresConfirmation: false,
        title: `لیست مشتریان بدهکار (${AbanData.toPersianDigits(debtors.length)} نفر)`,
        bodyHtml: listHtml
      };
    }

    if (qType === 'summary') {
      const totalDebt = customers.reduce((s, c) => s + Math.max(0, AbanData.parseAmount(c['مانده بدهی فعلی (تومان)'])), 0);
      const pendingInvoices = appState.transactions.filter(
        (t) => AbanData.isInvoiceTransaction(t) && !AbanData.parseDeliveryStatus(t).delivered
      ).length;
      return {
        intent: 'query',
        requiresConfirmation: false,
        title: `خلاصه لحظه‌ای سامانه آبان کلکتور (${AbanData.toPersianDigits(todayJalali)})`,
        bodyHtml: `
          <div class="ai-kv-row"><span>تعداد مشتریان فعال:</span><strong>${AbanData.toPersianDigits(customers.length)} طرف حساب</strong></div>
          <div class="ai-kv-row"><span>مجموع مطالبات باز:</span><strong style="color:#FDA4AF;">${AbanData.formatToman(totalDebt)}</strong></div>
          <div class="ai-kv-row"><span>فاکتورهای در انتظار تحویل:</span><strong style="color:#FCD34D;">${AbanData.toPersianDigits(pendingInvoices)} فاکتور</strong></div>
          <div class="ai-kv-row"><span>اقلام ثبت‌شده در نرخ‌نامه:</span><strong>${AbanData.toPersianDigits(items.length)} کالا</strong></div>
        `
      };
    }

    return {
      intent: 'query',
      requiresConfirmation: false,
      title: 'پاسخ دستیار هوشمند آبان کلکتور',
      bodyHtml: `<div style="line-height:1.7;">${escapeHtml(
        parsed?.reply_fa ||
          'دستور شما دریافت شد. می‌توانید به‌صورت صوتی یا متنی درخواست صدور فاکتور، پیش‌فاکتور، ثبت واریزی، تغییر قیمت، تعریف مشتری یا استعلام نرخ بدهید.'
      )}</div>`
    };
  }

  // =========================================================================
  // CHAT RENDERING & CONFIRMATION CARDS
  // =========================================================================
  function normalizePersianColloquial(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    // Normalize Arabic letters to Persian
    s = s.replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/ة/g, 'ه');
    // Convert Persian/Arabic digits to English for consistent parsing
    if (window.AbanData && typeof AbanData.toEnglishDigits === 'function') {
      s = AbanData.toEnglishDigits(s);
    }
    // Collapse extra spaces & unify common colloquial collector phrasing
    s = s.replace(/\u200c+/g, '\u200c').replace(/\s+/g, ' ');
    s = s.replace(/پیش\s*فاکتور/g, 'پیش‌فاکتور');
    s = s.replace(/(یه|یک)\s*دونه|یدونه/g, '1 عدد');
    s = s.replace(/شاخه/g, 'عدد');
    return s.trim();
  }

  function appendUserBubble(text, isVoice = false) {
    const body = $('ai-chat-messages');
    const div = document.createElement('div');
    div.className = 'ai-msg ai-msg-user';
    div.innerHTML = `
      <div class="ai-bubble-user">
        ${isVoice ? '<span class="ai-voice-tag">🎙️ متن تشخیص‌داده‌شده از ویس</span>' : ''}
        <div>${escapeHtml(text)}</div>
        ${isVoice ? '<button type="button" class="btn btn-ghost btn-sm ai-edit-transcript-btn" style="margin-top:6px; padding:2px 8px; font-size:0.72rem; min-height:28px;">ویرایش متن و ارسال مجدد</button>' : ''}
      </div>
    `;
    if (isVoice) {
      div.querySelector('.ai-edit-transcript-btn')?.addEventListener('click', () => {
        const input = $('ai-text-input');
        if (input) {
          input.value = text;
          input.focus();
        }
      });
    }
    body.appendChild(div);
    scrollChatToBottom();
  }

  function appendBotStatusBubble(text, isError = false) {
    const body = $('ai-chat-messages');
    const div = document.createElement('div');
    div.className = 'ai-msg ai-msg-bot';
    div.innerHTML = `
      <div class="ai-bubble-bot ${isError ? 'ai-bubble-error' : ''}">
        ${escapeHtml(text)}
      </div>
    `;
    body.appendChild(div);
    scrollChatToBottom();
    return div;
  }

  function appendLoadingBubble(label = 'در حال تحلیل دستور حسابداری...') {
    const body = $('ai-chat-messages');
    const div = document.createElement('div');
    div.className = 'ai-msg ai-msg-bot';
    div.innerHTML = `
      <div class="ai-bubble-bot ai-thinking-bubble">
        <span class="ai-spinner"></span>
        <span>${escapeHtml(label)}</span>
      </div>
    `;
    body.appendChild(div);
    scrollChatToBottom();
    return div;
  }

  function renderPlanCard(plan) {
    const body = $('ai-chat-messages');
    const wrap = document.createElement('div');
    wrap.className = 'ai-msg ai-msg-bot';

    // Read-only Query Card
    if (plan.intent === 'query') {
      wrap.innerHTML = `
        <div class="ai-preview-card ai-card-query">
          <div class="ai-card-head">
            <span class="badge badge-cyan">استعلام لحظه‌ای</span>
            <strong>${escapeHtml(plan.title)}</strong>
          </div>
          <div class="ai-card-body">${plan.bodyHtml}</div>
        </div>
      `;
      body.appendChild(wrap);
      scrollChatToBottom();
      return;
    }

    const actionId = 'ACT-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
    let badgeText = '';
    let badgeClass = 'badge-brass';
    let title = '';
    let detailsHtml = '';

    if (plan.intent === 'invoice' || plan.intent === 'proforma') {
      const isPro = plan.intent === 'proforma';
      badgeText = isPro ? 'پیش‌فاکتور (بدون ثبت بدهی)' : 'پیش‌نمایش فاکتور قطعی';
      badgeClass = isPro ? 'badge-amber' : 'badge-brass';
      title = `${isPro ? 'پیش‌فاکتور' : 'فاکتور #' + AbanData.toPersianDigits(plan.invoiceNumber)} — ${plan.customerNameFallback}`;

      const linesHtml = plan.lines
        .map((l) => {
          const qtyDetail = l.isPort
            ? `${AbanData.toPersianDigits(l.branches)} عدد × ${AbanData.toPersianDigits(l.holesPerBranch)} حفره = ${AbanData.formatNumber(l.totalQty)} حفره`
            : `${AbanData.formatNumber(l.totalQty)} ${l.unit}`;
          return `
            <div class="ai-line-item">
              <div>
                <strong>${escapeHtml(l.itemName)}</strong>
                <div style="font-size:0.75rem; color:var(--text-secondary);">${qtyDetail} × ${AbanData.formatNumber(l.unitPrice)} ت</div>
              </div>
              <strong style="color:var(--brass-bright);">${AbanData.formatToman(l.rowTotal)}</strong>
            </div>
          `;
        })
        .join('');

      detailsHtml = `
        <div class="ai-kv-row"><span>تاریخ سند:</span><strong>${AbanData.toPersianDigits(plan.date)}</strong></div>
        <div class="ai-lines-box">${linesHtml}</div>
        ${plan.discount > 0 ? `<div class="ai-kv-row"><span>تخفیف:</span><strong style="color:var(--emerald);">− ${AbanData.formatToman(plan.discount)}</strong></div>` : ''}
        ${plan.shipping > 0 ? `<div class="ai-kv-row"><span>هزینه ارسال:</span><strong>+ ${AbanData.formatToman(plan.shipping)}</strong></div>` : ''}
        <div class="ai-kv-row ai-kv-total"><span>جمع کل فاکتور:</span><strong>${AbanData.formatToman(plan.totalAmount)}</strong></div>
        ${
          !isPro
            ? `<div class="ai-kv-row"><span>مانده قبلی ← مانده جدید:</span><strong>${AbanData.formatNumber(plan.prevBalance)} ← ${AbanData.formatToman(plan.newBalance)}</strong></div>`
            : ''
        }
        ${plan.note ? `<div class="ai-kv-row"><span>توضیح:</span><span>${escapeHtml(plan.note)}</span></div>` : ''}
      `;
    } else if (plan.intent === 'payment') {
      badgeText = 'ثبت واریزی / دریافت وجه';
      badgeClass = 'badge-emerald';
      title = plan.customer['نام مشتری'];
      detailsHtml = `
        <div class="ai-kv-row"><span>کد مشتری:</span><strong>${escapeHtml(plan.customer['کد مشتری'])}</strong></div>
        <div class="ai-kv-row"><span>تاریخ واریز:</span><strong>${AbanData.toPersianDigits(plan.date)}</strong></div>
        <div class="ai-kv-row ai-kv-total"><span>مبلغ دریافتی:</span><strong style="color:var(--emerald);">${AbanData.formatToman(plan.amount)}</strong></div>
        <div class="ai-kv-row"><span>مانده قبلی ← مانده جدید:</span><strong>${AbanData.formatNumber(plan.prevBalance)} ← ${AbanData.formatToman(plan.newBalance)}</strong></div>
        <div class="ai-kv-row"><span>شرح / پیگیری:</span><span>${escapeHtml(plan.note)}</span></div>
      `;
    } else if (plan.intent === 'update_price') {
      badgeText = 'بروزرسانی نرخ کالا';
      badgeClass = 'badge-cyan';
      title = `${plan.item['نام کالا / خدمات']} (${plan.item['کد کالا']})`;
      detailsHtml = `
        <div class="ai-kv-row"><span>واحد فروش:</span><strong>${escapeHtml(plan.item['واحد'])}</strong></div>
        <div class="ai-kv-row"><span>قیمت قبلی:</span><span>${AbanData.formatToman(plan.oldPrice)}</span></div>
        <div class="ai-kv-row ai-kv-total"><span>قیمت جدید:</span><strong style="color:var(--cyan-accent);">${AbanData.formatToman(plan.newPrice)}</strong></div>
        <div class="ai-kv-row"><span>تاریخ اعمال:</span><strong>${AbanData.toPersianDigits(plan.date)}</strong></div>
      `;
    } else if (plan.intent === 'add_customer') {
      badgeText = 'تعریف مشتری جدید';
      badgeClass = 'badge-brass';
      title = plan.name;
      detailsHtml = `
        <div class="ai-kv-row"><span>نام طرف حساب:</span><strong>${escapeHtml(plan.name)}</strong></div>
        <div class="ai-kv-row"><span>شماره تماس:</span><strong dir="ltr">${AbanData.toPersianDigits(plan.phone || '—')}</strong></div>
        <div class="ai-kv-row"><span>مانده بدهی اولیه:</span><strong>${AbanData.formatToman(plan.initialBalance)}</strong></div>
        <div class="ai-kv-row"><span>تاریخ ثبت:</span><strong>${AbanData.toPersianDigits(plan.date)}</strong></div>
      `;
    } else if (plan.intent === 'add_item') {
      badgeText = 'افزودن کالای جدید';
      badgeClass = 'badge-brass';
      title = plan.name;
      detailsHtml = `
        <div class="ai-kv-row"><span>نام کالا:</span><strong>${escapeHtml(plan.name)}</strong></div>
        <div class="ai-kv-row"><span>واحد شمارش:</span><strong>${escapeHtml(plan.unit)}</strong></div>
        <div class="ai-kv-row ai-kv-total"><span>قیمت واحد:</span><strong>${AbanData.formatToman(plan.price)}</strong></div>
        <div class="ai-kv-row"><span>تاریخ ثبت:</span><strong>${AbanData.toPersianDigits(plan.date)}</strong></div>
      `;
    }

    let footerHtml = '';
    if (plan.requiresConfirmation) {
      aiState.pendingActions.set(actionId, plan);
      footerHtml = `
        <div class="ai-card-actions" id="ai-actions-${actionId}">
          <button type="button" class="btn btn-emerald btn-sm" data-ai-confirm="${actionId}">
            ✅ تأیید و ثبت
          </button>
          <button type="button" class="btn btn-danger-ghost btn-sm" data-ai-cancel="${actionId}">
            ❌ لغو
          </button>
        </div>
      `;
    } else if (plan.intent === 'proforma') {
      aiState.pendingActions.set(actionId, plan);
      footerHtml = `
        <div class="ai-card-actions">
          <button type="button" class="btn btn-cyan btn-sm" data-ai-open-proforma="${actionId}" style="width:100%;">
            📄 باز کردن و چاپ در فرم پیش‌فاکتور
          </button>
        </div>
      `;
    }

    wrap.innerHTML = `
      <div class="ai-preview-card">
        <div class="ai-card-head">
          <span class="badge ${badgeClass}">${badgeText}</span>
          <strong>${escapeHtml(title)}</strong>
        </div>
        <div class="ai-card-body">${detailsHtml}</div>
        ${footerHtml}
      </div>
    `;

    body.appendChild(wrap);
    scrollChatToBottom();

    // Bind Confirm / Cancel / Proforma buttons
    const confirmBtn = wrap.querySelector(`[data-ai-confirm="${actionId}"]`);
    const cancelBtn = wrap.querySelector(`[data-ai-cancel="${actionId}"]`);
    const proformaBtn = wrap.querySelector(`[data-ai-open-proforma="${actionId}"]`);

    if (confirmBtn) {
      confirmBtn.addEventListener('click', () => executeConfirmedAction(actionId, confirmBtn));
    }
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        aiState.pendingActions.delete(actionId);
        const actionsBar = $(`ai-actions-${actionId}`);
        if (actionsBar) {
          actionsBar.innerHTML = `<span class="badge badge-rose">❌ عملیات توسط کاربر لغو شد (تغییری ثبت نگردید)</span>`;
        }
      });
    }
    if (proformaBtn) {
      proformaBtn.addEventListener('click', () => {
        const p = aiState.pendingActions.get(actionId);
        if (p && window.AbanApp) {
          window.AbanApp.loadProformaIntoBuilder({
            customerCode: p.customer ? p.customer['کد مشتری'] : '',
            lines: p.lines,
            discount: p.discount,
            shipping: p.shipping,
            note: p.note
          });
          toggleAssistantPanel(false);
          window.AbanApp.showToast('پیش‌فاکتور در فرم صدور بارگذاری شد و آماده چاپ است', 'info');
        }
      });
    }
  }

  // =========================================================================
  // EXECUTE CONFIRMED WRITE ACTION AGAINST GOOGLE SHEETS + LIVE UI SYNC
  // =========================================================================
  async function executeConfirmedAction(actionId, triggerBtn) {
    const plan = aiState.pendingActions.get(actionId);
    if (!plan || !window.AbanApp) return;

    const appState = window.AbanApp.getState();
    const actionsBar = $(`ai-actions-${actionId}`);
    if (triggerBtn) triggerBtn.disabled = true;
    if (actionsBar) {
      actionsBar.innerHTML = `<span class="ai-spinner"></span><span style="font-size:0.8rem; color:var(--cyan-accent);">در حال ثبت در گوگل شیت...</span>`;
    }

    try {
      if (plan.intent === 'invoice') {
        const res = await AbanAPI.recordTransaction(
          {
            customerCode: plan.customer['کد مشتری'],
            type: 'فاکتور فروش',
            amount: plan.totalAmount,
            description: plan.description,
            date: plan.date
          },
          appState
        );

        plan.customer['مانده بدهی فعلی (تومان)'] = res.newBalance;
        plan.customer['تاریخ آخرین تراکنش'] = plan.date;
        res.transaction._rowIndex = appState.transactions.length;
        appState.transactions.push(res.transaction);

        window.AbanApp.syncAfterExternalWrite({ mode: res.mode, refreshInvoiceNumber: true });
        window.AbanApp.showToast(
          `فاکتور #${AbanData.toPersianDigits(plan.invoiceNumber)} به مبلغ ${AbanData.formatToman(plan.totalAmount)} ثبت شد`,
          'success'
        );
      } else if (plan.intent === 'payment') {
        const res = await AbanAPI.recordTransaction(
          {
            customerCode: plan.customer['کد مشتری'],
            type: 'دریافت وجه',
            amount: plan.amount,
            description: plan.note,
            date: plan.date
          },
          appState
        );

        plan.customer['مانده بدهی فعلی (تومان)'] = res.newBalance;
        plan.customer['تاریخ آخرین تراکنش'] = plan.date;
        res.transaction._rowIndex = appState.transactions.length;
        appState.transactions.push(res.transaction);

        window.AbanApp.syncAfterExternalWrite({ mode: res.mode });
        window.AbanApp.showToast(
          `واریزی ${AbanData.formatToman(plan.amount)} برای ${plan.customer['نام مشتری']} ثبت شد`,
          'success'
        );
      } else if (plan.intent === 'update_price') {
        const res = await AbanAPI.updateItemPrice({
          code: plan.item['کد کالا'],
          price: plan.newPrice,
          date: plan.date
        });

        plan.item['قیمت واحد (تومان)'] = plan.newPrice;
        plan.item['تاریخ آخرین تغییر قیمت'] = plan.date;

        window.AbanApp.syncAfterExternalWrite({ mode: res.mode });
        window.AbanApp.showToast(
          `قیمت «${plan.item['نام کالا / خدمات']}» به ${AbanData.formatToman(plan.newPrice)} بروزرسانی شد`,
          'success'
        );
      } else if (plan.intent === 'add_customer') {
        const res = await AbanAPI.addCustomer(
          {
            name: plan.name,
            phone: plan.phone,
            initialBalance: plan.initialBalance,
            date: plan.date
          },
          appState.customers
        );

        appState.customers.push(res.customer);
        if (plan.initialBalance > 0) {
          appState.transactions.push({
            _rowIndex: appState.transactions.length,
            'تاریخ': plan.date,
            'نام مشتری': res.customer['نام مشتری'],
            'نوع تراکنش': 'مانده اول دوره',
            'مبلغ (تومان)': plan.initialBalance,
            'مانده قبلی': 0,
            'مانده جدید': plan.initialBalance,
            'توضیحات / شماره پیگیری': 'ثبت مانده بدهی اولیه توسط دستیار هوشمند'
          });
        }

        window.AbanApp.syncAfterExternalWrite({ mode: res.mode });
        window.AbanApp.showToast(`مشتری «${res.customer['نام مشتری']}» (${res.customer['کد مشتری']}) ثبت شد`, 'success');
      } else if (plan.intent === 'add_item') {
        const res = await AbanAPI.addItem(
          {
            name: plan.name,
            unit: plan.unit,
            price: plan.price,
            date: plan.date
          },
          appState.items
        );

        appState.items.push(res.item);
        window.AbanApp.syncAfterExternalWrite({ mode: res.mode });
        window.AbanApp.showToast(`کالای «${res.item['نام کالا / خدمات']}» (${res.item['کد کالا']}) به نرخ‌نامه اضافه شد`, 'success');
      }

      aiState.pendingActions.delete(actionId);
      if (actionsBar) {
        actionsBar.innerHTML = `<span class="badge badge-emerald">✅ با موفقیت در سامانه و گوگل شیت ثبت شد</span>`;
      }
    } catch (err) {
      if (actionsBar) {
        actionsBar.innerHTML = `<span class="badge badge-rose">خطا در ثبت: ${escapeHtml(err.message || 'خطای نامشخص')}</span>`;
      }
      window.AbanApp.showToast('خطا در ثبت عملیات: ' + (err.message || ''), 'error');
    }
  }

  // =========================================================================
  // GROQ API KEY SETTINGS PANEL CONTROLLER (INDEPENDENT OF GOOGLE SHEETS KEY)
  // =========================================================================
  function setGroqStatus(message, type = 'info') {
    const el = $('ai-groq-status-msg');
    if (!el) return;
    if (!message) {
      el.className = 'ai-groq-status-msg hidden';
      el.textContent = '';
      return;
    }
    el.className = `ai-groq-status-msg status-${type}`;
    el.textContent = message;
  }

  function populateGroqModelSelect(discoveredModels = [], preferredModel = '') {
    const sel = $('ai-groq-model-select');
    const customInp = $('ai-groq-model-custom');
    if (!sel) return;

    const saved = String(preferredModel || AbanAPI.getGroqChatModel()).trim();
    const list = Array.isArray(discoveredModels) && discoveredModels.length > 0
      ? [...new Set(discoveredModels)]
      : [saved || 'openai/gpt-oss-20b'];

    let chosen = saved;
    if (!list.includes(chosen)) {
      if (list.includes('openai/gpt-oss-20b')) {
        chosen = 'openai/gpt-oss-20b';
      } else {
        chosen = list[0];
      }
    }

    sel.innerHTML = list
      .map((id) => `<option value="${escapeHtml(id)}" ${id === chosen ? 'selected' : ''}>${escapeHtml(id)}</option>`)
      .join('');
    sel.value = chosen;

    if (customInp) {
      customInp.value = chosen;
    }
  }

  function toggleGroqSettings(forceState) {
    const panel = $('ai-settings-panel');
    const keyInput = $('ai-groq-key-input');
    if (!panel) return;
    const isCurrentlyHidden = panel.classList.contains('hidden');
    const shouldOpen = typeof forceState === 'boolean' ? forceState : isCurrentlyHidden;

    panel.classList.toggle('hidden', !shouldOpen);
    if (shouldOpen) {
      if (keyInput) {
        keyInput.value = AbanAPI.getGroqApiKey();
        keyInput.type = 'password';
        if (!isTouchOrMobile()) setTimeout(() => keyInput.focus(), 60);
      }
      const sel = $('ai-groq-model-select');
      const currentOptions = sel ? Array.from(sel.options).map((o) => o.value) : [];
      populateGroqModelSelect(currentOptions.length > 1 ? currentOptions : [], AbanAPI.getGroqChatModel());
    }
  }

  function ensureGroqKeyPresent() {
    if (AbanAPI.getGroqApiKey()) return true;
    appendBotStatusBubble('لطفاً ابتدا کلید Groq API خود را از بخش تنظیمات (آیکون ⚙️) وارد و ذخیره کنید.', true);
    toggleGroqSettings(true);
    return false;
  }

  // =========================================================================
  // MAIN TEXT & VOICE COMMAND PIPELINE
  // =========================================================================
  async function handleUserCommand(rawText, { fromVoice = false } = {}) {
    const text = String(rawText || '').trim();
    if (!text || aiState.isBusy) return;

    if (!ensureGroqKeyPresent()) return;

    aiState.isBusy = true;
    appendUserBubble(text, fromVoice);
    const loader = appendLoadingBubble('در حال تحلیل هوشمند دستور و محاسبه دقیق...');

    try {
      const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], items: [], transactions: [] };
      const normalizedText = normalizePersianColloquial(text);
      const parsed = await AbanAPI.parseAccountingIntentWithGroq(normalizedText, {
        customers: appState.customers,
        items: appState.items
      });

      loader.remove();

      const plan = buildDeterministicPlan(parsed, appState);
      if (plan.error) {
        appendBotStatusBubble(plan.error, true);
      } else {
        renderPlanCard(plan);
      }
    } catch (err) {
      loader.remove();
      if (err && err.message === 'GROQ_KEY_MISSING') {
        ensureGroqKeyPresent();
      } else {
        appendBotStatusBubble(err.message || 'خطا در پردازش دستور. لطفاً مجدداً تلاش کنید.', true);
      }
    } finally {
      aiState.isBusy = false;
    }
  }

  // =========================================================================
  // VOICE RECORDING (MediaRecorder API + iOS/Safari Fallback)
  // =========================================================================
  function pickSupportedMimeType() {
    if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
      return { mimeType: '', ext: 'webm' };
    }
    const candidates = [
      { mimeType: 'audio/webm;codecs=opus', ext: 'webm' },
      { mimeType: 'audio/webm', ext: 'webm' },
      { mimeType: 'audio/ogg;codecs=opus', ext: 'ogg' },
      { mimeType: 'audio/ogg', ext: 'ogg' },
      { mimeType: 'audio/mp4', ext: 'm4a' }
    ];
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
    }
    return { mimeType: '', ext: 'webm' };
  }

  function updateRecordingTimerUI() {
    const elapsedSec = Math.floor((Date.now() - aiState.recordStartTime) / 1000);
    const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
    const secs = String(elapsedSec % 60).padStart(2, '0');
    const timerEl = $('ai-record-timer');
    if (timerEl) {
      timerEl.textContent = AbanData.toPersianDigits(`${mins}:${secs}`);
    }
  }

  function cleanupRecordingResources() {
    aiState.isRecording = false;
    if (aiState.recordTimerId) {
      clearInterval(aiState.recordTimerId);
      aiState.recordTimerId = null;
    }
    if (aiState.mediaStream) {
      aiState.mediaStream.getTracks().forEach((track) => track.stop());
      aiState.mediaStream = null;
    }
    aiState.mediaRecorder = null;

    $('ai-recording-bar')?.classList.add('hidden');
    $('ai-chat-form')?.classList.remove('hidden');
    $('ai-mic-btn')?.classList.remove('recording');
  }

  async function startVoiceRecording() {
    if (aiState.isRecording || aiState.isBusy) return;

    if (!ensureGroqKeyPresent()) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      appendBotStatusBubble(
        'مرورگر شما از ضبط صوت پشتیبانی نمی‌کند یا صفحه در بستر امن (HTTPS / localhost) باز نشده است.',
        true
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      const { mimeType, ext } = pickSupportedMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      aiState.mediaStream = stream;
      aiState.mediaRecorder = recorder;
      aiState.audioChunks = [];
      aiState.recordingCancelled = false;
      aiState.isRecording = true;
      aiState.recordStartTime = Date.now();

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          aiState.audioChunks.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const wasCancelled = aiState.recordingCancelled;
        const chunks = [...aiState.audioChunks];
        cleanupRecordingResources();

        if (wasCancelled || chunks.length === 0) return;

        const blobType = mimeType || 'audio/webm';
        const audioBlob = new Blob(chunks, { type: blobType });
        const loader = appendLoadingBubble('🎙️ در حال تبدیل ویس فارسی به متن (Groq Whisper)...');
        aiState.isBusy = true;

        try {
          const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], items: [] };
          const transcript = await AbanAPI.transcribeAudioWithGroq(audioBlob, `voice.${ext}`, {
            customers: appState.customers || [],
            items: appState.items || []
          });
          loader.remove();
          aiState.isBusy = false;
          await handleUserCommand(transcript, { fromVoice: true });
        } catch (err) {
          loader.remove();
          aiState.isBusy = false;
          appendBotStatusBubble(err.message || 'خطا در تبدیل صوت به متن.', true);
        }
      };

      recorder.start(1000);
      $('ai-chat-form')?.classList.add('hidden');
      $('ai-recording-bar')?.classList.remove('hidden');
      $('ai-mic-btn')?.classList.add('recording');
      updateRecordingTimerUI();
      aiState.recordTimerId = setInterval(updateRecordingTimerUI, 500);
    } catch (err) {
      cleanupRecordingResources();
      let msg = 'خطا در دسترسی به میکروفون.';
      if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        msg = 'دسترسی میکروفون رد شد. لطفاً از تنظیمات مرورگر اجازه استفاده از میکروفون را فعال کنید.';
      } else if (err && err.name === 'NotFoundError') {
        msg = 'هیچ میکروفونی روی دستگاه شما شناسایی نشد.';
      }
      appendBotStatusBubble(msg, true);
    }
  }

  function stopVoiceRecording(cancel = false) {
    if (!aiState.isRecording || !aiState.mediaRecorder) return;
    aiState.recordingCancelled = cancel;
    try {
      if (aiState.mediaRecorder.state !== 'inactive') {
        aiState.mediaRecorder.stop();
      } else {
        cleanupRecordingResources();
      }
    } catch (e) {
      cleanupRecordingResources();
    }
  }

  // =========================================================================
  // PANEL CONTROLS & INITIALIZATION
  // =========================================================================
  function isTouchOrMobile() {
    return (
      window.innerWidth <= 768 ||
      (window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
    );
  }

  function updatePanelForVisualViewport() {
    const panel = $('ai-assistant-panel');
    if (!panel) return;
    if (!aiState.isOpen || window.innerWidth > 1024 || !window.visualViewport) {
      panel.style.height = '';
      panel.style.maxHeight = '';
      panel.style.bottom = '';
      return;
    }
    const vv = window.visualViewport;
    const keyboardInset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    if (keyboardInset > 80) {
      // Virtual keyboard is likely open: fit panel neatly above it
      panel.style.bottom = `${Math.round(keyboardInset + 8)}px`;
      panel.style.height = `${Math.max(220, Math.round(vv.height - 20))}px`;
      panel.style.maxHeight = `${Math.max(220, Math.round(vv.height - 20))}px`;
    } else {
      panel.style.bottom = '';
      panel.style.height = '';
      panel.style.maxHeight = '';
    }
  }

  function toggleAssistantPanel(forceState) {
    const panel = $('ai-assistant-panel');
    const fab = $('ai-assistant-fab');
    if (!panel || !fab) return;

    const nextOpen = typeof forceState === 'boolean' ? forceState : !aiState.isOpen;
    aiState.isOpen = nextOpen;
    panel.classList.toggle('open', nextOpen);
    fab.classList.toggle('active', nextOpen);

    if (nextOpen) {
      updatePanelForVisualViewport();
      if (!isTouchOrMobile()) {
        setTimeout(() => $('ai-text-input')?.focus(), 180);
      }
    } else {
      panel.style.height = '';
      panel.style.maxHeight = '';
      panel.style.bottom = '';
      if (aiState.isRecording) {
        stopVoiceRecording(true);
      }
    }
  }

  function resetChatMessages() {
    const body = $('ai-chat-messages');
    if (!body) return;
    aiState.pendingActions.clear();
    body.innerHTML = `
      <div class="ai-msg ai-msg-bot">
        <div class="ai-bubble-bot">
          <strong>سلام! دستیار صوتی و متنی حسابداری آبان کلکتور آماده است.</strong>
          <div style="margin-top:6px; font-size:0.81rem; color:var(--text-secondary); line-height:1.7;">
            می‌توانید با دکمه میکروفون صحبت کنید یا بنویسید؛ مثلاً:<br/>
            • «فاکتور برای مهندس رضایی، ۱۰ عدد ۷ حفره کلکتور یک اینچ و ۲۰ عدد درپوش»<br/>
            • «واریزی ۱۵ میلیون تومان از پخش پارس با شماره پیگیری ۵۵۴۰»<br/>
            • «قیمت کلکتور یک و یک چهارم اینچ چنده؟»
          </div>
        </div>
      </div>
    `;
  }

  function initAssistantUI() {
    const fab = $('ai-assistant-fab');
    const closeBtn = $('ai-close-panel-btn');
    const clearBtn = $('ai-clear-chat-btn');
    const form = $('ai-chat-form');
    const input = $('ai-text-input');
    const micBtn = $('ai-mic-btn');
    const stopRecBtn = $('ai-stop-record-btn');
    const cancelRecBtn = $('ai-cancel-record-btn');
    const chipsContainer = $('ai-quick-chips');

    if (!fab || !form) return;

    resetChatMessages();

    // Render quick-action suggestion chips
    if (chipsContainer) {
      chipsContainer.innerHTML = QUICK_CHIPS.map(
        (chip, idx) =>
          `<button type="button" class="ai-chip-btn" data-chip-idx="${idx}">${escapeHtml(chip.label)}</button>`
      ).join('');

      chipsContainer.querySelectorAll('.ai-chip-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const chip = QUICK_CHIPS[Number(btn.getAttribute('data-chip-idx'))];
          if (!chip) return;
          if (chip.mode === 'send') {
            handleUserCommand(chip.text, { fromVoice: false });
          } else {
            input.value = chip.text;
            input.focus();
          }
        });
      });
    }

    fab.addEventListener('click', () => toggleAssistantPanel());
    closeBtn?.addEventListener('click', () => toggleAssistantPanel(false));
    clearBtn?.addEventListener('click', resetChatMessages);

    // Inline Groq API Key Settings bindings
    $('ai-settings-btn')?.addEventListener('click', () => toggleGroqSettings());
    $('ai-close-settings-btn')?.addEventListener('click', () => toggleGroqSettings(false));

    $('ai-toggle-key-vis')?.addEventListener('click', () => {
      const inp = $('ai-groq-key-input');
      if (!inp) return;
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });

    $('ai-groq-model-select')?.addEventListener('change', (e) => {
      const customInp = $('ai-groq-model-custom');
      if (customInp) customInp.value = e.target.value;
    });

    $('ai-save-groq-key-btn')?.addEventListener('click', () => {
      const inp = $('ai-groq-key-input');
      const sel = $('ai-groq-model-select');
      const customInp = $('ai-groq-model-custom');
      const trimmedKey = String(inp?.value || '').trim();
      const chosenModel = String(customInp?.value || sel?.value || '').trim() || 'openai/gpt-oss-20b';

      if (!trimmedKey) {
        setGroqStatus('لطفاً کلید معتبر Groq API (با پیشوند gsk_) وارد کنید.', 'error');
        return;
      }

      AbanAPI.saveGroqApiKey(trimmedKey);
      const savedModel = AbanAPI.saveGroqChatModel(chosenModel);
      if (inp) inp.value = trimmedKey;
      if (customInp) customInp.value = savedModel;
      if (sel && !Array.from(sel.options).some((o) => o.value === savedModel)) {
        populateGroqModelSelect([savedModel, ...Array.from(sel.options).map((o) => o.value)], savedModel);
      } else if (sel) {
        sel.value = savedModel;
      }

      setGroqStatus(`کلید و مدل (${savedModel}) با موفقیت ذخیره شد ✅`, 'ok');
      window.AbanApp?.showToast('کلید و مدل هوش مصنوعی Groq با موفقیت ذخیره شد', 'success');
    });

    $('ai-test-groq-key-btn')?.addEventListener('click', async () => {
      const btn = $('ai-test-groq-key-btn');
      const inp = $('ai-groq-key-input');
      const candidateKey = String(inp?.value || '').trim() || AbanAPI.getGroqApiKey();
      if (!candidateKey) {
        setGroqStatus('ابتدا کلید Groq API را وارد کنید.', 'error');
        return;
      }
      if (btn) btn.disabled = true;
      setGroqStatus('در حال بررسی اتصال و دریافت لیست مدل‌های فعال Groq...', 'info');
      try {
        const result = await AbanAPI.testGroqConnection(candidateKey);
        if (result.ok && Array.isArray(result.models) && result.models.length > 0) {
          populateGroqModelSelect(result.models, AbanAPI.getGroqChatModel());
          const countFa = AbanData.toPersianDigits(result.models.length);
          setGroqStatus(`${result.message} (${countFa} مدل گفتگو شناسایی شد)`, 'ok');
        } else {
          setGroqStatus(result.message, result.ok ? 'ok' : 'error');
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $('ai-clear-groq-key-btn')?.addEventListener('click', () => {
      AbanAPI.clearGroqApiKey();
      const inp = $('ai-groq-key-input');
      if (inp) inp.value = '';
      setGroqStatus('کلید Groq API از حافظه مرورگر پاک شد.', 'info');
      window.AbanApp?.showToast('کلید Groq API پاک شد', 'info');
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = input.value.trim();
      if (!val) return;
      input.value = '';
      handleUserCommand(val, { fromVoice: false });
    });

    micBtn?.addEventListener('click', () => {
      if (aiState.isRecording) {
        stopVoiceRecording(false);
      } else {
        startVoiceRecording();
      }
    });

    stopRecBtn?.addEventListener('click', () => stopVoiceRecording(false));
    cancelRecBtn?.addEventListener('click', () => stopVoiceRecording(true));

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', updatePanelForVisualViewport);
      window.visualViewport.addEventListener('scroll', updatePanelForVisualViewport);
    }
    window.addEventListener('resize', updatePanelForVisualViewport);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && aiState.isOpen) {
        toggleAssistantPanel(false);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', initAssistantUI);
})();
