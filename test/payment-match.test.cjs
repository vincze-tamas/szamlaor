const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { previewPayments, invoiceRows } = require('../src/PaymentMatch.js');

const window = { dateFrom: '2026-11-18', dateTo: '2026-12-17' };
const bill = { id: 'mail-a', invoiceNo: 'AB-1234', kind: 'Számlajelölt', amount: 12500, currency: 'HUF', status: 'NYITOTT' };
const tx = { entry_reference: 'bank-a', booking_date: '2026-12-02', status: 'BOOK',
  credit_debit_indicator: 'DBIT', transaction_amount: { amount: '12500.00', currency: 'HUF' },
  remittance_information: ['Utánfizetés AB-1234 (teszt)'], balance_after_transaction: { amount: '999999' } };
const run = (invoices, transactions) => previewPayments({ invoices, transactions, ...window });
const candidate = { invoiceId: 'mail-a', result: 'PAID_CANDIDATE', bookedOn: '2026-12-02' };

test('only clear booked debits produce a read-only candidate; duplicate pulls are deterministic and leak no raw fields', () => {
  const inputs = [tx, {...tx}];
  const before = JSON.stringify(inputs);
  assert.deepEqual(run([bill], inputs).suggestions, [candidate]);
  assert.deepEqual(run([bill], inputs), run([bill], [...inputs].reverse()));
  assert.equal(JSON.stringify(inputs), before);
  assert.doesNotMatch(JSON.stringify(run([bill], inputs)), /bank-a|Utánfizetés|999999|12500/);
});
test('rejects amount-only, substring, credit, pending, missing date, wrong currency/amount and internal bank reference as evidence', () => {
  for (const bad of [
    {...tx, remittance_information: []}, {...tx, remittance_information: ['AB-12345']},
    {...tx, remittance_information: ['ID-AB-1234-2']},
    {...tx, remittance_information: [], entry_reference: 'AB-1234'},
    {...tx, credit_debit_indicator: 'CRDT'}, {...tx, status: 'PDNG'},
    {...tx, booking_date: '2026-12-00'}, {...tx, booking_date: '2026-11-17'},
    {...tx, transaction_amount: { amount: '12500', currency: 'EUR' }},
    {...tx, transaction_amount: { amount: '12500.01', currency: 'HUF' }},
  ]) assert.deepEqual(run([bill], [bad]).suggestions, []);
});
test('accepts a complete structured creditor reference or signed debit without using floats', () => {
  assert.deepEqual(run([bill], [{...tx, remittance_information: [], reference_number: 'AB-1234',
    transaction_amount: { amount: '-12500.00', currency: 'HUF' }}]).suggestions, [candidate]);
  const e = {...bill, currency:'EUR', amount:0.29};
  assert.equal(run([e], [{...tx, transaction_amount: { amount:'0.29',currency:'EUR' }}]).suggestions.length,1);
});
test('no uncertain, credit, proforma, nonpositive, invalid-format or manually settled invoice changes', () => {
  for (const b of [{...bill,status:'ELLENŐRIZENDŐ'},{...bill,status:'FIZETVE'},
    {...bill,status:'NEM_FIZETENDŐ'},{...bill,kind:'Díjbekérő'},{...bill,kind:'Korrekció'},
    {...bill,amount:-12500},{...bill,amount:'1,25e4'}]) assert.deepEqual(run([b],[tx]).suggestions,[]);
});
test('rejects competing transfers, a transfer claimed by two invoices, and conflicting duplicate rows', () => {
  for (const [b,t] of [
    [[bill],[tx,{...tx,entry_reference:'bank-b'}]],
    [[bill,{...bill,id:'mail-b'}],[tx]],
    [[bill],[tx,{...tx,transaction_amount:{amount:'12501',currency:'HUF'}}]],
    [[bill],[{...tx,entry_reference:''}]],
    [[bill],[tx,{...tx,entry_reference:''}]],
    [[bill],[tx,{...tx,credit_debit_indicator:'CRDT'}]],
  ]) assert.equal(run(b,t).suggestions[0]?.result,'REVIEW');
  assert.equal(run([bill,{...bill,id:'closed',status:'FIZETVE'}],[tx]).suggestions[0].result,'REVIEW');
});
test('a possible reversal with no bank identifier blocks an otherwise clear candidate', () => {
  const credit = {...tx,entry_reference:'',credit_debit_indicator:'CRDT'};
  assert.deepEqual(run([bill],[tx,credit]).suggestions,[{
    invoiceId:'mail-a',result:'REVIEW',reasons:['POSSIBLE_REVERSAL']
  }]);
});
test('requires a valid inclusive window of at most 30 dates', () => {
  assert.throws(()=>previewPayments({invoices:[bill],transactions:[tx],dateFrom:'2026-11-17',dateTo:window.dateTo}), /window/i);
  assert.throws(()=>previewPayments({invoices:[bill],transactions:[tx],dateFrom:window.dateTo,dateTo:'2026-12-32'}), /window/i);
});
test('CLI reads the current Számlák sheet schema and does not mutate any state', () => {
  const headers=['Gmail ID','Rögzítve','Feladó','Tárgy','Típus','Számlaszám','Összeg','Pénznem','Határidő','Státusz','Ellenőrzési megjegyzés','Forráslevél','PDF lenyomat','Bizonylatkulcs'];
  const values=[headers,['mail-a','','demo@invalid','TESZT',bill.kind,bill.invoiceNo,bill.amount,bill.currency,'2026-12-09',bill.status,'','','','']];
  assert.deepEqual(invoiceRows(values),[bill]);
  const out=spawnSync(process.execPath,['scripts/preview-bank-matches.cjs'],{input:JSON.stringify({invoiceValues:values,transactions:[tx,tx],...window}),encoding:'utf8'});
  assert.equal(out.status,0,out.stderr);
  assert.deepEqual(JSON.parse(out.stdout).suggestions,[candidate]);
  assert.throws(()=>invoiceRows([headers.slice(0,4)]),/schema/i);
});
