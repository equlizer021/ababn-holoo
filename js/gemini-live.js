/**
 * حالت زنده صوت‌به‌صوت Gemini Live API (AbanGeminiLive) — v13.1 Low-Latency VAD Fix
 * Bidirectional real-time WebSocket voice assistant («⚡ زنده (Jarvis)»)
 * - Endpoint: wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent
 * - Model: models/gemini-4-live (Free tier compatible, Stable/GA) -> fallback: models/gemini-live-1
 * - Low-latency chunking: ScriptProcessorNode bufferSize=1024 (~21.3ms @48kHz, ~23.2ms @44.1kHz)
 * - Input: 16kHz mono Int16 PCM little-endian (mimeType: audio/pcm;rate=16000)
 * - Output: 24kHz mono Int16 PCM streamed gaplessly via AudioBufferSourceNode
 * - Server VAD Tuning (Dec 2026 spec):
 *     * startOfSpeechSensitivity: START_SENSITIVITY_HIGH
 *     * endOfSpeechSensitivity:   END_SENSITIVITY_LOW
 *     * prefixPaddingMs:          300
 *     * silenceDurationMs:        1350
 * - Speaker Echo Gate: raises barge-in threshold while AI audio is actively playing
 * - Client Idle Silence Watchdog: 12s silence -> sends audioStreamEnd:true & pauses mic cleanly
 * - Hard Utterance Cap: 25s max single continuous turn in noisy workshops
 */
(function () {
  'use strict';

  const WS_BASE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
  const LIVE_MODELS = ['models/gemini-4-live', 'models/gemini-live-1'];
  const INPUT_SAMPLE_RATE = 16000;
  const OUTPUT_SAMPLE_RATE = 24000;
  const SCRIPT_BUFFER_SIZE = 1024; // ~21.3ms @48kHz, ~23.2ms @44.1kHz (was 4096 = 85ms+)
  const CONNECT_TIMEOUT_MS = 10000;

  const VAD_DEFAULTS = {
    startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
    endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
    prefixPaddingMs: 300,
    silenceDurationMs: 1350,
    idleSilenceTimeoutMs: 12000,
    maxUtteranceMs: 25000,
    calibrationMs: 400,
    minSpeechThreshold: 0.018,
    maxSpeechThreshold: 0.095,
    bargeInMinThreshold: 0.085,
    bargeInNoiseMultiplier: 4.5,
    bargeInConsecutiveFrames: 2
  };

  function toEnglishDigits(str) {
    return String(str ?? '')
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632));
  }

  function normalizeFa(str) {
    return toEnglishDigits(str)
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/\u200c/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function parseAmt(v) {
    return Number(toEnglishDigits(v).replace(/[^\d.-]/g, '')) || 0;
  }

  let session = {
    active: false,
    connecting: false,
    ws: null,
    micStream: null,
    inputCtx: null,
    outputCtx: null,
    processor: null,
    sourceNode: null,
    activeSources: [],
    nextPlayTime: 0,
    modelIndex: 0,
    setupDone: false,
    connectTimer: null,
    watchdogTimer: null,
    callbacks: {},
    // v13.1 adaptive VAD & idle watchdog state
    ambientFloor: 0.006,
    calibrationSamples: [],
    calibrated: false,
    calibrationStartedAt: 0,
    idleListenSince: 0,
    lastSpeechAt: 0,
    turnStartedAt: 0,
    hasSpokenInCurrentTurn: false,
    bargeInStreak: 0
  };

  // =====================================================================
  // AUDIO DSP & VAD HELPERS (pure, unit-testable)
  // =====================================================================
  function computeRms(float32Input) {
    if (!float32Input || !float32Input.length) return 0;
    let sumSq = 0;
    for (let i = 0; i < float32Input.length; i += 1) {
      const s = Number.isFinite(float32Input[i]) ? float32Input[i] : 0;
      sumSq += s * s;
    }
    return Math.sqrt(sumSq / float32Input.length);
  }

  function computeSpeechThreshold(ambientFloor) {
    const floor = Number.isFinite(ambientFloor) ? Math.max(0, ambientFloor) : 0;
    return Math.min(VAD_DEFAULTS.maxSpeechThreshold, Math.max(VAD_DEFAULTS.minSpeechThreshold, floor * 2.6 + 0.012));
  }

  function computeBargeInThreshold(ambientFloor) {
    const floor = Number.isFinite(ambientFloor) ? Math.max(0, ambientFloor) : 0;
    return Math.max(VAD_DEFAULTS.bargeInMinThreshold, floor * VAD_DEFAULTS.bargeInNoiseMultiplier);
  }

  function calibrateNoiseFloor(samples) {
    if (!Array.isArray(samples) || !samples.length) return 0.006;
    const clean = samples.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
    if (!clean.length) return 0.006;
    return clean[Math.floor(clean.length / 2)];
  }

  function shouldForwardMicFrame({ rms, isAiSpeaking, ambientFloor, bargeInStreak }) {
    if (!isAiSpeaking) {
      return { forward: true, nextStreak: 0, isSpeech: rms > computeSpeechThreshold(ambientFloor) };
    }
    const bargeThreshold = computeBargeInThreshold(ambientFloor);
    if (rms >= bargeThreshold) {
      const nextStreak = (bargeInStreak || 0) + 1;
      return {
        forward: nextStreak >= VAD_DEFAULTS.bargeInConsecutiveFrames,
        nextStreak,
        isSpeech: nextStreak >= VAD_DEFAULTS.bargeInConsecutiveFrames
      };
    }
    return { forward: false, nextStreak: 0, isSpeech: false };
  }

  function evaluateIdleWatchdog({ now, isAiSpeaking, setupDone, idleListenSince, hasSpokenInCurrentTurn, turnStartedAt }) {
    if (!setupDone || isAiSpeaking) return { action: 'none' };
    if (!hasSpokenInCurrentTurn && idleListenSince > 0 && now - idleListenSince >= VAD_DEFAULTS.idleSilenceTimeoutMs) {
      return { action: 'idle_timeout', label: 'سکوت طولانی؛ برای ادامه گوی را بزن' };
    }
    if (hasSpokenInCurrentTurn && turnStartedAt > 0 && now - turnStartedAt >= VAD_DEFAULTS.maxUtteranceMs) {
      return { action: 'max_utterance' };
    }
    return { action: 'none' };
  }

  function downsampleFloat32ToInt16Pcm(float32Input, inputSampleRate, targetSampleRate = INPUT_SAMPLE_RATE) {
    if (!float32Input || !float32Input.length) return new Int16Array(0);
    const inRate = Number(inputSampleRate) || targetSampleRate;
    if (inRate <= targetSampleRate) {
      const out = new Int16Array(float32Input.length);
      for (let i = 0; i < float32Input.length; i += 1) {
        const s = Math.max(-1, Math.min(1, Number.isFinite(float32Input[i]) ? float32Input[i] : 0));
        out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
      }
      return out;
    }

    const ratio = inRate / targetSampleRate;
    const outLength = Math.max(1, Math.floor(float32Input.length / ratio));
    const out = new Int16Array(outLength);

    for (let i = 0; i < outLength; i += 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(float32Input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j += 1) {
        const val = float32Input[j];
        sum += Number.isFinite(val) ? val : 0;
        count += 1;
      }
      const avg = count > 0 ? sum / count : 0;
      const clamped = Math.max(-1, Math.min(1, avg));
      out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    }
    return out;
  }

  function int16ToBase64(int16Arr) {
    const bytes = new Uint8Array(int16Arr.buffer, int16Arr.byteOffset, int16Arr.byteLength);
    if (typeof btoa === 'function') {
      let bin = '';
      for (let i = 0; i < bytes.length; i += 1) {
        bin += String.fromCharCode(bytes[i]);
      }
      return btoa(bin);
    }
    return Buffer.from(bytes).toString('base64');
  }

  function base64ToInt16(base64Str) {
    const clean = String(base64Str || '').replace(/\s+/g, '');
    let bytes;
    if (typeof atob === 'function') {
      const bin = atob(clean);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
    } else {
      const buf = Buffer.from(clean, 'base64');
      bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const alignedLen = bytes.byteLength - (bytes.byteLength % 2);
    const out = new Int16Array(alignedLen / 2);
    const view = new DataView(bytes.buffer, bytes.byteOffset, alignedLen);
    for (let i = 0; i < out.length; i += 1) {
      out[i] = view.getInt16(i * 2, true);
    }
    return out;
  }

  function int16ToFloat32(int16Arr) {
    const out = new Float32Array(int16Arr.length);
    for (let i = 0; i < int16Arr.length; i += 1) {
      out[i] = int16Arr[i] < 0 ? int16Arr[i] / 0x8000 : int16Arr[i] / 0x7fff;
    }
    return out;
  }

  // =====================================================================
  // LIVE TOOL DECLARATIONS (Read-Only + Safe Navigation)
  // =====================================================================
  function getToolDeclarations() {
    return [
      {
        functionDeclarations: [
          {
            name: 'get_daily_briefing',
            description: 'دریافت خلاصه وضعیت امروز فروشگاه (فروش، تعداد مشتری، کل مطالبات).'
          },
          {
            name: 'get_customer_balance',
            description: 'استعلام مانده بدهی فعلی یک مشتری بر اساس نام.',
            parameters: {
              type: 'OBJECT',
              properties: { customerName: { type: 'STRING', description: 'نام یا بخشی از نام مشتری' } },
              required: ['customerName']
            }
          },
          {
            name: 'list_top_debtors',
            description: 'دریافت لیست بدهکارترین مشتری‌ها (حداکثر ۵ نفر).'
          },
          {
            name: 'audit_ledger',
            description: 'بررسی مغایرت‌های دفتر کل و فاکتورهای مشکوک/تکراری.'
          },
          {
            name: 'get_upcoming_reminders',
            description: 'دریافت لیست یادآوری‌های باز و سررسید چک‌ها.'
          },
          {
            name: 'navigate_tab',
            description: 'جابه‌جایی به یکی از تب‌های برنامه (dashboard, invoice, deliveries, customers, catalog, transactions).',
            parameters: {
              type: 'OBJECT',
              properties: { tab: { type: 'STRING', description: 'نام تب مقصد' } },
              required: ['tab']
            }
          }
        ]
      }
    ];
  }

  function buildSetupMessage(modelId, assistantName = 'عمو حسابدار') {
    return {
      setup: {
        model: modelId,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' }
            }
          }
        },
        realtimeInputConfig: {
          automaticActivityDetection: {
            startOfSpeechSensitivity: VAD_DEFAULTS.startOfSpeechSensitivity,
            endOfSpeechSensitivity: VAD_DEFAULTS.endOfSpeechSensitivity,
            prefixPaddingMs: VAD_DEFAULTS.prefixPaddingMs,
            silenceDurationMs: VAD_DEFAULTS.silenceDurationMs
          }
        },
        systemInstruction: {
          parts: [
            {
              text: [
                `تو «${assistantName}»، دستیار هوشمند، دقیق و خوش‌برخورد صوتی آبان کلکتور هستی.`,
                'همیشه به فارسی روان، کوتاه، محاوره‌ای محترمانه و دقیق صحبت کن.',
                'برای آمار مالی، مانده مشتری، بدهکاران و یادآوری‌ها حتماً از ابزارهای (tools) داده‌شده استفاده کن و هیچ عددی از خودت نساز.',
                'هرگز بدون تایید صریح کاربر داخل فرم، فاکتور یا واریزی جدید ثبت نکن.'
              ].join(' ')
            }
          ]
        },
        tools: getToolDeclarations()
      }
    };
  }

  function buildProactiveContextSnapshot(appState = {}) {
    const customers = Array.isArray(appState.customers) ? appState.customers : [];
    const totalReceivables = customers.reduce((sum, c) => {
      return sum + Math.max(0, parseAmt(c['مانده بدهی فعلی (تومان)']));
    }, 0);
    let openReminders = 0;
    try {
      const raw = localStorage.getItem('ABAN_AI_REMINDERS');
      const list = raw ? JSON.parse(raw) : [];
      if (Array.isArray(list)) openReminders = list.filter((r) => !r.done).length;
    } catch (e) {}
    const today = (typeof AbanData !== 'undefined' && AbanData.getTodayJalali) ? AbanData.getTodayJalali() : 'امروز';
    return `اطلاعات زنده آبان کلکتور (تاریخ ${today}): تعداد مشتریان ${customers.length}، مجموع مطالبات ${totalReceivables.toLocaleString('fa-IR')} تومان، یادآوری‌های باز ${openReminders}. یک سلام کوتاه فارسی بگو و آماده باش.`;
  }

  function executeLiveTool(name, args = {}, appState = {}) {
    const customers = Array.isArray(appState.customers) ? appState.customers : [];
    const transactions = Array.isArray(appState.transactions) ? appState.transactions : [];

    if (name === 'get_daily_briefing') {
      const totalReceivables = customers.reduce((s, c) => s + Math.max(0, parseAmt(c['مانده بدهی فعلی (تومان)'])), 0);
      return { ok: true, customerCount: customers.length, transactionCount: transactions.length, totalReceivables };
    }
    if (name === 'get_customer_balance') {
      const q = normalizeFa(args.customerName || '');
      const found = q ? customers.find((c) => normalizeFa(c['نام مشتری'] || '').includes(q)) : null;
      if (!found) return { ok: false, error: `مشتری «${q}» پیدا نشد.` };
      return { ok: true, customerName: found['نام مشتری'], balanceToman: parseAmt(found['مانده بدهی فعلی (تومان)']) };
    }
    if (name === 'list_top_debtors') {
      const debtors = customers
        .map((c) => ({ name: c['نام مشتری'] || '—', balanceToman: parseAmt(c['مانده بدهی فعلی (تومان)']) }))
        .filter((d) => d.balanceToman > 0)
        .sort((a, b) => b.balanceToman - a.balanceToman)
        .slice(0, 5);
      return { ok: true, debtors };
    }
    if (name === 'audit_ledger') {
      const seen = new Set();
      let duplicateCount = 0;
      for (const tx of transactions) {
        const key = `${tx['تاریخ'] || ''}|${tx['نام مشتری'] || ''}|${parseAmt(tx['مبلغ (تومان)'])}`;
        if (seen.has(key)) duplicateCount += 1;
        seen.add(key);
      }
      return { ok: true, transactionCount: transactions.length, potentialDuplicates: duplicateCount };
    }
    if (name === 'get_upcoming_reminders') {
      let list = [];
      try {
        const raw = localStorage.getItem('ABAN_AI_REMINDERS');
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) list = parsed.filter((r) => !r.done).slice(0, 8);
      } catch (e) {}
      return { ok: true, count: list.length, reminders: list };
    }
    if (name === 'navigate_tab') {
      const allowed = ['dashboard', 'invoice', 'deliveries', 'customers', 'catalog', 'transactions'];
      const tab = String(args.tab || '').trim();
      if (!allowed.includes(tab)) return { ok: false, error: 'تب نامعتبر است.' };
      if (typeof document !== 'undefined') {
        const btn = document.querySelector(`[data-view="${tab}"]`);
        if (btn && typeof btn.click === 'function') btn.click();
      }
      return { ok: true, navigatedTo: tab };
    }
    return { ok: false, error: `ابزار ناشناخته: ${name}` };
  }

  function sendAudioStreamEnd() {
    if (session.ws && session.ws.readyState === 1) {
      try {
        session.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      } catch (e) {}
    }
  }

  function resetIdleTimer() {
    session.idleListenSince = Date.now();
    session.hasSpokenInCurrentTurn = false;
    session.turnStartedAt = 0;
  }

  // =====================================================================
  // PLAYBACK & BARGE-IN
  // =====================================================================
  function clearPlaybackQueue() {
    for (const src of session.activeSources) {
      try { src.stop(); } catch (e) {}
      try { src.disconnect(); } catch (e) {}
    }
    session.activeSources = [];
    if (session.outputCtx) {
      session.nextPlayTime = session.outputCtx.currentTime || 0;
    } else {
      session.nextPlayTime = 0;
    }
  }

  function schedulePcm24kPlayback(base64Data) {
    if ((!session.active && !session.connecting) || !session.outputCtx) return;
    const int16 = base64ToInt16(base64Data);
    if (!int16.length) return;
    const float32 = int16ToFloat32(int16);
    const buffer = session.outputCtx.createBuffer(1, float32.length, OUTPUT_SAMPLE_RATE);
    if (typeof buffer.copyToChannel === 'function') {
      buffer.copyToChannel(float32, 0);
    } else {
      const ch = buffer.getChannelData(0);
      ch.set(float32);
    }
    const src = session.outputCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(session.outputCtx.destination);
    const now = session.outputCtx.currentTime || 0;
    const startAt = Math.max(now + 0.02, session.nextPlayTime || now);
    src.start(startAt);
    session.nextPlayTime = startAt + buffer.duration;
    session.activeSources.push(src);
    session.idleListenSince = 0; // pause idle watchdog while AI speaks
    src.onended = () => {
      session.activeSources = session.activeSources.filter((s) => s !== src);
      if (session.active && session.activeSources.length === 0) {
        resetIdleTimer();
        if (session.callbacks.onStateChange) session.callbacks.onStateChange('listening');
      }
    };
    if (session.callbacks.onStateChange) session.callbacks.onStateChange('speaking');
  }

  // =====================================================================
  // CLEAN TEARDOWN
  // =====================================================================
  function stopLiveSession(reason = '', customIdleLabel = '') {
    if (session.connectTimer) {
      clearTimeout(session.connectTimer);
      session.connectTimer = null;
    }
    if (session.watchdogTimer) {
      clearInterval(session.watchdogTimer);
      session.watchdogTimer = null;
    }
    const wasActive = session.active || session.connecting;
    if (session.setupDone && session.ws && session.ws.readyState === 1) {
      sendAudioStreamEnd();
    }
    session.active = false;
    session.connecting = false;
    session.setupDone = false;
    session.hasSpokenInCurrentTurn = false;
    session.idleListenSince = 0;
    session.turnStartedAt = 0;
    session.bargeInStreak = 0;
    session.calibrationSamples = [];
    session.calibrated = false;

    clearPlaybackQueue();

    if (session.processor) {
      try { session.processor.disconnect(); } catch (e) {}
      session.processor.onaudioprocess = null;
      session.processor = null;
    }
    if (session.sourceNode) {
      try { session.sourceNode.disconnect(); } catch (e) {}
      session.sourceNode = null;
    }
    if (session.micStream) {
      try {
        session.micStream.getTracks().forEach((t) => t.stop());
      } catch (e) {}
      session.micStream = null;
    }
    if (session.inputCtx) {
      try { session.inputCtx.close(); } catch (e) {}
      session.inputCtx = null;
    }
    if (session.outputCtx) {
      try { session.outputCtx.close(); } catch (e) {}
      session.outputCtx = null;
    }
    if (session.ws) {
      const ws = session.ws;
      session.ws = null;
      try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } catch (e) {}
    }

    if (wasActive && session.callbacks.onStateChange) {
      session.callbacks.onStateChange('idle', customIdleLabel || '');
    }
    if (wasActive && reason && session.callbacks.onFallback) {
      session.callbacks.onFallback(reason);
    }
  }

  function runWatchdogTick(now = Date.now()) {
    const verdict = evaluateIdleWatchdog({
      now,
      isAiSpeaking: session.activeSources.length > 0,
      setupDone: session.setupDone,
      idleListenSince: session.idleListenSince,
      hasSpokenInCurrentTurn: session.hasSpokenInCurrentTurn,
      turnStartedAt: session.turnStartedAt
    });
    if (verdict.action === 'idle_timeout') {
      stopLiveSession('', verdict.label);
      return verdict;
    }
    if (verdict.action === 'max_utterance') {
      sendAudioStreamEnd();
      resetIdleTimer();
      return verdict;
    }
    return verdict;
  }

  async function handleServerMessage(rawEvent) {
    let msg;
    try {
      const txt = typeof rawEvent.data === 'string'
        ? rawEvent.data
        : (rawEvent.data && typeof rawEvent.data.text === 'function' ? await rawEvent.data.text() : '');
      msg = JSON.parse(txt);
    } catch (e) {
      return;
    }

    if (msg.setupComplete) {
      session.setupDone = true;
      if (session.connectTimer) {
        clearTimeout(session.connectTimer);
        session.connectTimer = null;
      }
      resetIdleTimer();
      if (session.callbacks.onStateChange) session.callbacks.onStateChange('listening');
      if (session.ws && session.ws.readyState === 1) {
        const appState = session.callbacks.getAppState ? session.callbacks.getAppState() : {};
        session.ws.send(JSON.stringify({
          realtimeInput: { text: buildProactiveContextSnapshot(appState) }
        }));
      }
      return;
    }

    if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
      if (session.callbacks.onStateChange) session.callbacks.onStateChange('thinking');
      const appState = session.callbacks.getAppState ? session.callbacks.getAppState() : {};
      const functionResponses = msg.toolCall.functionCalls.map((fc) => ({
        id: fc.id,
        name: fc.name,
        response: executeLiveTool(fc.name, fc.args || {}, appState)
      }));
      if (session.ws && session.ws.readyState === 1) {
        session.ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
      }
      return;
    }

    if (msg.serverContent) {
      if (msg.serverContent.interrupted) {
        clearPlaybackQueue();
        resetIdleTimer();
        if (session.callbacks.onStateChange) session.callbacks.onStateChange('listening');
        return;
      }
      const parts = msg.serverContent.modelTurn?.parts || [];
      for (const p of parts) {
        if (p && p.inlineData && p.inlineData.data) {
          schedulePcm24kPlayback(p.inlineData.data);
        }
      }
      if (msg.serverContent.turnComplete && session.activeSources.length === 0) {
        resetIdleTimer();
        if (session.callbacks.onStateChange) session.callbacks.onStateChange('listening');
      }
    }
  }

  async function startLiveSession(callbacks = {}) {
    if (session.active || session.connecting) {
      return { ok: false, reason: 'already_active' };
    }
    session.callbacks = callbacks || {};

    const apiKey = typeof AbanAPI !== 'undefined' && AbanAPI.getGeminiApiKey ? AbanAPI.getGeminiApiKey() : '';
    if (!apiKey) {
      if (session.callbacks.onFallback) {
        session.callbacks.onFallback('کلید Gemini API وارد نشده است؛ حالت استاندارد صوتی فعال می‌شود.');
      }
      return { ok: false, reason: 'GEMINI_KEY_MISSING' };
    }

    const WS = typeof WebSocket !== 'undefined' ? WebSocket : null;
    if (!WS) {
      return { ok: false, reason: 'WS_UNSUPPORTED' };
    }

    session.connecting = true;
    session.setupDone = false;
    session.ambientFloor = 0.006;
    session.calibrationSamples = [];
    session.calibrated = false;
    session.calibrationStartedAt = 0;
    session.bargeInStreak = 0;
    const modelId = LIVE_MODELS[session.modelIndex % LIVE_MODELS.length];
    const wsUrl = `${WS_BASE_URL}?key=${encodeURIComponent(apiKey)}`;

    try {
      const ws = new WS(wsUrl);
      session.ws = ws;

      session.connectTimer = setTimeout(() => {
        if (!session.setupDone) {
          stopLiveSession('زمان اتصال به حالت زنده تمام شد؛ به حالت استاندارد برگشتم.');
        }
      }, CONNECT_TIMEOUT_MS);

      ws.onopen = async () => {
        try {
          const assistantName = (typeof AbanAPI !== 'undefined' && AbanAPI.getAssistantName)
            ? AbanAPI.getAssistantName()
            : 'عمو حسابدار';
          ws.send(JSON.stringify(buildSetupMessage(modelId, assistantName)));

          if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
            const stream = await navigator.mediaDevices.getUserMedia({
              audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
            });
            if (!session.connecting && !session.active) {
              stream.getTracks().forEach((t) => t.stop());
              return;
            }
            session.micStream = stream;
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
              const inCtx = new AudioCtx();
              const outCtx = new AudioCtx({ sampleRate: OUTPUT_SAMPLE_RATE });
              if (inCtx.state === 'suspended') { try { await inCtx.resume(); } catch (e) {} }
              if (outCtx.state === 'suspended') { try { await outCtx.resume(); } catch (e) {} }
              session.inputCtx = inCtx;
              session.outputCtx = outCtx;

              const src = inCtx.createMediaStreamSource(stream);
              // Low-latency 1024-sample buffer (~21ms @48kHz, ~23ms @44.1kHz)
              const proc = inCtx.createScriptProcessor(SCRIPT_BUFFER_SIZE, 1, 1);
              session.sourceNode = src;
              session.processor = proc;
              session.calibrationStartedAt = Date.now();

              proc.onaudioprocess = (ev) => {
                if (!session.active || !session.setupDone || !session.ws || session.ws.readyState !== 1) return;
                const inputData = ev.inputBuffer.getChannelData(0);
                const rms = computeRms(inputData);
                const now = Date.now();

                // Lightweight ambient noise calibration over the first ~400ms
                if (!session.calibrated && session.activeSources.length === 0) {
                  session.calibrationSamples.push(rms);
                  if (now - session.calibrationStartedAt >= VAD_DEFAULTS.calibrationMs) {
                    session.ambientFloor = calibrateNoiseFloor(session.calibrationSamples);
                    session.calibrated = true;
                  }
                }

                const gate = shouldForwardMicFrame({
                  rms,
                  isAiSpeaking: session.activeSources.length > 0,
                  ambientFloor: session.ambientFloor,
                  bargeInStreak: session.bargeInStreak
                });
                session.bargeInStreak = gate.nextStreak;

                if (gate.isSpeech) {
                  if (!session.hasSpokenInCurrentTurn) {
                    session.hasSpokenInCurrentTurn = true;
                    session.turnStartedAt = now;
                  }
                  session.lastSpeechAt = now;
                }

                if (session.callbacks.onMicEnergy) {
                  session.callbacks.onMicEnergy(gate.forward ? Math.min(1, rms * 10) : 0);
                }

                if (!gate.forward) return;

                const pcm16 = downsampleFloat32ToInt16Pcm(inputData, inCtx.sampleRate, INPUT_SAMPLE_RATE);
                session.ws.send(JSON.stringify({
                  realtimeInput: {
                    audio: {
                      data: int16ToBase64(pcm16),
                      mimeType: 'audio/pcm;rate=16000'
                    }
                  }
                }));
              };

              src.connect(proc);
              proc.connect(inCtx.destination);
            }
          }
          session.active = true;
          session.connecting = false;
          session.watchdogTimer = setInterval(() => runWatchdogTick(Date.now()), 500);
        } catch (err) {
          stopLiveSession('دسترسی میکروفون یا شروع صوت زنده ناموفق بود؛ به حالت استاندارد برگشتم.');
        }
      };

      ws.onmessage = (ev) => {
        handleServerMessage(ev);
      };

      ws.onerror = () => {
        stopLiveSession('خطای ارتباط با حالت زنده Gemini؛ به حالت استاندارد برگشتم.');
      };

      ws.onclose = (ev) => {
        if (session.active || session.connecting) {
          const code = ev?.code || 0;
          if (code === 1008 || code === 1011 || code === 1006) {
            stopLiveSession(`اتصال زنده بسته شد (کد ${code})؛ به حالت استاندارد برگشتم.`);
          } else {
            stopLiveSession('');
          }
        }
      };

      return { ok: true, model: modelId };
    } catch (e) {
      stopLiveSession('راه‌اندازی حالت زنده ناموفق بود؛ به حالت استاندارد برگشتم.');
      return { ok: false, reason: 'INIT_FAILED' };
    }
  }

  function isActive() {
    return Boolean(session.active || session.connecting);
  }

  function getDebugStatus() {
    return {
      active: session.active,
      connecting: session.connecting,
      setupDone: session.setupDone,
      bufferSize: SCRIPT_BUFFER_SIZE,
      ambientFloor: session.ambientFloor,
      hasSpokenInCurrentTurn: session.hasSpokenInCurrentTurn,
      queuedSources: session.activeSources.length,
      nextPlayTime: session.nextPlayTime
    };
  }

  window.AbanGeminiLive = {
    WS_BASE_URL,
    LIVE_MODELS,
    INPUT_SAMPLE_RATE,
    OUTPUT_SAMPLE_RATE,
    SCRIPT_BUFFER_SIZE,
    VAD_DEFAULTS,
    computeRms,
    computeSpeechThreshold,
    computeBargeInThreshold,
    calibrateNoiseFloor,
    shouldForwardMicFrame,
    evaluateIdleWatchdog,
    downsampleFloat32ToInt16Pcm,
    int16ToBase64,
    base64ToInt16,
    int16ToFloat32,
    buildSetupMessage,
    buildProactiveContextSnapshot,
    executeLiveTool,
    startLiveSession,
    stopLiveSession,
    isActive,
    getDebugStatus,
    // Exposed for deterministic Node multi-pass testing
    _handleServerMessage: handleServerMessage,
    _clearPlaybackQueue: clearPlaybackQueue,
    _runWatchdogTick: runWatchdogTick,
    _setTestSession: (patch) => { Object.assign(session, patch); }
  };
})();
