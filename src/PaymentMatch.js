'use strict';

const DAY_MS = 86400000;
const REFERENCE_TOKEN = /[\p{L}\p{N}\p{M}][\p{L}\p{N}\p{M}\-_/]*/gu;
const text = x => typeof x === 'string' ? x.trim() : '';
const normalized = x => text(x).normalize('NFC').toUpperCase();
const currency = x => /^[A-Z]{3}$/.test(text(x)) ? text(x) : '';
const refTokens = x => (normalized(x).match(REFERENCE_TOKEN) || []).map(s => s.replace(/[-_/]+$/u, ''));

function dateKey(x) {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return NaN;
  const n = Date.parse(x + 'T00:00:00Z');
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === x ? n : NaN;
}

// Compare decimal strings, not binary floating-point or rounded amounts.
function amountKey(value, signed = false) {
  if (!['string', 'number'].includes(typeof value)) return '';
  const raw = String(value).trim();
  if (!(signed ? /^-?\d{1,15}(?:\.\d{1,8})?$/ : /^\d{1,15}(?:\.\d{1,8})?$/).test(raw)) return '';
  const [whole, fraction=''] = raw.replace(/^-/, '').split('.');
  const num = whole.replace(/^0+(?=\d)/, '');
  const dec = fraction.replace(/0+$/, '');
  return num === '0' && !dec ? '' : dec ? num + '.' + dec : num;
}

function invoiceRows(values) {
  const columns = ['Gmail ID','Típus','Számlaszám','Összeg','Pénznem','Státusz'];
  if (!Array.isArray(values) || !Array.isArray(values[0]) ||
      columns.some(c => values[0].indexOf(c) < 0 || values[0].indexOf(c) !== values[0].lastIndexOf(c))) {
    throw new Error('Invalid invoice sheet schema');
  }
  const i = columns.map(c => values[0].indexOf(c));
  return values.slice(1).filter(r => Array.isArray(r) && text(r[i[0]])).map(r => ({
    id: r[i[0]], kind:r[i[1]], invoiceNo:r[i[2]], amount:r[i[3]], currency:r[i[4]], status:r[i[5]]
  }));
}

function previewPayments({invoices, transactions, dateFrom, dateTo}) {
  const from = dateKey(dateFrom), to = dateKey(dateTo);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to-from >= 30*DAY_MS) {
    throw new Error('Invalid date window (1–30 inclusive dates required)');
  }
  if (!Array.isArray(invoices) || !Array.isArray(transactions)) throw new Error('Invalid matching inputs');

  const index = new Map(), idCounts = new Map(), byInvoice = new Map();
  for (const invoice of invoices) {
    if (!invoice || typeof invoice !== 'object') continue;
    const id = text(invoice.id);
    if (!id) continue;
    idCounts.set(id, (idCounts.get(id) || 0)+1);
    // Closed and needs-review invoices are not suggested, but they still compete
    // for the same payment. Discarding them could reassign an already paid debit.
    if (invoice.kind !== 'Számlajelölt') continue;
    const no = normalized(invoice.invoiceNo), amt = amountKey(invoice.amount), cur = currency(invoice.currency);
    if (!no || !amt || !cur || refTokens(no).join('') !== no) continue;
    const key = JSON.stringify([cur,amt,no]);
    const entry = { id, eligible:invoice.status === 'NYITOTT' };
    if (!index.has(key)) index.set(key,[]);
    index.get(key).push(entry);
    if (entry.eligible && !byInvoice.has(id)) byInvoice.set(id,{ good:[], reasons:new Set() });
  }

  const groups = new Map(), unkeyed = [];
  for (const tx of transactions) {
    if (!tx || typeof tx !== 'object') continue;
    const day = dateKey(tx.booking_date), reference = text(tx.entry_reference);
    const validDate = day >= from && day <= to;
    const direction = tx.credit_debit_indicator, booked = tx.status === 'BOOK';
    const amt = amountKey(tx.transaction_amount?.amount,true), cur = currency(tx.transaction_amount?.currency);
    const remits = Array.isArray(tx.remittance_information) ? tx.remittance_information : [];
    const tokens = [...new Set(remits.flatMap(refTokens).concat(normalized(tx.reference_number) || []))].sort();
    const fingerprint = JSON.stringify([text(tx.booking_date),tx.status,direction,amt,cur,tokens]);
    const rows = new Set();
    if (validDate && booked && amt && cur && ['DBIT','CRDT'].includes(direction)) {
      for (const token of tokens) for (const entry of (index.get(JSON.stringify([cur,amt,token])) || [])) rows.add(entry);
    }
    const row = {fingerprint, rows, bookedOn:tx.booking_date, direction};
    if (!reference) unkeyed.push(row);
    else {
      if (!groups.has(reference)) groups.set(reference,new Map());
      groups.get(reference).set(fingerprint,row);
    }
  }

  function flag(matches, reason) {
    for (const item of matches) if (item.eligible) byInvoice.get(item.id).reasons.add(reason);
  }
  const possibleCredits = new Set();
  for (const row of unkeyed) {
    if (row.direction === 'DBIT') flag(row.rows,'BANK_ID_MISSING');
    if (row.direction === 'CRDT') for (const item of row.rows) if (item.eligible) possibleCredits.add(item.id);
  }
  for (const group of groups.values()) {
    if (group.size > 1) {
      for (const row of group.values()) flag(row.rows,'BANK_ID_CONFLICT');
      continue;
    }
    const row = group.values().next().value;
    if (row.direction === 'CRDT') {
      for (const item of row.rows) if (item.eligible) possibleCredits.add(item.id);
      continue;
    }
    if (row.rows.size > 1) { flag(row.rows,'MULTIPLE_INVOICES'); continue; }
    for (const item of row.rows) if (item.eligible) byInvoice.get(item.id).good.push(row.bookedOn);
  }
  const suggestions=[];
  for (const [invoiceId, item] of byInvoice) {
    if (!item.good.length && !item.reasons.size) continue;
    if (idCounts.get(invoiceId) > 1) item.reasons.add('INVOICE_ID_CONFLICT');
    if (item.good.length > 1) item.reasons.add('MULTIPLE_DEBITS');
    if (item.good.length && possibleCredits.has(invoiceId)) item.reasons.add('POSSIBLE_REVERSAL');
    suggestions.push(item.reasons.size ? {invoiceId,result:'REVIEW',reasons:[...item.reasons].sort()} :
      {invoiceId,result:'PAID_CANDIDATE',bookedOn:item.good[0]});
  }
  suggestions.sort((a,b) => a.invoiceId < b.invoiceId ? -1 : a.invoiceId > b.invoiceId ? 1 : 0);
  return {suggestions};
}

module.exports={previewPayments,invoiceRows};
