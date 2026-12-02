const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/Core.js');
const e = (text,subject='Decemberi számla') => ({text,subject,from:'Minta szolgáltató <billing@example.test>'});
const invoice = 'Számlaszám: SZ-12345\nFizetési határidő: 2026. 12. 03.\nFizetendő összeg: 12 490 Ft';
test('Hungarian utility invoice: labeled date and amount', () => {
  const x = S.extract(e(invoice));
  assert.equal(x.status,'NYITOTT'); assert.equal(x.due,'2026-12-03');
  assert.equal(x.amount,12490); assert.equal(x.currency,'HUF');
  assert.equal(x.businessKey,'billing@example.test|Számlajelölt|SZ-12345');
});
test('date validation, ISO, Hungarian month and European ordering', () => {
  assert.equal(S.parseDate('2026. 02. 29.'),'');
  assert.equal(S.parseDate('29/02/2028'),'2028-02-29');
  assert.equal(S.parseDate('2026-12-03'),'2026-12-03');
  assert.deepEqual(S.deadlineCandidates('Esedékes: 2026. december 3.'),['2026-12-03']);
});
test('ignores issue date and forwarded context for deadline', () => {
  const x = S.extract(e('Kiállítás dátuma: 2026-12-01\nFizetendő: 5000 Ft\n> Fizetési határidő: 2026-11-05'));
  assert.equal(x.status,'ELLENŐRIZENDŐ'); assert.equal(x.due,'');
});
test('conflicting deadlines across the message and PDF cannot auto-resolve', () => {
  const x = S.extract(e(invoice),'Due date: 2026-12-10');
  assert.equal(x.status,'ELLENŐRIZENDŐ'); assert.equal(x.due,'');
});
test('PDF-only data can yield a reminder', () => {
  const x = S.extract(e(''),invoice);
  assert.equal(x.status,'NYITOTT'); assert.equal(x.due,'2026-12-03');
});
test('OCR failure and link-only go to review', () => {
  assert.equal(S.extract(e(invoice),'','A PDF beolvasása sikertelen.').status,'ELLENŐRIZENDŐ');
  assert.equal(S.extract(e('A számla a portálon érhető el.')).status,'ELLENŐRIZENDŐ');
});
test('decimal amount and multiple distinct totals', () => {
  assert.deepEqual(S.currencyAmount('Amount due: 12.50 EUR'),[12.5,'EUR']);
  assert.deepEqual(S.currencyAmount('Amount due: 12.50 EUR\nAmount due: 14.00 EUR'),['','']);
  assert.deepEqual(S.currencyAmount('Fizetendő: 15.650,50 Ft'),[15650.5,'HUF']);
});
test('correction and zero amount demand review', () => {
  assert.equal(S.extract(e(invoice,'Stornó számla')).status,'ELLENŐRIZENDŐ');
  assert.equal(S.extract(e(invoice.replace('12 490','0'))).status,'ELLENŐRIZENDŐ');
});
test('autopay and claimed settlement never mark as paid', () => {
  assert.match(S.extract(e(invoice+'\nCsoportos beszedés.')).reason,/automatikus terhelés/);
  assert.equal(S.extract(e(invoice+'\nPayment received')).status,'ELLENŐRIZENDŐ');
});
test('pro forma stays a separate document type', () => {
  const x=S.extract(e(invoice,'Decemberi díjbekérő'));
  assert.equal(x.kind,'Díjbekérő'); assert.match(x.businessKey,/\|Díjbekérő\|/);
});
test('reminder timing and manual settlement', () => {
  const r={due:'2026-12-03',status:'NYITOTT'};
  assert.equal(S.reminder(r,'2026-11-29',3),'');
  assert.equal(S.reminder(r,'2026-11-30',3),'HAMAROSAN');
  assert.equal(S.reminder(r,'2026-12-03',3),'MA');
  assert.equal(S.reminder(r,'2026-12-04',3),'LEJÁRT');
  assert.equal(S.reminder({...r,status:'FIZETVE'},'2026-12-04',3),'');
  assert.equal(S.reminder({...r,status:'NEM_FIZETENDŐ'},'2026-12-04',3),'');
  assert.equal(S.reminder({...r,status:'ELLENŐRIZENDŐ'},'2026-12-04',3),'ELLENŐRIZENDŐ');
});
test('quoted spreadsheet formula is displayed instead of executed', () => {
  assert.equal(S.sheetText(' \t=HYPERLINK("https://example.test")'),"'=HYPERLINK(\"https://example.test\")");
  assert.equal(S.sheetText('Normál számlatárgy'),'Normál számlatárgy');
});
test('common direct notice and PDF filename work without labels',()=>{
  assert.equal(S.candidate(e('', 'Új e-számlája érkezett')),true);
  assert.equal(S.candidate(e('', 'Üzenet'),['invoice-2026.pdf']),true);
  assert.equal(S.candidate(e('Fizetési határidő: 2026. 12. 03.', 'Értesítés')),true);
  assert.equal(S.candidate(e('', 'Bankszámlakivonat')),false);
});
test('issuer migration and payment receipts cannot become new bills',()=>{
  for (const subject of ['Számlakibocsátói regisztráció törlése','Sikeres bankkártyás fizetés','Sikertelen online fizetés','Payment confirmation']) {
    assert.equal(S.candidate(e(invoice,subject)),false);
  }
});
