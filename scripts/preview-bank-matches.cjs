'use strict';
const {previewPayments,invoiceRows} = require('../src/PaymentMatch.js');

async function main() {
  const chunks=[];
  let bytes=0;
  for await (const chunk of process.stdin) {
    bytes+=chunk.length;
    if (bytes>8*1024*1024) throw new Error('Input too large');
    chunks.push(chunk);
  }
  const {invoiceValues,transactions,dateFrom,dateTo}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const result=previewPayments({invoices:invoiceRows(invoiceValues),transactions,dateFrom,dateTo});
  process.stdout.write(JSON.stringify(result)+'\n');
}
main().catch(()=>{
  // Errors can include raw JSON fragments; do not dump them.
  process.stderr.write('Banki előnézet: érvénytelen vagy túl nagy bemenet.\n');
  process.exitCode=1;
});
