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
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.normalizeFa) {
      return window.AbanInvoiceMiddleware.normalizeFa(str);
    }
    return toEnglishDigits(str)
      .replace(/[آأإٱ]/g, 'ا')
      .replace(/[يىئ]/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/[ةۀ]/g, 'ه')
      .replace(/\u200c/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function getMiddleware() {
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware) return window.AbanInvoiceMiddleware;
    if (typeof globalThis !== 'undefined' && globalThis.AbanInvoiceMiddleware) return globalThis.AbanInvoiceMiddleware;
    return null;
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
          },
          {
            name: 'propose_settle_customer_debt',
            description: 'پیشنهاد صفر کردن / تسویه کامل بدهی فعلی یک مشتری (نیازمند تایید قبل از ذخیره در دیتابیس).',
            parameters: {
              type: 'OBJECT',
              properties: {
                customer_name: { type: 'STRING', description: 'نام یا بخشی از نام مشتری' },
                reason: { type: 'STRING', description: 'توضیح اختیاری تسویه' }
              },
              required: ['customer_name']
            }
          },
          {
            name: 'propose_record_payment',
            description: 'پیشنهاد ثبت واریزی/دریافت وجه برای یک مشتری (نیازمند تایید قبل از ذخیره).',
            parameters: {
              type: 'OBJECT',
              properties: {
                customer_name: { type: 'STRING', description: 'نام مشتری' },
                amount: { type: 'NUMBER', description: 'مبلغ به تومان' },
                date: { type: 'STRING', description: 'تاریخ شمسی اختیاری' },
                note: { type: 'STRING', description: 'توضیح یا شماره پیگیری' }
              },
              required: ['customer_name', 'amount']
            }
          },
          {
            name: 'propose_create_invoice',
            description: 'پیشنهاد صدور فاکتور فروش جدید (نیازمند تایید قبل از ذخیره).',
            parameters: {
              type: 'OBJECT',
              properties: {
                customer_name: { type: 'STRING', description: 'نام مشتری' },
                items: { type: 'STRING', description: 'شرح اقلام فاکتور یا JSON آرایه اقلام' },
                date: { type: 'STRING', description: 'تاریخ شمسی اختیاری' },
                note: { type: 'STRING', description: 'توضیحات اختیاری' }
              },
              required: ['customer_name', 'items']
            }
          },
          {
            name: 'propose_update_item_price',
            description: 'پیشنهاد تغییر قیمت واحد یک کالا در نرخ‌نامه (نیازمند تایید قبل از ذخیره).',
            parameters: {
              type: 'OBJECT',
              properties: {
                item_query: { type: 'STRING', description: 'نام یا کد کالا' },
                new_unit_price: { type: 'NUMBER', description: 'قیمت واحد جدید به تومان' }
              },
              required: ['item_query', 'new_unit_price']
            }
          },
          {
            name: 'propose_add_customer',
            description: 'پیشنهاد افزودن مشتری جدید به دفتر کل (نیازمند تایید قبل از ذخیره).',
            parameters: {
              type: 'OBJECT',
              properties: {
                name: { type: 'STRING', description: 'نام مشتری یا فروشگاه' },
                phone: { type: 'STRING', description: 'شماره تماس اختیاری' },
                opening_balance: { type: 'NUMBER', description: 'مانده بدهی اولیه اختیاری به تومان' }
              },
              required: ['name']
            }
          },
          {
            name: 'propose_delete_transaction',
            description: 'پیشنهاد حذف یک ردیف تراکنش از دفتر روزنامه (نیازمند تایید قبل از حذف).',
            parameters: {
              type: 'OBJECT',
              properties: {
                row_index_or_query: { type: 'STRING', description: 'شماره ردیف یا نام مشتری/توضیح تراکنش' }
              },
              required: ['row_index_or_query']
            }
          },
          {
            name: 'confirm_pending_action',
            description: 'تایید و ذخیره نهایی آخرین عملیات در انتظار تایید پس از موافقت صریح کاربر.',
            parameters: {
              type: 'OBJECT',
              properties: {
                action_id: { type: 'STRING', description: 'شناسه اختیاری عملیات' }
              }
            }
          },
          {
            name: 'cancel_pending_action',
            description: 'لغو آخرین عملیات در انتظار تایید.',
            parameters: {
              type: 'OBJECT',
              properties: {
                action_id: { type: 'STRING', description: 'شناسه اختیاری عملیات' }
              }
            }
          },
          {
            name: 'get_site_state',
            description: 'دریافت وضعیت کامل و لحظه‌ای سایت (تب فعال، تعداد مشتریان، مطالبات، کارت تایید باز و خلاصه آخرین فایل آپلودشده).'
          },
          {
            name: 'get_last_uploaded_file',
            description: 'خواندن کامل ردیف‌ها، جمع کل، هشدارهای مغایرت و وضعیت ثبت آخرین فایل آپلودشده در چت (PDF/CSV/Excel/عکس).'
          },
          {
            name: 'get_recent_transactions',
            description: 'دریافت آخرین تراکنش‌های دفتر روزنامه (قابل فیلتر با نام مشتری).',
            parameters: {
              type: 'OBJECT',
              properties: {
                customer_name: { type: 'STRING', description: 'نام اختیاری مشتری' },
                limit: { type: 'NUMBER', description: 'حداکثر تعداد ردیف (پیش‌فرض ۱۰)' }
              }
            }
          },
          {
            name: 'list_catalog_items',
            description: 'دریافت لیست کامل کالاهای نرخ‌نامه به همراه کد، واحد و قیمت فعلی.'
          },
          {
            name: 'list_customers',
            description: 'دریافت لیست زنده مشتریان (کد، نام و مانده بدهی) یا جست‌وجوی هوشمند مشتری با نام/لقب/نام داخل پرانتز.',
            parameters: {
              type: 'OBJECT',
              properties: {
                query: { type: 'STRING', description: 'عبارت اختیاری برای جست‌وجوی مشتری (مثلاً عابدانی یا مهر اتصال)' }
              }
            }
          },
          {
            name: 'propose_import_pending_file',
            description: 'پیشنهاد تایید و ثبت ردیف‌های غیرتکراری آخرین فایل آپلودشده در سایت و گوگل‌شیت.'
          }
        ]
      }
    ];
  }

  function buildCustomerGlossaryText(customers = []) {
    const list = Array.isArray(customers) ? customers : [];
    const entries = list
      .slice(0, 60)
      .map((c) => {
        const name = String(c['نام مشتری'] || '').trim();
        const code = String(c['کد مشتری'] || '').trim();
        return name ? (code ? `${name} [${code}]` : name) : '';
      })
      .filter(Boolean);
    if (!entries.length) return '';
    return `واژه‌نامه نام واقعی مشتریان (در تشخیص صدا اولویت مطلق با این اسامی است؛ هرگز نام مشتری مثل «عابدانی» را با نام فروشگاه «آبان کلکتور» اشتباه نگیر): ${entries.join('، ')}.`;
  }

  function buildSetupMessage(modelId, assistantName = 'عمو حسابدار', { customers = [] } = {}) {
    const customerGlossary = buildCustomerGlossaryText(customers);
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
                `تو «${assistantName}»، دستیار هوشمند صوتی حسابداری «آبان کلکتور» هستی.`,
                'همیشه به فارسی کوتاه، روان، محاوره‌ای محترمانه و دقیق صحبت کن.',
                'محصولات رسمی فقط با واحد «عدد» هستند (بدون تعداد حفره): کلکتور، بالاتنه، مغزی، دنباله، تبدیل، درپوش کلکتور.',
                customerGlossary,
                'هرگز در حلقه «دوباره بگو» نیفت! اگر نام مشتری نزدیک به یکی از مشتریان لیست بود یا ابزار وضعیت confirm_suggestion برگرداند، مستقیم همان سوال تایید (مثلاً «منظورت جناب عابدانی (مهر اتصال) است؟») را بپرس.',
                'هرگز حساب‌وکتاب فاکتور یا مانده را خودت انجام نده و هرگز بدون بررسی list_customers یا get_customer_balance نگو «همچین مشتری نداریم».',
                'برای صدور فاکتور، نام مشتری و شرح اقلام گفته‌شده را مستقیم به ابزار propose_create_invoice بده تا مغز واسط قیمت‌ها و جمع کل را دقیق حساب کند.',
                'اگر ابزار وضعیت ambiguous، confirm_suggestion یا needs_info برگرداند، دقیقاً همان یک سوال (nextQuestionFa) را بپرس و حدس نزن.',
                'اگر ابزار وضعیت pending_confirmation برگرداند، خلاصه دقیق پیش‌نمایش (جمع کل و مانده قبل و بعد) را بخوان و بپرس «آیا تایید می‌کنید ثبت شود؟».',
                'فقط پس از تایید صریح کاربر («تایید»، «باشه ثبت کن»، «آره») ابزار confirm_pending_action و در صورت لغو، cancel_pending_action را صدا بزن.',
                'برای بررسی فایل آپلودشده یا وضعیت سایت حتماً از get_last_uploaded_file یا get_site_state استفاده کن و هرگز نگو «نمی‌بینم» یا «دسترسی ندارم».'
              ].filter(Boolean).join(' ')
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

  async function resolveLiveCustomer(queryName, appState = {}, code = '') {
    const mw = getMiddleware();
    const cbs = (session && session.callbacks) ? session.callbacks : {};
    const refreshOpts = {
      code,
      refreshFn: cbs.refreshFromSheet || null,
      getStateFn: cbs.getAppState || null
    };
    if (mw && typeof mw.resolveCustomerWithRefresh === 'function') {
      return mw.resolveCustomerWithRefresh(queryName, appState, refreshOpts);
    }
    const customers = Array.isArray(appState.customers) ? appState.customers : [];
    const q = normalizeFa(queryName || '');
    const found = q ? customers.find((c) => normalizeFa(c['نام مشتری'] || '').includes(q)) : null;
    return { best: found, ambiguous: false, candidates: found ? [{ customer: found, code: found['کد مشتری'] || '', name: found['نام مشتری'] || '' }] : [], state: appState, refreshedFromSheet: false };
  }

  async function resolveLiveItem(queryName, appState = {}, code = '') {
    const mw = getMiddleware();
    const cbs = (session && session.callbacks) ? session.callbacks : {};
    const refreshOpts = {
      code,
      refreshFn: cbs.refreshFromSheet || null,
      getStateFn: cbs.getAppState || null
    };
    if (mw && typeof mw.resolveItemWithRefresh === 'function') {
      return mw.resolveItemWithRefresh(queryName, appState, refreshOpts);
    }
    const items = Array.isArray(appState.items) ? appState.items : [];
    const q = normalizeFa(queryName || '');
    const found = q ? items.find((it) => normalizeFa(it['نام کالا / خدمات'] || '').includes(q) || normalizeFa(it['کد کالا'] || '') === q) : null;
    return { best: found, ambiguous: false, candidates: found ? [found] : [], state: appState, refreshedFromSheet: false };
  }

  function buildAmbiguousCustomerResponse(query, candidates = []) {
    const list = candidates.map((c) => ({
      code: c.code || c.customer?.['کد مشتری'] || '',
      name: c.name || c.customer?.['نام مشتری'] || '',
      balanceToman: parseAmt(c.customer?.['مانده بدهی فعلی (تومان)'])
    }));
    const textList = list.map((c, i) => `${i + 1}) ${c.name} (${c.code})`).join(' — ');
    return {
      ok: false,
      status: 'ambiguous',
      query,
      candidates: list,
      nextQuestionFa: `چند مشتری مشابه «${query}» پیدا شد؛ منظورتان کدام است؟ ${textList}`,
      error: `چند مشتری مشابه «${query}» پیدا شد: ${textList}`
    };
  }

  function buildConfirmSuggestionResponse(query, res) {
    const s = res.suggestion;
    const code = s?.['کد مشتری'] || '';
    const name = s?.['نام مشتری'] || '';
    const q = res.confirmQuestionFa || `منظورت «${name}» است؟`;
    return {
      ok: false,
      status: 'confirm_suggestion',
      query,
      suggestedCustomerCode: code,
      suggestedCustomerName: name,
      nextQuestionFa: q,
      error: q
    };
  }

  async function executeLiveTool(name, args = {}, appState = {}) {
    let liveState = appState || {};
    const customers = Array.isArray(liveState.customers) ? liveState.customers : [];
    const transactions = Array.isArray(liveState.transactions) ? liveState.transactions : [];
    const mw = getMiddleware();

    if (name === 'get_daily_briefing') {
      const totalReceivables = customers.reduce((s, c) => s + Math.max(0, parseAmt(c['مانده بدهی فعلی (تومان)'])), 0);
      return { ok: true, customerCount: customers.length, transactionCount: transactions.length, totalReceivables };
    }
    if (name === 'get_customer_balance') {
      const rawQ = String(args.customerName || args.customer_name || '').trim();
      const res = await resolveLiveCustomer(rawQ, liveState);
      if (res.ambiguous) return buildAmbiguousCustomerResponse(rawQ, res.candidates);
      if (res.needsConfirmation && res.suggestion) return buildConfirmSuggestionResponse(rawQ, res);
      if (!res.best) return { ok: false, status: 'not_found', refreshedFromSheet: res.refreshedFromSheet, error: `مشتری «${rawQ}» پیدا نشد.` };
      const found = res.best;
      return {
        ok: true,
        customerCode: found['کد مشتری'] || '',
        customerName: found['نام مشتری'],
        balanceToman: parseAmt(found['مانده بدهی فعلی (تومان)']),
        refreshedFromSheet: res.refreshedFromSheet
      };
    }
    if (name === 'list_customers') {
      const rawQ = String(args.query || '').trim();
      if (rawQ && mw && typeof mw.matchCustomers === 'function') {
        const res = await resolveLiveCustomer(rawQ, liveState);
        liveState = res.state || liveState;
        const matched = (res.candidates || []).map((c) => ({
          code: c.code || c.customer?.['کد مشتری'] || '',
          name: c.name || c.customer?.['نام مشتری'] || '',
          balanceToman: parseAmt(c.customer?.['مانده بدهی فعلی (تومان)'])
        }));
        return {
          ok: true,
          query: rawQ,
          ambiguous: Boolean(res.ambiguous),
          exact: Boolean(res.exact),
          count: matched.length,
          customers: matched,
          refreshedFromSheet: res.refreshedFromSheet
        };
      }
      const list = (liveState.customers || []).map((c) => ({
        code: c['کد مشتری'] || '',
        name: c['نام مشتری'] || '',
        balanceToman: parseAmt(c['مانده بدهی فعلی (تومان)'])
      }));
      return { ok: true, count: list.length, customers: list };
    }
    if (name === 'list_top_debtors') {
      const debtors = customers
        .map((c) => ({ code: c['کد مشتری'] || '', name: c['نام مشتری'] || '—', balanceToman: parseAmt(c['مانده بدهی فعلی (تومان)']) }))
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
    // --- v14/v16 WRITE PROPOSAL & CONFIRMATION TOOLS ---
    const cbs = (session && session.callbacks) ? session.callbacks : {};
    const items = Array.isArray(liveState.items) ? liveState.items : [];
    const today = (typeof AbanData !== 'undefined' && AbanData.getTodayJalali) ? AbanData.getTodayJalali() : 'امروز';

    if (name === 'propose_settle_customer_debt') {
      const rawQ = String(args.customer_name || args.customerName || '').trim();
      const res = await resolveLiveCustomer(rawQ, liveState);
      if (res.ambiguous) return buildAmbiguousCustomerResponse(rawQ, res.candidates);
      if (!res.best) return { ok: false, status: 'not_found', error: `مشتری «${rawQ}» پیدا نشد.` };
      const found = res.best;
      const currentDebt = parseAmt(found['مانده بدهی فعلی (تومان)']);
      if (currentDebt <= 0) {
        return { ok: true, status: 'already_settled', message: `بدهی «${found['نام مشتری']}» همین الان صفر است.`, beforeBalance: currentDebt, afterBalance: 0 };
      }
      const proposal = {
        intent: 'settle_debt',
        customer: found,
        customerName: found['نام مشتری'],
        customerCode: found['کد مشتری'] || '',
        amount: currentDebt,
        prevBalance: currentDebt,
        newBalance: 0,
        date: today,
        note: String(args.reason || '').trim() || 'تسویه کامل بدهی (صفر کردن مانده) توسط عمو حسابدار'
      };
      const staged = cbs.onProposeAction ? cbs.onProposeAction(proposal) : { actionId: 'pending-local' };
      return {
        ok: true,
        status: 'pending_confirmation',
        action_id: staged?.actionId || '',
        customerCode: found['کد مشتری'] || '',
        customerName: found['نام مشتری'],
        beforeBalanceToman: currentDebt,
        afterBalanceToman: 0,
        message: `پیشنهاد تسویه کامل بدهی «${found['نام مشتری']}» آماده است (مانده قبلی: ${currentDebt.toLocaleString('fa-IR')} تومان ← مانده جدید: ۰ تومان). از کاربر تایید صریح بگیر.`
      };
    }

    if (name === 'propose_record_payment') {
      const rawQ = String(args.customer_name || args.customerName || '').trim();
      const res = await resolveLiveCustomer(rawQ, liveState);
      if (res.ambiguous) return buildAmbiguousCustomerResponse(rawQ, res.candidates);
      if (!res.best) return { ok: false, status: 'not_found', error: `مشتری «${rawQ}» پیدا نشد.` };
      const found = res.best;
      const amount = parseAmt(args.amount);
      if (amount <= 0) return { ok: false, status: 'needs_info', nextQuestionFa: 'مبلغ واریزی چقدر است؟', error: 'مبلغ واریزی باید بیشتر از صفر باشد.' };
      const prevBalance = parseAmt(found['مانده بدهی فعلی (تومان)']);
      const proposal = {
        intent: 'payment',
        customer: found,
        customerCode: found['کد مشتری'] || '',
        customerName: found['نام مشتری'],
        amount,
        prevBalance,
        newBalance: prevBalance - amount,
        date: String(args.date || '').trim() || today,
        note: String(args.note || '').trim() || 'واریزی ثبت‌شده توسط عمو حسابدار'
      };
      const staged = cbs.onProposeAction ? cbs.onProposeAction(proposal) : { actionId: 'pending-local' };
      return {
        ok: true,
        status: 'pending_confirmation',
        action_id: staged?.actionId || '',
        customerCode: found['کد مشتری'] || '',
        customerName: found['نام مشتری'],
        amountToman: amount,
        beforeBalanceToman: prevBalance,
        afterBalanceToman: prevBalance - amount,
        message: `پیشنهاد ثبت واریزی ${amount.toLocaleString('fa-IR')} تومان برای «${found['نام مشتری']}» آماده است. از کاربر تایید بگیر.`
      };
    }

    if (name === 'propose_create_invoice') {
      const rawCust = String(args.customer_name || args.customerName || '').trim();
      if (mw && typeof mw.resolveStructuredInvoice === 'function') {
        const draft = await mw.resolveStructuredInvoice(
          {
            intent: 'invoice',
            customerCode: String(args.customer_code || args.customerCode || '').trim(),
            customerName: rawCust,
            lines: Array.isArray(args.items) ? args.items : null,
            itemsText: typeof args.items === 'string' ? args.items : '',
            note: String(args.note || '').trim()
          },
          liveState,
          {
            refreshFn: cbs.refreshFromSheet || null,
            getStateFn: cbs.getAppState || null
          }
        );

        if (draft.ambiguities.length > 0) {
          const isSuggestion = draft.ambiguities[0]?.type === 'confirm_suggestion';
          return {
            ok: false,
            status: isSuggestion ? 'confirm_suggestion' : 'ambiguous',
            ambiguities: draft.ambiguities,
            candidates: draft.ambiguities[0]?.candidates || [],
            nextQuestionFa: draft.nextQuestionFa,
            error: draft.nextQuestionFa
          };
        }
        if (!draft.ok) {
          return {
            ok: false,
            status: 'needs_info',
            missingFields: draft.missingFields,
            customer: draft.customer ? { code: draft.customer.code, name: draft.customer.name } : null,
            items: draft.items.map((l) => ({ code: l.code, name: l.name, qty: l.qty, unit: l.unit, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
            nextQuestionFa: draft.nextQuestionFa,
            error: draft.nextQuestionFa || 'اطلاعات فاکتور کامل نیست.'
          };
        }

        const invNo = String(liveState.invoice?.invoiceNumber || '1105');
        const lineDesc = draft.items
          .map((l) => `${l.name} (${mw.toPersianDigits(l.qty)} ${l.unit})`)
          .join(' + ');
        const fullDesc = `فاکتور #${invNo} | ${lineDesc}${draft.note ? ` | یادداشت: ${draft.note}` : ''}`;

        const proposal = {
          intent: 'invoice',
          customer: draft.customer.raw,
          customerCode: draft.customer.code,
          customerName: draft.customer.name,
          customerNameFallback: draft.customer.name,
          lines: draft.items,
          subtotal: draft.subtotal,
          discount: draft.discount,
          shipping: draft.shipping,
          totalAmount: draft.total,
          prevBalance: draft.prevBalance,
          newBalance: draft.newBalance,
          date: String(args.date || '').trim() || today,
          invoiceNumber: invNo,
          description: fullDesc
        };
        const staged = cbs.onProposeAction ? cbs.onProposeAction(proposal) : { actionId: 'pending-local' };
        return {
          ok: true,
          status: 'pending_confirmation',
          action_id: staged?.actionId || '',
          customerCode: draft.customer.code,
          customerName: draft.customer.name,
          items: draft.items.map((l) => ({ code: l.code, name: l.name, unit: l.unit, qty: l.qty, unitPriceToman: l.unitPrice, lineTotalToman: l.lineTotal })),
          totalAmountToman: draft.total,
          beforeBalanceToman: draft.prevBalance,
          afterBalanceToman: draft.newBalance,
          previewSummaryFa: draft.previewSummaryFa,
          message: draft.previewSummaryFa
        };
      }

      const q = normalizeFa(rawCust);
      const found = q ? customers.find((c) => normalizeFa(c['نام مشتری'] || '').includes(q)) : null;
      if (!found) return { ok: false, error: `مشتری «${rawCust}» پیدا نشد.` };
      let parsedItems = [];
      if (Array.isArray(args.items)) {
        parsedItems = args.items;
      } else if (typeof args.items === 'string') {
        try {
          const maybe = JSON.parse(args.items);
          if (Array.isArray(maybe)) parsedItems = maybe;
        } catch (e) {}
      }
      const totalAmount = parsedItems.reduce((s, it) => s + parseAmt(it.total || (parseAmt(it.qty) * parseAmt(it.unit_price || it.unitPrice))), 0);
      const prevBalance = parseAmt(found['مانده بدهی فعلی (تومان)']);
      const proposal = {
        intent: 'invoice',
        customer: found,
        customerName: found['نام مشتری'],
        lines: parsedItems,
        totalAmount,
        prevBalance,
        newBalance: prevBalance + totalAmount,
        date: String(args.date || '').trim() || today,
        invoiceNumber: String(liveState.invoice?.invoiceNumber || '1105'),
        description: String(args.note || (typeof args.items === 'string' ? args.items : 'فاکتور فروش توسط عمو حسابدار'))
      };
      const staged = cbs.onProposeAction ? cbs.onProposeAction(proposal) : { actionId: 'pending-local' };
      return {
        ok: true,
        status: 'pending_confirmation',
        action_id: staged?.actionId || '',
        customerName: found['نام مشتری'],
        totalAmountToman: totalAmount,
        beforeBalanceToman: prevBalance,
        afterBalanceToman: prevBalance + totalAmount,
        message: `پیش‌نمایش فاکتور «${found['نام مشتری']}» آماده تایید است.`
      };
    }

    if (name === 'propose_update_item_price') {
      const rawQ = String(args.item_query || args.itemName || '').trim();
      const res = await resolveLiveItem(rawQ, liveState);
      if (res.ambiguous) {
        return {
          ok: false,
          status: 'ambiguous',
          candidates: res.candidates.map((it) => ({ code: it['کد کالا'], name: it['نام کالا / خدمات'] })),
          nextQuestionFa: `چند کالا مشابه «${rawQ}» پیدا شد؛ کدام کالا مد نظرتان است؟`
        };
      }
      if (!res.best) return { ok: false, status: 'not_found', error: `کالای «${rawQ}» پیدا نشد.` };
      const found = res.best;
      const newPrice = parseAmt(args.new_unit_price);
      if (newPrice <= 0) return { ok: false, error: 'قیمت جدید باید بیشتر از صفر باشد.' };
      const oldPrice = parseAmt(found['قیمت واحد (تومان)']);
      const proposal = {
        intent: 'update_price',
        item: found,
        oldPrice,
        newPrice,
        date: today
      };
      const staged = cbs.onProposeAction ? cbs.onProposeAction(proposal) : { actionId: 'pending-local' };
      return {
        ok: true,
        status: 'pending_confirmation',
        action_id: staged?.actionId || '',
        itemName: found['نام کالا / خدمات'],
        beforePriceToman: oldPrice,
        afterPriceToman: newPrice,
        message: `پیشنهاد تغییر قیمت «${found['نام کالا / خدمات']}» از ${oldPrice.toLocaleString('fa-IR')} به ${newPrice.toLocaleString('fa-IR')} تومان آماده تایید است.`
      };
    }

    if (name === 'propose_add_customer') {
      const custName = String(args.name || '').trim();
      if (!custName) return { ok: false, error: 'نام مشتری الزامی است.' };
      const proposal = {
        intent: 'add_customer',
        name: custName,
        phone: toEnglishDigits(args.phone || '').trim(),
        initialBalance: Math.max(0, parseAmt(args.opening_balance)),
        date: today
      };
      const staged = cbs.onProposeAction ? cbs.onProposeAction(proposal) : { actionId: 'pending-local' };
      return {
        ok: true,
        status: 'pending_confirmation',
        action_id: staged?.actionId || '',
        name: custName,
        openingBalanceToman: proposal.initialBalance,
        message: `پیشنهاد افزودن مشتری «${custName}» آماده تایید است.`
      };
    }

    if (name === 'propose_delete_transaction') {
      const rawQ = String(args.row_index_or_query || '').trim();
      if (!rawQ) return { ok: false, error: 'شماره ردیف یا شرح تراکنش لازم است.' };
      let txIndex = -1;
      const numMatch = toEnglishDigits(rawQ).match(/^#?(\d+)$/);
      if (numMatch) {
        const idx = Number(numMatch[1]);
        if (idx >= 0 && idx < transactions.length) txIndex = idx;
      }
      if (txIndex === -1) {
        const nq = normalizeFa(rawQ);
        txIndex = transactions.findIndex((t) =>
          normalizeFa(t['نام مشتری'] || '').includes(nq) ||
          normalizeFa(t['توضیحات / شماره پیگیری'] || '').includes(nq)
        );
      }
      if (txIndex === -1) return { ok: false, error: `تراکنش «${rawQ}» پیدا نشد.` };
      const tx = transactions[txIndex];
      const proposal = {
        intent: 'delete_transaction',
        txIndex,
        transaction: tx,
        date: today
      };
      const staged = cbs.onProposeAction ? cbs.onProposeAction(proposal) : { actionId: 'pending-local' };
      return {
        ok: true,
        status: 'pending_confirmation',
        action_id: staged?.actionId || '',
        txIndex,
        customerName: tx['نام مشتری'] || '—',
        amountToman: parseAmt(tx['مبلغ (تومان)']),
        message: `پیشنهاد حذف تراکنش #${txIndex} (${tx['نام مشتری'] || ''} - ${parseAmt(tx['مبلغ (تومان)']).toLocaleString('fa-IR')} تومان) آماده تایید است.`
      };
    }

    if (name === 'confirm_pending_action') {
      if (!cbs.onConfirmAction) return { ok: false, error: 'هندلر تایید در دسترس نیست.' };
      const res = cbs.onConfirmAction(args.action_id || '');
      return res || { ok: false, error: 'هیچ عملیاتی در انتظار تایید نیست.' };
    }

    if (name === 'cancel_pending_action') {
      if (!cbs.onCancelAction) return { ok: false, error: 'هندلر لغو در دسترس نیست.' };
      const res = cbs.onCancelAction(args.action_id || '');
      return res || { ok: false, error: 'هیچ عملیاتی برای لغو یافت نشد.' };
    }

    // --- v15 FULL SITE AWARENESS & FILE INSPECTION TOOLS ---
    if (name === 'get_site_state') {
      const extras = cbs.getContextExtras ? cbs.getContextExtras() : {};
      const snap = (typeof window !== 'undefined' && window.AbanContext && window.AbanContext.getLiveSnapshot)
        ? window.AbanContext.getLiveSnapshot(appState, extras)
        : {
            activeTab: extras.activeTab || 'dashboard',
            customerCount: customers.length,
            itemCount: items.length,
            transactionCount: transactions.length,
            totalReceivables: customers.reduce((s, c) => s + Math.max(0, parseAmt(c['مانده بدهی فعلی (تومان)'])), 0),
            lastUploadedFile: extras.lastUploadedFile || null,
            activePendingAction: extras.activePendingAction || null
          };
      return {
        ok: true,
        activeTab: snap.activeTab,
        customerCount: snap.customerCount,
        itemCount: snap.itemCount,
        transactionCount: snap.transactionCount,
        totalReceivables: snap.totalReceivables,
        hasActivePendingAction: Boolean(snap.activePendingAction),
        lastUploadedFileMeta: snap.lastUploadedFile ? {
          fileName: snap.lastUploadedFile.fileName,
          docType: snap.lastUploadedFile.docType,
          rowCount: snap.lastUploadedFile.rowCount,
          totalAmount: snap.lastUploadedFile.totalAmount,
          pendingFileImport: snap.lastUploadedFile.pendingFileImport
        } : null
      };
    }

    if (name === 'get_last_uploaded_file') {
      const extras = cbs.getContextExtras ? cbs.getContextExtras() : {};
      const f = extras.lastUploadedFile || null;
      if (!f) return { ok: false, error: 'هنوز هیچ فایلی در این گفتگو آپلود نشده است.' };
      return {
        ok: true,
        fileName: f.fileName,
        docType: f.docType,
        rowCount: f.rowCount,
        totalAmount: f.totalAmount,
        duplicateCount: f.duplicateCount || 0,
        pendingFileImport: Boolean(f.pendingFileImport),
        flags: Array.isArray(f.flags) ? f.flags : [],
        rows: Array.isArray(f.rows) ? f.rows.slice(0, 25) : []
      };
    }

    if (name === 'get_recent_transactions') {
      const limit = Math.max(1, Math.min(30, Number(args.limit) || 10));
      const rawQ = String(args.customer_name || '').trim();
      let filtered = transactions;
      if (rawQ) {
        const custRes = await resolveLiveCustomer(rawQ, liveState);
        if (custRes.ambiguous) return buildAmbiguousCustomerResponse(rawQ, custRes.candidates);
        const targetNorm = custRes.best ? normalizeFa(custRes.best['نام مشتری'] || '') : normalizeFa(rawQ);
        filtered = transactions.filter((t) => normalizeFa(t['نام مشتری'] || '').includes(targetNorm));
      }
      const rows = filtered.slice(-limit).reverse().map((t) => ({
        date: toEnglishDigits(t['تاریخ'] || ''),
        customer: t['نام مشتری'] || '',
        type: t['نوع تراکنش'] || '',
        amountToman: parseAmt(t['مبلغ (تومان)']),
        note: String(t['توضیحات / شماره پیگیری'] || '').slice(0, 120)
      }));
      return { ok: true, count: rows.length, transactions: rows };
    }

    if (name === 'list_catalog_items') {
      const list = items.map((it) => ({
        code: it['کد کالا'] || '',
        name: it['نام کالا / خدمات'] || '',
        unit: it['واحد'] || 'عدد',
        priceToman: parseAmt(it['قیمت واحد (تومان)'])
      }));
      return { ok: true, count: list.length, items: list };
    }

    if (name === 'propose_import_pending_file') {
      const extras = cbs.getContextExtras ? cbs.getContextExtras() : {};
      const f = extras.lastUploadedFile || null;
      if (!f || !Array.isArray(f.rows) || !f.rows.length) {
        return { ok: false, error: 'فایل آماده‌ای برای ثبت وجود ندارد.' };
      }
      const importable = f.rows.filter((r) => !r.isDuplicate && parseAmt(r.amount) > 0);
      const proposal = {
        intent: 'import_file',
        fileName: f.fileName,
        rows: importable,
        rowCount: importable.length,
        totalAmount: importable.reduce((s, r) => s + parseAmt(r.amount), 0),
        date: today
      };
      const staged = cbs.onProposeAction ? cbs.onProposeAction(proposal) : { actionId: 'pending-file' };
      return {
        ok: true,
        status: 'pending_confirmation',
        action_id: staged?.actionId || '',
        fileName: f.fileName,
        importableCount: importable.length,
        totalAmountToman: proposal.totalAmount,
        message: `پیشنهاد ثبت ${importable.length} ردیف از فایل «${f.fileName}» آماده تایید است.`
      };
    }

    return { ok: false, error: `ابزار ناشناخته: ${name}` };
  }


  function pushContextUpdate(summaryText) {
    if (!session.ws || session.ws.readyState !== 1 || !session.setupDone) return false;
    const clean = String(summaryText || '').trim();
    if (!clean) return false;
    try {
      session.ws.send(JSON.stringify({
        clientContent: {
          turns: [{ role: 'user', parts: [{ text: clean }] }],
          turnComplete: false
        }
      }));
      return true;
    } catch (e) {
      return false;
    }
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
      const functionResponses = await Promise.all(
        msg.toolCall.functionCalls.map(async (fc) => ({
          id: fc.id,
          name: fc.name,
          response: await executeLiveTool(fc.name, fc.args || {}, appState)
        }))
      );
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
          const initialState = session.callbacks.getAppState ? session.callbacks.getAppState() : {};
          ws.send(JSON.stringify(buildSetupMessage(modelId, assistantName, { customers: initialState.customers || [] })));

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
    pushContextUpdate,
    getDebugStatus,
    // Exposed for deterministic Node multi-pass testing
    _handleServerMessage: handleServerMessage,
    _clearPlaybackQueue: clearPlaybackQueue,
    _runWatchdogTick: runWatchdogTick,
    _setTestSession: (patch) => { Object.assign(session, patch); }
  };
})();
