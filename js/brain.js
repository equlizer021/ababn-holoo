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

  function normalizeBaseFa(str) {
    return toLatinDigits(str)
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/ة/g, 'ه')
      .replace(/\u200c/g, ' ')
      .replace(/[ًٌٍَُِّْ]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeCollectorTerms(rawText) {
    const autoFixes = [];
    let s = normalizeBaseFa(rawText);

    // 1. Common Whisper mishearings of «کلکتور»
    const collectorBefore = s;
    s = s.replace(/(^|\s)(?:کلکتورک|کلکتر|کالکتور|کلیکتور|کولکتور|کلکتو)(?=\s|$|[0-9])/g, '$1کلکتور');
    if (s !== collectorBefore) autoFixes.push('اصلاح املای کلکتور');

    // 2. Sizes: یک و ربع / 1 1/4 / 1.25 -> ۱ و ۱/۴ اینچ
    const sizeBefore = s;
    s = s
      .replace(/یک\s*و\s*ربع(?:\s*اینچ)?/g, '۱ و ۱/۴ اینچ')
      .replace(/یک\s*و\s*یک\s*چهارم(?:\s*اینچ)?/g, '۱ و ۱/۴ اینچ')
      .replace(/\b1\s*(?:1\/4|\.\s*25)\s*(?:اینچ|inch|")?/gi, '۱ و ۱/۴ اینچ');
    if (s !== sizeBefore) autoFixes.push('استانداردسازی سایز ۱ و ۱/۴ اینچ');

    // 3. Spoken b-notation for collector holes: «پنج بی», «5 بی», «5b» -> «5 حفره»
    const holeBefore = s;
    s = s.replace(
      /(یک|دو|سه|چهار|پنج|پنچ|شش|شیش|هفت|هشت|نه|ده|یازده|دوازده|سیزده|چهارده|پانزده|\d{1,2})\s*(?:بی|ب|b)(?=\s|$|[.,،؟!])/gi,
      (_, n) => `${SPOKEN_NUM_MAP[n] || n} حفره`
    );
    if (s !== holeBefore) autoFixes.push('تبدیل کد B به تعداد حفره');

    // 4. Legacy unit label «شاخه» -> «عدد»
    const unitBefore = s;
    s = s.replace(/شاخه/g, 'عدد');
    if (s !== unitBefore) autoFixes.push('تبدیل واحد شاخه به عدد');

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
    const q = normalizeBaseFa(queryName);
    if (!q || !candidates.length) return null;
    const tokens = q.split(' ').filter((t) => t.length >= 2);
    let best = null;
    let bestScore = 0;
    for (const c of candidates) {
      const cn = normalizeBaseFa(c);
      if (!cn) continue;
      if (cn === q) return c;
      let score = 0;
      if (cn.includes(q) || q.includes(cn)) score += 3;
      for (const tk of tokens) {
        if (cn.includes(tk)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return bestScore >= 1 ? best : null;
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
        const exact = custNames.find((n) => normalizeBaseFa(n) === normalizeBaseFa(cName));
        if (!exact && custNames.length > 0) {
          const suggestion = findClosestName(cName, custNames);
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
          const catalogItem = items.find(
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
              String(catalogItem['قیمت پایه (تومان)'] ?? '').replace(/[^\d.]/g, '') || 0
            );
            if (basePrice > 0 && (unitPrice >= basePrice * 3 || unitPrice <= basePrice * 0.2)) {
              warnings.push(`قیمت واحد کالای «${name || code}» (${unitPrice.toLocaleString('fa-IR')}) اختلاف غیرعادی با کاتالوگ (${basePrice.toLocaleString('fa-IR')}) دارد.`);
            }
          }

          if (qty > 0 && unitPrice > 0) {
            const factor = holes > 0 ? qty * holes : qty;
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

  window.AbanBrain = {
    processInput,
    route,
    verifyOutput,
    sanitizeForTts,
    handleTurn,
    buildBrainReportHtml,
    getLastReport,
    resetDedup,
    normalizeCollectorTerms
  };
})();
