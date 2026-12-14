// ═══════ 3 PIN REALTY — FINANCE INVOICE ═══════
//
// The printable half of the invoice event. finance-events.js decides WHAT is invoiced (and
// leaves an `invoice` object on the transaction); this module turns that object into a
// one-page A4 GST tax invoice the client can be sent.
//
// Two layers on purpose:
//   invoiceModel()     pure — no jsPDF, no DOM, no Firestore. Runs under `node --test`
//                      beside the finance-core tests, so the numbers on the paper can be
//                      asserted without ever rendering a PDF.
//   renderInvoicePdf() the only part that needs a browser, because it needs jsPDF.
//
// Nothing here reads or writes Firestore: the caller passes in the documents it already
// holds in finance-core's in-memory state, and getState() is only a fallback for the bits
// it did not pass.

import {
  fmtInr, num, words, esc, splitGst, getState, pname, dname, today, issueNumber,
} from './finance-core.js';

// ═══════ jsPDF LOADER ═══════
//
// jsPDF is ~350 KB and only ever needed the moment someone actually prints an invoice —
// which most sessions never do. So it is not in the repo and not in index.html: it is
// fetched from the CDN on first use and then memoised for the life of the page.

const JSPDF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';

let jsPdfPromise = null;

async function loadJsPdf() {
  // Guarded rather than referenced at module top level: this file gets syntax-checked and
  // imported under Node, where `window` does not exist.
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('PDF generation needs a browser — jsPDF cannot load here.');
  }

  // Already on the page (a previous call, or another module that loaded the same script).
  // Checking this first also stops us waiting forever on a 'load' event that already fired.
  if (window.jspdf && window.jspdf.jsPDF) return window.jspdf.jsPDF;

  if (!jsPdfPromise) {
    jsPdfPromise = new Promise((resolve, reject) => {
      // Reuse the tag if one is already in flight, so a double click on "Print" injects once.
      const existing = document.querySelector('script[data-jspdf]');
      const tag = existing || document.createElement('script');

      tag.addEventListener('load', () => {
        if (window.jspdf && window.jspdf.jsPDF) resolve(window.jspdf.jsPDF);
        else reject(new Error('jsPDF loaded but did not register window.jspdf — CDN file may have changed.'));
      });
      tag.addEventListener('error', () => {
        reject(new Error('Could not load jsPDF from ' + JSPDF_URL + ' — check the internet connection and try again.'));
      });

      if (!existing) {
        tag.dataset.jspdf = '1';
        tag.async = true;
        tag.src = JSPDF_URL;
        document.head.appendChild(tag);
      }
    });
    // Drop the memo on failure so the next attempt (back online) can retry instead of
    // replaying the same rejection forever.
    jsPdfPromise.catch(() => { jsPdfPromise = null; });
  }
  return jsPdfPromise;
}

// ═══════ NUMBER + DATE FORMATTING FOR PRINT ═══════

// Deliberately NOT fmt(). fmt() prefixes '₹' (U+20B9), and jsPDF's built-in Helvetica is a
// Latin-1 font with no rupee glyph — it silently prints garbage (usually a stray accent).
// Embedding a Unicode font would add ~400 KB to the CDN payload for one character, so the
// PDF says "Rs." / "INR" instead. Indian digit grouping like fmt(); paise only when there are
// any — "40,000", as the hand-made invoice wrote it.
function amount(n) {
  const v = num(n);
  const [whole, paise] = Math.abs(v).toFixed(2).split('.');
  const grouped = whole.length > 3
    ? whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + whole.slice(-3)
    : whole;
  return (v < 0 ? '-' : '') + grouped + (paise === '00' ? '' : '.' + paise);
}

// Model dates stay ISO ('YYYY-MM-DD') like every other date in the finance module — the
// conversion to the dd-mm-yyyy an Indian invoice is expected to show happens at print time.
const dmy = iso => {
  const [y, m, d] = String(iso || '').split('-');
  return d ? `${d}-${m}-${y}` : String(iso || '');
};

// ═══════ INVOICE NUMBER ═══════

// The number the next invoice will actually get — the counter's, stepped past any number a
// document already holds — without touching the counter. A missing counter means the first
// invoice, not #000.
export function nextInvoiceNumber(settings = {}, invoices = getState().invoices, date = today()) {
  return issueNumber(settings, 'invoice', invoices, date).no;
}

// ═══════ MODEL ═══════
//
// Everything the paper needs, resolved once, as plain data. Keeping this separate from the
// drawing means a layout change can never quietly change a figure.

export function invoiceModel({ invoice, party, deal, settings } = {}) {
  const inv = invoice || {};
  const st = settings || getState().settings || {};
  const p = party || null;
  const d = deal || null;

  const company = {
    name: st.companyName || '3 PIN Realty',
    address: st.address || '',
    gstin: st.gstin || '',
    pan: st.pan || '',
    phone: st.phone || '',
    email: st.email || '',
    state: st.state || 'Tamil Nadu',
  };

  // A saved invoice keeps the number it was issued with; an unsaved preview shows the one
  // it would get. Never renumber a stored invoice — that is the whole point of the counter.
  const date = inv.date || today();
  const invoiceNo = inv.no || inv.invoiceNo || nextInvoiceNumber(st, undefined, date);

  // An invoice raised on the Invoices tab carries the billing details it was issued with, so
  // editing the client later never rewrites an invoice already sent. Older invoices read the
  // client record as it is now.
  const bt = inv.billTo || {};
  const billTo = {
    name: bt.name || p?.name || pname(inv.partyId),
    phone: bt.phone ?? p?.phone ?? '',
    email: bt.email ?? p?.email ?? '',
    gstin: bt.gstin ?? p?.gstin ?? '',
    address: bt.address ?? p?.address ?? '',
    state: bt.state ?? p?.state ?? '',
  };

  // For brokerage the place of supply is where the PROPERTY is (IGST Act s.12(3)), not the
  // client's address. It is stored on the invoice when it is raised; older records fall back
  // to the deal, then to the company's own state.
  const placeOfSupply = inv.placeOfSupply || d?.propertyState || company.state;

  const dealInfo = {
    nickname: d?.nickname || (inv.dealId ? dname(inv.dealId) : ''),
    propertyCode: d?.propertyCode || '',
    propertyName: d?.propertyName || '',
  };

  const taxable = num(inv.base ?? inv.taxable);
  const rate = num(inv.gstRate ?? st.gstRate ?? 18);
  const sac = inv.sac || st.sacCode || '997221';

  const item = {
    desc: inv.desc || 'Brokerage / consultancy services',
    sac,
    taxable,
  };
  // Numbered lines. An invoice raised by a deal has one, made from its description; one raised
  // on the Invoices tab prints the SAC each line was given, and none where it was left blank.
  const items = (inv.items?.length ? inv.items : [{ desc: item.desc, sac, amt: taxable }])
    .map((x, i) => ({ n: i + 1, desc: x.desc || '', sac: inv.items?.length ? (x.sac || '') : (x.sac || sac), amt: num(x.amt) }));

  // Prefer the split that was stored with the transaction: it is what was actually posted
  // to 2200 GST payable, and re-deriving it from today's settings could disagree with the
  // ledger if the client's state or the rate was edited after the fact.
  const stored = inv.cgst != null || inv.sgst != null || inv.igst != null;
  const split = stored
    ? { cgst: num(inv.cgst), sgst: num(inv.sgst), igst: num(inv.igst) }
    : splitGst(taxable, rate, placeOfSupply, company.state);

  const taxTotal = num(split.cgst) + num(split.sgst) + num(split.igst);
  const tax = {
    rate,
    cgst: num(split.cgst), sgst: num(split.sgst), igst: num(split.igst),
    // Half rates for the CGST/SGST pair, full rate on IGST — printed next to each amount.
    halfRate: rate / 2,
    total: taxTotal,
  };

  const total = num(inv.total) || taxable + taxTotal;
  const bd = st.bankDetails || {};
  const bank = {
    bankName: bd.bankName || '',
    accountName: bd.accountName || company.name,
    accountNo: bd.accountNo || '',
    ifsc: bd.ifsc || '',
    branch: bd.branch || '',
    // Printed in the bank box; 3 PIN's account is a current account.
    accountType: bd.accountType || 'Current',
    // Cheques and DDs are written to this name; usually the account name.
    favour: st.chequeFavour || bd.accountName || company.name,
  };
  // A transparent PNG, uploaded or drawn on the Profile tab. Without one the line is left blank
  // to be signed by hand.
  const signature = /^data:image\/(png|jpeg);base64,/.test(String(st.signature || '')) ? st.signature : '';

  // Fields a GST invoice is not legally valid without, plus the account number the client
  // needs to pay us. Human-readable and HTML-safe because the UI drops these into a warning
  // banner the same way finance-events.js renders its `effects` strings.
  const missing = [];
  if (!company.gstin) missing.push('Company GSTIN');
  if (!company.address) missing.push('Company address');
  if (!item.sac) missing.push('SAC code');
  if (!bank.accountNo) {
    missing.push(bank.bankName ? `Bank account number (${esc(bank.bankName)})` : 'Bank account number');
  }

  return {
    company,
    placeOfSupply,
    // A document with no tax on it is not a tax invoice. A registered person supplying
    // something exempt or outside GST issues a BILL OF SUPPLY (s.31(3)(c)); someone not
    // registered at all issues neither, just an invoice. This used to say TAX INVOICE on
    // everything, which was harmless while every invoice carried GST and wrong the moment one
    // did not — a withdrawal fee is usually compensation rather than a supply, so it carries
    // no tax and would otherwise print a tax invoice showing no tax.
    docType: inv.kind === 'creditnote' ? 'CREDIT NOTE'
      : taxTotal > 0.005 ? 'TAX INVOICE'
        : company.gstin ? 'BILL OF SUPPLY' : 'INVOICE',
    against: inv.against || '', invoiceNo, date, dueDate: inv.kind === 'creditnote' ? '' : (inv.dueDate || ''),
    billTo, deal: dealInfo, item, items, tax, total,
    totalWords: words(total),
    notes: inv.notes || '',
    bank, signature, missing,
  };
}

// ═══════ PDF LAYOUT ═══════
//
// "Soft" — picked by the owner on 6 Dec 2026 from ten designs reviewed by a designer, a GST
// accountant and a phone/print check. Top to bottom: a light peach band with the logo and the
// document title; the facts in four small boxes (number, date, place of supply, reverse
// charge); "From" and "Billed to" side by side in grey cards; the lines under an orange rule;
// tax rows and the total in a box; the amount in words; then a bordered bank box (left) and
// the signatory space (right); the contact line at the foot.
//
// Rules the reviewers asked for, kept here on purpose:
//   · orange is only for lines and shapes — orange TEXT is the darker OTEXT, which still reads
//     on a phone and on a photocopy;
//   · the bank box follows the order bank portals ask (name, number, IFSC, bank, type) and the
//     number and IFSC are big, with no letter-spacing tricks that would break copy-paste;
//   · no "For <company>" above the signature — the owner seals and signs by hand.
//
// A4 is 210 × 297 mm with 14 mm margins, so the content box is 14 → 196. One page is a hard
// constraint (a two-page invoice looks like a mistake), so free text is wrapped AND capped.

const M = 14;          // left margin
const R = 196;         // right edge of the content box
const SAC_X = 136;     // SAC column, left aligned
const TX = 120;        // totals labels

const ORANGE = [254, 141, 0];   // #FE8D00, the brand orange — lines and shapes only
const OTEXT = [176, 86, 0];     // orange for text: dark enough to read and to photocopy
const INK = [33, 33, 33];       // #212121
const GREY = [95, 95, 95];
const RULE = [205, 205, 205];
const BOX = [140, 140, 140];
const WHITE = [255, 255, 255];
const PEACH = [255, 243, 230];
const CARD = [246, 246, 246];
const RADIUS = 2;

// GST state codes, printed beside the place of supply and the client's state.
const STATE_CODE = {
  'Jammu and Kashmir': '01', 'Himachal Pradesh': '02', 'Punjab': '03', 'Chandigarh': '04', 'Uttarakhand': '05',
  'Haryana': '06', 'Delhi': '07', 'Rajasthan': '08', 'Uttar Pradesh': '09', 'Bihar': '10', 'Sikkim': '11',
  'Arunachal Pradesh': '12', 'Nagaland': '13', 'Manipur': '14', 'Mizoram': '15', 'Tripura': '16', 'Meghalaya': '17',
  'Assam': '18', 'West Bengal': '19', 'Jharkhand': '20', 'Odisha': '21', 'Chhattisgarh': '22', 'Madhya Pradesh': '23',
  'Gujarat': '24', 'Maharashtra': '27', 'Karnataka': '29', 'Goa': '30', 'Lakshadweep': '31', 'Kerala': '32',
  'Tamil Nadu': '33', 'Puducherry': '34', 'Andaman and Nicobar Islands': '35', 'Telangana': '36', 'Andhra Pradesh': '37',
  'Ladakh': '38',
};
const withCode = s => (STATE_CODE[s] ? `${s} (${STATE_CODE[s]})` : String(s || ''));

// jsPDF's own line spacing is derived from the point size; we step in mm ourselves so the
// block after a wrapped address always starts exactly where we expect it to.
const step = size => size * 0.42;

// The logo is the repo's logo.jpg, fetched once and held as a data URL for jsPDF. If it cannot
// be fetched (offline, moved) the invoice prints the company name in its place instead of
// failing — an invoice without a logo is still an invoice.
let logoPromise = null;
function loadLogo() {
  if (typeof fetch === 'undefined' || typeof FileReader === 'undefined') return Promise.resolve(null);
  if (!logoPromise) {
    logoPromise = fetch(new URL('../logo.jpg', import.meta.url))
      .then(r => (r.ok ? r.blob() : null))
      .then(blob => blob && new Promise(res => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = () => res(null);
        fr.readAsDataURL(blob);
      }))
      .catch(() => null);
    logoPromise.then(x => { if (!x) logoPromise = null; });
  }
  return logoPromise;
}

export async function renderInvoicePdf(model) {
  const [JsPDF, logo] = await Promise.all([loadJsPdf(), loadLogo()]);
  return drawInvoice(JsPDF, model, logo).output('blob');
}

// The drawing itself, apart from the loaders, so a script can render the same page with a
// jsPDF it brought along.
export function drawInvoice(JsPDF, model, logo) {
  const m = model || {};
  const company = m.company || {};
  const billTo = m.billTo || {};
  const dl = m.deal || {};
  const tax = m.tax || {};
  const bank = m.bank || {};
  const items = m.items || [];
  const isTax = m.docType === 'TAX INVOICE';

  const doc = new JsPDF({ unit: 'mm', format: 'a4' });
  doc.setProperties({ title: (m.docType || 'Invoice') + ' ' + (m.invoiceNo || ''), creator: company.name || '' });

  // jsPDF throws on undefined and happily prints "null", so every string goes through here.
  const put = (s, x, y, opt) => {
    const t = String(s ?? '').trim();
    if (t) doc.text(t, x, y, opt);
    return t;
  };
  // Wrapped text with a hard line cap — better a clipped address than a second page.
  const lines = (s, width, max) => {
    const t = String(s ?? '').trim();
    return t ? doc.splitTextToSize(t, width).slice(0, max) : [];
  };
  const color = c => doc.setTextColor(...c);
  const font = (weight, size) => { doc.setFont('helvetica', weight); doc.setFontSize(size); };
  const rule = (y, c = RULE, w = 0.3, x1 = M, x2 = R) => { doc.setDrawColor(...c); doc.setLineWidth(w); doc.line(x1, y, x2, y); };
  const box = (x, y, w, h, { fill, stroke, lw = 0.35, r = RADIUS } = {}) => {
    if (fill) doc.setFillColor(...fill);
    if (stroke) { doc.setDrawColor(...stroke); doc.setLineWidth(lw); }
    const style = fill && stroke ? 'FD' : fill ? 'F' : 'S';
    if (r) doc.roundedRect(x, y, w, h, r, r, style); else doc.rect(x, y, w, h, style);
  };
  // The two label styles: section labels (spaced caps) and field labels (plain grey).
  // Right-aligned text is never letter-spaced: jsPDF then overshoots the margin.
  const section = (s, x, y, c = GREY, opt = {}) => {
    color(c); font('bold', 7.8);
    put(String(s).toUpperCase(), x, y, opt.align === 'right' ? opt : { charSpace: 0.35, ...opt });
  };
  const label = (s, x, y) => { color(GREY); font('normal', 9); put(s, x, y); };

  // ═══ HEADER: peach band, logo left, title right ═══
  doc.setFillColor(...PEACH); doc.rect(0, 0, 210, 38, 'F');
  doc.setFillColor(...ORANGE); doc.rect(0, 38, 210, 1, 'F');
  if (logo) {
    doc.setFillColor(...WHITE); doc.rect(M, 5, 28, 28, 'F');
    doc.addImage(logo, 'JPEG', M, 5, 28, 28);
  } else {
    color(INK); font('bold', 14); put(company.name, M, 21);
  }
  color(INK); font('bold', 20); put(m.docType || 'INVOICE', R, 16, { align: 'right' });
  if (isTax) { color(GREY); font('normal', 8.5); put('Original for recipient', R, 22.5, { align: 'right' }); }
  let y = 48;

  // ═══ FACTS: number, date, due, against, place of supply, reverse charge ═══
  const isCn = m.docType === 'CREDIT NOTE';
  const facts = [
    [isCn ? 'Credit note no.' : 'Invoice no.', m.invoiceNo],
    [isCn ? 'Credit note date' : 'Invoice date', dmy(m.date)],
    m.dueDate && ['Pay by', dmy(m.dueDate)],
    m.against && ['Against invoice', m.against],
    ['Place of supply', withCode(m.placeOfSupply)],
    isTax && ['Reverse charge', 'No'],
  ].filter(Boolean);
  {
    const gap = 3, w = (R - M - gap * (facts.length - 1)) / facts.length;
    facts.forEach(([k, v], i) => {
      const x = M + i * (w + gap);
      box(x, y - 4.5, w, 14, { stroke: BOX, lw: 0.3 });
      // Five or six boxes are narrower than four: a long label or value shrinks rather than
      // spilling out of its box.
      const cap = String(k).toUpperCase();
      let ls = 7.8, cs = 0.35; font('bold', ls);
      while (ls > 6 && doc.getTextWidth(cap) + cs * (cap.length - 1) > w - 7) { font('bold', ls -= 0.3); cs = Math.max(0.1, cs - 0.05); }
      color(GREY); put(cap, x + 3.5, y + 0.4, { charSpace: cs });
      color(INK); let size = 10; font('bold', size);
      while (size > 7 && doc.getTextWidth(String(v ?? '')) > w - 7) font('bold', size -= 0.5);
      put(v, x + 3.5, y + 6);
    });
    y += 17;
  }

  // ═══ FROM + BILLED TO, side by side ═══
  const addr = [billTo.address, billTo.state && !String(billTo.address || '').includes(billTo.state) ? billTo.state : '']
    .filter(Boolean).join(', ');
  const clientState = STATE_CODE[billTo.state] ? `State ${withCode(billTo.state)}` : '';
  const supplierIds = [company.gstin && 'GSTIN ' + company.gstin, company.pan && 'PAN ' + company.pan].filter(Boolean).join('   ·   ');
  {
    const gap = 6, w = (R - M - gap) / 2, pad = 4.5;
    font('bold', 11); const bn = lines(billTo.name, w - 2 * pad, 2);
    font('normal', 8.8); const ba = lines(addr, w - 2 * pad, 3), ca = lines(company.address, w - 2 * pad, 3);
    font('normal', 8.5);
    const bi = [[billTo.gstin && 'GSTIN ' + billTo.gstin, clientState].filter(Boolean).join('   ·   '),
      [billTo.phone && 'Ph ' + billTo.phone, billTo.email].filter(Boolean).join('   ·   ')].filter(Boolean);
    const ci = [supplierIds, [company.phone, company.email].filter(Boolean).join('   ·   ')].filter(Boolean);
    const body = (n, a, i) => 8 + n * step(11) + 1.5 + a * step(8.8) + 1.5 + i * (step(8.5) + 0.6) + 3;
    const h = Math.max(body(bn.length, ba.length, bi.length), body(1, ca.length, ci.length));
    const card = (x, lbl, nameRows, addrRows, idRows) => {
      box(x, y - 4, w, h, { fill: CARD });
      section(lbl, x + pad, y + 1);
      let yy = y + 7;
      color(INK); font('bold', 11); nameRows.forEach(r => { put(r, x + pad, yy); yy += step(11); });
      yy += 1; color(INK); font('normal', 8.8); addrRows.forEach(r => { put(r, x + pad, yy); yy += step(8.8); });
      yy += 1.5; color(GREY); font('normal', 8.5); idRows.forEach(r => { put(r, x + pad, yy); yy += step(8.5) + 0.6; });
    };
    card(M, 'From', [company.name], ca, ci);
    card(M + w + gap, 'Billed to', bn, ba, bi);
    y += h + 5;
  }
  if (dl.nickname || dl.propertyName) {
    color(GREY); font('normal', 8.5);
    put('Deal: ' + [dl.nickname, [dl.propertyCode, dl.propertyName].filter(Boolean).join(' — ')].filter(Boolean).join('   |   '), M, y);
    y += 6;
  }

  // ═══ LINES ═══
  const NO_X = M, DESC_X = M + 11, AMT_X = R;
  // No line with a SAC: no SAC column, and the description takes its room.
  const withSac = items.some(i => String(i.sac || '').trim());
  const descW = (withSac ? SAC_X - 6 : AMT_X - 34) - DESC_X;
  section('No.', NO_X, y + 5.6); section('Description', DESC_X, y + 5.6);
  if (withSac) section('SAC', SAC_X, y + 5.6);
  section('Amount (Rs.)', AMT_X, y + 5.6, GREY, { align: 'right' });
  y += 8.5; rule(y, ORANGE, 0.6);
  y += 7;
  // What has to fit under the lines — totals, words, note, bank box — is known before the
  // lines are drawn, so lines stop where it would no longer fit (one page is a hard rule) and
  // the rest are pointed to instead. At most 8 lines either way.
  const taxRows = num(tax.igst) ? 1 : num(tax.total) ? 2 : 0;
  const bankRowsN = [bank.accountName, bank.accountNo, bank.ifsc, bank.bankName || bank.branch, bank.accountType]
    .filter(v => String(v || '').trim()).length;
  const bankH = bankRowsN || bank.favour ? 10.5 + 5.5 + bankRowsN * 7 + (bank.favour ? 7.5 : 0) + 1 : 28;
  const below = 6 + (1 + taxRows) * 6 + 16.5 + 11 + (m.notes ? 16 : 0) + 4 + bankH;
  const limit = 270 - below;
  font('normal', 10);
  const shown = [];
  for (const it of items.slice(0, 8)) {
    const rows = lines(it.desc, descW, 4);
    const h = Math.max(rows.length, 1) * step(10) + 4;
    const more = items.length > shown.length + 1;
    if (y + h + (more ? 5 : 0) > limit && shown.length) break;
    color(INK); font('normal', 10); put(String(it.n), NO_X, y);
    rows.forEach((r, i) => put(r, DESC_X, y + i * step(10)));
    if (withSac) { color(GREY); font('normal', 9); put(it.sac, SAC_X, y); }
    color(INK); font('bold', 10); put(amount(it.amt), AMT_X, y, { align: 'right' });
    y += h;
    shown.push(it);
  }
  if (items.length > shown.length) {
    color(GREY); font('normal', 8.5);
    put(`+ ${items.length - shown.length} more line(s) — see the attached statement`, DESC_X, y);
    y += 5;
  }
  rule(y - 1, RULE, 0.3); y += 6;

  // ═══ TOTALS ═══
  const tRows = [['Taxable value', m.item?.taxable ?? items.reduce((a, i) => a + num(i.amt), 0)]];
  if (num(tax.igst)) tRows.push([`IGST @ ${num(tax.rate)}%`, tax.igst]);
  else if (num(tax.total)) { tRows.push([`CGST @ ${num(tax.halfRate)}%`, tax.cgst]); tRows.push([`SGST @ ${num(tax.halfRate)}%`, tax.sgst]); }
  for (const [k, v] of tRows) { label(k, TX, y); color(INK); font('normal', 9.5); put(amount(v), AMT_X, y, { align: 'right' }); y += 6; }
  y += 0.5;
  box(TX - 4, y - 3, R - TX + 4, 12, { fill: PEACH, stroke: INK, lw: 0.4 });
  color(INK); font('bold', 10); put('TOTAL', TX, y + 4.4, { charSpace: 0.8 });
  font('bold', 16); put('Rs. ' + amount(m.total), R - 3, y + 5, { align: 'right' });
  y += 16;

  // ═══ AMOUNT IN WORDS + NOTE ═══
  label('Amount in words', M, y);
  color(INK); font('bold', 10);
  const wl = lines(m.totalWords, R - M - 29, 2); wl.forEach((l, i) => put(l, M + 29, y + i * step(10)));
  y += 6 + Math.max(wl.length, 1) * step(10);
  if (m.notes) {
    label('Note', M, y); color(INK); font('normal', 9);
    const nl = lines(m.notes, R - M - 29, 3); nl.forEach((l, i) => put(l, M + 29, y + i * 4));
    y += 4 + nl.length * 4;
  }

  // ═══ BANK DETAILS (left) + SIGNATURE (right) ═══
  const bx = M, bw = 116, pad = 5, VX = bx + pad + 33;
  const rows = [
    ['Account name', bank.accountName],
    ['Account number', bank.accountNo, true],
    ['IFSC', bank.ifsc, true, String(bank.ifsc || '')[4] === '0' ? '(5th character is zero)' : ''],
    ['Bank & branch', [bank.bankName, bank.branch].filter(Boolean).join(', ')],
    ['Account type', bank.accountType],
  ].filter(r => String(r[1] || '').trim());
  const rowH = 7, cheque = bank.favour ? 7.5 : 0;
  let sigLine, sigText;
  if (rows.length || cheque) {
    const bh = 10.5 + 5.5 + rows.length * rowH + cheque + 1;
    // Follows the amount in words, but never runs into the footer.
    const top = Math.min(y + 4, 268 - bh);
    box(bx, top, bw, bh, { stroke: ORANGE, lw: 0.45 });
    const ty = top + 6.8;
    section('Bank details for payment', bx + pad, ty, OTEXT);
    color(GREY); font('normal', 8.5); put('NEFT / RTGS / IMPS', bx + bw - pad, ty, { align: 'right' });
    rule(top + 10.5, RULE, 0.3, bx + pad, bx + bw - pad);
    let ry = top + 16.5;
    rows.forEach(([k, v, big, hint]) => {
      label(k, bx + pad, ry);
      color(INK);
      if (big) {
        font('bold', 12.5); put(v, VX, ry + 0.3, { charSpace: 0.12 });
        if (hint) {
          const w = doc.getTextWidth(String(v)) + 0.12 * (String(v).length - 1) + 1.5;
          color(GREY); font('normal', 8); put(hint, VX + w + 3, ry);
        }
      } else { font('bold', 10); put(v, VX, ry); }
      ry += rowH;
    });
    if (cheque) {
      rule(ry - 4.5, RULE, 0.3, bx + pad, bx + bw - pad);
      color(GREY); font('normal', 8.5); const cl = 'Cheques / DDs in favour of '; put(cl, bx + pad, ry + 0.5);
      color(INK); font('bold', 8.5); put('"' + bank.favour + '"', bx + pad + doc.getTextWidth(cl), ry + 0.5);
    }
    // The signatory line sits level with the cheque row's rule, so the two blocks end together.
    sigLine = cheque ? ry - 4.5 : top + bh - 8;
    sigText = cheque ? ry + 0.5 : top + bh - 3;
  } else {
    sigLine = Math.min(y + 22, 262); sigText = sigLine + 5;
  }
  // No "For <company>" here: the owner seals and signs in this space by hand.
  if (m.signature) {
    // Fitted into the space above the line, right-aligned, keeping its shape. A broken image
    // leaves the line blank rather than losing the whole invoice.
    try {
      const ip = doc.getImageProperties(m.signature);
      const k = Math.min(56 / ip.width, 13 / ip.height);
      const w = ip.width * k, h = ip.height * k;
      doc.addImage(m.signature, /png/.test(m.signature.slice(0, 20)) ? 'PNG' : 'JPEG', R - w, sigLine - 1 - h, w, h);
    } catch { /* print without it */ }
  }
  rule(sigLine, BOX, 0.3, R - 56, R);
  color(GREY); font('normal', 8.5); put('Authorised signatory', R, sigText, { align: 'right' });

  // ═══ FOOTER: how to reach us (the address is already in the From card) ═══
  rule(274, ORANGE, 0.6);
  color(GREY); font('normal', 8);
  put([company.phone, company.email].filter(Boolean).join('   ·   '), 105, 280, { align: 'center' });

  return doc;
}

// ═══════ DELIVERY ═══════

const fileName = model => String(model?.invoiceNo || 'invoice').replace(/\//g, '-') + '.pdf';

// Rendered once and reused by both exits below, so the share fallback never pays to draw
// the same invoice twice.
async function renderNamed(model) {
  const blob = await renderInvoicePdf(model);
  return { blob, name: fileName(model) };
}

function saveBlob(blob, name) {
  if (typeof document === 'undefined') throw new Error('Downloads need a browser.');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser a tick to start the download before the blob is dropped; revoking
  // synchronously cancels the save on Safari.
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function downloadInvoice(model) {
  const { blob, name } = await renderNamed(model);
  saveBlob(blob, name);
  return name;
}

// On a phone this opens WhatsApp/Gmail with the PDF attached, which is how these invoices
// actually reach clients. Desktop browsers mostly cannot share files, hence the fallback.
export async function shareInvoice(model) {
  const { blob, name } = await renderNamed(model);

  if (typeof navigator !== 'undefined' && typeof File !== 'undefined' && navigator.canShare) {
    const file = new File([blob], name, { type: 'application/pdf' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: 'Tax invoice ' + (model?.invoiceNo || ''),
          // The OS share sheet renders '₹' (unlike the PDF), but this must stay in rupees
          // whatever the display toggle says — an invoice is a record, not a reading.
          text: `Tax invoice ${model?.invoiceNo || ''} — ${fmtInr(model?.total)}`,
        });
        return 'shared';
      } catch (e) {
        // The user backing out of the share sheet is not a failure: downloading behind
        // their back would be a surprise. Any other error falls through to the download.
        if (e && e.name === 'AbortError') return 'shared';
      }
    }
  }

  saveBlob(blob, name);
  return 'downloaded';
}
