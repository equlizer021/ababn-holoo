/**
 * Aban Collector Accounting & Invoice Portal
 * Exact Google Sheets Schema Helpers, Delivery/Note Parsers & Realistic Brass Fittings Demo Data
 */

window.AbanData = (function () {
  const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

  function toPersianDigits(val) {
    if (val === null || val === undefined) return '';
    return String(val).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);
  }

  function toEnglishDigits(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632));
  }

  function parseAmount(val) {
    if (typeof val === 'number') return isFinite(val) ? Math.round(val) : 0;
    if (!val) return 0;
    const cleaned = toEnglishDigits(String(val)).replace(/[^0-9.-]/g, '');
    const num = Number(cleaned);
    return isFinite(num) ? Math.round(num) : 0;
  }

  function formatNumber(val, persian = true) {
    const num = parseAmount(val);
    const formatted = num.toLocaleString('en-US');
    return persian ? toPersianDigits(formatted) : formatted;
  }

  function formatToman(val, withUnit = true) {
    const formatted = formatNumber(val, true);
    return withUnit ? `${formatted} تومان` : formatted;
  }

  function getTodayJalali() {
    try {
      const parts = new Intl.DateTimeFormat('fa-IR-u-nu-latn', {
        timeZone: 'Asia/Tehran',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(new Date());
      const y = parts.find((p) => p.type === 'year')?.value || '1405';
      const m = parts.find((p) => p.type === 'month')?.value || '09';
      const d = parts.find((p) => p.type === 'day')?.value || '25';
      return `${y}/${m.padStart(2, '0')}/${d.padStart(2, '0')}`;
    } catch (e) {
      return '1405/09/25';
    }
  }

  function getCurrentTimeHHMM() {
    try {
      const now = new Date();
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      return `${hh}:${mm}`;
    } catch (e) {
      return '12:00';
    }
  }

  function getNowJalaliTimestamp() {
    return `${getTodayJalali()} ساعت ${getCurrentTimeHHMM()}`;
  }

  // =========================================================================
  // INVOICE, DELIVERY STATUS & NOTE HELPERS
  // =========================================================================
  function isInvoiceTransaction(tx) {
    if (!tx) return false;
    const type = String(tx['نوع تراکنش'] || '');
    return type.includes('فاکتور');
  }

  function extractInvoiceCode(tx, fallbackIndex = 0) {
    const desc = toEnglishDigits(String(tx?.['توضیحات / شماره پیگیری'] || ''));
    const hashMatch = desc.match(/#\s*([A-Za-z0-9-]+)/);
    if (hashMatch) {
      return `#${hashMatch[1]}`;
    }
    const numMatch = desc.match(/فاکتور\s*شماره\s*(\d+)/);
    if (numMatch) {
      return `#${numMatch[1]}`;
    }
    return `INV-${1001 + fallbackIndex}`;
  }

  function parseDeliveryStatus(tx) {
    const explicit = String(tx?.['وضعیت تحویل'] || '').trim();
    const desc = String(tx?.['توضیحات / شماره پیگیری'] || '');

    // Match tag pattern: [تحویل داده شد] or [تحویل داده شد - 1405/09/25 ساعت 14:30]
    const tagMatch = desc.match(/\[تحویل داده شد(?:\s*[-–:]\s*([^\]]+))?\]/);
    if (tagMatch || explicit === 'تحویل داده شد' || explicit.includes('تحویل شد')) {
      return {
        delivered: true,
        timestamp: tagMatch && tagMatch[1] ? tagMatch[1].trim() : (tx?.deliveryTimestamp || '')
      };
    }
    return {
      delivered: false,
      timestamp: ''
    };
  }

  function buildDeliveredDescription(currentDesc, timestampStr) {
    const clean = String(currentDesc || '').trim();
    if (/\[تحویل داده شد/.test(clean)) {
      return clean;
    }
    const ts = timestampStr || getNowJalaliTimestamp();
    const tag = `[تحویل داده شد - ${ts}]`;
    return clean ? `${clean} ${tag}` : tag;
  }

  function appendNoteToDescription(currentDesc, noteText, dateStr) {
    const cleanDesc = String(currentDesc || '').trim();
    const cleanNote = String(noteText || '').trim();
    if (!cleanNote) return cleanDesc;
    const d = dateStr || getTodayJalali();
    const formattedNote = `یادداشت (${toPersianDigits(d)}): ${cleanNote}`;
    return cleanDesc ? `${cleanDesc} | ${formattedNote}` : formattedNote;
  }

  /**
   * Strips delivery bracket tags for clean human-readable display while extracting notes
   */
  function parseCleanDescriptionAndNotes(desc) {
    const raw = String(desc || '').trim();
    const withoutDeliveryTag = raw.replace(/\s*\[تحویل داده شد(?:\s*[-–:]\s*[^\]]+)?\]\s*/g, ' ').trim();
    const parts = withoutDeliveryTag
      .split(/\s*\|\s*/)
      .map((p) => p.trim())
      .filter(Boolean);

    const notes = [];
    const mainParts = [];

    parts.forEach((p) => {
      if (p.startsWith('یادداشت') || p.startsWith('توضیح:')) {
        notes.push(p);
      } else {
        mainParts.push(p);
      }
    });

    return {
      cleanSummary: mainParts.join(' | ') || withoutDeliveryTag || '—',
      notes
    };
  }

  /**
   * Reconstructs printable line items from a transaction's description & total amount
   * so any historical invoice from Google Sheets can be reprinted cleanly in A4/A5!
   */
  function reconstructInvoiceLines(tx, catalogItems = []) {
    const totalAmount = parseAmount(tx?.['مبلغ (تومان)']);
    const { cleanSummary } = parseCleanDescriptionAndNotes(tx?.['توضیحات / شماره پیگیری'] || '');

    // Remove leading "فاکتور #1041 |" prefix if present
    const body = cleanSummary.replace(/^فاکتور\s*#?[A-Za-z0-9-]+\s*(\|\s*)?/, '').trim();
    // Split items by " + " or "،"
    const rawSegments = body
      .split(/\s*\+\s*|\s*،\s*/)
      .map((s) => s.split(' — ')[0].trim())
      .filter(Boolean);

    if (rawSegments.length === 0) {
      return [
        {
          itemName: tx?.['نوع تراکنش'] || 'فاکتور فروش اقلام برنجی آبان کلکتور',
          qtyText: '۱ فقره',
          unitPriceFormatted: formatNumber(totalAmount),
          rowTotalFormatted: formatNumber(totalAmount)
        }
      ];
    }

    const parsedLines = rawSegments.map((seg) => {
      const eng = toEnglishDigits(seg);
      // Case 1: Collector with branches × ports = total حفره
      const portMatch = eng.match(/^(.+?)\s*\((\d+)\s*(?:شاخه|عدد)\s*[×x*]\s*(\d+)\s*حفره\s*=\s*(\d+)\s*حفره\)/i);
      if (portMatch) {
        const name = portMatch[1].trim();
        const branches = Number(portMatch[2]);
        const portsPer = Number(portMatch[3]);
        const totalPorts = Number(portMatch[4]);
        const cat = catalogItems.find((it) => name.includes(it['نام کالا / خدمات']) || it['نام کالا / خدمات'].includes(name));
        const unitPrice = cat ? parseAmount(cat['قیمت واحد (تومان)']) : 0;
        return {
          itemName: `${name} (${toPersianDigits(branches)} عدد × ${toPersianDigits(portsPer)} حفره)`,
          qtyNum: totalPorts,
          unit: 'حفره',
          unitPrice,
          estimatedTotal: totalPorts * unitPrice
        };
      }

      // Case 2: Standard item e.g. "درپوش کلکتور (60 عدد)" or "60 عدد درپوش کلکتور"
      const parenQty = eng.match(/^(.+?)\s*\((\d+)\s*(عدد|حفره|شاخه|بسته)\)/);
      if (parenQty) {
        const name = parenQty[1].trim();
        const qty = Number(parenQty[2]);
        const unit = parenQty[3];
        const cat = catalogItems.find((it) => name.includes(it['نام کالا / خدمات']) || it['نام کالا / خدمات'].includes(name));
        const unitPrice = cat ? parseAmount(cat['قیمت واحد (تومان)']) : 0;
        return {
          itemName: name,
          qtyNum: qty,
          unit,
          unitPrice,
          estimatedTotal: qty * unitPrice
        };
      }

      const prefixQty = eng.match(/^(\d+)\s*(عدد|حفره|شاخه)\s+(.+)$/);
      if (prefixQty) {
        const qty = Number(prefixQty[1]);
        const unit = prefixQty[2];
        const name = prefixQty[3].trim();
        const cat = catalogItems.find((it) => name.includes(it['نام کالا / خدمات']) || it['نام کالا / خدمات'].includes(name));
        const unitPrice = cat ? parseAmount(cat['قیمت واحد (تومان)']) : 0;
        return {
          itemName: name,
          qtyNum: qty,
          unit,
          unitPrice,
          estimatedTotal: qty * unitPrice
        };
      }

      return {
        itemName: seg,
        qtyNum: 1,
        unit: 'فقره',
        unitPrice: 0,
        estimatedTotal: 0
      };
    });

    // Reconcile line totals cleanly with exact invoice totalAmount
    if (parsedLines.length === 1) {
      const only = parsedLines[0];
      const unitP = only.qtyNum > 0 ? Math.round(totalAmount / only.qtyNum) : totalAmount;
      return [
        {
          itemName: only.itemName,
          qtyText: `${formatNumber(only.qtyNum)} ${only.unit}`,
          unitPriceFormatted: formatNumber(unitP),
          rowTotalFormatted: formatNumber(totalAmount)
        }
      ];
    }

    let knownSum = 0;
    let unknownIndices = [];
    parsedLines.forEach((l, idx) => {
      if (l.estimatedTotal > 0) knownSum += l.estimatedTotal;
      else unknownIndices.push(idx);
    });

    if (unknownIndices.length === 1 && totalAmount > knownSum) {
      const rem = totalAmount - knownSum;
      const target = parsedLines[unknownIndices[0]];
      target.estimatedTotal = rem;
      target.unitPrice = target.qtyNum > 0 ? Math.round(rem / target.qtyNum) : rem;
    }

    return parsedLines.map((l) => ({
      itemName: l.itemName,
      qtyText: `${formatNumber(l.qtyNum)} ${l.unit}`,
      unitPriceFormatted: l.unitPrice > 0 ? formatNumber(l.unitPrice) : 'طبق توافق',
      rowTotalFormatted: l.estimatedTotal > 0 ? formatNumber(l.estimatedTotal) : 'در جمع کل'
    }));
  }

  // =========================================================================
  // PRE-CONFIGURED CORE ITEMS & REALISTIC DEMO DATASET
  // =========================================================================
  function getCoreDefaultItems() {
    return [
      {
        'کد کالا': 'P-101',
        'نام کالا / خدمات': 'کلکتور یک اینچ',
        'واحد': 'حفره',
        'قیمت واحد (تومان)': 215000,
        'تاریخ آخرین تغییر قیمت': '1405/09/20'
      },
      {
        'کد کالا': 'P-102',
        'نام کالا / خدمات': 'کلکتور یک و یک چهارم اینچ',
        'واحد': 'حفره',
        'قیمت واحد (تومان)': 278000,
        'تاریخ آخرین تغییر قیمت': '1405/09/20'
      },
      {
        'کد کالا': 'P-103',
        'نام کالا / خدمات': 'درپوش کلکتور',
        'واحد': 'عدد',
        'قیمت واحد (تومان)': 68000,
        'تاریخ آخرین تغییر قیمت': '1405/09/15'
      },
      {
        'کد کالا': 'P-104',
        'نام کالا / خدمات': 'بالاتنه برنجی',
        'واحد': 'عدد',
        'قیمت واحد (تومان)': 142000,
        'تاریخ آخرین تغییر قیمت': '1405/09/18'
      },
      {
        'کد کالا': 'P-105',
        'نام کالا / خدمات': 'مغزی برنجی',
        'واحد': 'عدد',
        'قیمت واحد (تومان)': 89000,
        'تاریخ آخرین تغییر قیمت': '1405/09/18'
      },
      {
        'کد کالا': 'P-106',
        'نام کالا / خدمات': 'مهره ماسوره',
        'واحد': 'عدد',
        'قیمت واحد (تومان)': 126000,
        'تاریخ آخرین تغییر قیمت': '1405/09/12'
      },
      {
        'کد کالا': 'P-107',
        'نام کالا / خدمات': 'تبدیل برنجی',
        'واحد': 'عدد',
        'قیمت واحد (تومان)': 95000,
        'تاریخ آخرین تغییر قیمت': '1405/09/12'
      }
    ];
  }

  function getDemoDataset() {
    const items = getCoreDefaultItems();

    const customers = [
      {
        'کد مشتری': 'C-101',
        'نام مشتری': 'تاسیسات نوین گستر (مهندس رضایی)',
        'شماره تماس': '09123458910',
        'مانده بدهی فعلی (تومان)': 48550000,
        'تاریخ آخرین تراکنش': '1405/09/24'
      },
      {
        'کد مشتری': 'C-102',
        'نام مشتری': 'بازرگانی شیرآلات و اتصالات البرز',
        'شماره تماس': '09121184420',
        'مانده بدهی فعلی (تومان)': 31200000,
        'تاریخ آخرین تراکنش': '1405/09/22'
      },
      {
        'کد مشتری': 'C-103',
        'نام مشتری': 'پخش تاسیسات پارس (حسینی)',
        'شماره تماس': '09133117650',
        'مانده بدهی فعلی (تومان)': 64900000,
        'تاریخ آخرین تراکنش': '1405/09/25'
      },
      {
        'کد مشتری': 'C-104',
        'نام مشتری': 'گروه ساختمانی و مکانیکال آراد',
        'شماره تماس': '09128890312',
        'مانده بدهی فعلی (تومان)': 18750000,
        'تاریخ آخرین تراکنش': '1405/09/19'
      },
      {
        'کد مشتری': 'C-105',
        'نام مشتری': 'فروشگاه مرکزی دماوند پایپ',
        'شماره تماس': '09155029841',
        'مانده بدهی فعلی (تومان)': 0,
        'تاریخ آخرین تراکنش': '1405/09/17'
      },
      {
        'کد مشتری': 'C-106',
        'نام مشتری': 'تاسیسات حرارتی زاگرس (کریمی)',
        'شماره تماس': '09187113490',
        'مانده بدهی فعلی (تومان)': 24600000,
        'تاریخ آخرین تراکنش': '1405/09/21'
      },
      {
        'کد مشتری': 'C-107',
        'نام مشتری': 'مهندسین مشاور تهویه سپهر',
        'شماره تماس': '09124056671',
        'مانده بدهی فعلی (تومان)': 0,
        'تاریخ آخرین تراکنش': '1405/09/10'
      }
    ];

    const transactions = [
      {
        'تاریخ': '1405/05/14',
        'نام مشتری': 'تاسیسات نوین گستر (مهندس رضایی)',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 34400000,
        'مانده قبلی': 12000000,
        'مانده جدید': 46400000,
        'توضیحات / شماره پیگیری':
          'فاکتور #1041 | کلکتور یک اینچ (۲۰ عدد × ۸ حفره = ۱۶۰ حفره) | یادداشت (۱۴۰۵/۰۵/۱۵): ارسال با باربری وطن بیجک ۴۴۱۲ [تحویل داده شد - 1405/05/16 ساعت 11:20]'
      },
      {
        'تاریخ': '1405/05/26',
        'نام مشتری': 'تاسیسات نوین گستر (مهندس رضایی)',
        'نوع تراکنش': 'دریافت وجه',
        'مبلغ (تومان)': 20000000,
        'مانده قبلی': 46400000,
        'مانده جدید': 26400000,
        'توضیحات / شماره پیگیری': 'حواله پایا بانک ملت - پیگیری 884920'
      },
      {
        'تاریخ': '1405/06/11',
        'نام مشتری': 'بازرگانی شیرآلات و اتصالات البرز',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 41700000,
        'مانده قبلی': 9500000,
        'مانده جدید': 51200000,
        'توضیحات / شماره پیگیری':
          'فاکتور #1052 | کلکتور یک و یک چهارم اینچ (۲۵ عدد × ۶ حفره = ۱۵۰ حفره) [تحویل داده شد - 1405/06/12 ساعت 16:45]'
      },
      {
        'تاریخ': '1405/06/24',
        'نام مشتری': 'بازرگانی شیرآلات و اتصالات البرز',
        'نوع تراکنش': 'دریافت وجه',
        'مبلغ (تومان)': 20000000,
        'مانده قبلی': 51200000,
        'مانده جدید': 31200000,
        'توضیحات / شماره پیگیری': 'چک صیادی ۴۵ روزه - ثبت در سامانه'
      },
      {
        'تاریخ': '1405/07/09',
        'نام مشتری': 'پخش تاسیسات پارس (حسینی)',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 52800000,
        'مانده قبلی': 22100000,
        'مانده جدید': 74900000,
        'توضیحات / شماره پیگیری':
          'فاکتور #1068 | کلکتور یک اینچ (۳۰ عدد × ۷ حفره = ۲۱۰ حفره) + درپوش کلکتور (۶۰ عدد) [تحویل داده شد - 1405/07/11 ساعت 10:15]'
      },
      {
        'تاریخ': '1405/07/21',
        'نام مشتری': 'فروشگاه مرکزی دماوند پایپ',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 28600000,
        'مانده قبلی': 0,
        'مانده جدید': 28600000,
        'توضیحات / شماره پیگیری':
          'فاکتور #1074 | کلکتور یک و یک چهارم اینچ (۱۵ عدد × ۶ حفره = ۹۰ حفره) + مهره ماسوره (۲۸ عدد) [تحویل داده شد - 1405/07/22 ساعت 14:00]'
      },
      {
        'تاریخ': '1405/08/05',
        'نام مشتری': 'فروشگاه مرکزی دماوند پایپ',
        'نوع تراکنش': 'دریافت وجه',
        'مبلغ (تومان)': 28600000,
        'مانده قبلی': 28600000,
        'مانده جدید': 0,
        'توضیحات / شماره پیگیری': 'تسویه کامل کارت به کارت و ساتنا - پیگیری 993104'
      },
      {
        'تاریخ': '1405/08/18',
        'نام مشتری': 'گروه ساختمانی و مکانیکال آراد',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 33750000,
        'مانده قبلی': 0,
        'مانده جدید': 33750000,
        'توضیحات / شماره پیگیری':
          'فاکتور #1085 | کلکتور یک اینچ (۱۸ عدد × ۷ حفره = ۱۲۶ حفره) + بالاتنه برنجی (۴۶ عدد)'
      },
      {
        'تاریخ': '1405/08/27',
        'نام مشتری': 'گروه ساختمانی و مکانیکال آراد',
        'نوع تراکنش': 'دریافت وجه',
        'مبلغ (تومان)': 15000000,
        'مانده قبلی': 33750000,
        'مانده جدید': 18750000,
        'توضیحات / شماره پیگیری': 'واریز علی‌الحساب پروژه برج الهیه - پیگیری 441209'
      },
      {
        'تاریخ': '1405/09/10',
        'نام مشتری': 'مهندسین مشاور تهویه سپهر',
        'نوع تراکنش': 'دریافت وجه',
        'مبلغ (تومان)': 19400000,
        'مانده قبلی': 19400000,
        'مانده جدید': 0,
        'توضیحات / شماره پیگیری': 'تسویه نهایی فاکتور آبان‌ماه - پیگیری 512088'
      },
      {
        'تاریخ': '1405/09/21',
        'نام مشتری': 'تاسیسات حرارتی زاگرس (کریمی)',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 24600000,
        'مانده قبلی': 0,
        'مانده جدید': 24600000,
        'توضیحات / شماره پیگیری':
          'فاکتور #1094 | کلکتور یک و یک چهارم اینچ (۱۲ عدد × ۷ حفره = ۸۴ حفره) + تبدیل برنجی (۱۳ عدد)'
      },
      {
        'تاریخ': '1405/09/24',
        'نام مشتری': 'تاسیسات نوین گستر (مهندس رضایی)',
        'نوع تراکنش': 'فاکتور فروش',
        'مبلغ (تومان)': 22150000,
        'مانده قبلی': 26400000,
        'مانده جدید': 48550000,
        'توضیحات / شماره پیگیری':
          'فاکتور #1101 | کلکتور یک اینچ (۱۲ عدد × ۸ حفره = ۹۶ حفره) + مغزی برنجی (۱۷ عدد)'
      },
      {
        'تاریخ': '1405/09/25',
        'نام مشتری': 'پخش تاسیسات پارس (حسینی)',
        'نوع تراکنش': 'دریافت وجه',
        'مبلغ (تومان)': 10000000,
        'مانده قبلی': 74900000,
        'مانده جدید': 64900000,
        'توضیحات / شماره پیگیری': 'واریز نقدی پایا بانک صادرات - پیگیری 774512'
      }
    ];

    return { customers, transactions, items };
  }

  function normalizeCustomer(raw, idx) {
    if (Array.isArray(raw)) {
      return {
        'کد مشتری': String(raw[0] || `C-${101 + idx}`).trim(),
        'نام مشتری': String(raw[1] || '').trim(),
        'شماره تماس': toEnglishDigits(String(raw[2] || '')).trim(),
        'مانده بدهی فعلی (تومان)': parseAmount(raw[3]),
        'تاریخ آخرین تراکنش': toEnglishDigits(String(raw[4] || '')).trim() || '—'
      };
    }
    return {
      'کد مشتری': String(raw['کد مشتری'] ?? raw.code ?? raw.customerCode ?? `C-${101 + idx}`).trim(),
      'نام مشتری': String(raw['نام مشتری'] ?? raw.name ?? raw.customerName ?? '').trim(),
      'شماره تماس': toEnglishDigits(String(raw['شماره تماس'] ?? raw.phone ?? '')).trim(),
      'مانده بدهی فعلی (تومان)': parseAmount(
        raw['مانده بدهی فعلی (تومان)'] ?? raw['مانده بدهی فعلی'] ?? raw.balance ?? raw.currentDebt ?? 0
      ),
      'تاریخ آخرین تراکنش':
        toEnglishDigits(String(raw['تاریخ آخرین تراکنش'] ?? raw.lastTransactionDate ?? raw.date ?? '')).trim() || '—'
    };
  }

  function normalizeTransaction(raw, idx) {
    if (Array.isArray(raw)) {
      return {
        _rowIndex: idx,
        'تاریخ': toEnglishDigits(String(raw[0] || '')).trim(),
        'نام مشتری': String(raw[1] || '').trim(),
        'نوع تراکنش': String(raw[2] || 'فاکتور فروش').trim(),
        'مبلغ (تومان)': parseAmount(raw[3]),
        'مانده قبلی': parseAmount(raw[4]),
        'مانده جدید': parseAmount(raw[5]),
        'توضیحات / شماره پیگیری': String(raw[6] || '').trim(),
        'وضعیت تحویل': raw[7] ? String(raw[7]).trim() : undefined
      };
    }
    return {
      _rowIndex: typeof raw._rowIndex === 'number' ? raw._rowIndex : idx,
      'تاریخ': toEnglishDigits(String(raw['تاریخ'] ?? raw.date ?? '')).trim(),
      'نام مشتری': String(raw['نام مشتری'] ?? raw.customerName ?? raw.customer ?? '').trim(),
      'نوع تراکنش': String(raw['نوع تراکنش'] ?? raw.type ?? 'فاکتور فروش').trim(),
      'مبلغ (تومان)': parseAmount(raw['مبلغ (تومان)'] ?? raw['مبلغ'] ?? raw.amount ?? 0),
      'مانده قبلی': parseAmount(
        raw['مانده قبلی (تومان)'] ?? raw['مانده قبلی'] ?? raw.previousBalance ?? raw.prevBalance ?? 0
      ),
      'مانده جدید': parseAmount(
        raw['مانده جدید (تومان)'] ?? raw['مانده جدید'] ?? raw.newBalance ?? 0
      ),
      'توضیحات / شماره پیگیری': String(
        raw['توضیحات / شماره پیگیری'] ?? raw['توضیحات'] ?? raw.description ?? ''
      ).trim(),
      'وضعیت تحویل': raw['وضعیت تحویل'] ?? raw.deliveryStatus ?? undefined
    };
  }

  function normalizeItem(raw, idx) {
    if (Array.isArray(raw)) {
      return {
        'کد کالا': String(raw[0] || `P-${101 + idx}`).trim(),
        'نام کالا / خدمات': String(raw[1] || '').trim(),
        'واحد': String(raw[2] || 'عدد').trim(),
        'قیمت واحد (تومان)': parseAmount(raw[3]),
        'تاریخ آخرین تغییر قیمت': toEnglishDigits(String(raw[4] || '')).trim() || getTodayJalali()
      };
    }
    return {
      'کد کالا': String(raw['کد کالا'] ?? raw.code ?? `P-${101 + idx}`).trim(),
      'نام کالا / خدمات': String(raw['نام کالا / خدمات'] ?? raw['نام کالا'] ?? raw.name ?? '').trim(),
      'واحد': String(raw['واحد'] ?? raw.unit ?? 'عدد').trim() || 'عدد',
      'قیمت واحد (تومان)': parseAmount(raw['قیمت واحد (تومان)'] ?? raw['قیمت واحد'] ?? raw.price ?? 0),
      'تاریخ آخرین تغییر قیمت':
        toEnglishDigits(
          String(raw['تاریخ آخرین تغییر قیمت'] ?? raw['تاریخ آخرین تغییر'] ?? raw.updatedAt ?? raw.date ?? '')
        ).trim() || getTodayJalali()
    };
  }

  function normalizeDataset(payload) {
    const customersRaw = Array.isArray(payload.customers) ? payload.customers : [];
    const transactionsRaw = Array.isArray(payload.transactions) ? payload.transactions : [];
    const itemsRaw = Array.isArray(payload.items) ? payload.items : [];

    const customers = customersRaw
      .map(normalizeCustomer)
      .filter((c) => c['نام مشتری'] && c['نام مشتری'] !== 'نام مشتری');

    const transactions = transactionsRaw
      .map(normalizeTransaction)
      .filter((t) => t['نام مشتری'] && t['نام مشتری'] !== 'نام مشتری')
      .map((t, idx) => ({ ...t, _rowIndex: idx }));

    let items = itemsRaw
      .map(normalizeItem)
      .filter((it) => it['نام کالا / خدمات'] && it['نام کالا / خدمات'] !== 'نام کالا / خدمات');

    if (items.length === 0) {
      items = getCoreDefaultItems();
    }

    return { customers, transactions, items };
  }

  return {
    toPersianDigits,
    toEnglishDigits,
    parseAmount,
    formatNumber,
    formatToman,
    getTodayJalali,
    getNowJalaliTimestamp,
    isInvoiceTransaction,
    extractInvoiceCode,
    parseDeliveryStatus,
    buildDeliveredDescription,
    appendNoteToDescription,
    parseCleanDescriptionAndNotes,
    reconstructInvoiceLines,
    getCoreDefaultItems,
    getDemoDataset,
    normalizeDataset
  };
})();
