/** Gmail adapter and standalone Apps Script application. */
const SO = Object.freeze({
  sheet: 'Számlák', zone: 'Europe/Budapest',
  candidateQuery: '{subject:számla subject:számlaértesítő subject:számlája subject:díjbekérő subject:invoice subject:proforma subject:esedékes filename:szamla filename:számla filename:invoice "fizetési határidő" "befizetési határidő" "fizetendő összeg" "payment due" "amount due"}',
  statuses: ['ELLENŐRIZENDŐ','NYITOTT','FIZETVE','NEM_FIZETENDŐ'],
  headers: ['Gmail ID','Rögzítve','Feladó','Tárgy','Típus','Számlaszám','Összeg','Pénznem','Határidő','Státusz','Ellenőrzési megjegyzés','Forráslevél','PDF lenyomat','Bizonylatkulcs'],
  maxPdf: 2 * 1024 * 1024, lookbackDays: 14, maxNew: 25, maxAgeMs: 180000,
});

function setupSzamlaor() {
  const prop = PropertiesService.getUserProperties();
  const email = mailbox_();
  if (prop.getProperty('SZO_SHEET')) {
    const old = state_();
    ensureSettledRowFormat_(old.tab);
    console.log(old.book.getUrl());
    return old.book.getUrl();
  }
  const book = SpreadsheetApp.create('Számlaőr – ' + email);
  book.setSpreadsheetTimeZone(SO.zone);
  const tab = book.getSheets()[0].setName(SO.sheet);
  tab.appendRow(SO.headers);
  tab.setFrozenRows(1);
  tab.getRange('1:1').setFontWeight('bold');
  ['A:A','F:F','I:I','M:N'].forEach(c => tab.getRange(c).setNumberFormat('@'));
  tab.getRange('J2:J').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(SO.statuses, true).setAllowInvalid(false).build());
  tab.hideColumns(13,2);
  ensureSettledRowFormat_(tab);
  prop.setProperties({SZO_SHEET:book.getId(), SZO_OWNER:email});
  console.log(book.getUrl());
  return book.getUrl();
}

function previewSzamlaor() {
  return processSzamlaor_({send:false});
}
/** Validate the API model without providing a PDF, accessing Gmail, or writing to Sheets. */
function testGeminiConnection() {
  let result;
  try { result=SzamlaGemini.probe(); }
  catch(e) { result={ok:false,error:e.stage==='GEMINI' ? e.reason : errorCode_(e)}; }
  console.log(JSON.stringify(result));
  return result;
}
/** Private validation of the PDF importer, without Sheet writes or reminders. */
function previewPdfIngestion() {
  const started=Date.now();
  const out={decoder:'gemini-pdf-v1',scanned:0,skipped:0,failed:0,review:0,withAmount:0,withId:0,pdfWithAmount:0,pdfWithId:0,invoiceWithPdfAmount:0,invoiceWithPdfId:0,documentKinds:{},pdfFindings:{},amountLayouts:{},errors:{},partial:false};
  try { SzamlaGemini.config(); }
  catch(e) {
    noteError_(out.errors,'GEMINI',e.stage==='GEMINI'?e.reason:errorCode_(e));
    console.log(JSON.stringify(out)); return out;
  }
  const page=Gmail.Users.Messages.list('me',{q:'newer_than:45d has:attachment filename:pdf -in:trash -in:spam -in:sent -in:drafts '+SO.candidateQuery,
    maxResults:12,includeSpamTrash:false});
  for (const stub of page.messages || []) {
    if (Date.now()-started>SO.maxAgeMs) { out.partial=true; break; }
    out.scanned++;
    try {
      const row=processMail_(stub.id,true);
      if (row.outcome!=='candidate') { out.skipped++; continue; }
      const kind=row.documentKind || 'unknown';
      out.documentKinds[kind]=(out.documentKinds[kind]||0)+1;
      if(row.invoice.status==='ELLENŐRIZENDŐ')out.review++;
      if(row.pdfAmount)out.pdfWithAmount++;
      if(row.pdfId)out.pdfWithId++;
      if(kind==='invoice' && row.pdfAmount)out.invoiceWithPdfAmount++;
      if(kind==='invoice' && row.pdfId)out.invoiceWithPdfId++;
      if(row.amountLayout)out.amountLayouts[row.amountLayout]=(out.amountLayouts[row.amountLayout]||0)+1;
      for(const reason of row.pdfFindings || []) out.pdfFindings[reason]=(out.pdfFindings[reason]||0)+1;
      if(row.invoice.amount!=='' && row.invoice.currency)out.withAmount++;
      if(row.invoice.invoiceNo)out.withId++;
    } catch (e) {
      out.failed++;
      noteError_(out.errors,e.stage||'MESSAGE',e.reason||errorCode_(e));
    }
  }
  console.log(JSON.stringify(out));
  return out;
}
function dailySzamlaor() {
  return processSzamlaor_({send:true});
}
function enableSzamlaor() {
  if(state_().prop.getProperty('SZO_OCR')!=='false')SzamlaGemini.config();
  disableSzamlaor();
  ScriptApp.newTrigger('dailySzamlaor').timeBased().everyDays(1).atHour(8).inTimezone(SO.zone).create();
}
function disableSzamlaor() {
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='dailySzamlaor')
    .forEach(t=>ScriptApp.deleteTrigger(t));
}
function enablePdfOcr() { state_().prop.setProperty('SZO_OCR','true'); }
function disablePdfOcr() { state_().prop.setProperty('SZO_OCR','false'); }

function mailbox_() {
  const email = String(Gmail.Users.getProfile('me').emailAddress || '').toLowerCase();
  if (!/^[^\s,@]+@[^\s,@]+$/.test(email)) throw Error('A Gmail-fiók nem azonosítható.');
  return email;
}
function state_() {
  const prop = PropertiesService.getUserProperties();
  const email = mailbox_();
  const id = prop.getProperty('SZO_SHEET');
  if (!id || prop.getProperty('SZO_OWNER') !== email) throw Error('Futtasd először a setupSzamlaor műveletet a megfelelő fiókkal.');
  const book = SpreadsheetApp.openById(id);
  const tab = book.getSheetByName(SO.sheet);
  if (!tab || SO.headers.join('|') !== tab.getRange(1,1,1,SO.headers.length).getDisplayValues()[0].join('|')) {
    throw Error('A Számlák munkalap vagy a fejléce megváltozott.');
  }
  return {prop,email,book,tab};
}
/** Only fixed error codes may leave the importer, never provider messages or mail data. */
function errorCode_(e) {
  const m = String(e?.message || e || '');
  if (/insufficient|access denied|unauthorized|forbidden|permission|authoriz|jogosultság|401|403/i.test(m)) return 'PERMISSION';
  if (/quota|rate limit|429|service invoked too many|limit exceeded/i.test(m)) return 'QUOTA';
  if (/temporarily|unavailable|backend error|deadline exceeded|timed? out|timeout|50[0234]/i.test(m)) return 'TEMPORARY';
  if (/not found|does not exist|404/i.test(m)) return 'NOT_FOUND';
  if (/charset|encoding|base64|decode|malformed input/i.test(m)) return 'DECODE';
  if (/data validation|protected range|protected cell/i.test(m)) return 'SHEET_RULE';
  if (/lookup|is not defined|is not a function/i.test(m)) return 'SERVICE_OR_RUNTIME';
  if (/invalid argument|invalid id|invalid value|invalid parameter|bad request|400/i.test(m)) return 'INVALID_REQUEST';
  if (/missing payload/i.test(m)) return 'NO_PAYLOAD';
  if (e?.name === 'TypeError') return 'TYPE_ERROR';
  return 'OTHER';
}
function step_(stage, fn) {
  try { return fn(); }
  catch (e) { throw {stage,reason:errorCode_(e)}; }
}
function noteError_(obj,stage,reason) {
  const key = stage + ':' + reason;
  obj[key] = (obj[key] || 0) + 1;
}
function htmlPlain_(html) {
  return html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
    .replace(/<(?:br\b[^>]*|\/(?:p|tr|div|li))>/gi,'\n').replace(/<[^>]*>/g,' ')
    .replace(/&(?:nbsp|#160);/gi,' ').replace(/&amp;/gi,'&')
    .replace(/&#(x[\da-f]+|\d+);/gi,(m,n)=>{
      const p = n[0].toLowerCase()==='x' ? parseInt(n.slice(1),16) : Number(n);
      return p > 0 && p <= 0x10ffff ? String.fromCodePoint(p) : m;
    });
}
/** Base64url and UTF-8 mail decoding without Apps Script's Blob byte-array bridge. */
function wireBytes_(data,limit) {
  function fail(reason) { throw {stage:'MIME_BODY',reason}; }
  if (data===undefined || data===null || data==='') fail('BODY_MISSING');
  if (typeof data==='object' && Object.prototype.toString.call(data)!=='[object String]') {
    // Apps Script interop may expose signed byte arrays or indexed byte-array objects.
    if (!Array.isArray(data) && typeof data.length!=='number') fail('BODY_TYPE');
    const size=data.length;
    if (!Number.isSafeInteger(size) || size<0) fail('BODY_TYPE');
    if (size>limit) fail('BODY_LIMIT');
    if (!size) fail('BODY_EMPTY');
    const decoded=[];
    for (let i=0;i<size;i++) {
      const value=data[i];
      if (!Number.isInteger(value) || value < -128 || value > 255) fail('BODY_TYPE');
      decoded.push(value & 255);
    }
    return decoded;
  }
  if (typeof data!=='string' && Object.prototype.toString.call(data)!=='[object String]') fail('BODY_TYPE');
  const clean=String(data).replace(/[\r\n\t ]+/g,'');
  if (!clean) fail('BODY_EMPTY');
  if (clean.length>Math.ceil(limit/3)*4) fail('BODY_LIMIT');
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) fail('DECODE');
  const body = clean.replace(/=+$/,'').replace(/-/g,'+').replace(/_/g,'/');
  if (body.length % 4 === 1 || (clean.includes('=') && clean.length % 4 !== 0)) fail('DECODE');
  const alpha='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes=[];
  let acc=0,bits=0;
  for (let i=0;i<body.length;i++) {
    acc=(acc << 6) | alpha.indexOf(body[i]); bits+=6;
    if (bits>=8) { bits-=8; bytes.push((acc>>>bits)&255); }
    acc&=(1<<bits)-1;
  }
  if (acc!==0) fail('DECODE');
  if (bytes.length>limit) fail('BODY_LIMIT');
  return bytes;
}
function bodyText_(data, charset) {
  const bytes=wireBytes_(data,262144);
  const c=String(charset || 'utf-8').trim().toLowerCase();
  if (c!=='utf-8' && c!=='utf8' && c!=='unicode-1-1-utf-8') {
    // Use Apps Script's charset-aware decoder only for non-UTF-8 MIME bodies.
    const signed=bytes.map(b=>b>127 ? b-256 : b);
    return Utilities.newBlob(signed).getDataAsString(c).replace(/^\uFEFF/,'');
  }
  const escaped=bytes.map(b=>'%'+b.toString(16).padStart(2,'0')).join('');
  return decodeURIComponent(escaped).replace(/^\uFEFF/,'');
}
function pickHeaders_(headers, wanted) {
  const out=Object.create(null);
  if (!Array.isArray(headers)) return out;
  for (const h of headers) {
    if (!h || typeof h.name!=='string' || typeof h.value!=='string') continue;
    const k=h.name.toLowerCase();
    if (wanted.includes(k) && out[k]===undefined) out[k]=h.value;
  }
  return out;
}
/** Read Gmail REST JSON directly: the Apps Script advanced-service bridge can omit byte data. */
function gmailJson_(messageId, attachmentId='') {
  if (!/^[\w-]{1,2048}$/.test(messageId) || (attachmentId && !/^[\w-]{1,4096}$/.test(attachmentId))) {
    throw Error('Invalid Gmail ID');
  }
  const endpoint='https://gmail.googleapis.com/gmail/v1/users/me/messages/'+encodeURIComponent(messageId)
    +(attachmentId ? '/attachments/'+encodeURIComponent(attachmentId) : '?format=full');
  const response=UrlFetchApp.fetch(endpoint,{method:'get',headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()},
    muteHttpExceptions:true,followRedirects:false});
  const code=response.getResponseCode();
  if (code!==200) throw Error('Gmail HTTP '+code);
  return JSON.parse(response.getContentText());
}
function emailParts_(p, dst, messageId, depth=0) {
  if (!p) return;
  if (depth>24) { dst.bodyErrors.push({stage:'MIME_BODY',reason:'NESTING_LIMIT'}); return; }
  if (p.mimeType === 'message/rfc822') { dst.unknownDocs = true; return; }
  const mime = String(p.mimeType || '').toLowerCase();
  const pdfName = /\.pdf$/i.test(p.filename || '');
  if (pdfName || mime==='application/pdf') dst.files.push(p);
  else if (p.filename && !/^image\//.test(mime)) dst.unknownDocs = true;
  else if (!p.filename && (mime==='text/plain' || mime==='text/html') && p.body && (p.body.data || p.body.attachmentId)) {
    try {
      if (p.body.size>262144) throw {stage:'MIME_BODY',reason:'BODY_LIMIT'};
      const contentType=pickHeaders_(p.headers,['content-type'])['content-type'] || '';
      const charset=contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1];
      let value;
      try { value=bodyText_(p.body.data,charset); }
      catch (inlineError) {
        if (!p.body.attachmentId) throw inlineError;
        const remote=step_('BODY_ATTACHMENT', () => gmailJson_(messageId,p.body.attachmentId));
        try { value=bodyText_(remote?.data,charset); }
        catch (e) { throw {stage:'BODY_ATTACHMENT',reason:e.reason || (e.name==='URIError' ? 'UTF8' : errorCode_(e))}; }
      }
      dst.bodyText.push({mime,text:mime==='text/plain' ? value : htmlPlain_(value)});
    } catch (e) {
      dst.bodyErrors.push({stage:e.stage || 'MIME_BODY',reason:e.reason || (e.name==='URIError' ? 'UTF8' : errorCode_(e))});
    }
  }
  if (!Array.isArray(p.parts)) return;
  if (mime!=='multipart/alternative') {
    p.parts.forEach(c=>emailParts_(c,dst,messageId,depth+1));
    return;
  }
  // These branches are versions of the same body, not independent messages.
  // Keep attachment discovery in every branch, but use one usable body version.
  const versions=p.parts.map(child=>{
    const branch={bodyText:[],bodyErrors:[],files:dst.files,unknownDocs:false};
    emailParts_(child,branch,messageId,depth+1);
    if (branch.unknownDocs) dst.unknownDocs=true;
    return branch;
  });
  const usable=versions.filter(v=>v.bodyText.some(part=>part.text.trim()));
  const complete=usable.filter(v=>!v.bodyErrors.length);
  const preferred=complete.length ? complete : usable;
  const best=preferred.find(v=>v.bodyText.some(part=>part.mime==='text/plain' && part.text.trim())) || preferred[0];
  if (best) {
    dst.bodyText.push(...best.bodyText);
    dst.bodyErrors.push(...best.bodyErrors);
  } else {
    versions.forEach(v=>dst.bodyErrors.push(...v.bodyErrors));
  }
}
function digestHex_(bytes) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes).map(b=>
    ((b+256)%256).toString(16).padStart(2,'0')).join('');
}
function readPdf_(messageId,p,ocr) {
  if (!p.body || p.body.size > SO.maxPdf) return {code:'PDF_SIZE_OR_MISSING',notice:'A PDF túl nagy vagy nem hozzáférhető.'};
  const source = p.body.attachmentId ? gmailJson_(messageId,p.body.attachmentId) : p.body;
  const bytes = wireBytes_(source?.data,SO.maxPdf);
  if (bytes.slice(0,5).map(b=>String.fromCharCode(b)).join('') !== '%PDF-') return {code:'PDF_SIGNATURE',notice:'A csatolmány nem felismerhető PDF.'};
  const signed = bytes.map(b=>b>127 ? b-256 : b);
  const hash = digestHex_(signed);
  if (!ocr) return {hash,code:'OCR_DISABLED',notice:'PDF, amelyet a Gemini-feldolgozás bekapcsolásáig kézzel kell ellenőrizni.'};
  try {
    const value=SzamlaGemini.transcribe(signed);
    return value.trim() ? {hash,text:value} : {hash,code:'GEMINI_EMPTY',notice:'A Gemini nem talált olvasható bizonylatmezőt.'};
  } catch (e) {
    const reason=e.stage==='GEMINI' ? e.reason : errorCode_(e);
    return {hash,code:'GEMINI:'+reason,notice:'A Gemini PDF-feldolgozás nem sikerült ('+reason+'); ellenőrizd az eredetit.'};
  }
}
function processMail_(id, ocr) {
  const msg = step_('GMAIL_GET', () => gmailJson_(id));
  if ((msg.labelIds || []).some(x=>['SPAM','TRASH','DRAFT','SENT'].includes(x))) return {outcome:'skipped'};
  const {email,parts} = step_('MESSAGE_DECODE', () => {
    if (!msg.payload) throw Error('Missing payload');
    const h = pickHeaders_(msg.payload.headers,['subject','from']);
    const parts = {bodyText:[],files:[],unknownDocs:false,bodyErrors:[]};
    emailParts_(msg.payload,parts,id);
    const text = parts.bodyText.map(part=>part.text).join('\n');
    return {email:{subject:h.subject,from:h.from,text},parts};
  });
  if (SzamlaCore.nonBillMail(email)) return {outcome:'skipped',reason:'nonBillMail'};
  const names = parts.files.map(p=>p.filename || '');
  const unreadable = !email.text.trim() && parts.bodyErrors.length > 0;
  let isCandidate = step_('CANDIDATE', () => SzamlaCore.candidate(email, names));
  // A Gmail snippet is only a discovery hint. Do not pass it to the bill parser.
  if (!isCandidate && unreadable && typeof msg.snippet==='string' && msg.snippet) {
    isCandidate = step_('CANDIDATE', () => SzamlaCore.candidate({...email,text:msg.snippet.slice(0,500)},names));
  }
  if (!isCandidate && !names.length) {
    if (unreadable) throw parts.bodyErrors[0];
    return {outcome:'skipped'};
  }
  const docs = [];
  if (parts.files.length <= 5) for (const file of parts.files) {
    let candidate;
    try { candidate = step_('PDF_ATTACHMENT', () => readPdf_(id,file,ocr)); }
    catch (e) { candidate = {code:'PDF_ATTACHMENT:'+e.reason,notice:'A PDF-csatolmány nem volt olvasható (' + e.reason + '); ellenőrizd az eredetit.'}; }
    if (candidate.text) candidate.document = step_('PDF_PARSE',()=>SzamlaPdf.extract(candidate.text,file.filename,SzamlaCore));
    docs.push(candidate);
  }
  const bills=docs.filter(x=>['invoice','proforma','credit'].includes(x.document?.kind));
  const unknown=docs.filter(x=>!x.document || x.document.kind==='unknown');
  if (!bills.length && docs.length && docs.every(x=>['receipt','nonInvoice'].includes(x.document?.kind))) return {outcome:'skipped',reason:'nonBillPdf'};
  if (!bills.length && !isCandidate) {
    if (unreadable) throw parts.bodyErrors[0];
    return {outcome:'skipped'};
  }
  const selected=bills.length===1 ? bills[0] : (docs.length===1 ? docs[0] : {});
  const kind=selected.document?.kind;
  const note = [selected.notice,
    parts.bodyErrors.length ? (unreadable ? 'A levéltörzs nem volt olvasható (' : 'A levéltörzs egy része nem volt olvasható (') + parts.bodyErrors[0].reason + '); ellenőrizd az eredetit.' : '',
    bills.length > 1 ? 'Több számlabizonylat: ne kezeld egyetlen fizetendő tételként.' : '',
    parts.files.length>5 ? 'Túl sok PDF egy levélben: ellenőrizd a csatolmányokat.' : '',
    unknown.length && (unknown.length>1 || !selected.notice) ? 'Nem minden PDF típusa vagy szövege volt megállapítható.' : '',
    docs.some(d=>d.document?.kind==='receipt') ? 'Fizetési nyugta is érkezett: ne fizesd újra ellenőrzés nélkül.' : '',
    parts.unknownDocs ? 'Van nem feldolgozott csatolmány.' : '',
    !parts.files.length && /(?:számla (?:megtekintése|letöltése)|view (?:your )?invoice|download (?:your )?invoice|számlaértesítő|fizessen online)/iu.test(email.subject + ' ' + email.text) ? 'Számlalink lehet a levélben; a rendszer nem nyit meg linket.' : '',
  ].filter(Boolean).join(' ');
  const p = step_('PARSE', () => SzamlaCore.extract(email,'',note,['invoice','proforma','credit'].includes(kind)?selected.document:null));
  const findings=new Set(docs.map(x=>x.code || (x.document?.kind==='unknown' ? 'PDF_TEXT_UNCLASSIFIED' : '')).filter(Boolean));
  if (bills.length===1 && !selected.document.documentNo) findings.add('PDF_ID_MISSING');
  if (bills.length===1 && selected.document.amount===null) findings.add('PDF_AMOUNT_MISSING');
  if (bills.length>1) findings.add('MULTIPLE_BILLS');
  if (parts.files.length>5) findings.add('PDF_COUNT_LIMIT');
  return {outcome: 'candidate', invoice:p, hash:selected.hash || '', threadId:msg.threadId, documentKind:kind || '',
    pdfAmount:['invoice','proforma','credit'].includes(kind) && selected.document?.amount!==null && selected.document?.amount!==undefined,
    pdfId:['invoice','proforma','credit'].includes(kind) && !!selected.document?.documentNo,pdfFindings:[...findings],
    amountLayout:kind==='invoice' && selected.document.amount===null && selected.text ? SzamlaPdf.amountLayout(selected.text) : '',
    documentCount:bills.length, documentIssueDate:selected.document?.issueDate || ''};
}
function importOne_(id, s, rows, ocr) {
  const result=processMail_(id,ocr);
  if (result.outcome!=='candidate') return false;
  const p=result.invoice;
  const selected={hash:result.hash};
  const sameHash = selected.hash && rows.byHash.get(selected.hash + '|' + p.kind);
  const business = p.businessKey && rows.byBusiness.get(p.businessKey);
  const previous = sameHash || business;
  const agrees = previous && p.due && p.amount !== '' && p.due === previous.due &&
    String(p.amount) === previous.amount && p.currency === previous.currency;
  if (previous) {
    p.status = 'ELLENŐRIZENDŐ';
    p.reason = (p.reason ? p.reason + ' ' : '') +
      (sameHash || agrees ? 'Lehetséges ismétlés, ne fizesd ki újra. ' : 'Egyező számlaszám, eltérő vagy hiányos részletek. ') +
      'Korábbi Gmail ID: ' + previous.id;
  }
  const link = 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(s.email) + '#all/' +
    encodeURIComponent(result.threadId || id);
  const safe = SzamlaCore.sheetText;
  step_('SHEET_WRITE', () => s.tab.appendRow([id,new Date(),safe(p.sender),safe(p.subject),p.kind,safe(p.invoiceNo),p.amount,p.currency,
    p.due,p.status,safe(p.reason),link,selected.hash || '',p.businessKey]));
  const v = {id,due:p.due,amount:String(p.amount),currency:p.currency};
  if (selected.hash && !sameHash) rows.byHash.set(selected.hash + '|' + p.kind,v);
  if (p.businessKey && !business) rows.byBusiness.set(p.businessKey,v);
  rows.seen.add(id);
  return true;
}
function rowValues_(tab) {
  return tab.getLastRow() <= 1 ? [] : tab.getRange(2,1,tab.getLastRow()-1,SO.headers.length).getValues();
}
function formatDue_(value) {
  return value instanceof Date ? Utilities.formatDate(value,SO.zone,'yyyy-MM-dd') : value;
}
function prior_(values) {
  const idx = {seen:new Set(),byHash:new Map(),byBusiness:new Map()};
  values.forEach(v=>{
    const row={id:v[0],due:formatDue_(v[8]),amount:String(v[6]),currency:v[7]};
    idx.seen.add(v[0]);
    if (v[12] && !idx.byHash.has(v[12]+'|'+v[4])) idx.byHash.set(v[12]+'|'+v[4],row);
    if (v[13] && !idx.byBusiness.has(v[13])) idx.byBusiness.set(v[13],row);
  });
  return idx;
}
function scan_(s) {
  const idx = prior_(rowValues_(s.tab));
  const cutoff = Date.now()+SO.maxAgeMs;
  const ocr = s.prop.getProperty('SZO_OCR')!=='false';
  let added=0, failed=0, skipped=0, partial=false, next, scanError=false;
  const errors = {};
  do {
    let page;
    try {
      const params = {q:'newer_than:'+SO.lookbackDays+'d -in:trash -in:spam -in:sent -in:drafts '+SO.candidateQuery,
        maxResults:100,includeSpamTrash:false};
      if (next) params.pageToken=next;
      page = Gmail.Users.Messages.list('me',params);
    } catch (e) {
      failed++; scanError=true; partial=true;
      noteError_(errors,'GMAIL_LIST',errorCode_(e));
      break;
    }
    for (const stub of page.messages || []) {
      if (idx.seen.has(stub.id)) continue;
      if (Date.now() > cutoff || added+failed >= SO.maxNew) { partial=true; break; }
      try { if (importOne_(stub.id,s,idx,ocr)) added++; else skipped++; }
      catch (e) {
        failed++;
        noteError_(errors,e.stage || 'MESSAGE', e.reason || errorCode_(e));
      }
    }
    next=page.nextPageToken;
    if (Date.now() > cutoff && next) partial=true;
  } while(next && !partial);
  return {added,failed,skipped,partial,scanError,errors};
}
/** Install one native, live rule; do not modify any cell values or other rules. */
function ensureSettledRowFormat_(tab) {
  const formula='=($J2="FIZETVE")+($J2="NEM_FIZETENDŐ")>0';
  const rules=tab.getConditionalFormatRules();
  if (rules.some(rule=>rule.getBooleanCondition()?.getCriteriaValues()[0]===formula)) return;
  const settled=SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied(formula).setBackground('#DFEEDD').setRanges([tab.getRange('A2:N')]).build();
  tab.setConditionalFormatRules([settled,...rules]);
}

const SO_REPORT = Object.freeze({
  LEJÁRT: {rank:0,color:'#F8DEDA',ink:'#8B2D25',label:'lejárt'},
  MA: {rank:1,color:'#F9EDC7',ink:'#523B09',label:'ma esedékes'},
  HAMAROSAN: {rank:2,color:'#F1EEE7',ink:'#473D30',label:'hamarosan esedékes'},
  ELLENŐRIZENDŐ: {rank:3,color:'#DFEBF1',ink:'#173E54',label:'ellenőrizendő'}
});
function emailText_(value) {
  return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
}
function reportDate_(value) {
  const iso=SzamlaCore.parseDate(value);
  if (!iso) return '';
  const [year,month,day]=iso.split('-');
  const months=['jan.','febr.','márc.','ápr.','máj.','jún.','júl.','aug.','szept.','okt.','nov.','dec.'];
  return {year,short:months[Number(month)-1]+' '+Number(day)+'.'};
}
function reportAmount_(amount,currency) {
  if (amount==='' || amount===null || !currency || !Number.isFinite(Number(amount))) return '';
  const number=Number(amount);
  const [whole,fraction]=number.toFixed(currency==='HUF' && Number.isInteger(number) ? 0 : 2).split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,' ')+
    (fraction ? ','+fraction : '')+' '+(currency==='HUF' ? 'Ft' : currency);
}
function reportHtml_(rows,counts,warning,overflow,now) {
  const esc=emailText_;
  const date=reportDate_(now);
  const rowsHtml=rows.map(x=>{
    const style=SO_REPORT[x.flag], due=reportDate_(x.due);
    const link='<a href="'+esc(x.url)+'" style="color:#172B43;text-decoration:underline;font-weight:bold">'+esc(x.name)+'</a>';
    const side=due ? '<div style="font-weight:bold">'+esc(due.short)+'</div>' : '';
    const status='<div style="color:'+style.ink+';font-size:12px;font-weight:bold">'+esc(x.flag)+'</div>';
    const details=x.flag==='ELLENŐRIZENDŐ' && !x.displayAmount
      ? '<div style="font-size:13px;margin-top:3px">Az összeg még nem igazolt.</div>' : '';
    return '<tr bgcolor="'+style.color+'" style="background-color:'+style.color+'">'+
      '<td width="28%" style="padding:13px 10px;border-bottom:3px solid #fff;vertical-align:top">'+side+status+'</td>'+
      '<td style="padding:13px 6px;border-bottom:3px solid #fff;overflow-wrap:anywhere">'+link+details+'</td>'+
      '<td align="right" style="padding:13px 10px;border-bottom:3px solid #fff;font-weight:bold">'+esc(x.displayAmount)+'</td></tr>';
  }).join('');
  return '<!doctype html><html lang="hu"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>'+
    '<body style="margin:0;background:#fff;color:#172522;font-family:Verdana,Arial,sans-serif">'+
    '<div style="max-width:620px;margin:0 auto;padding:16px">'+
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:2px solid #172522">'+
    '<tr><td style="font: bold 22px Trebuchet MS,Verdana,Arial,sans-serif;padding:0 6px 10px 0">Számlaőr</td>'+
    '<td align="right" style="font-size:14px;padding:0 0 10px">'+esc(date.year+'. '+date.short)+'</td></tr></table>'+
    (counts.length ? '<p style="font-size:14px;margin:13px 0">'+esc(counts.join(' · '))+'</p>' : '')+
    (warning ? '<p style="border-left:3px solid #8B2D25;padding:8px;font-size:14px">'+esc(warning)+'</p>' : '')+
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px">'+rowsHtml+'</table>'+
    (overflow ? '<p style="font-size:13px">További tételek: '+overflow+'</p>' : '')+
    (rows.length ? '<p style="font-size:12px">Csak ellenőrzött számlát fizess.</p>' : '')+
    '</div></body></html>';
}
function buildReport_(s,ingest,now) {
  const summary=rowValues_(s.tab).map((v,i)=>({row:i+2,name:String(v[3] || v[2] || v[4] || 'Számla'),
    amount:v[6],currency:v[7],due:formatDue_(v[8]),status:v[9]}))
    .map(x=>({...x,flag:SzamlaCore.reminder(x,now,3)})).filter(x=>x.flag)
    .sort((a,b)=>SO_REPORT[a.flag].rank-SO_REPORT[b.flag].rank || String(a.due).localeCompare(String(b.due)));
  const sheetUrl=s.book.getUrl().split('#')[0]+'#gid='+s.tab.getSheetId();
  const shown=summary.slice(0,35).map(x=>({...x,displayAmount:reportAmount_(x.amount,x.currency),url:sheetUrl+'&range=A'+x.row}));
  const tally=summary.reduce((acc,x)=>{acc[x.flag]=(acc[x.flag]||0)+1;return acc;},{});
  const counts=Object.keys(SO_REPORT).filter(flag=>tally[flag]).map(flag=>tally[flag]+' '+SO_REPORT[flag].label);
  const overflow=Math.max(0,summary.length-shown.length);
  const warning=ingest.failed || ingest.partial || ingest.scanError ?
    'A beolvasás nem teljes. Ellenőrizd az Apps Script futási naplóját. Hibák: '+ingest.failed+'.' : '';
  if (!shown.length && !warning) return {count:0,body:'',htmlBody:''};
  const lines=shown.map(x=>[x.flag,x.due || 'nincs határidő',x.displayAmount,x.name,x.url].filter(Boolean).join(' | '));
  if (overflow) lines.push('További tételek: '+overflow);
  if (warning) lines.unshift(warning);
  return {count:summary.length,body:['Számlaőr – '+now,counts.join(' · '),lines.join('\n'),
    shown.length ? 'Csak ellenőrzött számlát fizess.' : ''].filter(Boolean).join('\n\n'),
    htmlBody:reportHtml_(shown,counts,warning,overflow,now)};
}
function processSzamlaor_(options) {
  const guard = LockService.getUserLock();
  if (!guard.tryLock(5000)) throw Error('Már fut a számlafeldolgozás.');
  try {
    const s = state_();
    const now = Utilities.formatDate(new Date(),SO.zone,'yyyy-MM-dd');
    let ingest;
    try { ingest=scan_(s); }
    catch (e) { ingest={added:0,failed:1,skipped:0,partial:true,scanError:true,errors:{['SCAN:'+errorCode_(e)]:1}}; }
    SpreadsheetApp.flush();
    if (options.send) {
      try { ensureSettledRowFormat_(s.tab); }
      catch (e) { noteError_(ingest.errors,'SHEET_FORMAT',errorCode_(e)); }
    }
    const report=buildReport_(s,ingest,now);
    if (options.send && report.body && s.prop.getProperty('SZO_LAST_NOTICE')!==now) {
      MailApp.sendEmail({to:s.email,subject:'Számlaőr – határidők és ellenőrzések',body:report.body,htmlBody:report.htmlBody});
      s.prop.setProperty('SZO_LAST_NOTICE',now);
    }
    const result={decoder:'gemini-pdf-v1',added:ingest.added,failed:ingest.failed,skipped:ingest.skipped,partial:ingest.partial,errors:ingest.errors,
      pendingReviewOrDue:report.count,sheet:s.book.getUrl()};
    console.log(JSON.stringify(result));
    return result;
  } finally { guard.releaseLock(); }
}
