/**
 * مغز مرکزی، پردازشگر و راستی‌آزما (AbanBrain)
 * Single mandatory pipeline for ALL voice transcripts, typed messages,
 * instant commands, LLM responses, and proposed accounting actions.
 */
(function () {
  'use strict';

  const DEDUP_WINDOW_MS = 1500;
  let lastInputSig = '';
  let lastInputAt = 0;
  let lastTurnReport = null;

  const WHISPER_HALLUCINATIONS = [
    /ممنون از تماشای/i,
    /سپاس از تماشای/i,
    /از تماشای شما متشکر/i,
    /زیرنویس/i,
    /لایک و سابسکرایب/i,
    /کانال ما را سابسکرایب/i,
    /thank you for watching/i,
    /subtitles by/i,
    /copyright/i,
    /amara\.org/i
  ];

  const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
  const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

  const SPOKEN_NUM_MAP = {
    یک: '1', دو: '2', سه: '3', چهار: '4', پنج: '5', پنچ: '5',
    شش: '6', شیش: '6', هفت: '7', هشت: '8', نه: '9', ده: '10',
    یازده: '11', دوازده: '12', سیزده: '13', چهارده: '14', پانزده: '15'
  };

  function toLatinDigits(str) {
    let out = String(str || '');
    for (let i = 0; i < 10; i += 1) {
      out = out.replaceAll(PERSIAN_DIGITS[i], String(i)).replaceAll(ARABIC_DIGITS[i], String(i));
    }
    return out;
  }

  const CUSTOMER_HONORIFICS = new Set([
    'اقای', 'اقا', 'جناب', 'سرکار', 'خانم', 'خانوم', 'دکتر', 'مهندس', 'استاد',
    'حاج', 'حاجی', 'حاجیه', 'کربلایی', 'سید', 'سیده', 'شیخ', 'برادر', 'خواهر',
    'فروشگاه', 'شرکت', 'بازرگانی', 'مجموعه', 'گروه', 'کارگاه', 'تولیدی',
    'صنایع', 'تاسیسات', 'پخش', 'انبار', 'دفتر', 'ابان', 'ابزار'
  ]);

  function normalizeBaseFa(str) {
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.normalizeFa) {
      return window.AbanInvoiceMiddleware.normalizeFa(str);
    }
    return toLatinDigits(str)
      .replace(/[آأإٱ]/g, 'ا')
      .replace(/[يىئ]/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/[ةۀ]/g, 'ه')
      .replace(/ؤ/g, 'و')
      .replace(/\u0640/g, '')
      .replace(/[\u064B-\u065F\u0670]/g, '')
      .replace(/[\u200c\u200d\u200e\u200f\ufeff]/g, ' ')
      .replace(/[()\[\]{}«»"'`،,؛;:.!?؟\-–—_\\/|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function stripHonorifics(str) {
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.stripHonorifics) {
      return window.AbanInvoiceMiddleware.stripHonorifics(str);
    }
    const norm = normalizeBaseFa(str);
    if (!norm) return '';
    const tokens = norm.split(' ').filter(Boolean);
    const filtered = tokens.filter((t) => !CUSTOMER_HONORIFICS.has(t));
    return (filtered.length > 0 ? filtered : tokens).join(' ');
  }

  function levenshteinDistance(a, b) {
    const s = String(a || '');
    const t = String(b || '');
    if (s === t) return 0;
    if (!s.length) return t.length;
    if (!t.length) return s.length;
    const prev = new Array(t.length + 1);
    const curr = new Array(t.length + 1);
    for (let j = 0; j <= t.length; j += 1) prev[j] = j;
    for (let i = 1; i <= s.length; i += 1) {
      curr[0] = i;
      for (let j = 1; j <= t.length; j += 1) {
        const cost = s[i - 1] === t[j - 1] ? 0 : 1;
        curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      }
      for (let j = 0; j <= t.length; j += 1) prev[j] = curr[j];
    }
    return prev[t.length];
  }

  function extractCustomerSegments(rawName) {
    const raw = String(rawName || '');
    const parenParts = [];
    const mainRaw = raw.replace(/\(([^)]*)\)/g, (_, inner) => {
      if (inner && inner.trim()) parenParts.push(inner.trim());
      return ' ';
    });
    const fullNorm = normalizeBaseFa(raw);
    const mainNorm = normalizeBaseFa(mainRaw);
    const fullCore = stripHonorifics(raw);
    const mainCore = stripHonorifics(mainRaw);
    const parenCores = parenParts.map((p) => stripHonorifics(p)).filter(Boolean);
    const coreTokens = fullCore.split(' ').filter((t) => t.length >= 2);
    const mainTokens = mainCore.split(' ').filter((t) => t.length >= 2);
    const parenTokens = parenCores.flatMap((p) => p.split(' ').filter((t) => t.length >= 2));
    return {
      fullNorm,
      mainNorm,
      fullCore,
      mainCore,
      parenCores,
      coreTokens: [...new Set(coreTokens)],
      mainTokens: [...new Set(mainTokens)],
      parenTokens: [...new Set(parenTokens)]
    };
  }

  function isTokenFuzzyMatch(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const maxLen = Math.max(a.length, b.length);
    if (maxLen < 4) return false;
    const d = levenshteinDistance(a, b);
    if (maxLen <= 5) return d === 1;
    return d <= 2;
  }

  function matchCustomers(queryName, customers = [], { code = '' } = {}) {
    if (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.matchCustomers) {
      return window.AbanInvoiceMiddleware.matchCustomers(queryName, customers, { code });
    }
    const list = Array.isArray(customers) ? customers : [];
    const empty = { best: null, exact: false, ambiguous: false, score: 0, candidates: [] };
    if (!list.length) return empty;

    // 1. Direct customer code match (explicit code or code-like query e.g. C-113)
    const rawCode = toLatinDigits(String(code || '')).trim().toUpperCase();
    const rawQuery = toLatinDigits(String(queryName || '')).trim();
    const codeLike = /^C[-\s]?\d+$/i.test(rawQuery)
      ? rawQuery.toUpperCase().replace(/\s+/, '-')
      : '';
    const codeToTry = rawCode || codeLike;
    if (codeToTry) {
      const normalizedCode = codeToTry.replace(/^C(\d+)$/, 'C-$1');
      const byCode = list.find((c) => {
        const cCode = toLatinDigits(String(c['کد مشتری'] || '')).trim().toUpperCase();
        return cCode === codeToTry || cCode === normalizedCode;
      });
      if (byCode) {
        return {
          best: byCode,
          exact: true,
          ambiguous: false,
          score: 1200,
          candidates: [{ customer: byCode, code: byCode['کد مشتری'] || '', name: byCode['نام مشتری'] || '', score: 1200, reason: 'code' }]
        };
      }
    }

    const qNorm = normalizeBaseFa(rawQuery);
    if (!qNorm) return empty;
    const qCore = stripHonorifics(rawQuery);
    const qTokens = [...new Set(qCore.split(' ').filter((t) => t.length >= 2))];
    if (!qCore) return empty;

    const scored = [];
    for (const c of list) {
      const name = String(c['نام مشتری'] || '').trim();
      if (!name) continue;
      const seg = extractCustomerSegments(name);
      if (!seg.fullNorm) continue;

      let score = 0;
      let reason = '';

      // Tier 1: Exact full normalized match
      if (seg.fullNorm === qNorm) {
        score = 1000;
        reason = 'exact_full';
      }
      // Tier 2: Exact match after honorific stripping (main name, full name, or parenthesis alias)
      else if (
        seg.mainCore === qCore ||
        seg.fullCore === qCore ||
        seg.parenCores.some((p) => p === qCore)
      ) {
        score = 900;
        reason = seg.parenCores.some((p) => p === qCore) ? 'exact_alias' : 'exact_core';
      }
      // Tier 3: All query tokens match customer tokens exactly
      else if (
        qTokens.length > 0 &&
        qTokens.every((qt) => seg.coreTokens.includes(qt))
      ) {
        const extraTokens = Math.max(0, seg.coreTokens.length - qTokens.length);
        score = 720 + qTokens.length * 40 - extraTokens * 8;
        reason = 'all_tokens';
      }
      // Tier 4: Substring match on core or alias (min 3 chars to avoid noise)
      else if (
        qCore.length >= 3 &&
        (seg.mainCore.includes(qCore) || seg.parenCores.some((p) => p.includes(qCore)) || seg.fullCore.includes(qCore))
      ) {
        score = 520 + qCore.length * 10;
        reason = 'substring';
      }
      // Tier 5: Partial exact token overlap + close fuzzy token fallback
      else if (qTokens.length > 0) {
        let exactMatches = 0;
        let fuzzyMatches = 0;
        for (const qt of qTokens) {
          if (seg.coreTokens.includes(qt)) {
            exactMatches += 1;
          } else if (seg.coreTokens.some((ct) => isTokenFuzzyMatch(qt, ct))) {
            fuzzyMatches += 1;
          }
        }
        if (exactMatches > 0 || fuzzyMatches > 0) {
          const allMatched = exactMatches + fuzzyMatches === qTokens.length;
          // Require either all tokens matched fuzzily (e.g. slight ASR typo in surname)
          // or exact match on a distinctive surname/non-short token
          if (allMatched && exactMatches >= 1) {
            score = 420 + exactMatches * 35 + fuzzyMatches * 15;
            reason = 'token_fuzzy_all';
          } else if (allMatched && fuzzyMatches >= 1 && qCore.length >= 4) {
            score = 340 + fuzzyMatches * 25;
            reason = 'fuzzy_all';
          } else if (exactMatches > 0) {
            // Partial match (e.g. "علی" in "علی رسایی" and "علی رسولی")
            // Do NOT let a single mismatched surname falsely win strongly
            const matchRatio = exactMatches / qTokens.length;
            score = Math.round(140 + matchRatio * 120);
            reason = 'partial_token';
          }
        }
      }

      if (score > 0) {
        scored.push({
          customer: c,
          code: c['کد مشتری'] || '',
          name,
          score,
          reason
        });
      }
    }

    if (!scored.length) return empty;
    scored.sort((a, b) => b.score - a.score);

    const top = scored[0];
    const second = scored[1] || null;
    const isTrueFullExact = top.score >= 1000;
    const isPrefixStrippedExact =
      top.score === 900 &&
      top.reason === 'exact_core' &&
      qTokens.length === 1 &&
      second &&
      second.reason === 'all_tokens';
    const isTiedOrCloseAmbiguous =
      !isTrueFullExact &&
      second &&
      (isPrefixStrippedExact || (top.score < 900 && Math.abs(top.score - second.score) <= 25));

    // For weak partial matches where user gave multiple tokens and one clearly didn't match (e.g. wrong surname)
    if (qTokens.length >= 2 && top.reason === 'partial_token' && top.score < 320) {
      return {
        best: null,
        exact: false,
        ambiguous: scored.length > 0,
        score: top.score,
        candidates: scored.slice(0, 5)
      };
    }

    if (isTiedOrCloseAmbiguous) {
      return {
        best: null,
        exact: false,
        ambiguous: true,
        score: top.score,
        candidates: scored.slice(0, 5)
      };
    }

    // If top is a clean exact/core/all_tokens/substring/fuzzy winner
    return {
      best: top.customer,
      exact: top.score >= 900,
      ambiguous: false,
      score: top.score,
      candidates: scored.slice(0, 5)
    };
  }

  function findBestCustomer(customers, code, name) {
    return matchCustomers(name, customers, { code }).best;
  }

  function normalizeCollectorTerms(rawText) {
    const autoFixes = [];
    let s = normalizeBaseFa(rawText);

    // 1. Common Whisper/ASR mishearings of «کلکتور»
    const collectorBefore = s;
    s = s.replace(/(^|\s)(?:کلکتورک|کلکتر|کالکتور|کلیکتور|کولکتور|کلکتو|کلتور)(?=\s|$|[0-9])/g, '$1کلکتور');
    if (s !== collectorBefore) autoFixes.push('اصلاح املای کلکتور');

    // 2. Legacy unit label «شاخه» / «دونه» -> «عدد»
    const unitBefore = s;
    s = s.replace(/(^|\s)(?:شاخه|دونه)(?=\s|$)/g, '$1عدد');
    if (s !== unitBefore) autoFixes.push('استانداردسازی واحد به عدد');

    return { text: s.replace(/\s+/g, ' ').trim(), autoFixes };
  }

  function isNoiseOrHallucination(normText) {
    if (!normText) return 'empty';
    const stripped = normText.replace(/[^\u0600-\u06FFa-zA-Z0-9\s]/g, '').trim();
    if (!stripped) return 'punctuation_only';
    if (stripped.length <= 1) return 'too_short';

    for (const re of WHISPER_HALLUCINATIONS) {
      if (re.test(normText)) return 'whisper_hallucination';
    }

    // Repeated filler syllables (e.g., «اوم اوم», «آآآآ», «هوم هوم»)
    const fillerOnly = /^(?:(?:اوم|ام|هم|هوم|اه|آه|او|آ+|ه+|م+|uh|um|hm|hmm|ah)\s*)+$/i;
    if (fillerOnly.test(stripped)) return 'filler_noise';

    return null;
  }

  function resetDedup() {
    lastInputSig = '';
    lastInputAt = 0;
  }

  // =====================================================================
  // STAGE 1 — Input Sanitizer & Noise Gate
  // =====================================================================
  function processInput(rawText, { fromVoice = false, now = Date.now(), skipDedup = false } = {}) {
    const raw = String(rawText || '').trim();
    const { text: normalized, autoFixes } = normalizeCollectorTerms(raw);
    const checks = ['normalizer', 'noise_gate', 'dedup'];

    const noiseReason = isNoiseOrHallucination(normalized);
    if (noiseReason) {
      return {
        ok: false,
        dropped: true,
        dropReason: noiseReason,
        raw,
        normalized,
        fromVoice: Boolean(fromVoice),
        autoFixes,
        checks
      };
    }

    if (!skipDedup && normalized === lastInputSig && now - lastInputAt < DEDUP_WINDOW_MS) {
      return {
        ok: false,
        dropped: true,
        dropReason: 'duplicate_input',
        raw,
        normalized,
        fromVoice: Boolean(fromVoice),
        autoFixes,
        checks
      };
    }

    lastInputSig = normalized;
    lastInputAt = now;

    return {
      ok: true,
      dropped: false,
      dropReason: null,
      raw,
      normalized,
      fromVoice: Boolean(fromVoice),
      autoFixes,
      checks
    };
  }

  // =====================================================================
  // STAGE 2 — Unified Deterministic Router
  // =====================================================================
  function route(inputResult, appState = {}, instantMatcher = null) {
    if (!inputResult || inputResult.dropped || !inputResult.ok) {
      return { route: 'noise_drop', instantCmd: null };
    }
    if (typeof instantMatcher === 'function') {
      const cmd = instantMatcher(inputResult.normalized, appState) || instantMatcher(inputResult.raw, appState);
      if (cmd) {
        return { route: 'instant_command', instantCmd: cmd };
      }
    }
    const writeHintRe = /(ثبت|فاکتور|پیش\s*فاکتور|واریز|پرداخت|دریافت|افزودن|اضافه کن|بنویس|بزن|یادآوری|یادم بنداز)/;
    if (writeHintRe.test(inputResult.normalized)) {
      return { route: 'write_proposal', instantCmd: null };
    }
    return { route: 'llm_query', instantCmd: null };
  }

  // =====================================================================
  // STAGE 3 — Response & Action Verifier
  // =====================================================================
  function sanitizeForTts(text) {
    return String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\{[\s\S]{10,}\}/g, ' ')
      .replace(/\[[\s\S]{10,}\]/g, ' ')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/[*#_`~|<>]/g, ' ')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function findClosestName(queryName, candidates) {
    if (!queryName || !candidates.length) return null;
    const fakeCustomers = candidates.map((name) => ({ 'نام مشتری': name }));
    const res = matchCustomers(queryName, fakeCustomers);
    if (res.best) return res.best['نام مشتری'];
    if (res.candidates && res.candidates.length) return res.candidates[0].name;
    return null;
  }

  function verifyOutput({ text = '', plan = null, appState = {}, spokenText = '' } = {}) {
    const warnings = [];
    const autoFixes = [];
    const checks = ['tts_sanitizer'];

    const customers = Array.isArray(appState.customers) ? appState.customers : [];
    const items = Array.isArray(appState.items) ? appState.items : [];
    const transactions = Array.isArray(appState.transactions) ? appState.transactions : [];
    const custNames = customers.map((c) => String(c['نام مشتری'] || '').trim()).filter(Boolean);

    if (plan && typeof plan === 'object') {
      // 1. Entity grounding: customer
      if (plan.customerName || (plan.customer && plan.customer['نام مشتری'])) {
        checks.push('entity_customer');
        const cName = String(plan.customerName || plan.customer['نام مشتری'] || '').trim();
        const matchedCust = matchCustomers(cName, customers);
        const exact = matchedCust.best ? matchedCust.best['نام مشتری'] : null;
        if (!exact && custNames.length > 0) {
          const suggestion = matchedCust.candidates.length
            ? matchedCust.candidates[0].name
            : findClosestName(cName, custNames);
          warnings.push(
            suggestion
              ? `مشتری «${cName}» دقیقاً در لیست نیست (نزدیک‌ترین مورد: «${suggestion}»).`
              : `مشتری «${cName}» در لیست مشتریان پیدا نشد.`
          );
        }
      }

      // 2. Entity grounding & math check: invoice / line items
      const lines = Array.isArray(plan.lines)
        ? plan.lines
        : Array.isArray(plan.lineItems)
          ? plan.lineItems
          : Array.isArray(plan.items)
            ? plan.items
            : [];

      if (plan.intent === 'invoice' || lines.length > 0) {
        checks.push('math_check', 'catalog_sanity');
        let computedSum = 0;
        let hasLineCalc = false;

        for (const ln of lines) {
          const qty = Number(ln.qty ?? ln.quantity ?? 0);
          const holes = Number(ln.holes ?? ln.holeCount ?? 0);
          const unitPrice = Number(ln.unitPrice ?? ln.unit_price ?? ln.price ?? 0);
          const lineTotal = Number(ln.lineTotal ?? ln.total ?? 0);

          const code = String(ln.itemCode || ln.code || '').trim();
          const name = String(ln.itemName || ln.name || '').trim();
          const catalogItem =
            (typeof window !== 'undefined' && window.AbanInvoiceMiddleware && window.AbanInvoiceMiddleware.matchCatalogItem)
              ? window.AbanInvoiceMiddleware.matchCatalogItem(name, items, { code }).best
              : items.find(
                  (it) =>
                    (code && String(it['کد کالا'] || '').trim() === code) ||
                    (name && normalizeBaseFa(it['نام کالا / خدمات']) === normalizeBaseFa(name))
                );

          if ((code || name) && items.length > 0 && !catalogItem) {
            const suggest = findClosestName(name || code, items.map((it) => String(it['نام کالا / خدمات'] || '')));
            warnings.push(
              suggest
                ? `کالای «${name || code}» در کاتالوگ پیدا نشد (نزدیک‌ترین مورد: «${suggest}»).`
                : `کالای «${name || code}» در کاتالوگ پیدا نشد.`
            );
          }

          if (catalogItem && unitPrice > 0) {
            const basePrice = Number(
              toLatinDigits(String(catalogItem['قیمت واحد (تومان)'] ?? catalogItem['قیمت پایه (تومان)'] ?? '')).replace(/[^\d.]/g, '') || 0
            );
            if (basePrice > 0 && (unitPrice >= basePrice * 3 || unitPrice <= basePrice * 0.2)) {
              warnings.push(`قیمت واحد کالای «${name || code}» (${unitPrice.toLocaleString('fa-IR')}) اختلاف غیرعادی با کاتالوگ (${basePrice.toLocaleString('fa-IR')}) دارد.`);
            }
          }

          if (qty > 0 && unitPrice > 0) {
            const factor = (ln.isPort && holes > 0) ? qty * holes : qty;
            const expected = factor * unitPrice;
            computedSum += expected;
            hasLineCalc = true;
            if (lineTotal > 0 && Math.abs(lineTotal - expected) > 10) {
              warnings.push(`مغایرت جمع ردیف «${name || code || 'کالا'}»: ${lineTotal.toLocaleString('fa-IR')} در برابر ${expected.toLocaleString('fa-IR')} تومان.`);
              autoFixes.push(`اصلاح جمع ردیف به ${expected.toLocaleString('fa-IR')} تومان`);
            }
          } else if (lineTotal > 0) {
            computedSum += lineTotal;
            hasLineCalc = true;
          }
        }

        const declaredTotal = Number(plan.totalAmount ?? plan.total ?? 0);
        if (plan.intent === 'invoice' && declaredTotal <= 0 && computedSum <= 0) {
          warnings.push('مبلغ کل فاکتور صفر یا منفی است؛ قبل از ثبت بررسی شود.');
        } else if (hasLineCalc && declaredTotal > 0 && Math.abs(declaredTotal - computedSum) > 100) {
          warnings.push(
            `مغایرت جمع کل فاکتور: اعلام‌شده ${declaredTotal.toLocaleString('fa-IR')} ولی محاسبه‌شده ${computedSum.toLocaleString('fa-IR')} تومان.`
          );
          autoFixes.push(`محاسبه دقیق جمع کل: ${computedSum.toLocaleString('fa-IR')} تومان`);
        }

        // Duplicate invoice check
        const cTarget = normalizeBaseFa(plan.customerName || '');
        const dateTarget = String(plan.date || '').trim();
        if (plan.intent === 'invoice' && cTarget && declaredTotal > 0 && transactions.length > 0) {
          checks.push('duplicate_check');
          const dup = transactions.find((t) => {
            const tCust = normalizeBaseFa(t['نام مشتری'] || '');
            const tAmt = Number(String(t['مبلغ (تومان)'] ?? '').replace(/[^\d.]/g, '') || 0);
            const tDate = String(t['تاریخ'] || '').trim();
            return tCust === cTarget && Math.abs(tAmt - declaredTotal) <= 10 && (!dateTarget || tDate === dateTarget);
          });
          if (dup) {
            warnings.push(`احتمال فاکتور تکراری برای «${plan.customerName}» با مبلغ ${declaredTotal.toLocaleString('fa-IR')} تومان.`);
          }
        }
      }
    }

    const sanitizedSpeech = sanitizeForTts(spokenText || text);
    const status = warnings.length > 0 ? 'warn' : 'ok';
    const badge = status === 'ok' ? '✅ تایید شد' : '⚠️ نیاز به بررسی';

    return {
      status,
      badge,
      warnings,
      autoFixes,
      sanitizedSpeech,
      checks,
      summary: status === 'ok' ? 'همه بررسی‌های مغز مرکزی تایید شد.' : `${warnings.length} مورد نیاز به بررسی دارد.`
    };
  }

  function escapeHtmlSafe(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildBrainReportHtml(report) {
    if (!report) return '';
    const v = report.verification || { status: 'ok', badge: '✅ تایید شد', warnings: [], autoFixes: [], checks: [] };
    const badgeClass = v.status === 'ok' ? 'ai-brain-badge-ok' : 'ai-brain-badge-warn';
    const routeLabel =
      report.route === 'instant_command'
        ? 'دستور فوری محلی'
        : report.route === 'write_proposal'
          ? 'پیشنهاد ثبت (نیازمند تایید)'
          : report.route === 'noise_drop'
            ? 'حذف نویز/تکراری'
            : 'استعلام هوش مصنوعی';
    const warnHtml = v.warnings.length
      ? `<div><strong>هشدارها:</strong> ${v.warnings.map(escapeHtmlSafe).join(' • ')}</div>`
      : '';
    const fixHtml = (report.autoFixes || []).length
      ? `<div><strong>اصلاح خودکار:</strong> ${report.autoFixes.map(escapeHtmlSafe).join(' • ')}</div>`
      : '';
    return `
      <details class="ai-brain-report">
        <summary><span class="${badgeClass}">${escapeHtmlSafe(v.badge)}</span> <span>🧠 گزارش مغز</span></summary>
        <div class="ai-brain-details-body">
          <div><strong>مسیر:</strong> ${escapeHtmlSafe(routeLabel)}</div>
          <div><strong>بررسی‌ها:</strong> ${escapeHtmlSafe((v.checks || []).join('، '))}</div>
          ${fixHtml}
          ${warnHtml}
        </div>
      </details>
    `;
  }

  function recordReport(report) {
    lastTurnReport = report;
    return report;
  }

  function getLastReport() {
    return lastTurnReport;
  }

  // Unified async orchestrator
  async function handleTurn({
    rawText,
    fromVoice = false,
    appState = {},
    instantMatcher = null,
    onDrop = null,
    onInstant = null,
    onLlm = null
  }) {
    const input = processInput(rawText, { fromVoice });
    const routed = route(input, appState, instantMatcher);

    if (routed.route === 'noise_drop') {
      const report = recordReport({
        input,
        route: 'noise_drop',
        autoFixes: input.autoFixes,
        verification: {
          status: 'warn',
          badge: '⚠️ فیلتر شد',
          warnings: [input.dropReason],
          autoFixes: input.autoFixes,
          sanitizedSpeech: '',
          checks: input.checks
        }
      });
      if (typeof onDrop === 'function') await onDrop(input, report);
      return report;
    }

    if (routed.route === 'instant_command') {
      const res = typeof onInstant === 'function' ? await onInstant(routed.instantCmd, input, appState) : null;
      const verification = verifyOutput({
        text: res?.text || routed.instantCmd.reply || '',
        spokenText: res?.spokenText || routed.instantCmd.reply || '',
        plan: res?.plan || null,
        appState
      });
      return recordReport({
        input,
        route: 'instant_command',
        instantCmd: routed.instantCmd,
        autoFixes: [...input.autoFixes, ...verification.autoFixes],
        verification
      });
    }

    const llmRes = typeof onLlm === 'function' ? await onLlm(input, routed.route, appState) : null;
    const verification = verifyOutput({
      text: llmRes?.text || '',
      spokenText: llmRes?.spokenText || '',
      plan: llmRes?.plan || null,
      appState
    });
    return recordReport({
      input,
      route: routed.route,
      autoFixes: [...input.autoFixes, ...verification.autoFixes],
      verification
    });
  }


  // =========================================================================
  // v15.0 — UNIFIED REAL-TIME SITE CONTEXT HUB (AbanContext)
  // =========================================================================
  function ctxToEnDigits(str) {
    return String(str ?? '')
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632));
  }

  function ctxParseNum(val) {
    return Number(ctxToEnDigits(val).replace(/[^\d.-]/g, '')) || 0;
  }

  function getActiveTabName() {
    try {
      if (typeof document !== 'undefined') {
        const activeBtn = document.querySelector('.nav-btn.active[data-view], .mobile-nav-btn.active[data-view]');
        if (activeBtn) return activeBtn.getAttribute('data-view') || 'dashboard';
        const activeSec = document.querySelector('.view-section.active');
        if (activeSec && activeSec.id) return activeSec.id.replace(/^view-/, '');
      }
    } catch (e) {}
    return 'dashboard';
  }

  function getLiveSnapshot(appStateInput, extrasInput) {
    const appState = appStateInput || (typeof window !== 'undefined' && window.AbanApp && window.AbanApp.getState ? window.AbanApp.getState() : {});
    const extras = extrasInput || (typeof window !== 'undefined' && window.AbanAI && window.AbanAI.getContextExtras ? window.AbanAI.getContextExtras() : {});

    const customers = Array.isArray(appState.customers) ? appState.customers : [];
    const items = Array.isArray(appState.items) ? appState.items : [];
    const transactions = Array.isArray(appState.transactions) ? appState.transactions : [];

    const normalizedCustomers = customers.map((c) => ({
      code: c['کد مشتری'] || '',
      name: c['نام مشتری'] || '',
      phone: c['شماره تماس'] || '',
      debt: ctxParseNum(c['مانده بدهی فعلی (تومان)'])
    }));
    const totalReceivables = normalizedCustomers.reduce((s, c) => s + Math.max(0, c.debt), 0);

    const normalizedItems = items.map((it) => ({
      code: it['کد کالا'] || '',
      name: it['نام کالا / خدمات'] || '',
      unit: it['واحد'] || 'عدد',
      price: ctxParseNum(it['قیمت واحد (تومان)'])
    }));

    const recentTransactions = transactions.slice(-12).map((t) => ({
      date: ctxToEnDigits(t['تاریخ'] || ''),
      customer: t['نام مشتری'] || '',
      type: t['نوع تراکنش'] || '',
      amount: ctxParseNum(t['مبلغ (تومان)']),
      note: String(t['توضیحات / شماره پیگیری'] || '').slice(0, 120)
    }));

    let upcomingReminders = [];
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('ABAN_AI_REMINDERS');
        const list = raw ? JSON.parse(raw) : [];
        if (Array.isArray(list)) upcomingReminders = list.filter((r) => !r.done).slice(0, 8);
      }
    } catch (e) {}

    const invoiceTx = transactions.filter((t) => String(t['نوع تراکنش'] || '').includes('فاکتور'));
    const pendingDeliveries = invoiceTx.filter((t) => !String(t['توضیحات / شماره پیگیری'] || '').includes('تحویل شده')).length;

    let lastUploadedFile = null;
    if (extras && extras.lastUploadedFile) {
      const f = extras.lastUploadedFile;
      lastUploadedFile = {
        fileName: f.fileName || '',
        docType: f.docType || '',
        rowCount: Number(f.rowCount) || 0,
        totalAmount: ctxParseNum(f.totalAmount),
        duplicateCount: Number(f.duplicateCount) || 0,
        pendingFileImport: Boolean(f.pendingFileImport),
        flags: Array.isArray(f.flags) ? f.flags.slice(0, 8) : [],
        rows: Array.isArray(f.rows) ? f.rows.slice(0, 25) : [],
        rawSnippet: f.rawSnippet ? String(f.rawSnippet).slice(0, 600) : ''
      };
    }

    const activePendingAction = extras && extras.activePendingAction ? {
      actionId: extras.activePendingAction.actionId || '',
      intent: extras.activePendingAction.intent || '',
      customerName: extras.activePendingAction.customerName || extras.activePendingAction.name || '',
      amount: ctxParseNum(extras.activePendingAction.amount || extras.activePendingAction.totalAmount || extras.activePendingAction.newPrice || 0),
      prevBalance: ctxParseNum(extras.activePendingAction.prevBalance || 0),
      newBalance: ctxParseNum(extras.activePendingAction.newBalance || 0)
    } : null;

    const recentHistory = Array.isArray(extras?.recentHistory) ? extras.recentHistory.slice(-8) : [];

    return {
      activeTab: extras?.activeTab || getActiveTabName(),
      customerCount: normalizedCustomers.length,
      itemCount: normalizedItems.length,
      transactionCount: transactions.length,
      totalReceivables,
      deliveriesSummary: {
        totalInvoices: invoiceTx.length,
        pendingDeliveries
      },
      customers: normalizedCustomers,
      items: normalizedItems,
      recentTransactions,
      upcomingReminders,
      lastUploadedFile,
      activePendingAction,
      recentHistory
    };
  }

  function formatSnapshotForPrompt(snap) {
    if (!snap) return '';
    const lines = [
      `[وضعیت زنده سایت آبان کلکتور]`,
      `تب فعال: ${snap.activeTab} | مشتریان: ${snap.customerCount} | مطالبات کل: ${Number(snap.totalReceivables || 0).toLocaleString('fa-IR')} تومان | فاکتور در انتظار تحویل: ${snap.deliveriesSummary?.pendingDeliveries || 0}`,
      `یادآوری‌های باز: ${(snap.upcomingReminders || []).length}`
    ];
    if (snap.lastUploadedFile) {
      const f = snap.lastUploadedFile;
      lines.push(`[آخرین فایل آپلودشده در چت — حتماً از این اطلاعات برای پاسخ به سوالات کاربر استفاده کن]: نام فایل=«${f.fileName}»، نوع=${f.docType}، تعداد ردیف=${f.rowCount}، جمع کل=${Number(f.totalAmount || 0).toLocaleString('fa-IR')} تومان، وضعیت=${f.pendingFileImport ? 'در انتظار تایید/ثبت' : 'ثبت‌شده'}`);
      if (f.flags && f.flags.length) lines.push(`هشدارهای مغایرت فایل: ${f.flags.join(' | ')}`);
      if (f.rows && f.rows.length) lines.push(`ردیف‌های فایل (JSON): ${JSON.stringify(f.rows)}`);
    }
    if (snap.activePendingAction) {
      lines.push(`[کارت تایید فعال روی صفحه]: ${JSON.stringify(snap.activePendingAction)}`);
    }
    if (snap.recentTransactions && snap.recentTransactions.length) {
      lines.push(`آخرین تراکنش‌ها: ${JSON.stringify(snap.recentTransactions.slice(-6))}`);
    }
    if (snap.recentHistory && snap.recentHistory.length) {
      lines.push(`تاریخچه اخیر گفتگو: ${snap.recentHistory.map((h) => `${h.role === 'user' ? 'کاربر' : 'دستیار'}: ${String(h.text || '').slice(0, 140)}`).join(' || ')}`);
    }
    return lines.join('\n');
  }

  window.AbanContext = {
    getActiveTabName,
    getLiveSnapshot,
    formatSnapshotForPrompt
  };

  window.AbanBrain = {
    processInput,
    route,
    verifyOutput,
    sanitizeForTts,
    handleTurn,
    buildBrainReportHtml,
    getLastReport,
    resetDedup,
    normalizeCollectorTerms,
    normalizeBaseFa,
    stripHonorifics,
    levenshteinDistance,
    matchCustomers,
    findBestCustomer
  };
})();