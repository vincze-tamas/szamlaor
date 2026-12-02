const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const core=fs.readFileSync(require.resolve('../src/Core.js'),'utf8');
const app=fs.readFileSync(require.resolve('../src/Main.js'),'utf8');
const HEADER=['Gmail ID','Rögzítve','Feladó','Tárgy','Típus','Számlaszám','Összeg','Pénznem','Határidő','Státusz','Ellenőrzési megjegyzés','Forráslevél','PDF lenyomat','Bizonylatkulcs'];
const str='Fizetési határidő: 2026. 12. 03.\nFizetendő: 11 145 Ft\nSzámlaszám: TSZ-1234';
const part=(s,mimeType='text/plain')=>({mimeType,body:{data:Buffer.from(s).toString('base64url'),size:Buffer.byteLength(s)}});
const msg=(id,payload=part(str),labelIds=[],subject='Számla')=>({id,threadId:'thread-'+id,labelIds,payload:{...payload,headers:[{name:'Subject',value:subject},{name:'From',value:'Teszt <billing@example.test>'}]}});
function setup({data=[msg('id1')], ocr=true, failList=false, failGet=false}={}) {
  const values=[HEADER], mail=[], deleted=[], calls=[];
  const props=new Map([['SZO_SHEET','sheet'],['SZO_OWNER','owner@example.test'],['SZO_OCR',String(ocr)]]);
  const prop={getProperty:k=>props.get(k),setProperty:(k,v)=>props.set(k,v),getProperties:()=>Object.fromEntries(props),deleteProperty:k=>props.delete(k)};
  const tab={getLastRow:()=>values.length,appendRow:r=>values.push(r),
    getRange:(row)=>({getDisplayValues:()=>[HEADER],getValues:()=>values.slice(row-1)})};
  const book={getSheetByName:()=>tab,getUrl:()=> 'https://docs.google.com/spreadsheets/d/test'};
  const context=vm.createContext({
    console:{log(){}}, Gmail:{Users:{getProfile:()=>({emailAddress:'owner@example.test'}),
      Labels:{list:()=>({labels:[{name:'Szamlaor-Pilot',id:'L'}]})},
      Messages:{list:(who,opt)=>{calls.push(opt);if(failList)throw Error('offline');return {messages:data.map(d=>({id:d.id}))}},
        get:(_who,id)=>{if(failGet)throw Error('offline'); return data.find(d=>d.id===id);}}}},
    Drive:{Files:{create:(metadata,blob)=>{assert.equal(blob.type,'application/pdf');return {id:'temporary'};},remove:id=>deleted.push(id)}},
    Docs:{Documents:{get:()=>({body:{content:[{paragraph:{elements:[{textRun:{content:str}}]}}]}})}},
    PropertiesService:{getUserProperties:()=>prop},
    SpreadsheetApp:{openById:()=>book,flush(){}},
    LockService:{getUserLock:()=>({tryLock:()=>true,releaseLock(){}})},
    MailApp:{sendEmail:args=>mail.push(args)},
    Utilities:{formatDate:()=> '2026-12-02',base64DecodeWebSafe:s=>[...Buffer.from(s,'base64url')],
      newBlob:(b,type)=>({type,getDataAsString:()=>Buffer.from(b).toString('utf8')}),
      DigestAlgorithm:{SHA_256:'SHA_256'},
      computeDigest:(_a,b)=>[...crypto.createHash('sha256').update(Buffer.from(b)).digest()]},
  });
  vm.runInContext(core+'\n'+app,context);
  return {values, mail, deleted, calls, run:name=>vm.runInContext(name+'()',context)};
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
    msg('receipt',part(str),[],'Sikeres bankkártyás fizetés'),
    msg('failed',part(str),[],'Sikertelen online fizetés'),
    msg('marketing',part('Olvasd el a friss híreket.'),[],'Heti összefoglaló'),
    msg('real',part('<table><tr><td>Fizetendő összeg:</td><td>6 888 Ft</td></tr><tr><td>Fizetési határidő:</td><td>2026. 12. 15.</td></tr></table>','text/html'),[],'Értesítés'),
  ]});
  assert.equal(m.run('previewSzamlaor').added,1);
  assert.equal(m.values[1][0],'real'); assert.equal(m.values[1][6],6888);
  assert.equal(m.values[1][8],'2026-12-15');
});
