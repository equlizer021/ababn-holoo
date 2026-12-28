/**
 * دستیار هوشمند صوتی و متنی حسابداری آبان کلکتور
 * Built-in Floating AI Voice & Text Accounting Assistant (Groq Whisper + GPT-OSS-20B + Deterministic Math)
 */

(function () {
  'use strict';

  const REMINDERS_STORAGE_KEY = 'ABAN_AI_REMINDERS';
  const TTS_STORAGE_KEY = 'ABAN_AI_TTS_ENABLED';

  const QUICK_CHIPS = [
    { label: '☀️ گزارش امروز', mode: 'local', action: 'daily_briefing' },
    { label: '🔍 مغایرت‌گیری', mode: 'local', action: 'audit_ledger' },
    { label: '⏰ یادآوری‌ها', mode: 'local', action: 'list_reminders' },
    { label: 'استعلام قیمت', mode: 'send', text: 'قیمت کلکتور و بالاتنه چنده؟' },
    { label: 'ثبت فاکتور جدید', mode: 'prefill', text: 'فاکتور برای ' },
    { label: 'ثبت واریزی', mode: 'prefill', text: 'واریزی مبلغ ' }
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
    convoActive: false,
    convoConsecutiveErrors: 0,
    vadAudioCtx: null,
    vadRafId: null,
    vadMaxTimerId: null,
    vadSpeechDetected: false,
    vadLastSoundAt: 0,
    pendingActions: new Map(),
    lastPendingActionId: null,
    pendingInvoiceDraft: null,
    lastFileContext: null,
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
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function normalizeFa(str) {
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.normalizeFa) {
      return window.AbanInvoiceMiddleware.normalizeFa(str);
    }
    return AbanData.toEnglishDigits(String(str || ''))
      .replace(/[آأإٱ]/g, 'ا')
      .replace(/[يىئ]/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/[ةۀ]/g, 'ه')
      .replace(/\u200c/g, ' ')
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
  // DETERMINISTIC MATCHERS FOR CUSTOMERS & ITEMS (via AbanInvoiceMiddleware)
  // =========================================================================
  function findBestCustomer(customers, code, name) {
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.matchCustomers) {
      return window.AbanInvoiceMiddleware.matchCustomers(name, customers, { code }).best;
    }
    if (typeof window !== 'undefined' && window.AbanBrain && window.AbanBrain.findBestCustomer) {
      return window.AbanBrain.findBestCustomer(customers, code, name);
    }
    return null;
  }

  function findBestItem(items, code, name) {
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.matchCatalogItem) {
      return window.AbanInvoiceMiddleware.matchCatalogItem(name, items, { code }).best;
    }
    const target = normalizeFa(name);
    if (!target) return null;
    return (items || []).find((it) => normalizeFa(it['نام کالا / خدمات']) === target) || null;
  }

  // =========================================================================
  // PHASE 1: BRANDING, TWO-WAY TTS, REMINDERS, AUDIT & BRIEFING ENGINE
  // =========================================================================
  function getDisplayName() {
    return (window.AbanAPI && AbanAPI.getAssistantName) ? AbanAPI.getAssistantName() : 'عمو حسابدار';
  }

  function applyAssistantBranding() {
    const name = getDisplayName();
    const titleEl = $('ai-assistant-title');
    const fabLabel = $('ai-fab-label');
    const fab = $('ai-assistant-fab');
    const panel = $('ai-assistant-panel');
    if (titleEl) titleEl.textContent = name;
    if (fabLabel) fabLabel.textContent = name;
    if (fab) {
      fab.title = `${name} — دستیار صوتی و متنی آبان کلکتور`;
      fab.setAttribute('aria-label', `باز کردن ${name}`);
    }
    if (panel) {
      panel.setAttribute('aria-label', `${name} — دستیار هوشمند حسابداری`);
    }
    const greetingTitle = $('ai-greeting-title');
    if (greetingTitle) greetingTitle.textContent = `سلام! ${name} در خدمت شماست.`;
  }

  function isTtsEnabled() {
    return localStorage.getItem(TTS_STORAGE_KEY) === '1';
  }

  let ttsWarnedNoPersianVoice = false;
  let ttsCloudFallbackNoticed = false;
  let currentCloudAudio = null;
  let currentCloudAudioUrl = null;
  let speakRequestSeq = 0;

  function setTtsEnabled(enabled) {
    try {
      localStorage.setItem(TTS_STORAGE_KEY, enabled ? '1' : '0');
    } catch (e) {}
    const btn = $('ai-tts-toggle-btn');
    if (btn) {
      btn.classList.toggle('ai-tts-active', enabled);
      btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
      btn.textContent = enabled ? '🔊 پاسخ صوتی (روشن)' : '🔇 پاسخ صوتی';
    }
    if (!enabled) stopSpeaking();
  }


  // =====================================================================
  // v9.0 ULTRON-INSPIRED NEURAL ORB ENGINE & INSTANT COMMAND ROUTER
  // =====================================================================
  const ORB_LABELS = {
    idle: 'آماده',
    listening: 'در حال گوش دادن...',
    thinking: 'در حال فکر کردن...',
    speaking: 'در حال صحبت...',
    error: 'خطا! دوباره تلاش کنید'
  };

  let orbState = 'idle';
  let orbRafId = null;
  let orbPhase = 0;
  let orbAudioLevel = 0;
  let orbErrorTimer = null;

  function getOrbState() {
    return orbState;
  }

  function setOrbState(nextState, customLabel) {
    const valid = Object.prototype.hasOwnProperty.call(ORB_LABELS, nextState) ? nextState : 'idle';
    orbState = valid;
    if (orbErrorTimer) {
      clearTimeout(orbErrorTimer);
      orbErrorTimer = null;
    }
    const stage = $('ai-orb-stage');
    const pill = $('ai-state-pill');
    if (stage) stage.setAttribute('data-state', valid);
    if (pill) {
      pill.setAttribute('data-state', valid);
      pill.textContent = customLabel || ORB_LABELS[valid];
    }
    if (valid === 'error') {
      orbErrorTimer = setTimeout(() => {
        if (orbState === 'error') {
          setOrbState(aiState.isRecording ? 'listening' : 'idle');
        }
      }, 1800);
    }
    if (aiState.isOpen && !document.hidden) {
      startOrbLoop();
    }
  }

  function stopOrbLoop() {
    if (orbRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(orbRafId);
    }
    orbRafId = null;
  }

  function renderOrbFrame() {
    const canvas = $('ai-neural-orb');
    if (!canvas || !aiState.isOpen || (typeof document !== 'undefined' && document.hidden)) {
      stopOrbLoop();
      return;
    }
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) {
      stopOrbLoop();
      return;
    }
    const w = canvas.width || 128;
    const h = canvas.height || 128;
    const cx = w / 2;
    const cy = h / 2;
    ctx.clearRect(0, 0, w, h);

    // Smooth energy & phase step per state
    const targetLevel =
      orbState === 'listening'
        ? Math.min(1, Math.max(0.12, orbAudioLevel))
        : orbState === 'speaking'
          ? 0.35 + Math.abs(Math.sin(orbPhase * 3.1)) * 0.45
          : orbState === 'thinking'
            ? 0.42
            : orbState === 'error'
              ? 0.55
              : 0.08 + Math.sin(orbPhase * 1.1) * 0.04;
    orbAudioLevel = orbAudioLevel * 0.8 + (orbState === 'listening' ? orbAudioLevel : targetLevel) * 0.2;
    orbPhase += orbState === 'thinking' ? 0.07 : orbState === 'speaking' ? 0.055 : orbState === 'listening' ? 0.045 : 0.022;

    const palette =
      orbState === 'listening'
        ? { core: '34, 211, 238', ring: '103, 232, 249', glow: '8, 145, 178' }
        : orbState === 'thinking'
          ? { core: '245, 198, 92', ring: '253, 230, 138', glow: '180, 132, 36' }
          : orbState === 'speaking'
            ? { core: '52, 211, 153', ring: '110, 231, 183', glow: '5, 150, 105' }
            : orbState === 'error'
              ? { core: '248, 113, 113', ring: '252, 165, 165', glow: '185, 28, 28' }
              : { core: '45, 212, 191', ring: '94, 234, 212', glow: '13, 148, 136' };

    const radius = 22 + targetLevel * 12;

    // Outer ambient glow
    const grad = ctx.createRadialGradient(cx, cy, radius * 0.15, cx, cy, radius * 2.15);
    grad.addColorStop(0, `rgba(${palette.core}, 0.92)`);
    grad.addColorStop(0.45, `rgba(${palette.glow}, 0.36)`);
    grad.addColorStop(1, `rgba(${palette.glow}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 2.15, 0, Math.PI * 2);
    ctx.fill();

    // Dual rotating orbital rings
    for (let rIdx = 0; rIdx < 2; rIdx += 1) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(orbPhase * (rIdx === 0 ? 1 : -1.35) + rIdx * 1.1);
      ctx.strokeStyle = `rgba(${palette.ring}, ${rIdx === 0 ? 0.65 : 0.42})`;
      ctx.lineWidth = rIdx === 0 ? 2 : 1.5;
      ctx.beginPath();
      const rx = radius * (rIdx === 0 ? 1.45 : 1.25);
      const ry = radius * (rIdx === 0 ? 0.58 : 0.92);
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Listening / speaking reactive particles
    const count = 10;
    for (let i = 0; i < count; i += 1) {
      const ang = (i / count) * Math.PI * 2 + orbPhase * (orbState === 'thinking' ? 1.8 : 0.9);
      const dist = radius * 1.22 + Math.sin(orbPhase * 2.4 + i) * (3 + targetLevel * 6);
      const px = cx + Math.cos(ang) * dist;
      const py = cy + Math.sin(ang) * dist;
      ctx.fillStyle = `rgba(${palette.ring}, ${0.55 + Math.abs(Math.sin(orbPhase + i)) * 0.4})`;
      ctx.beginPath();
      ctx.arc(px, py, orbState === 'speaking' ? 2.4 : 1.9, 0, Math.PI * 2);
      ctx.fill();
    }

    // Inner bright core
    ctx.fillStyle = `rgba(${palette.core}, 0.95)`;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(10, radius * 0.56), 0, Math.PI * 2);
    ctx.fill();

    orbRafId = requestAnimationFrame(renderOrbFrame);
  }

  function startOrbLoop() {
    if (orbRafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') return;
    orbRafId = requestAnimationFrame(renderOrbFrame);
  }

  function appendInstantBubble(htmlText, spokenText) {
    const box = $('ai-chat-messages');
    if (box) {
      const wrap = document.createElement('div');
      wrap.className = 'ai-msg bot';
      wrap.innerHTML = `<div class="ai-msg-bubble"><span class="ai-instant-badge">⚡ فوری</span><br>${htmlText}</div>`;
      box.appendChild(wrap);
      if (typeof scrollChatToBottom === "function") scrollChatToBottom(); else box.scrollTop = box.scrollHeight;
    }
    if (spokenText) {
      speakPersian(spokenText, () => {
        if (aiState.convoActive) resumeConversationAfterReply();
      });
    } else if (aiState.convoActive) {
      resumeConversationAfterReply();
    }
  }

  function findFuzzyCustomer(rawName, customers = []) {
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.matchCustomers) {
      const res = window.AbanInvoiceMiddleware.matchCustomers(rawName, customers);
      return res.ambiguous ? null : res.best;
    }
    const q = normalizeFa(rawName);
    if (!q || q.length < 2) return null;
    let exact = customers.find((c) => normalizeFa(c['نام مشتری']) === q);
    if (exact) return exact;
    let partial = customers.find((c) => normalizeFa(c['نام مشتری']).includes(q) || q.includes(normalizeFa(c['نام مشتری'])));
    return partial || null;
  }

  function matchInstantCommand(rawText, appState = {}) {
    const raw = String(rawText || '').trim();
    if (!raw) return null;
    const norm = normalizeFa(raw).replace(/[؟?!.,،؛:]+/g, ' ').replace(/\s+/g, ' ').trim();

    // Assistant controls
    if (/^(ساکت|ساکت شو|قطع صدا|صدا را قطع کن|صدا قطع|خاموش کن|هیس)$/.test(norm)) {
      return { type: 'control', action: 'stop_speaking', reply: 'صدا متوقف شد.' };
    }
    if (/^(شروع مکالمه|حالت مکالمه|مکالمه رو شروع کن|مکالمه فعال)$/.test(norm)) {
      return { type: 'control', action: 'start_convo', reply: 'حالت مکالمه فعال شد.' };
    }
    if (/^(پایان مکالمه|توقف مکالمه|مکالمه را ببند|مکالمه خاموش)$/.test(norm)) {
      return { type: 'control', action: 'stop_convo', reply: 'حالت مکالمه متوقف شد.' };
    }
    if (/^(پاک کردن چت|پاکسازی چت|چت جدید|شروع مجدد چت)$/.test(norm)) {
      return { type: 'control', action: 'clear_chat', reply: 'تاریخچه چت پاک شد.' };
    }

    // Navigation commands
    const navRules = [
      { re: /^(برو به فاکتور|صفحه فاکتور|فاکتور جدید|ثبت فاکتور|فاکتور)$/, view: 'invoice', label: 'فاکتور' },
      { re: /^(برو به مشتری ها|برو به مشتریها|صفحه مشتری ها|صفحه مشتریها|لیست مشتری ها|مشتری ها|مشتریها)$/, view: 'customers', label: 'مشتری‌ها' },
      { re: /^(برو به تحویل|لیست تحویل|صفحه تحویل|ارسالی ها|ارسالیها|تحویل)$/, view: 'deliveries', label: 'لیست تحویل' },
      { re: /^(برو به کاتالوگ|صفحه کاتالوگ|کاتالوگ|محصولات|کالاها|قیمت ها|قیمتها)$/, view: 'catalog', label: 'کاتالوگ کالا' },
      { re: /^(برو به گردش حساب|گردش حساب|تراکنش ها|تراکنشها|صفحه حساب ها)$/, view: 'transactions', label: 'گردش حساب' },
      { re: /^(برو به داشبورد|داشبورد|صفحه اصلی|خانه)$/, view: 'dashboard', label: 'داشبورد' }
    ];
    for (const rule of navRules) {
      if (rule.re.test(norm)) {
        return { type: 'nav', view: rule.view, label: rule.label, reply: `به صفحه ${rule.label} رفتم.` };
      }
    }
    if (/^(سینک|سینک شیت|بروزرسانی|به روزرسانی|اپدیت شیت|آپدیت شیت)$/.test(norm)) {
      return { type: 'action', action: 'sync', reply: 'در حال همگام‌سازی با گوگل شیت...' };
    }
    if (/^(قفل برنامه|قفل کن|برنامه را قفل کن)$/.test(norm)) {
      return { type: 'action', action: 'lock', reply: 'برنامه قفل شد.' };
    }

    // Instant deterministic read queries
    if (/^(گزارش امروز|فروش امروز|گزارش روزانه|خلاصه امروز)$/.test(norm)) {
      return { type: 'query', action: 'daily_briefing' };
    }
    if (/^(مغایرت ها|مغایرتها|مغایرت گیری|مغایرتگیری|بررسی حساب|بررسی حساب ها|بررسی حسابها|حسابرسی)$/.test(norm)) {
      return { type: 'query', action: 'audit' };
    }
    if (/^(یادآوری ها|یادآوریها|پیگیری ها|پیگیریها)$/.test(norm)) {
      return { type: 'query', action: 'reminders' };
    }
    if (/^(بدهکاران|بدهکارترین مشتری ها|بدهکارترین مشتریها|لیست بدهکاران|بدهکارترین ها)$/.test(norm)) {
      return { type: 'query', action: 'top_debtors' };
    }

    // Customer balance lookup: «مانده حساب [نام]» / «حساب [نام]» / «چقدر بدهکاره [نام]»
    const balMatch = norm.match(/^(?:مانده حساب|وضعیت حساب|مانده|بدهی|چقدر بدهکاره|حساب)\s+(.+)$/);
    if (balMatch && balMatch[1]) {
      const cust = findFuzzyCustomer(balMatch[1], appState.customers || []);
      if (cust) {
        return { type: 'query', action: 'customer_ledger', customer: cust };
      }
    }

    return null;
  }

  function renderTopDebtorsInstant(appState) {
    const customers = Array.isArray(appState.customers) ? appState.customers : [];
    const debtors = customers
      .map((c) => ({ name: c['نام مشتری'] || '—', bal: (typeof AbanData !== 'undefined' && AbanData.parseAmount) ? AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']) : Number(c['مانده بدهی فعلی (تومان)'] || 0) }))
      .filter((x) => x.bal > 0)
      .sort((a, b) => b.bal - a.bal)
      .slice(0, 5);
    if (debtors.length === 0) {
      appendInstantBubble('مشتری بدهکاری ثبت نشده است.', 'مشتری بدهکاری ثبت نشده است.');
      return;
    }
    const rows = debtors
      .map((d, i) => `${i + 1}. <strong>${escapeHtml(d.name)}</strong>: ${Number(d.bal).toLocaleString('fa-IR')} تومان`)
      .join('<br>');
    const spoken = `بدهکارترین مشتری، ${debtors[0].name} با مانده ${Number(debtors[0].bal).toLocaleString('fa-IR')} تومان است.`;
    appendInstantBubble(`<strong>بدهکارترین مشتری‌ها:</strong><br>${rows}`, spoken);
  }

  function executeInstantCommand(cmd, appState) {
    if (cmd.type === 'control') {
      if (cmd.action === 'stop_speaking') {
        stopSpeaking();
        appendInstantBubble(cmd.reply, null);
      } else if (cmd.action === 'start_convo') {
        setConversationMode(true);
      } else if (cmd.action === 'stop_convo') {
        setConversationMode(false);
        appendInstantBubble(cmd.reply, null);
      } else if (cmd.action === 'clear_chat') {
        const box = $('ai-chat-messages');
        if (box) box.innerHTML = '';
        appendInstantBubble('تاریخچه چت پاک شد. چطور می‌تونم کمکت کنم؟', cmd.reply);
      }
      return;
    }
    if (cmd.type === 'nav') {
      const btn = document.querySelector(`[data-view="${cmd.view}"]`);
      if (btn) btn.click();
      appendInstantBubble(escapeHtml(cmd.reply), cmd.reply);
      return;
    }
    if (cmd.type === 'action') {
      if (cmd.action === 'sync') {
        $('btn-sync-now')?.click();
        appendInstantBubble(escapeHtml(cmd.reply), cmd.reply);
      } else if (cmd.action === 'lock') {
        stopSpeaking();
        setConversationMode(false);
        $('btn-lock-app')?.click();
      }
      return;
    }
    if (cmd.type === 'query') {
      if (cmd.action === 'daily_briefing') {
        renderDailyBriefingCard(appState);
      } else if (cmd.action === 'audit') {
        renderAuditCard(appState);
      } else if (cmd.action === 'reminders') {
        renderRemindersCard();
      } else if (cmd.action === 'top_debtors') {
        renderTopDebtorsInstant(appState);
      } else if (cmd.action === 'customer_ledger' && cmd.customer) {
        renderCustomerLedgerCard(cmd.customer, appState.transactions || []);
      }
    }
  }

  function stopSpeaking() {
    speakRequestSeq += 1;
    if (currentCloudAudio) {
      try {
        currentCloudAudio.pause();
        currentCloudAudio.src = '';
      } catch (e) {}
      currentCloudAudio = null;
    }
    if (currentCloudAudioUrl) {
      try {
        URL.revokeObjectURL(currentCloudAudioUrl);
      } catch (e) {}
      currentCloudAudioUrl = null;
    }
    try {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    } catch (e) {}
    $('ai-tts-stop-btn')?.classList.add('hidden');
    if (typeof setOrbState === 'function' && !aiState.isRecording && !aiState.isBusy) setOrbState('idle');
  }

  function findPersianVoice() {
    try {
      if (!('speechSynthesis' in window) || !window.speechSynthesis.getVoices) return null;
      const voices = window.speechSynthesis.getVoices() || [];
      return (
        voices.find((v) => /^fa(-|$)/i.test(v.lang)) ||
        voices.find((v) => /persian|farsi/i.test(v.name)) ||
        null
      );
    } catch (e) {
      return null;
    }
  }

  function doSpeakText(clean, faVoice, onDone) {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      $('ai-tts-stop-btn')?.classList.add('hidden');
      if (!aiState.isRecording && !aiState.isBusy) setOrbState('idle');
      if (typeof onDone === 'function') onDone();
    };
    const utter = new SpeechSynthesisUtterance(clean.slice(0, 260));
    utter.lang = faVoice ? faVoice.lang : 'fa-IR';
    utter.rate = 0.98;
    if (faVoice) utter.voice = faVoice;
    const stopBtn = $('ai-tts-stop-btn');
    utter.onstart = () => { stopBtn?.classList.remove('hidden'); setOrbState('speaking'); };
    utter.onend = finish;
    utter.onerror = finish;
    window.speechSynthesis.speak(utter);
  }

  function warnNoPersianVoiceOnce() {
    if (ttsWarnedNoPersianVoice) return;
    ttsWarnedNoPersianVoice = true;
    appendBotStatusBubble(
      'روی این دستگاه صدای فارسی محلی (fa-IR) پیدا نشد. برای پخش صدای فارسی طبیعی روی هر گوشی و مرورگری بدون نیاز به نصب بسته زبان، کافی است کلید رایگان Google AI Studio (Gemini API) را از آیکون ⚙️ وارد کنید.',
      false
    );
  }

  function speakWithBrowserFallback(clean, onDone) {
    const finishLater = () => {
      if (!aiState.isRecording && !aiState.isBusy) setOrbState('idle');
      if (typeof onDone === 'function') setTimeout(onDone, 650);
    };
    if (!('speechSynthesis' in window)) {
      warnNoPersianVoiceOnce();
      finishLater();
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
      const faVoice = findPersianVoice();

      if (faVoice) {
        doSpeakText(clean, faVoice, onDone);
        return;
      }

      if (voices.length === 0) {
        let handled = false;
        let retryTimer = null;
        let finalTimer = null;
        const cleanup = () => {
          window.speechSynthesis.removeEventListener?.('voiceschanged', onVoices);
          if (retryTimer) clearTimeout(retryTimer);
          if (finalTimer) clearTimeout(finalTimer);
        };
        const finalize = (allowWait) => {
          if (handled) return;
          const loadedFa = findPersianVoice();
          if (loadedFa) {
            handled = true;
            cleanup();
            doSpeakText(clean, loadedFa, onDone);
            return;
          }
          if (allowWait) return;
          handled = true;
          cleanup();
          warnNoPersianVoiceOnce();
          finishLater();
        };
        const onVoices = () => finalize(false);
        window.speechSynthesis.addEventListener?.('voiceschanged', onVoices);
        retryTimer = setTimeout(() => finalize(true), 450);
        finalTimer = setTimeout(() => finalize(false), 1800);
        return;
      }

      warnNoPersianVoiceOnce();
      finishLater();
    } catch (e) {
      finishLater();
    }
  }

  function speakPersian(text, onDone) {
    const finishLater = () => {
      if (!aiState.isRecording && !aiState.isBusy) setOrbState('idle');
      if (typeof onDone === 'function') setTimeout(onDone, 650);
    };
    if (!isTtsEnabled()) {
      finishLater();
      return;
    }
    const clean = (typeof AbanBrain !== 'undefined' && AbanBrain.sanitizeForTts) ? AbanBrain.sanitizeForTts(text) : String(text || '').replace(/[•*#`]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) {
      finishLater();
      return;
    }

    const useGeminiCloud =
      typeof AbanAPI !== 'undefined' &&
      typeof AbanAPI.getGeminiApiKey === 'function' &&
      Boolean(AbanAPI.getGeminiApiKey()) &&
      typeof AbanAPI.isGeminiTtsEnabled === 'function' &&
      AbanAPI.isGeminiTtsEnabled();

    if (!useGeminiCloud) {
      speakWithBrowserFallback(clean, onDone);
      return;
    }

    stopSpeaking();
    const mySeq = speakRequestSeq;
    const stopBtn = $('ai-tts-stop-btn');
    stopBtn?.classList.remove('hidden');

    AbanAPI.synthesizeSpeechWithGemini(clean)
      .then(({ bytes, mimeType }) => {
        if (mySeq !== speakRequestSeq) return;
        const blob = new Blob([bytes], { type: mimeType || 'audio/wav' });
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        currentCloudAudio = audio;
        currentCloudAudioUrl = url;
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          if (currentCloudAudio === audio) {
            currentCloudAudio = null;
          }
          if (currentCloudAudioUrl === url) {
            try { URL.revokeObjectURL(url); } catch (e) {}
            currentCloudAudioUrl = null;
          }
          stopBtn?.classList.add('hidden');
          if (!aiState.isRecording && !aiState.isBusy) setOrbState('idle');
          if (typeof onDone === 'function') onDone();
        };
        audio.onended = done;
        audio.onerror = () => {
          done();
          if (mySeq === speakRequestSeq) {
            speakWithBrowserFallback(clean, onDone);
          }
        };
        setOrbState('speaking');
        audio.play().catch(() => {
          done();
          if (mySeq === speakRequestSeq) {
            speakWithBrowserFallback(clean, onDone);
          }
        });
      })
      .catch((err) => {
        if (mySeq !== speakRequestSeq) return;
        stopBtn?.classList.add('hidden');
        if (!ttsCloudFallbackNoticed) {
          ttsCloudFallbackNoticed = true;
          appendBotStatusBubble(
            `${err && err.message ? err.message : 'صدای ابری جمینای در دسترس نبود.'} به‌صورت خودکار به صدای مرورگر برگشتم.`,
            false
          );
        }
        speakWithBrowserFallback(clean, onDone);
      });
  }

  function resumeConversationAfterReply(delayMs = 350) {
    if (!aiState.convoActive || !aiState.isOpen || aiState.isBusy || aiState.isRecording) return;
    const waitMs = Math.max(200, Number(delayMs) || 350);
    setTimeout(() => {
      if (aiState.convoActive && aiState.isOpen && !aiState.isBusy && !aiState.isRecording) {
        startVoiceRecording();
      }
    }, waitMs);
  }

  function cleanupVadResources() {
    if (aiState.vadRafId) {
      cancelAnimationFrame(aiState.vadRafId);
      aiState.vadRafId = null;
    }
    if (aiState.vadMaxTimerId) {
      clearTimeout(aiState.vadMaxTimerId);
      aiState.vadMaxTimerId = null;
    }
    if (aiState.vadAudioCtx) {
      try {
        aiState.vadAudioCtx.close();
      } catch (e) {}
      aiState.vadAudioCtx = null;
    }
    aiState.vadSpeechDetected = false;
    aiState.vadLastSoundAt = 0;
  }

  async function attachConversationVad(stream) {
    cleanupVadResources();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch (resumeErr) {}
      }
      if (!aiState.isRecording || !aiState.convoActive) {
        try { ctx.close(); } catch (e) {}
        return;
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);

      const data = new Uint8Array(analyser.fftSize);
      aiState.vadAudioCtx = ctx;
      aiState.vadSpeechDetected = false;
      aiState.vadLastSoundAt = Date.now();

      // Lightweight ambient noise calibration over the first ~350ms
      const CALIBRATION_MS = 350;
      const MIN_THRESHOLD = 0.018;
      const MAX_THRESHOLD = 0.11;
      const startedAt = Date.now();
      const noiseSamples = [];
      let dynamicThreshold = 0.028;
      let calibrated = false;

      // Safety cap: stop after 25s in noisy environments
      const NO_SPEECH_TIMEOUT_MS = 8000;
      aiState.vadMaxTimerId = setTimeout(() => {
        if (aiState.isRecording && aiState.convoActive) {
          if (!aiState.vadSpeechDetected) {
            stopVoiceRecording(true);
            setConversationMode(false);
            setOrbState('idle', 'سکوت طولانی؛ برای ادامه گوی را بزن');
          } else {
            stopVoiceRecording(false);
          }
        }
      }, 25000);

      const tick = () => {
        if (!aiState.isRecording || !aiState.convoActive) {
          cleanupVadResources();
          return;
        }
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i += 1) {
          const v = (data[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / data.length);
        orbAudioLevel = Math.min(1, rms * 10);
        const now = Date.now();

        if (!calibrated) {
          noiseSamples.push(rms);
          if (now - startedAt >= CALIBRATION_MS) {
            noiseSamples.sort((a, b) => a - b);
            const medianNoise = noiseSamples[Math.floor(noiseSamples.length / 2)] || 0;
            dynamicThreshold = Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, medianNoise * 2.6 + 0.012));
            calibrated = true;
            aiState.vadLastSoundAt = now;
          }
          aiState.vadRafId = requestAnimationFrame(tick);
          return;
        }

        if (rms > dynamicThreshold) {
          aiState.vadSpeechDetected = true;
          aiState.vadLastSoundAt = now;
        } else if (!aiState.vadSpeechDetected && now - aiState.vadLastSoundAt > NO_SPEECH_TIMEOUT_MS) {
          // 8s of pure silence before speaking => cancel empty recording & pause cleanly
          stopVoiceRecording(true);
          setConversationMode(false);
          setOrbState('idle', 'سکوت طولانی؛ برای ادامه گوی را بزن');
          return;
        } else if (aiState.vadSpeechDetected && now - aiState.vadLastSoundAt > 1850) {
          // ~1.85s of silence after speech => patient for natural Persian pauses
          stopVoiceRecording(false);
          return;
        }
        aiState.vadRafId = requestAnimationFrame(tick);
      };
      aiState.vadRafId = requestAnimationFrame(tick);
    } catch (e) {
      cleanupVadResources();
    }
  }

  function setConversationMode(active) {
    aiState.convoActive = Boolean(active);
    const btn = $('ai-convo-toggle-btn');
    if (btn) {
      btn.classList.toggle('ai-convo-active', aiState.convoActive);
      btn.setAttribute('aria-pressed', aiState.convoActive ? 'true' : 'false');
      btn.textContent = aiState.convoActive ? '⏹ پایان مکالمه' : '🎧 مکالمه';
    }
    if (aiState.convoActive) {
      if (!ensureGroqKeyPresent()) {
        setConversationMode(false);
        return;
      }
      aiState.convoConsecutiveErrors = 0;
      setTtsEnabled(true);
      appendBotStatusBubble('🎧 حالت مکالمه فعال شد؛ صحبت کنید و پس از مکث کوتاه به‌صورت خودکار ارسال و پاسخ داده می‌شود.', false);
      startVoiceRecording();
    } else {
      cleanupVadResources();
      stopSpeaking();
      if (aiState.isRecording) {
        stopVoiceRecording(true);
      }
    }
  }

  function addDaysToTodayJalali(days = 0) {
    const dt = new Date();
    dt.setDate(dt.getDate() + Number(days || 0));
    try {
      const formatted = new Intl.DateTimeFormat('en-US-u-ca-persian', {
        timeZone: 'Asia/Tehran',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(dt);
      const m = formatted.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
      if (m) return `${m[3]}/${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}`;
    } catch (e) {}
    return AbanData.getTodayJalali();
  }

  function loadReminders() {
    try {
      const raw = localStorage.getItem(REMINDERS_STORAGE_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function normalizeDateKey(raw) {
    const eng = AbanData.toEnglishDigits(String(raw || '')).trim();
    const m = eng.match(/(\d{4})\D(\d{1,2})\D(\d{1,2})/);
    if (m) return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
    return eng;
  }

  function saveReminders(list) {
    try {
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(list));
    } catch (e) {}
    updateRemindersBanner();
  }

  function getDueReminders() {
    const today = AbanData.getTodayJalali();
    return loadReminders().filter((r) => !r.done && r.dueDate && r.dueDate <= today);
  }

  function updateRemindersBanner() {
    const banner = $('ai-reminders-banner');
    const textEl = $('ai-reminders-banner-text');
    if (!banner || !textEl) return;
    const due = getDueReminders();
    if (due.length === 0) {
      banner.classList.add('hidden');
      return;
    }
    banner.classList.remove('hidden');
    textEl.textContent = `⏰ ${AbanData.toPersianDigits(due.length)} یادآوری پیگیری سررسید امروز یا عقب‌افتاده دارید`;
  }

  function runLedgerAudit(appState) {
    const customers = appState.customers || [];
    const items = appState.items || [];
    const transactions = appState.transactions || [];
    const issues = [];

    const invSeen = new Map();
    transactions.forEach((tx, idx) => {
      if (!AbanData.isInvoiceTransaction(tx)) return;
      const amt = AbanData.parseAmount(tx['مبلغ (تومان)']);
      const key = `${normalizeFa(tx['نام مشتری'])}|${normalizeDateKey(tx['تاریخ'] || '')}|${amt}`;
      if (invSeen.has(key)) {
        issues.push({
          type: 'duplicate',
          severity: 'high',
          text: `فاکتور تکراری مشکوک برای «${tx['نام مشتری']}» در تاریخ ${AbanData.toPersianDigits(tx['تاریخ'])} به مبلغ ${AbanData.formatToman(amt)}`
        });
      } else {
        invSeen.set(key, idx);
      }
    });

    transactions.forEach((tx) => {
      if (AbanData.isInvoiceTransaction(tx)) return;
      const prev = AbanData.parseAmount(tx['مانده قبلی']);
      const next = AbanData.parseAmount(tx['مانده جدید']);
      if (String(tx['نوع تراکنش'] || '').includes('دریافت') || String(tx['نوع تراکنش'] || '').includes('واریز')) {
        if (next > prev && prev >= 0) {
          issues.push({
            type: 'sign',
            severity: 'high',
            text: `واریزی غیرعادی برای «${tx['نام مشتری']}» (${AbanData.toPersianDigits(tx['تاریخ'])}): مانده از ${AbanData.formatNumber(prev)} به ${AbanData.formatNumber(next)} افزایش یافته است`
          });
        }
      }
    });

    const txCustomerSet = new Set(transactions.map((t) => normalizeFa(t['نام مشتری'])));
    customers.forEach((c) => {
      const debt = AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']);
      if (debt > 0 && !txCustomerSet.has(normalizeFa(c['نام مشتری']))) {
        issues.push({
          type: 'orphan_balance',
          severity: 'medium',
          text: `مشتری «${c['نام مشتری']}» مانده بدهی ${AbanData.formatToman(debt)} دارد اما هیچ تراکنشی برای او ثبت نشده است`
        });
      }
    });

    // 4. Abnormal invoice line unit prices vs catalog (using real reconstructInvoiceLines)
    transactions.forEach((tx) => {
      if (!AbanData.isInvoiceTransaction(tx)) return;
      const recon = AbanData.reconstructInvoiceLines ? AbanData.reconstructInvoiceLines(tx, items) : [];
      recon.forEach((pi) => {
        const unitPrice = AbanData.parseAmount(pi.unitPriceFormatted);
        if (unitPrice <= 0) return;
        const catalogItem = findBestItem(items, '', pi.itemName);
        if (!catalogItem) return;
        const catPrice = AbanData.parseAmount(catalogItem['قیمت واحد (تومان)']);
        if (catPrice > 0 && Math.abs(unitPrice - catPrice) / catPrice > 0.35) {
          issues.push({
            type: 'price',
            severity: 'medium',
            text: `اختلاف قیمت غیرعادی «${pi.itemName}» در فاکتور ${tx['نام مشتری']} (${AbanData.formatNumber(unitPrice)} ت در برابر نرخ‌نامه ${AbanData.formatNumber(catPrice)} ت)`
          });
        }
      });
    });

    // 5. Catalog price outlier check (e.g. accidental extra zero in collector price)
    const collectorPrices = items
      .filter((it) => String(it['واحد'] || '').trim() === 'حفره')
      .map((it) => ({ item: it, price: AbanData.parseAmount(it['قیمت واحد (تومان)']) }))
      .filter((x) => x.price > 0);
    if (collectorPrices.length >= 2) {
      const sorted = collectorPrices.map((x) => x.price).sort((a, b) => a - b);
      const minPrice = sorted[0];
      collectorPrices.forEach(({ item, price }) => {
        if (minPrice > 0 && price / minPrice >= 5) {
          issues.push({
            type: 'catalog_outlier',
            severity: 'high',
            text: `نرخ مشکوک در نرخ‌نامه: «${item['نام کالا / خدمات']}» (${item['کد کالا']}) با قیمت ${AbanData.formatToman(price)} بیش از ۵ برابر ارزان‌ترین کلکتور است`
          });
        }
      });
    }

    return issues;
  }

  function renderAuditCard(appState) {
    const issues = runLedgerAudit(appState);
    const body = $('ai-chat-messages');
    const div = document.createElement('div');
    div.className = 'ai-msg ai-msg-bot';
    const overflowCount = Math.max(0, issues.length - 8);
    const itemsHtml = issues.length === 0
      ? '<div style="color:var(--emerald); font-weight:700;">✅ هیچ مغایرتی در دفتر کل پیدا نشد. همه‌چیز مرتب است.</div>'
      : issues.slice(0, 8).map((iss) => `
          <div class="ai-line-item">
            <span style="font-size:0.79rem; line-height:1.5;">${iss.severity === 'high' ? '🔴' : '🟡'} ${escapeHtml(iss.text)}</span>
          </div>
        `).join('') + (overflowCount > 0 ? `<div style="font-size:0.75rem; color:var(--text-secondary);">+ ${AbanData.toPersianDigits(overflowCount)} مورد دیگر در بررسی ثبت شد.</div>` : '');

    div.innerHTML = `
      <div class="ai-preview-card ai-card-query">
        <div class="ai-card-head">
          <span class="badge ${issues.length === 0 ? 'badge-emerald' : 'badge-amber'}">🔍 مغایرت‌گیری حساب</span>
          <strong>${AbanData.toPersianDigits(issues.length)} مورد</strong>
        </div>
        <div class="ai-card-body">
          ${itemsHtml}
        </div>
      </div>
    `;
    body.appendChild(div);
    scrollChatToBottom();
    speakPersian(
      issues.length === 0
        ? 'مغایرت‌گیری انجام شد و هیچ مشکلی در حساب‌ها پیدا نشد.'
        : `مغایرت‌گیری انجام شد و ${issues.length} مورد نیازمند بررسی پیدا شد.`,
      aiState.convoActive ? resumeConversationAfterReply : null
    );
  }

  function renderDailyBriefingCard(appState) {
    const customers = appState.customers || [];
    const transactions = appState.transactions || [];
    const totalReceivables = customers.reduce((sum, c) => sum + Math.max(0, AbanData.parseAmount(c['مانده بدهی فعلی (تومان)'])), 0);
    const topDebtors = [...customers]
      .filter((c) => AbanData.parseAmount(c['مانده بدهی فعلی (تومان)']) > 0)
      .sort((a, b) => AbanData.parseAmount(b['مانده بدهی فعلی (تومان)']) - AbanData.parseAmount(a['مانده بدهی فعلی (تومان)']))
      .slice(0, 3);
    const latestTx = [...transactions].slice(-3).reverse();
    const auditIssues = runLedgerAudit(appState);
    const dueReminders = getDueReminders();

    const body = $('ai-chat-messages');
    const div = document.createElement('div');
    div.className = 'ai-msg ai-msg-bot';
    div.innerHTML = `
      <div class="ai-preview-card ai-card-query">
        <div class="ai-card-head">
          <span class="badge badge-brass">☀️ گزارش امروز (${escapeHtml(getDisplayName())})</span>
          <strong>${AbanData.toPersianDigits(AbanData.getTodayJalali())}</strong>
        </div>
        <div class="ai-card-body">
          <div class="ai-kv-row ai-kv-total"><span>کل مطالبات باز:</span><strong>${AbanData.formatToman(totalReceivables)}</strong></div>
          <div class="ai-kv-row"><span>یادآوری‌های سررسید:</span><strong style="color:${dueReminders.length ? '#FCD34D' : 'var(--emerald)'};">${AbanData.toPersianDigits(dueReminders.length)} مورد</strong></div>
          <div class="ai-kv-row"><span>هشدارهای مغایرت‌گیری:</span><strong style="color:${auditIssues.length ? '#FDA4AF' : 'var(--emerald)'};">${AbanData.toPersianDigits(auditIssues.length)} مورد</strong></div>
          ${topDebtors.length > 0 ? `
            <div class="ai-lines-box">
              <strong style="font-size:0.78rem; color:var(--brass-bright);">۳ بدهکار اصلی:</strong>
              ${topDebtors.map((c) => `<div class="ai-line-item"><span>${escapeHtml(c['نام مشتری'])}</span><strong>${AbanData.formatToman(c['مانده بدهی فعلی (تومان)'])}</strong></div>`).join('')}
            </div>` : ''}
          ${latestTx.length > 0 ? `
            <div class="ai-lines-box">
              <strong style="font-size:0.78rem; color:var(--cyan-accent);">آخرین گردش‌ها:</strong>
              ${latestTx.map((t) => `<div class="ai-line-item"><span>${escapeHtml(t['نام مشتری'])} (${escapeHtml(t['نوع تراکنش'])})</span><strong>${AbanData.formatToman(t['مبلغ (تومان)'])}</strong></div>`).join('')}
            </div>` : ''}
        </div>
      </div>
    `;
    body.appendChild(div);
    scrollChatToBottom();
    speakPersian(
      `گزارش امروز آماده است. کل مطالبات باز ${AbanData.formatNumber(totalReceivables)} تومان است. ${dueReminders.length} یادآوری سررسید و ${auditIssues.length} مورد مغایرت‌گیری دارید.`,
      aiState.convoActive ? resumeConversationAfterReply : null
    );
  }

  function renderCustomerLedgerCard(customer, transactions) {
    const custNorm = normalizeFa(customer['نام مشتری']);
    const debt = AbanData.parseAmount(customer['مانده بدهی فعلی (تومان)']);
    const history = transactions.filter((t) => normalizeFa(t['نام مشتری']) === custNorm);
    const recent = history.slice(-5).reverse();
    const totalInvoiced = history
      .filter((t) => AbanData.isInvoiceTransaction(t))
      .reduce((s, t) => s + AbanData.parseAmount(t['مبلغ (تومان)']), 0);
    const totalPaid = history
      .filter((t) => !AbanData.isInvoiceTransaction(t) && (String(t['نوع تراکنش']).includes('واریز') || String(t['نوع تراکنش']).includes('دریافت')))
      .reduce((s, t) => s + AbanData.parseAmount(t['مبلغ (تومان)']), 0);

    const body = $('ai-chat-messages');
    const div = document.createElement('div');
    div.className = 'ai-msg ai-msg-bot';
    div.innerHTML = `
      <div class="ai-preview-card ai-card-query">
        <div class="ai-card-head">
          <span class="badge badge-cyan">📒 سابقه مشتری</span>
          <strong>${escapeHtml(customer['نام مشتری'])}</strong>
        </div>
        <div class="ai-card-body">
          <div class="ai-kv-row ai-kv-total"><span>مانده فعلی:</span><strong>${AbanData.formatToman(debt)}</strong></div>
          <div class="ai-kv-row"><span>جمع فاکتورها:</span><strong>${AbanData.formatToman(totalInvoiced)}</strong></div>
          <div class="ai-kv-row"><span>جمع واریزی‌ها:</span><strong style="color:var(--emerald);">${AbanData.formatToman(totalPaid)}</strong></div>
          ${recent.length > 0 ? `
            <div class="ai-lines-box">
              <strong style="font-size:0.78rem; color:var(--text-secondary);">آخرین تراکنش‌ها:</strong>
              ${recent.map((t) => `<div class="ai-line-item"><span>${AbanData.toPersianDigits(t['تاریخ'])} — ${escapeHtml(t['نوع تراکنش'])}</span><strong>${AbanData.formatToman(t['مبلغ (تومان)'])}</strong></div>`).join('')}
            </div>` : '<div style="font-size:0.78rem; color:var(--text-muted);">هیچ تراکنشی ثبت نشده است.</div>'}
        </div>
      </div>
    `;
    body.appendChild(div);
    scrollChatToBottom();
    speakPersian(`مانده حساب ${customer['نام مشتری']} برابر با ${AbanData.formatNumber(debt)} تومان است.`, aiState.convoActive ? resumeConversationAfterReply : null);
  }

  function renderRemindersCard() {
    const list = loadReminders();
    const today = AbanData.getTodayJalali();
    const openList = list.filter((r) => !r.done);
    const body = $('ai-chat-messages');
    const div = document.createElement('div');
    div.className = 'ai-msg ai-msg-bot';

    const rowsHtml = openList.length === 0
      ? '<div style="color:var(--text-secondary); font-size:0.8rem;">هیچ یادآوری بازی ندارید. مثلاً بگویید: «سه روز دیگه یادم بنداز پیگیری پیش‌فاکتور رحیمی».</div>'
      : openList.map((r) => {
          const isOverdue = r.dueDate && r.dueDate <= today;
          return `
            <div class="ai-reminder-item ${isOverdue ? 'overdue' : ''}">
              <div>
                <strong style="font-size:0.8rem;">${escapeHtml(r.title)}</strong>
                <div style="font-size:0.72rem; color:var(--text-secondary);">سررسید: ${AbanData.toPersianDigits(r.dueDate)}${isOverdue ? ' (سررسید امروز/عقب‌افتاده)' : ''}</div>
              </div>
              <button type="button" class="btn btn-emerald btn-sm" data-complete-rem="${escapeHtml(r.id)}" style="min-height:32px; padding:3px 9px;">انجام شد</button>
            </div>
          `;
        }).join('');

    div.innerHTML = `
      <div class="ai-preview-card ai-card-query">
        <div class="ai-card-head">
          <span class="badge badge-brass">⏰ یادآوری و پیگیری‌ها</span>
          <strong>${AbanData.toPersianDigits(openList.length)} مورد باز</strong>
        </div>
        <div class="ai-card-body">${rowsHtml}</div>
      </div>
    `;
    div.querySelectorAll('[data-complete-rem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-complete-rem');
        const updated = loadReminders().map((r) => (r.id === id ? { ...r, done: true } : r));
        saveReminders(updated);
        btn.closest('.ai-reminder-item')?.classList.add('done');
        btn.disabled = true;
        btn.textContent = '✓';
      });
    });
    body.appendChild(div);
    scrollChatToBottom();
  }

  function computeWriteGuardrails(plan, appState) {
    const warnings = [];
    const transactions = appState.transactions || [];
    const items = appState.items || [];

    if (plan.intent === 'invoice') {
      if (!plan.lines || plan.lines.length === 0 || plan.totalAmount <= 0) {
        warnings.push('جمع کل فاکتور صفر یا بدون ردیف کالا است؛ لطفاً پیش از ثبت بررسی کنید.');
      }
      const custNorm = normalizeFa(plan.customerNameFallback);
      const dup = transactions.find(
        (t) =>
          AbanData.isInvoiceTransaction(t) &&
          normalizeFa(t['نام مشتری']) === custNorm &&
          AbanData.parseAmount(t['مبلغ (تومان)']) === plan.totalAmount &&
          normalizeDateKey(t['تاریخ'] || '') === normalizeDateKey(plan.date)
      );
      if (dup) {
        warnings.push(`فاکتور مشابه با همین مبلغ (${AbanData.formatToman(plan.totalAmount)}) امروز برای این مشتری ثبت شده است.`);
      }
      (plan.lines || []).forEach((l) => {
        const catalogItem = findBestItem(items, l.itemCode, l.itemName);
        if (catalogItem) {
          const catPrice = AbanData.parseAmount(catalogItem['قیمت واحد (تومان)']);
          if (catPrice > 0 && Math.abs(l.unitPrice - catPrice) / catPrice > 0.3) {
            warnings.push(`فی «${l.itemName}» (${AbanData.formatNumber(l.unitPrice)} ت) بیش از ۳۰٪ با نرخ‌نامه (${AbanData.formatNumber(catPrice)} ت) اختلاف دارد.`);
          }
        }
      });
    } else if (plan.intent === 'payment') {
      const custNorm = normalizeFa(plan.customer['نام مشتری']);
      const dup = transactions.find(
        (t) =>
          !AbanData.isInvoiceTransaction(t) &&
          normalizeFa(t['نام مشتری']) === custNorm &&
          AbanData.parseAmount(t['مبلغ (تومان)']) === plan.amount &&
          normalizeDateKey(t['تاریخ'] || '') === normalizeDateKey(plan.date)
      );
      if (dup) {
        warnings.push(`واریزی مشابه با همین مبلغ (${AbanData.formatToman(plan.amount)}) امروز ثبت شده است.`);
      }
      if (plan.amount > plan.prevBalance && plan.prevBalance >= 0) {
        warnings.push(`مبلغ واریزی از مانده بدهی فعلی مشتری (${AbanData.formatToman(plan.prevBalance)}) بیشتر است.`);
      }
    }
    return warnings;
  }

  // =========================================================================
  // DETERMINISTIC ACCOUNTING CALCULATOR (NO AI MATH! via AbanInvoiceMiddleware)
  // =========================================================================
  function buildPlanFromMiddlewareDraft(draft, appState) {
    const todayJalali = AbanData.getTodayJalali();
    const isProforma = draft.intent === 'proforma';
    const nextInvNumber = appState?.invoice?.invoiceNumber || '1105';
    const note = String(draft.note || '').trim();

    const lineDescriptions = (draft.items || []).map(
      (l) => `${l.itemName} (${AbanData.toPersianDigits(l.totalQty)} ${l.unit || 'عدد'})`
    );

    const fullDescription = `فاکتور #${nextInvNumber} | ${lineDescriptions.join(' + ')}${
      draft.discount > 0 ? ` | تخفیف: ${AbanData.formatToman(draft.discount)}` : ''
    }${draft.shipping > 0 ? ` | ارسال: ${AbanData.formatToman(draft.shipping)}` : ''}${
      note ? ` | یادداشت (${AbanData.toPersianDigits(todayJalali)}): ${note}` : ''
    }`;

    return {
      intent: draft.intent,
      requiresConfirmation: !isProforma,
      date: todayJalali,
      invoiceNumber: nextInvNumber,
      customer: draft.customer ? draft.customer.raw : null,
      customerName: draft.customer ? draft.customer.name : '',
      customerCode: draft.customer ? draft.customer.code : '',
      customerNameFallback: draft.customer ? draft.customer.name : (draft.customerQuery || 'مشتری عمومی'),
      lines: draft.items,
      subtotal: draft.subtotal,
      discount: draft.discount,
      shipping: draft.shipping,
      totalAmount: draft.total,
      prevBalance: draft.prevBalance,
      newBalance: draft.newBalance,
      note,
      description: fullDescription,
      previewSummaryFa: draft.previewSummaryFa
    };
  }

  function formatAmbiguousCustomerError(query, candidates = []) {
    const list = candidates
      .map((c, idx) => `${AbanData.toPersianDigits(idx + 1)}) ${c.name || c.customer?.['نام مشتری'] || ''} (${c.code || c.customer?.['کد مشتری'] || ''})`)
      .join(' — ');
    return `چند مشتری مشابه «${query}» پیدا شد؛ منظورتان کدام است؟ ${list}`;
  }

  async function resolveCustomerSmart(appState, code, name) {
    const mw = window.AbanInvoiceMiddleware;
    if (mw && typeof mw.resolveCustomerWithRefresh === 'function') {
      return mw.resolveCustomerWithRefresh(name, appState, { code });
    }
    const found = findBestCustomer(appState.customers || [], code, name);
    return { best: found, ambiguous: false, candidates: [], state: appState, refreshedFromSheet: false };
  }

  async function resolveItemSmart(appState, code, name) {
    const mw = window.AbanInvoiceMiddleware;
    if (mw && typeof mw.resolveItemWithRefresh === 'function') {
      return mw.resolveItemWithRefresh(name, appState, { code });
    }
    const found = findBestItem(appState.items || [], code, name);
    return { best: found, ambiguous: false, candidates: [], state: appState, refreshedFromSheet: false };
  }

  async function buildDeterministicPlan(parsed, appState) {
    const intent = String(parsed?.intent || 'query').trim().toLowerCase();
    const todayJalali = AbanData.getTodayJalali(); // YYYY/MM/DD Latin digits, Asia/Tehran
    let liveState = appState || { customers: [], items: [], transactions: [] };

    // 1. INVOICE / PROFORMA (100% deterministic via AbanInvoiceMiddleware)
    if (intent === 'invoice' || intent === 'proforma') {
      const mw = window.AbanInvoiceMiddleware;
      if (mw && typeof mw.resolveStructuredInvoice === 'function') {
        const draft = await mw.resolveStructuredInvoice(
          {
            intent,
            customerCode: parsed.customerCode || '',
            customerName: parsed.customerName || '',
            lines: Array.isArray(parsed.lines) ? parsed.lines : null,
            discount: parsed.discount || 0,
            shipping: parsed.shipping || 0,
            note: parsed.note || ''
          },
          liveState
        );
        if (draft.ambiguities.length > 0) {
          return { ambiguous: true, candidates: draft.ambiguities[0].candidates, error: draft.nextQuestionFa };
        }
        if (!draft.ok) {
          return { error: draft.nextQuestionFa || 'اطلاعات فاکتور کامل نیست.' };
        }
        return buildPlanFromMiddlewareDraft(draft, window.AbanApp ? window.AbanApp.getState() : liveState);
      }
      return { error: 'مغز واسط فاکتور در دسترس نیست.' };
    }

    // 2. PAYMENT (واریزی / دریافت وجه)
    if (intent === 'payment') {
      const custRes = await resolveCustomerSmart(liveState, parsed.customerCode, parsed.customerName);
      liveState = custRes.state || liveState;
      if (custRes.ambiguous) {
        return { ambiguous: true, candidates: custRes.candidates, error: formatAmbiguousCustomerError(parsed.customerName || '', custRes.candidates) };
      }
      const customer = custRes.best;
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
      const note = String(parsed.note || '').trim() || 'واریزی ثبت‌شده از طریق عمو حسابدار';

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
      const itemRes = await resolveItemSmart(liveState, parsed.itemCode, parsed.itemName);
      liveState = itemRes.state || liveState;
      const item = itemRes.best;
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
      const unit = 'عدد';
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

    // 5.5 PHASE 1 ACCOUNTANT INTENTS (AUDIT, BRIEFING, LEDGER, REMINDERS)
    if (intent === 'audit_ledger' || intent === 'daily_briefing' || intent === 'list_reminders') {
      return { intent, requiresConfirmation: false };
    }
    if (intent === 'customer_ledger') {
      const custRes = await resolveCustomerSmart(liveState, parsed.customerCode, parsed.customerName);
      if (custRes.ambiguous) {
        return { ambiguous: true, candidates: custRes.candidates, error: formatAmbiguousCustomerError(parsed.customerName || '', custRes.candidates) };
      }
      const customer = custRes.best;
      if (!customer) {
        return { error: `مشتری «${parsed.customerName || parsed.customerCode || 'نامشخص'}» جهت بررسی سابقه یافت نشد.` };
      }
      return { intent, customer, requiresConfirmation: false };
    }
    if (intent === 'add_reminder') {
      const title = String(parsed.title || '').trim();
      if (!title) return { error: 'عنوان یادآوری مشخص نیست.' };
      const days = Math.max(0, Number(parsed.days_from_now ?? 1) || 0);
      return { intent, title, dueDate: addDaysToTodayJalali(days), requiresConfirmation: false };
    }
    if (intent === 'complete_reminder') {
      return { intent, query: String(parsed.query || '').trim(), requiresConfirmation: false };
    }

    // 6. READ-ONLY QUERY (استعلام قیمت، مانده حساب، بدهکاران، گزارش کلی)
    return buildDeterministicQueryReply(parsed, liveState, todayJalali);
  }

  async function buildDeterministicQueryReply(parsed, appState, todayJalali) {
    const qType = String(parsed?.query_type || 'general').toLowerCase();
    let liveState = appState || { customers: [], items: [], transactions: [] };
    const { customers, items } = liveState;

    if (qType === 'price') {
      const itemRes = await resolveItemSmart(liveState, parsed.itemCode, parsed.itemName);
      liveState = itemRes.state || liveState;
      const specific = itemRes.best;
      if (specific && (parsed.itemCode || (parsed.itemName && !normalizeFa(parsed.itemName).includes('همه')))) {
        const linesHtml = `<div class="ai-kv-row"><span>${escapeHtml(specific['نام کالا / خدمات'])} (${escapeHtml(specific['کد کالا'])})</span><strong>${AbanData.formatToman(specific['قیمت واحد (تومان)'])} / هر ${escapeHtml(specific['واحد'] || 'عدد')}</strong></div>`;
        return {
          intent: 'query',
          requiresConfirmation: false,
          title: 'استعلام نرخ روز محصولات آبان کلکتور',
          bodyHtml: linesHtml
        };
      }

      // Full price list
      const allHtml = (liveState.items || [])
        .map(
          (it) =>
            `<div class="ai-kv-row"><span>${escapeHtml(it['نام کالا / خدمات'])} (${escapeHtml(it['واحد'] || 'عدد')})</span><strong>${AbanData.formatToman(it['قیمت واحد (تومان)'])}</strong></div>`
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
      const custRes = await resolveCustomerSmart(liveState, parsed.customerCode, parsed.customerName);
      if (custRes.ambiguous) {
        return {
          ambiguous: true,
          candidates: custRes.candidates,
          error: formatAmbiguousCustomerError(parsed.customerName || '', custRes.candidates)
        };
      }
      const cust = custRes.best;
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
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.convertSpokenNumbersInText) {
      let s = window.AbanInvoiceMiddleware.convertSpokenNumbersInText(raw);
      s = s.replace(/(^|\s)(?:کلکتورک|کلکتر|کالکتور|کلیکتور|کولکتور|کلتور|کلکتو)(?=\s|$)/g, '$1کلکتور');
      s = s.replace(/پیش\s*فاکتور/g, 'پیش‌فاکتور');
      s = s.replace(/تومن/g, 'تومان');
      return s.replace(/\s+/g, ' ').trim();
    }
    return normalizeFa(raw);
  }

  function appendUserBubble(text, isVoice = false) {
    const body = $('ai-chat-messages');
    const div = document.createElement('div');
    div.className = 'ai-msg ai-msg-user';
    div.innerHTML = `
      <div class="ai-bubble-user">
        ${isVoice ? '<span class="ai-voice-tag">🎙️ متن تشخیص‌داده‌شده از ویس</span>' : ''}
        <div>${escapeHtml(text)}</div>
        ${isVoice ? '<button type="button" class="btn btn-ghost btn-sm ai-edit-transcript-btn">ویرایش متن و ارسال مجدد</button>' : ''}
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

  function renderPlanCard(plan, appState = null, rawTranscript = '') {
    const body = $('ai-chat-messages');
    const wrap = document.createElement('div');
    wrap.className = 'ai-msg ai-msg-bot';

    // Phase 1 Accountant Cards
    if (plan.intent === 'audit_ledger') {
      renderAuditCard(appState || (window.AbanApp ? window.AbanApp.getState() : {}));
      return;
    }
    if (plan.intent === 'daily_briefing') {
      renderDailyBriefingCard(appState || (window.AbanApp ? window.AbanApp.getState() : {}));
      return;
    }
    if (plan.intent === 'customer_ledger' && plan.customer) {
      renderCustomerLedgerCard(plan.customer, (appState?.transactions) || []);
      return;
    }
    if (plan.intent === 'list_reminders') {
      renderRemindersCard();
      return;
    }
    if (plan.intent === 'add_reminder') {
      const reminders = loadReminders();
      const rem = { id: `rem_${Date.now()}`, title: plan.title, dueDate: plan.dueDate, done: false };
      reminders.push(rem);
      saveReminders(reminders);
      appendBotStatusBubble(`یادآوری «${rem.title}» برای تاریخ ${AbanData.toPersianDigits(rem.dueDate)} ثبت شد.`, false);
      speakPersian(`یادآوری ${rem.title} ثبت شد.`);
      return;
    }
    if (plan.intent === 'complete_reminder') {
      const q = normalizeFa(plan.query || '');
      let matched = 0;
      const updated = loadReminders().map((r) => {
        if (!r.done && (!q || normalizeFa(r.title).includes(q))) {
          matched += 1;
          return { ...r, done: true };
        }
        return r;
      });
      saveReminders(updated);
      appendBotStatusBubble(matched > 0 ? `✅ ${AbanData.toPersianDigits(matched)} یادآوری انجام‌شده علامت خورد.` : 'یادآوری مطابقی پیدا نشد.', matched === 0);
      return;
    }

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

      const pdfPreviewHtml = (typeof AbanPdfTools !== 'undefined' && typeof AbanPdfTools.buildInvoicePrintHtml === 'function')
        ? `<div class="ai-pdf-preview-frame" style="margin-top:8px;border:1px solid var(--border-strong, #3d4754);border-radius:8px;overflow:auto;max-height:360px;background:#ffffff;">${AbanPdfTools.buildInvoicePrintHtml({
            invoiceNo: plan.invoiceNumber,
            date: plan.date,
            customerName: plan.customerNameFallback,
            isProforma: isPro,
            lines: plan.lines,
            totalAmount: plan.totalAmount,
            previousBalance: plan.prevBalance,
            newBalance: plan.newBalance,
            note: plan.note
          })}</div>`
        : '';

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
        ${pdfPreviewHtml}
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
    const guardrails = computeWriteGuardrails(plan, appState || (window.AbanApp ? window.AbanApp.getState() : {}));
    if (guardrails.length > 0) {
      detailsHtml = `
        <div class="ai-guardrail-box">
          <strong>⚠️ بررسی پیش از ثبت:</strong>
          ${guardrails.map((w) => `<div>• ${escapeHtml(w)}</div>`).join('')}
        </div>
        ${detailsHtml}
      `;
    }

    if (plan.requiresConfirmation) {
      aiState.pendingActions.set(actionId, plan);
      aiState.lastPendingActionId = actionId;
      const pdfBtnHtml = (plan.intent === 'invoice' && typeof AbanPdfTools !== 'undefined' && typeof AbanPdfTools.exportInvoicePdf === 'function')
        ? `<button type="button" class="btn btn-cyan btn-sm" data-ai-pdf="${actionId}">چاپ / PDF</button>`
        : '';
      footerHtml = `
        <div class="ai-card-actions" id="ai-actions-${actionId}">
          <button type="button" class="btn btn-emerald btn-sm" data-ai-confirm="${actionId}">
            تأیید و ثبت
          </button>
          ${pdfBtnHtml}
          ${rawTranscript ? `<button type="button" class="btn btn-ghost btn-sm" data-ai-edit="${actionId}">ویرایش</button>` : ''}
          <button type="button" class="btn btn-danger-ghost btn-sm" data-ai-cancel="${actionId}">
            لغو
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
    const pdfBtn = wrap.querySelector(`[data-ai-pdf="${actionId}"]`);
    const editBtn = wrap.querySelector(`[data-ai-edit="${actionId}"]`);
    if (pdfBtn) {
      pdfBtn.addEventListener('click', () => {
        if (typeof AbanPdfTools !== 'undefined' && typeof AbanPdfTools.exportInvoicePdf === 'function') {
          AbanPdfTools.exportInvoicePdf({
            invoiceNo: plan.invoiceNumber,
            date: plan.date,
            customerName: plan.customerNameFallback,
            isProforma: plan.intent === 'proforma',
            lines: plan.lines,
            totalAmount: plan.totalAmount,
            previousBalance: plan.prevBalance,
            newBalance: plan.newBalance,
            note: plan.note
          });
        }
      });
    }
    if (editBtn) {
      editBtn.addEventListener('click', () => {
        const input = $('ai-text-input');
        if (input && rawTranscript) {
          input.value = rawTranscript;
          input.focus();
        }
      });
    }
    const cancelBtn = wrap.querySelector(`[data-ai-cancel="${actionId}"]`);
    const proformaBtn = wrap.querySelector(`[data-ai-open-proforma="${actionId}"]`);

    if (confirmBtn) {
      confirmBtn.addEventListener('click', () => executeConfirmedAction(actionId, confirmBtn));
    }
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        aiState.pendingActions.delete(actionId);
      if (aiState.lastPendingActionId === actionId) aiState.lastPendingActionId = null;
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
      } else if (plan.intent === 'settle_debt') {
        const res = await AbanAPI.recordTransaction(
          {
            customerCode: plan.customer['کد مشتری'],
            type: 'دریافت وجه',
            amount: plan.amount,
            description: plan.note || 'تسویه کامل بدهی (صفر کردن مانده) توسط دستیار',
            date: plan.date
          },
          appState
        );
        plan.customer['مانده بدهی فعلی (تومان)'] = 0;
        plan.customer['تاریخ آخرین تراکنش'] = plan.date;
        res.transaction._rowIndex = appState.transactions.length;
        appState.transactions.push(res.transaction);
        window.AbanApp.syncAfterExternalWrite({ mode: res.mode });
        const syncNote = res.mode === 'demo' ? ' (ذخیره محلی؛ حالت آفلاین/نمایشی)' : ' و گوگل شیت';
        window.AbanApp.showToast(`بدهی «${plan.customer['نام مشتری']}» صفر شد${syncNote}`, 'success');
      } else if (plan.intent === 'delete_transaction') {
        const idx = typeof plan.txIndex === 'number' ? plan.txIndex : -1;
        if (idx >= 0 && idx < appState.transactions.length) {
          appState.transactions.splice(idx, 1);
          appState.transactions.forEach((t, i) => { t._rowIndex = i; });
        }
        if (typeof AbanAPI !== 'undefined' && typeof AbanAPI.saveDemoStorage === 'function') {
          AbanAPI.saveDemoStorage(appState);
        }
        window.AbanApp.syncAfterExternalWrite({ mode: 'demo' });
        window.AbanApp.showToast('ردیف تراکنش از دفتر محلی حذف شد (در صورت اتصال به شیت، ردیف شیت را نیز بررسی کنید).', 'warning');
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
    const curated = (AbanAPI.GROQ_CURATED_CHAT_MODELS || ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b']);
    const list = Array.isArray(discoveredModels) && discoveredModels.length > 0
      ? [...new Set([...curated, ...discoveredModels])]
      : [...new Set([...curated, saved])].filter(Boolean);

    let chosen = saved;
    if (!list.includes(chosen)) {
      chosen = list.includes('openai/gpt-oss-120b') ? 'openai/gpt-oss-120b' : list[0];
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
      const nameInp = $('ai-custom-name-input');
      if (nameInp) nameInp.value = AbanAPI.getAssistantName();
      const provSel = $('ai-provider-select');
      if (provSel) provSel.value = AbanAPI.getAiProvider();
      if (keyInput) {
        keyInput.value = AbanAPI.getGroqApiKey();
        keyInput.type = 'password';
        if (!isTouchOrMobile()) setTimeout(() => keyInput.focus(), 60);
      }
      const gemKeyInp = $('ai-gemini-key-input');
      if (gemKeyInp) {
        gemKeyInp.value = AbanAPI.getGeminiApiKey();
        gemKeyInp.type = 'password';
      }
      const gemModelSel = $('ai-gemini-model-select');
      if (gemModelSel) gemModelSel.value = AbanAPI.getGeminiModel();
      const sel = $('ai-groq-model-select');
      const currentOptions = sel ? Array.from(sel.options).map((o) => o.value) : [];
      populateGroqModelSelect(currentOptions.length > 3 ? currentOptions : [], AbanAPI.getGroqChatModel());
    }
  }

  function ensureGroqKeyPresent() {
    if (AbanAPI.getGroqApiKey() || AbanAPI.getGeminiApiKey()) return true;
    appendBotStatusBubble('لطفاً ابتدا کلید Groq یا Google Gemini را از بخش تنظیمات (آیکون ⚙️) وارد و ذخیره کنید.', true);
    toggleGroqSettings(true);
    return false;
  }

  // =========================================================================
  // MAIN TEXT & VOICE COMMAND PIPELINE
  // =========================================================================
  function appendBrainReport(report) {
    if (!report || typeof AbanBrain === 'undefined' || !AbanBrain.buildBrainReportHtml) return;
    const box = $('ai-chat-messages');
    if (!box) return;
    const wrap = document.createElement('div');
    wrap.className = 'ai-msg bot';
    wrap.style.marginTop = '-4px';
    wrap.innerHTML = AbanBrain.buildBrainReportHtml(report);
    box.appendChild(wrap);
    if (typeof scrollChatToBottom === 'function') scrollChatToBottom();
    else box.scrollTop = box.scrollHeight;
  }

  async function handleUserCommand(rawText, { fromVoice = false } = {}) {
    const text = String(rawText || '').trim();
    if (aiState.isBusy) return;
    if (!text) {
      if (aiState.convoActive && aiState.isOpen) {
        resumeConversationAfterReply(900);
      }
      return;
    }

    const appStateEarly = window.AbanApp ? window.AbanApp.getState() : { customers: [], items: [], transactions: [] };

    // Stage 1 & 2: MANDATORY Central Brain Gate (normalize -> noise/hallucination filter -> dedup -> route)
    let brainInput = { ok: true, dropped: false, raw: text, normalized: text, autoFixes: [], checks: [] };
    let brainRoute = { route: 'llm_query', instantCmd: null };
    if (typeof AbanBrain !== 'undefined') {
      brainInput = AbanBrain.processInput(text, { fromVoice });
      brainRoute = AbanBrain.route(brainInput, appStateEarly, matchInstantCommand);
      if (brainRoute.route === 'noise_drop') {
        if (brainInput.dropReason !== 'duplicate_input') {
          appendBotStatusBubble('ورودی نامفهوم یا نویز بود و نادیده گرفته شد.', false);
        }
        if (aiState.convoActive && aiState.isOpen && brainInput.dropReason !== 'duplicate_input') {
          setOrbState('idle');
          resumeConversationAfterReply(900);
        } else if (orbState === 'thinking') {
          setOrbState('idle');
        }
        return;
      }
      if (brainRoute.route === 'instant_command' && brainRoute.instantCmd) {
        appendUserBubble(text, fromVoice);
        executeInstantCommand(brainRoute.instantCmd, appStateEarly);
        const instantVer = AbanBrain.verifyOutput({
          text: brainRoute.instantCmd.reply || '',
          spokenText: brainRoute.instantCmd.reply || '',
          plan: null,
          appState: appStateEarly
        });
        appendBrainReport({
          input: brainInput,
          route: 'instant_command',
          autoFixes: [...(brainInput.autoFixes || []), ...(instantVer.autoFixes || [])],
          verification: instantVer
        });
        return;
      }
    } else {
      const instantCmd = matchInstantCommand(text, appStateEarly);
      if (instantCmd) {
        appendUserBubble(text, fromVoice);
        executeInstantCommand(instantCmd, appStateEarly);
        return;
      }
    }

    let userBubbleRendered = false;

    // Stage 2.5: Deterministic Invoice Middleware (handles full invoice commands AND pending-customer item follow-ups!)
    const mw = typeof window.AbanInvoiceMiddleware !== 'undefined' ? window.AbanInvoiceMiddleware : null;
    const hasPendingCustomerDraft = Boolean(
      aiState.pendingInvoiceDraft &&
      aiState.pendingInvoiceDraft.customer &&
      (Date.now() - (aiState.pendingInvoiceDraft.updatedAt || 0)) < 5 * 60 * 1000
    );
    const isFollowUpWithItems = Boolean(
      mw &&
      hasPendingCustomerDraft &&
      mw.extractItemsFromText(text, appStateEarly.items || []).items.length > 0
    );
    const isDirectInvoiceCmd = Boolean(mw && mw.isInvoiceCommand(text));

    if (mw && (isDirectInvoiceCmd || isFollowUpWithItems)) {
      aiState.isBusy = true;
      appendUserBubble(text, fromVoice);
      userBubbleRendered = true;
      setOrbState('thinking');
      const loader = appendLoadingBubble('در حال تطبیق دقیق مشتری، اقلام و آماده‌سازی پیش‌نمایش PDF فاکتور...');
      try {
        const currentAppState = window.AbanApp ? window.AbanApp.getState() : appStateEarly;
        const draft = isFollowUpWithItems && !isDirectInvoiceCmd
          ? await mw.resolveStructuredInvoice(
              {
                intent: aiState.pendingInvoiceDraft.intent || 'invoice',
                customerCode: aiState.pendingInvoiceDraft.customer.code || '',
                customerName: aiState.pendingInvoiceDraft.customer.name || '',
                itemsText: text
              },
              currentAppState
            )
          : await mw.parseInvoiceRequest(text, currentAppState);
        loader.remove();
        pushRecentHistory('user', text);
        syncLiveContext(`[پیام جدید کاربر در چت]: ${text}`);

        if (draft.ambiguities.length > 0) {
          const msg = draft.nextQuestionFa || 'چند مورد مشابه پیدا شد؛ لطفاً مشخص کنید کدام مد نظرتان است.';
          appendBotStatusBubble(msg, false);
          pushRecentHistory('assistant', msg);
          if (aiState.convoActive) {
            speakPersian(msg, resumeConversationAfterReply);
          } else {
            setOrbState('idle');
          }
          return;
        }

        if (draft.ok) {
          aiState.pendingInvoiceDraft = null;
          const freshState = window.AbanApp ? window.AbanApp.getState() : currentAppState;
          const plan = buildPlanFromMiddlewareDraft(draft, freshState);
          renderPlanCard(plan, freshState, text);
          pushRecentHistory('assistant', draft.previewSummaryFa || 'پیش‌نمایش PDF فاکتور آماده شد.');
          if (typeof AbanBrain !== 'undefined') {
            const verifiedPlan = AbanBrain.verifyOutput({ text: plan.title || '', plan, appState: freshState });
            appendBrainReport({
              input: brainInput,
              route: 'write_proposal',
              autoFixes: [...(brainInput.autoFixes || []), ...(verifiedPlan.autoFixes || [])],
              verification: verifiedPlan
            });
          }
          if (aiState.convoActive) {
            speakPersian(draft.previewSummaryFa || `پیش‌نمایش فاکتور ${AbanData.formatNumber(plan.totalAmount)} تومانی آماده شد. لطفاً تأیید کنید.`, resumeConversationAfterReply);
          } else {
            setOrbState('idle');
          }
          return;
        }

        // If customer was matched but items are still missing, remember customer for the very next message!
        if (draft.customer && draft.missingFields.includes('items')) {
          aiState.pendingInvoiceDraft = {
            customer: draft.customer,
            intent: draft.intent || 'invoice',
            updatedAt: Date.now()
          };
        }

        // Ask ONLY the single crisp missing question
        if (draft.nextQuestionFa && (draft.customer || draft.items.length > 0 || draft.missingFields.some((f) => f.startsWith('customer_not_found:')))) {
          appendBotStatusBubble(draft.nextQuestionFa, false);
          pushRecentHistory('assistant', draft.nextQuestionFa);
          if (aiState.convoActive) {
            speakPersian(draft.nextQuestionFa, resumeConversationAfterReply);
          } else {
            setOrbState('idle');
          }
          return;
        }
      } catch (mwErr) {
        loader.remove();
      } finally {
        aiState.isBusy = false;
        if (orbState === 'thinking' && !aiState.isRecording) {
          setOrbState('idle');
        }
      }
    }

    if (!ensureGroqKeyPresent()) return;

    aiState.isBusy = true;
    if (!userBubbleRendered) appendUserBubble(text, fromVoice);
    setOrbState('thinking');
    const loader = appendLoadingBubble('در حال تحلیل هوشمند دستور و محاسبه دقیق...');

    try {
      const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], items: [], transactions: [] };
      const normalizedText = normalizePersianColloquial(text);
      pushRecentHistory('user', text);
      syncLiveContext(`[پیام تایپ‌شده جدید کاربر در چت]: ${text}`);
      const liveSnapshot = (typeof window.AbanContext !== 'undefined')
        ? window.AbanContext.getLiveSnapshot(appState, getContextExtras())
        : null;
      const parsed = await AbanAPI.parseAccountingIntent(normalizedText, {
        customers: appState.customers,
        items: appState.items,
        liveSnapshot
      });

      loader.remove();

      const plan = await buildDeterministicPlan(parsed, appState);
      let startedSpeaking = false;
      if (plan.error) {
        appendBotStatusBubble(plan.error, true);
        setOrbState('error');
        if (aiState.convoActive) {
          startedSpeaking = true;
          speakPersian(plan.error, resumeConversationAfterReply);
        }
      } else {
        renderPlanCard(plan, appState, text);
        let verifiedPlan = null;
        if (typeof AbanBrain !== 'undefined') {
          verifiedPlan = AbanBrain.verifyOutput({
            text: plan.title || '',
            plan,
            appState
          });
          appendBrainReport({
            input: brainInput,
            route: brainRoute.route || 'llm_query',
            autoFixes: [...(brainInput.autoFixes || []), ...(verifiedPlan.autoFixes || [])],
            verification: verifiedPlan
          });
          if (verifiedPlan.status === 'warn' && verifiedPlan.warnings.length > 0) {
            appendBotStatusBubble('⚠️ بررسی مغز مرکزی: ' + verifiedPlan.warnings.join(' | '), true);
          }
        }
        if (aiState.convoActive) {
          const spokenSummary =
            plan.intent === 'invoice'
              ? `پیش‌نمایش فاکتور ${AbanData.formatNumber(plan.totalAmount)} تومانی آماده شد. لطفاً روی صفحه تأیید کنید.`
              : plan.intent === 'payment'
                ? `پیش‌نمایش واریزی ${AbanData.formatNumber(plan.amount)} تومانی آماده شد. لطفاً تأیید کنید.`
                : plan.intent === 'query'
                  ? (plan.title || 'پاسخ استعلام آماده است.')
                  : 'مورد بررسی و روی صفحه نمایش داده شد.';
          if (!['audit_ledger', 'daily_briefing', 'customer_ledger', 'add_reminder'].includes(plan.intent)) {
            startedSpeaking = true;
            speakPersian(spokenSummary, resumeConversationAfterReply);
          } else {
            startedSpeaking = true; // card calls speakPersian internally
          }
        } else {
          setOrbState('idle');
        }
      }
      if (!startedSpeaking && orbState === 'thinking') {
        setOrbState('idle');
      }
    } catch (err) {
      loader.remove();
      setOrbState('error');
      if (err && err.message === 'GROQ_KEY_MISSING') {
        ensureGroqKeyPresent();
        if (aiState.convoActive) setConversationMode(false);
      } else {
        appendBotStatusBubble(err.message || 'خطا در پردازش دستور. لطفاً مجدداً تلاش کنید.', true);
        if (aiState.convoActive && aiState.isOpen) {
          aiState.convoConsecutiveErrors += 1;
          if (aiState.convoConsecutiveErrors < 3) {
            resumeConversationAfterReply(1400);
          } else {
            appendBotStatusBubble('به دلیل چند خطای پیاپی، حالت مکالمه متوقف شد.', true);
            setConversationMode(false);
          }
        }
      }
    } finally {
      aiState.isBusy = false;
      if (orbState === 'thinking' && !aiState.isRecording) {
        setOrbState('idle');
      }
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
    cleanupVadResources();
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
    stopSpeaking();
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
      setOrbState('listening');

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
        setOrbState('thinking');

        try {
          const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], items: [] };
          const transcript = await AbanAPI.transcribeAudioWithGroq(audioBlob, `voice.${ext}`, {
            customers: appState.customers || [],
            items: appState.items || []
          });
          loader.remove();
          aiState.isBusy = false;
          const cleanTranscript = String(transcript || '').trim();
          if (!cleanTranscript) {
            aiState.convoConsecutiveErrors += 1;
            setOrbState('idle');
            if (aiState.convoActive && aiState.isOpen && aiState.convoConsecutiveErrors < 3) {
              appendBotStatusBubble('صدای واضحی دریافت نشد؛ دوباره گوش می‌دهم...', false);
              resumeConversationAfterReply(1100);
            } else if (aiState.convoActive && aiState.convoConsecutiveErrors >= 3) {
              appendBotStatusBubble('چند بار پیاپی صدای واضحی دریافت نشد؛ حالت مکالمه متوقف شد.', true);
              setConversationMode(false);
            } else {
              appendBotStatusBubble('صدای واضحی دریافت نشد. لطفاً دوباره امتحان کنید.', true);
            }
            return;
          }
          aiState.convoConsecutiveErrors = 0;
          await handleUserCommand(cleanTranscript, { fromVoice: true });
        } catch (err) {
          loader.remove();
          aiState.isBusy = false;
          setOrbState('error');
          appendBotStatusBubble(err.message || 'خطا در تبدیل صوت به متن.', true);
          if (aiState.convoActive && aiState.isOpen) {
            if (err && (err.message === 'GROQ_KEY_MISSING' || String(err.message || '').includes('401'))) {
              setConversationMode(false);
            } else {
              aiState.convoConsecutiveErrors += 1;
              if (aiState.convoConsecutiveErrors < 3) {
                resumeConversationAfterReply(1400);
              } else {
                appendBotStatusBubble('به دلیل چند خطای پیاپی، حالت مکالمه متوقف شد.', true);
                setConversationMode(false);
              }
            }
          }
        }
      };

      recorder.start(1000);
      if (aiState.convoActive) {
        attachConversationVad(stream);
      }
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


  function updateLiveButtonUI(active) {
    const btn = $('ai-live-toggle-btn');
    if (!btn) return;
    btn.classList.toggle('ai-live-active', Boolean(active));
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.textContent = active ? '🟢 زنده فعال (توقف)' : '⚡ زنده (Jarvis)';
  }


  function pushRecentHistory(role, text) {
    const clean = String(text || '').trim().slice(0, 300);
    if (!clean) return;
    aiState.recentHistory.push({ role, text: clean, at: Date.now() });
    if (aiState.recentHistory.length > 8) {
      aiState.recentHistory = aiState.recentHistory.slice(-8);
    }
  }

  function getContextExtras() {
    const activeAction = aiState.lastPendingActionId
      ? aiState.pendingActions.get(aiState.lastPendingActionId)
      : null;
    return {
      activeTab: (typeof window.AbanContext !== 'undefined' && window.AbanContext.getActiveTabName)
        ? window.AbanContext.getActiveTabName()
        : 'dashboard',
      lastUploadedFile: aiState.lastFileContext || null,
      activePendingAction: activeAction ? { ...activeAction, actionId: aiState.lastPendingActionId } : null,
      recentHistory: aiState.recentHistory.slice(-8)
    };
  }

  function syncLiveContext(note) {
    if (typeof window.AbanGeminiLive === 'undefined' || !window.AbanGeminiLive.isActive()) return;
    if (typeof window.AbanGeminiLive.pushContextUpdate !== 'function') return;
    const msg = note || (
      typeof window.AbanContext !== 'undefined'
        ? window.AbanContext.formatSnapshotForPrompt(window.AbanContext.getLiveSnapshot(undefined, getContextExtras()))
        : ''
    );
    if (msg) window.AbanGeminiLive.pushContextUpdate(msg);
  }

  async function toggleGeminiLiveMode() {
    if (typeof window.AbanGeminiLive === 'undefined') {
      appendBotStatusBubble('ماژول حالت زنده در دسترس نیست.', true);
      return;
    }
    if (window.AbanGeminiLive.isActive()) {
      window.AbanGeminiLive.stopLiveSession('');
      updateLiveButtonUI(false);
      setOrbState('idle');
      return;
    }
    // Stop standard recording / conversation / TTS before starting live mode
    if (aiState.convoActive) setConversationMode(false);
    if (aiState.isRecording) stopVoiceRecording(true);
    stopSpeaking();

    updateLiveButtonUI(true);
    setOrbState('thinking', 'در حال اتصال به Gemini Live...');
    const res = await window.AbanGeminiLive.startLiveSession({
      onStateChange: (nextState, customLabel) => {
        if (nextState === 'idle') {
          updateLiveButtonUI(false);
        }
        setOrbState(nextState, customLabel || undefined);
      },
      onMicEnergy: (level) => {
        orbAudioLevel = Math.max(0, Math.min(1, Number(level) || 0));
      },
      onFallback: (reason) => {
        updateLiveButtonUI(false);
        setOrbState('idle');
        if (reason) appendBotStatusBubble(reason, true);
        if (aiState.isOpen && typeof setConversationMode === 'function') {
          setConversationMode(true);
        }
      },
      onProposeAction: (proposal) => stagePendingAction(proposal, 'jarvis-live'),
      onConfirmAction: (actionId) => confirmLatestPendingAction(actionId),
      onCancelAction: (actionId) => cancelLatestPendingAction(actionId),
      refreshFromSheet: () => (window.AbanApp && window.AbanApp.reloadFromBackend ? window.AbanApp.reloadFromBackend(false) : Promise.resolve()),
      getContextExtras,
      getAppState: () => (window.AbanApp && window.AbanApp.getState ? window.AbanApp.getState() : { customers: [], items: [], transactions: [] })
    });
    if (!res || !res.ok) {
      updateLiveButtonUI(false);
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
      if (typeof window.AbanGeminiLive !== 'undefined' && window.AbanGeminiLive.isActive()) {
        window.AbanGeminiLive.stopLiveSession('');
        updateLiveButtonUI(false);
      }
      if (aiState.convoActive) {
        setConversationMode(false);
      } else {
        stopSpeaking();
      }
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
    aiState.pendingInvoiceDraft = null;
    body.innerHTML = `
      <div class="ai-msg ai-msg-bot">
        <div class="ai-bubble-bot">
          <strong id="ai-greeting-title">سلام! ${escapeHtml(getDisplayName())} در خدمت شماست.</strong>
          <div style="margin-top:6px; font-size:0.81rem; color:var(--text-secondary); line-height:1.7;">
            می‌توانید با دکمه میکروفون صحبت کنید یا بنویسید؛ مثلاً:<br/>
            • «یه فاکتور بزن واسه آقای عابدانی ۵ تا کلکتور ۲ تا بالاتنه یه درپوش»<br/>
            • «واریزی ۱۵ میلیون تومان از مهر اتصال با شماره پیگیری ۵۵۴۰»<br/>
            • «قیمت کلکتور و بالاتنه چنده؟»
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

    applyAssistantBranding();
    setTtsEnabled(isTtsEnabled());
    updateRemindersBanner();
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
          const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], items: [], transactions: [] };
          if (chip.mode === 'local') {
            if (chip.action === 'daily_briefing') renderDailyBriefingCard(appState);
            else if (chip.action === 'audit_ledger') renderAuditCard(appState);
            else if (chip.action === 'list_reminders') renderRemindersCard();
          } else if (chip.mode === 'send') {
            handleUserCommand(chip.text, { fromVoice: false });
          } else {
            input.value = chip.text;
            input.focus();
          }
        });
      });
    }

    $('ai-live-toggle-btn')?.addEventListener('click', () => { toggleGeminiLiveMode(); });
    $('ai-convo-toggle-btn')?.addEventListener('click', () => setConversationMode(!aiState.convoActive));
    $('ai-tts-toggle-btn')?.addEventListener('click', () => setTtsEnabled(!isTtsEnabled()));
    $('ai-tts-stop-btn')?.addEventListener('click', stopSpeaking);
    $('ai-open-reminders-btn')?.addEventListener('click', renderRemindersCard);
    $('ai-toggle-gemini-key-vis')?.addEventListener('click', () => {
      const inp = $('ai-gemini-key-input');
      if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    $('ai-clear-gemini-key-btn')?.addEventListener('click', () => {
      AbanAPI.clearGeminiApiKey();
      const inp = $('ai-gemini-key-input');
      if (inp) inp.value = '';
      setGroqStatus('کلید Google Gemini از مرورگر پاک شد.', 'info');
    });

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
      const nameInp = $('ai-custom-name-input');
      const provSel = $('ai-provider-select');
      const inp = $('ai-groq-key-input');
      const sel = $('ai-groq-model-select');
      const customInp = $('ai-groq-model-custom');
      const gemKeyInp = $('ai-gemini-key-input');
      const gemModelSel = $('ai-gemini-model-select');

      const savedName = AbanAPI.saveAssistantName(nameInp?.value || '');
      AbanAPI.saveAiProvider(provSel?.value || 'groq');
      applyAssistantBranding();

      const trimmedGroqKey = String(inp?.value || '').trim();
      const trimmedGemKey = String(gemKeyInp?.value || '').trim();
      if (trimmedGroqKey) AbanAPI.saveGroqApiKey(trimmedGroqKey);
      if (trimmedGemKey) {
        AbanAPI.saveGeminiApiKey(trimmedGemKey);
        ttsWarnedNoPersianVoice = false;
        ttsCloudFallbackNoticed = false;
      }
      AbanAPI.saveGeminiModel(gemModelSel?.value || 'gemini-3.8-flash');
      if (typeof AbanAPI.setGeminiTtsEnabled === 'function') AbanAPI.setGeminiTtsEnabled(Boolean($('ai-gemini-tts-toggle')?.checked));

      const chosenModel = String(customInp?.value || sel?.value || '').trim() || 'openai/gpt-oss-120b';
      const savedModel = AbanAPI.saveGroqChatModel(chosenModel);
      if (customInp) customInp.value = savedModel;
      if (sel && !Array.from(sel.options).some((o) => o.value === savedModel)) {
        populateGroqModelSelect([savedModel, ...Array.from(sel.options).map((o) => o.value)], savedModel);
      } else if (sel) {
        sel.value = savedModel;
      }

      setGroqStatus(`تنظیمات «${savedName}» با موفقیت ذخیره شد ✅`, 'ok');
      window.AbanApp?.showToast(`تنظیمات ${savedName} ذخیره شد`, 'success');
    });

    if ($('ai-gemini-tts-toggle') && typeof AbanAPI.isGeminiTtsEnabled === 'function') {
      $('ai-gemini-tts-toggle').checked = AbanAPI.isGeminiTtsEnabled();
      $('ai-gemini-tts-toggle').addEventListener('change', (ev) => {
        AbanAPI.setGeminiTtsEnabled(Boolean(ev.target.checked));
      });
    }

    $('ai-test-tts-btn')?.addEventListener('click', () => {
      const unsavedGemKey = String($('ai-gemini-key-input')?.value || '').trim();
      if (unsavedGemKey && typeof AbanAPI.saveGeminiApiKey === 'function') {
        AbanAPI.saveGeminiApiKey(unsavedGemKey);
      }
      const geminiKey = AbanAPI.getGeminiApiKey ? AbanAPI.getGeminiApiKey() : '';
      const cloudOn = $('ai-gemini-tts-toggle') ? Boolean($('ai-gemini-tts-toggle').checked) : true;
      if (typeof AbanAPI.setGeminiTtsEnabled === 'function') AbanAPI.setGeminiTtsEnabled(cloudOn);
      setTtsEnabled(true);
      ttsWarnedNoPersianVoice = false;
      ttsCloudFallbackNoticed = false;
      setGroqStatus(
        geminiKey && cloudOn
          ? 'در حال پخش صدای آزمایشی از جمینای...'
          : 'در حال تست صدای مرورگر (برای صدای طبیعی ابری، کلید Gemini API را وارد کنید)...',
        'ok'
      );
      speakPersian('سلام! صدای فارسی دستیار ابان آماده است.');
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

    function bindOrbInteractions() {
    $('ai-orb-btn')?.addEventListener('click', () => {
      if (typeof window.AbanGeminiLive !== 'undefined' && window.AbanGeminiLive.isActive()) {
        window.AbanGeminiLive.stopLiveSession('');
        updateLiveButtonUI(false);
        setOrbState('idle');
        return;
      }
      if (aiState.convoActive) {
        setConversationMode(false);
        return;
      }
      if (currentCloudAudio || (window.speechSynthesis && window.speechSynthesis.speaking)) {
        stopSpeaking();
        return;
      }
      if (aiState.isRecording) {
        stopVoiceRecording(false);
        return;
      }
      setConversationMode(true);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopOrbLoop();
      } else if (aiState.isOpen) {
        startOrbLoop();
      }
    });
  }


  // =========================================================================
  // v14.0 — UNIFIED SMART FILE HUB & PRE-WRITE CONFIRMATION CARDS
  // =========================================================================
  function parseCsvStatement(rawText) {
    const clean = String(rawText || '').replace(/^\uFEFF/, '').trim();
    if (!clean) return [];
    const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) return [];
    const delim = lines[0].includes('\t') ? '\t' : ',';

    const splitRow = (line) => {
      const cells = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') { cur += '"'; i += 1; }
          else inQuotes = !inQuotes;
        } else if (ch === delim && !inQuotes) {
          cells.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      cells.push(cur.trim());
      return cells;
    };

    const headers = splitRow(lines[0]).map((h) => normalizeFa(h));
    const idxOf = (keys) => headers.findIndex((h) => keys.some((k) => h.includes(k)));
    const iDate = idxOf(['تاریخ', 'date']);
    const iName = idxOf(['مشتری', 'نام', 'طرف حساب', 'واریزکننده', 'name', 'counterparty']);
    const iAmt = idxOf(['مبلغ', 'amount', 'قیمت']);
    const iDesc = idxOf(['شرح', 'توضیح', 'description', 'note']);
    const iTrack = idxOf(['پیگیری', 'tracking', 'ref']);
    const iType = idxOf(['نوع', 'type']);

    const rows = [];
    const startIdx = (iAmt >= 0 || iName >= 0 || iDate >= 0) ? 1 : 0;
    for (let r = startIdx; r < lines.length; r += 1) {
      const cols = splitRow(lines[r]);
      if (cols.every((c) => !c)) continue;
      const amtRaw = iAmt >= 0 ? cols[iAmt] : (cols[2] || cols[1] || '0');
      const amount = Math.abs(AbanData.parseAmount(amtRaw));
      const counterparty = iName >= 0 ? cols[iName] : (cols[1] || cols[0] || 'نامشخص');
      const date = iDate >= 0 ? AbanData.toEnglishDigits(cols[iDate]) : AbanData.getTodayJalali();
      const trackingId = iTrack >= 0 ? AbanData.toEnglishDigits(cols[iTrack]) : '';
      const description = iDesc >= 0 ? cols[iDesc] : '';
      const typeStr = iType >= 0 ? normalizeFa(cols[iType]) : '';
      const type = (typeStr.includes('فاکتور') || typeStr.includes('بدهکار') || typeStr.includes('debit')) ? 'debit' : 'credit';
      rows.push({ date, counterparty, amount, trackingId, description, type });
    }
    return rows;
  }

  function buildFileReviewSummary(fileName, docType, rows = [], existingTransactions = [], customers = []) {
    const flags = [];
    const existingKeys = new Set(
      (existingTransactions || []).map((t) => `${normalizeFa(t['نام مشتری'] || '')}|${AbanData.parseAmount(t['مبلغ (تومان)'])}|${AbanData.toEnglishDigits(t['تاریخ'] || '')}`)
    );
    let totalAmount = 0;
    let duplicateCount = 0;
    const enriched = rows.map((r) => {
      const amt = Math.max(0, AbanData.parseAmount(r.amount));
      totalAmount += amt;
      const matchCust = customers.find((c) => normalizeFa(c['نام مشتری'] || '').includes(normalizeFa(r.counterparty || '')) && normalizeFa(r.counterparty || '').length >= 2);
      const dupKey = `${normalizeFa(matchCust ? matchCust['نام مشتری'] : (r.counterparty || ''))}|${amt}|${AbanData.toEnglishDigits(r.date || '')}`;
      const isDuplicate = amt > 0 && existingKeys.has(dupKey);
      if (isDuplicate) duplicateCount += 1;
      if (amt === 0) flags.push(`مبلغ صفر در ردیف «${r.counterparty || '—'}»`);
      if (!matchCust && r.counterparty && r.counterparty !== 'نامشخص') flags.push(`مشتری ناشناس: «${r.counterparty}»`);
      return { ...r, amount: amt, matchedCustomer: matchCust ? matchCust['نام مشتری'] : '', isDuplicate };
    });
    if (duplicateCount > 0) flags.unshift(`${duplicateCount} ردیف مشابه/تکراری شناسایی شد`);
    return {
      fileName: String(fileName || 'file'),
      docType: String(docType || 'statement'),
      rowCount: enriched.length,
      totalAmount,
      duplicateCount,
      flags: flags.slice(0, 8),
      rows: enriched
    };
  }

  function stagePendingAction(proposal, source = 'chat') {
    const actionId = `act-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    aiState.pendingActions.set(actionId, proposal);
    aiState.lastPendingActionId = actionId;

    const body = $('ai-chat-messages');
    if (body) {
      let badgeText = 'تایید عملیات حساس';
      let diffHtml = '';
      if (proposal.intent === 'settle_debt') {
        badgeText = '🧹 تسویه کامل بدهی (صفر کردن)';
        diffHtml = `<div class="ai-kv-row"><span>مشتری:</span><strong>${escapeHtml(proposal.customerName)}</strong></div>
          <div class="ai-diff-row"><span>مانده قبلی: <strong>${AbanData.formatToman(proposal.prevBalance)}</strong></span><span>←</span><strong style="color:#6ee7b7;">۰ تومان</strong></div>`;
      } else if (proposal.intent === 'payment') {
        badgeText = '💵 ثبت واریزی جدید';
        diffHtml = `<div class="ai-kv-row"><span>مشتری:</span><strong>${escapeHtml(proposal.customerName)}</strong></div>
          <div class="ai-kv-row"><span>مبلغ واریزی:</span><strong>${AbanData.formatToman(proposal.amount)}</strong></div>
          <div class="ai-diff-row"><span>${AbanData.formatToman(proposal.prevBalance)}</span><span>←</span><strong>${AbanData.formatToman(proposal.newBalance)}</strong></div>`;
      } else if (proposal.intent === 'update_price') {
        badgeText = '🏷️ تغییر قیمت نرخ‌نامه';
        diffHtml = `<div class="ai-kv-row"><span>کالا:</span><strong>${escapeHtml(proposal.item?.['نام کالا / خدمات'] || '—')}</strong></div>
          <div class="ai-diff-row"><span>${AbanData.formatToman(proposal.oldPrice)}</span><span>←</span><strong>${AbanData.formatToman(proposal.newPrice)}</strong></div>`;
      } else if (proposal.intent === 'add_customer') {
        badgeText = '👤 افزودن مشتری جدید';
        diffHtml = `<div class="ai-kv-row"><span>نام:</span><strong>${escapeHtml(proposal.name)}</strong></div>
          <div class="ai-kv-row"><span>بدهی اولیه:</span><strong>${AbanData.formatToman(proposal.initialBalance)}</strong></div>`;
      } else if (proposal.intent === 'delete_transaction') {
        badgeText = '🗑️ حذف تراکنش';
        diffHtml = `<div class="ai-kv-row"><span>ردیف:</span><strong>#${proposal.txIndex} — ${escapeHtml(proposal.transaction?.['نام مشتری'] || '—')}</strong></div>
          <div class="ai-kv-row"><span>مبلغ:</span><strong style="color:#fda4af;">${AbanData.formatToman(AbanData.parseAmount(proposal.transaction?.['مبلغ (تومان)']))}</strong></div>`;
      } else if (proposal.intent === 'invoice') {
        badgeText = 'صدور فاکتور فروش';
        const livePdfHtml = (typeof AbanPdfTools !== 'undefined' && typeof AbanPdfTools.buildInvoicePrintHtml === 'function')
          ? `<div class="ai-pdf-preview-frame" style="margin-top:8px;border:1px solid var(--border-strong, #3d4754);border-radius:8px;overflow:auto;max-height:340px;background:#ffffff;">${AbanPdfTools.buildInvoicePrintHtml({
              invoiceNo: proposal.invoiceNumber,
              date: proposal.date,
              customerName: proposal.customerName,
              isProforma: false,
              lines: proposal.lines || [],
              totalAmount: proposal.totalAmount,
              previousBalance: proposal.prevBalance,
              newBalance: proposal.newBalance,
              note: proposal.note || ''
            })}</div>`
          : '';
        diffHtml = `<div class="ai-kv-row"><span>مشتری:</span><strong>${escapeHtml(proposal.customerName)}</strong></div>
          <div class="ai-kv-row"><span>مبلغ کل:</span><strong>${AbanData.formatToman(proposal.totalAmount)}</strong></div>
          <div class="ai-diff-row"><span>${AbanData.formatToman(proposal.prevBalance)}</span><span>←</span><strong>${AbanData.formatToman(proposal.newBalance)}</strong></div>
          ${livePdfHtml}`;
      }

      const card = document.createElement('div');
      card.className = 'ai-msg ai-msg-bot';
      card.innerHTML = `
        <div class="ai-confirm-card">
          <div class="ai-card-head">
            <span class="badge badge-brass">${badgeText}</span>
            <span style="font-size:0.72rem; opacity:0.8;">${source === 'jarvis-live' ? 'Jarvis Live' : 'عمو حسابدار'}</span>
          </div>
          <div class="ai-card-body">
            ${diffHtml}
            <div style="font-size:0.75rem; color:var(--emerald);">✔ بررسی اولیه انجام شد — تا تایید نکنید هیچ تغییری ذخیره نمی‌شود.</div>
          </div>
          <div class="ai-card-actions" id="ai-actions-${actionId}">
            <button type="button" class="btn btn-emerald btn-sm" data-confirm-act="${actionId}">✅ تایید و ذخیره در دیتابیس</button>
            <button type="button" class="btn btn-danger-ghost btn-sm" data-cancel-act="${actionId}">✖️ لغو</button>
          </div>
        </div>
      `;
      card.querySelector('[data-confirm-act]')?.addEventListener('click', (e) => executeConfirmedAction(actionId, e.currentTarget));
      card.querySelector('[data-cancel-act]')?.addEventListener('click', () => cancelLatestPendingAction(actionId));
      body.appendChild(card);
      scrollChatToBottom();
    }
    return { actionId, proposal };
  }

  function confirmLatestPendingAction(actionId) {
    const id = actionId || aiState.lastPendingActionId;
    if (!id || !aiState.pendingActions.has(id)) {
      return { ok: false, error: 'هیچ عملیاتی در انتظار تایید نیست.' };
    }
    executeConfirmedAction(id, null);
    return { ok: true, status: 'executing', action_id: id };
  }

  function cancelLatestPendingAction(actionId) {
    const id = actionId || aiState.lastPendingActionId;
    if (!id || !aiState.pendingActions.has(id)) {
      return { ok: false, error: 'هیچ عملیاتی برای لغو یافت نشد.' };
    }
    aiState.pendingActions.delete(id);
    if (aiState.lastPendingActionId === id) aiState.lastPendingActionId = null;
    const bar = $(`ai-actions-${id}`);
    if (bar) bar.innerHTML = '<span class="badge badge-amber">✖️ عملیات توسط کاربر لغو شد</span>';
    return { ok: true, status: 'cancelled', action_id: id };
  }

  function renderFileReviewCard(summary) {
    summary.pendingFileImport = Boolean(summary.rows && summary.rows.length > 0);
    aiState.lastFileContext = summary;
    pushRecentHistory('assistant', `فایل «${summary.fileName}» (${summary.rowCount} ردیف، جمع ${Number(summary.totalAmount || 0).toLocaleString('fa-IR')} تومان) بررسی شد.`);
    syncLiveContext(`[فایل جدید در چت آپلود و بررسی شد]: نام=«${summary.fileName}»، تعداد ردیف=${summary.rowCount}، جمع=${summary.totalAmount}، ردیف‌ها=${JSON.stringify((summary.rows || []).slice(0, 15))}`);
    const body = $('ai-chat-messages');
    if (!body) return;
    const card = document.createElement('div');
    card.className = 'ai-msg ai-msg-bot';
    const flagsHtml = summary.flags.length
      ? summary.flags.map((f) => `<div class="ai-audit-flag">⚠️ ${escapeHtml(f)}</div>`).join('')
      : '<div style="font-size:0.78rem; color:var(--emerald);">✔ مغایرتی در بررسی اولیه پیدا نشد.</div>';
    const rowsHtml = summary.rows.slice(0, 6).map((r, i) => `
      <label class="blubank-entry-row" style="display:flex;align-items:center;gap:8px;font-size:0.8rem;">
        <input type="checkbox" data-frow="${i}" ${r.isDuplicate ? '' : 'checked'} />
        <span style="flex:1;"><strong>${escapeHtml(r.matchedCustomer || r.counterparty)}</strong> — ${AbanData.formatToman(r.amount)} (${escapeHtml(r.date)})${r.isDuplicate ? ' <span style="color:#fcd34d;">[تکراری]</span>' : ''}</span>
      </label>`).join('');
    card.innerHTML = `
      <div class="ai-file-card">
        <div class="ai-card-head">
          <span class="badge badge-cyan">📎 بررسی فایل: ${escapeHtml(summary.fileName)}</span>
          <strong>${AbanData.toPersianDigits(summary.rowCount)} ردیف</strong>
        </div>
        <div class="ai-card-body">
          <div class="ai-kv-row"><span>نوع سند:</span><strong>${escapeHtml(summary.docType)}</strong></div>
          <div class="ai-kv-row"><span>جمع کل مبالغ:</span><strong>${AbanData.formatToman(summary.totalAmount)}</strong></div>
          ${flagsHtml}
          ${rowsHtml}
        </div>
        ${summary.rows.length ? `<div class="ai-card-actions">
          <button type="button" class="btn btn-emerald btn-sm" data-import-file="1">✅ تایید و ثبت در سایت و گوگل‌شیت</button>
        </div>` : ''}
      </div>
    `;
    card.querySelector('[data-import-file]')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], transactions: [] };
      const checked = [...card.querySelectorAll('input[data-frow]:checked')];
      let saved = 0;
      for (const chk of checked) {
        const r = summary.rows[Number(chk.getAttribute('data-frow'))];
        if (!r || !r.amount) continue;
        const cust = (appState.customers || []).find((c) => c['نام مشتری'] === (r.matchedCustomer || r.counterparty));
        if (!cust) continue;
        try {
          const res = await AbanAPI.recordTransaction({
            customerCode: cust['کد مشتری'],
            type: r.type === 'debit' ? 'فاکتور فروش' : 'دریافت وجه',
            amount: r.amount,
            description: `وارد شده از ${summary.fileName}${r.trackingId ? ' | پیگیری: ' + r.trackingId : ''}`,
            date: r.date || AbanData.getTodayJalali()
          }, appState);
          cust['مانده بدهی فعلی (تومان)'] = res.newBalance;
          res.transaction._rowIndex = appState.transactions.length;
          appState.transactions.push(res.transaction);
          saved += 1;
        } catch (err) {}
      }
      if (window.AbanApp) window.AbanApp.syncAfterExternalWrite({});
      btn.textContent = `✅ ${AbanData.toPersianDigits(saved)} ردیف ثبت شد`;
    });
    body.appendChild(card);
    scrollChatToBottom();
  }

  async function processUploadedChatFile(file) {
    if (!file) return;
    const appState = window.AbanApp ? window.AbanApp.getState() : { customers: [], transactions: [] };
    const name = file.name || 'file';
    const ext = (name.split('.').pop() || '').toLowerCase();
    const loader = appendLoadingBubble(`📎 در حال بررسی «${name}»...`);
    try {
      let docType = 'سند';
      let rows = [];
      if (ext === 'csv' || ext === 'tsv') {
        docType = 'صورت‌حساب CSV';
        const txt = await file.text();
        rows = parseCsvStatement(txt);
      } else if (ext === 'xlsx' || ext === 'xls') {
        docType = 'فایل Excel';
        if (typeof window.XLSX === 'undefined') {
          throw new Error('برای خواندن فایل Excel، لطفاً فایل را به صورت CSV ذخیره و پیوست کنید.');
        }
        const buf = await file.arrayBuffer();
        const wb = window.XLSX.read(buf, { type: 'array' });
        const csv = window.XLSX.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]]);
        rows = parseCsvStatement(csv);
      } else if (ext === 'pdf' || /pdf/i.test(file.type || '')) {
        docType = 'صورت‌حساب PDF';
        if (typeof AbanPdfTools !== 'undefined') {
          const rawText = await AbanPdfTools.extractTextFromPdfFile(file);
          if (rawText && rawText.length > 20) rows = AbanPdfTools.parseBluBankText(rawText);
          if (!rows.length) {
            const buf = await file.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let bin = '';
            for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
            rows = await AbanPdfTools.extractBluBankWithGemini(btoa(bin), 'application/pdf');
          }
        }
      } else if (/^image\//i.test(file.type || '') || ['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
        docType = 'تصویر فیش / چک';
        if (typeof AbanPdfTools !== 'undefined') {
          const dataUrl = await AbanPdfTools.compressImageDataUrl(file, 900, 0.65);
          const scan = await AbanPdfTools.scanReceiptOrCheckWithGemini(dataUrl.split(',')[1] || '', 'image/jpeg');
          rows = [{
            date: scan.date || AbanData.getTodayJalali(),
            counterparty: scan.sender || scan.bankName || 'فیش بانکی',
            amount: scan.amount || 0,
            trackingId: scan.trackingId || '',
            description: scan.docType === 'check' ? `چک صیادی ${scan.dueDate || ''}` : 'فیش واریزی',
            type: 'credit'
          }];
        }
      } else {
        throw new Error('فرمت فایل پشتیبانی نمی‌شود. لطفاً PDF، CSV، Excel یا عکس بفرستید.');
      }
      loader.remove();
      const summary = buildFileReviewSummary(name, docType, rows, appState.transactions || [], appState.customers || []);
      renderFileReviewCard(summary);
    } catch (err) {
      loader.remove();
      appendBotStatusBubble(err.message || 'خطا در بررسی فایل پیوست.', true);
    }
  }

  function bindV14FileHub() {
    const attachBtn = $('ai-attach-btn');
    const fileInput = $('ai-file-input');
    const panel = $('ai-assistant-panel');
    const overlay = $('ai-drop-overlay');
    attachBtn?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async (ev) => {
      const f = ev.target.files && ev.target.files[0];
      if (f) await processUploadedChatFile(f);
      ev.target.value = '';
    });
    if (panel && overlay) {
      panel.addEventListener('dragover', (e) => { e.preventDefault(); overlay.classList.remove('hidden'); });
      panel.addEventListener('dragleave', (e) => { if (e.target === overlay || e.target === panel) overlay.classList.add('hidden'); });
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-view');
        if (nextTab) syncLiveContext(`[تغییر تب در سایت]: کاربر به تب «${nextTab}» رفت.`);
      });
    });
      panel.addEventListener('drop', async (e) => {
        e.preventDefault();
        overlay.classList.add('hidden');
        const f = e.dataTransfer?.files?.[0];
        if (f) await processUploadedChatFile(f);
      });
    }
  }

  window.AbanAI = {
    matchInstantCommand,
    handleUserCommand,
    setConversationMode,
    setTtsEnabled,
    getOrbState,
    setOrbState,
    startOrbLoop,
    stopOrbLoop,
    parseCsvStatement,
    buildFileReviewSummary,
    stagePendingAction,
    confirmLatestPendingAction,
    cancelLatestPendingAction,
    getLastFileContext: () => aiState.lastFileContext,
    getContextExtras,
    syncLiveContext,
    getStatus: () => ({
      isBusy: aiState.isBusy,
      isRecording: aiState.isRecording,
      convoActive: aiState.convoActive,
      convoConsecutiveErrors: aiState.convoConsecutiveErrors,
      orbState
    })
  };


  function bindV11PdfSuite() {
    // 1. Vector PDF Invoice export button
    $('btn-export-vector-pdf')?.addEventListener('click', () => {
      if (typeof AbanPdfTools === 'undefined') return;
      const appState = window.AbanApp && window.AbanApp.getState ? window.AbanApp.getState() : {};
      const inv = {
        invoiceNo: $('invoice-number-display')?.textContent?.trim() || `INV-${Date.now().toString().slice(-4)}`,
        date: (typeof AbanData !== 'undefined' && AbanData.getTodayJalali) ? AbanData.getTodayJalali() : '',
        customerName: $('invoice-customer-search')?.value?.trim() || 'مشتری محترم',
        isProforma: $('mode-btn-proforma')?.classList.contains('active-proforma') || false,
        lines: appState.draftInvoiceLines || [],
        totalAmount: 0,
        previousBalance: 0,
        note: $('invoice-note-input')?.value?.trim() || ''
      };
      inv.totalAmount = inv.lines.reduce((s, l) => s + Number(l.lineTotal || 0), 0);
      AbanPdfTools.exportInvoicePdf(inv);
    });

    // 2. Payment Attachment + AI Receipt / Check Scanner
    $('payment-attachment-input')?.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      const statusEl = $('payment-scan-status');
      if (!file || typeof AbanPdfTools === 'undefined') return;
      if (statusEl) statusEl.textContent = 'در حال اسکن هوشمند فیش / چک...';
      try {
        let base64 = '';
        let mimeType = file.type || 'image/jpeg';
        if (/^image\//i.test(mimeType)) {
          const dataUrl = await AbanPdfTools.compressImageDataUrl(file, 900, 0.65);
          base64 = dataUrl.split(',')[1] || '';
          mimeType = 'image/jpeg';
        } else {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let bin = '';
          for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
          base64 = btoa(bin);
        }
        const scan = await AbanPdfTools.scanReceiptOrCheckWithGemini(base64, mimeType);
        if (scan.amount > 0 && $('payment-amount-input')) {
          $('payment-amount-input').value = String(scan.amount);
        }
        const noteEl = $('payment-note-input');
        const metaNote = AbanPdfTools.buildAttachmentNote(scan);
        if (noteEl && metaNote) {
          noteEl.value = noteEl.value ? `${noteEl.value} | ${metaNote}` : metaNote;
        }
        if (scan.docType === 'check' && scan.dueDate) {
          AbanPdfTools.createCheckMaturityReminder(scan, $('payment-customer-name')?.textContent?.trim() || '');
          if (statusEl) statusEl.textContent = `چک صیادی شناسایی شد (سررسید: ${scan.dueDate}) — یادآوری وصول ثبت شد.`;
        } else if (statusEl) {
          statusEl.textContent = `فیش واریزی اسکن شد: ${Number(scan.amount || 0).toLocaleString('fa-IR')} تومان (لطفاً قبل از ثبت بررسی کنید).`;
        }
      } catch (err) {
        if (statusEl) statusEl.textContent = err.message || 'خطا در اسکن فایل پیوست.';
      }
    });

    // 3. Blu Bank PDF Statement Importer
    $('blubank-pdf-input')?.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file || typeof AbanPdfTools === 'undefined') return;
      const appState = window.AbanApp && window.AbanApp.getState ? window.AbanApp.getState() : { customers: [], transactions: [] };
      const host = document.querySelector('#view-transactions .glass-card');
      try {
        let entries = [];
        const rawText = await AbanPdfTools.extractTextFromPdfFile(file);
        if (rawText && rawText.length > 20) {
          entries = AbanPdfTools.parseBluBankText(rawText);
        }
        if (!entries.length) {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let bin = '';
          for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
          entries = await AbanPdfTools.extractBluBankWithGemini(btoa(bin), 'application/pdf');
        }
        entries = AbanPdfTools.matchBluBankEntriesToCustomers(entries, appState.customers || []);
        entries = AbanPdfTools.detectDuplicateEntries(entries, appState.transactions || []);
        if (host) {
          let oldCard = $('blubank-preview-card');
          if (oldCard) oldCard.remove();
          const card = document.createElement('div');
          card.id = 'blubank-preview-card';
          card.className = 'blubank-preview-card';
          const rows = entries.map((en, idx) => `
            <label class="blubank-entry-row">
              <input type="checkbox" data-idx="${idx}" ${en.isDuplicate ? '' : 'checked'} />
              <span style="flex:1;">
                <strong>${en.matchedCustomer || en.counterparty}</strong> — ${Number(en.amount || 0).toLocaleString('fa-IR')} تومان
                <span style="opacity:0.7;">(${en.date}${en.trackingId ? ' • ' + en.trackingId : ''})</span>
                ${en.isDuplicate ? '<span style="color:#fcd34d;font-weight:700;"> [تکراری]</span>' : ''}
              </span>
            </label>`).join('');
          card.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong>پیش‌نمایش صورت‌حساب بلوبانک (${entries.length} ردیف)</strong>
            <button type="button" class="btn btn-brass btn-sm" id="btn-approve-blubank">تایید و ثبت در گوگل شیت</button>
          </div>${rows || '<div>ردیفی پیدا نشد.</div>'}`;
          host.prepend(card);
          $('btn-approve-blubank')?.addEventListener('click', async () => {
            const checks = [...card.querySelectorAll('input[type="checkbox"]:checked')];
            let saved = 0;
            for (const chk of checks) {
              const en = entries[Number(chk.dataset.idx)];
              if (!en || typeof AbanAPI === 'undefined' || !AbanAPI.recordTransaction) continue;
              await AbanAPI.recordTransaction({
                type: en.type === 'debit' ? 'فاکتور' : 'دریافت وجه',
                customerName: en.matchedCustomer || en.counterparty,
                amount: en.amount,
                date: en.date,
                note: `بلوبانک${en.trackingId ? ` | پیگیری: ${en.trackingId}` : ''} | ${en.description || ''}`
              });
              saved += 1;
            }
            card.innerHTML = `<div style="color:#6ee7b7;font-weight:700;">✅ ${saved} ردیف پس از تایید ثبت و به گوگل شیت ارسال شد.</div>`;
          });
        }
      } catch (err) {
        if (host) {
          const msg = document.createElement('div');
          msg.className = 'blubank-preview-card';
          msg.textContent = err.message || 'خطا در خواندن فایل PDF بلوبانک.';
          host.prepend(msg);
        }
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initAssistantUI();
    bindOrbInteractions();
    bindV11PdfSuite();
    bindV14FileHub();
  });
})();
