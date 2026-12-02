const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../src/Core');
const pdf=require('../src/InvoicePdf');
const synthetic=[
  ['közüzemi, ponttal tagolt',
    'Számla\nSzámla sorszáma: 900000001\nFizetendő összeg: 9.345 Ft\nSzámla kelte: 2026.01.08.\nFizetési mód: Egyedi átutalás\nCsoportos beszedési megbízáshoz szükséges azonosító: A123',
    'gas-synthetic.pdf','invoice','900000001',9345,'HUF',false],
  ['közüzemi, csoportos beszedés',
    'Számla sorszáma: 900000002\nFizetendő összeg: 825 Ft\nFizetési mód: Csoportos beszedési megbízás\nNettó számlaérték összesen 700',
    '900000002.pdf','invoice','900000002',825,'HUF',true],
  ['riasztószolgáltató, bruttó összeg és betűs végösszeg',
    'Számla\nSzámla száma: 900000003\nBruttó összeg      8 196,00Ft\nFizetendő összesen: Nyolcezer-százkilencvenhat Ft',
    'INV-900000003.pdf','invoice','900000003',8196,'HUF',false],
  ['közlekedési, háromoszlopos összesítő',
    'Számla\nSzámla száma: 900000004\nSzámlaérték összesen 3.543 957 4.500 HUF',
    '900000004.pdf','invoice','900000004',4500,'HUF',false],
  ['tárhely, örökölt magyar karakterkódolás',
    'Elektronikus számla\nSzámlasorszám: TOY-005\nFizetendõ végösszeg: 4 383 Ft',
    'hosting.pdf','invoice','TOY-005',4383,'HUF',false],
  ['könyvelési sablon, végösszeg a következő sorban',
    'SZÁMLA\nSorszám: DEMO-006\nÖsszesen:   21 000      0       21 000\nAlanyi adómentes: 0\nÖsszesen:\n21 000 Ft',
    'invoice-synthetic.pdf','invoice','DEMO-006',21000,'HUF',false],
  ['díjbekérő, összesítő és hivatkozási szám',
    'Díjbekérő\nHivatkozási szám: 80123-8000\nÖsszesen: 1 800 Ft    500 Ft   2 300 Ft       Fizetendő: 2 300 Ft',
    'proforma-example.pdf','proforma','80123-8000',2300,'HUF',false],
  ['eurós webáruház, téves fájlnév',
    'INVOICE\nInvoice No.: 900000008\nTotal excl. VAT (EUR)   60.00\nAmount to Pay (EUR)    73.55',
    'Purchase-Order-900000008.pdf','invoice','900000008',73.55,'EUR',false],
  ['eurós előfizetés, pénznem a címkében',
    'INVOICE\nInvoice # 900000009\nInvoice Date Jun 10, 2026\nInvoice Amount 42,15 € (EUR)\nAmount Due (EUR) 42,15 €',
    'invoice_900000009.pdf','invoice','900000009',42.15,'EUR',false],
  ['dolláros előfizetés, előtag és ISO pénznem',
    'Invoice\nInvoice number SUB-0099\nDate of issue June 10, 2026\nTotal excluding tax $18.00\nAmount due $22.86 USD',
    'Invoiced.pdf','invoice','SUB-0099',22.86,'USD',false],
  ['nyugta a számlahivatkozással és a nyugta táblázatos számával',
    'Receipt\nInvoice number SUB-0099\nAmount paid $22.86\nPayment method  Date  Amount paid  Receipt number\nCard June 10, 2026 $22.86 9900-9991',
    'receipt.pdf','receipt','9900-9991',22.86,'USD',false],
  ['jóváírás külön dokumentumtípus',
    'Credit Note\nCredit Note SUB-0099-CN-01\nInvoice SUB-0099\nAdjustment total $2.55',
    'credit.pdf','credit','SUB-0099-CN-01',2.55,'USD',false],
];
for (const [label,text,name,kind,documentNo,amount,currency,autoCollect] of synthetic) {
  test(label,()=>{
    const r=pdf.extract(text,name,core);
    assert.deepEqual({kind:r.kind,documentNo:r.documentNo,amount:r.amount,currency:r.currency,autoCollect:r.autoCollect},
      {kind,documentNo,amount,currency,autoCollect});
  });
}
test('a PDF filename by itself does not make an order into an invoice',()=>{
  const r=pdf.extract('Purchase order\nOrder number: ORD-999\nOrder Total: 50 EUR','invoice.pdf',core);
  assert.equal(r.kind,'nonInvoice');
});
test('two different payable totals or currencies require review; none is silently preferred',()=>{
  const d=pdf.extract('Invoice\nInvoice number DOC-559\nAmount due EUR 12.35\nAmount due USD 15.00','bill.pdf',core);
  assert.equal(d.conflict,true);assert.equal(d.amount,null);
});
test('amount extraction does not copy an unspecified currency or nearby net/ tax figure',()=>{
  assert.equal(pdf.extract('Invoice\nInvoice number DOC-559\nTotal excluding tax 999.00\nAmount due 120.45','bill.pdf',core).amount,null);
});
test('email has a useful amount with a qualified amount label',()=>{
  assert.deepEqual(core.currencyAmount('Számla összege: 4321 Ft. Fizetendő összeg (egyenleg): 4 321 Ft.'),[4321,'HUF']);
});
test('PDF amount and mail disagreement never produce a payable row',()=>{
  const d=pdf.extract('Invoice\nInvoice number DOC-559\nAmount due $24.80 USD','bill.pdf',core);
  const x=core.extract({subject:'Invoice',from:'billing@example.invalid',text:'Amount due: 27.00 USD. Due date: 2026-03-19'},'','',d);
  assert.equal(x.amount,'');assert.equal(x.status,'ELLENŐRIZENDŐ');
});
test('OCR split-line labels recover document ID without treating a date as an ID',()=>{
  const d=pdf.extract('Invoice\nInvoice number:\nMOCK-3102\nAmount Due:\n21.50 EUR','mock.pdf',core);
  assert.equal(d.documentNo,'MOCK-3102'); assert.equal(d.amount,21.5);
  const x=pdf.extract('Invoice\nInvoice number:\n2026-03-19\nAmount Due:\n21.50 EUR','mock.pdf',core);
  assert.equal(x.documentNo,'');
});
test('OCR payable label inside a row and currency on its own line',()=>{
  const text='Invoice\nInvoice number SAMPLE-6601\nAccount reference: EXAMPLE       Fizetendo osszeg:\n8\n520\nFt';
  const d=pdf.extract(text,'sample.pdf',core);
  assert.equal(d.amount,8520);assert.equal(d.currency,'HUF');
});
test('OCR fallback never uses an identifier with inferred currency as an amount',()=>{
  const t='Invoice\nInvoice number SAMPLE-6602\nOther field: ZJ     Fizetendő összeg: 45600056 ügyfélazonosító\nNettó számlaérték 9 200 Ft';
  const d=pdf.extract(t,'sample.pdf',core);
  assert.equal(d.amount,null);
});
test('bounded layout diagnostics include no raw document data',()=>{
  const t='Invoice\nInvoice number REF-7711\nFizetendő összeg:\nAccount number:\n1234556\nHUF';
  assert.equal(pdf.amountLayout(t),'CURRENCY_IN_NEARBY_LINES');
  assert.equal(pdf.extract(t,'safe.pdf',core).amount,null);
  assert.equal(pdf.amountLayout('Invoice\nID 123467'), 'NO_TOTAL_LABEL');
});
