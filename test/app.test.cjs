const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const core=fs.readFileSync(require.resolve('../src/Core.js'),'utf8');
const pdf=fs.readFileSync(require.resolve('../src/InvoicePdf.js'),'utf8');
const app=fs.readFileSync(require.resolve('../src/Main.js'),'utf8');
const HEADER=['Gmail ID','Rögzítve','Feladó','Tárgy','Típus','Számlaszám','Összeg','Pénznem','Határidő','Státusz','Ellenőrzési megjegyzés','Forráslevél','PDF lenyomat','Bizonylatkulcs'];
const str='Fizetési határidő: 2026. 12. 03.\nFizetendő: 11 145 Ft\nSzámlaszám: TSZ-1234';
const part=(s,mimeType='text/plain')=>({mimeType,body:{data:Buffer.from(s).toString('base64url'),size:Buffer.byteLength(s)}});
const msg=(id,payload=part(str),labelIds=[],subject='Számla')=>({id,threadId:'thread-'+id,labelIds,payload:{...payload,headers:[{name:'Subject',value:subject},{name:'From',value:'Teszt <billing@example.test>'}]}});
function setup({data=[msg('id1')], ocr=true, failList=false, failGet=false, failWrite=false, failFormat=false, failBlob=false, bodyAttachment=null, pdfText=str, geminiKey='synthetic-key-for-tests-only', geminiModel='', geminiStatus=200, geminiResponse=null}={}) {
  const values=[HEADER], mail=[], calls=[],requests=[], gemini=[];
  const unrelatedRule={getBooleanCondition:()=>null};
  let rules=[unrelatedRule], ruleWrites=0;
  const range=a1=>({getA1Notation:()=>a1});
  const props=new Map([['SZO_SHEET','sheet'],['SZO_OWNER','owner@example.test'],['SZO_OCR',String(ocr)]]);
  const prop={getProperty:k=>props.get(k),setProperty:(k,v)=>props.set(k,v),getProperties:()=>Object.fromEntries(props),deleteProperty:k=>props.delete(k)};
  const tab={getLastRow:()=>values.length,appendRow:r=>{if(failWrite) throw Error('Data validation: leak@example.invalid'); values.push(r);},
    getSheetId:()=>17,getRange:row=>typeof row==='string' ? range(row) : ({getDisplayValues:()=>[HEADER],getValues:()=>values.slice(row-1)}),
    getConditionalFormatRules:()=>rules.slice(),setConditionalFormatRules:value=>{if(failFormat) throw Error('Permission denied');rules=Array.from(value);ruleWrites++;}};
  const book={getSheetByName:()=>tab,getUrl:()=> 'https://docs.google.com/spreadsheets/d/test'};
  const context=vm.createContext({
    console:{log(){}}, Gmail:{Users:{getProfile:()=>({emailAddress:'owner@example.test'}),
      Labels:{list:()=>({labels:[{name:'Szamlaor-Pilot',id:'L'}]})},
      Messages:{Attachments:{get:()=>{if(!bodyAttachment) throw Error('404 attachment unavailable'); return bodyAttachment;}},list:(who,opt)=>{calls.push(opt);if(failList)throw Error('offline');return {messages:data.map(d=>({id:d.id}))}},
        get:(_who,id)=>{if(failGet)throw Error('403 Permission denied: leak@example.invalid'); return data.find(d=>d.id===id);}}}},
    ScriptApp:{getOAuthToken:()=> 'synthetic-token'},
    UrlFetchApp:{fetch:(u,opts)=>{
      const url=new URL(u);
      if(url.origin==='https://generativelanguage.googleapis.com') {
        gemini.push([url.pathname,url.search,opts]);
        assert.equal(opts.headers['x-goog-api-key'],geminiKey);
        assert.equal(opts.followRedirects,false);
        const info={supportedGenerationMethods:['generateContent']};
        const payload=opts.method==='get' ? info : geminiResponse || {candidates:[{finishReason:'STOP',content:{parts:[{
          text:JSON.stringify({headingLines:[], identityLines:[], amountLines:String(Array.isArray(pdfText) ? pdfText.shift() : pdfText).split('\n'), paymentLines:[]}),
        }]}}]};
        return {getResponseCode:()=>geminiStatus,getContentText:()=>JSON.stringify(payload)};
      }
      requests.push([url.pathname,url.search,opts.followRedirects]);
      assert.equal(url.origin,'https://gmail.googleapis.com');
      assert.equal(opts.headers.Authorization,'Bearer synthetic-token');
      const path=url.pathname.split('/').filter(Boolean);
      if(path.includes('attachments')) {
        const val=Array.isArray(bodyAttachment) ? bodyAttachment.shift() : bodyAttachment;
        return {getResponseCode:()=>val ? 200 : 404,getContentText:()=>JSON.stringify(val)};
      }
      return {getResponseCode:()=>failGet ? 403 : 200,getContentText:()=>JSON.stringify(data.find(d=>d.id===path.at(-1)))};
    }},
    PropertiesService:{
      getUserProperties:()=>prop,
      getScriptProperties:()=>({getProperty:k=>k==='GEMINI_API_KEY'?geminiKey:k==='GEMINI_MODEL'?geminiModel:null}),
    },
    SpreadsheetApp:{openById:()=>book,flush(){},newConditionalFormatRule:()=>{
      const v={};
      const builder={whenFormulaSatisfied:formula=>{v.formula=formula;return builder;},
        setBackground:color=>{v.color=color;return builder;},setRanges:ranges=>{v.ranges=ranges;return builder;},
        build:()=>({...v,getBooleanCondition:()=>({getCriteriaValues:()=>[v.formula]}),getRanges:()=>v.ranges})};
      return builder;
    }},
    LockService:{getUserLock:()=>({tryLock:()=>true,releaseLock(){}})},
    MailApp:{sendEmail:args=>mail.push(args)},
    Utilities:{base64Encode:b=>Buffer.from(b).toString('base64'),formatDate:()=> '2026-12-02',base64DecodeWebSafe:s=>[...Buffer.from(s,'base64url')],
      newBlob:(b,type)=>{if(failBlob) throw Error('Service bridge error'); return {type,getDataAsString:(charset='utf-8')=>new TextDecoder(charset).decode(Uint8Array.from(b))};},
      DigestAlgorithm:{SHA_256:'SHA_256'},
      computeDigest:(_a,b)=>[...crypto.createHash('sha256').update(Buffer.from(b)).digest()]},
  });
  vm.runInContext(core+'\n'+pdf+'\n'+app,context);
  return {values, mail, calls, requests, gemini, unrelatedRule, getRules:()=>rules, getRuleWrites:()=>ruleWrites, setList:fn=>{context.Gmail.Users.Messages.list=fn;}, run:name=>vm.runInContext(name+'()',context)};
}
test('preview writes one deduplicated record without mail; no label is required',()=>{
  const m=setup({data:[msg('id1'), msg('id2',part(str),['SENT'])]});
  assert.equal(m.run('previewSzamlaor').added,1);
  assert.equal(m.run('previewSzamlaor').added,0);
  assert.equal(m.values.length,2);
  assert.equal(m.values[1][8],'2026-12-03');
  assert.equal(m.mail.length,0);
  assert.equal(m.calls[0].labelIds,undefined);
  assert.match(m.calls[0].q,/subject:számla/);
  assert.match(m.calls[0].q,/-in:sent/);
});
test('daily report only to mailbox owner and once daily; manual paid status is honored',()=>{
  const a=setup();
  a.run('dailySzamlaor'); a.run('dailySzamlaor');
  assert.equal(a.mail.length,1); assert.equal(a.mail[0].to,'owner@example.test');
  assert.match(a.mail[0].body,/HAMAROSAN/);
  const b=setup(); b.run('previewSzamlaor'); b.values[1][9]='FIZETVE'; b.run('dailySzamlaor');
  assert.equal(b.mail.length,0);
});
test('same invoice number from the same sender creates review, not a second payment reminder',()=>{
  const m=setup({data:[msg('id1'),msg('id2')]});
  m.run('dailySzamlaor');
  assert.equal(m.values[2][9],'ELLENŐRIZENDŐ');
  assert.match(m.values[2][10],/ne fizesd ki újra/);
});
test('service failures warn instead of silently reporting no bills',()=>{
  for (const opts of [{failList:true},{failGet:true}]) {
    const m=setup(opts); m.run('dailySzamlaor');
    assert.match(m.mail[0].body,/beolvasás nem teljes/);
  }
});
test('Gemini receives original PDF bytes and confirms a printed deadline',()=>{
  const m=setup({data:[msg('id1',part('%PDF-fake bytes','application/pdf'))],ocr:true});
  m.run('previewSzamlaor');
  assert.equal(m.values[1][8],'2026-12-03'); assert.equal(m.values[1][9],'NYITOTT');
  assert.equal(m.values[1][12].length,64);
  assert.equal(m.gemini.length,1);
  const [path,query,opts]=m.gemini[0]; const sent=JSON.parse(opts.payload);
  assert.equal(path,'/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(query,''); assert.equal(sent.tools,undefined);
  assert.equal(sent.contents[0].parts[0].inlineData.mimeType,'application/pdf');
  assert.equal(Buffer.from(sent.contents[0].parts[0].inlineData.data,'base64').toString(),'%PDF-fake bytes');
});
test('OCR can be turned off; PDF stays in the review queue, not silently skipped',()=>{
  const m=setup({data:[msg('id1',part('%PDF-fake bytes','application/pdf'))],ocr:false});
  m.run('previewSzamlaor');
  assert.equal(m.values[1][9],'ELLENŐRIZENDŐ'); assert.equal(m.gemini.length,0);
});

test('Gmail search candidates are filtered before document processing',()=>{
  const m=setup({data:[
    msg('admin',part(str),[],'Kibocsátói regisztráció törlése'),
    msg('receipt',part(str),[],'Sikeres számlafizetés'),
    msg('failed',part(str),[],'Sikertelen számlafizetés'),
    msg('marketing',part('Olvasd el a friss híreket.'),[],'Heti összefoglaló'),
    msg('real',part('<table><tr><td>Fizetendő összeg:</td><td>6 888 Ft</td></tr><tr><td>Fizetési határidő:</td><td>2026. 12. 15.</td></tr></table>','text/html'),[],'Értesítés'),
  ]});
  assert.equal(m.run('previewSzamlaor').added,1);
  assert.equal(m.values[1][0],'real'); assert.equal(m.values[1][6],6888);
  assert.equal(m.values[1][8],'2026-12-15');
});

test('diagnostic result differentiates Gmail permissions and sheet validation without logging raw errors',()=>{
  let m=setup({failGet:true});
  let r=m.run('previewSzamlaor');
  assert.equal(r.failed,1); assert.equal(r.partial,false);
  assert.equal(r.errors['GMAIL_GET:PERMISSION'],1);
  assert.doesNotMatch(JSON.stringify(r),/leak@example/);
  m=setup({failWrite:true});
  r=m.run('previewSzamlaor');
  assert.equal(r.errors['SHEET_WRITE:SHEET_RULE'],1);
  assert.doesNotMatch(JSON.stringify(r),/leak@example/);
});
test('a later search-page failure keeps already processed row counts',()=>{
  const m=setup();
  let pages=0;
  // Install a two-page search in the same VM; the second provider response fails.
  m.setList(()=>{if(++pages===1) return {messages:[{id:'id1'}],nextPageToken:'next'}; throw Error('429 rate limit');});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,1); assert.equal(r.partial,true);
  assert.equal(r.errors['GMAIL_LIST:QUOTA'],1);
});
test('a failed PDF fetch creates review instead of suppressing the entire message',()=>{
  const p={mimeType:'application/pdf',body:{attachmentId:'fake-id',size:128}};
  const m=setup({data:[msg('id1',p)]});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,1); assert.equal(r.failed,0);
  assert.equal(m.values[1][9],'ELLENŐRIZENDŐ');
  assert.match(m.values[1][10],/PDF-csatolmány nem volt olvasható/);
});

test('Hungarian UTF-8 invoice is read even when the Apps Script Blob bridge fails',()=>{
  const text='Árvíztűrő tükörfúrógép.\n'+str;
  const m=setup({data:[msg('id1',part(text),[],'Új számla')],failBlob:true});
  const v=m.run('previewSzamlaor');
  assert.equal(v.decoder,'gemini-pdf-v1'); assert.equal(v.failed,0); assert.equal(v.added,1);
  assert.equal(m.values[1][8],'2026-12-03');
});
test('declared UTF-16LE preserves the Hungarian amount and due date',()=>{
  const data=Buffer.from('Árvíztűrő tükörfúrógép.\n'+str,'utf16le');
  const body={mimeType:'text/plain',headers:[{name:'Content-Type',value:'text/plain; charset="UTF-16LE"'}],
    body:{data:data.toString('base64url'),size:data.length}};
  const m=setup({data:[msg('utf16',{mimeType:'multipart/mixed',parts:[body]},[],'Számla')]});
  assert.equal(m.run('previewSzamlaor').added,1);
  assert.equal(m.values[1][6],11145);
  assert.equal(m.values[1][8],'2026-12-03');
  assert.equal(m.values[1][9],'NYITOTT');
});
function oversizedBody(mimeType='text/plain') {
  return part('Already paid'+' '.repeat(262144),mimeType);
}
test('unreadable independent text part routes otherwise complete invoice to review',()=>{
  const mime={mimeType:'multipart/mixed',parts:[part(str),oversizedBody()]};
  const m=setup({data:[msg('incomplete',mime)]});
  assert.equal(m.run('previewSzamlaor').added,1);
  assert.equal(m.values[1][9],'ELLENŐRIZENDŐ');
  assert.match(m.values[1][10],/BODY_LIMIT/);
});
test('failed alternatives do not suppress a separate readable invoice warning',()=>{
  const alt={mimeType:'multipart/alternative',parts:[part(str),oversizedBody('text/html')]};
  const mime={mimeType:'multipart/mixed',parts:[alt,part('<p>Already paid</p>','text/html')]};
  const m=setup({data:[msg('paid',mime)]});
  assert.equal(m.run('previewSzamlaor').added,1);
  assert.equal(m.values[1][9],'ELLENŐRIZENDŐ');
  assert.match(m.values[1][10],/ne fizess újra/);
  assert.doesNotMatch(m.values[1][10],/BODY_LIMIT/);
});
test('when all alternatives fail a separate readable invoice is still incomplete',()=>{
  const alt={mimeType:'multipart/alternative',parts:[oversizedBody(),oversizedBody('text/html')]};
  const mime={mimeType:'multipart/mixed',parts:[part(str),alt]};
  const m=setup({data:[msg('all-broken',mime)]});
  assert.equal(m.run('previewSzamlaor').added,1);
  assert.equal(m.values[1][9],'ELLENŐRIZENDŐ');
  assert.match(m.values[1][10],/BODY_LIMIT/);
});
test('text body stored as a Gmail attachment is fetched and decoded',()=>{
  const mime={mimeType:'text/html',body:{attachmentId:'text-part',size:128}};
  const m=setup({data:[msg('id1',mime,[],'Értesítés')],bodyAttachment:{data:Buffer.from('<p>'+str+'</p>').toString('base64')}});
  assert.equal(m.run('previewSzamlaor').added,1);
  assert.equal(m.values[1][6],11145);
});
test('broken optional plain-text part does not hide a valid HTML alternative',()=>{
  const mixed={mimeType:'multipart/alternative',parts:[
    {mimeType:'text/plain',body:{data:'not$base64',size:12},headers:[null,{name:'Content-Type',value:null}]},
    part('<p>'+str+'</p>','text/html'),
  ]};
  const m=setup({data:[msg('id1',mixed)],failBlob:true});
  const r=m.run('previewSzamlaor');
  assert.equal(r.failed,0); assert.equal(r.added,1); assert.equal(m.values[1][9],'NYITOTT');
});
test('unreadable only body is routed safely, and no mail text is logged in the result',()=>{
  const broken={mimeType:'text/plain',body:{data:'secret@example.invalid',size:22}};
  const m=setup({data:[msg('id1',broken),msg('id2',broken,[],'Értesítés')]});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,1); assert.equal(r.failed,1);
  assert.equal(m.values[1][9],'ELLENŐRIZENDŐ');
  assert.equal(r.errors['MIME_BODY:DECODE'],1);
  assert.doesNotMatch(JSON.stringify(r),/secret@example/);
});
test('Apps Script-shaped signed byte-array and boxed string bodies are both read',()=>{
  const text='Árvíztűrő tükörfúrógép.\n'+str;
  const bytes=[...Buffer.from(text)].map(x=>x>127 ? x-256 : x);
  const wrapped=Object.assign({length:bytes.length},bytes);
  const m=setup({data:[
    msg('array',{mimeType:'text/plain',body:{data:wrapped,size:bytes.length}}),
    msg('boxed',{mimeType:'text/plain',body:{data:new String(Buffer.from(str.replace('TSZ-1234','TSZ-1235')).toString('base64url'))}}),
  ],failBlob:true});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,2); assert.equal(r.failed,0);
  assert.equal(m.values[1][8],'2026-12-03'); assert.equal(m.values[2][5],'TSZ-1235');
});
test('separately fetched text supports signed byte-array results',()=>{
  const bytes=[...Buffer.from(str)].map(b=>b>127 ? b-256 : b);
  const m=setup({data:[msg('remote',{mimeType:'text/plain',body:{attachmentId:'text-part',size:bytes.length}},[],'Értesítés')],
    bodyAttachment:{data:bytes},failBlob:true});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,1); assert.equal(r.failed,0); assert.equal(m.values[1][9],'NYITOTT');
});
test('missing Gmail body and usable snippet yields review only, not a due date',()=>{
  const m=setup({data:[{
    ...msg('stub',{mimeType:'text/plain',body:{attachmentId:'missing',size:100}},[],'Értesítés'),
    snippet:str,
  }],bodyAttachment:{}});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,1); assert.equal(r.failed,0);
  assert.equal(m.values[1][9],'ELLENŐRIZENDŐ');
  assert.equal(m.values[1][8],''); assert.equal(m.values[1][6],'');
  assert.match(m.values[1][10],/BODY_MISSING/);
});
test('missing external body without a good snippet remains an explicit failure',()=>{
  const m=setup({data:[msg('empty',{mimeType:'text/plain',body:{attachmentId:'missing',size:100}},[],'Értesítés')],bodyAttachment:{}});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,0); assert.equal(r.errors['BODY_ATTACHMENT:BODY_MISSING'],1);
});
test('usable inline body wins when the external attachment reference is stale',()=>{
  const p=part(str); p.body.attachmentId='stale';
  const m=setup({data:[msg('mixed',p,[],'Értesítés')]});
  assert.equal(m.run('previewSzamlaor').added,1);
  assert.equal(m.values[1][9],'NYITOTT');
});
test('PDF byte arrays retain the PDF signature and the decoded deadline',()=>{
  const bytes=[...Buffer.from('%PDF-synthetic')];
  const m=setup({data:[msg('pdf-array',{mimeType:'application/pdf',body:{data:bytes,size:bytes.length}})]});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,1); assert.equal(r.failed,0);
  assert.equal(m.values[1][8],'2026-12-03'); assert.equal(m.gemini.length,1);
});
test('two actual PDF types are classified by content rather than PDF names; never payable when a receipt is present',()=>{
  const mime={mimeType:'multipart/mixed',parts:[
    {...part('%PDF-invoice','application/pdf'),filename:'purchase-order.pdf'},
    {...part('%PDF-receipt','application/pdf'),filename:'invoice-decoration.pdf'},
  ]};
  const m=setup({data:[msg('p1',mime,[],'Payment documents')],
    pdfText:['Invoice\nInvoice number SAMPLE-701\nAmount Due (EUR) 31.52','Receipt\nInvoice number SAMPLE-701\nAmount paid 31.52 EUR']});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,1);
  assert.equal(m.values[1][5],'SAMPLE-701'); assert.equal(m.values[1][6],31.52);
  assert.equal(m.values[1][9],'ELLENŐRIZENDŐ');
  assert.match(m.values[1][10],/Fizetési nyugta/);
});
test('a PDF receipt or administrative mail is not inserted as an invoice',()=>{
  const m1=setup({data:[msg('r',part('%PDF-receipt','application/pdf'),[],'Invoice documents')],
    pdfText:'Receipt\nInvoice number SAMPLE-701\nAmount paid 31.52 EUR'});
  assert.equal(m1.run('previewSzamlaor').added,0);
  const admin='A fiókodba beérkező gázszámláidat fizetheted ki a portálon. Ezt követően a szolgáltató közvetlenül küld számlát.';
  const m2=setup({data:[msg('a',part(admin),[],'Gázszámla ügyintézés')]});
  assert.equal(m2.run('previewSzamlaor').added,0);
});
test('two different bills in one email do not collapse into one payable record',()=>{
  const mime={mimeType:'multipart/mixed',parts:[part('%PDF-one','application/pdf'),part('%PDF-two','application/pdf')]};
  const m=setup({data:[msg('m',mime)],pdfText:[
    'Invoice\nInvoice number TOY-901\nAmount due 12 EUR','Invoice\nInvoice number TOY-902\nAmount due 96 EUR']});
  const r=m.run('previewSzamlaor');
  assert.equal(r.added,1); assert.equal(m.values[1][9],'ELLENŐRIZENDŐ');
  assert.match(m.values[1][10],/Több számlabizonylat/);
});
test('PDF-only dry-run never sends or writes a spreadsheet row and fixes authenticated host',()=>{
  const m=setup({data:[msg('audit',part('%PDF-fixture','application/pdf'))],
    pdfText:'Invoice\nInvoice number SAMPLE-702\nAmount due 37 EUR'});
  const r=m.run('previewPdfIngestion');
  assert.equal(r.scanned,1);assert.equal(r.failed,0);assert.equal(r.withAmount,1);assert.equal(r.withId,1);
  assert.equal(r.documentKinds.invoice,1);assert.equal(m.values.length,1);assert.equal(m.mail.length,0);
  assert.equal(m.requests.length,1);assert.deepEqual(m.requests[0],['/gmail/v1/users/me/messages/audit','?format=full',false]);
});
test('broker account-opening message is excluded even when attachments mention financial accounts',()=>{
  const m=setup({data:[msg('broker',part('%PDF-policy','application/pdf'),[],'Üdvözöl a CFD-számla')]});
  const r=m.run('previewPdfIngestion');
  assert.equal(r.skipped,1); assert.equal(r.documentKinds.unknown,undefined);
  assert.equal(m.gemini.length,0);
});
test('PDF probe distinguishes OCR did not return text from text not recognized',()=>{
  const m=setup({data:[msg('empty',part('%PDF-blank','application/pdf')),msg('unknown',part('%PDF-unknown','application/pdf'))],
    pdfText:['','Arbitrary unstructured document content']});
  const r=m.run('previewPdfIngestion');
  assert.equal(r.pdfFindings.GEMINI_EMPTY,1);assert.equal(r.pdfFindings.PDF_TEXT_UNCLASSIFIED,1);
  assert.equal(r.failed,0); assert.equal(r.pdfWithId,0); assert.equal(r.pdfWithAmount,0);
});
test('Gemini combines a table label and its value without losing invoice ID or total',()=>{
  const geminiResponse={candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({
    headingLines:['SZÁMLA'],identityLines:['Számla sorszáma: SYNTH-1401'],
    amountLines:['Fizetendő összeg: 8 120 Ft'],paymentLines:[],
  })}]}}]};
  const m=setup({data:[msg('table',part('%PDF-table','application/pdf'))],geminiResponse});
  const r=m.run('previewPdfIngestion');
  assert.equal(r.pdfWithId,1); assert.equal(r.pdfWithAmount,1); assert.equal(r.documentKinds.invoice,1);
});
test('unknown PDF totals never inflate recognized invoice counters',()=>{
  const m=setup({data:[msg('missing',part('%PDF-missing','application/pdf')),msg('other',part('%PDF-other','application/pdf'))],
    pdfText:['Invoice\nInvoice number EXAMPLE-360\nFizetendő összeg:\nMegjegyzés.', 'Aside\nBruttó összeg: 900 Ft']});
  const r=m.run('previewPdfIngestion');
  assert.equal(r.invoiceWithPdfId,1);
  assert.equal(r.invoiceWithPdfAmount,0);
  assert.equal(r.pdfWithAmount,0);
  assert.equal(r.amountLayouts.LABEL_WITHOUT_VALUE,1);
  assert.equal(r.pdfFindings.PDF_AMOUNT_MISSING,1);
});
test('connection check uses Script Properties without Gmail, PDF bytes, emails or sheet writes',()=>{
  const m=setup({geminiModel:'gemini-3.8-flash'});
  const r=m.run('testGeminiConnection');
  assert.equal(r.ok,true); assert.equal(r.model,'gemini-3.8-flash');
  assert.equal(m.calls.length,0); assert.equal(m.requests.length,0); assert.equal(m.mail.length,0); assert.equal(m.values.length,1);
  assert.equal(m.gemini[0][0],'/v1beta/models/gemini-3.8-flash');
  assert.equal(m.gemini[0][2].payload,undefined);
  assert.doesNotMatch(JSON.stringify(r),/synthetic-key/);
});
test('a missing script property blocks PDF preview before any API reads or writes',()=>{
  const m=setup({geminiKey:''});
  const r=m.run('previewPdfIngestion');
  assert.equal(r.errors['GEMINI:KEY_MISSING'],1);
  assert.equal(m.gemini.length,0);assert.equal(m.calls.length,0);assert.equal(m.values.length,1);
});
test('a URL-like model name cannot redirect the configured secret',()=>{
  const m=setup({geminiModel:'../../example.invalid'});
  const r=m.run('testGeminiConnection');
  assert.equal(r.error,'MODEL_INVALID'); assert.equal(m.gemini.length,0);
});
test('Gemini quota errors preserve manual review without returning model response or the key',()=>{
  const m=setup({data:[msg('id1',part('%PDF-invoice','application/pdf'))],geminiStatus:429,geminiResponse:{error:{message:'do not print'} }});
  const r=m.run('previewPdfIngestion');
  assert.equal(r.pdfFindings['GEMINI:QUOTA'],1); assert.equal(r.review,1); assert.equal(r.withAmount,0);
  assert.doesNotMatch(JSON.stringify(r),/synthetic-key|do not print/);
});
test('a partial or malformed model response is never accepted as a PDF amount',()=>{
  for (const [geminiResponse,why] of [
    [{candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{text:'{}'}]}}]},'OUTPUT_LIMIT'],
    [{candidates:[{finishReason:'STOP',content:{parts:[{text:'{"headingLines":[],"identityLines":[],"amountLines":["Amount due: $120 USD"],"paymentLines":[],"unexpected":true}'}]}}]},'INVALID_SCHEMA'],
  ]) {
    const m=setup({data:[msg('id1',part('%PDF-invoice','application/pdf'))],geminiResponse});
    const r=m.run('previewPdfIngestion');
    assert.equal(r.pdfFindings['GEMINI:'+why],1);
    assert.equal(r.withAmount,0);
  }
});

test("Apps Script source does not use logical assignment operators rejected by the editor",()=>{
  for(const filename of ["Core","InvoicePdf","Main"]){
    const source=fs.readFileSync(require.resolve("../src/"+filename+".js"),"utf8");
    assert.doesNotMatch(source,/\|\|=|&&=|\?\?=/u,filename);
  }
});

const recorded=(subject,due,status='NYITOTT',amount=12345,currency='HUF')=>
  ['fixture','', 'Test',subject,'Számla','FX-2026',amount,currency,due,status,'','','',''];

test('HTML email uses status colors and invoice-name links to physical sheet rows after report sorting',()=>{
  const m=setup({data:[]});
  m.values.push(recorded('Ma & <Ki> "A"', '2026-12-02'),
    recorded('Rendezve','2026-12-01','FIZETVE'),
    recorded('Már lejárt','2026-12-01'),
    recorded('Nincs igazolva','','ELLENŐRIZENDŐ',''),
    recorded('Eurós','2026-12-03','NYITOTT',12.5,'EUR'),
    recorded('Nem fizetendő','2026-12-01','NEM_FIZETENDŐ'));
  m.run('dailySzamlaor');
  const {htmlBody,body}=m.mail[0];
  assert.match(htmlBody,/Számlaőr.*2026\. dec\. 2\./s);
  assert.match(htmlBody,/1 lejárt.*1 ma esedékes.*1 hamarosan esedékes.*1 ellenőrizendő/s);
  assert.doesNotMatch(htmlBody,/Amit ma nézz meg|Nyilvántartás megnyitása|Rendezve|Nem fizetendő|<Ki>/);
  assert.match(htmlBody,/#F8DEDA.*range=A4[^>]*>Már lejárt.*#F9EDC7.*range=A2[^>]*>Ma &amp; &lt;Ki&gt; &quot;A&quot;/s);
  assert.match(htmlBody,/#DFEBF1.*range=A5[^>]*>Nincs igazolva.*Az összeg még nem igazolt/s);
  assert.match(htmlBody,/href="https:\/\/docs\.google\.com\/spreadsheets\/d\/test#gid=17&amp;range=A6"/);
  assert.match(htmlBody,/12[\u00a0\u202f ]345[\u00a0\u202f ]Ft/);
  assert.match(htmlBody,/12,50[\u00a0\u202f ]EUR/);
  assert.match(body,/Már lejárt.*#gid=17&range=A4/);
  assert.doesNotMatch(body,/Nyilvántartás:/);
});

test('both email formats preserve the partial-scan warning and 35-item cap',()=>{
  const m=setup({data:[],failList:true});
  for(let i=1;i<=36;i++)m.values.push(recorded('Tétel '+i,'2026-12-02'));
  m.run('dailySzamlaor');
  const {htmlBody,body}=m.mail[0];
  for(const source of [htmlBody,body]) {
    assert.match(source,/A beolvasás nem teljes/);
    assert.match(source,/További tételek: 1/);
    assert.doesNotMatch(source,/Tétel 36/);
  }
  assert.equal((htmlBody.match(/<a href=/g)||[]).length,35);
});

test('existing table gets one top-priority green row rule without rewriting data or other rules',()=>{
  const m=setup({data:[]});
  m.values.push(recorded('Saját adat','2026-12-01','FIZETVE'));
  const before=JSON.stringify(m.values);
  m.run('setupSzamlaor'); m.run('setupSzamlaor'); m.run('dailySzamlaor');
  const [ours,other]=m.getRules();
  assert.equal(m.getRuleWrites(),1);
  assert.equal(m.getRules().length,2);
  assert.equal(other,m.unrelatedRule);
  assert.equal(ours.formula,'=($J2="FIZETVE")+($J2="NEM_FIZETENDŐ")>0');
  assert.equal(ours.color,'#DFEEDD');
  assert.equal(ours.ranges[0].getA1Notation(),'A2:N');
  assert.equal(JSON.stringify(m.values),before);
  assert.equal(m.mail.length,0);
});

test('scheduled run also installs green formatting on an existing table without a separate setup run',()=>{
  const m=setup({data:[]});
  m.run('dailySzamlaor');
  assert.equal(m.getRuleWrites(),1);
  assert.equal(m.mail.length,0);
});

test('a styling failure is diagnosed but does not suppress invoice alerts',()=>{
  const m=setup({data:[],failFormat:true});
  m.values.push(recorded('Továbbra is esedékes','2026-12-02'));
  const r=m.run('dailySzamlaor');
  assert.equal(r.errors['SHEET_FORMAT:PERMISSION'],1);
  assert.match(m.mail[0].htmlBody,/Továbbra is esedékes/);
});
