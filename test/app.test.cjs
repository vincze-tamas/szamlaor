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
function setup({data=[msg('id1')], ocr=true, failList=false, failGet=false, failWrite=false, failBlob=false, bodyAttachment=null, pdfText=str, pdfDoc=null}={}) {
  const values=[HEADER], mail=[], deleted=[], calls=[],requests=[];
  const props=new Map([['SZO_SHEET','sheet'],['SZO_OWNER','owner@example.test'],['SZO_OCR',String(ocr)]]);
  const prop={getProperty:k=>props.get(k),setProperty:(k,v)=>props.set(k,v),getProperties:()=>Object.fromEntries(props),deleteProperty:k=>props.delete(k)};
  const tab={getLastRow:()=>values.length,appendRow:r=>{if(failWrite) throw Error('Data validation: leak@example.invalid'); values.push(r);},
    getRange:(row)=>({getDisplayValues:()=>[HEADER],getValues:()=>values.slice(row-1)})};
  const book={getSheetByName:()=>tab,getUrl:()=> 'https://docs.google.com/spreadsheets/d/test'};
  const context=vm.createContext({
    console:{log(){}}, Gmail:{Users:{getProfile:()=>({emailAddress:'owner@example.test'}),
      Labels:{list:()=>({labels:[{name:'Szamlaor-Pilot',id:'L'}]})},
      Messages:{Attachments:{get:()=>{if(!bodyAttachment) throw Error('404 attachment unavailable'); return bodyAttachment;}},list:(who,opt)=>{calls.push(opt);if(failList)throw Error('offline');return {messages:data.map(d=>({id:d.id}))}},
        get:(_who,id)=>{if(failGet)throw Error('403 Permission denied: leak@example.invalid'); return data.find(d=>d.id===id);}}}},
    ScriptApp:{getOAuthToken:()=> 'synthetic-token'},
    UrlFetchApp:{fetch:(u,opts)=>{
      const url=new URL(u); requests.push([url.pathname,url.search,opts.followRedirects]);
      assert.equal(url.origin,'https://gmail.googleapis.com');
      assert.equal(opts.headers.Authorization,'Bearer synthetic-token');
      const path=url.pathname.split('/').filter(Boolean);
      if(path.includes('attachments')) {
        const val=Array.isArray(bodyAttachment) ? bodyAttachment.shift() : bodyAttachment;
        return {getResponseCode:()=>val ? 200 : 404,getContentText:()=>JSON.stringify(val)};
      }
      return {getResponseCode:()=>failGet ? 403 : 200,getContentText:()=>JSON.stringify(data.find(d=>d.id===path.at(-1)))};
    }},
    Drive:{Files:{create:(metadata,blob)=>{assert.equal(blob.type,'application/pdf');return {id:'temporary'};},remove:id=>deleted.push(id)}},
    Docs:{Documents:{get:()=>pdfDoc || ({body:{content:[{paragraph:{elements:[{textRun:{content:Array.isArray(pdfText) ? pdfText.shift() : pdfText}}]}}]}})}},
    PropertiesService:{getUserProperties:()=>prop},
    SpreadsheetApp:{openById:()=>book,flush(){}},
    LockService:{getUserLock:()=>({tryLock:()=>true,releaseLock(){}})},
    MailApp:{sendEmail:args=>mail.push(args)},
    Utilities:{formatDate:()=> '2026-12-02',base64DecodeWebSafe:s=>[...Buffer.from(s,'base64url')],
      newBlob:(b,type)=>{if(failBlob) throw Error('Service bridge error'); return {type,getDataAsString:()=>Buffer.from(b).toString('utf8')};},
      DigestAlgorithm:{SHA_256:'SHA_256'},
      computeDigest:(_a,b)=>[...crypto.createHash('sha256').update(Buffer.from(b)).digest()]},
  });
  vm.runInContext(core+'\n'+pdf+'\n'+app,context);
  return {values, mail, deleted, calls, requests, setList:fn=>{context.Gmail.Users.Messages.list=fn;}, run:name=>vm.runInContext(name+'()',context)};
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
test('PDF OCR reads app-created temporary document, deletes it, hashes source and confirms deadline',()=>{
  const m=setup({data:[msg('id1',part('%PDF-fake bytes','application/pdf'))],ocr:true});
  m.run('previewSzamlaor');
  assert.equal(m.values[1][8],'2026-12-03'); assert.equal(m.values[1][9],'NYITOTT');
  assert.equal(m.values[1][12].length,64); assert.deepEqual(m.deleted,['temporary']);
});
test('OCR can be turned off; PDF stays in the review queue, not silently skipped',()=>{
  const m=setup({data:[msg('id1',part('%PDF-fake bytes','application/pdf'))],ocr:false});
  m.run('previewSzamlaor');
  assert.equal(m.values[1][9],'ELLENŐRIZENDŐ'); assert.equal(m.deleted.length,0);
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
  assert.equal(v.decoder,'pdf-v3'); assert.equal(v.failed,0); assert.equal(v.added,1);
  assert.equal(m.values[1][8],'2026-12-03');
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
  assert.equal(m.values[1][8],'2026-12-03'); assert.deepEqual(m.deleted,['temporary']);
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
  assert.equal(m.deleted.length,0);
});
test('PDF probe distinguishes OCR did not return text from text not recognized',()=>{
  const m=setup({data:[msg('empty',part('%PDF-blank','application/pdf')),msg('unknown',part('%PDF-unknown','application/pdf'))],
    pdfText:['','Arbitrary unstructured document content']});
  const r=m.run('previewPdfIngestion');
  assert.equal(r.pdfFindings.OCR_EMPTY,1);assert.equal(r.pdfFindings.PDF_TEXT_UNCLASSIFIED,1);
  assert.equal(r.failed,0); assert.equal(r.pdfWithId,0); assert.equal(r.pdfWithAmount,0);
});
test('Google Docs OCR table preserves a label and its value in nearby cells',()=>{
  const paragraph=text=>({paragraph:{elements:[{textRun:{content:text+'\n'}}]}});
  const c=x=>({content:[paragraph(x)]});
  const pdfDoc={body:{content:[paragraph('SZÁMLA'),{table:{tableRows:[
    {tableCells:[c('Számla sorszáma:'),c('SYNTH-1401')]},
    {tableCells:[c('Fizetendő összeg:'),c('8 120 Ft')]},
  ]}}]}};
  const m=setup({data:[msg('table',part('%PDF-table','application/pdf'))],pdfDoc});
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
