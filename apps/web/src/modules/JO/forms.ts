/**
 * The job order, release slip and invoice record forms (PLAN E4, D3): what staff type -> the server's input, and back for
 * an edit; the buttons on the job order's view; what the collection form starts with for a job order. Pure, so it is
 * tested without a browser; the server works out every figure and checks everything again.
 */
import { formatPesos, manilaDate, saysSet, type Paper } from '@moonproject/shared';
import type { BookletFigures, BookletShown, CatItem, DpInfo, JoDepositVat, JoStatus, JoStatusWearer, WearerPick } from '../../api.ts';
import type { jobOrderPrefill } from '../QUO/quotation.ts';
import { cents } from '../COL/money.ts';
import { discountCentsOf, discountOf, discountProblem, type DiscountMode } from '../../components/discount.tsx';
import type { Kind } from '../QS/lines.ts';
import type { Terms } from './opening.ts';

/* ---------- Job order ---------- */

/**
 * One wearer on a line: a wearer of the customer (personId) or a one-off name typed in. On a set, `size` is the upper size.
 * `notes`: the row's note for production, kept as it came (from an order link, or a recorded job order being edited).
 */
export interface RosterEdit { personId: string; name: string; sizeMode: 'preset' | 'measured'; size: string; lowerSize: string; jerseyName: string; jerseyNumber: string; qty: string; garmentType: string; notes?: string }
/**
 * A line; `listCents` is the price list's tier price for the quantity (null when not from the price list). `isSet`: the
 * wearers get an upper and a lower size (the owner's request, Oct 2026): on when a set is picked from the price list.
 */
/** `discount` is typed as pesos off each piece or a percent of the item (`discountMode`, pesos each when left out). */
export interface JoLineRow { itemId: string; kind: Kind; description: string; qty: string; price: string; listCents: number | null; discount: string; discountMode?: DiscountMode; roster: RosterEdit[]; isSet: boolean }
export interface JoValues {
  customer: { id: string; name: string } | null;
  contact: string; dueInDays: string; priority: 'normal' | 'rush'; paymentTerms: Terms | ''; notes: string; lines: JoLineRow[];
}
export interface RosterInput { personId?: string; name?: string; sizeMode: 'preset' | 'measured'; size?: string; lowerSize?: string; jerseyName?: string; jerseyNumber?: string; qty: number; garmentType?: string; notes?: string }
export interface JoLineInput { kind: Kind; description: string; qty: number; unitPriceCents: number; discountCents: number; roster: RosterInput[] }
export interface JoInput { customerId: string; contact?: string; dueInDays: number; priority: 'normal' | 'rush'; paymentTerms: Terms; notes?: string; lines: JoLineInput[] }
/** What GET /api/docs/jo.job_order/:id keeps beside the input: the names shown for listed wearers. */
export interface JoDoc { customerName: string; dueDate?: string; lines: { roster: { wearerName: string }[] }[] }

export const emptyJoLine = (): JoLineRow => ({ itemId: '', kind: 'made_to_order', description: '', qty: '1', price: '', listCents: null, discount: '', roster: [], isSet: false });
// 50% downpayment unless picked otherwise (the owner's request, Oct 2026).
export const emptyJo = (): JoValues => ({ customer: null, contact: '', dueInDays: '15', priority: 'normal', paymentTerms: 'dp50', notes: '', lines: [emptyJoLine()] });
export const oneOff = (name = ''): RosterEdit => ({ personId: '', name, sizeMode: 'preset', size: '', lowerSize: '', jerseyName: '', jerseyNumber: '', qty: '1', garmentType: '' });

/** A wearer of the customer on a roster row, with the size and jersey on file (a measured wearer's chart is linked by the server). */
export const fromWearer = (w: WearerPick): RosterEdit => ({
  personId: w.personId, name: w.wearerName, sizeMode: w.sizeMode, size: w.size ?? '', lowerSize: '', jerseyName: w.jerseyName ?? '', jerseyNumber: w.jerseyNumber ?? '', qty: '1', garmentType: '',
});

/** The catalog item's class -> the kind of line (sales account and production). */
export const KIND_OF_CLASS: Record<CatItem['class'], Kind> = { made_to_order_garment: 'made_to_order', service: 'service', ready_made_item: 'ready_made' };

const pieceCount = (roster: RosterEdit[]) => roster.reduce((s, r) => s + (/^[1-9]\d{0,3}$/.test(r.qty.trim()) ? Number(r.qty) : 0), 0);
/** A line's quantity: its roster's pieces when it has a roster (the server wants them equal), else what was typed. */
export const lineQty = (l: JoLineRow) => (l.roster.length > 0 ? String(pieceCount(l.roster)) : l.qty);
/** The price was changed from the price list's tier price. */
export const priceChanged = (l: JoLineRow) => l.listCents !== null && cents(l.price) !== l.listCents;
/** A line with nothing typed in it (an item form not filled yet). */
/** An item's discount in centavos, from what was typed (pesos each or a percent); undefined when it cannot be read. */
export const lineDiscountCents = (l: JoLineRow): number | undefined =>
  discountCentsOf(l.discountMode ?? 'each', l.discount, Number(lineQty(l)) || 0, cents(l.price) ?? 0);
/** A saved item discount as the form shows it: pesos each, or a percent when it does not divide by the pieces. */
const typedDiscount = (discountCents: number, qty: number, unitPriceCents: number) => {
  const d = discountOf(discountCents, qty, unitPriceCents);
  return { discount: d.text, discountMode: d.mode };
};
export const blankLine = (l: JoLineRow) => !l.itemId && !l.description.trim() && !l.price.trim() && !l.discount.trim() && l.roster.length === 0;
const optional = (key: string, text: string) => (text.trim() ? { [key]: text.trim() } : {});

/** Typed values -> input, the total so far, and what to fix first. Blank lines are left out. */
export function joInput(v: JoValues): { input: JoInput; totalCents: number; errors: string[] } {
  const errors: string[] = [];
  if (!v.customer) errors.push('Pick the customer.');
  const days = v.dueInDays.trim();
  if (!/^\d{1,3}$/.test(days) || Number(days) < 1 || Number(days) > 365) errors.push('Pick the due date: tomorrow up to a year from today.');
  if (!v.paymentTerms) errors.push('Pick the payment terms.');
  const lines: JoLineInput[] = [];
  v.lines.forEach((l, i) => {
    if (blankLine(l)) return;
    const at = `Line ${i + 1}`;
    const before = errors.length;
    const qty = lineQty(l);
    const price = cents(l.price);
    const discount = lineDiscountCents(l);
    if (!l.description.trim()) errors.push(`${at}: pick an item from the price list or say what is made.`);
    if (!/^[1-9]\d{0,4}$/.test(qty) || Number(qty) > 10_000) errors.push(`${at}: the quantity must be a whole number like 1 or 20.`);
    if (price === undefined || price < 0) errors.push(`${at}: type amounts like 450.00`);
    else if (discount === undefined) errors.push(`${at}: for the discount, ${discountProblem(l.discountMode ?? 'each')}.`);
    const roster: RosterInput[] = [];
    l.roster.forEach((r, j) => {
      const who = r.name.trim() || `row ${j + 1}`;
      if (!r.personId && !r.name.trim()) errors.push(`${at}, row ${j + 1}: pick a wearer or type a name.`);
      if (!/^[1-9]\d{0,3}$/.test(r.qty.trim())) errors.push(`${at}, ${who}: the quantity must be a whole number like 1 or 2.`);
      if (r.sizeMode === 'preset' && !r.size.trim()) errors.push(`${at}, ${who}: pick ${l.isSet ? 'the upper size' : 'a size'}.`);
      if (l.isSet && r.sizeMode === 'preset' && !r.lowerSize.trim()) errors.push(`${at}, ${who}: pick the lower size.`);
      roster.push({
        ...(r.personId ? { personId: r.personId } : { name: r.name.trim() }),
        sizeMode: r.sizeMode,
        ...(r.sizeMode === 'preset' ? optional('size', r.size.toUpperCase()) : {}),
        ...(l.isSet && r.sizeMode === 'preset' ? optional('lowerSize', r.lowerSize.toUpperCase()) : {}),
        ...optional('jerseyName', r.jerseyName.toUpperCase()),
        ...optional('jerseyNumber', r.jerseyNumber),
        qty: Number(r.qty),
        ...optional('garmentType', r.garmentType),
        ...optional('notes', r.notes ?? ''),
      });
    });
    if (errors.length === before) lines.push({ kind: l.kind, description: l.description.trim(), qty: Number(qty), unitPriceCents: price!, discountCents: discount!, roster });
  });
  if (v.lines.every(blankLine)) errors.push('Add at least one line.');
  const input: JoInput = {
    customerId: v.customer?.id ?? '',
    ...optional('contact', v.contact),
    dueInDays: Number(days) || 15,
    priority: v.priority,
    paymentTerms: (v.paymentTerms || 'dp50') as Terms,
    ...optional('notes', v.notes),
    lines,
  };
  return { input, totalCents: lines.reduce((s, l) => s + l.qty * l.unitPriceCents - l.discountCents, 0), errors };
}

/** The days from today to a due date (at least 1, what the form takes), so an edit keeps the date: the input counts from its first day. */
const daysLeft = (dueDate: string, today: string) => Math.max(1, Math.round((Date.parse(dueDate) - Date.parse(today)) / 86_400_000));

/** A recorded job order's input (and the names kept beside it) -> typed values, for its Edit. */
export function joValues(i: JoInput, doc?: JoDoc, today = manilaDate(new Date())): JoValues {
  return {
    customer: { id: i.customerId, name: doc?.customerName ?? 'Customer on file' },
    contact: i.contact ?? '',
    dueInDays: String(doc?.dueDate ? daysLeft(doc.dueDate, today) : i.dueInDays),
    priority: i.priority,
    paymentTerms: i.paymentTerms,
    notes: i.notes ?? '',
    lines: i.lines.map((l, n) => ({
      itemId: '',
      kind: l.kind,
      description: l.description,
      qty: String(l.qty),
      price: formatPesos(l.unitPriceCents),
      listCents: null,
      ...typedDiscount(l.discountCents, l.qty, l.unitPriceCents),
      isSet: l.roster.some((r) => !!r.lowerSize) || saysSet(l.description),
      roster: l.roster.map((r, j) => ({
        personId: r.personId ?? '',
        name: r.name ?? doc?.lines[n]?.roster[j]?.wearerName ?? '',
        sizeMode: r.sizeMode,
        size: r.size ?? '',
        lowerSize: r.lowerSize ?? '',
        jerseyName: r.jerseyName ?? '',
        jerseyNumber: r.jerseyNumber ?? '',
        qty: String(r.qty),
        garmentType: r.garmentType ?? '',
        ...(r.notes ? { notes: r.notes } : {}),
      })),
    })),
  };
}

/** What `jobOrderPrefill` (QUO) makes from a quotation: the customer, the lines as quoted and the quotation number in the notes. */
export type QuotationPrefill = NonNullable<ReturnType<typeof jobOrderPrefill>>;

/**
 * "Make a job order" (PLAN E3): the form's starting values from a quotation. The customer, the lines with quantities and
 * prices as quoted and the quotation number in the notes are filled; staff still choose the due days and the payment terms
 * and may change anything before recording. The price is the quoted one (no list tier price is looked up over it).
 */
export function valuesFromQuotation(p: QuotationPrefill, customerName: string): JoValues {
  return {
    ...emptyJo(),
    customer: { id: p.customerId, name: customerName },
    contact: p.contact ?? '',
    notes: p.notes,
    lines: p.lines.map((l) => ({
      ...emptyJoLine(), kind: l.kind, description: l.description, qty: String(l.qty), price: formatPesos(l.unitPriceCents), ...typedDiscount(l.discountCents, l.qty, l.unitPriceCents),
    })),
  };
}

/* ---------- Release slip ---------- */

export const ID_SEEN = [
  ['government_id', 'Government ID'],
  ['school_id', 'School ID'],
  ['company_id', 'Company ID'],
  ['other_id', 'Another ID'],
  ['none', 'No ID'],
] as const;
export type IdSeen = (typeof ID_SEEN)[number][0];

export interface ReleaseValues {
  jobOrderId: string;
  /** Pieces to release, by line number. */
  qtys: Record<number, string>;
  /** On a line with a wearer list: who goes out (roster rows); the pieces are then theirs. */
  wearers: Record<number, number[]>;
  /** The pieces typed for a wearer ticked, by line then roster row; none typed: all that is left of them (the owner's request, Nov 2026). */
  wearerPieces: Record<number, Record<number, string>>;
  claimedBy: string; idSeen: IdSeen | ''; creditNote: string; creditDueInDays: string; overrideReason: string;
  invoiceNumber: string; invoiceToFollow: boolean; invoiceNote: string;
  /** The invoice's booklet: BIR when not given (the owner's request, Nov 2026). */
  invoicePaper?: Paper;
  /** Sent out with nobody claiming it yet: the slip leaves the receiver blank, to sign by hand. */
  forDelivery: boolean;
}
/**
 * No invoice for a release with nothing to charge: known at once when the whole job order is ₱0 (a free alteration), and from
 * the preview for the ₱0 lines of a job order that has others. The preview waits for the release to be filled in.
 */
export const nothingToCharge = (jobOrderCents: number | undefined, previewCents: number | undefined) => jobOrderCents === 0 || previewCents === 0;
/** What a release for delivery keeps as who claimed it, until someone signs the slip. */
export const FOR_DELIVERY = 'For delivery';
export const emptyRelease = (jobOrderId = ''): ReleaseValues => ({
  jobOrderId, qtys: {}, wearers: {}, wearerPieces: {}, claimedBy: '', idSeen: '', creditNote: '', creditDueInDays: '', overrideReason: '', invoiceNumber: '', invoiceToFollow: false, invoiceNote: '', forDelivery: false,
});
/** Everything left on each line, ticked. */
/**
 * What the release form ticks to start with: what is left of each line that may go out now; when none may (nothing made
 * yet, for an owner's override), every line with something left, as before.
 */
export function allLeft(lines: JoStatus['lines']): Record<number, string> {
  const left = lines.filter((l) => l.leftQty > 0);
  const ready = left.filter((l) => l.ready !== false);
  // What is finished of each line (all that is left when the server does not say); everything left for an override.
  const now = (l: (typeof lines)[number]) => String(Math.min(l.leftQty, l.readyQty ?? l.leftQty));
  return ready.length > 0 ? Object.fromEntries(ready.map((l) => [l.lineNo, now(l)])) : Object.fromEntries(left.map((l) => [l.lineNo, String(l.leftQty)]));
}

/** A wearer's pieces not out yet (a wearer may go out in parts). */
export const wearerLeft = (w: JoStatusWearer) => (w.releasedOn ? 0 : Math.max(0, w.qty - (w.releasedQty ?? 0)));
/** A wearer's pieces that may go out now: finished and not out yet (all not out yet when production does not say). */
export const wearerReady = (w: JoStatusWearer) => (w.readyQty === undefined ? wearerLeft(w) : Math.max(0, Math.min(wearerLeft(w), w.readyQty - (w.releasedQty ?? 0))));
/** The pieces going out for a wearer ticked: as typed, or all that may go out now. NaN when what is typed is not a number. */
export function wearerNow(w: JoStatusWearer, typed: string | undefined): number {
  const t = (typed ?? '').trim();
  return t === '' ? wearerReady(w) : /^\d{1,5}$/.test(t) ? Number(t) : NaN;
}
/** The line's pieces going out: the wearers ticked, each with their pieces now. */
export function wearersQty(l: JoStatus['lines'][number], rows: number[], pieces: Record<number, string> | undefined): string {
  if (rows.length === 0) return '';
  const n = (l.wearers ?? []).filter((w) => rows.includes(w.rowNo)).reduce((s, w) => s + (wearerNow(w, pieces?.[w.rowNo]) || 0), 0);
  return String(n);
}

/** The wearers ticked to start with: on each line ticked, those ready (through every step) with pieces not out yet. */
export function readyWearers(lines: JoStatus['lines'], qtys: Record<number, string>): { wearers: Record<number, number[]>; qtys: Record<number, string> } {
  const wearers: Record<number, number[]> = {};
  const out = { ...qtys };
  for (const l of lines) {
    if (!qtys[l.lineNo] || !l.wearers?.some((w) => w.ready !== null)) continue;
    const picked = l.wearers.filter((w) => w.ready && wearerReady(w) > 0);
    if (picked.length === 0) continue;
    wearers[l.lineNo] = picked.map((w) => w.rowNo);
    out[l.lineNo] = String(picked.reduce((n, w) => n + wearerReady(w), 0));
  }
  return { wearers, qtys: out };
}

/** A wearer on a release: a roster row alone takes all that is left of them; with a qty, those pieces. */
export type ReleaseWearer = number | { rowNo: number; qty: number };
export interface ReleaseInput { jobOrderId: string; lines: { lineNo: number; qty: number; wearers?: ReleaseWearer[] }[]; claimedBy: string; idSeen: IdSeen; forDelivery?: true; creditNote?: string; creditDueInDays?: number; overrideReason?: string }

/**
 * Typed values -> the release, its invoice (null = invoice to follow), and what to fix first (`releaseErrors`: the release
 * itself, enough for its preview). Only what is left can be released.
 */
export function releaseInput(v: ReleaseValues, left: JoStatus['lines']): { release: ReleaseInput; invoice: { invoiceNumber: string; paper?: 'internal'; note?: string } | null; errors: string[]; releaseErrors: string[] } {
  const errors: string[] = [];
  if (!v.jobOrderId) errors.push('Pick the job order.');
  const lines: { lineNo: number; qty: number; wearers?: ReleaseWearer[] }[] = [];
  for (const l of left) {
    const rows = v.wearers?.[l.lineNo] ?? [];
    if (rows.length > 0) {
      // Wearers ticked: the pieces are theirs, each as typed (part of them) or all that is left of them.
      const picked: ReleaseWearer[] = [];
      let qty = 0;
      let ok = true;
      for (const w of (l.wearers ?? []).filter((x) => rows.includes(x.rowNo))) {
        const n = wearerNow(w, v.wearerPieces?.[l.lineNo]?.[w.rowNo]);
        const most = wearerReady(w);
        const word = (k: number) => `${k} ${k === 1 ? 'piece' : 'pieces'}`;
        if (!Number.isInteger(n) || n < 1) { ok = false; errors.push(`Line ${l.lineNo}: type the pieces going out for ${w.wearerName}, or untick them.`); }
        else if (n > most) { ok = false; errors.push(most < wearerLeft(w) ? `Line ${l.lineNo}: only ${word(most)} of ${w.wearerName} ${most === 1 ? 'is' : 'are'} finished and not out yet.` : `Line ${l.lineNo}: ${w.wearerName} has only ${word(most)} left to release.`); }
        // A wearer alone takes all that is left of them; part of them goes with the pieces.
        else { picked.push(n === wearerLeft(w) ? w.rowNo : { rowNo: w.rowNo, qty: n }); qty += n; }
      }
      if (ok && qty > 0) lines.push({ lineNo: l.lineNo, qty, wearers: picked.sort((a, b) => (typeof a === 'number' ? a : a.rowNo) - (typeof b === 'number' ? b : b.rowNo)) });
      continue;
    }
    const typed = (v.qtys[l.lineNo] ?? '').trim();
    if (!typed || typed === '0') continue;
    if (!/^[1-9]\d{0,4}$/.test(typed)) errors.push(`Line ${l.lineNo}: type the pieces as a whole number.`);
    else if (Number(typed) > l.leftQty) errors.push(l.leftQty > 0 ? `Line ${l.lineNo}: only ${l.leftQty} of ${l.qty} pieces are left to release.` : `Line ${l.lineNo} is already fully released.`);
    else lines.push({ lineNo: l.lineNo, qty: Number(typed) });
  }
  if (v.jobOrderId && lines.length === 0 && errors.length === 0) errors.push('Tick the lines and pieces going out.');
  if (!v.forDelivery && !v.claimedBy.trim()) errors.push('Type who claimed it, or tick "For delivery".');
  if (!v.forDelivery && !v.idSeen) errors.push('Pick the ID seen.');
  const days = v.creditDueInDays.trim();
  if (days && (!/^\d{1,3}$/.test(days) || Number(days) < 1 || Number(days) > 365)) errors.push('Pay within: type the number of days, 1 to 365.');
  const releaseErrors = [...errors];
  const badInvoice = v.invoiceToFollow ? null : paperNumberError(v.invoicePaper, v.invoiceNumber, 'Type the invoice number from the booklet (digits only), or tick "Invoice to follow".',
    'Type the internal invoice number after IN- (digits only), or tick "Invoice to follow".');
  if (badInvoice) errors.push(badInvoice);
  const release: ReleaseInput = {
    jobOrderId: v.jobOrderId,
    lines,
    claimedBy: v.forDelivery ? FOR_DELIVERY : v.claimedBy.trim(),
    idSeen: v.forDelivery ? 'none' : (v.idSeen || 'none') as IdSeen,
    ...(v.forDelivery ? { forDelivery: true as const } : {}),
    ...optional('creditNote', v.creditNote),
    ...(days && Number(days) >= 1 ? { creditDueInDays: Number(days) } : {}),
    ...optional('overrideReason', v.overrideReason),
  };
  const invoice = v.invoiceToFollow ? null : { invoiceNumber: v.invoiceNumber.trim(), ...(v.invoicePaper === 'internal' ? { paper: 'internal' as const } : {}), ...optional('note', v.invoiceNote) };
  return { release, invoice, errors, releaseErrors };
}

/* ---------- Invoice record ---------- */

/**
 * A typed booklet number for its paper (the owner's request, Nov 2026): BIR digits only, as before; an internal one its
 * letters (IN- or PR-) and a number. Null when fine; else the words, `bir` being the BIR wording each form already used.
 */
export function paperNumberError(paper: Paper | undefined, typed: string, bir: string, internal: string): string | null {
  return paper === 'internal' ? (/^(IN|PR)-[1-9]\d{0,11}$/.test(typed.trim()) ? null : internal) : /^\d+$/.test(typed.trim()) ? null : bir;
}

/** `also`: earlier releases of the same job order on this invoice too (the owner's request, Nov 2026). */
export function invoiceInput(v: { releaseId: string; invoiceNumber: string; paper?: Paper; note: string; also?: string[]; againOf?: string }): { input: { releaseId: string; alsoReleaseIds?: string[]; invoiceNumber: string; paper?: 'internal'; note?: string; againOf?: string }; errors: string[] } {
  const errors: string[] = [];
  if (!v.releaseId) errors.push('Pick the release by its number.');
  const bad = paperNumberError(v.paper, v.invoiceNumber, 'Type the invoice number from the booklet (digits only).', 'Type the internal invoice number after IN- (digits only).');
  if (bad) errors.push(bad);
  // Recording a cancelled invoice again (cancelled by mistake): it says why.
  if (v.againOf && !v.note.trim()) errors.push('Say why the invoice is recorded again, like "cancelled by mistake".');
  return { input: { releaseId: v.releaseId, ...(v.also?.length ? { alsoReleaseIds: v.also } : {}), invoiceNumber: v.invoiceNumber.trim(), ...(v.paper === 'internal' ? { paper: 'internal' as const } : {}),
    ...optional('note', v.note), ...(v.againOf ? { againOf: v.againOf } : {}) }, errors };
}

/* ---------- Downpayment invoice (mode C) ---------- */

/** What the downpayment invoice form fills from its preview: the invoice's own figures. */
export interface DpPreviewDoc { amountCents: number; vatableSalesCents: number; vatCents: number; depositAppliedCents: number; mode: 'A' | 'B' | 'C' }

export function dpInvoiceInput(v: { jobOrderId: string; invoiceNumber: string; amount: string; note: string; againOf?: string }): { input: { jobOrderId: string; invoiceNumber: string; amountCents: number; note?: string; againOf?: string }; errors: string[] } {
  const errors: string[] = [];
  // Recording a cancelled downpayment invoice again (typed in wrong): it says why.
  if (v.againOf && !v.note.trim()) errors.push('Say why the downpayment invoice is recorded again, like "wrong amount typed".');
  if (!v.jobOrderId) errors.push('Pick the job order by its number or customer.');
  if (!/^\d+$/.test(v.invoiceNumber.trim())) errors.push('Type the invoice number from the booklet (digits only).');
  const amount = cents(v.amount);
  if (amount === undefined || amount <= 0) errors.push('Type the downpayment as an amount like 3,000.00');
  return { input: { jobOrderId: v.jobOrderId, invoiceNumber: v.invoiceNumber.trim(), amountCents: amount ?? 0, ...optional('note', v.note), ...(v.againOf ? { againOf: v.againOf } : {}) }, errors };
}

/** The amount the form starts with: the downpayment asked less what is already invoiced, never more than the job order has left to invoice. */
export const dpStartCents = (i: Pick<DpInfo, 'requiredDownpaymentCents' | 'dpInvoicedCents' | 'notInvoicedCents'>) =>
  Math.max(0, Math.min(i.requiredDownpaymentCents - i.dpInvoicedCents, i.notInvoicedCents));

/** The money already held that the invoice applies, and what is left to collect (the invoice less that). */
export const dpSplit = (amountCents: number, depositAppliedCents: number) => ({ appliedCents: depositAppliedCents, leftToCollectCents: Math.max(0, amountCents - depositAppliedCents) });

/** "Write these on the booklet" for a downpayment invoice: the whole amount, VATable sales and VAT. */
export const dpBooklet = (d: DpPreviewDoc): BookletShown => ({ grossCents: d.amountCents, vatableSalesCents: d.vatableSalesCents, vatCents: d.vatCents });

/** The mode in words, as the job order view and the forms say it: "Mode C: invoice on downpayment". */
export const modeText = (d: Pick<JoDepositVat, 'mode' | 'words'>) => `Mode ${d.mode}: ${d.words}`;

/** An invoice record's own figures (its preview or stored document) as the booklet shows them: in mode C the sale less the downpayments invoiced. */
export function invoiceBooklet(d: { vatRateBp: number; listCents: number; discountCents: number; dpAppliedCents: number; depositVatMode: 'A' | 'B' | 'C'; depositVatCents: number;
  booklet: { grossCents: number; vatableSalesCents: number; vatCents: number } }): BookletFigures {
  return { vatRateBp: d.vatRateBp, listCents: d.listCents, discountCents: d.discountCents, ...d.booklet, downpaymentsInvoicedCents: d.dpAppliedCents, depositVatMode: d.depositVatMode, depositVatCents: d.depositVatCents };
}

/* ---------- From the job order's view ---------- */

export interface JoAction { label: string; to: string; primary?: boolean }
/** What the user may start from a job order's view (doc types they may create). */
/** `releaseOverride`: may release what is not ready yet (the owner, with a reason), so Release slip is offered before. */
export interface JoCan { collect: boolean; release: boolean; invoice: boolean; dpInvoice?: boolean; releaseOverride?: boolean }

/** Downpayments invoiced on the job order so far (recorded invoices only). */
export const dpInvoicedCents = (s: Pick<JoStatus, 'dpInvoices'>) => s.dpInvoices.filter((i) => i.status === 'posted').reduce((sum, i) => sum + i.amountCents, 0);

/** The buttons on a recorded job order's view, each opening its form already filled for this job order. */
export function joActions(s: JoStatus, can: JoCan): JoAction[] {
  if (s.jobOrder.status !== 'posted') return [];
  const id = encodeURIComponent(s.jobOrder.id);
  const m = s.money;
  const out: JoAction[] = [];
  if (can.collect && m.balanceDueCents > 0) {
    if (m.requiredDownpaymentCents > m.collectedCents) {
      // Mode C: the downpayment is invoiced on the booklet first; the collection form follows (until the downpayment is invoiced, then it opens directly).
      const invoiceFirst = !!can.dpInvoice && s.depositVat.mode === 'C' && dpInvoicedCents(s) < m.requiredDownpaymentCents;
      out.push({ label: 'Take the downpayment', to: invoiceFirst ? `/docs/jo.dp_invoice/new?jo=${id}` : `/docs/col.collection/new?jo=${id}&for=downpayment`, primary: true });
    }
    out.push({ label: 'Take a payment', to: `/docs/col.collection/new?jo=${id}` });
  }
  // Release slip once an item may go out (its production is done), even while others are still being made; earlier for
  // the owner, who may release what is not ready with a reason.
  // Made for stock (TPL, the website shop): its finished pieces go into stock, never out on a release slip.
  if (s.stockPlace) {
    // Pieces finished: an item done on the board, or the whole job order Ready (as the list offers it).
    if (s.stage === 'ready' || (s.stage !== 'released' && s.lines.some((l) => l.ready))) out.push({ label: s.stockPlace.label, to: s.stockPlace.href, primary: true });
  } else if (can.release && s.lines.some((l) => l.leftQty > 0 && (l.ready !== false || can.releaseOverride))) out.push({ label: 'Release slip', to: `/docs/jo.release/new?jo=${id}` });
  if (can.invoice && s.awaitingInvoice.length > 0) {
    const one = s.awaitingInvoice.length === 1 ? `release=${encodeURIComponent(s.awaitingInvoice[0]!.id)}` : `jo=${id}`;
    out.push({ label: 'Record invoice', to: `/docs/jo.invoice_record/new?${one}` });
  }
  return out;
}

/** What the collection form starts with for a job order: its customer, and the downpayment still asked or the balance due. */
export function collectionPreset(s: JoStatus, forDownpayment: boolean): { customer: { id: string; name: string }; key: string; cents: number } {
  const m = s.money;
  const dp = Math.min(m.balanceDueCents, Math.max(0, m.requiredDownpaymentCents - m.collectedCents));
  return {
    customer: { id: s.jobOrder.customerId, name: s.jobOrder.customerName },
    key: `jo:${s.jobOrder.id}`,
    cents: Math.max(0, forDownpayment && dp > 0 ? dp : m.balanceDueCents),
  };
}
