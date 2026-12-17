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
  const DEFAULT_GROQ_CHAT_MODEL = 'openai/gpt-oss-20b';
  const DEFAULT_GROQ_AUDIO_MODEL = 'whisper-large-v3';
  const FALLBACK_GROQ_AUDIO_MODEL = 'whisper-large-v3-turbo';

  const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
  const GROQ_WHISPER_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
  const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
  const GROQ_WHISPER_PROMPT =
    'کلکتور یک اینچ، یک و یک چهارم اینچ، حفره، عدد، درپوش، فاکتور فروش، پیش‌فاکتور، واریزی، تسویه، هلو، آبان کلکتور';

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

  function buildDynamicWhisperPrompt({ customers = [], items = [] } = {}) {
    const parts = [GROQ_WHISPER_PROMPT];
    const custNames = customers
      .map((c) => String(c['نام مشتری'] || '').trim())
      .filter(Boolean)
      .slice(0, 12);
    if (custNames.length > 0) {
      parts.push(`مشتریان: ${custNames.join('، ')}`);
    }
    const itemTokens = items
      .map((it) => {
        const name = String(it['نام کالا / خدمات'] || '').trim();
        const code = String(it['کد کالا'] || '').trim();
        return code && name ? `${name} (${code})` : name || code;
      })
      .filter(Boolean)
      .slice(0, 12);
    if (itemTokens.length > 0) {
      parts.push(`کالاها: ${itemTokens.join('، ')}`);
    }
    const combined = parts.join(' | ');
    return combined.length > 720 ? combined.slice(0, 720) : combined;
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
        const json = JSON.parse(text);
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
      const json = JSON.parse(text);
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
  async function addItem({ name, unit, price, date }, currentItems = []) {
    const cleanPrice = AbanData.parseAmount(price);
    const cleanDate = date || AbanData.getTodayJalali();
    const cleanUnit = unit === 'حفره' ? 'حفره' : 'عدد';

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
      const remote = await callRemote('addItem', {
        code: generatedCode,
        name: newItemObj['نام کالا / خدمات'],
        unit: cleanUnit,
        price: cleanPrice,
        date: cleanDate
      });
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

  // API 5: recordTransaction
  async function recordTransaction({ customerCode, type, amount, description, date }, currentState = null) {
    const cleanAmount = AbanData.parseAmount(amount);
    const cleanDate = date || AbanData.getTodayJalali();
    const cleanType = String(type || 'فاکتور فروش').trim();
    const cleanDesc = String(description || '').trim();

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
      'توضیحات / شماره پیگیری': cleanDesc
    };

    try {
      const remote = await callRemote('recordTransaction', {
        customerCode,
        type: cleanType,
        amount: cleanAmount,
        description: cleanDesc,
        date: cleanDate
      });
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
      formData.append('prompt', promptText);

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

  async function parseAccountingIntentWithGroq(userText, { customers = [], items = [] } = {}) {
    const key = getGroqApiKey();
    if (!key) {
      throw new Error('GROQ_KEY_MISSING');
    }
    const cleanInput = String(userText || '').trim();
    if (!cleanInput) {
      throw new Error('متن دستور خالی است.');
    }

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

    const systemPrompt = [
      'You are the Persian accounting intent parser for "آبان کلکتور" (Aban Collector - brass manifolds & fittings).',
      'Return ONLY a valid JSON object matching the schema below. Never compute final invoice sums or balances—only extract structured fields accurately.',
      'Convert Persian spoken amounts to integer Toman numbers (e.g. "۱۵ میلیون" -> 15000000, "۲۲۰ هزار" -> 220000, "۲ و نیم میلیون" -> 2500000).',
      'Always match customerCode/itemCode from the live database when possible.',
      'Allowed intents: "invoice", "proforma", "payment", "update_price", "add_customer", "add_item", "query".',
      '',
      'JSON Schemas:',
      '1) invoice / proforma:',
      '{ "intent": "invoice" | "proforma", "customerCode": "C-101 or empty", "customerName": "string", "lines": [{ "itemCode": "P-101 or empty", "itemName": "string", "branches": number_or_null, "holes_per_branch": number_or_null, "qty": number_or_null, "unit_price_override": number_or_null }], "discount": 0, "shipping": 0, "note": "" }',
      'Note for items with unit "حفره" (collectors): extract "branches" (تعداد کلکتور / عدد، همچنین معادل گفتاری «شاخه») and "holes_per_branch" (تعداد حفره هر عدد, e.g. "۱۰ عدد ۷ حفره" or "10 تا 7 حفره" or "۱۰ شاخه ۷ حفره" -> branches:10, holes_per_branch:7). If user only says total holes (e.g. "۵۰ حفره"), set branches:1, holes_per_branch:50.',
      '2) payment:',
      '{ "intent": "payment", "customerCode": "C-101 or empty", "customerName": "string", "amount": number_in_toman, "note": "string" }',
      '3) update_price:',
      '{ "intent": "update_price", "itemCode": "P-101 or empty", "itemName": "string", "new_price": number_in_toman }',
      '4) add_customer:',
      '{ "intent": "add_customer", "name": "string", "phone": "string", "initial_balance": number_in_toman_default_0 }',
      '5) add_item:',
      '{ "intent": "add_item", "name": "string", "unit": "حفره" | "عدد", "price": number_in_toman }',
      '6) query (read-only questions like price lookup, customer debt, top debtors, general summary):',
      '{ "intent": "query", "query_type": "price" | "customer_balance" | "debtors" | "summary" | "general", "customerCode": "", "customerName": "", "itemCode": "", "itemName": "", "reply_fa": "short helpful Persian reply if general" }',
      '',
      `LIVE_CUSTOMERS: ${JSON.stringify(compactCustomers)}`,
      `LIVE_ITEMS: ${JSON.stringify(compactItems)}`
    ].join('\n');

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
            model: getGroqChatModel(),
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
      throw new Error('عدم ارتباط با هوش مصنوعی تحلیل دستور (Groq API). اتصال اینترنت خود را بررسی کنید.');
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
      throw new Error(`خطای سرویس هوش مصنوعی (کد ${res.status})${detail ? ': ' + detail : ''}`);
    }

    const data = await res.json();
    const rawContent = data?.choices?.[0]?.message?.content;
    if (!rawContent) {
      throw new Error('پاسخی از مدل هوش مصنوعی دریافت نشد.');
    }

    try {
      return JSON.parse(rawContent);
    } catch (parseErr) {
      throw new Error('فرمت پاسخ هوش مصنوعی قابل پردازش نبود. لطفاً دستور را واضح‌تر بنویسید.');
    }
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
    transcribeAudioWithGroq,
    parseAccountingIntentWithGroq
  };
})();
