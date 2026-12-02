/** Pure invoice parsing and reminder rules. No provider dependencies. */
const SzamlaCore = (() => {
  const clean = s => String(s ?? '').normalize('NFC').replace(/[\u00a0\u202f]/g, ' ');
  const flat = s => clean(s).replace(/[\r\n\t ]+/g, ' ').trim();
  const dayMs = 86400000;
  const datePattern = '(\\d{4})[.\\-/]\\s*(\\d{1,2})[.\\-/]\\s*(\\d{1,2})(?!\\d)|(?<!\\d)(\\d{1,2})[.\\-/]\\s*(\\d{1,2})[.\\-/]\\s*(\\d{4})(?!\\d)';
  function iso(y, m, d) {
    y = +y; m = +m; d = +d;
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return '';
    const x = new Date(Date.UTC(y,m-1,d));
    return x.getUTCMonth() === m-1 && x.getUTCDate() === d ? x.toISOString().slice(0,10) : '';
  }
  function parseDate(s) {
    const m = clean(s).trim().match(new RegExp('^(?:' + datePattern + ')\\.?$'));
    if (!m) return '';
    return m[1] ? iso(m[1],m[2],m[3]) : iso(m[6],m[5],m[4]);
  }
  function deadlineCandidates(text) {
    const rx = new RegExp('(?:fizetési határidő|befizetési határidő|fizetési határnap|fizetendő eddig|payment due(?: date)?|due date|esedékesség|esedékes)\\s*[:–—-]?\\s*(?:' + datePattern + ')','giu');
    const values = [...flat(text).matchAll(rx)].map(m => m[1] ? iso(m[1],m[2],m[3]) : iso(m[6],m[5],m[4]));
    const months = ['január','február','március','április','május','június','július','augusztus','szeptember','október','november','december'];
    const named = /(?:fizetési határidő|befizetési határidő|esedékesség|esedékes)\s*[:–—-]?\s*(\d{4})\.\s*([\p{L}]+)\s+(\d{1,2})(?!\d)/giu;
    for (const m of flat(text).matchAll(named)) values.push(iso(m[1],months.indexOf(m[2].toLowerCase())+1,m[3]));
    return [...new Set(values.filter(Boolean))];
  }
  function currencyAmount(text) {
    const rx = /(?:fizetendő(?:\s+(?:összeg|végösszeg))?(?:\s*\(egyenleg\))?|számla összege|bruttó\s+(?:összeg|végösszeg)|amount\s+due|total\s+due)\s*[:–-]?\s*(\d{1,3}(?:[ .]\d{3})+(?:[,.]\d{2})?|\d+(?:[,.]\d{2})?)\s*(Ft|HUF|EUR|USD|GBP|CHF|€|\$)(?![\p{L}\d])/giu;
    const values = [...flat(text).matchAll(rx)].map(m => {
      let v = m[1].replace(/ /g,'');
      if (/[,.]\d{2}$/.test(v)) v = v.slice(0,-3).replace(/[.,]/g,'') + '.' + v.slice(-2);
      else v = v.replace(/[.,]/g,'');
      const c = m[2].toUpperCase();
      return [Number(v), ({ FT:'HUF', '€':'EUR', '$':'USD' })[c] || c];
    });
    const keys = new Map(values.map(v=>[v.join(' '),v]));
    return keys.size === 1 ? [...keys.values()][0] : ['', ''];
  }
  function senderEmail(s) {
    const v = clean(s).trim();
    const m = v.match(/<([\w.!#$%&'*+/=?^_\x60{|}~-]+@[\w.-]+\.[a-z]{2,})>\s*$/i)
      || v.match(/^([\w.!#$%&'*+/=?^_\x60{|}~-]+@[\w.-]+\.[a-z]{2,})$/i);
    return m ? m[1].toLowerCase() : '';
  }
  function documentId(s) {
    const m = flat(s).match(/(?:számlaszám|számla\s+sorszáma|bizonylatszám|invoice\s+(?:number|no\.?))\s*[:#]?\s*([\p{L}\d][\p{L}\d/_.-]{2,39})/iu);
    return m && /\d/.test(m[1]) ? m[1].replace(/[.]$/,'') : '';
  }
  function quotedTail(s) {
    return clean(s).split(/\r?\n(?=\s*>|\s*On [^\n]{1,250} wrote:|\s*-{3,}\s*(?:Forwarded message|Továbbított üzenet))/i)[0];
  }
  function nonBillMail(email) {
    const subject=flat(email.subject);
    const body=quotedTail(email.text).slice(0,20000);
    return /(?:^\s*(?:your receipt from|payment receipt|receipt for)|számlakivonat|hírlevél|newsletter|kibocsátói regisztráció|regisztráció.{0,30}(?:törlése|megszűnése)|(?:sikeres|sikertelen|visszaigazolt)\s+(?:bankkártyás\s+|online\s+)?(?:számla\s*)?fizetés|fizetés visszaigazolása|payment (?:received|failed|confirmation|successful|declined)|(?:banki|tranzakciós) értesítő)/iu.test(subject)
      || (/(?:CFD|értékpapír|befektetési)[ -]számla\b/iu.test(subject) && /üdvözöl|megnyílt|számlanyitás|szerződési feltételek/iu.test(subject))
      || (/(?:fiókodba|fiókjába)\s+beérkező.{0,70}száml[áa]/iu.test(flat(body))
      && /(?:ezt követően|átirányítva|átállás|közvetlenül küld)/iu.test(body)
      && !documentId(body) && currencyAmount(body)[0]==='');
  }
  function candidate(email, pdfNames = []) {
    const subject = flat(email.subject);
    const body = quotedTail(email.text).slice(0,20000);
    if(nonBillMail(email)) return false;
    const invoiceCue = /(?:száml[áa](?:ja|d|értesítő|értesítés|szám|kép|sorszám)?|díjbekérő|invoice|pro\s*forma|payment\s+due)(?![\p{L}])/iu;
    if (invoiceCue.test(subject) || pdfNames.some(n=>invoiceCue.test(n))) return true;
    const bodyCue = /(?:fizetési határidő|befizetési határidő|fizetendő összeg|payment due|amount due)/iu.test(body);
    return bodyCue && (deadlineCandidates(body).length > 0 || currencyAmount(body)[0] !== '' || !!documentId(body) || pdfNames.length > 0);
  }
  function extract(email, pdfText = '', forcedReview = '', document = null) {
    const body = quotedTail(email.text).slice(0,35000);
    const subject = flat(email.subject).slice(0,200);
    const pdf = clean(pdfText).slice(0,45000);
    const source = pdf && !document ? subject + '\n' + body + '\n' + pdf : subject + '\n' + body;
    const values = deadlineCandidates(source);
    const [mailAmount,mailCurrency] = currencyAmount(source);
    const due = [...new Set([document?.due,...values].filter(Boolean))];
    const hasPdfAmount=document?.amount !== null && document?.amount !== undefined;
    const mismatch=hasPdfAmount && mailAmount!=='' && (document.amount!==mailAmount || document.currency!==mailCurrency);
    const amount = mismatch || document?.conflict ? '' : hasPdfAmount ? document.amount : mailAmount;
    const currency = mismatch || document?.conflict ? '' : hasPdfAmount ? document.currency : mailCurrency;
    const invoiceNo = document?.documentNo || documentId(source);
    const sender = senderEmail(email.from);
    const proforma = /díjbekérő|pro\s*forma|payment request/i.test(subject) || /^\s*(?:díjbekérő|pro\s*forma)\b/imu.test(pdf);
    const adjustment = /(?:helyesbítő\s+számla|stornó|sztornó|jóváírás|credit note|refund|törölt számla)/iu.test(source);
    const autopay = document?.autoCollect || /(?:csoportos\s+beszedés|automatikus\s+(?:terhelés|levonás)|direct\s+debit|auto[- ]?pay|automatically\s+(?:debited|charged))/iu.test(source);
    const settled = /(?:fizetést megkaptuk|kiegyenlítve|payment received|already paid|paid in full|sikeres \S*\s*fizetés|\bkifizetve\b)/iu.test(source);
    const kind = document?.kind === 'proforma' ? 'Díjbekérő' : document?.kind === 'credit' ? 'Korrekció' :
      document?.kind === 'invoice' ? 'Számlajelölt' : proforma ? 'Díjbekérő' : adjustment ? 'Korrekció' : 'Számlajelölt';
    const reason = [...new Set([
      forcedReview,
      mismatch ? 'A levél és a PDF összege vagy pénzneme eltér.' : '',
      document?.conflict ? 'Ellentmondó adatok a PDF-ben.' : '',
      due.length === 0 ? 'Nincs egyértelmű fizetési határidő.' : due.length > 1 ? 'Eltérő fizetési határidők.' : '',
      amount === '' ? 'Nincs egyértelmű összeg és pénznem.' : amount === 0 ? 'Nullás bizonylat.' : '',
      !sender ? 'Nem azonosítható a feladó.' : '',
      kind==='Korrekció' ? 'Korrekció: az eredeti számlával együtt ellenőrizd.' : '',
      autopay ? 'Lehetséges automatikus terhelés: kézzel ne fizess rá.' : '',
      settled ? 'Rendezettnek tűnhet: ellenőrizd, ne fizess újra.' : '',
    ].filter(Boolean))].join(' ');
    return {
      subject, sender, invoiceNo, amount, currency, due: due.length === 1 ? due[0] : '',
      kind, status: reason ? 'ELLENŐRIZENDŐ' : 'NYITOTT', reason,
      businessKey: sender && invoiceNo ? [sender,kind,invoiceNo.toUpperCase()].join('|') : '',
    };
  }
  function reminder(row, today, soonDays) {
    const d = parseDate(row.due);
    const now = parseDate(today);
    if (!now) throw Error('A mai dátum érvénytelen.');
    if (row.status === 'FIZETVE' || row.status === 'NEM_FIZETENDŐ') return '';
    if (row.status === 'ELLENŐRIZENDŐ' || !d || row.status !== 'NYITOTT') return 'ELLENŐRIZENDŐ';
    const diff = (Date.parse(d) - Date.parse(now))/dayMs;
    return diff < 0 ? 'LEJÁRT' : diff === 0 ? 'MA' : diff <= soonDays ? 'HAMAROSAN' : '';
  }
  // Spreadsheet input must not interpret sender-controlled strings as formulas.
  function sheetText(s) {
    const v = flat(s).slice(0,1200);
    return /^[=+\-@]/.test(v) ? "'" + v : v;
  }
  return {parseDate, deadlineCandidates, currencyAmount, candidate, nonBillMail, extract, reminder, sheetText};
})();
if (typeof module !== 'undefined') module.exports = SzamlaCore;
