/** Deterministic parser for PDF text, independent from Gmail, Drive and the worksheet. */
const SzamlaPdf = (() => {
  const clean = s => String(s ?? '').normalize('NFKC').replace(/[\u00a0\u202f]/g,' ')
    .replace(/[õÕûÛ]/g,c=>({'õ':'ő','Õ':'Ő','û':'ű','Û':'Ű'})[c]).replace(/\r/g,'');
  const C='HUF|Ft|EUR|USD|GBP|CHF|€|\\$|£';
  const N='[−+\\-]?(?:\\d{1,3}(?:[., ]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)';
  const isoCodes=/\b(HUF|EUR|USD|GBP|CHF)\b/g;
  const aliases={FT:'HUF','€':'EUR','$':'USD','£':'GBP'};

  function num(s) {
    const v=s.replace(/ /g,'').replace('−','-');
    const decimal=v.match(/[.,](\d{1,2})$/);
    const n=decimal ? v.slice(0,decimal.index).replace(/[.,]/g,'')+'.'+decimal[1] : v.replace(/[.,]/g,'');
    const out=Number(n);
    return Number.isFinite(out) && Math.abs(out)<=1e10 ? out : null;
  }

  function money(line, inherited='', bare=false) {
    const rx = new RegExp('(?:('+C+')\\s*)?('+N+')(?:\\s*('+C+'))?(?![\\d.,])','giu');
    const values=[];
    for (const m of line.matchAll(rx)) {
      let cur=m[3]||m[1]||inherited;
      if (!cur || (!bare&&!m[1]&&!m[3])) continue;
      cur=aliases[cur.toUpperCase()]||cur.toUpperCase();
      const n=num(m[2]); if (n!==null) values.push({amount:n,currency:cur});
    }
    return values;
  }
  function tokenId(x) {
    const v=String(x||'').replace(/[.:]$/,'');
    return /\d/.test(v) && /^[\p{L}\d][\p{L}\d._/-]{2,44}$/u.test(v) ? v : '';
  }
  function captureId(text, label) {
    const re=new RegExp('(?:'+label+')'+'[ :#\\t]*([\\p{L}\\d][\\p{L}\\d._/-]{2,45})','iu');
    const inline=tokenId(text.match(re)?.[1]);
    if(inline) return inline;
    const split=new RegExp('(?:'+label+')'+'[ :#\\t]*\\n[\\t ]*([\\p{L}\\d][\\p{L}\\d._/-]{2,45})'+'[ \\t]*(?:\\n|$)','iu');
    const onNext=tokenId(text.match(split)?.[1]);
    return /^(?:\d{4}[.\/-]\d{1,2}[.\/-]\d{1,2}|\d+[.]\d{2})$/u.test(onNext) ? '' : onNext;
  }
  function dateValue(s, core) {
    const m=s.match(/^\s*(\d{4}[.\-/]\s*\d{1,2}[.\-/]\s*\d{1,2}|\d{1,2}[.\-/]\s*\d{1,2}[.\-/]\s*\d{4})(?!\d)/);
    if(m) return core.parseDate(m[1]);
    const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
    const n=s.match(/^\s*([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})\b/);
    if(!n)return '';
    const month=months.indexOf(n[1].slice(0,3).toLowerCase())+1;
    return month ? core.parseDate([n[3],String(month).padStart(2,'0'),n[2].padStart(2,'0')].join('-')) : '';
  }

  const invoiceId='(?:számlaszám|számlasorszám|számla\\s+(?:sorszáma|száma)|invoice\\s+(?:number|no\\.?)|invoice\\s*#|rechnungs(?:nummer|nr\\.?))';
  function pdfKind(lines) {
    // Only headings/structural identifiers, never a keyword buried in boilerplate.
    const top=lines.slice(0,32);
    if(top.some(x=>/^(?:credit note\b|jóváíró (?:bizonylat|számla)\b|stornó\s*számla\b|sztornó\s*számla\b|helyesbítő\s*számla\b)/iu.test(x))) return 'credit';
    if(top.some(x=>/^(?:receipt(?:\s*#.*)?|nyugta|fizetési bizonylat)$/iu.test(x))) return 'receipt';
    if(top.some(x=>/^(?:díjbekérő|előlegbekérő|pro[ -]?forma(?: invoice)?)(?:\s*[:#-].*|\s*\d.*)?$/iu.test(x))) return 'proforma';
    if(top.some(x=>/^(?:számla|(?:elektronikus|előleg|vég)[ -]?számla|adóügyi bizonylat|invoice|rechnung|tax invoice)(?:\s*[:#].*)?$/iu.test(x))
      || !!captureId(top.join('\n'),invoiceId)) return 'invoice';
    if(top.some(x=>/^(?:purchase order|order confirmation|megrendelés|árajánlat|quotation|policy document|certificate of insurance|general terms)/iu.test(x))) return 'nonInvoice';
    return 'unknown';
  }

  const strongPayable=/^(?:fizetendő(?:\s+(?:végösszeg|összeg|összesen))?(?:\s*\(egyenleg\))?|amount due|amount to pay|total due|zahlbetrag)(?:\s*\((?:EUR|USD|HUF|GBP|CHF)\))?(?=\s*[:–]|\s+(?:[-−+€$£\d]|(?:EUR|USD|HUF|GBP|CHF|Ft)\s)|$)/iu;
  const gross=/^(?:bruttó (?:összeg|végösszeg|összesen)|invoice amount|invoice total|total incl\.?\s*VAT|amount paid|adjustment total|credited amount|rechnungsbetrag)(?:\s*\((?:EUR|USD|HUF|GBP|CHF)\))?(?=\s*[:–]|\s+(?:[-−+€$£\d]|(?:EUR|USD|HUF|GBP|CHF|Ft)\s)|$)/iu;
  function amounts(lines, currency) {
    const payable=[], total=[], summary=[];
    for (let i=0;i<lines.length;i++) {
      let l=lines[i], label, group;
      const embedded=l.match(/\s{2,}(fizetendő\s*:\s*.+)$/iu);
      if(embedded)l=embedded[1];
      if((label=l.match(strongPayable)))group=payable;
      else if((label=l.match(gross)))group=total;
      else if((label=l.match(/^(?:számlaérték\s+összesen|számla összesen|összesen|total)(?=\s*[:–]|\s+[-−+€$£\d]|$)/iu)))group=summary;
      if(!group)continue;
      let rest=l.slice(label[0].length).replace(/^\s*[:–]\s*/,'').trim();
      if(!rest && i+1<lines.length && /^[€$£+−\d-]/u.test(lines[i+1]))rest=lines[i+1];
      const hint=label[0].match(/\((HUF|EUR|USD|GBP|CHF)\)/i)?.[1]?.toUpperCase()||currency;
      // Use explicit currency first. For a known document currency, a single numeric field may omit it.
      let found=money(rest,hint,false);
      if (!found.length && hint && group!==summary && new RegExp('^'+N+'$','u').test(rest)) found=money(rest,hint,true);
      if(found.length)group.push(found[group===summary ? found.length-1 : 0]);
    }
    const distinct=a=>[...new Map(a.map(x=>[x.currency+':'+x.amount,x])).values()];
    return {payable:distinct(payable), total:distinct(total.length?total:summary)};
  }
  function extract(text, filename, core) {
    const lines=clean(text).slice(0,120000).split('\n').map(l=>l.trim()).filter(Boolean);
    const kind=pdfKind(lines), header=lines.slice(0,50);
    const joined=header.join('\n');
    const full=lines.join('\n');
    let documentNo;
    if(kind==='credit') documentNo=captureId(joined,'credit note\\b|jóváíró bizonylat\\b|sztornó számlaszám');
    else if(kind==='proforma') documentNo=captureId(joined,'hivatkozási szám|díjbekérő\\s+(?:száma|sorszáma)|pro[ -]?forma\\s+(?:number|no)');
    else if(kind==='receipt') {
      documentNo=captureId(joined,'receipt\\s+(?:number|no)|receipt\\s*#|nyugtaszám');
      if(!documentNo) {
        const i=lines.findIndex(x=>/payment method.*receipt number/i.test(x));
        if(i>=0)documentNo=tokenId(lines[i+1]?.match(/\b([A-Z0-9][A-Z0-9_-]*-[A-Z0-9][A-Z0-9_-]*)$/i)?.[1]);
      }
    }
    else documentNo=captureId(joined,invoiceId)||captureId(joined,'(?:^|\\n|\\s{2,})sorszám');
    const relatedInvoice=kind==='receipt'||kind==='credit' ? captureId(joined,invoiceId+'|(?:^|\\n)invoice(?=[ \\t]+[A-Z0-9_-]+\\d)') : '';
    const issue=lines.slice(0,250).map(x=>x.match(/(?:számla\s+kelte|díjbekérő\s+kelte|kiállítás dátuma|invoice date|date of issue|rechnungsdatum)\s*:?\s*(.+)/iu))
      .map(x=>x?dateValue(x[1],core):'').find(Boolean)||'';
    const due=core.deadlineCandidates(header.join('\n'));
    const codes=[...new Set(full.match(isoCodes)||[])];
    const hint=codes.length===1 ? codes[0] : '';
    const found=amounts(lines,hint);
    const preferred=found.payable.length ? found.payable : found.total;
    const value=preferred.length===1 ? preferred[0] : null;
    const competing=preferred.length>1;
    const autoCollect=header.some(x=>/(?:fizetési mód|payment method)\s*:?\s*(?:csoportos beszedés|direct debit|automatic charge)/iu.test(x))
      || header.some(x=>/fizetendő végösszeggel.{0,80}terheljük/iu.test(x));
    return {kind,documentNo,relatedInvoice,issueDate:issue,due:due.length===1?due[0]:'',amount:value?.amount ?? null,
      currency:value?.currency ?? '',conflict:competing||due.length>1,autoCollect,
      amountSource:!value?'':found.payable.length?'payable':'gross'};
  }
  return {extract};
})();
if (typeof module !== 'undefined') module.exports = SzamlaPdf;
