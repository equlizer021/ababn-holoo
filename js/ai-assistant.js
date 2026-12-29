/**
 * «عمو حسابدار» — دستیار حسابداری Hold-to-Talk با TinyASR آفلاین و پیش‌نمایش فاکتور PDF (v17.0)
 * بدون مکالمه دوطرفه Live، بدون دکمه Mute و بدون چیپ‌های میانبر مشتری.
 */
(function () {
  'use strict';

  const HOLD_THRESHOLD_MS = 160;
  const CANCEL_SWIPE_PX = 82;

  const aiState = {
    isOpen: false,
    isBusy: false,
    isHolding: false,
    holdCancelled: false,
    holdAttemptId: 0,
    lastVoiceError: '',
    holdStartX: 0,
    holdStartedAt: 0,
    holdTimerId: null,
    liveTranscript: '',
    pendingActions: new Map(),
    lastPendingActionId: null,
    pendingInvoiceDraft: null,
    pendingAttachment: null,
    recentHistory: []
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

  function getNowTimeFa() {
    try {
      const now = new Date();
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      return AbanData.toPersianDigits(`${hh}:${mm}`);
    } catch (e) {
      return '۱۴:۳۰';
    }
  }

  function scrollChatToBottom() {
    const box = $('ai-chat-messages');
    if (box) {
      requestAnimationFrame(() => {
        box.scrollTop = box.scrollHeight;
      });
    }
  }

  function openChatSheet() {
    aiState.isOpen = true;
    $('ai-assistant-panel')?.classList.remove('hidden');
    scrollChatToBottom();
  }

  function closeChatSheet() {
    aiState.isOpen = false;
    $('ai-assistant-panel')?.classList.add('hidden');
  }

  function resetChatMessages() {
    const box = $('ai-chat-messages');
    if (!box) return;
    aiState.pendingActions.clear();
    aiState.pendingInvoiceDraft = null;
    box.innerHTML = `
      <div class="amo-day-divider">
        <strong>امروز</strong>
        <span>گفتگو با عمو حسابدار</span>
      </div>
    `;
  }

  function appendUserMessage(text, fromVoice = false, attachmentName = '') {
    const box = $('ai-chat-messages');
    if (!box) return;
    const div = document.createElement('div');
    div.className = 'amo-msg-user';
    const micIcon = fromVoice
      ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
           <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"></path>
           <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
         </svg>`
      : '';
    const attachBadge = attachmentName
      ? `<div class="amo-msg-attach-badge">
           <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
             <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
           </svg>
           <span>${escapeHtml(attachmentName)}</span>
         </div>`
      : '';
    div.innerHTML = `
      ${attachBadge}
      <div>${escapeHtml(text || (attachmentName ? 'فایل برای بررسی ارسال شد' : ''))}</div>
      <div class="amo-msg-meta">
        <span class="amo-msg-time">${getNowTimeFa()}</span>
        ${micIcon}
      </div>
    `;
    box.appendChild(div);
    scrollChatToBottom();
  }

  function appendBotMessage(text) {
    const box = $('ai-chat-messages');
    if (!box) return;
    const div = document.createElement('div');
    div.className = 'amo-msg-bot';
    div.textContent = text;
    box.appendChild(div);
    scrollChatToBottom();
    return div;
  }

  // =========================================================================
  // RENDER APPROVED PDF INVOICE PREVIEW CARD IN CHAT (e822f8c0.jpg)
  // =========================================================================
  function buildInvoicePayloadFromDraft(draft, appState) {
    const invNo = String(appState?.invoice?.invoiceNumber || '1105');
    const today = AbanData.getTodayJalali();
    return {
      actionId: `ACT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      invoiceNo: invNo,
      date: today,
      customerCode: draft.customer ? draft.customer.code : '',
      customerName: draft.customer ? draft.customer.name : 'مشتری گرامی',
      lines: (draft.items || []).map((it) => ({
        code: it.code || it.itemCode || '',
        baseName: it.baseName || it.name || it.itemName || '',
        name: it.name || it.itemName || '',
        variantLabel: it.variantLabel || '',
        holeCount: Number(it.holeCount) || 0,
        ratePerHole: Number(it.ratePerHole) || 0,
        qty: it.qty,
        unit: 'عدد',
        unitPrice: it.unitPrice,
        grossTotal: it.grossTotal || (it.qty * it.unitPrice),
        discountPercent: Number(it.discountPercent) || 0,
        discountAmount: Number(it.discountAmount) || 0,
        lineTotal: it.lineTotal
      })),
      totalAmount: draft.total,
      prevBalance: draft.prevBalance,
      newBalance: draft.newBalance,
      note: draft.note || '',
      recorded: false
    };
  }

  async function ensureInvoiceRecordedToSheet(payload) {
    if (payload.recorded) return true;
    const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], transactions: [] };
    const lineDesc = payload.lines
      .map((l) => {
        const pricePart = l.unitPrice > 0 ? ` × ${AbanData.formatNumber(l.unitPrice)}` : '';
        const discPart = l.discountPercent > 0 ? ` - تخفیف ${AbanData.toPersianDigits(l.discountPercent)}%` : '';
        return `${l.name} (${AbanData.toPersianDigits(l.qty)} عدد${pricePart}${discPart})`;
      })
      .join(' + ');
    const description = `فاکتور #${payload.invoiceNo} | ${lineDesc}`;

    const itemsSnapshot = (payload.lines || []).map((l) => {
      const qty = Math.max(1, Number(l.qty) || 1);
      const unitPrice = AbanData.parseAmount(l.unitPrice);
      const grossTotal = qty * unitPrice;
      const discountPercent = Math.min(100, Math.max(0, Number(l.discountPercent) || 0));
      const discountAmount = discountPercent > 0
        ? Math.round((grossTotal * discountPercent) / 100)
        : AbanData.parseAmount(l.discountAmount || 0);
      return {
        name: String(l.name || 'کالا').trim(),
        size: String(l.size || l.variantLabel || '').trim(),
        holes: Number(l.holes ?? l.holeCount) || 0,
        qty,
        unit: 'عدد',
        unitPrice,
        grossTotal,
        discountPercent,
        discountAmount,
        lineTotal: Math.max(0, grossTotal - discountAmount)
      };
    });

    const res = await AbanAPI.recordTransaction(
      {
        customerCode: payload.customerCode,
        type: 'فاکتور فروش',
        amount: payload.totalAmount,
        description,
        date: payload.date,
        invoiceNo: payload.invoiceNo,
        itemsSnapshot
      },
      appState
    );

    const cust = (appState.customers || []).find((c) => c['کد مشتری'] === payload.customerCode);
    if (cust) {
      cust['مانده بدهی فعلی (تومان)'] = res.newBalance;
      cust['تاریخ آخرین تراکنش'] = payload.date;
    }
    if (Array.isArray(appState.transactions)) {
      res.transaction._rowIndex = appState.transactions.length;
      appState.transactions.push(res.transaction);
    }
    payload.recorded = true;

    if (window.AbanApp) {
      window.AbanApp.syncAfterExternalWrite({ mode: res.mode, refreshInvoiceNumber: true });
    }
    return true;
  }

  function renderPdfInvoicePreviewCard(draft, appState, rawCommandText = '') {
    const box = $('ai-chat-messages');
    if (!box) return;

    const payload = buildInvoicePayloadFromDraft(draft, appState);
    aiState.pendingActions.set(payload.actionId, payload);
    aiState.lastPendingActionId = payload.actionId;

    // Strictly omit customer code (e.g. C-113) from PDF preview card as well
    const buyerLabel =
      window.AbanPdfTools && typeof AbanPdfTools.stripCustomerCodeFromName === 'function'
        ? AbanPdfTools.stripCustomerCodeFromName(payload.customerName)
        : String(payload.customerName || 'مشتری گرامی').replace(/\s*[-–|()]*\s*\b[A-Za-z]{1,3}-\d{1,6}\b\s*\)?/g, '').trim();

    const itemsRowsHtml = payload.lines
      .map(
        (ln) => {
          const discTag = ln.discountPercent > 0
            ? ` · ${AbanData.toPersianDigits(ln.discountPercent)}٪ تخفیف`
            : '';
          return `
        <div class="amo-pdf-row">
          <span>${escapeHtml(ln.name)}</span>
          <span>${AbanData.toPersianDigits(ln.qty)} عدد${discTag}</span>
        </div>`;
        }
      )
      .join('');

    const card = document.createElement('div');
    card.className = 'amo-pdf-card';
    card.innerHTML = `
      <div class="amo-pdf-head">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
          <polyline points="14 2 14 8 20 8"></polyline>
          <line x1="8" y1="13" x2="16" y2="13"></line>
          <line x1="8" y1="17" x2="13" y2="17"></line>
        </svg>
        <span>پیش‌نمایش فاکتور PDF</span>
      </div>

      <div class="amo-pdf-buyer">
        <strong>خریدار:</strong> ${escapeHtml(buyerLabel)}
      </div>

      <div class="amo-pdf-items">
        ${itemsRowsHtml}
      </div>

      <div class="amo-pdf-total">
        <span>مبلغ کل فاکتور</span>
        <strong>${AbanData.formatToman(payload.totalAmount)}</strong>
      </div>

      <div class="amo-pdf-actions">
        <button type="button" class="primary-teal-block-btn" data-card-confirm-pdf="${payload.actionId}">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
          </svg>
          <span>تایید و صدور PDF</span>
        </button>

        <button type="button" class="outline-btn" data-card-edit="${payload.actionId}" style="width:100%;">
          ویرایش
        </button>

        <button type="button" class="outline-btn" data-card-share="${payload.actionId}" style="width:100%;">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="18" cy="5" r="3"></circle>
            <circle cx="6" cy="12" r="3"></circle>
            <circle cx="18" cy="19" r="3"></circle>
            <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line>
            <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>
          </svg>
          <span>ارسال به واتساپ / تلگرام</span>
        </button>
      </div>
    `;

    box.appendChild(card);
    scrollChatToBottom();

    // 1. Confirm, Record in Sheet & Issue Official A4 PDF (without customer code!)
    const confirmBtn = card.querySelector(`[data-card-confirm-pdf="${payload.actionId}"]`);
    confirmBtn?.addEventListener('click', async () => {
      confirmBtn.disabled = true;
      try {
        await ensureInvoiceRecordedToSheet(payload);
        confirmBtn.querySelector('span').textContent = 'ثبت شد · نمایش PDF';
        if (window.AbanApp && window.AbanApp.openOfficialPdfModal) {
          window.AbanApp.openOfficialPdfModal({
            ...payload,
            alreadyRecorded: true
          });
        } else if (window.AbanPdfTools) {
          AbanPdfTools.exportInvoicePdf(payload);
        }
      } catch (err) {
        window.AbanApp?.showToast(err?.message || 'خطا در ثبت فاکتور', 'error');
      } finally {
        confirmBtn.disabled = false;
      }
    });

    // 2. Edit (loads into Invoice Builder with exact customer & quantities OR allows text edit)
    const editBtn = card.querySelector(`[data-card-edit="${payload.actionId}"]`);
    editBtn?.addEventListener('click', () => {
      const inp = $('ai-text-input');
      if (inp && rawCommandText) {
        inp.value = rawCommandText;
        updateInputSendVisibility();
        inp.focus();
      } else if (window.AbanApp && window.AbanApp.loadInvoiceDraftIntoBuilder) {
        closeChatSheet();
        window.AbanApp.loadInvoiceDraftIntoBuilder({
          customerCode: payload.customerCode,
          lines: payload.lines
        });
      }
    });

    // 3. Share to WhatsApp / Telegram via Web Share API (PNG fallback download)
    const shareBtn = card.querySelector(`[data-card-share="${payload.actionId}"]`);
    shareBtn?.addEventListener('click', async () => {
      shareBtn.disabled = true;
      try {
        await ensureInvoiceRecordedToSheet(payload);
        if (window.AbanPdfTools && window.AbanPdfTools.shareInvoiceFile) {
          const res = await AbanPdfTools.shareInvoiceFile(payload);
          if (res?.method === 'download_png') {
            window.AbanApp?.showToast('تصویر فاکتور دانلود شد (آماده ارسال در واتساپ / تلگرام)', 'info');
          }
        }
      } catch (err) {
        window.AbanApp?.showToast(err?.message || 'خطا در اشتراک‌گذاری فاکتور', 'error');
      } finally {
        shareBtn.disabled = false;
      }
    });
  }

  // =========================================================================
  // DETERMINISTIC COMMAND HANDLER (MIDDLEWARE FIRST, OPTIONAL LLM FOR QUERIES)
  // =========================================================================
  async function handleUserCommand(rawText, { fromVoice = false } = {}) {
    const text = String(rawText || '').trim();
    if (!text || aiState.isBusy) return;

    const mw = window.AbanInvoiceMiddleware;
    const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], items: [], transactions: [] };
    if (!mw) {
      openChatSheet();
      appendBotMessage('مغز واسط فاکتور در دسترس نیست.');
      return;
    }

    // For BOTH voice and chat invoice commands: NEVER ask disambiguation questions!
    // Always pick the highest-scoring customer & all detected items and open Invoice Builder directly for user review.
    const extractedItemsPreview = mw.extractItemsFromText(text, appState.items || []).items;
    const isDirectInvoiceRoute = mw.isInvoiceCommand(text) || extractedItemsPreview.length > 0;

    if (!isDirectInvoiceRoute) {
      openChatSheet();
      appendUserMessage(text, fromVoice);
    }
    aiState.recentHistory.push({ role: 'user', text, at: Date.now() });

    aiState.isBusy = true;
    try {
      if (isDirectInvoiceRoute) {
        const draft = await mw.parseInvoiceRequest(text, appState);
        // Always take exact/best customer, or highest-scoring candidate if multiple similar names exist
        const bestCustomerCode =
          draft.customer?.code ||
          draft.ambiguities.find((a) => a.field === 'customer')?.candidates?.[0]?.code ||
          '';

        // Normalize detected items (default qty to 1 if ASR dropped a number so user can easily edit it in builder)
        const readyLines = (draft.items || []).map((it) => {
          const safeQty = Math.max(1, Number(it.qty) || 1);
          const unitPrice = AbanData.parseAmount(it.unitPrice);
          const grossTotal = safeQty * unitPrice;
          const discountPercent = Math.min(100, Math.max(0, Number(it.discountPercent) || 0));
          const discountAmount = discountPercent > 0 ? Math.round((grossTotal * discountPercent) / 100) : 0;
          return {
            ...it,
            qty: safeQty,
            unitPrice,
            grossTotal,
            discountPercent,
            discountAmount,
            lineTotal: Math.max(0, grossTotal - discountAmount)
          };
        });

        aiState.pendingInvoiceDraft = null;
        closeChatSheet();
        if (window.AbanApp && typeof window.AbanApp.loadInvoiceDraftIntoBuilder === 'function') {
          window.AbanApp.loadInvoiceDraftIntoBuilder({
            customerCode: bestCustomerCode,
            lines: readyLines,
            fromVoice: Boolean(fromVoice)
          });
          window.AbanApp.showToast(
            fromVoice
              ? 'پیش‌نویس از ویس آماده شد · قبل از ثبت بررسی کنید'
              : 'پیش‌نویس فاکتور آماده شد · قبل از ثبت بررسی کنید',
            'info'
          );
          return;
        }
      }

      const hasPendingCustomer = Boolean(
        aiState.pendingInvoiceDraft &&
        aiState.pendingInvoiceDraft.customer &&
        Date.now() - (aiState.pendingInvoiceDraft.updatedAt || 0) < 5 * 60 * 1000
      );
      const extractedItems = extractedItemsPreview;
      const isFollowUpItems = hasPendingCustomer && extractedItems.length > 0 && !mw.isInvoiceCommand(text);

      // 1. Direct Invoice or Item-Only command
      const looksLikeInvoiceOrOrder =
        mw.isInvoiceCommand(text) ||
        isFollowUpItems ||
        extractedItems.length > 0;

      if (looksLikeInvoiceOrOrder) {
        const draft = isFollowUpItems
          ? await mw.resolveStructuredInvoice(
              {
                intent: 'invoice',
                customerCode: aiState.pendingInvoiceDraft.customer.code,
                customerName: aiState.pendingInvoiceDraft.customer.name,
                itemsText: text
              },
              appState
            )
          : await mw.parseInvoiceRequest(text, appState);

        if (draft.ambiguities.length > 0) {
          appendBotMessage(draft.nextQuestionFa || 'چند مورد مشابه پیدا شد؛ لطفاً دقیق‌تر بفرمایید.');
          return;
        }

        if (draft.ok) {
          aiState.pendingInvoiceDraft = null;
          const freshState = window.AbanApp ? window.AbanApp.getState() : appState;
          renderPdfInvoicePreviewCard(draft, freshState, text);
          return;
        }

        if (draft.customer && draft.missingFields.includes('items')) {
          aiState.pendingInvoiceDraft = {
            customer: draft.customer,
            intent: draft.intent || 'invoice',
            updatedAt: Date.now()
          };
        }

        if (draft.nextQuestionFa) {
          appendBotMessage(draft.nextQuestionFa);
          return;
        }
      }

      // 2. Quick deterministic balance / price lookup without needing LLM
      const norm = mw.normalizeFa(text);
      if (/(قیمت|نرخ|چنده)/.test(norm)) {
        const itemMatch = mw.matchCatalogItem(text, appState.items || []);
        if (itemMatch.best) {
          const it = itemMatch.best;
          appendBotMessage(`نرخ ${it['نام کالا / خدمات']}: ${AbanData.formatToman(it['قیمت واحد (تومان)'])} (واحد: عدد)`);
          return;
        }
        const allPrices = (appState.items || [])
          .map((it) => `${it['نام کالا / خدمات']}: ${AbanData.formatToman(it['قیمت واحد (تومان)'])}`)
          .join(' | ');
        appendBotMessage(allPrices || 'کالایی ثبت نشده است.');
        return;
      }

      const balMatch = norm.match(/(?:مانده|حساب|بدهی)\s+(.+)$/);
      if (balMatch && balMatch[1]) {
        const custRes = await mw.resolveCustomerWithRefresh(balMatch[1], appState);
        if (custRes.ambiguous) {
          const list = custRes.candidates.map((c) => `${c.name} (${c.code})`).join(' — ');
          appendBotMessage(`چند مشتری مشابه پیدا شد؛ منظورتان کدام است؟ ${list}`);
          return;
        }
        if (custRes.needsConfirmation && custRes.suggestion) {
          appendBotMessage(custRes.confirmQuestionFa || `منظورت «${custRes.suggestion['نام مشتری']}» است؟`);
          return;
        }
        if (custRes.best) {
          const debt = AbanData.parseAmount(custRes.best['مانده بدهی فعلی (تومان)']);
          appendBotMessage(
            `مانده حساب ${custRes.best['نام مشتری']} (${custRes.best['کد مشتری']}): ${debt > 0 ? AbanData.formatToman(debt) + ' بدهکار' : '۰ تومان (تسویه)'}`
          );
          return;
        }
      }

      // 3. Optional Groq / Gemini LLM fallback if user configured an API key in Settings
      const hasAiKey = Boolean(window.AbanAPI && (AbanAPI.getGroqApiKey() || AbanAPI.getGeminiApiKey()));
      if (hasAiKey) {
        const parsed = await AbanAPI.parseAccountingIntent(text, {
          customers: appState.customers,
          items: appState.items
        });
        if (parsed.intent === 'invoice' || parsed.intent === 'proforma') {
          const draft = await mw.resolveStructuredInvoice(
            {
              intent: 'invoice',
              customerCode: parsed.customerCode || '',
              customerName: parsed.customerName || '',
              lines: Array.isArray(parsed.lines) ? parsed.lines : null,
              note: parsed.note || ''
            },
            appState
          );
          if (draft.ok) {
            renderPdfInvoicePreviewCard(draft, window.AbanApp ? window.AbanApp.getState() : appState, text);
            return;
          }
          if (draft.nextQuestionFa) {
            appendBotMessage(draft.nextQuestionFa);
            return;
          }
        }
        if (parsed.reply_fa) {
          appendBotMessage(parsed.reply_fa);
          return;
        }
      }

      appendBotMessage('برای صدور فاکتور کافی است نام مشتری، کالا و تعداد را بگویید؛ مثلاً: «فاکتور بزن برای عابدانی ۵ تا کلکتور ۲ تا بالاتنه».');
    } catch (err) {
      appendBotMessage(err?.message || 'خطا در پردازش دستور.');
    } finally {
      aiState.isBusy = false;
    }
  }

  // =========================================================================
  // HOLD-TO-TALK CONTROLLER (WHATSAPP-STYLE PRESS, HOLD & SWIPE-LEFT CANCEL)
  // =========================================================================
  function updateHoldTimerDisplay() {
    const sec = Math.max(0, Math.floor((Date.now() - aiState.holdStartedAt) / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    const lbl = $('hold-timer-label');
    if (lbl) lbl.textContent = `${mm}:${ss}`;
  }

  function renderWaveformBars(levels = []) {
    const spans = document.querySelectorAll('#hold-waveform span');
    if (!spans.length) return;
    spans.forEach((sp, idx) => {
      const v = typeof levels[idx] === 'number' ? levels[idx] : 0.18;
      const h = Math.round(8 + v * 26);
      sp.style.height = `${h}px`;
    });
  }

  function closeHoldVoiceSheet() {
    const bd = $('hold-voice-backdrop');
    bd?.classList.add('hidden');
    bd?.classList.remove('holding');
    $('hold-voice-sheet')?.classList.add('hidden');
    $('hold-review-box')?.classList.add('hidden');
    $('hold-waveform')?.classList.remove('hidden');
    $('hold-live-transcript')?.classList.remove('hidden');
    $('hold-gesture-hint')?.classList.remove('hidden');
    renderWaveformBars([]);
  }

  function showHoldTranscriptReview(transcriptText) {
    const bd = $('hold-voice-backdrop');
    bd?.classList.remove('hidden', 'holding');
    $('hold-voice-sheet')?.classList.remove('hidden', 'cancelling');
    $('hold-waveform')?.classList.add('hidden');
    $('hold-live-transcript')?.classList.add('hidden');
    $('hold-gesture-hint')?.classList.add('hidden');
    $('hold-review-box')?.classList.remove('hidden');

    const ta = $('hold-review-input');
    if (ta) {
      ta.value = transcriptText;
      setTimeout(() => {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }, 40);
    }
  }

  async function beginHoldRecording(startX = 0, sourceBtn = null) {
    if (aiState.isHolding || aiState.isBusy) return;
    const attemptId = ++aiState.holdAttemptId;
    aiState.isHolding = true;
    aiState.holdCancelled = false;
    aiState.lastVoiceError = '';
    aiState.holdStartX = startX;
    aiState.holdStartedAt = Date.now();
    aiState.liveTranscript = '';

    sourceBtn?.classList.add('recording');
    const bd = $('hold-voice-backdrop');
    bd?.classList.remove('hidden');
    bd?.classList.add('holding');
    const sheet = $('hold-voice-sheet');
    sheet?.classList.remove('hidden', 'cancelling');
    $('hold-review-box')?.classList.add('hidden');
    $('hold-waveform')?.classList.remove('hidden');
    $('hold-live-transcript')?.classList.remove('hidden');
    $('hold-gesture-hint')?.classList.remove('hidden');

    if ($('hold-live-transcript')) $('hold-live-transcript').textContent = 'در حال گوش دادن...';
    if ($('hold-gesture-hint')) {
      $('hold-gesture-hint').querySelector('span').textContent = 'برای لغو به چپ بکشید · رها کنید تا تکمیل شود';
    }
    updateHoldTimerDisplay();
    aiState.holdTimerId = setInterval(updateHoldTimerDisplay, 250);

    const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [] };

    try {
      if (!window.AbanTinyASR) throw new Error('موتور صوتی در دسترس نیست.');
      const startRes = await AbanTinyASR.startHoldSession({
        customers: appState.customers || [],
        onModeChange: (mode) => {
          if (attemptId !== aiState.holdAttemptId) return;
          const badge = $('hold-engine-badge');
          if (badge) {
            badge.textContent = mode === 'tinyasr' ? 'TinyASR آفلاین' : 'تشخیص گفتار فارسی';
          }
        },
        onStatus: (st) => {
          if (st === 'flushing') {
            const hintSpan = $('hold-gesture-hint')?.querySelector('span');
            if (hintSpan) hintSpan.textContent = 'در حال تکمیل آخرین کلمات جمله...';
          }
        },
        onError: (msgFa) => {
          aiState.lastVoiceError = msgFa;
          window.AbanApp?.showToast(msgFa, 'error');
        },
        onLevels: (bars) => {
          if (attemptId !== aiState.holdAttemptId) return;
          renderWaveformBars(bars);
        },
        onPartial: (liveText) => {
          if (attemptId !== aiState.holdAttemptId) return;
          aiState.liveTranscript = liveText;
          const el = $('hold-live-transcript');
          if (el && !aiState.holdCancelled) {
            el.textContent = liveText || 'در حال گوش دادن...';
          }
        }
      });

      // Race check: user already released finger before startHoldSession finished!
      if (attemptId !== aiState.holdAttemptId || startRes?.aborted) {
        if (window.AbanTinyASR) {
          await AbanTinyASR.stopHoldSession({ cancel: true });
        }
        return;
      }
    } catch (err) {
      console.error('[AbanVoice] beginHoldRecording failed:', err);
      const errMsg = err?.message || 'دسترسی به میکروفون امکان‌پذیر نشد';
      aiState.lastVoiceError = errMsg;
      if (attemptId === aiState.holdAttemptId) {
        await finishHoldRecording(true, sourceBtn);
        window.AbanApp?.showToast(errMsg, 'error');
      }
    }
  }

  async function finishHoldRecording(forceCancel = false, sourceBtn = null) {
    if (!aiState.isHolding) return;
    // Invalidate any still-pending beginHoldRecording async sequence
    aiState.holdAttemptId += 1;
    const wasCancelled = Boolean(forceCancel || aiState.holdCancelled);
    aiState.isHolding = false;

    if (aiState.holdTimerId) {
      clearInterval(aiState.holdTimerId);
      aiState.holdTimerId = null;
    }
    sourceBtn?.classList.remove('recording');
    $('ai-assistant-fab')?.classList.remove('recording');
    $('ai-mic-btn')?.classList.remove('recording');

    if (wasCancelled) {
      closeHoldVoiceSheet();
    } else {
      const hintSpan = $('hold-gesture-hint')?.querySelector('span');
      if (hintSpan) hintSpan.textContent = 'در حال تکمیل آخرین کلمات جمله...';
    }

    let result = { cancelled: wasCancelled, text: '', errors: [] };
    if (window.AbanTinyASR) {
      result = await AbanTinyASR.stopHoldSession({ cancel: wasCancelled });
    }

    if (wasCancelled || result.cancelled) {
      closeHoldVoiceSheet();
      if (!aiState.lastVoiceError) {
        window.AbanApp?.showToast('ضبط صوتی لغو شد', 'info');
      }
      return;
    }

    const finalTranscript = String(result.text || aiState.liveTranscript || '').trim();
    if (!finalTranscript) {
      closeHoldVoiceSheet();
      openChatSheet();
      const errDetail = (result.errors && result.errors[0]) || aiState.lastVoiceError;
      window.AbanApp?.showToast(
        errDetail || 'صدایی تشخیص داده نشد؛ دوباره نگه دارید یا تایپ کنید',
        errDetail ? 'error' : 'info'
      );
      return;
    }

    // Show full heard sentence for 1-tap verification / digit edit before sending!
    showHoldTranscriptReview(finalTranscript);
  }

  function bindHoldToTalkButton(btn, { openChatOnShortTap = false } = {}) {
    if (!btn) return;
    let holdDelayTimer = null;
    let pointerDownActive = false;
    let triggeredHold = false;
    let activePointerId = null;

    const clearHoldDelay = () => {
      if (holdDelayTimer) {
        clearTimeout(holdDelayTimer);
        holdDelayTimer = null;
      }
    };

    btn.addEventListener('contextmenu', (e) => e.preventDefault());

    btn.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      e.preventDefault();
      pointerDownActive = true;
      triggeredHold = false;
      activePointerId = e.pointerId;
      const startX = e.clientX || 0;
      try { btn.setPointerCapture(e.pointerId); } catch (err) {}

      clearHoldDelay();
      holdDelayTimer = setTimeout(() => {
        if (!pointerDownActive) return;
        triggeredHold = true;
        beginHoldRecording(startX, btn);
      }, HOLD_THRESHOLD_MS);
    });

    btn.addEventListener('pointermove', (e) => {
      if (!pointerDownActive || !triggeredHold || !aiState.isHolding) return;
      const dx = (e.clientX || 0) - aiState.holdStartX;
      // Swiping left (negative dx) >= CANCEL_SWIPE_PX marks cancellation
      const shouldCancel = dx <= -CANCEL_SWIPE_PX;
      if (shouldCancel !== aiState.holdCancelled) {
        aiState.holdCancelled = shouldCancel;
        $('hold-voice-sheet')?.classList.toggle('cancelling', shouldCancel);
        const hintSpan = $('hold-gesture-hint')?.querySelector('span');
        if (hintSpan) {
          hintSpan.textContent = shouldCancel
            ? 'رها کنید تا ضبط لغو شود'
            : 'برای لغو به چپ بکشید · رها کنید تا ارسال شود';
        }
      }
    });

    const onRelease = async (e) => {
      if (!pointerDownActive) return;
      if (activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
      pointerDownActive = false;
      clearHoldDelay();
      try { btn.releasePointerCapture(e.pointerId); } catch (err) {}
      activePointerId = null;

      if (triggeredHold) {
        triggeredHold = false;
        await finishHoldRecording(false, btn);
      } else if (openChatOnShortTap) {
        openChatSheet();
      } else {
        window.AbanApp?.showToast('دکمه میکروفون را نگه دارید و صحبت کنید', 'info');
      }
    };

    btn.addEventListener('pointerup', onRelease);
    btn.addEventListener('pointercancel', async () => {
      pointerDownActive = false;
      clearHoldDelay();
      activePointerId = null;
      if (triggeredHold) {
        triggeredHold = false;
        // Preserve recorded text unless user actually swiped left to cancel!
        await finishHoldRecording(Boolean(aiState.holdCancelled), btn);
      }
    });
  }

  // =========================================================================
  // FILE ATTACHMENT HELPERS (IMAGE, PDF, TXT, CSV, EXCEL)
  // =========================================================================
  function formatFileSizeFa(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return `${AbanData.toPersianDigits(b)} بایت`;
    if (b < 1024 * 1024) return `${AbanData.toPersianDigits(Math.round(b / 1024))} کیلوبایت`;
    return `${AbanData.toPersianDigits((b / (1024 * 1024)).toFixed(1))} مگابایت`;
  }

  function readFileAsTextSafe(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsText(file, 'utf-8');
    });
  }

  function readFileAsDataUrlSafe(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  }

  function clearPendingAttachment() {
    aiState.pendingAttachment = null;
    const inp = $('ai-file-input');
    if (inp) inp.value = '';
    $('ai-attachment-bar')?.classList.add('hidden');
    $('ai-attach-btn')?.classList.remove('has-file');
    updateInputSendVisibility();
  }

  async function handleFileSelected(file) {
    if (!file) return;
    const name = file.name || 'فایل';
    const ext = name.split('.').pop().toLowerCase();
    const mime = file.type || '';
    const isImage = mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext);
    const isPdf = mime === 'application/pdf' || ext === 'pdf';
    const isText = mime.startsWith('text/') || ['txt', 'csv', 'tsv', 'json'].includes(ext);
    const isExcel = ['xlsx', 'xls'].includes(ext);

    let kind = 'text';
    if (isImage) kind = 'image';
    else if (isPdf) kind = 'pdf';
    else if (isExcel) kind = 'excel';

    const att = {
      file,
      name,
      size: file.size || 0,
      mimeType: mime || (isPdf ? 'application/pdf' : isImage ? 'image/jpeg' : 'text/plain'),
      kind,
      dataUrl: '',
      base64Data: '',
      textContent: ''
    };

    try {
      if (isImage) {
        let dataUrl = '';
        if (window.AbanPdfTools && typeof AbanPdfTools.compressImageDataUrl === 'function') {
          dataUrl = await AbanPdfTools.compressImageDataUrl(file, 1200, 0.82);
        } else {
          dataUrl = await readFileAsDataUrlSafe(file);
        }
        att.dataUrl = dataUrl;
        const comma = dataUrl.indexOf(',');
        att.base64Data = comma >= 0 ? dataUrl.slice(comma + 1) : '';
        const m = dataUrl.match(/^data:([^;]+);base64,/);
        if (m) att.mimeType = m[1];
      } else if (isPdf) {
        if (window.AbanPdfTools && typeof AbanPdfTools.extractTextFromPdfFile === 'function') {
          att.textContent = await AbanPdfTools.extractTextFromPdfFile(file);
        }
        if (file.size <= 6 * 1024 * 1024) {
          const dataUrl = await readFileAsDataUrlSafe(file);
          const comma = dataUrl.indexOf(',');
          att.base64Data = comma >= 0 ? dataUrl.slice(comma + 1) : '';
        }
      } else if (isText) {
        att.textContent = await readFileAsTextSafe(file);
      } else if (isExcel) {
        // Best-effort UTF-8 readable extraction for simple spreadsheets/CSV-like sheets
        const raw = await readFileAsTextSafe(file);
        att.textContent = raw.replace(/[^\u0600-\u06FF\x20-\x7E\n\r\t,;|]/g, ' ').replace(/\s+/g, ' ').slice(0, 6000);
      }
    } catch (e) {}

    aiState.pendingAttachment = att;
    const nameEl = $('ai-attachment-name');
    if (nameEl) nameEl.textContent = `فایل خوانده شد: ${name} (${formatFileSizeFa(att.size)})`;
    $('ai-attachment-bar')?.classList.remove('hidden');
    $('ai-attach-btn')?.classList.add('has-file');
    updateInputSendVisibility();
    openChatSheet();
  }

  async function handleAttachmentSubmission(promptText, attachment) {
    if (!attachment || aiState.isBusy) return;
    openChatSheet();
    appendUserMessage(promptText, false, attachment.name);
    aiState.isBusy = true;
    const statusMsg = appendBotMessage('در حال بررسی فایل پیوست...');

    try {
      const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], items: [], transactions: [] };
      const mw = window.AbanInvoiceMiddleware;

      // If text/CSV/PDF text directly represents an invoice order, try deterministic middleware first
      const combinedText = `${promptText || ''} ${attachment.textContent || ''}`.trim();
      if (mw && attachment.kind !== 'image' && combinedText && mw.isInvoiceCommand(combinedText)) {
        const draft = await mw.parseInvoiceRequest(combinedText, appState);
        if (draft.ok) {
          if (statusMsg) statusMsg.remove();
          renderPdfInvoicePreviewCard(draft, appState, combinedText);
          return;
        }
      }

      if (window.AbanAPI && typeof AbanAPI.analyzeAttachmentWithAI === 'function') {
        const res = await AbanAPI.analyzeAttachmentWithAI({
          prompt: promptText,
          attachment,
          context: { customers: appState.customers, items: appState.items }
        });
        if (statusMsg) statusMsg.textContent = res.reply_fa || 'فایل بررسی شد.';
      } else if (statusMsg) {
        statusMsg.textContent = `فایل «${attachment.name}» دریافت شد.`;
      }
    } catch (err) {
      if (statusMsg) statusMsg.textContent = err?.message || 'خطا در بررسی فایل پیوست.';
    } finally {
      aiState.isBusy = false;
    }
  }

  function updateInputSendVisibility() {
    const inp = $('ai-text-input');
    const hasTextOrFile = Boolean((inp && inp.value.trim().length > 0) || aiState.pendingAttachment);
    $('ai-send-btn')?.classList.toggle('ready', hasTextOrFile);
  }

  function initAmoAssistant() {
    resetChatMessages();

    // Central Bottom Nav Mic Button (Hold-to-Talk + Short Tap opens Chat)
    bindHoldToTalkButton($('ai-assistant-fab'), { openChatOnShortTap: true });

    // In-Chat Mic Button (Hold-to-Talk, right side of input bar)
    bindHoldToTalkButton($('ai-mic-btn'), { openChatOnShortTap: false });

    // Attach File Button (Paperclip, left side of input bar)
    $('ai-attach-btn')?.addEventListener('click', () => {
      $('ai-file-input')?.click();
    });
    $('ai-file-input')?.addEventListener('change', (e) => {
      const f = e.target?.files?.[0];
      if (f) handleFileSelected(f);
    });
    $('ai-attachment-remove')?.addEventListener('click', clearPendingAttachment);

    // Hold-to-Talk Transcript Review Box actions
    $('btn-hold-review-cancel')?.addEventListener('click', () => {
      closeHoldVoiceSheet();
    });
    const submitHoldReview = () => {
      const ta = $('hold-review-input');
      const val = ta ? ta.value.trim() : '';
      closeHoldVoiceSheet();
      if (val) {
        handleUserCommand(val, { fromVoice: true });
      }
    };
    $('btn-hold-review-send')?.addEventListener('click', submitHoldReview);
    $('hold-review-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitHoldReview();
      }
    });
    $('hold-voice-backdrop')?.addEventListener('click', () => {
      if (!aiState.isHolding) closeHoldVoiceSheet();
    });

    $('ai-close-panel-btn')?.addEventListener('click', closeChatSheet);
    $('ai-text-input')?.addEventListener('input', updateInputSendVisibility);

    $('ai-chat-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = $('ai-text-input');
      const val = inp ? inp.value.trim() : '';
      const att = aiState.pendingAttachment;
      if (!val && !att) return;

      if (inp) inp.value = '';
      if (att) {
        clearPendingAttachment();
        handleAttachmentSubmission(val, att);
        return;
      }

      updateInputSendVisibility();
      handleUserCommand(val, { fromVoice: false });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (aiState.isHolding) finishHoldRecording(true);
        else if (aiState.isOpen) closeChatSheet();
      }
    });
  }

  window.AbanAI = {
    openChatSheet,
    closeChatSheet,
    handleUserCommand,
    renderPdfInvoicePreviewCard,
    getContextExtras: () => ({
      activeTab: window.AbanApp ? window.AbanApp.getState().activeView : 'dashboard',
      recentHistory: aiState.recentHistory.slice(-8)
    })
  };

  document.addEventListener('DOMContentLoaded', initAmoAssistant);
})();
