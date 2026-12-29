/**
 * Aban Collector Google Apps Script API Client
 * Supports Live Google Sheets Sync + Delivery & Note Updates + Graceful Local Demo Fallback
 */

window.AbanAPI = (function () {
  const DEFAULT_API_URL =
    'https://script.google.com/macros/s/AKfycbxFnwh00pHk5-H7skcroCSDIL0a9Y58ZnZdB6OYCXmm2LhN-r5gYBdhkpicvz_eS03V/exec';
  const DEFAULT_API_KEY = 'ABAN_2026_SECURE_KEY';
  const DEFAULT_PIN = '1405';

  // Groq Voice & Intent AI Assistant Endpoints (Key & Models read exclusively from localStorage)
  const GROQ_STORAGE_KEY = 'ABAN_GROQ_API_KEY';
  const GROQ_CHAT_MODEL_STORAGE_KEY = 'ABAN_GROQ_CHAT_MODEL';
  const GROQ_AUDIO_MODEL_STORAGE_KEY = 'ABAN_GROQ_AUDIO_MODEL';
  const AI_CUSTOM_NAME_STORAGE_KEY = 'ABAN_AI_CUSTOM_NAME';
  const AI_PROVIDER_STORAGE_KEY = 'ABAN_AI_PROVIDER';
  const GEMINI_STORAGE_KEY = 'ABAN_GEMINI_API_KEY';
  const GEMINI_TTS_ENABLED_KEY = 'aban_gemini_tts_enabled';
  const GEMINI_TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-2.5-flash-preview-tts'];
  const DEFAULT_GEMINI_TTS_VOICE = 'Kore';

  const GEMINI_MODEL_STORAGE_KEY = 'ABAN_GEMINI_MODEL';
  const DEFAULT_ASSISTANT_NAME = 'عمو حسابدار';
  const DEFAULT_GROQ_CHAT_MODEL = 'qwen/qwen3.8-27b';
  const FALLBACK_GROQ_CHAT_MODEL = 'openai/gpt-oss-120b';
  const GROQ_CURATED_CHAT_MODELS = ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
  const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
  const GEMINI_MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
  const DEFAULT_GROQ_AUDIO_MODEL = 'whisper-large-v3';
  const FALLBACK_GROQ_AUDIO_MODEL = 'whisper-large-v3-turbo';

  const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
  const GROQ_WHISPER_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
  const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
  const GROQ_WHISPER_PROMPT =
    'کلکتور، بالاتنه، مغزی، دنباله، تبدیل، درپوش کلکتور، عدد، فاکتور فروش، پیش‌فاکتور، واریزی، تسویه، هلو';
  const MAX_WHISPER_PROMPT_CHARS = 700;
  const MAX_WHISPER_PROMPT_UTF8_BYTES = 750;

  function getGroqApiKey() {
    return localStorage.getItem(GROQ_STORAGE_KEY)?.trim() || '';
  }

  function saveGroqApiKey(rawKey) {
    const trimmed = String(rawKey || '').trim();
    if (!trimmed) {
      localStorage.removeItem(GROQ_STORAGE_KEY);
      return '';
    }
    localStorage.setItem(GROQ_STORAGE_KEY, trimmed);
    return trimmed;
  }

  function clearGroqApiKey() {
    localStorage.removeItem(GROQ_STORAGE_KEY);
  }

  function getGroqChatModel() {
    return localStorage.getItem(GROQ_CHAT_MODEL_STORAGE_KEY)?.trim() || DEFAULT_GROQ_CHAT_MODEL;
  }

  function saveGroqChatModel(modelId) {
    const trimmed = String(modelId || '').trim();
    if (!trimmed) {
      localStorage.removeItem(GROQ_CHAT_MODEL_STORAGE_KEY);
      return DEFAULT_GROQ_CHAT_MODEL;
    }
    localStorage.setItem(GROQ_CHAT_MODEL_STORAGE_KEY, trimmed);
    return trimmed;
  }

  function getGroqAudioModel() {
    return localStorage.getItem(GROQ_AUDIO_MODEL_STORAGE_KEY)?.trim() || DEFAULT_GROQ_AUDIO_MODEL;
  }

  function saveGroqAudioModel(modelId) {
    const trimmed = String(modelId || '').trim();
    if (!trimmed) {
      localStorage.removeItem(GROQ_AUDIO_MODEL_STORAGE_KEY);
      return DEFAULT_GROQ_AUDIO_MODEL;
    }
    localStorage.setItem(GROQ_AUDIO_MODEL_STORAGE_KEY, trimmed);
    return trimmed;
  }

  function getAssistantName() {
    return localStorage.getItem(AI_CUSTOM_NAME_STORAGE_KEY)?.trim() || DEFAULT_ASSISTANT_NAME;
  }

  function saveAssistantName(name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) {
      localStorage.removeItem(AI_CUSTOM_NAME_STORAGE_KEY);
      return DEFAULT_ASSISTANT_NAME;
    }
    localStorage.setItem(AI_CUSTOM_NAME_STORAGE_KEY, trimmed);
    return trimmed;
  }

  function getAiProvider() {
    const p = localStorage.getItem(AI_PROVIDER_STORAGE_KEY)?.trim();
    return p === 'gemini' ? 'gemini' : 'groq';
  }

  function saveAiProvider(provider) {
    const clean = provider === 'gemini' ? 'gemini' : 'groq';
    localStorage.setItem(AI_PROVIDER_STORAGE_KEY, clean);
    return clean;
  }

  function getGeminiApiKey() {
    return localStorage.getItem(GEMINI_STORAGE_KEY)?.trim() || '';
  }

  function saveGeminiApiKey(rawKey) {
    const trimmed = String(rawKey || '').trim();
    if (!trimmed) {
      localStorage.removeItem(GEMINI_STORAGE_KEY);
      return '';
    }
    localStorage.setItem(GEMINI_STORAGE_KEY, trimmed);
    return trimmed;
  }

  function clearGeminiApiKey() {
    localStorage.removeItem(GEMINI_STORAGE_KEY);
  }

  function getGeminiModel() {
    return localStorage.getItem(GEMINI_MODEL_STORAGE_KEY)?.trim() || DEFAULT_GEMINI_MODEL;
  }

  function saveGeminiModel(modelId) {
    const trimmed = String(modelId || '').trim();
    if (!trimmed) {
      localStorage.removeItem(GEMINI_MODEL_STORAGE_KEY);
      return DEFAULT_GEMINI_MODEL;
    }
    localStorage.setItem(GEMINI_MODEL_STORAGE_KEY, trimmed);
    return trimmed;
  }

  function utf8ByteLength(str) {
    try {
      if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
    } catch (e) {}
    return unescape(encodeURIComponent(String(str || ''))).length;
  }

  function fitsWhisperLimit(str) {
    return str.length <= MAX_WHISPER_PROMPT_CHARS && utf8ByteLength(str) <= MAX_WHISPER_PROMPT_UTF8_BYTES;
  }

  function trimWhisperPromptSafely(str) {
    let out = String(str || '').trim();
    if (fitsWhisperLimit(out)) return out;
    // Trim cleanly at comma boundaries first so no Persian word is cut in half
    while (!fitsWhisperLimit(out) && out.includes('،')) {
      out = out.slice(0, out.lastIndexOf('،')).trim();
    }
    while (!fitsWhisperLimit(out) && out.length > 0) {
      out = out.slice(0, -1).trim();
    }
    return out;
  }

  function buildDynamicWhisperPrompt({ customers = [], items = [] } = {}) {
    let prompt = trimWhisperPromptSafely(GROQ_WHISPER_PROMPT);

    const extras = [];
    for (const c of customers.slice(0, 20)) {
      const name = String(c['نام مشتری'] || '').trim();
      if (name) extras.push(name);
    }
    for (const it of items.slice(0, 20)) {
      const name = String(it['نام کالا / خدمات'] || '').trim();
      if (name) extras.push(name);
    }

    for (const token of extras) {
      const candidate = `${prompt}، ${token}`;
      if (!fitsWhisperLimit(candidate)) break;
      prompt = candidate;
    }

    return trimWhisperPromptSafely(prompt);
  }

  const STORAGE_KEYS = {
    URL: 'aban_api_url',
    KEY: 'aban_api_key',
    PIN: 'aban_security_pin',
    FORCE_DEMO: 'aban_force_demo',
    DEMO_DATA: 'aban_demo_data_v2',
    TX_OVERRIDES: 'aban_tx_overrides_v2'
  };

  function sanitizeUrl(url) {
    if (!url) return '';
    return String(url).trim().replace(/[`'"]+$/g, '').replace(/^[`'"]+/g, '').trim();
  }

  function ensureInitialConfig() {
    if (localStorage.getItem(STORAGE_KEYS.URL) === null) {
      localStorage.setItem(STORAGE_KEYS.URL, DEFAULT_API_URL);
    } else {
      const cleaned = sanitizeUrl(localStorage.getItem(STORAGE_KEYS.URL));
      localStorage.setItem(STORAGE_KEYS.URL, cleaned);
    }
    if (localStorage.getItem(STORAGE_KEYS.KEY) === null) {
      localStorage.setItem(STORAGE_KEYS.KEY, DEFAULT_API_KEY);
    }
    if (localStorage.getItem(STORAGE_KEYS.PIN) === null) {
      localStorage.setItem(STORAGE_KEYS.PIN, DEFAULT_PIN);
    }
  }

  ensureInitialConfig();

  function getConfig() {
    return {
      apiUrl: sanitizeUrl(localStorage.getItem(STORAGE_KEYS.URL) ?? DEFAULT_API_URL),
      apiKey: (localStorage.getItem(STORAGE_KEYS.KEY) ?? DEFAULT_API_KEY).trim(),
      pin: (localStorage.getItem(STORAGE_KEYS.PIN) || DEFAULT_PIN).trim(),
      forceDemo: localStorage.getItem(STORAGE_KEYS.FORCE_DEMO) === 'true'
    };
  }

  function saveConfig({ apiUrl, apiKey, pin, forceDemo }) {
    if (apiUrl !== undefined) {
      localStorage.setItem(STORAGE_KEYS.URL, sanitizeUrl(apiUrl));
    }
    if (apiKey !== undefined) {
      localStorage.setItem(STORAGE_KEYS.KEY, String(apiKey).trim());
    }
    if (pin !== undefined && String(pin).trim().length >= 3) {
      localStorage.setItem(STORAGE_KEYS.PIN, AbanData.toEnglishDigits(String(pin).trim()));
    }
    if (forceDemo !== undefined) {
      localStorage.setItem(STORAGE_KEYS.FORCE_DEMO, forceDemo ? 'true' : 'false');
    }
    return getConfig();
  }

  // Transaction signature for resilient local persistence across reloads
  function makeTxKey(txOrMeta) {
    const idx = typeof txOrMeta._rowIndex === 'number' ? txOrMeta._rowIndex : (txOrMeta.rowIndex ?? '');
    const date = AbanData.toEnglishDigits(String(txOrMeta['تاریخ'] ?? txOrMeta.date ?? '')).trim();
    const cust = String(txOrMeta['نام مشتری'] ?? txOrMeta.customerName ?? '').trim();
    const amt = AbanData.parseAmount(txOrMeta['مبلغ (تومان)'] ?? txOrMeta.amount ?? 0);
    return `${idx}::${date}::${cust}::${amt}`;
  }

  function loadTxOverrides() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.TX_OVERRIDES);
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  function saveTxOverride(key, patch) {
    const map = loadTxOverrides();
    map[key] = { ...(map[key] || {}), ...patch };
    localStorage.setItem(STORAGE_KEYS.TX_OVERRIDES, JSON.stringify(map));
  }

  function applyOverridesToTransactions(transactions) {
    const map = loadTxOverrides();
    return transactions.map((tx, idx) => {
      const normalized = { ...tx, _rowIndex: typeof tx._rowIndex === 'number' ? tx._rowIndex : idx };
      const key = makeTxKey(normalized);
      const ov = map[key];
      if (!ov) return normalized;

      let desc = normalized['توضیحات / شماره پیگیری'] || '';
      if (ov.appendedNotes && Array.isArray(ov.appendedNotes)) {
        ov.appendedNotes.forEach((noteStr) => {
          if (!desc.includes(noteStr)) {
            desc = desc ? `${desc} | ${noteStr}` : noteStr;
          }
        });
      }
      if (ov.delivered && !/\[تحویل داده شد/.test(desc)) {
        desc = AbanData.buildDeliveredDescription(desc, ov.deliveryTimestamp);
      }
      return {
        ...normalized,
        'توضیحات / شماره پیگیری': desc,
        'وضعیت تحویل': ov.delivered ? 'تحویل داده شد' : normalized['وضعیت تحویل']
      };
    });
  }

  function resetDemoStorage() {
    localStorage.removeItem(STORAGE_KEYS.TX_OVERRIDES);
    const fresh = AbanData.normalizeDataset(AbanData.getDemoDataset());
    localStorage.setItem(STORAGE_KEYS.DEMO_DATA, JSON.stringify(fresh));
    return fresh;
  }

  function loadDemoStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.DEMO_DATA);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.customers) && Array.isArray(parsed.items)) {
          const norm = AbanData.normalizeDataset(parsed);
          norm.transactions = applyOverridesToTransactions(norm.transactions);
          return norm;
        }
      }
    } catch (e) {
      // Ignore corrupt storage
    }
    return resetDemoStorage();
  }

  function saveDemoStorage(dataset) {
    localStorage.setItem(STORAGE_KEYS.DEMO_DATA, JSON.stringify(dataset));
  }

  function findDemoTransaction(demo, { rowIndex, date, customerName, amount }) {
    const cleanDate = AbanData.toEnglishDigits(String(date || '')).trim();
    const cleanAmount = AbanData.parseAmount(amount);

    if (typeof rowIndex === 'number' && demo.transactions[rowIndex]) {
      const candidate = demo.transactions[rowIndex];
      if (
        candidate['نام مشتری'] === customerName &&
        AbanData.parseAmount(candidate['مبلغ (تومان)']) === cleanAmount
      ) {
        return candidate;
      }
    }

    // Fallback search from latest to oldest
    for (let i = demo.transactions.length - 1; i >= 0; i--) {
      const t = demo.transactions[i];
      if (
        t['نام مشتری'] === customerName &&
        AbanData.parseAmount(t['مبلغ (تومان)']) === cleanAmount &&
        (!cleanDate || AbanData.toEnglishDigits(t['تاریخ']) === cleanDate)
      ) {
        return t;
      }
    }
    return null;
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 9500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        ...options,
        redirect: 'follow',
        signal: controller.signal
      });
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  async function callRemote(action, payload = {}) {
    const { apiUrl, apiKey, forceDemo } = getConfig();
    if (forceDemo || !apiUrl || !/^https?:\/\//i.test(apiUrl)) {
      throw new Error('DEMO_MODE_ACTIVE');
    }

    const requestBody = {
      key: apiKey,
      action,
      ...payload
    };

    try {
      const res = await fetchWithTimeout(apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8'
        },
        body: JSON.stringify(requestBody)
      });

      if (res.ok) {
        const text = await res.text();
        const json = safeParseJson(text, 'پاسخ نامعتبر از وب‌سرویس گوگل شیت دریافت شد.');
        if (json && (json.status === 'ok' || json.success === true || json.customers || json.data)) {
          return json.data && json.data.customers ? { status: 'ok', ...json.data } : json;
        }
        if (json && json.error) {
          throw new Error(json.error);
        }
      }
    } catch (postErr) {
      if (postErr && String(postErr.message || '').includes('عملیات ناشناخته')) {
        throw postErr;
      }
      const params = new URLSearchParams();
      Object.entries(requestBody).forEach(([k, v]) => {
        if (v !== undefined && v !== null) {
          params.set(k, String(v));
        }
      });
      const sep = apiUrl.includes('?') ? '&' : '?';
      const resGet = await fetchWithTimeout(`${apiUrl}${sep}${params.toString()}`, {
        method: 'GET'
      });

      if (!resGet.ok) {
        throw postErr || new Error(`HTTP ${resGet.status}`);
      }
      const text = await resGet.text();
      const json = safeParseJson(text, 'پاسخ نامعتبر یا ناقص از وب‌سرویس گوگل شیت دریافت شد.');
      if (json && (json.status === 'ok' || json.success === true || json.customers || json.data)) {
        return json.data && json.data.customers ? { status: 'ok', ...json.data } : json;
      }
      throw new Error(json?.error || json?.message || 'پاسخ نامعتبر از وب‌سرویس گوگل شیت');
    }

    throw new Error('عدم ارتباط با وب‌سرویس');
  }

  // API 1: getAll
  async function getAll() {
    try {
      const result = await callRemote('getAll');
      const dataset = AbanData.normalizeDataset(result);
      dataset.transactions = applyOverridesToTransactions(dataset.transactions);
      return {
        mode: 'live',
        status: 'ok',
        ...dataset
      };
    } catch (err) {
      const demo = loadDemoStorage();
      return {
        mode: 'demo',
        status: 'ok',
        reason: err?.message || 'API_UNAVAILABLE',
        ...demo
      };
    }
  }

  // API 2: updateItemPrice
  async function updateItemPrice({ code, price, date }) {
    const cleanPrice = AbanData.parseAmount(price);
    const cleanDate = date || AbanData.getTodayJalali();

    try {
      const remote = await callRemote('updateItemPrice', {
        code,
        price: cleanPrice,
        date: cleanDate
      });
      return { mode: 'live', status: 'ok', remote };
    } catch (err) {
      const demo = loadDemoStorage();
      const target = demo.items.find((i) => i['کد کالا'] === code);
      if (target) {
        target['قیمت واحد (تومان)'] = cleanPrice;
        target['تاریخ آخرین تغییر قیمت'] = cleanDate;
      }
      saveDemoStorage(demo);
      return { mode: 'demo', status: 'ok', reason: err?.message };
    }
  }

  // API 3: addItem
  async function addItem({ name, unit, price, date, isHoleBased = false, variants = null }, currentItems = []) {
    const cleanPrice = AbanData.parseAmount(price);
    const cleanDate = date || AbanData.getTodayJalali();
    const cleanUnit = String(unit || 'عدد').trim() || 'عدد';

    const pool = currentItems.length ? currentItems : loadDemoStorage().items;
    const maxNum = pool.reduce((max, item) => {
      const m = String(item['کد کالا'] || '').match(/(\d+)/);
      return m ? Math.max(max, Number(m[1])) : max;
    }, 100);
    const generatedCode = `P-${maxNum + 1}`;

    const newItemObj = {
      'کد کالا': generatedCode,
      'نام کالا / خدمات': String(name).trim(),
      'واحد': cleanUnit,
      'قیمت واحد (تومان)': cleanPrice,
      'تاریخ آخرین تغییر قیمت': cleanDate
    };

    try {
      const remotePayload = {
        code: generatedCode,
        name: newItemObj['نام کالا / خدمات'],
        unit: cleanUnit,
        price: cleanPrice,
        date: cleanDate,
        isHoleBased: Boolean(isHoleBased)
      };
      if (Array.isArray(variants) && variants.length > 0) {
        remotePayload.variants = variants;
        remotePayload.variantsJson = JSON.stringify(variants);
      }
      const remote = await callRemote('addItem', remotePayload);
      if (remote && remote.code) {
        newItemObj['کد کالا'] = remote.code;
      }
      return { mode: 'live', status: 'ok', item: newItemObj, remote };
    } catch (err) {
      const demo = loadDemoStorage();
      demo.items.push(newItemObj);
      saveDemoStorage(demo);
      return { mode: 'demo', status: 'ok', item: newItemObj, reason: err?.message };
    }
  }

  // API 4: addCustomer
  async function addCustomer({ name, phone, initialBalance, date }, currentCustomers = []) {
    const cleanBalance = AbanData.parseAmount(initialBalance);
    const cleanDate = date || AbanData.getTodayJalali();
    const cleanPhone = AbanData.toEnglishDigits(String(phone || '').trim());

    const pool = currentCustomers.length ? currentCustomers : loadDemoStorage().customers;
    const maxNum = pool.reduce((max, cust) => {
      const m = String(cust['کد مشتری'] || '').match(/(\d+)/);
      return m ? Math.max(max, Number(m[1])) : max;
    }, 100);
    const generatedCode = `C-${maxNum + 1}`;

    const newCustomerObj = {
      'کد مشتری': generatedCode,
      'نام مشتری': String(name).trim(),
      'شماره تماس': cleanPhone,
      'مانده بدهی فعلی (تومان)': cleanBalance,
      'تاریخ آخرین تراکنش': cleanDate
    };

    try {
      const remote = await callRemote('addCustomer', {
        code: generatedCode,
        name: newCustomerObj['نام مشتری'],
        phone: cleanPhone,
        initialBalance: cleanBalance,
        date: cleanDate
      });
      if (remote && remote.code) {
        newCustomerObj['کد مشتری'] = remote.code;
      }
      return { mode: 'live', status: 'ok', customer: newCustomerObj, remote };
    } catch (err) {
      const demo = loadDemoStorage();
      demo.customers.push(newCustomerObj);
      if (cleanBalance > 0) {
        demo.transactions.push({
          _rowIndex: demo.transactions.length,
          'تاریخ': cleanDate,
          'نام مشتری': newCustomerObj['نام مشتری'],
          'نوع تراکنش': 'مانده اول دوره',
          'مبلغ (تومان)': cleanBalance,
          'مانده قبلی': 0,
          'مانده جدید': cleanBalance,
          'توضیحات / شماره پیگیری': 'ثبت مانده بدهی اولیه هنگام تعریف مشتری'
        });
      }
      saveDemoStorage(demo);
      return { mode: 'demo', status: 'ok', customer: newCustomerObj, reason: err?.message };
    }
  }

  // API 5: recordTransaction (includes immutable invoice itemsSnapshot in state, localStorage & remote Apps Script payload)
  async function recordTransaction(
    { customerCode, type, amount, description, date, invoiceNo = '', itemsSnapshot = null },
    currentState = null
  ) {
    const cleanAmount = AbanData.parseAmount(amount);
    const cleanDate = date || AbanData.getTodayJalali();
    const cleanType = String(type || 'فاکتور فروش').trim();
    const cleanDesc = String(description || '').trim();
    const cleanSnapshot = Array.isArray(itemsSnapshot) && itemsSnapshot.length > 0 ? itemsSnapshot : null;

    const isPayment =
      cleanType.includes('دریافت') ||
      cleanType.includes('واریز') ||
      cleanType.includes('تسویه') ||
      cleanType.includes('بستانکار') ||
      cleanType.includes('برگشت');

    const stateRef = currentState || loadDemoStorage();
    const customerRef = stateRef.customers.find((c) => c['کد مشتری'] === customerCode);
    const prevBalance = customerRef ? AbanData.parseAmount(customerRef['مانده بدهی فعلی (تومان)']) : 0;
    const newBalance = isPayment ? prevBalance - cleanAmount : prevBalance + cleanAmount;

    const txRecord = {
      _rowIndex: stateRef.transactions ? stateRef.transactions.length : 0,
      'تاریخ': cleanDate,
      'نام مشتری': customerRef ? customerRef['نام مشتری'] : customerCode,
      'نوع تراکنش': cleanType,
      'مبلغ (تومان)': cleanAmount,
      'مانده قبلی': prevBalance,
      'مانده جدید': newBalance,
      'توضیحات / شماره پیگیری': cleanDesc,
      itemsSnapshot: cleanSnapshot
    };

    if (invoiceNo && cleanSnapshot && typeof AbanData.saveInvoiceSnapshot === 'function') {
      AbanData.saveInvoiceSnapshot(invoiceNo, cleanSnapshot, { totalAmount: cleanAmount });
    }

    try {
      const remotePayload = {
        customerCode,
        type: cleanType,
        amount: cleanAmount,
        description: cleanDesc,
        date: cleanDate
      };
      if (invoiceNo) remotePayload.invoiceNo = String(invoiceNo);
      if (cleanSnapshot) {
        remotePayload.itemsSnapshot = cleanSnapshot;
        remotePayload.itemsJson = JSON.stringify(cleanSnapshot);
      }
      const remote = await callRemote('recordTransaction', remotePayload);
      return {
        mode: 'live',
        status: 'ok',
        transaction: txRecord,
        newBalance,
        remote
      };
    } catch (err) {
      const demo = loadDemoStorage();
      const demoCust = demo.customers.find((c) => c['کد مشتری'] === customerCode);
      if (demoCust) {
        const pBal = AbanData.parseAmount(demoCust['مانده بدهی فعلی (تومان)']);
        const nBal = isPayment ? pBal - cleanAmount : pBal + cleanAmount;
        demoCust['مانده بدهی فعلی (تومان)'] = nBal;
        demoCust['تاریخ آخرین تراکنش'] = cleanDate;
        txRecord['نام مشتری'] = demoCust['نام مشتری'];
        txRecord['مانده قبلی'] = pBal;
        txRecord['مانده جدید'] = nBal;
      }
      txRecord._rowIndex = demo.transactions.length;
      demo.transactions.push(txRecord);
      saveDemoStorage(demo);
      return {
        mode: 'demo',
        status: 'ok',
        transaction: txRecord,
        newBalance: txRecord['مانده جدید'],
        reason: err?.message
      };
    }
  }

  // API 5B: deleteTransaction (removes invoice from local state/demo storage & Google Apps Script)
  async function deleteTransaction(
    { invoiceNo = '', rowIndex, customerCode = '', customerName = '', amount = 0, date = '', description = '', wasDebtor = false },
    currentState = null
  ) {
    const cleanAmount = AbanData.parseAmount(amount);
    const cleanDate = AbanData.toEnglishDigits(String(date || '')).trim();
    const cleanInvNo = AbanData.toEnglishDigits(String(invoiceNo || '').replace(/^#|^INV-/i, '')).trim();

    if (cleanInvNo) {
      if (typeof AbanData.deleteInvoiceSnapshot === 'function') AbanData.deleteInvoiceSnapshot(cleanInvNo);
      if (typeof AbanData.markInvoiceDeleted === 'function') AbanData.markInvoiceDeleted(cleanInvNo);
    }

    let remoteMode = 'demo';
    try {
      const remote = await callRemote('deleteTransaction', {
        invoiceNo: cleanInvNo,
        rowIndex,
        customerCode,
        customerName,
        amount: cleanAmount,
        date: cleanDate,
        description
      });
      remoteMode = 'live';
      return { mode: remoteMode, status: 'ok', remote };
    } catch (err) {
      // If remote deleteTransaction isn't deployed or demo mode is active, update local demo storage cleanly
      const demo = loadDemoStorage();
      const idxToRemove = demo.transactions.findIndex((t, idx) => {
        if (cleanInvNo && AbanData.extractInvoiceCode(t, idx).replace(/^#|^INV-/i, '') === cleanInvNo) return true;
        return (
          t['نام مشتری'] === customerName &&
          AbanData.parseAmount(t['مبلغ (تومان)']) === cleanAmount &&
          (!cleanDate || AbanData.formatShortJalaliDate(t['تاریخ'] || '', false) === cleanDate)
        );
      });
      if (idxToRemove >= 0) {
        demo.transactions.splice(idxToRemove, 1);
      }
      if (wasDebtor && cleanAmount > 0) {
        const demoCust = demo.customers.find(
          (c) => (customerCode && c['کد مشتری'] === customerCode) || c['نام مشتری'] === customerName
        );
        if (demoCust) {
          const cur = AbanData.parseAmount(demoCust['مانده بدهی فعلی (تومان)']);
          demoCust['مانده بدهی فعلی (تومان)'] = Math.max(0, cur - cleanAmount);
        }
      }
      saveDemoStorage(demo);
      return { mode: 'demo', status: 'ok', reason: err?.message };
    }
  }

  // API 6: updateTransactionDelivery (Also compatible with action: "updateTransaction")
  async function updateTransactionDelivery({
    rowIndex,
    date,
    customerName,
    type,
    amount,
    previousDescription,
    timestamp
  }) {
    const cleanAmount = AbanData.parseAmount(amount);
    const cleanDate = AbanData.toEnglishDigits(String(date || '')).trim();
    const deliveryTs = timestamp || AbanData.getNowJalaliTimestamp();
    const updatedDescription = AbanData.buildDeliveredDescription(previousDescription, deliveryTs);

    // Always persist locally in override store + demo storage so offline/unupdated backends never lose delivery state
    const txKey = makeTxKey({ rowIndex, date: cleanDate, customerName, amount: cleanAmount });
    saveTxOverride(txKey, {
      delivered: true,
      deliveryTimestamp: deliveryTs
    });

    const demo = loadDemoStorage();
    const targetDemoTx = findDemoTransaction(demo, { rowIndex, date: cleanDate, customerName, amount: cleanAmount });
    if (targetDemoTx) {
      targetDemoTx['توضیحات / شماره پیگیری'] = updatedDescription;
      targetDemoTx['وضعیت تحویل'] = 'تحویل داده شد';
      saveDemoStorage(demo);
    }

    const remotePayload = {
      rowIndex,
      sheetRow: typeof rowIndex === 'number' ? rowIndex + 2 : undefined,
      date: cleanDate,
      customerName,
      type: type || 'فاکتور فروش',
      amount: cleanAmount,
      deliveryStatus: 'تحویل داده شد',
      deliveryTimestamp: deliveryTs,
      description: updatedDescription,
      updatedDescription
    };

    try {
      let remote;
      try {
        remote = await callRemote('updateTransactionDelivery', remotePayload);
      } catch (firstErr) {
        // Fallback to `updateTransaction` alias if backend uses that action name
        remote = await callRemote('updateTransaction', remotePayload);
      }
      return {
        mode: 'live',
        status: 'ok',
        updatedDescription,
        deliveryTimestamp: deliveryTs,
        remote
      };
    } catch (err) {
      const isForcedOrOffline = getConfig().forceDemo || !getConfig().apiUrl;
      return {
        mode: isForcedOrOffline ? 'demo' : 'demo',
        status: 'ok',
        updatedDescription,
        deliveryTimestamp: deliveryTs,
        reason: err?.message
      };
    }
  }

  // API 7: updateTransactionNote -> appends note to `توضیحات / شماره پیگیری`
  async function updateTransactionNote({
    rowIndex,
    date,
    customerName,
    type,
    amount,
    previousDescription,
    note,
    noteDate
  }) {
    const cleanAmount = AbanData.parseAmount(amount);
    const cleanDate = AbanData.toEnglishDigits(String(date || '')).trim();
    const cleanNote = String(note || '').trim();
    const d = noteDate || AbanData.getTodayJalali();
    const noteSegment = `یادداشت (${AbanData.toPersianDigits(d)}): ${cleanNote}`;
    const updatedDescription = AbanData.appendNoteToDescription(previousDescription, cleanNote, d);

    // Persist locally in override store + demo storage
    const txKey = makeTxKey({ rowIndex, date: cleanDate, customerName, amount: cleanAmount });
    const existingOv = loadTxOverrides()[txKey] || {};
    const prevNotes = Array.isArray(existingOv.appendedNotes) ? existingOv.appendedNotes : [];
    saveTxOverride(txKey, {
      appendedNotes: [...prevNotes, noteSegment]
    });

    const demo = loadDemoStorage();
    const targetDemoTx = findDemoTransaction(demo, { rowIndex, date: cleanDate, customerName, amount: cleanAmount });
    if (targetDemoTx) {
      targetDemoTx['توضیحات / شماره پیگیری'] = updatedDescription;
      saveDemoStorage(demo);
    }

    const remotePayload = {
      rowIndex,
      sheetRow: typeof rowIndex === 'number' ? rowIndex + 2 : undefined,
      date: cleanDate,
      customerName,
      type: type || 'فاکتور فروش',
      amount: cleanAmount,
      note: cleanNote,
      noteSegment,
      description: updatedDescription,
      updatedDescription
    };

    try {
      const remote = await callRemote('updateTransactionNote', remotePayload);
      return {
        mode: 'live',
        status: 'ok',
        updatedDescription,
        remote
      };
    } catch (err) {
      return {
        mode: 'demo',
        status: 'ok',
        updatedDescription,
        reason: err?.message
      };
    }
  }

  // =========================================================================
  // GROQ AI VOICE TRANSCRIPTION, INTENT PARSING & CONNECTION TEST
  // =========================================================================
  async function testGroqConnection(optionalKey) {
    const key = String(optionalKey !== undefined ? optionalKey : getGroqApiKey()).trim();
    if (!key) {
      return { ok: false, status: 0, message: 'کلید Groq API وارد نشده است.' };
    }

    let res;
    try {
      res = await fetchWithTimeout(
        GROQ_MODELS_URL,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${key}`
          }
        },
        15000
      );
    } catch (netErr) {
      return {
        ok: false,
        status: 0,
        message: 'خطای شبکه یا عدم دسترسی به سرور Groq. اتصال اینترنت/فیلترشکن را بررسی کنید.'
      };
    }

    if (res.ok) {
      let chatModels = [];
      let audioModels = [];
      try {
        const json = await res.json();
        const rawList = Array.isArray(json?.data) ? json.data : [];
        const ids = rawList
          .map((m) => String(m?.id || '').trim())
          .filter(Boolean)
          .sort((a, b) => a.localeCompare(b));

        audioModels = ids.filter((id) => /whisper|tts|audio|orpheus|playai/i.test(id));
        chatModels = ids.filter((id) => !/whisper|tts|audio|orpheus|playai/i.test(id));
      } catch (e) {
        // Non-fatal if JSON body is unexpected
      }

      return {
        ok: true,
        status: res.status,
        models: chatModels,
        audioModels,
        message: 'اتصال برقرار است و کلید معتبر میباشد ✅'
      };
    }
    if (res.status === 401) {
      return { ok: false, status: 401, message: 'کلید نامعتبر یا منقضی است (کد 401) ❌' };
    }
    return {
      ok: false,
      status: res.status,
      message: `خطا در بررسی کلید (کد ${res.status})`
    };
  }

  async function transcribeAudioWithGroq(audioBlob, filename = 'recording.webm', { customers = [], items = [] } = {}) {
    const key = getGroqApiKey();
    if (!key) {
      throw new Error('GROQ_KEY_MISSING');
    }
    if (!audioBlob || audioBlob.size === 0) {
      throw new Error('فایل صوتی خالی است. لطفاً مجدداً ضبط کنید.');
    }

    const promptText = buildDynamicWhisperPrompt({ customers, items });
    const primaryModel = getGroqAudioModel();
    const modelsToTry =
      primaryModel === FALLBACK_GROQ_AUDIO_MODEL
        ? [primaryModel]
        : [primaryModel, FALLBACK_GROQ_AUDIO_MODEL];

    let lastErr = null;
    for (let i = 0; i < modelsToTry.length; i += 1) {
      const modelId = modelsToTry[i];
      const formData = new FormData();
      formData.append('file', audioBlob, filename);
      formData.append('model', modelId);
      formData.append('language', 'fa');
      formData.append('temperature', '0');
      const safePrompt = trimWhisperPromptSafely(promptText);
      formData.append('prompt', safePrompt);

      let res;
      try {
        res = await fetchWithTimeout(
          GROQ_WHISPER_URL,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${key}`
            },
            body: formData
          },
          30000
        );
      } catch (netErr) {
        throw new Error('عدم ارتباط با سرویس تبدیل صوت به متن (Groq Whisper). اینترنت یا دسترسی شبکه را بررسی کنید.');
      }

      if (!res.ok) {
        let detail = '';
        try {
          const errJson = await res.json();
          detail = errJson?.error?.message || '';
        } catch (e) {}
        if (res.status === 401) {
          throw new Error('کلید Groq API نامعتبر یا منقضی است (کد 401). لطفاً از آیکون ⚙️ کلید معتبر وارد کنید.');
        }
        const canFallback = i < modelsToTry.length - 1 && (res.status === 400 || res.status === 404 || res.status === 503);
        lastErr = new Error(`خطا در تبدیل صوت به متن (کد ${res.status})${detail ? ': ' + detail : ''}`);
        if (canFallback) continue;
        throw lastErr;
      }

      const data = await res.json();
      const text = String(data?.text || '').trim();
      if (!text) {
        throw new Error('صدایی تشخیص داده نشد. لطفاً واضح‌تر صحبت کنید.');
      }
      return text;
    }

    throw lastErr || new Error('خطا در تبدیل صوت به متن.');
  }

  function buildAccountingSystemPrompt({ customers = [], items = [], liveSnapshot = null } = {}) {
    const assistantName = getAssistantName();
    const compactCustomers = customers.map((c) => ({
      code: c['کد مشتری'],
      name: c['نام مشتری'],
      phone: c['شماره تماس'] || '',
      debt: AbanData.parseAmount(c['مانده بدهی فعلی (تومان)'])
    }));

    const compactItems = items.map((it) => ({
      code: it['کد کالا'],
      name: it['نام کالا / خدمات'],
      unit: it['واحد'],
      price: AbanData.parseAmount(it['قیمت واحد (تومان)'])
    }));

    const snap = liveSnapshot || (typeof window !== 'undefined' && window.AbanContext ? window.AbanContext.getLiveSnapshot() : null);
    const liveContextBlock = (snap && typeof window !== 'undefined' && window.AbanContext)
      ? window.AbanContext.formatSnapshotForPrompt(snap)
      : '';
    return [
      `You are "${assistantName}", a sharp, friendly Persian accounting assistant for "آبان کلکتور".`,
      'Return ONLY a valid JSON object matching one of the schemas below. NEVER calculate line totals, invoice totals, or balances yourself—extract structured fields only; deterministic JS calculates all math.',
      'Convert Persian spoken amounts to integer Toman (e.g. "۱۵ میلیون" -> 15000000, "۲۲۰ هزار" -> 220000, "۲ و نیم میلیون" -> 2500000).',
      'OFFICIAL PRODUCTS (unit is always "عدد"; do NOT invent sizes or hole counts): کلکتور، بالاتنه، مغزی، دنباله، تبدیل، درپوش کلکتور.',
      'CUSTOMER MATCHING: Ignore honorifics/prefixes (آقای، اقای، آقا، جناب، خانم، حاج، مهندس، فروشگاه، شرکت) and Arabic/Persian letter variants (ي/ی، ك/ک، آ/ا، ة/ه، ZWNJ). Match by code, main name, or text inside parentheses (e.g. "عابدانی" or "مهر اتصال" -> "جناب عابدانی (مهر اتصال)"). NEVER deny a real customer exists if they appear in LIVE_CUSTOMERS, and NEVER guess between two similar customers (e.g. "علی رسایی" vs "علی رسولی")—pass the raw customerName so the deterministic middleware disambiguates.',
      'Allowed intents: "invoice", "proforma", "payment", "update_price", "add_customer", "add_item", "audit_ledger", "daily_briefing", "customer_ledger", "add_reminder", "list_reminders", "complete_reminder", "query".',
      '',
      'JSON Schemas:',
      '1) invoice / proforma: { "intent": "invoice"|"proforma", "customerCode": "C-xxx or empty", "customerName": "string", "lines": [{ "itemCode": "P-xxx or empty", "itemName": "official product name", "qty": number_or_null, "unit_price_override": number_or_null }], "discount": 0, "shipping": 0, "note": "" }',
      '2) payment: { "intent": "payment", "customerCode": "", "customerName": "string", "amount": number_in_toman, "note": "string" }',
      '3) update_price: { "intent": "update_price", "itemCode": "", "itemName": "string", "new_price": number_in_toman }',
      '4) add_customer: { "intent": "add_customer", "name": "string", "phone": "string", "initial_balance": 0 }',
      '5) add_item: { "intent": "add_item", "name": "string", "unit": "عدد", "price": number_in_toman }',
      '6) audit_ledger: { "intent": "audit_ledger" }',
      '7) daily_briefing: { "intent": "daily_briefing" }',
      '8) customer_ledger: { "intent": "customer_ledger", "customerCode": "", "customerName": "string" }',
      '9) add_reminder: { "intent": "add_reminder", "title": "string", "days_from_now": 1, "customerName": "" }',
      '10) list_reminders: { "intent": "list_reminders" }',
      '11) complete_reminder: { "intent": "complete_reminder", "query": "string" }',
      '12) query: { "intent": "query", "query_type": "price"|"customer_balance"|"debtors"|"summary"|"general", "customerCode": "", "customerName": "", "itemCode": "", "itemName": "", "reply_fa": "short helpful Persian reply if general" }',
      '',
      `LIVE_CUSTOMERS: ${JSON.stringify(compactCustomers)}`,
      `LIVE_ITEMS: ${JSON.stringify(compactItems)}`,
      'AWARENESS: Never say "نمی‌بینم" or "دسترسی ندارم" for site data or uploaded files; use the live snapshot below.',
      liveContextBlock
    ].join('\n');
  }

  function safeParseJson(rawText, fallbackMessage = 'پاسخ نامعتبر یا ناقص از سرور دریافت شد.') {
    const str = String(rawText || '').trim();
    if (!str) {
      throw new Error(fallbackMessage);
    }
    if (/^<!doctype\s+html|^<html/i.test(str)) {
      throw new Error('سرور به‌جای داده JSON، صفحه HTML برگرداند. نشانی وب‌سرویس یا دسترسی اینترنت را بررسی کنید.');
    }
    try {
      return JSON.parse(str);
    } catch (e) {
      throw new Error(fallbackMessage);
    }
  }

  function extractJsonObject(rawText) {
    const cleaned = String(rawText || '').trim().replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch (e) {
      const m = cleaned.match(/\{[\s\S]*\}/);
      if (m) return safeParseJson(m[0], 'فرمت پاسخ هوش مصنوعی ناقص یا قابل پردازش نبود. لطفاً دستور را واضح‌تر بگویید.');
      throw new Error('فرمت پاسخ هوش مصنوعی قابل پردازش نبود. لطفاً دستور را واضح‌تر بنویسید.');
    }
  }

  async function parseAccountingIntentWithGroq(userText, { customers = [], items = [], liveSnapshot = null } = {}) {
    const key = getGroqApiKey();
    if (!key) {
      throw new Error('GROQ_KEY_MISSING');
    }
    const cleanInput = String(userText || '').trim();
    if (!cleanInput) {
      throw new Error('متن دستور خالی است.');
    }

    const preferredModel = getGroqChatModel();
    const modelsToTry = [...new Set([preferredModel, DEFAULT_GROQ_CHAT_MODEL, FALLBACK_GROQ_CHAT_MODEL])];
    const systemPrompt = buildAccountingSystemPrompt({ customers, items, liveSnapshot });

    let lastErr = null;
    for (let i = 0; i < modelsToTry.length; i += 1) {
      const modelId = modelsToTry[i];
      let res;
      try {
        res = await fetchWithTimeout(
          GROQ_CHAT_URL,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`
            },
            body: JSON.stringify({
              model: modelId,
              temperature: 0,
              response_format: { type: 'json_object' },
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: cleanInput }
              ]
            })
          },
          25000
        );
      } catch (netErr) {
        const err = new Error('خطا در اتصال به Groq API. اینترنت یا دسترسی شبکه را بررسی کنید.');
        err.isNetworkError = true;
        throw err;
      }

      if (!res.ok) {
        let detail = '';
        try {
          const errJson = await res.json();
          detail = errJson?.error?.message || '';
        } catch (e) {}
        if (res.status === 401) {
          const err = new Error('کلید Groq API نامعتبر یا منقضی است (کد 401).');
          err.status = 401;
          throw err;
        }
        const err = new Error(detail ? `خطای Groq (${res.status}): ${detail}` : `خطای Groq (کد ${res.status})`);
        err.status = res.status;
        lastErr = err;
        if (res.status === 404 && i < modelsToTry.length - 1) {
          continue; // try fallback Groq model
        }
        throw err;
      }

      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content || '';
      const parsed = extractJsonObject(content);
      return { ...parsed, _model: modelId };
    }
    throw lastErr || new Error('خطا در پردازش دستور با Groq.');
  }

  async function parseAccountingIntentWithGemini(userText, { customers = [], items = [], liveSnapshot = null } = {}) {
    const key = getGeminiApiKey();
    if (!key) {
      throw new Error('GEMINI_KEY_MISSING');
    }
    const cleanInput = String(userText || '').trim();
    if (!cleanInput) {
      throw new Error('متن دستور خالی است.');
    }

    const preferredModel = getGeminiModel();
    const modelsToTry = [...new Set([preferredModel, ...GEMINI_MODELS])];
    const systemPrompt = buildAccountingSystemPrompt({ customers, items, liveSnapshot });

    let lastErr = null;
    for (let i = 0; i < modelsToTry.length; i += 1) {
      const modelId = modelsToTry[i];
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(key)}`;
      let res;
      try {
        res = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: [{ role: 'user', parts: [{ text: cleanInput }] }],
              generationConfig: {
                temperature: 0,
                responseMimeType: 'application/json'
              }
            })
          },
          25000
        );
      } catch (netErr) {
        const err = new Error('خطا در اتصال به Gemini API. اینترنت یا دسترسی شبکه را بررسی کنید.');
        err.isNetworkError = true;
        throw err;
      }

      if (!res.ok) {
        let detail = '';
        try {
          const errText = await res.text();
          const errJson = safeParseJson(errText, '');
          detail = errJson?.error?.message || '';
        } catch (e) {}
        if (res.status === 401 || res.status === 403) {
          const err = new Error('کلید Gemini API نامعتبر یا فاقد دسترسی است.');
          err.status = res.status;
          throw err;
        }
        const err = new Error(detail ? `خطای Gemini (${res.status}): ${detail}` : `خطای Gemini (کد ${res.status})`);
        err.status = res.status;
        lastErr = err;
        if (res.status === 404 && i < modelsToTry.length - 1) {
          continue; // try next Gemini fallback model
        }
        throw err;
      }

      const rawText = await res.text();
      const json = safeParseJson(rawText, 'پاسخ نامعتبر از Gemini API دریافت شد.');
      const content = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const parsed = extractJsonObject(content);
      return { ...parsed, _model: modelId };
    }
    throw lastErr || new Error('خطا در پردازش دستور با Gemini.');
  }

  function shouldCrossFallback(err) {
    return Boolean(
      err?.isNetworkError ||
      [404, 429, 500, 502, 503, 504].includes(err?.status) ||
      err?.message === 'GROQ_KEY_MISSING' ||
      err?.message === 'GEMINI_KEY_MISSING'
    );
  }

  async function parseAccountingIntent(userText, context = {}) {
    const preferred = getAiProvider();
    if (preferred === 'gemini') {
      if (!getGeminiApiKey() && getGroqApiKey()) {
        return { ...(await parseAccountingIntentWithGroq(userText, context)), _provider: 'groq-fallback' };
      }
      if (!getGeminiApiKey()) {
        throw new Error('NO_AI_KEY');
      }
      try {
        return { ...(await parseAccountingIntentWithGemini(userText, context)), _provider: 'gemini' };
      } catch (err) {
        if (getGroqApiKey() && shouldCrossFallback(err)) {
          return { ...(await parseAccountingIntentWithGroq(userText, context)), _provider: 'groq-fallback' };
        }
        throw err;
      }
    }

    // Default: Groq (qwen/qwen3.8-27b) primary -> Gemini (gemini-4-hydrogen) automatic fallback
    if (!getGroqApiKey() && getGeminiApiKey()) {
      return { ...(await parseAccountingIntentWithGemini(userText, context)), _provider: 'gemini-fallback' };
    }
    if (!getGroqApiKey()) {
      throw new Error('NO_AI_KEY');
    }
    try {
      return { ...(await parseAccountingIntentWithGroq(userText, context)), _provider: 'groq' };
    } catch (err) {
      if (getGeminiApiKey() && shouldCrossFallback(err)) {
        return { ...(await parseAccountingIntentWithGemini(userText, context)), _provider: 'gemini-fallback' };
      }
      throw err;
    }
  }

  function isGeminiTtsEnabled() {
    const val = localStorage.getItem(GEMINI_TTS_ENABLED_KEY);
    if (val === null) return true;
    return val === '1' || val === 'true';
  }

  function setGeminiTtsEnabled(enabled) {
    localStorage.setItem(GEMINI_TTS_ENABLED_KEY, enabled ? '1' : '0');
    return Boolean(enabled);
  }

  function parsePcmSampleRate(mimeType) {
    const m = String(mimeType || '').match(/rate=(\d+)/i);
    const parsed = m ? Number(m[1]) : 24000;
    return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000 ? parsed : 24000;
  }

  function base64ToUint8Array(base64Str) {
    const cleaned = String(base64Str || '').replace(/\s+/g, '');
    if (typeof atob === 'function') {
      const bin = atob(cleaned);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    return new Uint8Array(Buffer.from(cleaned, 'base64'));
  }

  function wrapPcmInWavHeader(pcmBytes, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
    const dataLength = pcmBytes.byteLength || pcmBytes.length;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const byteRate = sampleRate * blockAlign;
    const buffer = new ArrayBuffer(44 + dataLength);
    const view = new DataView(buffer);
    const writeStr = (offset, s) => {
      for (let i = 0; i < s.length; i += 1) {
        view.setUint8(offset + i, s.charCodeAt(i));
      }
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataLength, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeStr(36, 'data');
    view.setUint32(40, dataLength, true);
    const out = new Uint8Array(buffer);
    out.set(pcmBytes, 44);
    return out;
  }

  async function synthesizeSpeechWithGemini(text, { voiceName = DEFAULT_GEMINI_TTS_VOICE } = {}) {
    const key = getGeminiApiKey();
    if (!key) {
      throw new Error('GEMINI_KEY_MISSING');
    }
    const cleanText = String(text || '').trim().slice(0, 600);
    if (!cleanText) {
      throw new Error('متن صوتی خالی است.');
    }

    const payload = {
      contents: [{ role: 'user', parts: [{ text: cleanText }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voiceName || DEFAULT_GEMINI_TTS_VOICE }
          }
        }
      }
    };

    let lastErr = null;
    for (let i = 0; i < GEMINI_TTS_MODELS.length; i += 1) {
      const modelId = GEMINI_TTS_MODELS[i];
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${encodeURIComponent(key)}`;
      let res;
      try {
        res = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          },
          25000
        );
      } catch (netErr) {
        lastErr = new Error('خطا در اتصال به سرویس صدای ابری جمینای.');
        continue;
      }

      if (!res.ok) {
        let detail = '';
        try {
          const errText = await res.text();
          const errJson = safeParseJson(errText, '');
          detail = errJson?.error?.message || '';
        } catch (e) {}
        if (res.status === 401 || res.status === 403) {
          throw new Error('کلید Gemini API نامعتبر یا فاقد دسترسی است.');
        }
        lastErr = new Error(detail ? `خطای Gemini TTS (${res.status}): ${detail}` : `خطای Gemini TTS (کد ${res.status})`);
        continue;
      }

      const rawText = await res.text();
      const json = safeParseJson(rawText, 'پاسخ سرویس صدای ابری جمینای قابل خواندن نبود.');
      const parts = json?.candidates?.[0]?.content?.parts || [];
      const audioPart = parts.find((p) => p && p.inlineData && p.inlineData.data);
      if (!audioPart) {
        lastErr = new Error('مدل صدای ابری خروجی صوتی برنگرداند.');
        continue;
      }

      const inlineMime = String(audioPart.inlineData.mimeType || 'audio/L16;rate=24000');
      const rawBytes = base64ToUint8Array(audioPart.inlineData.data);
      const isAlreadyWav = /wav/i.test(inlineMime) || (
        rawBytes.length >= 12 &&
        rawBytes[0] === 0x52 && rawBytes[1] === 0x49 && rawBytes[2] === 0x46 && rawBytes[3] === 0x46
      );
      const wavBytes = isAlreadyWav
        ? rawBytes
        : wrapPcmInWavHeader(rawBytes, parsePcmSampleRate(inlineMime), 1, 16);

      return { bytes: wavBytes, mimeType: 'audio/wav', model: modelId };
    }

    throw lastErr || new Error('خطا در تولید صدای ابری جمینای.');
  }

  /**
   * Analyzes an attached file (image, PDF, CSV/TXT/Excel text) alongside the user's message
   * using the user's existing Gemini or Groq API keys (with graceful local fallback).
   */
  async function analyzeAttachmentWithAI({ prompt = '', attachment = null, context = {} } = {}) {
    if (!attachment) throw new Error('فایلی برای بررسی انتخاب نشده است.');
    const userPrompt = String(prompt || '').trim() || 'این فایل را برای حسابداری آبان کلکتور بررسی و خلاصه کن و اگر سفارش یا فیش واریزی در آن هست اطلاعات دقیق را استخراج کن.';
    const geminiKey = getGeminiApiKey();
    const groqKey = getGroqApiKey();

    const sysInstruction =
      'تو «عمو حسابدار» دستیار رسمی حسابداری آبان کلکتور هستی. پاسخ را به فارسی کوتاه، دقیق و کاربردی بنویس. ' +
      'ارز همیشه «تومان» و واحد ۶ کالای رسمی (کلکتور، بالاتنه، مغزی، دنباله، تبدیل، درپوش کلکتور) همیشه «عدد» است. ' +
      'اگر در فایل سفارش مشتری وجود دارد، نام مشتری، کالاها، سایز/حفره و تعداد را شفاف فهرست کن.';

    // 1. Try Gemini multimodal if key exists (handles images, PDFs & text cleanly)
    if (geminiKey) {
      const parts = [{ text: `${sysInstruction}\n\nپیام کاربر: ${userPrompt}` }];
      if (attachment.textContent) {
        parts.push({ text: `\n\nمحتوای فایل (${attachment.name}):\n${String(attachment.textContent).slice(0, 14000)}` });
      }
      if (attachment.base64Data && attachment.mimeType && (attachment.kind === 'image' || attachment.kind === 'pdf')) {
        parts.push({
          inlineData: {
            mimeType: attachment.mimeType,
            data: attachment.base64Data
          }
        });
      }
      const models = [getGeminiModel(), 'gemini-2.5-flash', 'gemini-2.0-flash'].filter((v, i, a) => v && a.indexOf(v) === i);
      for (const modelId of models) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts }],
              generationConfig: { temperature: 0.2, maxOutputTokens: 900 }
            })
          });
          if (!res.ok) continue;
          const json = await res.json();
          const reply = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n').trim();
          if (reply) return { reply_fa: reply, provider: 'gemini', model: modelId };
        } catch (e) {}
      }
    }

    // 2. Try Groq (Vision for images, Chat for text/CSV/PDF-text)
    if (groqKey) {
      try {
        const isImage = attachment.kind === 'image' && attachment.dataUrl;
        const model = isImage ? 'meta-llama/llama-4-scout-17b-16e-instruct' : getGroqChatModel();
        const userContent = isImage
          ? [
              { type: 'text', text: userPrompt },
              { type: 'image_url', image_url: { url: attachment.dataUrl } }
            ]
          : `${userPrompt}\n\nفایل پیوست (${attachment.name}):\n${String(attachment.textContent || '(فایل باینری)').slice(0, 12000)}`;

        const res = await fetch(GROQ_CHAT_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${groqKey}`
          },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            max_tokens: 900,
            messages: [
              { role: 'system', content: sysInstruction },
              { role: 'user', content: userContent }
            ]
          })
        });
        if (res.ok) {
          const json = await res.json();
          const reply = json?.choices?.[0]?.message?.content?.trim();
          if (reply) return { reply_fa: reply, provider: 'groq', model };
        }
      } catch (e) {}
    }

    // 3. Graceful local deterministic fallback when no API key is set
    if (attachment.textContent) {
      const lines = String(attachment.textContent).split(/\r?\n/).filter((l) => l.trim().length > 0);
      const preview = lines.slice(0, 5).join('\n');
      return {
        reply_fa: `فایل «${attachment.name}» خوانده شد (${lines.length} خط).\nپیش‌نمایش:\n${preview}\n\nبرای تحلیل هوشمند کامل، کلید Groq یا Gemini را در تنظیمات وارد کنید.`,
        provider: 'local'
      };
    }

    return {
      reply_fa: `فایل «${attachment.name}» دریافت شد. برای بررسی هوشمند تصویر یا PDF، لطفاً کلید Gemini یا Groq را در بخش تنظیمات ذخیره کنید.`,
      provider: 'local'
    };
  }

  return {
    DEFAULT_API_URL,
    DEFAULT_API_KEY,
    DEFAULT_PIN,
    getConfig,
    saveConfig,
    resetDemoStorage,
    saveDemoStorage,
    getAll,
    updateItemPrice,
    addItem,
    addCustomer,
    recordTransaction,
    deleteTransaction,
    updateTransactionDelivery,
    updateTransactionNote,
    getGroqApiKey,
    saveGroqApiKey,
    clearGroqApiKey,
    getGroqChatModel,
    saveGroqChatModel,
    getGroqAudioModel,
    saveGroqAudioModel,
    testGroqConnection,
    buildDynamicWhisperPrompt,
    transcribeAudioWithGroq,
    GROQ_CURATED_CHAT_MODELS,
    GEMINI_MODELS,
    DEFAULT_ASSISTANT_NAME,
    getAssistantName,
    saveAssistantName,
    getAiProvider,
    saveAiProvider,
    getGeminiApiKey,
    saveGeminiApiKey,
    clearGeminiApiKey,
    getGeminiModel,
    saveGeminiModel,
    parseAccountingIntentWithGroq,
    parseAccountingIntentWithGemini,
    buildAccountingSystemPrompt,
    parseAccountingIntent,
    analyzeAttachmentWithAI,
    GEMINI_TTS_MODELS,
    DEFAULT_GEMINI_TTS_VOICE,
    isGeminiTtsEnabled,
    setGeminiTtsEnabled,
    parsePcmSampleRate,
    wrapPcmInWavHeader,
    synthesizeSpeechWithGemini
  };
})();