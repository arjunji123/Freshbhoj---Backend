/**
 * Printable invoice / order receipt as one self-contained HTML page (no dependencies, prints to PDF from the
 * browser/app share sheet). Pure function: all data in, string out.
 *
 * Tax policy (no tax rules are invented here): the order only stores ONE number, `taxes` (GST at the configured
 * rate on the post-discount items subtotal). So:
 *  - kitchen has a GSTIN  -> "TAX INVOICE", GST shown as the single amount that was charged;
 *  - no GSTIN             -> "ORDER RECEIPT - BILL OF SUPPLY": every charge listed, GST fields marked optional/blank.
 * There is no HSN/SAC and no CGST/SGST split because the order data has none.
 */
export interface InvoiceData {
  invoiceNumber: string;
  orderNumber: string;
  issuedAt: Date;
  deliveredAt: Date | null;
  paymentMethod: string;
  paymentStatus: string;
  kitchen: { name: string; address: string; fssai: string | null; gstin: string | null; phone: string | null };
  customer: { name: string; address: string };
  items: { name: string; quantity: number; unitPrice: number; lineTotal: number }[];
  itemsTotal: number;
  discount: number;
  deliveryFee: number;
  taxes: number;
  /** Optional customer tip: outside the taxable value, shown on its own line. */
  tip?: number;
  total: number;
  couponCode: string | null;
}

export const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

const rs = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const day = (d: Date) => d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

export function renderInvoiceHtml(d: InvoiceData): string {
  const isTax = !!d.kitchen.gstin;
  const title = isTax ? 'Tax Invoice' : 'Order Receipt (Bill of Supply)';
  const rows = d.items
    .map((i) => `<tr><td>${esc(i.name)}</td><td class="n">${i.quantity}</td><td class="n">${rs(i.unitPrice)}</td><td class="n">${rs(i.lineTotal)}</td></tr>`)
    .join('');
  const taxable = Math.max(d.itemsTotal - d.discount, 0);
  const line = (label: string, value: string, cls = '') => `<tr class="${cls}"><td colspan="3">${label}</td><td class="n">${value}</td></tr>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)} ${esc(d.invoiceNumber)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f4f6;font:14px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827}
.sheet{max-width:760px;margin:16px auto;background:#fff;padding:28px;border-radius:12px;border:1px solid #e5e7eb}
h1{font-size:20px;margin:0;color:#12865F}h2{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#6b7280;margin:0 0 4px}
.head{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;border-bottom:2px solid #12865F;padding-bottom:12px;margin-bottom:16px}
.meta{text-align:right}.cols{display:flex;gap:24px;flex-wrap:wrap;margin-bottom:16px}.cols>div{flex:1 1 240px;min-width:0;overflow-wrap:anywhere}
table{width:100%;border-collapse:collapse}th{text-align:left;font-size:12px;color:#6b7280;border-bottom:1px solid #e5e7eb;padding:6px 4px}
td{padding:6px 4px;border-bottom:1px solid #f3f4f6;vertical-align:top;overflow-wrap:anywhere}.n{text-align:right;white-space:nowrap}th.n{text-align:right}
tr.total td{font-weight:700;font-size:16px;border-top:2px solid #111827;border-bottom:0}.note{margin-top:16px;color:#6b7280;font-size:12px}
.actions{max-width:760px;margin:16px auto 0;text-align:right}.actions button{background:#12865F;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer}
@media print{body{background:#fff}.sheet{border:0;margin:0;padding:0}.actions{display:none}}
</style></head><body>
<div class="actions"><button onclick="window.print()">Print / Save as PDF</button></div>
<div class="sheet">
  <div class="head"><div><h1>${esc(title)}</h1><div>FreshBhoj</div></div>
    <div class="meta"><div><strong>${isTax ? 'Invoice' : 'Receipt'} no:</strong> ${esc(d.invoiceNumber)}</div>
    <div><strong>Order:</strong> #${esc(d.orderNumber)}</div><div><strong>Date:</strong> ${esc(day(d.deliveredAt ?? d.issuedAt))}</div></div></div>
  <div class="cols">
    <div><h2>Sold by</h2><strong>${esc(d.kitchen.name)}</strong><br>${esc(d.kitchen.address)}${d.kitchen.phone ? `<br>Phone: ${esc(d.kitchen.phone)}` : ''}
      <br>GSTIN: ${d.kitchen.gstin ? esc(d.kitchen.gstin) : '<span style="color:#6b7280">not provided (optional)</span>'}
      <br>FSSAI: ${d.kitchen.fssai ? esc(d.kitchen.fssai) : '<span style="color:#6b7280">not provided</span>'}</div>
    <div><h2>Billed to</h2><strong>${esc(d.customer.name)}</strong><br>${esc(d.customer.address)}
      <br>Payment: ${esc(d.paymentMethod)} (${esc(d.paymentStatus.toLowerCase())})</div>
  </div>
  <table><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Amount</th></tr></thead><tbody>${rows}
    ${line('Items subtotal', rs(d.itemsTotal))}
    ${d.discount > 0 ? line(`Discount${d.couponCode ? ` (${esc(d.couponCode)})` : ''}`, `-${rs(d.discount)}`) : ''}
    ${isTax ? line('Taxable value', rs(taxable)) : ''}
    ${line(d.taxes > 0 ? (isTax ? `GST charged (on ${rs(taxable)})` : 'Taxes charged (as applied at checkout)') : 'Taxes', rs(d.taxes))}
    ${line('Delivery fee', d.deliveryFee > 0 ? rs(d.deliveryFee) : 'Free')}
    ${d.tip && d.tip > 0 ? line('Tip (not taxed)', rs(d.tip)) : ''}
    ${line('Total', rs(d.total), 'total')}
  </tbody></table>
  <p class="note">${isTax
    ? 'GST is shown as one amount, exactly as charged on the order. HSN/SAC and the CGST/SGST split are not recorded on FreshBhoj orders.'
    : 'This is an order receipt / bill of supply. The seller has not provided a GSTIN, so this is not a GST tax invoice and no input tax credit can be claimed on it.'}
  This is a computer-generated document and needs no signature.</p>
</div></body></html>`;
}
