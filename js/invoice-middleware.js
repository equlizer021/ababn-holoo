/**
 * مغز واسط فاکتور (AbanInvoiceMiddleware)
 * Deterministic preprocessing, Persian/Arabic normalization, colloquial number parsing,
 * smart customer & catalog matching, ambiguity detection, 15s-cooldown sheet auto-refresh,
 * and pure-JS invoice math — shared by BOTH text chat (ai-assistant.js) and Gemini Live (gemini-live.js).
 */
(function (globalScope) {
  'use strict';

  const REFRESH_COOLDOWN_MS = 15000;
  let lastAutoRefreshAt = 0;

  const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
  const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

  // Honorifics & business prefixes stripped when matching customer core names
  const CUSTOMER_HONORIFICS = new Set([
    'اقای', 'اقا', 'آقای', 'آقا', 'جناب', 'سرکار', 'خانم', 'خانوم', 'دکتر', 'مهندس', 'استاد',
    'حاج', 'حاجی', 'حاجیه', 'کربلایی', 'سید', 'سیده', 'شیخ', 'برادر', 'خواهر', 'اقایان',
    'فروشگاه', 'شرکت', 'بازرگانی', 'مجموعه', 'گروه', 'کارگاه', 'تولیدی',
    'صنایع', 'تاسیسات', 'پخش', 'انبار', 'دفتر', 'ابزار'
  ]);

  // Official Aban Collector products (unit: عدد, collector has NO hole-count multiplication)
  const OFFICIAL_PRODUCT_PATTERNS = [
    {
      canonical: 'درپوش کلکتور',
      aliases: ['درپوش کلکتور', 'در پوش کلکتور', 'در پوچ کلکتور', 'درپوچ کلکتور', 'درپوش', 'در پوش', 'در پوچ', 'درپوچ', 'سرپوش کلکتور', 'سرپوش']
    },
    {
      canonical: 'کلکتور',
      aliases: ['کلکتور', 'کلکتورک', 'کلکتر', 'کالکتور', 'کلیکتور', 'کولکتور', 'کلتور', 'کلکتو']
    },
    {
      canonical: 'بالاتنه',
      aliases: ['بالاتنه', 'بالا تنه', 'بالاتنه برنجی', 'بالا تنه برنجی']
    },
    {
      canonical: 'مغزی',
      aliases: ['مغزی', 'مقزی', 'مغزی برنجی']
    },
    {
      canonical: 'دنباله',
      aliases: ['دنباله', 'دمباله', 'دنباله برنجی', 'دمباله برنجی']
    },
    {
      canonical: 'تبدیل',
      aliases: ['تبدیل', 'تبدیل برنجی']
    }
  ];

  // Spoken Persian number dictionaries
  const FA_ONES = {
    صفر: 0,
    یک: 1, یه: 1, یکی: 1, یدونه: 1,
    دو: 2, دوتا: 2,
    سه: 3, سهتا: 3,
    چهار: 4, چار: 4,
    پنج: 5, پنچ: 5,
    شش: 6, شیش: 6,
    هفت: 7,
    هشت: 8,
    نه: 9
  };

  const FA_TEENS = {
    ده: 10,
    یازده: 11,
    دوازده: 12,
    سیزده: 13,
    چهارده: 14,
    پانزده: 15, پونزده: 15,
    شانزده: 16, شونزده: 16,
    هفده: 17, هیفده: 17, هفدهتا: 17,
    هجده: 18, هیجده: 18,
    نوزده: 19
  };

  const FA_TENS = {
    بیست: 20,
    سی: 30,
    چهل: 40, چل: 40,
    پنجاه: 50,
    شصت: 60, شست: 60,
    هفتاد: 70,
    هشتاد: 80,
    نود: 90
  };

  const FA_HUNDREDS = {
    صد: 100, یکصد: 100,
    دویست: 200,
    سیصد: 300,
    چهارصد: 400, چارصد: 400,
    پانصد: 500, پونصد: 500,
    ششصد: 600, شیشصد: 600,
    هفتصد: 700,
    هشتصد: 800,
    نهصد: 900
  };

  const FA_SCALES = {
    هزار: 1000,
    میلیون: 1000000,
    ملیون: 1000000,
    میلیارد: 1000000000
  };

  const UNIT_WORDS = new Set(['تا', 'عدد', 'دونه', 'دانه', 'شاخه', 'قطعه', 'جفت']);

  // =========================================================================
  // 1. PERSIAN / ARABIC NORMALIZATION
  // =========================================================================
  function toLatinDigits(str) {
    let out = String(str ?? '');
    for (let i = 0; i < 10; i += 1) {
      out = out.replaceAll(PERSIAN_DIGITS[i], String(i)).replaceAll(ARABIC_DIGITS[i], String(i));
    }
    return out;
  }

  function toPersianDigits(val) {
    if (val === null || val === undefined) return '';
    return String(val).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);
  }

  function parseAmount(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? Math.round(val) : 0;
    if (val === null || val === undefined) return 0;
    const cleaned = toLatinDigits(String(val)).replace(/[^0-9.-]/g, '');
    const num = Number(cleaned);
    return Number.isFinite(num) ? Math.round(num) : 0;
  }

  function formatToman(val) {
    return `${toPersianDigits(parseAmount(val).toLocaleString('en-US'))} تومان`;
  }

  function normalizeFa(str) {
    return toLatinDigits(str)
      .replace(/[آأإٱ]/g, 'ا')
      .replace(/[يىئ]/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/[ةۀ]/g, 'ه')
      .replace(/ؤ/g, 'و')
      .replace(/\u0640/g, '') // tatweel
      .replace(/[\u064B-\u065F\u0670]/g, '') // Arabic diacritics/harakat
      .replace(/[\u200c\u200d\u200e\u200f\ufeff]/g, ' ') // ZWNJ/ZWJ/bidi
      .replace(/[()\[\]{}«»"'`،,؛;:.!?؟\-–—_\\/|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function normalizeCompact(str) {
    return normalizeFa(str).replace(/\s+/g, '');
  }

  function stripHonorifics(str) {
    const norm = normalizeFa(str);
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

  function toPhoneticSkeletonFa(str) {
    return normalizeFa(str)
      .replace(/[عآأإٱ]/g, 'ا')
      .replace(/ا+/g, 'ا')
      .replace(/[ح]/g, 'ه')
      .replace(/[صث]/g, 'س')
      .replace(/[ذضظ]/g, 'ز')
      .replace(/[ط]/g, 'ت')
      .replace(/[غ]/g, 'ق')
      .replace(/\s+/g, ' ')
      .trim();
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

  function getPhoneticDistance(a, b) {
    const pa = toPhoneticSkeletonFa(a).replace(/\s+/g, '');
    const pb = toPhoneticSkeletonFa(b).replace(/\s+/g, '');
    if (!pa || !pb) return 99;
    return levenshteinDistance(pa, pb);
  }

  // =========================================================================
  // 2. COLLOQUIAL PERSIAN NUMBER PARSER
  // =========================================================================
  function isNumberWord(tok) {
    return (
      Object.prototype.hasOwnProperty.call(FA_ONES, tok) ||
      Object.prototype.hasOwnProperty.call(FA_TEENS, tok) ||
      Object.prototype.hasOwnProperty.call(FA_TENS, tok) ||
      Object.prototype.hasOwnProperty.call(FA_HUNDREDS, tok) ||
      Object.prototype.hasOwnProperty.call(FA_SCALES, tok) ||
      /^\d+(?:\.\d+)?$/.test(tok)
    );
  }

  /**
   * Parses a sequence of normalized Persian number tokens into a numeric value.
   * Examples:
   *  - ["یه", "دونه"] -> 1
   *  - ["پنج"] -> 5
   *  - ["بیست", "و", "سه"] -> 23
   *  - ["صد", "و", "بیست", "و", "پنج"] -> 125
   *  - ["۲۵۰", "هزار"] -> 250000
   *  - ["۲", "و", "نیم", "میلیون"] -> 2500000
   */
  function parsePersianNumberTokens(tokens) {
    if (!Array.isArray(tokens) || !tokens.length) return null;
    let total = 0;
    let current = 0;
    let consumedAny = false;

    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!tok) continue;
      if (tok === 'و') continue;
      if (tok === 'نیم' && consumedAny) {
        current += 0.5;
        continue;
      }
      if (/^\d+(?:\.\d+)?$/.test(tok)) {
        current += Number(tok);
        consumedAny = true;
      } else if (Object.prototype.hasOwnProperty.call(FA_HUNDREDS, tok)) {
        current += FA_HUNDREDS[tok];
        consumedAny = true;
      } else if (Object.prototype.hasOwnProperty.call(FA_TENS, tok)) {
        current += FA_TENS[tok];
        consumedAny = true;
      } else if (Object.prototype.hasOwnProperty.call(FA_TEENS, tok)) {
        current += FA_TEENS[tok];
        consumedAny = true;
      } else if (Object.prototype.hasOwnProperty.call(FA_ONES, tok)) {
        current += FA_ONES[tok];
        consumedAny = true;
      } else if (Object.prototype.hasOwnProperty.call(FA_SCALES, tok)) {
        const scale = FA_SCALES[tok];
        const base = current > 0 ? current : 1;
        total += base * scale;
        current = 0;
        consumedAny = true;
      } else {
        return null;
      }
    }

    if (!consumedAny) return null;
    const result = Math.round(total + current);
    return Number.isFinite(result) ? result : null;
  }

  function parsePersianNumberPhrase(phrase) {
    const norm = normalizeFa(phrase)
      .replace(/(^|\s)(?:یه|یک)\s+دونه(?=\s|$)/g, '$11')
      .replace(/(^|\s)یدونه(?=\s|$)/g, '$11')
      .replace(/(^|\s)دوتا(?=\s|$)/g, '$12')
      .replace(/(^|\s)سهتا(?=\s|$)/g, '$13')
      .replace(/(^|\s)(?:تومن|تومان)(?=\s|$)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (!norm) return null;
    const rawTokens = norm.split(' ').filter((t) => t && !UNIT_WORDS.has(t));
    return parsePersianNumberTokens(rawTokens);
  }

  /**
   * Converts spoken Persian numbers in a sentence to Latin digits while preserving non-number words.
   * Examples:
   *  - "یه دونه کلکتور" -> "1 عدد کلکتور"
   *  - "پنج تا کلکتور و بیست و سه تا مغزی" -> "5 عدد کلکتور و 23 عدد مغزی"
   *  - "ده عدد درپوش" -> "10 عدد درپوش"
   */
  function convertSpokenNumbersInText(rawText) {
    let s = normalizeFa(rawText);
    if (!s) return '';

    // Split stuck forms like "۵تا" -> "5 تا", "2تا" -> "2 تا", "10عدد" -> "10 عدد"
    s = s.replace(/(\d+)(تا|عدد|دونه|دانه|شاخه)/g, '$1 $2');
    // Normalize common colloquial one-unit phrases (Unicode-safe boundaries)
    s = s.replace(/(^|\s)(?:یه|یک)\s+(?:دونه|دانه)(?=\s|$)/g, '$11 عدد');
    s = s.replace(/(^|\s)یدونه(?=\s|$)/g, '$11 عدد');
    s = s.replace(/(^|\s)دوتا(?=\s|$)/g, '$12 عدد');
    s = s.replace(/(^|\s)سهتا(?=\s|$)/g, '$13 عدد');
    s = s.replace(/\s+/g, ' ').trim();

    const tokens = s.split(' ').filter(Boolean);
    const out = [];
    let i = 0;

    while (i < tokens.length) {
      const tok = tokens[i];

      // Don't convert "یه" when immediately followed by non-product command words like "فاکتور", "پیش"
      if (tok === 'یه' && tokens[i + 1] && /^(فاکتور|پیش|واریز|واریزی|مشتری|یادآوری|گزارش|سوال|چیز)$/.test(tokens[i + 1])) {
        out.push(tok);
        i += 1;
        continue;
      }

      if (isNumberWord(tok)) {
        // Greedily collect a Persian number sequence (e.g. "بیست و سه", "صد و پنج", "۲۵۰ هزار")
        let j = i;
        const seq = [];
        while (j < tokens.length) {
          const cur = tokens[j];
          if (isNumberWord(cur)) {
            seq.push(cur);
            j += 1;
          } else if (cur === 'و' && j + 1 < tokens.length && (isNumberWord(tokens[j + 1]) || tokens[j + 1] === 'نیم')) {
            seq.push(cur);
            j += 1;
          } else if (cur === 'نیم' && seq.length > 0) {
            seq.push(cur);
            j += 1;
          } else {
            break;
          }
        }

        const val = parsePersianNumberTokens(seq);
        if (val !== null) {
          out.push(String(val));
          // If the next token is a colloquial unit word ("تا", "دونه", "شاخه"), normalize to "عدد"
          if (j < tokens.length && UNIT_WORDS.has(tokens[j])) {
            out.push('عدد');
            j += 1;
          }
          i = j;
          continue;
        }
      }

      out.push(tok);
      i += 1;
    }

    return out.join(' ').replace(/\s+/g, ' ').trim();
  }

  // =========================================================================
  // 3. SMART CUSTOMER MATCHING & AMBIGUITY DETECTION
  // =========================================================================
  function extractCustomerSegments(rawName) {
    const raw = String(rawName || '');
    const parenParts = [];
    const mainRaw = raw.replace(/\(([^)]*)\)/g, (_, inner) => {
      if (inner && inner.trim()) parenParts.push(inner.trim());
      return ' ';
    });

    const fullNorm = normalizeFa(raw);
    const mainNorm = normalizeFa(mainRaw);
    const fullCore = stripHonorifics(raw);
    const mainCore = stripHonorifics(mainRaw);
    const hadMainPrefixStripped = mainNorm !== mainCore;
    const parenCores = parenParts.map((p) => stripHonorifics(p)).filter(Boolean);
    const parenNorms = parenParts.map((p) => normalizeFa(p)).filter(Boolean);
    const coreTokens = [...new Set(fullCore.split(' ').filter((t) => t.length >= 2))];
    const mainTokens = [...new Set(mainCore.split(' ').filter((t) => t.length >= 2))];
    const parenTokens = [...new Set(parenCores.flatMap((p) => p.split(' ').filter((t) => t.length >= 2)))];

    return {
      fullNorm,
      mainNorm,
      fullCore,
      mainCore,
      hadMainPrefixStripped,
      parenCores,
      parenNorms,
      coreTokens,
      mainTokens,
      parenTokens,
      fullCompact: fullCore.replace(/\s+/g, ''),
      mainCompact: mainCore.replace(/\s+/g, ''),
      parenCompacts: parenCores.map((p) => p.replace(/\s+/g, ''))
    };
  }

  function matchCustomers(queryName, customers = [], { code = '' } = {}) {
    const list = Array.isArray(customers) ? customers : [];
    const empty = { best: null, exact: false, ambiguous: false, score: 0, candidates: [] };
    if (!list.length) return empty;

    // 1. Direct customer code match (e.g. C-113, c113, C-۱۱۳)
    const rawCode = toLatinDigits(String(code || '')).trim().toUpperCase();
    const rawQuery = toLatinDigits(String(queryName || '')).trim();
    const codeLikeMatch = rawQuery.match(/\bC[-\s]?(\d+)\b/i);
    const codeToTry = rawCode || (codeLikeMatch ? `C-${codeLikeMatch[1]}` : '');

    if (codeToTry) {
      const normalizedCode = codeToTry.replace(/^C[-\s]?(\d+)$/i, 'C-$1').toUpperCase();
      const byCode = list.find((c) => {
        const cCode = toLatinDigits(String(c['کد مشتری'] || '')).trim().toUpperCase().replace(/^C[-\s]?(\d+)$/, 'C-$1');
        return cCode === normalizedCode || cCode === codeToTry;
      });
      if (byCode) {
        return {
          best: byCode,
          exact: true,
          ambiguous: false,
          score: 1200,
          candidates: [
            {
              customer: byCode,
              code: byCode['کد مشتری'] || '',
              name: byCode['نام مشتری'] || '',
              debt: parseAmount(byCode['مانده بدهی فعلی (تومان)']),
              score: 1200,
              reason: 'code'
            }
          ]
        };
      }
    }

    const qNorm = normalizeFa(rawQuery);
    if (!qNorm) return empty;
    const qCore = stripHonorifics(rawQuery);
    if (!qCore) return empty;
    const qCompact = qCore.replace(/\s+/g, '');
    const qTokens = [...new Set(qCore.split(' ').filter((t) => t.length >= 2))];

    const scored = [];
    for (const c of list) {
      const name = String(c['نام مشتری'] || '').trim();
      if (!name) continue;
      const seg = extractCustomerSegments(name);
      if (!seg.fullNorm) continue;

      let score = 0;
      let reason = '';

      // Tier 1: Exact full normalized match
      if (seg.fullNorm === qNorm || seg.mainNorm === qNorm) {
        score = 1000;
        reason = 'exact_full';
      }
      // Tier 2: Exact core or parenthesis alias match (after stripping honorifics)
      else if (
        seg.mainCore === qCore ||
        seg.fullCore === qCore ||
        seg.parenCores.some((p) => p === qCore) ||
        seg.parenNorms.some((p) => p === qNorm) ||
        (qCompact.length >= 4 && (seg.mainCompact === qCompact || seg.parenCompacts.some((p) => p === qCompact)))
      ) {
        score = 920;
        reason = seg.parenCores.some((p) => p === qCore) || seg.parenNorms.some((p) => p === qNorm) || seg.parenCompacts.some((p) => p === qCompact)
          ? 'exact_alias'
          : 'exact_core';
      }
      // Tier 3: All query tokens match customer tokens exactly
      else if (qTokens.length > 0 && qTokens.every((qt) => seg.coreTokens.includes(qt))) {
        const extraTokens = Math.max(0, seg.coreTokens.length - qTokens.length);
        score = 740 + qTokens.length * 40 - extraTokens * 8;
        reason = 'all_tokens';
      }
      // Tier 4: Substring match on core or alias (min 3 chars)
      else if (
        qCore.length >= 3 &&
        (seg.mainCore.includes(qCore) || seg.parenCores.some((p) => p.includes(qCore)) || seg.fullCore.includes(qCore))
      ) {
        score = 540 + qCore.length * 10;
        reason = 'substring';
      }
      // Tier 5: Partial exact + close fuzzy + phonetic ASR fallback (handles voice mishearings like عابدانی/آبدانی/عابدینی/آبانی)
      else if (qTokens.length > 0) {
        let exactMatches = 0;
        let fuzzyMatches = 0;
        let phoneticMatches = 0;
        // Strip accidental self-brand ASR bleed ("آبان کلکتور" -> "آبان") when matching a customer
        const cleanedQTokens = qTokens.filter((t) => t !== 'کلکتور');
        const effectiveQTokens = cleanedQTokens.length > 0 ? cleanedQTokens : qTokens;

        for (const qt of effectiveQTokens) {
          if (seg.coreTokens.includes(qt)) {
            exactMatches += 1;
          } else if (seg.coreTokens.some((ct) => isTokenFuzzyMatch(qt, ct))) {
            fuzzyMatches += 1;
          } else if (
            qt.length >= 4 &&
            seg.coreTokens.some((ct) => {
              if (ct.length < 4) return false;
              const pa = toPhoneticSkeletonFa(qt).replace(/\s+/g, '');
              const pb = toPhoneticSkeletonFa(ct).replace(/\s+/g, '');
              const pd = levenshteinDistance(pa, pb);
              const maxL = Math.max(pa.length, pb.length);
              return pd === 0 || (maxL >= 5 && pd <= 1) || (maxL >= 6 && pd <= 2 && Math.abs(pa.length - pb.length) <= 2);
            })
          ) {
            phoneticMatches += 1;
          }
        }
        if (exactMatches > 0 || fuzzyMatches > 0 || phoneticMatches > 0) {
          const allMatched = exactMatches + fuzzyMatches + phoneticMatches === effectiveQTokens.length;
          if (allMatched && exactMatches >= 1) {
            score = 440 + exactMatches * 35 + fuzzyMatches * 15 + phoneticMatches * 12;
            reason = 'token_fuzzy_all';
          } else if (allMatched && fuzzyMatches >= 1 && qCore.length >= 4) {
            score = 360 + fuzzyMatches * 25;
            reason = 'fuzzy_all';
          } else if (allMatched && phoneticMatches >= 1 && qCore.length >= 4) {
            score = 310 + phoneticMatches * 20;
            reason = 'phonetic_asr';
          } else if (exactMatches > 0) {
            const matchRatio = exactMatches / effectiveQTokens.length;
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
          debt: parseAmount(c['مانده بدهی فعلی (تومان)']),
          score,
          reason,
          hadMainPrefixStripped: seg.hadMainPrefixStripped
        });
      }
    }

    if (!scored.length) return empty;
    scored.sort((a, b) => b.score - a.score);

    const top = scored[0];
    const second = scored[1] || null;
    const isTrueFullExact = top.score >= 1000 && (!second || second.score < 1000);

    // Ambiguity case 1: Single-word query where top only became exact_core via prefix stripping (e.g. "دهنوی" vs "فروشگاه دهنوی" and "مجید دهنوی")
    const isPrefixStrippedAmbiguous =
      top.score === 920 &&
      top.reason === 'exact_core' &&
      top.hadMainPrefixStripped &&
      qTokens.length === 1 &&
      Boolean(second) &&
      (second.reason === 'all_tokens' || second.reason === 'exact_core' || second.reason === 'exact_alias');

    // Ambiguity case 2: Two identical-tier or close-scoring candidates (e.g. "علی" -> "علی رسایی" & "علی رسولی")
    const isTiedOrCloseAmbiguous =
      !isTrueFullExact &&
      Boolean(second) &&
      (
        isPrefixStrippedAmbiguous ||
        (top.score === second.score) ||
        (top.score < 920 && Math.abs(top.score - second.score) <= 30)
      );

    // Ambiguity case 3: Multi-token query where only partial tokens matched (wrong surname)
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
      // Keep only meaningful competing candidates (not weak noise)
      const competing = scored.filter((s) =>
        isPrefixStrippedAmbiguous
          ? s.score >= 700
          : (top.score - s.score <= 60 || s.score >= 700)
      ).slice(0, 5);
      return {
        best: null,
        exact: false,
        ambiguous: true,
        score: top.score,
        candidates: competing.length >= 2 ? competing : scored.slice(0, 5)
      };
    }

    const isPhoneticAsr = top.reason === 'phonetic_asr';
    return {
      best: isPhoneticAsr ? null : top.customer,
      suggestion: isPhoneticAsr ? top.customer : null,
      needsConfirmation: isPhoneticAsr,
      confirmQuestionFa: isPhoneticAsr ? `منظورت «${top.name}» (${top.code}) است؟` : null,
      exact: top.score >= 920,
      ambiguous: false,
      score: top.score,
      candidates: scored.slice(0, 5)
    };
  }

  // =========================================================================
  // 4. CATALOG / OFFICIAL PRODUCT MATCHING (PURE JS, UNIT = عدد)
  // =========================================================================
  function getCatalogItemCanonical(rawName) {
    const norm = normalizeFa(rawName);
    const compact = norm.replace(/\s+/g, '');
    if (!norm) return '';
    for (const prod of OFFICIAL_PRODUCT_PATTERNS) {
      for (const alias of prod.aliases) {
        const aNorm = normalizeFa(alias);
        const aComp = aNorm.replace(/\s+/g, '');
        if (norm === aNorm || compact === aComp) return prod.canonical;
      }
    }
    // Check substring carefully: درپوش کلکتور BEFORE کلکتور
    if (norm.includes('درپوش') || norm.includes('در پوش') || norm.includes('سرپوش')) return 'درپوش کلکتور';
    if (norm.includes('کلکتور') || norm.includes('کلکتر') || norm.includes('کالکتور') || norm.includes('کولکتور')) return 'کلکتور';
    if (norm.includes('بالاتنه') || norm.includes('بالا تنه')) return 'بالاتنه';
    if (norm.includes('مغزی')) return 'مغزی';
    if (norm.includes('دنباله') || norm.includes('دمباله')) return 'دنباله';
    if (norm.includes('تبدیل')) return 'تبدیل';
    return '';
  }

  function matchCatalogItem(queryName, items = [], { code = '' } = {}) {
    const list = Array.isArray(items) ? items : [];
    const empty = { best: null, exact: false, ambiguous: false, candidates: [] };
    if (!list.length) return empty;

    // 1. Direct item code match
    const rawCode = toLatinDigits(String(code || '')).trim().toUpperCase();
    const rawQuery = toLatinDigits(String(queryName || '')).trim();
    const codeLike = /^P[-\s]?\d+$/i.test(rawQuery) ? rawQuery.toUpperCase().replace(/\s+/, '-') : '';
    const codeToTry = rawCode || codeLike;
    if (codeToTry) {
      const normalizedCode = codeToTry.replace(/^P[-\s]?(\d+)$/i, 'P-$1');
      const byCode = list.find((it) => {
        const iCode = toLatinDigits(String(it['کد کالا'] || '')).trim().toUpperCase().replace(/^P[-\s]?(\d+)$/, 'P-$1');
        return iCode === normalizedCode || iCode === codeToTry;
      });
      if (byCode) {
        return { best: byCode, exact: true, ambiguous: false, candidates: [byCode] };
      }
    }

    const qNorm = normalizeFa(rawQuery);
    if (!qNorm) return empty;
    const qCompact = qNorm.replace(/\s+/g, '');
    const qCanonical = getCatalogItemCanonical(rawQuery);

    // 2. Exact normalized match against live catalog
    const exactMatch = list.find((it) => {
      const iNorm = normalizeFa(it['نام کالا / خدمات']);
      return iNorm === qNorm || iNorm.replace(/\s+/g, '') === qCompact;
    });
    if (exactMatch) {
      return { best: exactMatch, exact: true, ambiguous: false, candidates: [exactMatch] };
    }

    // 3. Official canonical product match (درپوش کلکتور distinct from کلکتور)
    if (qCanonical) {
      const canonicalNorm = normalizeFa(qCanonical);
      // Prefer exact canonical name in live catalog first (e.g. exact "کلکتور" over "کلکتور یک اینچ")
      const exactCanon = list.find((it) => normalizeFa(it['نام کالا / خدمات']) === canonicalNorm);
      if (exactCanon) {
        return { best: exactCanon, exact: true, ambiguous: false, candidates: [exactCanon] };
      }
      const canonMatches = list.filter((it) => getCatalogItemCanonical(it['نام کالا / خدمات']) === qCanonical);
      if (canonMatches.length === 1) {
        return { best: canonMatches[0], exact: true, ambiguous: false, candidates: canonMatches };
      }
      if (canonMatches.length > 1) {
        // Prefer the shortest/cleanest official name if one starts with canonical
        const sorted = [...canonMatches].sort((a, b) =>
          String(a['نام کالا / خدمات'] || '').length - String(b['نام کالا / خدمات'] || '').length
        );
        return { best: sorted[0], exact: false, ambiguous: false, candidates: sorted };
      }
    }

    // 4. Safe substring / token fallback for any custom non-official items in live sheet
    const subMatches = list.filter((it) => {
      const iNorm = normalizeFa(it['نام کالا / خدمات']);
      if (!iNorm) return false;
      // Never let "کلکتور" accidentally match "درپوش کلکتور"
      if (qCanonical === 'کلکتور' && iNorm.includes('درپوش')) return false;
      return iNorm.includes(qNorm) || qNorm.includes(iNorm);
    });
    if (subMatches.length === 1) {
      return { best: subMatches[0], exact: false, ambiguous: false, candidates: subMatches };
    }
    if (subMatches.length > 1) {
      return { best: null, exact: false, ambiguous: true, candidates: subMatches.slice(0, 5) };
    }

    return empty;
  }

  // =========================================================================
  // 5. LIGHTWEIGHT SHEET AUTO-REFRESH WITH 15-SECOND COOLDOWN
  // =========================================================================
  async function maybeRefreshSheet({ refreshFn = null, getStateFn = null, now = Date.now(), force = false } = {}) {
    const fn = typeof refreshFn === 'function'
      ? refreshFn
      : (typeof globalScope !== 'undefined' && globalScope.AbanApp && typeof globalScope.AbanApp.reloadFromBackend === 'function'
          ? () => globalScope.AbanApp.reloadFromBackend(false)
          : null);

    if (!fn) {
      return { refreshed: false, skippedByCooldown: false, state: null };
    }

    if (!force && lastAutoRefreshAt > 0 && (now - lastAutoRefreshAt) < REFRESH_COOLDOWN_MS) {
      return { refreshed: false, skippedByCooldown: true, state: null };
    }

    lastAutoRefreshAt = now;
    try {
      await fn();
      const nextState = typeof getStateFn === 'function'
        ? getStateFn()
        : (typeof globalScope !== 'undefined' && globalScope.AbanApp && typeof globalScope.AbanApp.getState === 'function'
            ? globalScope.AbanApp.getState()
            : null);
      return { refreshed: true, skippedByCooldown: false, state: nextState };
    } catch (err) {
      return { refreshed: false, skippedByCooldown: false, error: err?.message || 'refresh_failed', state: null };
    }
  }

  function resetRefreshCooldown() {
    lastAutoRefreshAt = 0;
  }

  async function resolveCustomerWithRefresh(queryName, appState = {}, { code = '', refreshFn = null, getStateFn = null, now = Date.now() } = {}) {
    let state = appState || {};
    let res = matchCustomers(queryName, state.customers || [], { code });
    let refreshedFromSheet = false;

    if (!res.best && !res.ambiguous && !res.needsConfirmation && (queryName || code)) {
      const ref = await maybeRefreshSheet({ refreshFn, getStateFn, now });
      if (ref.refreshed && ref.state) {
        state = ref.state;
        refreshedFromSheet = true;
        res = matchCustomers(queryName, state.customers || [], { code });
      }
    }

    return { ...res, state, refreshedFromSheet };
  }

  async function resolveItemWithRefresh(queryName, appState = {}, { code = '', refreshFn = null, getStateFn = null, now = Date.now() } = {}) {
    let state = appState || {};
    let res = matchCatalogItem(queryName, state.items || [], { code });
    let refreshedFromSheet = false;

    if (!res.best && !res.ambiguous && !res.needsConfirmation && (queryName || code)) {
      const ref = await maybeRefreshSheet({ refreshFn, getStateFn, now });
      if (ref.refreshed && ref.state) {
        state = ref.state;
        refreshedFromSheet = true;
        res = matchCatalogItem(queryName, state.items || [], { code });
      }
    }

    return { ...res, state, refreshedFromSheet };
  }

  // =========================================================================
  // 6. DETERMINISTIC ITEM & CUSTOMER EXTRACTION FROM RAW PERSIAN TEXT
  // =========================================================================
  function buildCatalogSearchTerms(catalogItems = []) {
    const terms = [];
    const seen = new Set();

    // Add all official aliases first (longest first so "درپوش کلکتور" wins before "کلکتور" and "درپوش")
    for (const prod of OFFICIAL_PRODUCT_PATTERNS) {
      for (const alias of prod.aliases) {
        const norm = normalizeFa(alias);
        if (norm && !seen.has(norm)) {
          seen.add(norm);
          terms.push({ phrase: norm, canonical: prod.canonical, catalogItem: null });
        }
      }
    }

    // Add any live catalog item names too
    for (const it of catalogItems) {
      const norm = normalizeFa(it['نام کالا / خدمات']);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        terms.push({ phrase: norm, canonical: getCatalogItemCanonical(norm) || it['نام کالا / خدمات'], catalogItem: it });
      }
    }

    // Sort longest phrase first to prevent partial shadowing
    terms.sort((a, b) => b.phrase.length - a.phrase.length);
    return terms;
  }

  /**
   * Normalizes Persian spoken & numeric fractional pipe/collector sizes BEFORE spoken-number
   * conversion so "یک و یک چهارم اینچ" is never mis-summed as "2 چهارم اینچ" and matches
   * stored variants like "۱ و ۱/۴ اینچ", "۳/۴ اینچ", "۱/۲ اینچ", "1.25 اینچ", etc.
   */
  function normalizeSpokenSizePhrases(raw) {
    let s = toLatinDigits(String(raw ?? ''))
      .replace(/[آأإٱ]/g, 'ا')
      .replace(/[يىئ]/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/[ةۀ]/g, 'ه')
      .replace(/[\u200c\u200d]/g, ' ')
      .replace(/\s+/g, ' ');

    // Compound mixed fractions first (longest first!)
    s = s
      .replace(/(?:یک|1)\s*و\s*(?:یک\s*چهارم|1\s*چهارم|1\s*\/\s*4|ربع)/g, ' sz1q4 ')
      .replace(/\b1[./٫]25\b/g, ' sz1q4 ')
      .replace(/(?:یک|1)\s*و\s*(?:سه\s*چهارم|3\s*چهارم|3\s*\/\s*4)/g, ' sz1q34 ')
      .replace(/\b1[./٫]75\b/g, ' sz1q34 ')
      .replace(/(?:یک|1)\s*و\s*(?:یک\s*دوم|1\s*دوم|1\s*\/\s*2|نیم)/g, ' sz1q2 ')
      .replace(/\b1[./٫]5\b/g, ' sz1q2 ')
      // Simple fractions
      .replace(/(?:سه\s*چهارم|3\s*چهارم|3\s*\/\s*4|\b0[./٫]75\b)/g, ' sz3q4 ')
      .replace(/(?:یک\s*دوم|1\s*دوم|1\s*\/\s*2|\bنیم\b|\b0[./٫]5\b)/g, ' sz1q2 ')
      .replace(/(?:یک\s*چهارم|1\s*چهارم|1\s*\/\s*4|\bربع\b|\b0[./٫]25\b)/g, ' sz1q4 ');

    return s.replace(/\s+/g, ' ').trim();
  }

  function extractItemsFromText(rawText, catalogItems = []) {
    const preNormalized = normalizeSpokenSizePhrases(rawText);
    const converted = convertSpokenNumbersInText(preNormalized);
    if (!converted) return { items: [], remainingText: '', convertedText: '' };

    const terms = buildCatalogSearchTerms(catalogItems);
    const tokens = converted.split(' ').filter(Boolean);
    const consumed = new Array(tokens.length).fill(false);
    const foundItems = [];

    // Precompute start indices of all product mentions so one item's scan never steals tokens from the next item
    const productStarts = new Set();
    for (let idx = 0; idx < tokens.length; idx += 1) {
      for (const term of terms) {
        const tt = term.phrase.split(' ');
        if (idx + tt.length <= tokens.length) {
          let m = true;
          for (let k = 0; k < tt.length; k += 1) {
            if (tokens[idx + k] !== tt[k]) { m = false; break; }
          }
          if (m) { productStarts.add(idx); break; }
        }
      }
    }

    for (let i = 0; i < tokens.length; i += 1) {
      if (consumed[i]) continue;

      let matchedTerm = null;
      let matchedLen = 0;

      for (const term of terms) {
        const termTokens = term.phrase.split(' ');
        if (i + termTokens.length > tokens.length) continue;
        let ok = true;
        for (let k = 0; k < termTokens.length; k += 1) {
          if (consumed[i + k] || tokens[i + k] !== termTokens[k]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          matchedTerm = term;
          matchedLen = termTokens.length;
          break;
        }
      }

      if (!matchedTerm) continue;

      // Mark item name tokens consumed
      for (let k = 0; k < matchedLen; k += 1) consumed[i + k] = true;

      // Look BEFORE item for quantity: e.g. "5 عدد کلکتور" or "5 کلکتور"
      let qty = 0;
      let qtyStart = i;
      if (i >= 2 && tokens[i - 1] === 'عدد' && /^\d+$/.test(tokens[i - 2]) && !consumed[i - 1] && !consumed[i - 2]) {
        qty = Number(tokens[i - 2]);
        consumed[i - 1] = true;
        consumed[i - 2] = true;
        qtyStart = i - 2;
      } else if (i >= 1 && /^\d+$/.test(tokens[i - 1]) && !consumed[i - 1]) {
        qty = Number(tokens[i - 1]);
        consumed[i - 1] = true;
        qtyStart = i - 1;
      }

      // Compute safe scan boundary for this item's modifiers (stops at next product or conjunction "و")
      let afterIdx = i + matchedLen;
      let itemEndBound = Math.min(tokens.length, afterIdx + 10);
      for (let b = afterIdx; b < itemEndBound; b += 1) {
        if (tokens[b] === 'و' || productStarts.has(b)) {
          itemEndBound = b;
          break;
        }
      }

      let variantLabel = '';
      let variantPrice = 0;
      let holeCount = 0;
      const isCollector =
        matchedTerm.canonical === 'کلکتور' ||
        Boolean(
          typeof globalScope !== 'undefined' &&
          globalScope.AbanData &&
          typeof globalScope.AbanData.isCollectorProduct === 'function' &&
          globalScope.AbanData.isCollectorProduct(matchedTerm.canonical)
        );

      const productVariants =
        typeof globalScope !== 'undefined' &&
        globalScope.AbanData &&
        typeof globalScope.AbanData.getVariantsForProduct === 'function'
          ? globalScope.AbanData.getVariantsForProduct(matchedTerm.canonical)
          : [];

      // Try matching defined variants (longest phrase first) anywhere in this item's window (before OR after holeCount!)
      if (productVariants.length > 0) {
        const sortedVariants = [...productVariants]
          .map((v) => ({
            raw: v,
            normTokens: convertSpokenNumbersInText(normalizeSpokenSizePhrases(v.label)).split(' ').filter(Boolean)
          }))
          .filter((v) => v.normTokens.length > 0)
          .sort((a, b) => b.normTokens.length - a.normTokens.length);

        for (let scan = afterIdx; scan < itemEndBound && !variantLabel; scan += 1) {
          if (consumed[scan]) continue;
          for (const sv of sortedVariants) {
            if (scan + sv.normTokens.length > itemEndBound) continue;
            let allMatch = true;
            for (let k = 0; k < sv.normTokens.length; k += 1) {
              if (consumed[scan + k] || tokens[scan + k] !== sv.normTokens[k]) {
                allMatch = false;
                break;
              }
            }
            if (allMatch) {
              variantLabel = sv.raw.label;
              variantPrice = parseAmount(sv.raw.price);
              for (let k = 0; k < sv.normTokens.length; k += 1) consumed[scan + k] = true;
              if (scan === afterIdx) afterIdx = scan + sv.normTokens.length;
              break;
            }
          }
        }
      }

      // For کلکتور, look for "<N> حفره" / "<N> شاخه" anywhere in this item's window
      if (isCollector) {
        for (let scan = i + matchedLen; scan < itemEndBound - 1; scan += 1) {
          if (consumed[scan] || consumed[scan + 1]) continue;
          if (/^\d+$/.test(tokens[scan]) && /^(حفره|حفره‌ای|حفره ای|شاخه|خروجی)$/.test(tokens[scan + 1])) {
            const hVal = Number(tokens[scan]);
            if (hVal >= 1 && hVal <= 50) {
              holeCount = hVal;
              consumed[scan] = true;
              consumed[scan + 1] = true;
              if (scan === afterIdx) afterIdx = scan + 2;
              break;
            }
          }
        }
      }

      // Advance afterIdx past already-consumed tokens
      while (afterIdx < tokens.length && consumed[afterIdx]) afterIdx += 1;

      // Look AFTER item for quantity if not found before: e.g. "کلکتور 5 عدد" or "کلکتور 5"
      // Guard: never treat a number followed by اینچ/حفره/سانت/و as quantity
      if (qty <= 0 && afterIdx < tokens.length && /^\d+$/.test(tokens[afterIdx]) && !consumed[afterIdx]) {
        const nextTok = tokens[afterIdx + 1] || '';
        if (!/^(اینچ|حفره|سانت|میلی|تومان|تومن)$/.test(nextTok)) {
          qty = Number(tokens[afterIdx]);
          consumed[afterIdx] = true;
          afterIdx += 1;
          if (afterIdx < tokens.length && tokens[afterIdx] === 'عدد' && !consumed[afterIdx]) {
            consumed[afterIdx] = true;
            afterIdx += 1;
          }
        }
      }

      // Look AFTER item for optional spoken unit price: e.g. "فی 250000 تومان", "قیمت 150000", "دونه ای 200000"
      let unitPriceOverride = 0;
      if (afterIdx < tokens.length && /^(فی|قیمت|دونه|هر|به)$/.test(tokens[afterIdx])) {
        let pIdx = afterIdx + 1;
        if (tokens[afterIdx] === 'دونه' && tokens[pIdx] === 'ای') pIdx += 1;
        if (tokens[afterIdx] === 'هر' && tokens[pIdx] === 'عدد') pIdx += 1;
        if (tokens[afterIdx] === 'به' && tokens[pIdx] === 'قیمت') pIdx += 1;
        if (pIdx < tokens.length && /^\d+$/.test(tokens[pIdx])) {
          unitPriceOverride = Number(tokens[pIdx]);
          for (let c = afterIdx; c <= pIdx; c += 1) consumed[c] = true;
          if (pIdx + 1 < tokens.length && /^(تومان|تومن)$/.test(tokens[pIdx + 1])) {
            consumed[pIdx + 1] = true;
          }
        }
      }

      // Look AFTER item for optional per-item percentage discount:
      // e.g. "با 15 درصد تخفیف", "15% تخفیف", "15 درصد تخفیف", "تخفیف 10 درصد"
      let discountPercent = 0;
      const maxDiscScan = Math.min(tokens.length, afterIdx + 5);
      for (let dIdx = afterIdx; dIdx < maxDiscScan; dIdx += 1) {
        if (consumed[dIdx]) continue;
        // Stop scanning if we hit a conjunction + another number/product
        if (tokens[dIdx] === 'و') break;
        const tok = tokens[dIdx];
        const pctInline = tok.match(/^(\d+(?:\.\d+)?)[%٪]$/);
        if (pctInline) {
          const val = Math.min(100, Math.max(0, Number(pctInline[1]) || 0));
          discountPercent = val;
          consumed[dIdx] = true;
          if (dIdx > afterIdx && tokens[dIdx - 1] === 'با' && !consumed[dIdx - 1]) consumed[dIdx - 1] = true;
          if (dIdx + 1 < tokens.length && tokens[dIdx + 1] === 'تخفیف' && !consumed[dIdx + 1]) consumed[dIdx + 1] = true;
          break;
        }
        if (/^\d+(?:\.\d+)?$/.test(tok) && dIdx + 1 < tokens.length && /^(درصد|[%٪])$/.test(tokens[dIdx + 1]) && !consumed[dIdx + 1]) {
          const val = Math.min(100, Math.max(0, Number(tok) || 0));
          discountPercent = val;
          consumed[dIdx] = true;
          consumed[dIdx + 1] = true;
          if (dIdx > afterIdx && tokens[dIdx - 1] === 'با' && !consumed[dIdx - 1]) consumed[dIdx - 1] = true;
          if (dIdx > afterIdx && tokens[dIdx - 1] === 'تخفیف' && !consumed[dIdx - 1]) consumed[dIdx - 1] = true;
          if (dIdx + 2 < tokens.length && tokens[dIdx + 2] === 'تخفیف' && !consumed[dIdx + 2]) consumed[dIdx + 2] = true;
          break;
        }
      }

      // Resolve against real catalog
      const catalogMatch = matchCatalogItem(matchedTerm.canonical, catalogItems);
      const liveItem = catalogMatch.best || matchedTerm.catalogItem || null;

      foundItems.push({
        queryName: matchedTerm.canonical,
        matchedItem: liveItem,
        qty,
        variantLabel,
        variantPrice,
        holeCount,
        discountPercent,
        unitPriceOverride,
        tokenStart: qtyStart
      });
    }

    // Remaining unconsumed tokens (useful for extracting customer phrase)
    const remainingTokens = tokens.filter((_, idx) => !consumed[idx]);
    return {
      items: foundItems,
      remainingText: remainingTokens.join(' ').trim(),
      convertedText: converted
    };
  }

  function extractCustomerQueryFromRemaining(remainingText, customers = []) {
    let s = normalizeFa(remainingText);
    if (!s) return '';

    // Check explicit customer code anywhere first
    const codeMatch = toLatinDigits(remainingText).match(/\bC[-\s]?(\d+)\b/i);
    if (codeMatch) return `C-${codeMatch[1]}`;

    // 1. Cut trailing clause words and everything after them!
    // First isolate slice after customer preposition if present (e.g. "فاکتور به علی رسایی برام بزن که توش...")
    const prepMatch = s.match(/(?:^|\s)(?:به نام|بنام|برای|واسه|به)\s+(.+)$/);
    let candidateSlice = prepMatch ? prepMatch[1].trim() : s;

    // Truncate at first trailing clause marker (که، توش، توی، شامل، برام، بزن، صادر، اینکه، داشته، باشه، ...)
    const CLAUSE_CUT_WORDS = new Set([
      'که', 'توش', 'توی', 'شامل', 'برام', 'برایم', 'بزن', 'بنویس', 'صادر',
      'اینکه', 'داشته', 'باشه', 'میخوام', 'بده', 'ثبت', 'هستی', 'هست', 'است'
    ]);
    const sliceTokens = candidateSlice.split(' ').filter(Boolean);
    const cutIdx = sliceTokens.findIndex((tok) => CLAUSE_CUT_WORDS.has(tok));
    if (cutIdx > 0) {
      candidateSlice = sliceTokens.slice(0, cutIdx).join(' ');
    }

    // 2. Strip common invoice command boilerplate tokens (Unicode-safe token filtering)
    const BOILERPLATE_WORDS = new Set([
      'یه', 'یک', 'فاکتور', 'پیش', 'فروش', 'بزن', 'بنویس', 'صادر', 'ثبت', 'درست',
      'اماده', 'برام', 'برایم', 'برای', 'واسه', 'به', 'نام', 'بنام', 'بابت', 'مشتری',
      'لطفا', 'میخوام', 'می', 'خواهم', 'خوام', 'کن', 'بده', 'تومان', 'تومن',
      'عدد', 'تا', 'دونه', 'با', 'و', 'رو', 'را', 'از', 'هم', 'که', 'توش', 'توی',
      'شامل', 'اینکه', 'داشته', 'باشه', 'هستی'
    ]);
    const cleanedTokens = candidateSlice
      .split(' ')
      .filter((tok) => tok && !/^\d+$/.test(tok) && !BOILERPLATE_WORDS.has(tok));
    const cleaned = cleanedTokens.join(' ').trim();
    if (!cleaned) return '';

    // 3. Direct exact/best match on cleaned phrase
    const direct = matchCustomers(cleaned, customers);
    if (direct.best && !direct.ambiguous) return cleaned;

    // 4. If extra stray words remain, try contiguous sub-phrases (longest first, up to 3 words)
    const words = cleaned.split(' ').filter(Boolean);
    for (let len = Math.min(3, words.length); len >= 1; len -= 1) {
      for (let start = 0; start <= words.length - len; start += 1) {
        const sub = words.slice(start, start + len).join(' ');
        const subCore = stripHonorifics(sub);
        if (!subCore || subCore.length < 2) continue;
        const m = matchCustomers(sub, customers);
        if (m.best && !m.ambiguous) return sub;
      }
    }

    return cleaned;
  }

  // =========================================================================
  // 7. STRUCTURED INVOICE BUILDER (PURE JS MATH + MISSING/AMBIGUITY REPORT)
  // =========================================================================
  function buildStructuredInvoiceResult({
    intent = 'invoice',
    normalizedText = '',
    customerQuery = '',
    customerMatch = null,
    rawLines = [],
    catalogItems = [],
    discount = 0,
    shipping = 0,
    note = '',
    refreshedFromSheet = false
  }) {
    const isProforma = intent === 'proforma';
    const missingFields = [];
    const ambiguities = [];

    // 1. Customer resolution
    let resolvedCustomer = null;
    if (customerMatch && customerMatch.ambiguous && customerMatch.candidates.length > 0) {
      ambiguities.push({
        field: 'customer',
        query: customerQuery,
        candidates: customerMatch.candidates.map((c) => ({
          code: c.code || c.customer?.['کد مشتری'] || '',
          name: c.name || c.customer?.['نام مشتری'] || '',
          debt: parseAmount(c.customer?.['مانده بدهی فعلی (تومان)'])
        }))
      });
    } else if (customerMatch && customerMatch.needsConfirmation && customerMatch.suggestion) {
      const s = customerMatch.suggestion;
      ambiguities.push({
        field: 'customer',
        type: 'confirm_suggestion',
        query: customerQuery,
        confirmQuestionFa: customerMatch.confirmQuestionFa || `منظورت «${s['نام مشتری']}» است؟`,
        candidates: [{
          code: s['کد مشتری'] || '',
          name: s['نام مشتری'] || '',
          debt: parseAmount(s['مانده بدهی فعلی (تومان)'])
        }]
      });
    } else if (customerMatch && customerMatch.best) {
      const c = customerMatch.best;
      resolvedCustomer = {
        code: c['کد مشتری'] || '',
        name: c['نام مشتری'] || '',
        phone: c['شماره تماس'] || '',
        currentDebt: parseAmount(c['مانده بدهی فعلی (تومان)']),
        raw: c
      };
    } else if (!isProforma) {
      missingFields.push(customerQuery ? `customer_not_found:${customerQuery}` : 'customer');
    }

    // 2. Line items resolution & PURE JS MATH (unit = عدد)
    const computedItems = [];
    const unknownItems = [];

    for (const rl of rawLines) {
      const qName = String(rl.itemName || rl.name || rl.queryName || '').trim();
      const qCode = String(rl.itemCode || rl.code || '').trim();
      let liveItem = rl.matchedItem || null;

      if (!liveItem) {
        const m = matchCatalogItem(qName, catalogItems, { code: qCode });
        if (m.ambiguous && m.candidates.length > 0) {
          ambiguities.push({
            field: 'item',
            query: qName || qCode,
            candidates: m.candidates.map((it) => ({
              code: it['کد کالا'] || '',
              name: it['نام کالا / خدمات'] || '',
              unit: 'عدد',
              price: parseAmount(it['قیمت واحد (تومان)'])
            }))
          });
          continue;
        }
        liveItem = m.best;
      }

      if (!liveItem) {
        unknownItems.push(qName || qCode || 'کالای نامشخص');
        missingFields.push(`item_not_found:${qName || qCode || 'نامشخص'}`);
        continue;
      }

      const officialName = String(liveItem['نام کالا / خدمات'] || qName).trim();
      const qty = Math.max(0, Number(rl.qty ?? rl.quantity ?? rl.branches ?? 0) || 0);
      if (qty <= 0) {
        missingFields.push(`qty:${officialName}`);
      }

      const catalogPrice = parseAmount(liveItem['قیمت واحد (تومان)']);
      const overridePrice = parseAmount(rl.unitPriceOverride ?? rl.unit_price_override ?? 0);
      const isCollector = officialName.includes('کلکتور') && !officialName.includes('درپوش');
      const variantLabel = String(rl.variantLabel || rl.variant || rl.size || '').trim();
      const holeCount = isCollector ? Math.max(0, Number(rl.holeCount ?? rl.holes ?? 0) || 0) : 0;

      // Resolve variant rate if defined in AbanData
      let matchedVariantPrice = parseAmount(rl.variantPrice || 0);
      const allVariants =
        typeof globalScope !== 'undefined' &&
        globalScope.AbanData &&
        typeof globalScope.AbanData.getVariantsForProduct === 'function'
          ? globalScope.AbanData.getVariantsForProduct(officialName)
          : [];
      if (!matchedVariantPrice && variantLabel && allVariants.length > 0) {
        const vNorm = normalizeFa(variantLabel);
        const foundVar = allVariants.find((v) => normalizeFa(v.label) === vNorm);
        if (foundVar) matchedVariantPrice = parseAmount(foundVar.price);
      }

      let baseUnitPrice = catalogPrice;
      let ratePerHole = 0;
      if (isCollector && holeCount > 0) {
        ratePerHole = matchedVariantPrice > 0
          ? matchedVariantPrice
          : (allVariants[0] ? parseAmount(allVariants[0].price) : catalogPrice);
        baseUnitPrice = ratePerHole * holeCount;
      } else if (matchedVariantPrice > 0) {
        baseUnitPrice = matchedVariantPrice;
      }

      const unitPrice = overridePrice > 0 ? overridePrice : baseUnitPrice;
      if (unitPrice <= 0) {
        missingFields.push(`unitPrice:${officialName}`);
      }

      const displayName =
        typeof globalScope !== 'undefined' &&
        globalScope.AbanData &&
        typeof globalScope.AbanData.formatItemDisplayName === 'function'
          ? globalScope.AbanData.formatItemDisplayName(officialName, variantLabel, holeCount)
          : (variantLabel ? `${officialName} ${variantLabel}` : officialName);

      const grossTotal = qty > 0 && unitPrice > 0 ? qty * unitPrice : 0;
      const rawDiscPct = Number(rl.discountPercent ?? rl.discount_percent ?? 0) || 0;
      const discountPercent = Math.min(100, Math.max(0, rawDiscPct));
      const discountAmount = discountPercent > 0 ? Math.round((grossTotal * discountPercent) / 100) : 0;
      const lineTotal = Math.max(0, grossTotal - discountAmount);

      computedItems.push({
        code: liveItem['کد کالا'] || '',
        name: displayName,
        itemCode: liveItem['کد کالا'] || '',
        itemName: displayName,
        baseName: officialName,
        variantLabel,
        holeCount,
        ratePerHole,
        unit: 'عدد',
        isPort: false,
        qty,
        totalQty: qty,
        unitPrice,
        catalogPrice: baseUnitPrice,
        priceOverridden: overridePrice > 0 && overridePrice !== baseUnitPrice,
        grossTotal,
        discountPercent,
        discountAmount,
        lineTotal,
        rowTotal: lineTotal,
        rawItem: liveItem
      });
    }

    if (computedItems.length === 0 && unknownItems.length === 0 && !ambiguities.some((a) => a.field === 'item')) {
      missingFields.push('items');
    }

    // 3. Deterministic totals (NO LLM math!)
    const subtotalBeforeDiscount = computedItems.reduce((sum, l) => sum + (l.grossTotal || l.lineTotal), 0);
    const itemsDiscountTotal = computedItems.reduce((sum, l) => sum + (l.discountAmount || 0), 0);
    const subtotal = computedItems.reduce((sum, l) => sum + l.lineTotal, 0);
    const cleanDiscount = Math.max(0, parseAmount(discount));
    const totalDiscount = itemsDiscountTotal + cleanDiscount;
    const cleanShipping = Math.max(0, parseAmount(shipping));
    const total = Math.max(0, subtotal - cleanDiscount + cleanShipping);
    const prevBalance = resolvedCustomer ? resolvedCustomer.currentDebt : 0;
    const newBalance = isProforma ? prevBalance : prevBalance + total;

    const ok = ambiguities.length === 0 && missingFields.length === 0 && computedItems.length > 0 && total > 0 && (isProforma || Boolean(resolvedCustomer));

    // 4. Single concise Persian follow-up question OR ready preview summary
    let nextQuestionFa = null;
    let previewSummaryFa = null;

    if (ambiguities.length > 0) {
      const firstAmb = ambiguities[0];
      if (firstAmb.type === 'confirm_suggestion' && firstAmb.confirmQuestionFa) {
        nextQuestionFa = firstAmb.confirmQuestionFa;
      } else if (firstAmb.field === 'customer') {
        const listStr = firstAmb.candidates
          .map((c, idx) => `${toPersianDigits(idx + 1)}) ${c.name} (${c.code})`)
          .join(' — ');
        nextQuestionFa = `چند مشتری مشابه «${firstAmb.query}» پیدا شد؛ منظورتان کدام است؟ ${listStr}`;
      } else {
        const listStr = firstAmb.candidates
          .map((c, idx) => `${toPersianDigits(idx + 1)}) ${c.name} (${formatToman(c.price)})`)
          .join(' — ');
        nextQuestionFa = `چند کالا مشابه «${firstAmb.query}» پیدا شد؛ کدام کالا مد نظرتان است؟ ${listStr}`;
      }
    } else if (missingFields.length > 0) {
      const firstMissing = missingFields[0];
      if (firstMissing === 'customer') {
        nextQuestionFa = 'این فاکتور به نام کدام مشتری صادر شود؟';
      } else if (firstMissing.startsWith('customer_not_found:')) {
        const q = firstMissing.slice('customer_not_found:'.length);
        nextQuestionFa = `مشتری «${q}» حتی پس از بررسی لیست زنده پیدا نشد؛ نام دقیق‌تر یا کد مشتری را می‌فرمایید؟`;
      } else if (firstMissing === 'items') {
        nextQuestionFa = resolvedCustomer
          ? `مشتری «${resolvedCustomer.name}» انتخاب شد؛ چه کالاهایی و چند عدد بزنم؟`
          : 'کدام کالاها و به چه تعدادی در فاکتور ثبت شوند؟';
      } else if (firstMissing.startsWith('item_not_found:')) {
        const q = firstMissing.slice('item_not_found:'.length);
        nextQuestionFa = `کالای «${q}» در نرخ‌نامه پیدا نشد؛ از کالاهای رسمی (کلکتور، بالاتنه، مغزی، دنباله، تبدیل، درپوش کلکتور) کدام مد نظرتان است؟`;
      } else if (firstMissing.startsWith('qty:')) {
        const nm = firstMissing.slice('qty:'.length);
        nextQuestionFa = `تعداد «${nm}» چند عدد باشد؟`;
      } else if (firstMissing.startsWith('unitPrice:')) {
        const nm = firstMissing.slice('unitPrice:'.length);
        nextQuestionFa = `قیمت واحد «${nm}» در نرخ‌نامه صفر است؛ فی هر عدد را چقدر بزنم؟`;
      }
    } else if (ok) {
      const itemsSummary = computedItems
        .map((l) => `${toPersianDigits(l.qty)} عدد ${l.name} (${formatToman(l.lineTotal)})`)
        .join(' + ');
      const custLabel = resolvedCustomer ? `${resolvedCustomer.name} (${resolvedCustomer.code})` : 'مشتری عمومی';
      previewSummaryFa = `پیش‌نمایش ${isProforma ? 'پیش‌فاکتور' : 'فاکتور'} برای ${custLabel}: ${itemsSummary} — جمع کل: ${formatToman(total)}. آیا تایید می‌کنید ثبت شود؟`;
    }

    return {
      ok,
      intent: isProforma ? 'proforma' : 'invoice',
      normalizedText,
      customerQuery,
      customer: resolvedCustomer,
      items: computedItems,
      subtotal,
      subtotalBeforeDiscount,
      discount: totalDiscount,
      itemsDiscountTotal,
      shipping: cleanShipping,
      total,
      prevBalance,
      newBalance,
      note: String(note || '').trim(),
      missingFields,
      ambiguities,
      refreshedFromSheet,
      nextQuestionFa,
      previewSummaryFa
    };
  }

  /**
   * High-level entry point 1: Parse a raw Persian text or voice transcript directly.
   * Performs 15s-cooldown auto-refresh if customer or any item is not found on first pass.
   */
  async function parseInvoiceRequest(rawText, appState = {}, { refreshFn = null, getStateFn = null, now = Date.now() } = {}) {
    let state = appState || {};
    const norm = normalizeFa(rawText);
    const isProforma = /پیش\s*فاکتور/.test(norm);
    const intent = isProforma ? 'proforma' : 'invoice';

    let extracted = extractItemsFromText(rawText, state.items || []);
    let customerQuery = extractCustomerQueryFromRemaining(extracted.remainingText, state.customers || []);
    let customerMatch = customerQuery ? matchCustomers(customerQuery, state.customers || []) : null;

    const missingCust = !isProforma && (!customerMatch || (!customerMatch.best && !customerMatch.ambiguous));
    const missingItem = extracted.items.length === 0 || extracted.items.some((x) => !x.matchedItem);

    let refreshedFromSheet = false;
    if (missingCust || missingItem) {
      const ref = await maybeRefreshSheet({ refreshFn, getStateFn, now });
      if (ref.refreshed && ref.state) {
        state = ref.state;
        refreshedFromSheet = true;
        extracted = extractItemsFromText(rawText, state.items || []);
        customerQuery = extractCustomerQueryFromRemaining(extracted.remainingText, state.customers || []);
        customerMatch = customerQuery ? matchCustomers(customerQuery, state.customers || []) : null;
      }
    }

    return buildStructuredInvoiceResult({
      intent,
      normalizedText: extracted.convertedText,
      customerQuery,
      customerMatch,
      rawLines: extracted.items,
      catalogItems: state.items || [],
      refreshedFromSheet
    });
  }

  /**
   * High-level entry point 2: Resolve structured or semi-structured invoice arguments
   * (from LLM JSON or Gemini Live tool calls like propose_create_invoice).
   */
  async function resolveStructuredInvoice(
    {
      intent = 'invoice',
      customerCode = '',
      customerName = '',
      lines = null,
      itemsText = '',
      discount = 0,
      shipping = 0,
      note = ''
    } = {},
    appState = {},
    { refreshFn = null, getStateFn = null, now = Date.now() } = {}
  ) {
    let state = appState || {};
    let refreshedFromSheet = false;

    const custQuery = String(customerName || customerCode || '').trim();
    const custRes = await resolveCustomerWithRefresh(custQuery, state, {
      code: customerCode,
      refreshFn,
      getStateFn,
      now
    });
    state = custRes.state || state;
    if (custRes.refreshedFromSheet) refreshedFromSheet = true;

    // Normalize lines input: can be Array of objects, JSON string, or raw Persian text!
    let rawLines = [];
    if (Array.isArray(lines) && lines.length > 0) {
      rawLines = lines;
    } else if (typeof itemsText === 'string' && itemsText.trim()) {
      const trimmed = itemsText.trim();
      let parsedJson = null;
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try {
          const obj = JSON.parse(trimmed);
          parsedJson = Array.isArray(obj) ? obj : (Array.isArray(obj?.items) ? obj.items : [obj]);
        } catch (e) {}
      }
      if (parsedJson && parsedJson.length > 0) {
        rawLines = parsedJson;
      } else {
        rawLines = extractItemsFromText(trimmed, state.items || []).items;
      }
    }

    // If any item didn't match and we haven't refreshed yet, try one cooldown-gated refresh
    const hasUnmatchedItem = rawLines.some((rl) => {
      if (rl.matchedItem) return false;
      const m = matchCatalogItem(rl.itemName || rl.name || rl.queryName || '', state.items || [], { code: rl.itemCode || rl.code || '' });
      return !m.best && !m.ambiguous;
    });

    if (hasUnmatchedItem && !refreshedFromSheet) {
      const ref = await maybeRefreshSheet({ refreshFn, getStateFn, now });
      if (ref.refreshed && ref.state) {
        state = ref.state;
        refreshedFromSheet = true;
        if (typeof itemsText === 'string' && itemsText.trim() && !itemsText.trim().startsWith('[')) {
          rawLines = extractItemsFromText(itemsText, state.items || []).items;
        }
      }
    }

    return buildStructuredInvoiceResult({
      intent,
      normalizedText: normalizeFa(`${custQuery} ${itemsText || ''}`),
      customerQuery: custQuery,
      customerMatch: custRes,
      rawLines,
      catalogItems: state.items || [],
      discount,
      shipping,
      note,
      refreshedFromSheet
    });
  }

  /**
   * Detects whether a user's raw text is clearly an invoice / proforma creation command.
   */
  function isInvoiceCommand(rawText) {
    const norm = normalizeFa(rawText);
    if (!norm) return false;
    // Exclude read-only queries like "آخرین فاکتور", "فاکتورهای فلانی", "لیست فاکتور"
    if (/^(لیست|نمایش|اخرین|آخرین|سابقه|وضعیت|گزارش|حذف|پاک)\s+فاکتور/.test(norm)) return false;
    if (/^(برو به|صفحه)\s+فاکتور/.test(norm)) return false;
    if (/^فاکتور$/.test(norm)) return false;
    return /(فاکتور|پیش\s*فاکتور)/.test(norm) &&
      (/(بزن|بنویس|صادر|ثبت|واسه|برای|به نام|بنام|عدد|تا|دونه)/.test(norm) || extractItemsFromText(rawText, []).items.length > 0);
  }

  const api = {
    REFRESH_COOLDOWN_MS,
    OFFICIAL_PRODUCT_PATTERNS,
    toLatinDigits,
    toPersianDigits,
    parseAmount,
    formatToman,
    normalizeFa,
    normalizeCompact,
    toPhoneticSkeletonFa,
    stripHonorifics,
    levenshteinDistance,
    parsePersianNumberTokens,
    parsePersianNumberPhrase,
    convertSpokenNumbersInText,
    matchCustomers,
    matchCatalogItem,
    getCatalogItemCanonical,
    maybeRefreshSheet,
    resetRefreshCooldown,
    resolveCustomerWithRefresh,
    resolveItemWithRefresh,
    extractItemsFromText,
    extractCustomerQueryFromRemaining,
    parseInvoiceRequest,
    resolveStructuredInvoice,
    isInvoiceCommand
  };

  if (typeof globalScope !== 'undefined') {
    globalScope.AbanInvoiceMiddleware = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
