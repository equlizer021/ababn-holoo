/**
 * موتور تشخیص گفتار فارسی TinyASR (WebAssembly آفلاین ۳۴ مگابایتی + کش مرورگر + راهنمای نام مشتریان)
 * با Fallback شفاف به Web Speech API (fa-IR) و Groq Whisper در صورت نبود مدل آفلاین.
 * مرجع: https://github.com/dkaraush/tinyasr
 */
(function (globalScope) {
  'use strict';

  const CACHE_NAME = 'aban-tinyasr-v1';
  const TINYASR_BASE = 'https://dkaraush.github.io/tinyasr';
  const WASM_URL = `${TINYASR_BASE}/web/tinyasr.wasm`;
  const WASM_RELAXED_URL = `${TINYASR_BASE}/web/tinyasr-relaxed.wasm`;
  const VAD_URL = `${TINYASR_BASE}/models/silero_vad.onnx.gz`;
  const FA_MODEL_URL = `${TINYASR_BASE}/models/fa.tzf.gz`;
  const FA_MODEL_BYTES_ESTIMATE = 35815700; // ~34.1 MiB

  const OFFICIAL_PRODUCTS_HINT = 'کلکتور، بالاتنه، مغزی، دنباله، تبدیل، درپوش کلکتور، عدد، حفره، اینچ، درصد، تخفیف، فاکتور، تومان';
  const TAIL_FLUSH_MS = 600;
  const TINYASR_SILENCE_SAMPLES = 5120; // 320ms @ 16kHz trailing silence for clean final-word decode

  let worker = null;
  let workerReady = false;
  let modelLoadedInWorker = false;
  let downloadInFlight = null;
  let activeSession = null;
  let startSeq = 0;

  function translateSpeechErrorFa(code) {
    const c = String(code || '').toLowerCase();
    if (c === 'not-allowed' || c === 'service-not-allowed' || c === 'notallowederror') {
      return 'دسترسی به میکروفون مسدود است؛ لطفاً مجوز میکروفون مرورگر را فعال کنید.';
    }
    if (c === 'audio-capture' || c === 'notreadableerror' || c === 'notfounderror') {
      return 'میکروفون در دسترس نیست یا توسط برنامه دیگری در حال استفاده است.';
    }
    if (c === 'network') {
      return 'خطای شبکه در سرویس تشخیص گفتار؛ اتصال اینترنت را بررسی کنید.';
    }
    return c ? `خطای تشخیص گفتار (${c})` : 'خطا در ضبط صدا';
  }

  // Inline WebAssembly Worker source matching dkaraush/tinyasr C-ABI exports
  const WORKER_SOURCE = `
    let MEM = null;
    let x = null;
    let modelPtr = 0;
    let sessionPtr = 0;
    let vadBytes = null;

    const mem = () => new Uint8Array(MEM.buffer);
    function readCStr(p) {
      if (!p) return '';
      const m = mem();
      let e = p;
      while (m[e]) e++;
      return new TextDecoder().decode(m.slice(p, e));
    }
    function putBytes(arr) {
      const p = x.tinyasr_alloc(arr.length);
      mem().set(arr, p);
      return [p, arr.length];
    }
    function putCStr(s) {
      return putBytes(new TextEncoder().encode(String(s || '') + '\\0'));
    }
    function freeBuf([p, n]) {
      if (p) x.tinyasr_dealloc(p, n);
    }
    function withFloat32(f32, fn) {
      const byteLen = f32.length * 4;
      const p = x.tinyasr_alloc(byteLen);
      new Float32Array(MEM.buffer, p, f32.length).set(f32);
      try { return fn(p); } finally { x.tinyasr_dealloc(p, byteLen); }
    }

    onmessage = async (ev) => {
      const m = ev.data || {};
      try {
        if (m.type === 'init') {
          vadBytes = new Uint8Array(m.vad);
          const now = () => performance.now() / 1000;
          const inst = new WebAssembly.Instance(new WebAssembly.Module(m.wasm), { env: { now } });
          x = inst.exports;
          MEM = x.memory;

          const a = putBytes(new Uint8Array(m.model));
          const v = putBytes(vadBytes);
          const err = x.tinyasr_alloc(256);
          mem()[err] = 0;
          modelPtr = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
          freeBuf(a);
          freeBuf(v);
          const errMsg = readCStr(err);
          x.tinyasr_dealloc(err, 256);
          if (!modelPtr) throw new Error(errMsg || 'خطا در بارگذاری مدل TinyASR');
          postMessage({ type: 'ready' });
        } else if (m.type === 'start') {
          if (sessionPtr) {
            x.tinyasr_session_free(sessionPtr);
            sessionPtr = 0;
          }
          const langBuf = putCStr('fa');
          const err = x.tinyasr_alloc(512);
          mem()[err] = 0;
          sessionPtr = x.tinyasr_session_new(modelPtr, langBuf[0], x.tinyasr_clock(), 1, 0, err, 512);
          const errMsg = readCStr(err);
          freeBuf(langBuf);
          x.tinyasr_dealloc(err, 512);
          if (!sessionPtr) throw new Error(errMsg || 'خطا در شروع نشست TinyASR');

          if (typeof x.tinyasr_session_set_context === 'function' && (m.customerTitle || m.productDesc)) {
            const tBuf = putCStr(m.customerTitle || '');
            const dBuf = putCStr(m.productDesc || '');
            const cBuf = putCStr('');
            try {
              x.tinyasr_session_set_context(sessionPtr, tBuf[0], dBuf[0], cBuf[0], 1.8);
            } finally {
              freeBuf(tBuf);
              freeBuf(dBuf);
              freeBuf(cBuf);
            }
          }
          postMessage({ type: 'started' });
        } else if (m.type === 'audio') {
          if (!sessionPtr || !m.pcm || !m.pcm.length) return;
          const jsonStr = readCStr(withFloat32(m.pcm, (p) => x.tinyasr_session_push(sessionPtr, p, m.pcm.length)));
          if (jsonStr) postMessage({ type: 'events', events: JSON.parse(jsonStr) });
        } else if (m.type === 'stop') {
          let events = [];
          if (sessionPtr) {
            const jsonStr = readCStr(x.tinyasr_session_finish(sessionPtr));
            if (jsonStr) events = JSON.parse(jsonStr);
            x.tinyasr_session_free(sessionPtr);
            sessionPtr = 0;
          }
          postMessage({ type: 'finished', reqId: m.reqId, events });
        }
      } catch (err) {
        postMessage({ type: 'error', reqId: m.reqId, message: String(err && err.message ? err.message : err) });
      }
    };
  `;

  async function isModelCached() {
    if (modelLoadedInWorker) return true;
    if (typeof caches === 'undefined') return false;
    try {
      const cache = await caches.open(CACHE_NAME);
      const [m1, m2] = await Promise.all([cache.match(FA_MODEL_URL), cache.match(VAD_URL)]);
      return Boolean(m1 && m2);
    } catch (e) {
      return false;
    }
  }

  async function gunzipIfNeeded(arrayBuffer) {
    const head = new Uint8Array(arrayBuffer, 0, Math.min(2, arrayBuffer.byteLength));
    if (head[0] !== 0x1f || head[1] !== 0x8b) return arrayBuffer;
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('مرورگر از بازگشایی فایل فشرده GZIP پشتیبانی نمی‌کند.');
    }
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([arrayBuffer]).stream().pipeThrough(ds);
    return new Response(stream).arrayBuffer();
  }

  async function fetchWithCacheAndProgress(url, cache, onBytes) {
    if (cache) {
      const hit = await cache.match(url);
      if (hit) {
        const buf = await hit.arrayBuffer();
        if (onBytes) onBytes(buf.byteLength, buf.byteLength, true);
        return buf;
      }
    }
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) throw new Error(`خطا در دانلود (${res.status})`);

    const total = Number(res.headers.get('content-length')) || FA_MODEL_BYTES_ESTIMATE;
    if (!res.body || typeof res.body.getReader !== 'function') {
      const buf = await res.arrayBuffer();
      if (cache) {
        try { await cache.put(url, new Response(buf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } })); } catch (e) {}
      }
      if (onBytes) onBytes(buf.byteLength, total, false);
      return buf;
    }

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      if (onBytes) onBytes(received, total, false);
    }
    const fullBlob = new Blob(chunks, { type: 'application/octet-stream' });
    const fullBuf = await fullBlob.arrayBuffer();
    if (cache) {
      try {
        await cache.put(url, new Response(fullBuf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } }));
      } catch (e) {}
    }
    return fullBuf;
  }

  async function pickBestWasm(cache) {
    try {
      const relaxed = await fetchWithCacheAndProgress(WASM_RELAXED_URL, cache, null);
      if (typeof WebAssembly !== 'undefined' && WebAssembly.validate(relaxed)) {
        return relaxed;
      }
    } catch (e) {}
    return fetchWithCacheAndProgress(WASM_URL, cache, null);
  }

  async function ensureWorkerLoaded(onProgress) {
    if (worker && workerReady && modelLoadedInWorker) return true;
    if (downloadInFlight) return downloadInFlight;

    downloadInFlight = (async () => {
      const cache = typeof caches !== 'undefined' ? await caches.open(CACHE_NAME).catch(() => null) : null;
      if (onProgress) onProgress({ phase: 'downloading', percent: 2 });

      const [wasmBuf, vadGzBuf, modelGzBuf] = await Promise.all([
        pickBestWasm(cache),
        fetchWithCacheAndProgress(VAD_URL, cache, null),
        fetchWithCacheAndProgress(FA_MODEL_URL, cache, (got, total) => {
          const pct = Math.min(95, Math.max(3, Math.round((got / Math.max(1, total)) * 94)));
          if (onProgress) onProgress({ phase: 'downloading', percent: pct, gotBytes: got, totalBytes: total });
        })
      ]);

      if (onProgress) onProgress({ phase: 'unpacking', percent: 97 });
      const [vadBuf, modelBuf] = await Promise.all([
        gunzipIfNeeded(vadGzBuf),
        gunzipIfNeeded(modelGzBuf)
      ]);

      await new Promise((resolve, reject) => {
        const blobUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
        const w = new Worker(blobUrl);
        const timer = setTimeout(() => {
          w.terminate();
          reject(new Error('زمان راه‌اندازی TinyASR به پایان رسید.'));
        }, 25000);

        w.onmessage = (ev) => {
          URL.revokeObjectURL(blobUrl);
          if (ev.data?.type === 'ready') {
            clearTimeout(timer);
            worker = w;
            workerReady = true;
            modelLoadedInWorker = true;
            resolve();
          } else if (ev.data?.type === 'error') {
            clearTimeout(timer);
            w.terminate();
            reject(new Error(ev.data.message || 'خطای TinyASR'));
          }
        };
        w.onerror = (err) => {
          clearTimeout(timer);
          URL.revokeObjectURL(blobUrl);
          w.terminate();
          reject(new Error(err?.message || 'خطا در WebAssembly Worker'));
        };
        w.postMessage({ type: 'init', wasm: wasmBuf, vad: vadBuf, model: modelBuf }, [wasmBuf, vadBuf, modelBuf]);
      });

      if (onProgress) onProgress({ phase: 'ready', percent: 100 });
      return true;
    })();

    try {
      return await downloadInFlight;
    } finally {
      downloadInFlight = null;
    }
  }

  function buildWordsText(words = []) {
    return words
      .map((w, idx) => {
        const t = String(w?.text || '');
        if (!t || t === '\n' || t === '\n\n') return ' ';
        return (idx > 0 && !w.join ? ' ' : '') + t;
      })
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function downsampleTo16k(float32Input, inputRate) {
    if (!float32Input || !float32Input.length) return new Float32Array(0);
    if (!inputRate || inputRate === 16000) return float32Input.slice();
    const ratio = inputRate / 16000;
    const outLen = Math.max(1, Math.floor(float32Input.length / ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = float32Input[idx] || 0;
      const b = float32Input[Math.min(float32Input.length - 1, idx + 1)] || a;
      out[i] = a + (b - a) * frac;
    }
    return out;
  }

  async function startHoldSession({
    customers = [],
    onPartial = null,
    onLevels = null,
    onModeChange = null,
    onStatus = null,
    onError = null
  } = {}) {
    if (activeSession) {
      await stopHoldSession({ cancel: true });
    }

    const mySeq = ++startSeq;

    const customerNames = (Array.isArray(customers) ? customers : [])
      .slice(0, 60)
      .map((c) => String(c['نام مشتری'] || '').trim())
      .filter(Boolean)
      .join('، ');

    let stream = null;
    let audioCtx = null;
    let analyser = null;
    let processor = null;
    let source = null;
    let rafId = null;
    let simWaveTimer = null;
    let speechRec = null;
    let mediaRecorder = null;
    const recordedBlobs = [];

    let committedWords = [];
    let partialOpen = [];
    let partialTail = [];
    let workerSessionStarted = false;
    let preStartPcmQueue = [];

    let accumulatedWebSpeech = '';
    let webSpeechFinal = '';
    let webSpeechInterim = '';
    let lastSpeechActivityAt = 0;
    let isStopping = false;
    let isCancelled = false;
    let currentText = '';
    let engineMode = 'webspeech';
    const sessionErrors = [];

    function reportError(rawCode, fallbackMsg) {
      const msgFa = translateSpeechErrorFa(rawCode) || fallbackMsg || 'خطا در ضبط صدا';
      sessionErrors.push(msgFa);
      console.warn('[AbanVoice]', rawCode, msgFa);
      if (typeof onError === 'function') {
        try { onError(msgFa, rawCode); } catch (e) {}
      }
    }

    function mergeTextSegments(a, b) {
      const left = String(a || '').trim();
      const right = String(b || '').trim();
      if (!left) return right;
      if (!right) return left;
      if (right.startsWith(left)) return right;
      if (left.endsWith(right)) return left;
      return `${left} ${right}`.replace(/\s+/g, ' ').trim();
    }

    // 1. Decide engine BEFORE touching hardware mic to avoid Android Chrome getUserMedia + SpeechRecognition conflict!
    const SR = globalScope.SpeechRecognition || globalScope.webkitSpeechRecognition;
    const cached = await isModelCached();
    if (mySeq !== startSeq) {
      return { ok: false, aborted: true, mode: 'none' };
    }

    if (cached) {
      try {
        await ensureWorkerLoaded();
        if (mySeq !== startSeq) return { ok: false, aborted: true, mode: 'none' };
        engineMode = 'tinyasr';
      } catch (e) {
        reportError('tinyasr-init', e?.message);
        engineMode = SR ? 'webspeech' : 'mediarecorder';
      }
    } else {
      engineMode = SR ? 'webspeech' : 'mediarecorder';
    }

    if (onModeChange) onModeChange(engineMode);

    // 2. Acquire getUserMedia ONLY for TinyASR or MediaRecorder (NEVER alongside Web Speech API!)
    if (engineMode === 'tinyasr' || engineMode === 'mediarecorder') {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const msg = translateSpeechErrorFa('audio-capture');
        reportError('audio-capture', msg);
        throw new Error(msg);
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: engineMode === 'tinyasr'
            ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
            : { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
      } catch (err) {
        const code = err?.name || 'not-allowed';
        const msg = translateSpeechErrorFa(code);
        reportError(code, msg);
        throw new Error(msg);
      }

      // Race check: user released finger while getUserMedia prompt/init was in flight!
      if (mySeq !== startSeq) {
        try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
        return { ok: false, aborted: true, mode: engineMode };
      }

      const AudioCtx = globalScope.AudioContext || globalScope.webkitAudioContext;
      if (AudioCtx) {
        audioCtx = new AudioCtx();
        if (audioCtx.state === 'suspended') {
          try { await audioCtx.resume(); } catch (e) {}
        }
        if (mySeq !== startSeq) {
          try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
          try { await audioCtx.close(); } catch (e) {}
          return { ok: false, aborted: true, mode: engineMode };
        }
        source = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);

        const freqData = new Uint8Array(analyser.frequencyBinCount);
        const pumpLevels = () => {
          if (!activeSession || activeSession.seq !== mySeq) return;
          analyser.getByteFrequencyData(freqData);
          if (onLevels) {
            const bars = [];
            for (let i = 1; i <= 19; i += 1) {
              const v = freqData[i % freqData.length] / 255;
              bars.push(Math.max(0.12, Math.min(1, v * 1.35)));
            }
            onLevels(bars);
          }
          rafId = requestAnimationFrame(pumpLevels);
        };
        rafId = requestAnimationFrame(pumpLevels);
      }
    }

    // 3. Start selected STT engine
    if (engineMode === 'tinyasr' && worker && audioCtx && source) {
      committedWords = [];
      partialOpen = [];
      partialTail = [];
      workerSessionStarted = false;
      preStartPcmQueue = [];

      const updateTinyText = (events = []) => {
        for (const ev of events) {
          if (ev.type === 'commit' && Array.isArray(ev.words) && ev.words.length > 0) {
            committedWords.push(...ev.words);
            partialOpen = [];
            partialTail = [];
          } else if (ev.type === 'replace' && Array.isArray(ev.words)) {
            if (ev.words.length > 0 || committedWords.length === 0) {
              committedWords = [...ev.words];
            }
            partialOpen = [];
            partialTail = [];
          } else if (ev.type === 'partial') {
            partialOpen = Array.isArray(ev.open) ? ev.open : [];
            partialTail = Array.isArray(ev.tail) ? ev.tail : [];
          }
        }
        const nextText = buildWordsText([...committedWords, ...partialOpen, ...partialTail]);
        if (nextText) {
          currentText = nextText;
          if (onPartial) onPartial(currentText, 'tinyasr');
        }
      };

      worker.onmessage = (ev) => {
        if (ev.data?.type === 'started') {
          workerSessionStarted = true;
          while (preStartPcmQueue.length > 0) {
            const chunk = preStartPcmQueue.shift();
            if (chunk && chunk.length) {
              worker.postMessage({ type: 'audio', pcm: chunk }, [chunk.buffer]);
            }
          }
        } else if (ev.data?.type === 'events') {
          updateTinyText(ev.data.events || []);
        } else if (ev.data?.type === 'error') {
          reportError('tinyasr-worker', ev.data.message);
        }
      };

      worker.postMessage({
        type: 'start',
        customerTitle: customerNames,
        productDesc: OFFICIAL_PRODUCTS_HINT
      });

      processor = audioCtx.createScriptProcessor(2048, 1, 1);
      const inRate = audioCtx.sampleRate || 48000;
      processor.onaudioprocess = (e) => {
        if (!activeSession || activeSession.seq !== mySeq || activeSession.engineMode !== 'tinyasr') return;
        const input = e.inputBuffer.getChannelData(0);
        const pcm16k = downsampleTo16k(input, inRate);
        if (!workerSessionStarted) {
          if (preStartPcmQueue.length < 32) {
            preStartPcmQueue.push(pcm16k);
          }
          return;
        }
        worker.postMessage({ type: 'audio', pcm: pcm16k }, [pcm16k.buffer]);
      };
      source.connect(processor);
      processor.connect(audioCtx.destination);
    } else if (engineMode === 'webspeech' && SR) {
      // Pure Web Speech API (fa-IR) WITHOUT getUserMedia/MediaRecorder to prevent Android Chrome audio-capture conflict
      if (onLevels) {
        let phase = 0;
        simWaveTimer = setInterval(() => {
          if (!activeSession || activeSession.seq !== mySeq) return;
          phase += 0.42;
          const activeBoost = Date.now() - lastSpeechActivityAt < 900 ? 0.55 : 0.22;
          const bars = [];
          for (let i = 0; i < 19; i += 1) {
            const centerWeight = 1 - Math.abs(i - 9) / 11;
            const wave = Math.abs(Math.sin(phase + i * 0.55)) * activeBoost * centerWeight;
            bars.push(Math.max(0.14, Math.min(0.95, 0.16 + wave)));
          }
          onLevels(bars);
        }, 90);
      }

      const bootWebSpeech = () => {
        try {
          const rec = new SR();
          rec.lang = 'fa-IR';
          rec.continuous = true;
          rec.interimResults = true;
          rec.maxAlternatives = 1;

          rec.onspeechstart = () => {
            lastSpeechActivityAt = Date.now();
          };

          rec.onresult = (event) => {
            lastSpeechActivityAt = Date.now();
            let fin = '';
            let inter = '';
            for (let i = 0; i < event.results.length; i += 1) {
              const seg = event.results[i][0]?.transcript || '';
              if (event.results[i].isFinal) fin += ' ' + seg;
              else inter += ' ' + seg;
            }
            webSpeechFinal = fin.trim();
            webSpeechInterim = inter.trim();
            const combined = mergeTextSegments(
              accumulatedWebSpeech,
              mergeTextSegments(webSpeechFinal, webSpeechInterim)
            );
            if (combined) {
              currentText = combined;
              if (onPartial) onPartial(currentText, 'webspeech');
            }
          };

          rec.onerror = (ev) => {
            const code = ev?.error || 'unknown';
            if (code === 'no-speech' || code === 'aborted') return;
            reportError(code);
            // Stop auto-restarting on fatal permission/hardware errors
            if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
              isStopping = true;
            }
          };

          rec.onend = () => {
            const snap = mergeTextSegments(webSpeechFinal, webSpeechInterim);
            if (snap) {
              accumulatedWebSpeech = mergeTextSegments(accumulatedWebSpeech, snap);
              webSpeechFinal = '';
              webSpeechInterim = '';
              currentText = accumulatedWebSpeech;
              if (onPartial) onPartial(currentText, 'webspeech');
            }
            // Controlled auto-restart during pauses while user is still holding button
            if (!isStopping && !isCancelled && activeSession && activeSession.seq === mySeq) {
              setTimeout(() => {
                if (!isStopping && !isCancelled && activeSession && activeSession.seq === mySeq) {
                  try { rec.start(); } catch (e) {}
                }
              }, 90);
            }
          };

          speechRec = rec;
          rec.start();
        } catch (e) {
          reportError(e?.name || 'speech-start-error', e?.message);
          speechRec = null;
        }
      };
      bootWebSpeech();
    } else if (engineMode === 'mediarecorder' && stream && typeof MediaRecorder !== 'undefined') {
      try {
        mediaRecorder = new MediaRecorder(stream);
        mediaRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) recordedBlobs.push(ev.data);
        };
        mediaRecorder.start(250);
      } catch (e) {
        reportError('mediarecorder', e?.message);
        mediaRecorder = null;
      }
    }

    activeSession = {
      seq: mySeq,
      engineMode,
      customers,
      stream,
      audioCtx,
      processor,
      source,
      rafId,
      simWaveTimer,
      getSpeechRec: () => speechRec,
      mediaRecorder,
      recordedBlobs,
      sessionErrors,
      onStatus,
      markStopping: (cancelFlag) => {
        isStopping = true;
        isCancelled = Boolean(cancelFlag);
      },
      getCurrentText: () => {
        if (engineMode === 'tinyasr') {
          const fromWords = buildWordsText([...committedWords, ...partialOpen, ...partialTail]);
          return fromWords || currentText;
        }
        const live = mergeTextSegments(webSpeechFinal, webSpeechInterim);
        return mergeTextSegments(accumulatedWebSpeech, live) || currentText;
      },
      updateTinyFromEvents: (events) => {
        for (const ev of events || []) {
          if (ev.type === 'commit' && Array.isArray(ev.words) && ev.words.length > 0) {
            committedWords.push(...ev.words);
            partialOpen = [];
            partialTail = [];
          } else if (ev.type === 'replace' && Array.isArray(ev.words) && ev.words.length > 0) {
            committedWords = [...ev.words];
            partialOpen = [];
            partialTail = [];
          }
        }
        const nextText = buildWordsText([...committedWords, ...partialOpen, ...partialTail]);
        if (nextText) currentText = nextText;
      }
    };

    return { ok: true, mode: engineMode, seq: mySeq };
  }

  async function stopHoldSession({ cancel = false } = {}) {
    // Invalidate any in-flight startHoldSession immediately to prevent race-condition mic leaks
    startSeq += 1;

    const sess = activeSession;
    if (!sess) return { cancelled: true, text: '', mode: 'none', errors: [] };

    // TAIL FLUSH (600ms): keep capturing trailing words after thumb release before cutting audio!
    if (!cancel) {
      if (typeof sess.onStatus === 'function') {
        try { sess.onStatus('flushing'); } catch (e) {}
      }
      await new Promise((resolve) => setTimeout(resolve, TAIL_FLUSH_MS));
    }

    sess.markStopping(cancel);
    activeSession = null;

    if (sess.rafId) cancelAnimationFrame(sess.rafId);
    if (sess.simWaveTimer) clearInterval(sess.simWaveTimer);
    if (sess.processor) {
      try { sess.processor.disconnect(); } catch (e) {}
      sess.processor.onaudioprocess = null;
    }
    if (sess.source) {
      try { sess.source.disconnect(); } catch (e) {}
    }

    const speechRec = typeof sess.getSpeechRec === 'function' ? sess.getSpeechRec() : null;
    if (speechRec) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        const timer = setTimeout(finish, cancel ? 150 : 850);
        const prevOnEnd = speechRec.onend;
        speechRec.onend = () => {
          if (typeof prevOnEnd === 'function') {
            try { prevOnEnd(); } catch (e) {}
          }
          clearTimeout(timer);
          finish();
        };
        try {
          if (cancel) speechRec.abort();
          else speechRec.stop();
        } catch (e) {
          clearTimeout(timer);
          finish();
        }
      });
    }

    let audioBlob = null;
    if (sess.mediaRecorder && sess.mediaRecorder.state !== 'inactive') {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 400);
        sess.mediaRecorder.onstop = () => { clearTimeout(timer); resolve(); };
        try { sess.mediaRecorder.stop(); } catch (e) { clearTimeout(timer); resolve(); }
      });
      if (!cancel && sess.recordedBlobs.length > 0) {
        audioBlob = new Blob(sess.recordedBlobs, { type: sess.mediaRecorder.mimeType || 'audio/webm' });
      }
    }

    if (sess.stream) {
      try { sess.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    }
    if (sess.audioCtx) {
      try { await sess.audioCtx.close(); } catch (e) {}
    }

    if (sess.engineMode === 'tinyasr' && worker) {
      if (!cancel) {
        try {
          const tailSilence = new Float32Array(TINYASR_SILENCE_SAMPLES);
          worker.postMessage({ type: 'audio', pcm: tailSilence }, [tailSilence.buffer]);
        } catch (e) {}
      }
      const reqId = Date.now();
      await new Promise((resolve) => {
        const prevHandler = worker.onmessage;
        let settled = false;
        const cleanupAndResolve = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          // ALWAYS restore worker.onmessage even on timeout!
          worker.onmessage = prevHandler;
          resolve();
        };
        const timer = setTimeout(cleanupAndResolve, 1400);
        worker.onmessage = (ev) => {
          if (ev.data?.type === 'events' && !cancel) {
            sess.updateTinyFromEvents(ev.data.events || []);
          } else if (ev.data?.type === 'finished' && ev.data.reqId === reqId) {
            if (!cancel && Array.isArray(ev.data.events)) {
              sess.updateTinyFromEvents(ev.data.events);
            }
            cleanupAndResolve();
          }
        };
        worker.postMessage({ type: 'stop', reqId });
      });
    }

    if (cancel) {
      return { cancelled: true, text: '', mode: sess.engineMode, errors: sess.sessionErrors || [] };
    }

    let finalText = String(sess.getCurrentText() || '').trim();

    if (!finalText && audioBlob && audioBlob.size > 500 && globalScope.AbanAPI && globalScope.AbanAPI.getGroqApiKey && globalScope.AbanAPI.getGroqApiKey()) {
      try {
        finalText = await globalScope.AbanAPI.transcribeAudioWithGroq(audioBlob, 'hold-voice.webm', {
          customers: sess.customers || [],
          items: []
        });
      } catch (e) {
        sess.sessionErrors.push(`خطا در رونویسی صوتی: ${e?.message || e}`);
      }
    }

    return {
      cancelled: false,
      text: finalText,
      mode: sess.engineMode,
      errors: sess.sessionErrors || []
    };
  }

  const api = {
    CACHE_NAME,
    FA_MODEL_URL,
    FA_MODEL_BYTES_ESTIMATE,
    isModelCached,
    downloadModelWithProgress: ensureWorkerLoaded,
    startHoldSession,
    stopHoldSession,
    isReadyInMemory: () => Boolean(workerReady && modelLoadedInWorker)
  };

  if (typeof globalScope !== 'undefined') {
    globalScope.AbanTinyASR = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
