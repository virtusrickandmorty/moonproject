/**
 * The only way the web app talks to the server: same origin, JSON, the session cookie, and only the
 * routes listed in AGENTS.md. Changes carry X-CSRF-Token; recording carries an Idempotency-Key.
 * The CSRF token lives in memory only. Nothing is kept in browser storage (NR-11).
 */
import type { Issue } from '@moonproject/shared';
import { isWebsitePage } from '@moonproject/shared';

export class ApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: number, readonly details?: unknown) {
    super(message);
  }
}

/** The server's own words for a check (e.g. "Too big: expected string to have <=200 characters") in the shop's words. */
function plainCheck(message: string): string {
  if (/email/i.test(message) && /invalid/i.test(message)) return 'Type an email like name@example.com.';
  if (/^too big/i.test(message)) return 'This is too long or too large.';
  if (/^too small/i.test(message)) return /string/i.test(message) ? 'Fill this in.' : 'This is too small.';
  if (/^invalid option|^invalid input: expected one of/i.test(message)) return 'Pick one of the choices.';
  if (/^invalid input|^invalid/i.test(message)) return 'This is not allowed here.';
  return message;
}

/**
 * The boxes the server refused, by field name, so a screen can show each problem under its own box (Field's error turns it
 * red). A refusal that names no box gives none: the screen keeps showing its message above the Save button.
 */
export function refusedFields(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || !Array.isArray(e.details)) return {};
  const out: Record<string, string> = {};
  for (const d of e.details as { field?: unknown; message?: unknown }[]) {
    const field = typeof d?.field === 'string' ? d.field.split('.')[0] : '';
    if (field && !(field in out)) out[field] = plainCheck(typeof d.message === 'string' ? d.message : '');
  }
  return out;
}

export interface Me { userId: string; username: string; displayName: string; roles: string[]; permissions: string[]; mustChangePassword: boolean; csrfToken: string }
export interface GoLiveAnswer { id: number; answer: string; decidedBy: string; decidedOn: string; note: string; recordedAt: string; recordedByName: string }
export interface GoLiveDecision { id: string; group: 'accountant' | 'owner' | 'co-owners'; question: string; defaultAnswer: string; when: string; history: GoLiveAnswer[]; setting: null | { key: string; value: unknown; words: string; matches: boolean | null } }
export interface GoLiveRegister { asOf: string; open: number; rows: GoLiveDecision[] }
/** GET /api/docs/:type/:id/cancel-preview: what cancelling would warn about (e.g. a filed period), before the reason is asked. */
export interface CancelPreview { number: string; businessDate: string; cancelDate: string; issues: Issue[] }
/** A journal voucher marked to reverse whose reversal day has come (GET /api/acc/jv/reversals-due). */
export interface ReversalDue { documentId: string; number: string; date: string; memo: string; reverseOn: string; totalCents: number }
/** GET /api/acc/jv/:id/reversal: the reversal's form input (lines swapped) and its date. */
export interface JvReversal { businessDate: string; original: { documentId: string; number: string; date: string }; input: { memo: string; lines: { accountId: number; party?: { type: PartyType; id: string }; debitCents?: number; creditCents?: number; memo?: string }[]; reversalOf: string } }
/** GET /api/tax/changes-after-filing (ACC-22): one document recorded or cancelled after its period's filing source was recorded. */
export interface ChangeAfterFiling {
  date: string; documentId: string; docType: string; docTitle: string; number: string; what: 'recorded' | 'cancelled'; userName: string; at: string;
  form: string; period: string; periodLabel: string; paymentNumber: string; paymentRecordedAt: string;
}
export interface FiledReturnInput { form: string; period: string; filedOn: string; reference: string; note?: string }
export interface FiledRegisterRow extends Omit<FiledReturnInput, 'note'> {
  note: string | null;
  id: number; recordedAt: string; recordedBy: string; voidedAt: string | null; voidedBy: string | null; voidReason: string | null;
}
export interface FiledRegister { rows: FiledRegisterRow[]; forms: string[]; today: string }
/**
 * Prints a window just filled with document.write, once its pictures are in. Not by `onload`: document.open() erases a
 * handler set before it, and a short page has finished loading before close() returns, so the handler would never run.
 */
export function printWhenReady(page: Pick<Window, 'document' | 'print'>): void {
  void Promise.all(Array.from(page.document.images, (img) => img.decode().catch(() => undefined))).then(() => page.print());
}
/**
 * Saves whose answer never came (the connection dropped): the server may have recorded them. Trying the very same save
 * again within half an hour reuses its Idempotency-Key, so the server returns what it recorded instead of recording it
 * twice. Kept for the browser tab, through a reload.
 */
const LOST_ANSWER_MS = 30 * 60_000;
export const lostAnswers = (() => {
  const STORE = 'moonproject.lost-answers';
  type Lost = Record<string, { key: string; at: number }>;
  /** A fingerprint of the save (cyrb53): what was typed never goes into browser storage (NR-11). */
  const mark = (attempt: string) => {
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < attempt.length; i++) {
      const c = attempt.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}-${attempt.length}`;
  };
  const read = (): Lost => { try { return JSON.parse(sessionStorage.getItem(STORE) ?? '{}') as Lost; } catch { return memory; } };
  const write = (all: Lost) => { memory = all; try { sessionStorage.setItem(STORE, JSON.stringify(all)); } catch { /* the memory copy serves */ } };
  let memory: Lost = {};
  return {
    keyFor(attempt: string, fresh: string): string {
      const lost = read()[mark(attempt)];
      return lost && Date.now() - lost.at < LOST_ANSWER_MS ? lost.key : fresh;
    },
    remember(attempt: string, key: string) { write({ ...read(), [mark(attempt)]: { key, at: Date.now() } }); },
    forget(attempt: string) { const all = read(), id = mark(attempt); if (all[id]) { delete all[id]; write(all); } },
  };
})();

export async function openServerPrint(me: Me, path: string, body: unknown): Promise<void> {
  const preview = window.open('', '_blank');
  const response = await fetch(path, { method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => null) as { html?: string; message?: string } | null;
  if (!response.ok || !data?.html) { preview?.close(); throw new Error(data?.message ?? 'Could not prepare this printout.'); }
  if (!preview) throw new Error('Allow pop-ups for this site, then try Print again.');
  preview.document.open(); preview.document.write(data.html); preview.document.close();
}
export interface BookPrintResult { html: string; firstPage: number; lastPage: number; pageCount: number; replacedPages: [number, number] | null; warnings: string[] }
/**
 * Loose-leaf print of a BIR book. The server numbers the pages and refuses to reprint a range without a yes: `ask` shows its
 * message (which pages to replace) and returns whether to go ahead. Resolves to null when the user said no.
 */
export async function openBookPrint(me: Me, book: string, from: string, to: string, ask: (message: string) => boolean): Promise<BookPrintResult | null> {
  const preview = window.open('', '_blank');
  const send = async (confirmReprint: boolean) => {
    const response = await fetch(`/api/prt/books/${encodeURIComponent(book)}/print`, { method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ from, to, ...(confirmReprint ? { confirmReprint } : {}) }) });
    return { response, data: await response.json().catch(() => null) as (BookPrintResult & { code?: string; message?: string }) | null };
  };
  let { response, data } = await send(false);
  if (response.status === 409 && data?.code === 'ALREADY_PRINTED') {
    if (!ask(data.message ?? 'This range was already printed. Print it again?')) { preview?.close(); return null; }
    ({ response, data } = await send(true));
  }
  if (!response.ok || !data?.html) { preview?.close(); throw new Error(data?.message ?? 'Could not prepare this printout.'); }
  if (!preview) throw new Error('Allow pop-ups for this site, then try Print loose-leaf again. The pages were numbered.');
  preview.document.open(); preview.document.write(data.html); preview.document.close();
  printWhenReady(preview);
  return data;
}
export interface AuditDetail { label: string; value?: string; before?: string; after?: string }
/** An audit entry: its codes and raw data, and the same in plain words (when, what happened, which record, the details). */
export interface AuditLogRow {
  seq: number; at: string; userId: string | null; userName: string | null; action: string; entityType: string; entityId: string | null; data: Record<string, unknown>;
  when?: string; what?: string; record?: { label: string; href: string | null } | null; details?: AuditDetail[];
}
export interface AuditLogPage { rows: AuditLogRow[]; nextBefore: number | null }
export interface IntegrityReport { audit: { ok: boolean; brokenAt: number | null; count: number; newestAt: string | null; message: string }; checks: { id: string; name: string; ok: boolean; problems: string[]; message: string }[] }
export interface NightlyCheck { key: string; label: string; reportPath: string; passed: boolean; foundCount: number; findings: { detail: string; path: string | null }[] }
export interface NightlyNight { night: string; coversFrom: string; ranAt: string; foundCount: number; checks: NightlyCheck[] }
export interface NightlyRunNow { at: string; from: string; to: string; foundCount: number; checks: NightlyCheck[] }
export interface NightlyStatus { night: string | null; ranAt: string | null; foundCount: number; found: { key: string; label: string; foundCount: number }[]; integrity: { ranAt: string; passed: boolean; foundCount: number } | null }
/** Public certificate details returned to a signed-in user; no private key is sent. */
/** System Health (PLAN C8), as GET /api/system/health reports it. */
export type HealthLight = 'green' | 'amber' | 'red' | 'grey';
export interface SystemHealth {
  at: string;
  overall: Exclude<HealthLight, 'grey'>;
  lights: { key: string; label: string; light: HealthLight; message: string }[];
  lastCheck: { at: string; reason: 'schedule' | 'button'; ok: boolean } | null;
}
/** The practice shop (PLAN C8), as GET /api/system/practice reports it. */
export interface PracticeStatus { state: 'off' | 'here' | 'preparing' | 'ready' | 'failed'; port: number | null; preparedAt: string | null; days: number | null; message: string | null; source?: 'made_up' | 'real' | null }
export interface CertInfo { fingerprint256: string; fingerprint1: string; notAfter: string; ips: string[]; dnsNames: string[] }
/** Where a phone or another PC joins (GET /api/system/tls): `urls` is empty while the "Join this PC" page is not running. */
export interface JoinAddress { pcName: string; addresses: { ip: string; kind: 'lan' | 'vpn' }[]; port: number | null; urls: string[] }
export interface CompanyProfile { registeredName: string; tradeName: string; tin: string; registeredAddress: string; isVatRegistered: boolean; version: number; supersededAt?: string }
export interface JsonSchema { type?: string; format?: string; title?: string; enum?: unknown[]; const?: unknown; anyOf?: JsonSchema[]; maxLength?: number; properties?: Record<string, JsonSchema>; required?: string[] }
export interface DocTypeInfo { key: string; module: string; title: string; dating: 'system' | 'accountant_may_backdate' | 'printed'; canCreate: boolean; canPost: boolean; canCancel: boolean; inputJsonSchema: JsonSchema }
export type PrintVariant = 'document' | 'job_ticket' | 'thermal';
export interface PrintableType { key: string; variants: PrintVariant[] }
/** sampleCompany: no company print details are saved yet, so the samples show a made-up company. */
export interface PrinterTestPack { prints: { id: string; label: string; paper: string; html: string }[]; notBuilt: string[]; sampleCompany: boolean }
export interface DocHeader {
  id: string; number: string; businessDate: string; status: 'posted' | 'cancelled'; totalCents: number; summary: string; postedAt: string;
  cancelledAt: string | null; cancelReason: string | null; replacesId: string | null; replacedById: string | null;
}
/** `flag`: a list's own on/off filter, when it has one (the job orders' Unpaid balance, the owner's request, Dec 2026). */
export interface DocListFilters { q?: string; from?: string; to?: string; flag?: '1' }
export interface DocCounts { all: number; posted: number; cancelled: number }
/** A job order list row: `balanceDueCents` (0 once cancelled), the item a search found its words in, and its releases waiting for their invoice. */
export interface JoListRow extends DocHeader {
  /** Who, how many pieces, when it is due, rush or not, and how far it is (the list's own row words). */
  customerName?: string; dueDate?: string; priority?: 'normal' | 'rush'; pieces?: number; stage?: string;
  /** Everything is out, but a delivery's receiver is not typed yet: not Released until it is. */
  outForDelivery?: boolean;
  balanceDueCents: number; matchedItem: string | null; awaitingInvoice: { id: string; number: string }[]; readyToRelease: boolean;
  /** Made for stock (TPL, the website shop) with finished pieces: where they go instead of a release slip. */
  stockPlace?: { label: string; href: string } | null;
}
/** The job orders at a glance (GET /api/jo/list/summary). */
export interface JoListSummary { open: number; inProduction: number; ready: number; late: number; balanceDueCents: number }
/** Read-only display of lines the server built. Declared this way so the money-rule tripwire (tests/house-rules) stays exact. */
export type JournalLine = { accountCode: string; accountName: string } & Record<'debitCents' | 'creditCents', number>;
export interface Journal { id: string; number: string; businessDate: string; postingKind: 'original' | 'reversal'; memo: string; lines: JournalLine[] }
/** `journals` and `journal` are present only for users with acc.journal.view. `doc` is the stored document, as the server built it. */
export interface DocDetail { header: DocHeader; input: Record<string, unknown>; doc?: Record<string, unknown>; journals?: Journal[] }
/** `doc` is the document as the server worked it out (the payroll form shows its lines). */
export interface Preview { totalCents: number; summary: string; issues: Issue[]; journal?: JournalLine[] | null; doc?: unknown }
export interface PostResult { id: string; number: string; totalCents: number; warnings: Issue[] }
/** A file attached to a document (engine/attachments.ts). A removed one stays listed, with who removed it and why. */
export interface Attachment {
  id: string; fileName: string; contentType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'; bytes: number; sha256: string;
  addedAt: string; addedByName: string; removedAt: string | null; removedByName: string | null; removedReason: string | null;
}
/** Opens an attachment in a new tab (the session cookie goes with it; a PDF downloads). */
export const attachmentUrl = (type: string, id: string, attachmentId: string) =>
  `/api/docs/${encodeURIComponent(type)}/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`;
export interface Draft { id: string; docType: string; payload: { values?: Record<string, string>; form?: unknown }; version: number; updatedAt: string }
export interface CashPlace { id: number; name: string; balanceCents: number | null; kind?: 'cash' | 'checks' | 'bank' | 'ewallet' }
/** Customer checks (COL): the checks-on-hand list, checks at the bank, and the post-dated checks memo list (ACC-23). */
export interface CheckOnHand {
  collectionId: string; collectionNumber: string; lineNo: number; receivedOn: string; days: number; customerId: string; customerName: string;
  cashPlaceId: number; cashPlaceName: string; checkNumber: string; bank: string; checkDate: string; amountCents: number;
  returned: { id: string; number: string; date: string } | null;
}
export interface ChecksOnHand { asOf: string; checks: CheckOnHand[]; totalCents: number; ledgerCents: number | null }
export interface CheckAtBank {
  collectionId: string; collectionNumber: string; lineNo: number; customerName: string; cashPlaceName: string; checkNumber: string; bank: string; checkDate: string;
  amountCents: number; deposit: { id: string; number: string; date: string };
}
export interface PostDatedCheck {
  id: string; customerId: string; customerName: string; bank: string; checkNumber: string; checkDate: string; amountCents: number; note: string | null;
  createdAt: string; createdBy: string; jobOrders: { id: string; number: string }[]; status: 'waiting' | 'due' | 'used' | 'voided';
  usedBy: { id: string; number: string } | null; voided: { reason: string; at: string } | null;
}
export interface NewPostDatedCheck { customerId: string; bank: string; checkNumber: string; checkDate: string; amountCents: number; jobOrderIds: string[]; note?: string }
export type CheckRef = { collectionId: string; lineNo: number };
export interface DashItem { id: string; label: string; href?: string; detail?: string; amountCents?: number }
export interface DashWidget { key: string; title: string; items?: DashItem[]; amountCents?: number; href?: string; tone?: 'danger' }
export interface DashHomeData { role: string; asOf: string; widgets: DashWidget[]; showCharts: boolean }
export interface DashOwnerCharts {
  asOf: string;
  months: {
    month: string; from: string; to: string; salesCents: number; collectionsCents: number; expensesCents: number; cashCents: number;
    costOfSalesCents: number; operatingCents: number; incomeTaxCents: number;
    biggestExpenses: { name: string; amountCents: number }[];
    /** Cancelled expenses left out of this month's figures, though the income statement holds them. */
    cancelledExpenses: { number: string; amountCents: number }[];
    cashPlaces: { name: string; balanceCents: number }[];
  }[];
  receivables: { key: string; label: string; amountCents: number; customers: number; biggest: { name: string; amountCents: number }[] }[];
}
/** The home's cards (GET /api/dash/cards): each is null or missing for those who may not see what it reads. */
export interface DashCards {
  asOf: string;
  kpis: { key: string; label: string; value: number; money: boolean; changePct?: number | null; note?: string; href: string }[];
  jobs: { total: number; late: number; inProduction: number; toRoute: number; rows: { id: string; number: string; customerName: string; item: string; step: string | null; status: 'to_route' | 'in_production' | 'ready' | 'late'; dueDate: string; late: boolean; rush: boolean; progress: number }[] } | null;
  activity: { days: { date: string; pieces: number; workers: number }[]; today: number; averagePerDay: number; workersToday: number } | null;
  calendar: { month: string; days: { date: string; due: number; late: boolean }[] } | null;
  stages: { key: string; label: string; count: number }[] | null;
}

/** The website's AI assistant (AIA): its settings (the key is never sent back, only whether it is set) and its chats. */
export interface AiaSettings { isOn: boolean; greeting: string; knowledge: string; version: number; keySet: boolean }
export interface AiaChatRow { id: string; startedAt: string; messages: number; firstQuestion: string | null; inputTokens: number; outputTokens: number; supportNumber: string | null }
export interface AiaChats { rows: AiaChatRow[]; last30Days: { chats: number; inputTokens: number; outputTokens: number } }
export interface AiaMessage { seq: number; role: 'customer' | 'assistant'; text: string; at: string }

export interface DashOwnerHealth {
  asOf: string;
  periods: { label: string; from: string; to: string; salesCents: number; vatCents: number; collectionsCents: number; payrollCents: number }[];
  cashPlaces: { id: number; name: string; balanceCents: number }[];
  receivables: { totalCents: number; over30Cents: number; over60Cents: number; over90Cents: number };
  payables: { totalCents: number; dueNext7DaysCents: number };
  jobs: { open: number; dueThisWeek: number; late: number };
  depositsHeldCents: number;
  taxDeadlines: { form: string; periodLabel: string; dueDate: string }[];
}
export interface DashNotification extends DashItem { kind: string; read: boolean; at: string } // at: when it first came up
export type CalKind = 'event' | 'job_due' | 'release' | 'holiday' | 'tax' | 'remittance' | 'customer_birthday' | 'employee_birthday';
export interface CalItem { id: string; date: string; kind: CalKind; title: string; href: string; time?: string | null; notes?: string | null; rush?: boolean }
export interface CalEvent { id: string; eventId: string; seq: number; action: 'create' | 'move' | 'cancel'; title: string; date: string; time: string | null; customerId: string | null; jobOrderId: string | null; notes: string | null; reason: string | null; createdAt: string; createdBy: string }
export interface CalEventInput { title: string; date: string; time?: string | null; customerId?: string | null; jobOrderId?: string | null; notes?: string | null }
export interface CashAccount extends CashPlace { code: string; kind: 'cash' | 'checks' | 'bank' | 'ewallet'; isActive: boolean; accountNo: string | null; encoderSeesBalance?: boolean; version?: number }
export interface CashBook { place: Pick<CashAccount, 'id' | 'code' | 'name' | 'kind'>; from: string; to: string; openingCents: number; closingCents: number; lines: { date: string; journalNumber: string; documentId: string | null; documentNumber: string | null; docType: string | null; memo: string; inCents: number; outCents: number; balanceCents: number }[] }
/** Bank reconciliation (E10): one per bank and statement month. Every figure is worked out by the server. */
export interface ReconRow { id: string; bankId: number; bankName: string; month: string; status: 'open' | 'finished'; bankBalanceCents: number; createdAt: string; createdByName: string | null; finishedAt: string | null; finishedByName: string | null }
export interface ReconBookLine { journalLineId: number; date: string; journalNumber: string; documentNumber: string | null; memo: string; amountCents: number; matchNo: number | null; state: 'cleared' | 'outstanding' | 'later' }
export interface ReconStatementLine { id: number; date: string; description: string; amountCents: number; voided: boolean; matchNo: number | null }
export interface ReconReport {
  id: string; bankId: number; bankName: string; month: string; status: 'open' | 'finished'; finishedAt: string | null; reopenedAt: string | null; reopenReason: string | null;
  statementLines: ReconStatementLine[]; bookLines: ReconBookLine[]; bookBalanceCents: number; depositsInTransitCents: number; outstandingPaymentsCents: number;
  recordedAfterMonthCents: number; adjustedBookCents: number; bankBalanceCents: number; unmatchedStatementCount: number; unmatchedStatementCents: number; differenceCents: number;
}
export interface CustomerRow { id: string; code: string; display_name: string; is_active: number }
/** GET /api/col/customers/:id/open-items: what a customer can pay on. */
export interface OpenItems {
  customerId: string; customerName: string; unappliedCents: number;
  /** withheldCents, vatWithheldCents: tax the customer already withheld on the job order (for tax on the whole job order). */
  jobOrders: { id: string; number: string; dueDate: string; totalCents: number; balanceDueCents: number; depositsHeldCents: number; withheldCents: number; vatWithheldCents: number }[];
  quickSales: { id: string; number: string; invoiceNumber: string; businessDate: string; totalCents: number; openCents: number }[];
}
/** GET /api/col/customers/:id/refundable: money held that can be paid back. */
export interface Refundable { customerId: string; customerName: string; unappliedCents: number; jobOrders: { id: string; number: string; status: 'posted' | 'cancelled'; depositsHeldCents: number }[] }
/** GET /api/col/customers/:id/transferable: money held that can be moved (D5 DEP-XFER), and the JOs it can go to. */
export interface Transferable {
  customerId: string; customerName: string; unappliedCents: number;
  held: { id: string; number: string; status: 'posted' | 'cancelled'; depositsHeldCents: number; replacement: { id: string; number: string } | null }[];
  jobOrders: { id: string; number: string; dueDate: string; totalCents: number; balanceDueCents: number }[];
}
/** GET /api/col/customers/:id/invoices: a customer's recorded invoices, for the credit memo, write-off and 2307 forms. */
export interface CustomerInvoices {
  customerId: string; customerName: string;
  invoices: { id: string; kind: 'jo.invoice_record' | 'qs.sale'; number: string; invoiceNumber: string; businessDate: string; jobOrderNumber: string | null;
    grossCents: number; vatCents: number; owedCents: number; creditableCents: number; writtenOff: string | null }[];
}
/** GET /api/col/customers/:id/forfeitable: job orders with a deposit held, for the deposit forfeit form. */
export interface Forfeitable {
  customerId: string; customerName: string;
  jobOrders: { id: string; number: string; status: 'posted' | 'cancelled'; depositsHeldCents: number; stageLabel: string; blocked: string | null }[];
  /** Deposits not on a job order (26 Oct 2026): held, matured (kept once `days` old), and when the next part matures. */
  unapplied: { heldCents: number; maturedCents: number; firstPaid: string | null; nextMatures: string | null; days: number };
}
/** GET /api/col/unapplied-deposits: customers with deposits not on a job order, oldest payment first. */
export interface UnappliedDepositRow { customerId: string; customerName: string; customerCode: string; heldCents: number; maturedCents: number; firstPaid: string | null; maturesOn: string | null; nextMatures: string | null }
/** A wearer on the release form: a wearer may go out in parts (the owner's request, Nov 2026). */
export interface JoStatusWearer { rowNo: number; wearerName: string; size: string | null; jerseyNumber: string | null; qty: number; releasedQty?: number; releasedOn: string | null; partlyOn?: string; ready: boolean | null;
  /** Their pieces through every step (not given when production does not track them by wearer). */
  readyQty?: number }
/** GET /api/jo/orders/:id/status, the parts the JO view shows: all derived on the server (NR-2). */
export interface JoStatus {
  /** Made for stock (TPL, the website shop): where its finished pieces go, instead of a release slip. */
  stockPlace?: { label: string; href: string } | null;
  jobOrder: { id: string; number: string; docType: string; status: 'posted' | 'cancelled'; customerId: string; customerName: string; dueDate: string };
  stage: string;
  stageLabel: string;
  money: { totalCents: number; invoicedCents: number; receivableCents: number; depositsHeldCents: number; balanceDueCents: number; collectedCents: number; requiredDownpaymentCents: number };
  /** ready: the line may go out now (its production is done, or the whole job order is Ready). */
  /** readyQty: pieces that may go out now (finished every step); ready: some may. */
  /** wearers: the line's wearer list; releasedQty: their pieces out so far; releasedOn: the releases they went out on, once all are out;
   *  partlyOn: the releases that took part of them; ready: through every step (null: not known by wearer). */
  lines: { lineNo: number; description: string; qty: number; releasedQty: number; leftQty: number; ready?: boolean; readyQty?: number; awaitingSteps?: boolean;
    wearers?: JoStatusWearer[] }[];
  awaitingInvoice: { id: string; number: string; businessDate: string; totalCents: number }[];
  /** Its recorded releases and who got them: claimed in person (the ID seen), or sent for delivery (who received it, once typed). */
  releases?: ({ id: string; number: string; date: string; pieces: number } & (
    { forDelivery: false; claimedBy: string; idSeen: string } | { forDelivery: true; receivedBy?: string; receivedOn?: string }))[];
  depositVat: JoDepositVat;
  dpInvoices: DpInvoiceRow[];
}
/** The job order's downpayment VAT mode today (COL): its own once a downpayment fixed it, else the setting in force. `kept` is the server's sentence naming the document that fixed a mode other than the setting. */
export interface JoDepositVat { mode: 'A' | 'B' | 'C'; words: string; setting: 'A' | 'B' | 'C'; settingWords: string; lockedBy: string | null; kept: string | null }
/** A downpayment invoice (mode C) with the number printed on the booklet. */
export interface DpInvoiceRow { id: string; number: string; status: 'posted' | 'cancelled'; invoiceNumber: string; amountCents: number; vatCents: number }
/** GET /api/jo/orders/:id/dp-info: what the downpayment invoice form shows for a job order; `refusal` is the server's words when it takes no downpayment invoice. */
export interface DpInfo {
  jobOrder: { id: string; number: string; customerName: string; totalCents: number };
  requiredDownpaymentCents: number; dpInvoicedCents: number; notInvoicedCents: number; depositsHeldCents: number;
  depositVat: JoDepositVat; dpInvoices: DpInvoiceRow[]; refusal: string | null;
}
/** GET /api/jo/pick/orders: job orders to pick on the release form. */
export interface JoPick { id: string; number: string; customerName: string; dueDate: string; stageLabel: string; leftPieces: number; balanceDueCents: number }
/** GET /api/jo/pick/releases: releases to pick on the invoice record form, with the invoice already recorded for each. */
export interface ReleasePick {
  id: string; number: string; date: string; status: 'posted' | 'cancelled'; totalCents: number; jobOrderId: string; jobOrderNumber: string; customerName: string;
  invoice: { id: string; number: string; invoiceNumber: string } | null;
}
/** "Write these on the booklet" for a release (D4.4). */
export interface BookletFigures {
  vatRateBp: number; listCents: number; discountCents: number; grossCents: number; vatableSalesCents: number; vatCents: number;
  /** Mode C: downpayments already invoiced that this invoice takes into sales; gross, VATable sales and VAT above are what the booklet shows after them. */
  downpaymentsInvoicedCents?: number;
  /** Mode B: the VAT of this sale already booked on the deposits it applies. */
  depositVatMode?: 'A' | 'B' | 'C'; depositVatCents?: number;
}
/** What the booklet panel needs: the three figures; the rest is shown when the server sent it. */
export type BookletShown = Pick<BookletFigures, 'grossCents' | 'vatableSalesCents' | 'vatCents'> & Partial<BookletFigures>;
/** GET /api/jo/releases/:id/invoice-info. */
export interface ReleaseInvoiceInfo { release: ReleasePick; lines: { lineNo: number; qty: number; description: string; amountCents: number }[]; booklet: BookletFigures; depositAppliedCents: number; others?: Uninvoiced[] }
/** An earlier release of the same job order with no invoice yet, to put on the same invoice (the owner's request, Nov 2026). */
export interface Uninvoiced { id: string; number: string; date: string; totalCents: number }
/** POST /api/jo/releases/preview: the release as it would be recorded and its invoice figures. */
export interface ReleasePreview { release: Preview & { doc: { balanceDueCents: number; totalCents: number; creditDueDate?: string } }; booklet: BookletFigures; depositAppliedCents: number; uninvoiced?: Uninvoiced[] }
export interface ReleaseBody { release: unknown; invoice: { invoiceNumber: string; note?: string; alsoReleaseIds?: string[] } | null }
/** GET /api/jo/customers/:id/wearers: a customer's groups and active wearers with the size on file. */
export interface WearerPick { personId: string; wearerName: string; groupId: string | null; sizeMode: 'preset' | 'measured'; size?: string; jerseyName?: string; jerseyNumber?: string }
export interface CustomerWearers { groups: { id: string; name: string }[]; wearers: WearerPick[] }
/** The catalog as GET /api/cat/items returns it (active items), and a tier price (GET /api/cat/items/:id/price). */
export interface CatItem { id: string; code: string; name: string; class: 'made_to_order_garment' | 'service' | 'ready_made_item'; unit: 'pc' | 'set' }
export interface CatPrice { itemId: string; minQty: number; unitPriceCents: number; effectiveFrom: string }
type Checked = { summary: string; issues: Issue[]; journal?: JournalLine[] | null };
/** POST /api/qs/sales/preview: the sale, "write these on the booklet" and its payment (null while the sale has errors). */
export interface QsPreview { totalCents: number; booklet: { vatableSalesCents: number; vatCents: number; discountCents: number; totalCents: number }; sale: Checked; payment: Checked | null }
export interface QsBody { sale: unknown; payment: unknown }
export interface QsRecorded { sale: PostResult; payment: PostResult }
export interface SalePayment { id: string; number: string; status: 'posted' | 'cancelled'; crNumber: string; totalCents: number }
/** Production (PRD) and piece rates (RATE). */
export interface PrdStep { id: number; code: string; name: string; seq: number; payBasis: 'piece' | 'daily' | 'piece_or_daily'; isActive: boolean; version: number }
export interface PrdCatalogue { steps: PrdStep[]; templates: { id: number; code: string; name: string; stepIds: number[] }[]; garmentTypes: string[]; complexities: string[] }
export type StepStatus = 'pending' | 'in_progress' | 'completed' | 'not_needed';
export interface BoardCard {
  jobOrderId: string; number: string; customerName: string; dueDate: string; priority: 'normal' | 'rush'; stage: string; lineNo: number; description: string;
  qty: number; releasedQty: number; garmentType: string | null; complexity: string | null; templateId: number | null; currentStepId: number | null; ready: boolean;
  /** finishedPieces: went through every step (can go out first). */
  finishedPieces?: number;
  /** isSet: made as an upper and a lower part; a step's `pieces` are then complete sets and `parts` each part's count. */
  isSet?: boolean;
  /** matchedSet: not set up yet, and the price list item it matches is a set. */
  matchedSet?: boolean;
  /** receivedPieces: what came out of the step before (all of the line for the first step, or once the one before is closed). */
  /** reworkOpen: pieces sent back to the step for rework, not redone yet. */
  steps: { stepId: number; status: StepStatus; pieces: number; reworkPieces: number; receivedPieces: number; reworkOpen?: number; parts?: { upper: number; lower: number } }[] | null;
}
export interface NavResult {
  kind: 'Customer' | 'Wearer' | 'Job order' | 'Document' | 'Supplier' | 'Employee' | 'Supply' | 'Price list item' | 'Shop product' | 'Online order' | 'Owner or officer' | 'Cash account';
  id: string; label: string; detail?: string; href: string;
}
export interface PrdRework { pieces: number; wearers: number[]; /** Why they were sent back, where found, when. */ reasons?: { reason: string; foundAt: string; at: string; pieces: number }[];
  /** The wearers sent back with only some of their pieces (roster row → pieces); the others, all theirs. */ wearerPieces?: Record<number, number> }
export interface PrdJob {
  jobOrder: { id: string; number: string; status: 'posted' | 'cancelled'; customerName: string; dueDate: string; priority: string; stage: string };
  lines: { lineNo: number; description: string; qty: number; releasedQty: number; setup: { templateId: number | null; garmentType: string; complexity: string; stepIds: number[] } | null;
    /** The line's wearers (its roster), to tick who is done on a step. */
    roster?: PrdWearer[];
    /** Made as an upper and a lower part (a set on the price list). */
    isSet?: boolean;
    /** doneWearers: the roster rows already done on the step; partlyDone: those with some of their pieces done (row → pieces). */
    /** forwardedWearers: the wearers that came out of the step before (null: all); rework: sent back to the step, not redone yet. */
    route: (PrdStep & { status: StepStatus; pieces: number; reworkPieces: number; availablePieces: number; doneWearers?: number[]; partlyDone?: Record<number, number>;
      forwardedWearers?: number[] | null; rework?: PrdRework; partForwarded?: { upper: number[] | null; lower: number[] | null }; partRework?: { upper: PrdRework; lower: PrdRework };
      /** On a set: each part's pieces, what each may still take, and the wearers done per part. */
      partPieces?: { upper: number; lower: number }; partAvailable?: { upper: number; lower: number }; partWearersDone?: { upper: number[]; lower: number[] };
      partPartlyDone?: { upper: Record<number, number>; lower: Record<number, number> } })[] | null }[];
}
/** The floor app (PRD floor.ts, the owner's request, Nov 2026): a production worker's own week, work and jobs. */
export interface FloorWeek { from: string; to: string; days: { date: string; pieces: number; amountCents: number }[]; lines: PayLine[]; pieces: number; amountCents: number; paid: boolean }
export interface FloorToday {
  employee: { name: string; code: string }; today: string; week: FloorWeek;
  work: { jobOrderId: string; jobOrderNumber: string; customerName: string; dueDate: string; lineNo: number; description: string; stepId: number; stepName: string; qty: number; done: number; left: number }[];
  pastWeeks: { from: string; to: string; pieces: number; amountCents: number; paid: boolean }[];
  /** Their scans waiting for the production head's check, and those checked this past week. */
  scans: FloorScan[];
}
/** A scan on the floor app (PRD checks.ts): waiting for the production head's check, then approved (a Production Entry) or rejected. */
export interface FloorScan {
  id: string; at: string; workDate: string; status: 'waiting' | 'approved' | 'rejected'; employeeId: string; employeeName: string;
  jobOrderId: string; jobOrderNumber: string; customerName: string; jobOrderCancelled: boolean; lineNo: number; description: string; stepId: number; stepName: string;
  part: 'upper' | 'lower' | null; pieces: number; again: boolean;
  /** The wearers and how many of each (pieces null: a scan from before the counts). */
  wearers: { rowNo: number; name: string; qty: number; pieces: number | null }[];
  /** checkedPieces: what the head counted, when not what was scanned. */
  checkedPieces: number | null; reason: string | null; checkedAt: string | null; entryNumber: string | null;
}
/** The production head's list: waiting (with what it pays and anything that stops it) and the last ones checked. */
/** yours: the checker's own pieces (another head or the owner checks them). */
/** GET /api/pay/my-payslips: the floor worker's own payslips, newest first. */
export interface OwnPayslip {
  runId: string; number: string; payDate: string; periodStart: string; periodEnd: string;
  earnings: PayLine[]; grossCents: number;
  deductions: { what: string; amountCents: number }[]; refundCents: number; netCents: number; released: boolean; paidCents: number;
}
export interface PrdChecks { waiting: (FloorScan & { amountCents: number; problems: string[]; yours: boolean })[]; checked: (FloorScan & { checkedBy: string | null })[] }
/** The open job orders with pieces left on the steps the worker does. ready: came out of the step before; waiting: scanned, not checked. */
export interface FloorOpen {
  steps: { id: number; name: string }[];
  jobs: { jobOrderId: string; jobOrderNumber: string; customerName: string; dueDate: string; rush: boolean; lineNo: number; description: string; qty: number; stepId: number; stepName: string; done: number; left: number; ready: number; waiting: number }[];
}
export interface FloorJob {
  jobOrder: { id: string; number: string; customerName: string; dueDate: string; status: string };
  lines: { lineNo: number; description: string; qty: number; isSet: boolean; garmentType: string; roster: PrdWearer[];
    /** waitingWearers: each wearer's pieces on scans waiting for the check (roster row → pieces); on a set, per part too. */
    steps: { id: number; name: string; status: StepStatus; pieces: number; available: number; payBasis: string; waiting: number; waitingWearers: Record<number, number>;
      partWaiting?: { upper: number; lower: number }; partWaitingWearers?: { upper: Record<number, number>; lower: Record<number, number> }; rates: { part: 'whole' | 'upper' | 'lower'; rateCents: number | null }[] }[];
    route: PrdJob['lines'][number]['route'] }[];
  /** The worker's own steps (the lines show only these), and how many lines are set up for production. */
  mySteps: string[]; setUp: number;
}
/** The floor app's bell (the owner's request, Nov 2026): a new job on the worker's steps, or one due tomorrow, today or late. */
export interface FloorNote {
  id: string; kind: 'late' | 'today' | 'tomorrow' | 'new'; read: boolean;
  jobOrderNumber: string; customerName: string; dueDate: string; rush: boolean;
  lineNo: number; description: string; stepId: number; stepName: string; left: number; ready: number; at?: string;
}
export interface FloorRecord { jobOrderId: string; lineNo: number; stepId: number; pieces: number; wearers?: { rowNo: number; pieces: number }[]; part?: 'upper' | 'lower'; again?: true }
export interface PrdWearer { rowNo: number; wearerName: string; sizeMode: 'preset' | 'measured'; size: string | null; lowerSize?: string | null; jerseyName: string | null; jerseyNumber: string | null; qty: number }
/** `garmentType`: left out, the server takes it (and whether the line is a set) from the price list item the line matches. */
export interface PrdSummaryRow { assignmentId: string; entryId: string; entryNumber: string; rowNo: number; workDate: string; employeeId: string; employeeName: string; kind: 'work' | 'rework' | 'correction'; pieces: number; part: 'whole' | 'upper' | 'lower'; wearers: string[]; paid: boolean; carried: boolean }
export interface PrdEntriesByJo { id: string; number: string; customerName: string; entries: number; pieces: number; workers: number; lastWorkDate: string; stage: string }
export interface PrdSummary {
  jobOrder: { id: string; number: string; customerName: string; dueDate: string; stage: string };
  allDone: boolean;
  lines: { lineNo: number; description: string; qty: number; isSet: boolean; done: boolean; steps: { stepId: number; name: string; status: StepStatus; rows: PrdSummaryRow[] }[] }[];
}
export interface PrdSetup { templateId?: number; stepIds: number[]; garmentType?: string; complexity: string; isSet?: boolean }
export interface Worker { id: string; code: string; name: string }
export interface PieceRate { id: number; garmentType: string; stepCode: string; complexity: string; part?: 'whole' | 'upper' | 'lower'; rateCents: number; effectiveFrom: string; reason: string; createdAt: string }
export interface RateTable { asOf: string; current: PieceRate[]; history: PieceRate[]; garmentTypes: string[]; /** Rates in force for a garment type no price list item goes by, with how many job order items are made as it. */ unmatched: (PieceRate & { jobItems: number })[] }
/** Costing (EST, the owner's request, Nov 2026): cost sheets per price list item and the costing rules. */
export interface EstRules { id: number; overheadBp: number; commissionBp: number; roundToCents: number; tiers: { fromQty: number; marginBp: number }[]; reason: string; createdAt: string; starter: boolean }
export interface EstLineInput { kind: 'materials' | 'sublimation'; supplyId?: string; description: string; qtyMilli: number; typedCostCents?: number }
export interface EstSheetInput { itemId: string; garmentType: string; complexity: 'simple' | 'standard' | 'complex'; isSet: boolean; setupCents: number; lines: EstLineInput[]; reason: string }
export interface EstTier { fromQty: number; marginBp: number; costCents: number; priceCents: number; commissionCents: number; profitCents: number; catalogCents: number | null }
export interface EstCosting {
  itemId: string; itemName: string; unit: 'pc' | 'set'; garmentType: string; complexity: EstSheetInput['complexity']; isSet: boolean; setupCents: number;
  versionId: number | null; reason: string | null; savedAt: string | null;
  lines: (EstLineInput & { lineNo: number; unit: string; unitCostCents: number; savedCostCents: number; costSource: string; costCents: number })[];
  labour: { stepCode: string; stepName: string; part: string; complexity: string; rateCents: number }[];
  materialsCents: number; sublimationCents: number; labourCents: number; directCents: number; overheadCents: number;
  tiers: EstTier[]; rules: EstRules; suggestions: { code: string; level: 'info' | 'warning'; message: string; priceCents?: number; fromQty?: number }[];
}
/** What someone without est.cost.view gets: the suggested prices only. */
export interface EstPrices { itemId: string; itemName: string; unit: 'pc' | 'set'; savedAt: string | null; tiers: { fromQty: number; priceCents: number; catalogCents: number | null }[] }
export type EstSheets = { costs: true; sheets: EstCosting[]; rules: EstRules } | { costs: false; sheets: EstPrices[] };

/** Order links (OLK): a private link a customer fills in, a team list or a group order, before the job order is made. */
/** A job order as its customer sees it on their private links (order link, design proof): no prices. */
export interface CustomerOrder {
  number: string; stage: string; stageLabel: string; placedAt: string; dueDate: string;
  lines: {
    description: string; qty: number; wearers: { name: string; measured: boolean; qty: number; size?: string; jerseyName?: string; jerseyNumber?: string }[];
    /** On the order link, while it is being made: the item's production steps (the owner's request, Nov 2026). */
    steps?: { name: string; state: 'done' | 'now' | 'later' }[];
  }[];
}
export type OlkKind = 'team' | 'group';
export type OlkGender = 'female' | 'male';
/** customFit: a standard-size item that also lets a person pick "Custom fit" and give the measurements in fields instead. */
/** isSet: a set on the price list (an upper and a lower part), whose lower part may be another size (Nov 2026). */
export interface OlkItem { lineNo: number; itemId?: string; name: string; sizing: 'size' | 'measure'; customFit?: boolean; isSet?: boolean; fields: string[] }
export interface OlkPerson {
  row: number; name?: string; backName?: string; number?: string; gender: OlkGender; measureAtShop: boolean;
  pieces: { lineNo: number; qty: number; size?: string; lowerSize?: string; customFit?: boolean }[]; measures: Record<string, number>; itemMeasures: { lineNo: number; field: string; value: number }[];
}
export interface OlkAnswer { id: string; name: string; gender: OlkGender; mobile: string; email: string; address: string; createdAt: string; updatedAt: string; changes: number; people: OlkPerson[] }
/** A member's share when each pays their own: their pieces at the price for their quantity (total null: an item has no price). */
export interface OlkShare { totalCents: number | null; lines: { lineNo: number; name: string; qty: number; unitCents: number | null }[] }
export interface OlkPayment { id?: string; amountCents: number; reference: string; sentAt: string; status: 'sent' | 'accepted' | 'not_received'; recorded?: boolean; reason?: string; decidedAt?: string; jobOrderId?: string }
/** The shop's account and QR code to pay to (the website shop's payment settings). */
export interface OlkPayHow { bankName: string; accountName: string; accountHint: string | null; instructions: string | null; qrUrl: string }
export interface OlkLinkRow { id: string; kind: OlkKind; title: string; closesOn: string; open: boolean; closedEarly: boolean; answers: number; people: number; createdAt: string }
export interface OlkLinkDetail {
  id: string; token: string; kind: OlkKind; title: string; closesOn: string; open: boolean; closedEarly: boolean; payOwn: boolean; version: number;
  /** The note and the design pictures (their ids) the customer sees at the top of the link. */
  note: string; pictures: string[];
  customer: { id: string; name: string } | null; items: OlkItem[]; responses: (OlkAnswer & { checks: string[]; made: OlkMade[]; share?: OlkShare; payments: OlkPayment[] })[];
  totals: { lineNo: number; name: string; sizes: { size: string; qty: number }[]; qty: number }[]; guide: { key: string; label: string }[];
}
export interface OlkGuide { key: string; label: string; how: string }
/** A job order started from an answer: when, for which customer, with the other answers or alone. */
export interface OlkMade { at: string; together: boolean; customer: string; by: string }
/** What a job order started from answers holds, for the job order form. */
export interface OlkJobOrder {
  customer: { id: string; name: string }; contact: string; notes: string;
  lines: { itemId: string; kind: 'made_to_order' | 'service' | 'ready_made'; description: string; isSet: boolean; qty: number; listCents: number | null;
    roster: { personId?: string; name: string; sizeMode: 'preset' | 'measured'; size?: string; lowerSize?: string; jerseyName?: string; jerseyNumber?: string; qty: number; notes?: string }[] }[];
}
export interface OlkLinkInput { kind: OlkKind; title: string; customerId?: string; closesOn: string; payOwn: boolean; note?: string; items: { itemId: string; sizing: 'size' | 'measure'; customFit: boolean; fields: string[] }[] }
export interface EstItem { code: string; name: string; class: string; unit: 'pc' | 'set'; isActive: boolean }

/** A Production worker sign-in for the floor app, and the employee it is linked to now. */
export interface FloorUser { userId: string; username: string; displayName: string }
export interface FloorAccount { id: string; username: string; displayName: string; employeeId: string | null; employeeName: string | null }
/** Employees and time (EMP). Government IDs arrive masked without emp.view_ids; pay history is null without pay.view_rates. */
export interface EmployeeRow { id: string; code: string; fullName: string; position: string | null; department: string | null; costCentre: string; isActive: boolean; hireDate: string; separatedOn: string | null; hasPayoutQr?: boolean }
/** The employee's bank or GCash QR picture in force (its bytes at payoutQrUrl). */
export interface PayoutQr { version: number; contentType: string; savedAt: string }
export interface Statutory { sss: boolean; phic: boolean; hdmf: boolean; wtax: boolean }
/** A person's own side-menu order: the groups, and the screens' addresses within each group. */
/** subs: the sub-categories' order within each group (optional: an older server or saved order has none). */
export interface MenuOrder { groups: string[]; items: Record<string, string[]>; subs?: Record<string, string[]> }
export interface EmployeeRecord extends EmployeeRow {
  separationReason: string | null; birthday: string | null; statutory: Statutory; statutoryOffReason: string | null;
  sssNo: string | null; phicNo: string | null; hdmfNo: string | null; tin: string | null;
  payoutMethod: 'cash' | 'bank' | 'gcash'; payoutAccount: string | null; emergencyContact: string | null; version: number;
  gender: 'male' | 'female' | null; homeAddress: string | null; contactNo: string | null;
}
export interface PayProfile {
  id: number; effectiveFrom: string; payType: 'daily' | 'piece' | 'monthly' | 'mixed'; dailyRateCents: number | null; monthlyRateCents: number | null;
  payGroup: 'WEEKLY_PIECE' | 'WEEKLY_DAILY' | 'SEMI_DAILY' | 'SEMI_MONTHLY'; workweekDays: 5 | 6; isMwe: boolean; reason: string; createdAt: string;
}
export interface EmployeeDetail {
  employee: EmployeeRecord;
  pay: Pick<PayProfile, 'payType' | 'payGroup' | 'workweekDays' | 'effectiveFrom'> | null;
  payHistory: PayProfile[] | null;
  /** used: days of leave taken; paid: unused days paid in cash by a payroll (final pay, December). */
  sil: { year: number; eligibleFrom: string; daysPerYear: number; used: number; paid: number; left: number };
  /** Where the payslip is emailed and whether the employee agreed. Only for whoever sets up payroll (emp.pay); null for others. */
  payslipEmail: { email: string | null; consent: boolean } | null;
  /** The worker's own floor app sign-in (with emp.manage only; undefined otherwise). */
  floorUser?: FloorUser | null;
  payoutQr?: PayoutQr | null;
}
export interface LeaveBalances {
  year: number;
  rows: { employeeId: string; code: string; fullName: string; hireDate: string; separatedOn: string | null; eligibleFrom: string; earned: number; used: number; paid: number; left: number }[];
  totals: { earned: number; used: number; paid: number; left: number };
}
export type AttendanceStatus = 'present' | 'half_day' | 'absent' | 'rest_day' | 'leave' | 'unpaid_leave' | 'holiday_off' | 'holiday_worked' | 'rest_day_worked';
export interface AttendanceDay { employeeId: string; date: string; status: AttendanceStatus; otMinutes: number; nightMinutes: number; nightOtMinutes: number; timeIn?: string; timeOut?: string; note: string | null }
export interface Holiday { id: number; date: string; name: string; kind: 'regular' | 'special'; source: string; isActive: boolean; deactivatedReason: string | null }
export interface AttendanceGrid {
  from: string; to: string; today: string; statuses: AttendanceStatus[]; holidays: Holiday[];
  /** pieceRate: paid by the piece (hidden on the grid unless shown). */
  employees: { id: string; code: string; fullName: string; hireDate: string; separatedOn: string | null; pieceRate?: boolean }[]; days: AttendanceDay[];
  /** Days recorded payroll runs paid: locked until the run is cancelled. */
  paid: PaidDays[];
}
export interface PaidDays { employeeId: string; from: string; to: string; number: string }
/** The biometric report worked out for review (EMP biometric.ts): each day's action says what saving it would do. */
export type BiometricAction = 'new' | 'changed' | 'same' | 'kept' | 'locked' | 'outside' | 'not_linked';
export interface BiometricDay {
  date: string; punches: string[]; status: AttendanceStatus; otMinutes: number; nightMinutes: number; nightOtMinutes: number; lateMinutes: number; undertimeMinutes: number; timeIn?: string; timeOut?: string;
  flags: string[]; action: BiometricAction; existing: { status: AttendanceStatus; otMinutes: number; nightMinutes: number; note: string | null } | null; lockedBy?: string;
}
export interface BiometricPreview { from: string; to: string; people: { userId: string; name: string; department: string; employeeId: string | null; suggestedEmployeeId: string | null; days: BiometricDay[] }[] }
export type AttendanceSave = { employeeId: string; date: string; status: AttendanceStatus; timeIn?: string; timeOut?: string; otMinutes?: number; nightMinutes?: number; nightOtMinutes?: number; note?: string };
/** Payroll (PAY) and cash advances (CA): every figure is worked out by the server. */
export type PayGroup = 'WEEKLY_PIECE' | 'WEEKLY_DAILY' | 'SEMI_DAILY' | 'SEMI_MONTHLY';
export interface PayLine { lineNo: number; kind: string; description: string; qty: number; rateCents: number; multiplierBp: number; amountCents: number; jobOrderId?: string; reason?: string; work?: PayPieceWork | null }
export interface PayPieceWork {
  jobOrder: string; item: string; step: string; workDate: string; rowKind: 'work' | 'rework' | 'correction';
  wearers: { name: string; size: string | null; pieces: number }[];
}
/** One cash advance behind a payroll's deduction. */
export interface PayCaAdvance { advanceId: string; number: string; givenOn: string; amountCents: number; installmentCents: number; deductedCents: number; leftAfterCents: number }
export interface PayEmployee {
  employeeId: string; code: string; name: string; costCentre: string; payType: string; isMwe: boolean; lines: PayLine[]; grossCents: number; pieceCents: number; taxableCents: number;
  sssMscCents: number; sssEeCents: number; sssErCents: number; sssEcCents: number; phicEeCents: number; phicErCents: number; hdmfEeCents: number; hdmfErCents: number;
  eeShortCents: number; wtaxCents: number; loanCents?: number; loans?: PayLoan[]; caCents: number; caOverrideCents: number | null; thirteenthCents: number; netCents: number;
  /** The cash advances the deduction pays, oldest first, with the day each was given and what is left after (Dec 2026). */
  caAdvances?: PayCaAdvance[];
  /** Damage or loss charges taken back on this run (CA ca.charge), and what is left of each after it. */
  chargeCents?: number; charges?: { chargeId: string; number: string; what: string; amountCents: number; leftAfterCents: number }[];
  /** Other deductions typed on the run: what was asked (wanted) and what the pay allowed (amount). */
  deductionCents?: number; deductions?: { lineNo: number; goesTo: PayDeductionGoesTo; reason: string; wantedCents: number; amountCents: number }[];
  /** Tax withheld earlier in the year and refunded on this run (year-end adjustment); net pay includes it. */
  wtaxRefundCents?: number; yearEnd?: PayYearEnd;
  /** Separated within the run's period: this run is their final pay; what they still owe after it. */
  final?: { separatedOn: string; caLeftCents: number; loansLeftCents: number };
}
/** One employee's year-end tax adjustment on a run: the annual tax less what the year withheld before; a deficiency (withheld, short) or a refund. */
export interface PayYearEnd {
  year: number; taxableCents: number; benefitsTaxableCents: number; annualTaxCents: number; withheldBeforeCents: number;
  deficiencyCents: number; withheldCents: number; shortCents: number; refundCents: number;
}
/** Pay before Virtus (this shop's, 'before') or a previous employer's ('previous'), per employee and year; the parts add up to the gross. */
export interface PriorPay {
  id: string; employeeId: string; employeeName: string; year: number; source: 'before' | 'previous'; employerName: string | null; employerTin: string | null;
  grossCents: number; benefitsCents: number; deMinimisCents: number; sssCents: number; phicCents: number; hdmfCents: number; otherNontaxCents: number;
  taxableCents: number; wtaxCents: number; note: string | null; version: number;
}
export type PriorAmounts = Pick<PriorPay, 'grossCents' | 'benefitsCents' | 'deMinimisCents' | 'sssCents' | 'phicCents' | 'hdmfCents' | 'otherNontaxCents' | 'taxableCents' | 'wtaxCents'>;
/** BIR 2316 figures (IV-A items 19–28, IV-B items 29–52). */
export interface Figures2316 {
  i29BasicSmwCents: number; i30HolidayMweCents: number; i31OvertimeMweCents: number; i32NightMweCents: number; i33HazardMweCents: number;
  i34BenefitsCents: number; i35DeMinimisCents: number; i36SharesCents: number; i37OtherNonTaxableCents: number; i38NonTaxableCents: number;
  i39BasicCents: number; i48TaxableBenefitsCents: number; i50OvertimeCents: number; i51OtherCents: number; i52TaxableCents: number;
  i19GrossCents: number; i20NonTaxableCents: number; i21TaxableCents: number; i22PreviousTaxableCents: number; i23GrossTaxableCents: number; i24TaxDueCents: number;
  i25aPresentWithheldCents: number; i25bPreviousWithheldCents: number; i26WithheldCents: number; withheldJanNovCents: number; withheldDecemberCents: number; refundedCents: number;
}
export interface Data2316 {
  year: number; employeeId: string; code: string; name: string; tin: string | null; isMwe: boolean; periodFrom: string; periodTo: string; separatedOn: string | null;
  smw: { perDayCents: number; factor: number; perMonthCents: number; perYearCents: number } | null; previousEmployer: { name: string | null; tin: string | null } | null;
  figures: Figures2316; yearEnd: { number: string; id: string; deficiencyCents: number; withheldCents: number; refundCents: number } | null; substitutedFiling: boolean; runs: number;
}
/** The 1604-C alphalist URL; with &format=csv (and &schedule=1 or 2) it downloads for the BIR data entry. */
export const alphalistPath = (year: number) => `/api/pay/alphalist?${new URLSearchParams({ year: String(year) })}`;
/** Government loans (PAY): SSS salary and calamity loans, Pag-IBIG multi-purpose and calamity loans. */
export type LoanKind = 'SSS_SALARY' | 'SSS_CALAMITY' | 'HDMF_MPL' | 'HDMF_CALAMITY';
/** One loan's deduction on a run: the plan or the amount typed, what net pay allowed, and what is left of the loan after it. */
export interface PayLoan { loanId: string; agency: 'SSS' | 'HDMF'; kind: LoanKind; loanNo: string; dueCents: number; amountCents: number; overrideCents: number | null; reason?: string; balanceAfterCents: number }
export interface GovLoan {
  id: string; employeeId: string; employeeName: string; employeeCode: string; kind: LoanKind; agency: 'SSS' | 'HDMF'; loanNo: string; amortizationCents: number;
  firstMonth: string; lastMonth: string; stoppedFrom: string | null; stopReason: string | null; note: string | null; version: number;
  scheduledCents: number; deductedCents: number; leftCents: number; lastDeductedMonth: string | null; status: 'not_started' | 'running' | 'ended' | 'stopped';
}
export interface GovLoanInput { employeeId: string; kind: LoanKind; loanNo: string; amortizationCents: number; firstMonth: string; lastMonth: string; note?: string }
export interface ManualPayLine { employeeId: string; kind: 'allowance' | 'adjustment'; amountCents: number; reason: string }
export interface PayRunInput {
  payGroup: PayGroup; periodStart: string; lines?: ManualPayLine[]; advances?: { employeeId: string; amountCents: number }[]; skip?: { employeeId: string; reason: string }[];
  loans?: { loanId: string; amountCents: number; reason: string }[]; yearEnd?: boolean; unusedLeave?: boolean;
  deductions?: { employeeId: string; goesTo: PayDeductionGoesTo; amountCents: number; reason: string }[];
  /** Cash advances given after the period ended, deducted on this run by their plan (the owner's request, Dec 2026). */
  lateAdvances?: string[];
}
/** A cash advance given after a payroll period ended, not paid back yet: the run may pick it. */
export interface PayLateAdvance { documentId: string; number: string; employeeId: string; employeeName: string; businessDate: string; amountCents: number; installmentCents: number; unpaidCents: number }
/** Where an other deduction goes: other income (a uniform, the canteen) or money owed to the shop, paid back. */
export type PayDeductionGoesTo = 'other_income' | 'owed_to_shop';
export interface PayRunDoc extends PayRunInput { periodEnd: string; contributionMonth: string; employees: PayEmployee[]; grossCents: number; netCents: number }
/** `bookOn`: the date to give the run (the period's last day, for someone who may backdate), or null for today. */
/** Piece work after a payroll's last day, not paid yet: what the run leaves for the next payroll (the owner's request, Nov 2026). */
export interface PayAfterCutoff { periodEnd: string; employees: { employeeId: string; name: string; totalCents: number; lines: PayLine[] }[] }
export interface PayPeriod { periodStart: string; periodEnd: string; employees: number; recorded: { id: string; number: string } | null; bookOn: string | null; /** Practice shop only: a period still under way. */ notEnded?: true }
export interface Payslips {
  number: string; status: 'posted' | 'cancelled'; payDate: string; payGroup: PayGroup; periodStart: string; periodEnd: string; contributionMonth: string;
  employees: (PayEmployee & {
    caBalanceAfterCents: number; ytd: { grossCents: number; wtaxCents: number; thirteenthCents: number };
    /** The year's 13th-month pay recorded for the employee (TH13-). */
    thirteenthPaid: { id: string; number: string; amountCents: number }[];
  })[];
}
/** 13th-month pay (TH13-): one twelfth of the year's basic pay beside what the runs accrued on 2111. */
export interface PayThirteenthInput {
  payGroup: PayGroup; year: number; amounts?: { employeeId: string; amountCents: number; reason: string }[]; skip?: { employeeId: string; reason: string }[];
  /** One separated employee alone (their 13th month on separation). */
  employeeId?: string;
}
export interface PayThirteenthEmployee {
  employeeId: string; code: string; name: string; costCentre: string; basicCents: number; earlierBasicCents: number; dueCents: number; accruedCents: number; amountCents: number; reason?: string;
  otherBenefitsCents: number; taxableCents: number; wtaxCents: number; netCents: number; basis: string[];
}
export interface PayThirteenthDoc extends PayThirteenthInput { employees: PayThirteenthEmployee[]; netCents: number; totalCents: number }
export interface ThirteenthYears { years: number[]; recorded: { payGroup: PayGroup; year: number; id: string; number: string }[] }
/** A recorded payroll run, or 13th-month pay (its period is the year), with net pay still to release. */
export interface RunToRelease { id: string; number: string; kind: 'run' | 'thirteenth'; payGroup: PayGroup; periodStart: string; periodEnd: string; dueCents: number }
export interface ReleaseRow {
  employeeId: string; name: string; netCents: number; paidCents: number; leftCents: number; releasedBy: string | null;
  /** How the employee is paid, and their bank or GCash QR picture's version (null: none), for the release form. */
  payoutMethod: 'cash' | 'bank' | 'gcash'; payoutAccount: string | null; payoutQrVersion: number | null;
}
export interface CaStatus {
  employeeId: string; name: string; active: boolean; outstandingCents: number; installmentCents: number;
  open: { documentId: string; number: string; amountCents: number; installmentCents: number; openCents: number; /** the day it was given */ businessDate: string }[];
  /** Every change to what is owed, oldest first, with what was owed after each (the owner's request, Dec 2026). */
  statement: CaStatementLine[];
  /** Repayments (CAR-) and write-offs (CAW-) still recorded, oldest first, with what was owed right after each. */
  settlements: { documentId: string; number: string; kind: 'repayment' | 'writeoff' | 'payroll'; businessDate: string; amountCents: number; balanceAfterCents: number; /** the advance a repayment was applied to; a payroll's, all it paid */ advanceNumber?: string }[];
}
/** One passbook line of an employee's cash advances: given (+) or taken back (−), and what was owed after. */
export interface CaStatementLine {
  documentId: string | null; number: string; businessDate: string; kind: 'advance' | 'opening' | 'payroll' | 'repayment' | 'writeoff' | 'other';
  givenCents: number; paidCents: number; balanceAfterCents: number; installmentCents?: number; periodStart?: string; periodEnd?: string; advances?: string; note?: string;
}
/** `givenCents`: all advances and opening balances; `paidCents`: all that came back (payroll, paid back, written off). */
export interface CaOwing { employeeId: string; name: string; owedCents: number; givenCents: number; paidCents: number; lastDate: string | null }
export interface ActiveEmployee { id: string; code: string; name: string; costCentre: string }
/** Statutory (STAT): the month's lists, the 1601-C worksheet and the remittance check, worked out by the server. */
export type Scheme = 'SSS' | 'PHIC' | 'HDMF' | 'WTAX';
export interface SchemeCheck {
  scheme: Scheme; label: string; recordedCents: number; remittedCents: number; balanceCents: number; loanRecordedCents: number; loanRemittedCents: number;
  /** What a remittance of the month offers now; for the withholding tax, net of year-end tax refunds. */
  dueCents: number;
  /** Withholding tax only: the month's year-end tax refunds, those not yet taken off, earlier months' excess taken off this month, and this month's excess for the next. */
  refundCents: number; refundOpenCents: number; carriedInCents: number; carriedFrom: string[]; carriedOutCents: number;
  remittances: { id: string; number: string; amountCents: number; month?: string }[];
  cancelledAfter: { id: string; number: string; cancelledAt: string }[]; overRemitted: { employeeId: string; name: string; part?: 'contribution' | 'loan'; cents: number }[];
}
interface StatPerson { employeeId: string; code: string; name: string; idNo: string | null }
export interface StatLoanRow extends StatPerson { loanNo: string; kind: LoanKind; kindLabel: string; totalCents: number }
export interface StatMonth {
  month: string;
  sss: { rows: (StatPerson & { mscCents: number; mpfMscCents: number; eeCents: number; erCents: number; ecCents: number; totalCents: number })[]; totalCents: number };
  phic: { rows: (StatPerson & { basisCents: number; eeCents: number; erCents: number; totalCents: number })[]; totalCents: number };
  hdmf: { rows: (StatPerson & { compensationCents: number; eeCents: number; erCents: number; totalCents: number })[]; totalCents: number };
  sssLoans: { rows: StatLoanRow[]; totalCents: number };
  hdmfLoans: { rows: StatLoanRow[]; totalCents: number };
  tax: {
    employees: number; totalCompensationCents: number; mweBasicCents: number; mwePremiumCents: number; thirteenthMonthCents: number; deMinimisCents: number; eeSharesCents: number;
    otherNonTaxableCents: number; nonTaxableCents: number; taxableCents: number; noTaxWithheldCents: number; taxWithheldCents: number;
    yearEndRefundCents: number; refundCarriedInCents: number; refundCarriedFrom: string[]; taxToRemitCents: number; refundCarriedOutCents: number;
    rows: (StatPerson & { isMwe: boolean; grossCents: number; nonTaxableCents: number; taxableCents: number; taxCents: number; refundCents: number })[];
  };
  check: SchemeCheck[];
  notDeducted: { employeeId: string; name: string; cents: number }[];
}
/** The agencies that take an upload file (STAT), and the employer's number at each. */
export type UploadScheme = 'SSS' | 'PHIC' | 'HDMF';
export interface EmployerNumberRow { scheme: UploadScheme; label: string; employerLabel: string; number: string | null; since: string | null }
/** The exposure report (ACC-05): months since the cut-over with pay but no contribution recorded, with estimates. Posts nothing. */
export interface ExposureMonth { month: string; grossCents: number; eeCents: number; erCents: number; ecCents: number; totalCents: number; monthsLate: number; penaltyCents: number }
export interface ExposureLine {
  employeeId: string; code: string; name: string; scheme: UploadScheme; label: string; switchedOff: boolean;
  months: ExposureMonth[]; eeCents: number; erCents: number; ecCents: number; totalCents: number; penaltyCents: number;
}
export interface Exposure {
  asOf: string; cutoverDate: string | null; from: string | null; to: string | null;
  rates: { scheme: UploadScheme; label: string; monthlyBp: number | null; source: string | null }[];
  lines: ExposureLine[];
  totals: { scheme: UploadScheme; label: string; employees: number; months: number; eeCents: number; erCents: number; ecCents: number; totalCents: number; penaltyCents: number }[];
  notes: string[];
}
export type BookletKind = 'SALES_INVOICE' | 'CR';
export interface Booklet { id: string; kind: BookletKind; atpNo: string; printer: string | null; serialFrom: number; serialTo: number; receivedOn: string; note: string | null; isActive: boolean; version: number }
export interface BookletUsage {
  booklet: Booklet; usedCount: number; cancelledCount: number; lastUsed: number | null; leftCount: number;
  skipped: number[]; skippedCount: number;
  used: { n: number; number: string; status: 'posted' | 'cancelled'; documentId: string | null; docType: string | null }[];
}
export interface BookletInput { kind: BookletKind; atpNo: string; printer?: string; serialFrom: number; serialTo: number; receivedOn: string; note?: string }
export interface RemittanceInput { scheme: Scheme; month: string; cashPlaceId: number; amountCents: number; penaltyCents?: number; reference: string; note?: string }
/** Opening statutory payable (OBST-, stat.opening, PLAN D8 step 3): per employee, what is still to remit for a contribution month. */
export interface OpeningStatEmployee { employeeId: string; sssCents?: number; phicCents?: number; hdmfCents?: number; wtaxCents?: number; sssLoanCents?: number; hdmfLoanCents?: number }
export interface OpeningStatInput { month: string; employees: OpeningStatEmployee[] }
/** Tax registers (TAX): one row per journal on the account, read from the ledger. A cancel is its own negative row (posting 'reversal'). */
export interface TaxJournalRef {
  journalId: string; journalNumber: string; date: string; posting: 'original' | 'reversal'; documentId: string | null; docType: string | null; docTitle: string;
  documentNumber: string | null; documentStatus: 'posted' | 'cancelled' | null;
}
export interface TaxRegisterRow extends TaxJournalRef { formNumber: string | null; customerId: string | null; customerName: string; tin: string | null }
/** A purchases or EWT register row: the supplier on the ledger lines ("… and others" on a JV naming several), or a one-off payee. */
export interface TaxSupplierRow extends TaxJournalRef { supplierId: string | null; supplierName: string; tin: string | null }
export type PurchaseClass = 'capital_goods' | 'goods' | 'services';
export interface PurchaseSums { netCents: number; vatCents: number; totalCents: number }
/** GET /api/tax/registers/purchases: a bill with lines of two classes gives two rows with the same journal; `purchaseClass` null = to classify. */
/** Where a page of a long list sits: `total` rows in all, this page starts at `offset` and holds at most `limit`. */
export interface PageInfo { total: number; offset: number; limit: number }
export interface PurchasesRegister {
  page?: PageInfo;
  from: string; to: string; rows: (TaxSupplierRow & PurchaseSums & { supplierInvoiceNo: string | null; purchaseClass: PurchaseClass | null })[];
  totals: PurchaseSums; byClass: Record<PurchaseClass | 'unclassified', PurchaseSums>; glVatCents: number;
}
/** An EWT class and its ATC; `atc` null with `atcChoices` = the ATC to confirm (individual or company). */
export interface EwtAtc { ewtClass: string | null; atc: string | null; atcChoices: string[] }
export interface EwtRegister {
  page?: PageInfo;
  from: string; to: string; rows: (TaxSupplierRow & EwtAtc & { baseCents: number | null; rateBp: number | null; ewtCents: number })[];
  totals: { baseCents: number; ewtCents: number }; glEwtCents: number; atcToConfirmCount: number;
}
/** GET /api/tax/2307-to-issue: one line per supplier and ATC; `months` are "2026-07", "2026-08", "2026-09". */
export interface CertificatesToIssue {
  year: number; quarter: 1 | 2 | 3 | 4; from: string; to: string; months: string[];
  lines: (EwtAtc & { supplierId: string | null; supplierName: string; tin: string | null; months: { month: string; baseCents: number; ewtCents: number }[]; baseCents: number; ewtCents: number })[];
  totals: { baseCents: number; ewtCents: number };
}
/** GET /api/tax/2550q: each item of the return (amount null where the form has none) and the checks before filing. */
export interface WorksheetCheck { code: string; level: 'error' | 'warning' | 'info'; message: string }
export interface VatWorksheet {
  year: number; quarter: 1 | 2 | 3 | 4; from: string; to: string; returnDue: string; close: { documentId: string; number: string; date: string } | null;
  lines: { key: string; label: string; amountCents: number | null; taxCents: number }[]; checks: WorksheetCheck[];
}
/** GET /api/tax/uncollected-vat (ACC-27): whether the claim is on, the invoices that may be claimed, and the add-backs due. */
export interface UncollectedVat {
  enabled: boolean;
  claimable: { invoiceId: string; invoiceNumber: string; number: string; customerName: string; dueDate: string | null; owedCents: number; vatCents: number }[];
  addBacksDue: { claimId: string; claimNumber: string; invoiceId: string; invoiceNumber: string; customerName: string; paidCents: number; vatCents: number }[];
}
/** SLSP and SAWT data of a quarter: each figure tied to its register or the books, with the difference (0 when they agree). */
export interface TaxTie { key: string; label: string; listCents: number; bookCents: number; differenceCents: number }
export type SaleClass = 'zero_rated' | 'exempt' | 'not_a_sale';
/** GET /api/tax/slsp/sales: one row per customer with a TIN, the customers without one on one line (customerId null). */
export interface SlspSales {
  year: number; quarter: 1 | 2 | 3 | 4; from: string; to: string;
  rows: {
    customerId: string | null; tin: string | null; registeredName: string; address: string | null; exemptCents: number; zeroRatedCents: number;
    vatableCents: number; outputTaxCents: number; grossTaxableCents: number; toClassifyCents: number; customers: number;
  }[];
  totals: { exemptCents: number; zeroRatedCents: number; vatableCents: number; outputTaxCents: number; grossTaxableCents: number; toClassifyCents: number };
  otherIncomeCents: number; ties: TaxTie[]; checks: WorksheetCheck[];
  /** Sales with no output VAT (journal vouchers) and the accountant's class of each; null = to classify. */
  noVatSales: (TaxJournalRef & { customerId: string | null; customerName: string; tin: string | null; amountCents: number; sale: boolean; saleClass: SaleClass | null })[];
}
/** GET /api/tax/slsp/purchases: one row per supplier (or one-off payee), by class. */
export interface SlspPurchases {
  year: number; quarter: 1 | 2 | 3 | 4; from: string; to: string;
  rows: {
    supplierId: string | null; tin: string | null; registeredName: string; address: string | null; exemptCents: number; zeroRatedCents: number; servicesCents: number;
    capitalGoodsCents: number; goodsCents: number; toClassifyCents: number; inputTaxCents: number; grossTaxableCents: number;
  }[];
  totals: { exemptCents: number; zeroRatedCents: number; servicesCents: number; capitalGoodsCents: number; goodsCents: number; toClassifyCents: number; inputTaxCents: number; grossTaxableCents: number };
  ties: TaxTie[]; checks: WorksheetCheck[];
}
/** GET /api/tax/sawt: one row per customer, ATC and 2307 status; `certificate` null = no 2307 recorded (a journal voucher). */
export interface Sawt {
  year: number; quarter: 1 | 2 | 3 | 4; from: string; to: string;
  rows: {
    customerId: string | null; tin: string | null; registeredName: string; atc: string | null; nature: string | null; rateBp: number | null;
    incomePaymentCents: number | null; cwtCents: number; vatWithheldCents: number; certificate: 'received' | 'pending' | null; period: string | null; documents: string[];
  }[];
  totals: { cwtCents: number; vatWithheldCents: number; incomePaymentCents: number };
  inHand: { cwtCents: number; vatWithheldCents: number }; pending: { cwtCents: number; vatWithheldCents: number };
  ties: TaxTie[]; checks: WorksheetCheck[];
}
export interface SalesRegister { page?: PageInfo; from: string; to: string; rows: (TaxRegisterRow & { netCents: number; vatCents: number; totalCents: number })[]; totals: { netCents: number; vatCents: number; totalCents: number }; glVatCents: number }
export interface WithholdingRegister {
  page?: PageInfo;
  from: string; to: string;
  /** `lineNo` names the 2307 (an opening withholding's row, 0 for a collection's); `period` ('2026-Q2') only on an opening's. */
  rows: (TaxRegisterRow & {
    atc: string | null; certificate: 'pending' | 'received' | null; cwtCents: number; vatWithheldCents: number;
    lineNo: number; receivedOn: string | null; opening: boolean; period: string | null;
  })[];
  totals: { cwtCents: number; vatWithheldCents: number }; glCwtCents: number; glVatWithheldCents: number; pendingCount: number;
}
export interface TaxDeadline { form: string; title: string; period: string; periodLabel: string; periodStart: string; periodEnd: string; statutoryDate: string; dueDate: string; status: 'filed' | 'not_yet_filed' | 'late'; reference: string | null; recordedAt: string | null }
export interface VatSummary {
  year: number; quarter: 1 | 2 | 3 | 4; from: string; to: string; returnDue: string; outputVatCents: number; inputVatCents: number; vatWithheldCents: number;
  carryOverCents: number; vatWithheldPendingCents: number; payableCents: number; carryForwardCents: number;
  /** Output and input VAT dated in earlier quarters but not closed with them, included above. */
  earlierOutputVatCents: number; earlierInputVatCents: number;
  /** The quarter's posted VAT close (VATC-), if any. */
  close: { documentId: string; number: string; date: string } | null;
}
/** Money out (AP, EXP, EQ). Suppliers and supplies are PUR's own rows (GET /api/pur/suppliers, /api/pur/supplies). */
export interface SupplierRow { id: string; name: string; tin: string | null; is_vat_registered: number; ewt_class: string | null; payment_terms_days: number | null }
export interface SupplyRow { id: string; name: string; category: 'materials' | 'ready_made' }
/** Suppliers and the supplies catalogue as PUR keeps them (GET /api/pur/suppliers?status=, /api/pur/supplies?status=): the whole row, with its version for If-Match. */
export type PurStatus = 'active' | 'inactive' | 'all';
export interface SupplierRecord extends SupplierRow { registered_name: string; sworn_declaration_until: string | null; legacy_id: string | null; is_active: number; version: number }
export interface SupplierBody {
  name: string; registeredName: string; tin: string | null; isVatRegistered: boolean; ewtClass: string | null; swornDeclarationUntil: string | null; paymentTermsDays: number | null; legacyId: string | null;
}
export interface SupplierContact { id: string; supplier_id: string; name: string; role: string | null; phone: string | null; email: string | null }
export interface ContactBody { name: string; role: string | null; phone: string | null; email: string | null }
export type SupplyUnit = 'yard' | 'meter' | 'kg' | 'liter' | 'roll' | 'pc';
export interface SupplyRecord extends SupplyRow {
  unit: SupplyUnit; is_active: number; version: number; purchase_cost_cents: number; purchase_cost_source: 'bill' | 'po' | 'catalogue';
  purchase_cost_source_number: string | null; purchase_cost_source_date: string | null;
}
export interface SupplyBody { name: string; unit: SupplyUnit; category: 'materials' | 'ready_made' }
/** A purchase order line with what posted receiving reports have received (GET /api/pur/purchase-orders/:id and /open). */
export interface PoLineStatus { lineNo: number; supplyId: string; supplyName: string; unit: SupplyUnit; orderedQty: number; receivedQty: number; remainingQty: number; unitCostCents: number }
export interface PoStatus {
  id: string; number: string; status: 'posted' | 'cancelled'; date: string; totalCents: number; expectedDate: string | null; supplierId: string; supplierName: string; lines: PoLineStatus[];
  /** One order's own page only: its receiving reports, each with the bill recorded for it. */
  deliveries?: { id: string; number: string; date: string; status: 'posted' | 'cancelled'; bill: BillPaid | null }[];
  /** One order's own page only: the purchase request it was made from. */
  request?: { id: string; number: string } | null;
  /** One order's own page only: what recorded supplier advances paid on it. */
  advancedCents?: number;
}
export interface RrDetail {
  id: string; number: string; status: 'posted' | 'cancelled'; date: string; poId: string; poNumber: string; supplierId: string; supplierName: string;
  lines: { lineNo: number; poLineNo: number; supplyId: string; supplyName: string; unit: SupplyUnit; qty: number }[];
  /** The recorded supplier bill for these goods, if any. */
  bill: BillPaid | null;
}
/** A recorded supplier bill with what is still owed on it (0: paid) and its due date (the owner's request, Nov 2026). */
export interface BillPaid { id: string; number: string; owedCents?: number; dueDate?: string }
/** Whether a purchase order's bills are paid: how many bills, what is still owed on them, and whether any is overdue. */
export interface PoPayment { bills: number; owedCents: number; overdue: boolean; nextDue: string | null }
export interface SupplierPo { id: string; number: string; status: 'posted' | 'cancelled'; date: string; totalCents: number; expectedDate: string | null; fullyReceived: boolean; advancedCents: number }
export interface SupplierRr { id: string; number: string; status: 'posted' | 'cancelled'; date: string; poId: string; poNumber: string }
/** GET /api/inv/count-sheet?format=json: the active supplies of a category and the cost each is valued at on the count date. */
export interface SheetSupply {
  supplyId: string; name: string; unit: 'yard' | 'meter' | 'kg' | 'roll' | 'pc'; milliUnits: boolean;
  defaultCostCents: number; costSource: 'bill' | 'po' | 'catalogue'; costSourceNumber: string | null; costSourceDate: string | null;
}
export interface CountSheet { category: 'materials' | 'ready_made'; date: string; supplies: SheetSupply[] }
export interface ExpCategory { id: number; code: string; name: string; defaultEwtClass: string | null }
/**
 * GET /api/ap/suppliers/:id: a supplier's bills (with the advances applied on each and what is still owed), payments and
 * advances (with what is still open on each), the AP balance (2101) and the advances open (1230), all from the ledger.
 */
export interface ApLedger {
  supplierId: string; supplierName: string; balanceCents: number; advancesCents: number;
  bills: {
    id: string; docType?: 'ap.bill' | 'ap.opening'; number: string; status: 'posted' | 'cancelled'; date?: string; supplierInvoiceNo: string; dueDate: string; payableCents: number; owedCents: number;
    advanceCents?: number; paidCents?: number;
  }[];
  payments?: { id: string; number: string; status: 'posted' | 'cancelled'; date: string; totalCents: number; bills: { billNumber: string; amountCents: number }[] }[];
  advances: {
    id: string; number: string; status: 'posted' | 'cancelled'; date: string; purchaseOrderNumber: string | null; amountCents: number; ewtCents: number; cashCents: number;
    appliedCents: number; returnedCents: number; openCents: number; bills: { billId: string; billNumber: string; amountCents: number }[]; returns: { id: string; number: string; amountCents: number }[];
  }[];
}
/** GET /api/ap/suppliers: every supplier with something owed or an advance open; `netCents` = owed less the advances. */
export interface ApBalance { supplierId: string; supplierName: string; balanceCents: number; advancesCents: number; netCents: number }
/** The purchasing lists' rows (GET /api/pur/list/<kind>, 26 Oct 2026): the document list's rows with what each row shows. */
export interface PurRequestListRow extends DocHeader {
  state: PurchaseRequestStatus['state']; purpose: string; requestedByName: string; neededBy: string | null; supplierName: string | null; lineCount: number;
  usedBy: PurchaseRequestStatus['usedBy']; late: boolean;
}
export interface PoListRow extends DocHeader {
  supplierName: string; expectedDate: string | null; requestId: string | null; requestNumber: string | null;
  orderedQty: number; receivedQty: number; toReceiveCents: number; deliveries: number; billed: number; late: boolean;
  payment?: PoPayment | null;
}
export interface RrListRow extends DocHeader { supplierName: string; poId: string; poNumber: string; lines: number; qty: number; valueCents: number; bill: BillPaid | null }
type CountCents = { count: number; cents: number };
export interface PurListSummary {
  request: { waiting: CountCents; approved: CountCents; rejected: CountCents; used: CountCents };
  po: { open: number; toReceiveCents: number; late: number; toBill: number; monthCents: number };
  rr: { month: number; monthCents: number; toBill: number; toBillCents: number; ordersWaiting: number };
}
/** A purchase request (PRQ-) and where it stands: waiting for a decision, approved, rejected, used by an order or a voucher, or cancelled. */
export interface PurchaseRequestStatus {
  id: string; number: string; date: string; status: 'posted' | 'cancelled'; state: 'waiting' | 'approved' | 'rejected' | 'used' | 'cancelled'; totalCents: number;
  purpose: string; neededBy: string | null; supplierId: string | null; supplierName: string | null; note: string | null; requestedBy: string; requestedByName: string;
  decision: { decision: 'approved' | 'rejected'; note: string | null; userName: string; at: string } | null;
  usedBy: { id: string; number: string; docType: 'pur.po' | 'exp.voucher' } | null;
  lines: { lineNo: number; supplyId: string | null; supplyName: string | null; unit: SupplyUnit | null; description: string; qty: number; unitCostCents: number }[];
  /** GET one only: whether this user may approve or reject it now. */
  mayDecide?: boolean;
}
/** GET /api/ap/overview: what waits at each step of a purchase (order → receive → bill → pay), and this month's costs NET of VAT. */
export interface PurchasesOverview {
  today: string; month: string; advancesCents: number;
  requests: { id: string; number: string; date: string; state: 'waiting' | 'approved'; purpose: string; requestedByName: string; totalCents: number; neededBy: string | null }[];
  toReceive: { id: string; number: string; date: string; expectedDate: string | null; supplierId: string; supplierName: string; remainingCents: number; late: boolean }[];
  toBill: { id: string; number: string; date: string; supplierId: string; supplierName: string; poId: string; poNumber: string; receivedCents: number }[];
  toPay: { id: string; number: string; docType: string; supplierId: string; supplierName: string; dueDate: string; balanceCents: number; overdue: boolean; dueThisWeek: boolean }[];
  spending: { name: string; billsCents: number; vouchersCents: number }[];
}
/** GET /api/acc/opening, what an opening document's form needs: the cut-over date it is dated, and the close once done. */
export type OpeningStatus = Pick<OpeningState, 'cutoverDate' | 'closed'>;
export interface EqPerson { id: string; name: string; isStockholder: boolean; isOfficer: boolean; position: string | null }
/** GET /api/settings: each dated setting with the value in force today and every version, newest first. */
export interface SettingVersion { id: number; key: string; effectiveFrom: string; value: unknown; reason: string; createdAt: string; createdBy: string | null }
export interface Setting { key: string; label: string; current: unknown; versions: SettingVersion[] }
/** Users and roles (SEC, owner only): GET /api/users and GET /api/roles. */
export interface UserRow { id: string; username: string; displayName: string; isActive: boolean; mustChangePassword: boolean; roles: string[] }
export interface RoleGrid { roles: string[]; permissions: { key: string; module: string; label: string; roles: string[] }[] }
/** The chart of accounts as GET /api/acc/accounts returns it, in code order. `balanceCents` is debit-positive. */
export interface CoaAccount {
  id: number; code: string; name: string; type: Account['type']; normalSide: 'debit' | 'credit'; roleKey: string | null; partyType: PartyType | null;
  isHeader: boolean; isCashPlace: boolean; isReserved: boolean; isActive: boolean; version: number; balanceCents: number;
}
export interface NewAccountBody { code: string; name: string; type: Account['type']; normalSide?: 'debit' | 'credit'; partyType?: PartyType }

/** Chart of accounts (ACC), for pickers. `partyType`: the subledger a line on the account names; 'free' takes any, or none. */
export type PartyType = 'customer' | 'supplier' | 'employee' | 'officer' | 'stockholder' | 'loan' | 'asset' | 'free';
export interface Account { id: number; code: string; name: string; type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'; partyType: PartyType | null; isHeader: boolean; isCashPlace: boolean; isReserved: boolean; isActive: boolean }
/** GET /api/pur/suppliers (the same rows as SupplierRow). */
export type Supplier = SupplierRow;
/** The loan register (LOAN): what is owed comes from the ledger; `nextDue` is null once paid off or cancelled. */
export interface LoanRow {
  id: string; number: string; status: 'posted' | 'cancelled'; lender: string; kind: 'loan' | 'equipment'; principalCents: number; balanceCents: number; instalments: number;
  dateReceived?: string; rateBp?: number; termMonths?: number; principalPaidCents?: number; interestPaidCents?: number; reference?: string | null;
  /** What the lender forgave (LFGV-): balance = principal − paid − forgiven principal. */
  principalForgivenCents?: number; interestForgivenCents?: number;
  nextDue: { instalmentNo: number; dueDate: string; principalCents: number; interestCents: number } | null;
}
/** An FA- purchase whose financed part no loan has taken over yet. */
export interface FinancedPurchase { id: string; number: string; date: string; description: string; supplierName: string; lender: string; financedCents: number }
export interface AssetClass { code: string; name: string; defaultLifeMonths: number | null }
export type AssetStatus = 'in service' | 'fully depreciated' | 'disposed' | 'cancelled';
/** GET /api/fa/assets: the register; every figure but the description and class comes from the ledger and the documents. */
export interface AssetRow {
  id: string; number: string; description: string; className: string; status: AssetStatus;
  acquiredOn?: string; costCents?: number; residualCents?: number; lifeMonths?: number; monthlyChargeCents?: number; accumulatedCents?: number; bookValueCents?: number; location?: string | null;
}
/** GET /api/fa/assets/:id: the register row with its depreciation from the recorded runs, its documents and the months with no charge. */
export interface AssetPage extends Required<AssetRow> {
  disposal: string | null;
  depreciation: { month: string; documentId: string; documentNumber: string; chargeCents: number; accumulatedCents: number }[];
  missingMonths: string[];
  documents: { docType: string; id: string; number: string; date: string; status: 'posted' | 'cancelled' }[];
}
/** GET /api/fa/depreciation-gaps: months before this one in which an asset in service was not charged. */
export interface DepreciationGaps { thisMonth: string; lastRunMonth: string | null; months: string[] }

/** GET /api/eq/people?all=1: the register of stockholders and officers. */
export interface EqPersonRecord extends EqPerson { shares: number | null; isActive: boolean; version: number }
/** GET /api/eq/balances: what each person owes the company, is owed, and still owes on a stock subscription. */
export interface EqBalance { personId: string; dueFromCents: number; dueToCents: number; unpaidSubscriptionCents: number }
/** GET /api/eq/people/:id/owner-money and /officer-transactions: `kind` is the classification, or taken | returned | repaid_to_officer; `note` the note or purpose. */
export interface EqDocument { id: string; number: string; date: string; status: 'posted' | 'cancelled'; amountCents: number; accountName: string; kind: string; note: string | null }
/** GET /api/eq/people/:id/ledger: `netCents` is what they owe the company less what it owes them; amounts on lines are debit-positive. */
export interface EqLedger {
  person: EqPersonRecord; dueFromCents: number; dueToCents: number; netCents: number;
  lines: { date: string; journalNumber: string; documentNumber: string | null; accountCode: string; accountName: string; memo: string; amountCents: number; netCents: number }[];
}

/** GET /api/loan/loans/:id: the register row with its schedule (and the payment on each paid instalment) and the loan ledger. */
export interface LoanDetail extends LoanRow {
  /**
   * `paidBy`: the document that settled it (the payment that finished it, or the forgiveness of its rest). A part-paid
   * instalment keeps `paidBy` null and shows what is still due. `forgivenBy` and its amounts only when the lender forgave the rest.
   */
  schedule: { instalmentNo: number; dueDate: string; principalCents: number; interestCents: number; paidBy: string | null;
    paidPrincipalCents?: number; paidInterestCents?: number; remainingPrincipalCents?: number; remainingInterestCents?: number;
    forgivenBy?: string; forgivenPrincipalCents?: number; forgivenInterestCents?: number }[];
  ledger: { date: string; journalNumber: string; documentNumber: string | null; memo: string; amountCents: number; balanceCents: number }[];
}
/** GET /api/loan/loans/:id/payments. */
export interface LoanPayment { id: string; number: string; date: string; status: 'posted' | 'cancelled'; instalmentNo: number; principalCents: number; interestCents: number; totalCents: number; note: string | null }
/** GET /api/loan/late: an instalment past its due date with no recorded payment. */
/** `principalCents` and `interestCents`: what is still due on it; `partPaidCents`: what part payments already covered. */
export interface LateInstalment { loanId: string; loanNumber: string; lender: string; instalmentNo: number; dueDate: string; principalCents: number; interestCents: number; partPaidCents?: number; daysLate: number }

/** GET /api/szr/overview (PLAN E8): every set with who has it, the overdue ones and the last returns. */
export interface SizerHolder { loanId: string; loanVersion: number; customerId: string; customerName: string; dateOut: string; expectedReturnDate: string; daysOverdue: number }
export interface SizerSet { id: string; code: string; garmentType: string; sizesIncluded: string; status: 'in shop' | 'lent' | 'lost or damaged'; version: number; holder: SizerHolder | null }
export interface SizerReturned { loanId: string; setCode: string; garmentType: string; customerName: string; dateOut: string; expectedReturnDate: string; returnedDate: string; conditionOnReturn: string }
export interface SizerBoard { today: string; sets: SizerSet[]; overdue: SizerSet[]; returned: SizerReturned[] }
/** Backups (BAK). The status's `runs` are the server's bak_runs rows as stored. */
export type BackupTier = 'snapshot' | 'daily' | 'monthly' | 'yearly';
export type BackupSource = 'local' | 'offsite';
export interface BackupSettings { backupDir: string; offsiteDir: string | null; recipients: string[]; version: number }
export interface BackupRun {
  id: string; started_at: string; finished_at: string; reason: 'schedule' | 'manual' | 'pre_update'; tier: BackupTier; status: 'ok' | 'failed';
  file: string | null; bytes: number | null; offsite: number; error: string | null;
}
export interface BackupStatus {
  settings: BackupSettings; issues: Issue[]; lastOk: { at: string; file: string; tier: BackupTier } | null; stale: boolean; kept: Record<BackupTier, number>;
  lastOffsiteAt: string | null; lastDrillAt: string | null; usb: Record<'A' | 'B', string | null>; pendingRestore: { id: string; file: string; requestedAt: string } | null; runs: BackupRun[];
}
export interface BackupMade { file: string; tier: BackupTier; bytes: number; offsite: boolean; offsiteError: string | null }
export interface BackupFile { source: BackupSource; file: string; at: string; tier: BackupTier; bytes: number }
/** Customer emails (COM). The App Password is write-only: the server says only whether one is saved. */
export type EmailTemplate = 'job_order_created' | 'job_order_ready' | 'claimed' | 'statement' | 'payslip' | 'online_order' | 'payment_due';
export type BulkStatementRow = { customerId: string; customerName: string; balanceCents: number; email: string | null;
  reason?: string; lastStatementEmailedAt: string | null };
export type BulkStatements = { date: string; eligible: BulkStatementRow[]; excluded: BulkStatementRow[] };
/** Customer emails, or payslip emails to employees (a payslip row shows the recipient and the pay period, never an amount). */
export type EmailKind = 'customer' | 'payslip';
export interface EmailSettings { sendingOn: boolean; host: string; port: number; user: string; senderName: string; senderAddress: string; version: number; appPasswordSet: boolean; missing: string[] }
export interface EmailSettingsInput { sendingOn: boolean; host: string; port: number; user: string; senderName: string; senderAddress: string; appPassword?: string }
export interface OutboxRow {
  id: string; template: EmailTemplate; kind: EmailKind; customerId: string | null; employeeId: string | null; customerName: string; toAddress: string; documentId: string | null; documentNumber: string | null;
  periodFrom: string | null; periodTo: string | null; subject: string; body: string; attachmentName: string | null; status: 'queued' | 'sent' | 'failed';
  attempts: number; nextAttemptAt: string; lastError: string | null; createdAt: string; sentAt: string | null;
}
export interface Outbox { rows: OutboxRow[]; counts: Record<'queued' | 'sent' | 'failed', number> }
/** The old-data importer (PLAN E13 MIG-01), as /api/mig reports it. */
export type MigRowType = 'customer' | 'measurement' | 'employee' | 'piece_rate' | 'sizer_set' | 'unknown';
export type MigRowStatus = 'valid' | 'needs_review' | 'accepted' | 'merged' | 'excluded';
export interface MigUpload { id: string; filename: string; uploadedAt: string; uploadedBy: string; status: 'staged' | 'dry_run_passed' | 'committed' }
export interface MigUploaded { uploadId: string; totalRows: number; needsReview: number }
/** A row of the review: the old sheet's cells (`raw`), the problems in the server's words, and the fix if one was made. */
export interface MigRow {
  id: string; rowNumber: number; rowType: MigRowType; status: MigRowStatus; raw: Record<string, string>; issues: string[];
  manualData: Record<string, string | number> | null; legacyId: string | null; rateCents: number | null; mergeIntoRowId: string | null;
}
/** One payroll of an employee's history; `kind` thirteenth is their 13th-month pay. */
export interface PayHistoryRow {
  id: string; kind: 'run' | 'thirteenth'; number: string; payDate: string; periodStart: string; periodEnd: string;
  grossCents: number; netCents: number; paidCents: number; leftCents: number; releases: { id: string; number: string; date: string; amountCents: number }[];
}
/** One figure a price list upload will change; `fromCents` null: there is none yet. */
export interface PlannedChange { item: string; what: string; row: number; fromCents: number | null; toCents: number }
export interface DryRunResult {
  success: true;
  /** What the price list rows will change on the items they name. */
  priceList?: { newItems: string[]; rates: PlannedChange[]; prices: PlannedChange[]; unchanged: number;
    zeroKept: { item: string; what: string; row: number; keptCents: number }[]; clashes: { item: string; what: string; rows: number[]; usedRow: number }[] };
  counts: {
    customers: number; measurements: number; employees: number; pieceRates: number; sizerSets?: number; excluded: number; merged: number; total: number;
    /** What the bulk choices for MANUAL size rows will make: customers, groups, and wearers. */
    newCustomers?: number; newGroups?: number; wearers?: number;
  };
  checksums: {
    customer: { sha256: string }; measurement: { sha256: string; cellTenths: number }; employee: { sha256: string; rateCents: number }; pieceRate: { sha256: string; rateCents: number }; sizerSet?: { sha256: string };
  };
}
/** A MANUAL size row's one customer with the same name, offered to accept. */
export interface MigSizeSuggestion { rowId: string; customerId: string; code: string; name: string }
/** Where MANUAL size rows are put in bulk: each its own customer, or wearers of one customer (in a group of it, or a new group). */
export type MigAssignBody = { rowIds: string[]; mode: 'own' } | { rowIds: string[]; mode: 'under'; customerId: string; groupId?: string; newGroupName?: string };
export interface MigAssigned { success: true; assigned: number; skipped: { rowId: string; rowNumber: number; reason: string }[] }
export interface MigEmployeeFix { rowId: string; payType?: 'daily' | 'piece' | 'monthly'; rateCents?: number }
export interface CustomerGroup { id: string; name: string; is_active: number }
export type MigCommitKind = 'customer' | 'group' | 'wearer' | 'measurement' | 'employee' | 'piece_rate' | 'sizer_set';
/** What a commit made. `excluded` and `merged` are only in the answer to the commit itself, not in the later look-up. */
export interface MigCommitResult { counts: Record<Exclude<MigCommitKind, 'sizer_set'>, { imported: number; alreadyImported: number }> & { sizer_set?: { imported: number; alreadyImported: number } }; measurementCellTenths: number; excluded?: number; merged?: number }
/** What a backup holds, found by opening it with a recovery key. A restore check adds `stagedId` and the live data's audit head. */
export interface BackupCheck {
  file: string; madeAt: string | null; tier: BackupTier | null; sidecar: 'matches' | 'missing'; toApply: string[]; audit: { seq: number } | null;
  lastAuditAt: string | null; trialBalance: { totalDebitCents: number; totalCreditCents: number }; lastBusinessDate: string | null; postedDocuments: number;
  drill?: 'passed'; stagedId?: string; live?: { auditSeq: number; lastAuditAt: string };
  /** A restore check: per document series, the last number in the live data and in the backup; `reused` numbers would be issued again. */
  series?: { series: string; liveLast: string | null; backupLast: string | null; reused: number }[];
  /** The attached files the copy names; `missing` and `changed` ones are not in the backup as they were. */
  attachments?: { files: number; bytes: number; missing: string[]; changed: string[] };
}
/** GET /api/acc/opening: the cut-over date, 3900 (debit-positive), the trial balance on the cut-over date, every opening document, the control checks and the close. */
export interface OpeningState {
  cutoverDate: string | null;
  openingEquityCents: number;
  trialBalance: { asOf: string; totalDebitCents: number; totalCreditCents: number; balanced: boolean } | null;
  documents: { id: string; docType: string; number: string; businessDate: string; status: 'posted' | 'cancelled'; totalCents: number; summary: string }[];
  checks: { code: string; name: string; partyType: string; controlCents: number; partiesCents: number; ok: boolean }[];
  /** Accounts an OB- line may open. */
  accounts: { id: number; code: string; name: string; isCashPlace: boolean; needsStockholder: boolean }[];
  closed: { cutoverDate: string; closedAt: string; closedBy: string; closedByName: string; totalDebitCents: number; totalCreditCents: number } | null;
}
/** GET /api/acc/month-end?month=: the month-end checklist (PLAN D8), each item read from the app. */
export type MonthEndState = 'done' | 'not_done' | 'not_needed';
export interface MonthEndItem { key: string; title: string; state: MonthEndState; detail: string; href: string; linkLabel: string; rows: { label: string; state: MonthEndState; detail: string }[] }
export interface MonthEndSignoff { id: number; month: string; signedAt: string; signedBy: string; signedByName: string; note: string }
export interface MonthEndChecklist {
  month: string; asOf: string; over: boolean; canSignOff: boolean; items: MonthEndItem[];
  signoff: (MonthEndSignoff & { items: { key: string; state: MonthEndState; detail: string }[] }) | null;
  earlierSignoffs: MonthEndSignoff[];
  /** Documents dated in the month that were recorded or cancelled after the newest sign-off; null while the month is not signed. */
  changedAfterSignoff: { count: number; documents: { number: string; title: string; date: string; action: 'recorded' | 'cancelled'; at: string }[] } | null;
}
/** BIR payments (BIRP-): the return, and the posted payments a worksheet counts. */
export type BirForm = '2550Q' | '0619-E' | '1601-EQ' | '1702Q' | '1702';
export interface BirPaymentLine { id: string; number: string; date: string; period: string; reference: string; amountCents: number; penaltyCents: number }
/** The EWT of a period by ATC (per EWT class while the ATC is to confirm). */
export type EwtAtcLine = EwtAtc & { baseCents: number; ewtCents: number };
/** GET /api/tax/0619e?month=: month 1 or 2 of a quarter. */
/** What the opening tax payables (OBTP-) left to pay with a return of a period before the cut-over date. */
export interface OpenedReturns { openingCents: number; openings: { documentId: string; number: string; form: string; period: string }[] }
export interface EwtMonthWorksheet extends OpenedReturns {
  month: string; label: string; from: string; to: string; returnDue: string; atcs: EwtAtcLine[]; totals: { baseCents: number; ewtCents: number };
  dueCents: number; payments: BirPaymentLine[]; paidCents: number; leftCents: number; checks: WorksheetCheck[];
}
/** GET /api/tax/1601eq?year&quarter=: the quarter less its 0619-E payments, and the QAP. */
export interface EwtQuarterWorksheet extends OpenedReturns {
  year: number; quarter: 1 | 2 | 3 | 4; period: string; from: string; to: string; months: string[]; returnDue: string; atcs: EwtAtcLine[]; totals: { baseCents: number; ewtCents: number };
  remittances: { month: string; label: string; payments: BirPaymentLine[]; paidCents: number }[]; remittedCents: number;
  dueCents: number; payments: BirPaymentLine[]; paidCents: number; leftCents: number;
  qap: (EwtAtc & { supplierId: string | null; tin: string | null; registeredName: string; baseCents: number; rateBp: number | null; ewtCents: number })[];
  checks: WorksheetCheck[];
}
/** The income tax settings (dated): the regular rate, the MCIT rate, and the year operations began (MCIT from its 4th year after). */
export interface IncomeTaxSettingsValue { regularRateBp: number; mcitRateBp: number; operationsBeganYear: number | null }
export interface IncomeTaxSettings extends IncomeTaxSettingsValue { id: number; effectiveFrom: string; reason: string; createdAt: string; createdBy: string | null; confirmed: boolean }
/** GET /api/tax/1702q?year&quarter=: the year to date in whole pesos, the tax, the credits, and what is left to pay. */
export interface IncomeTaxWorksheet {
  year: number; quarter: 1 | 2 | 3; period: string; from: string; to: string; returnDue: string | null;
  settings: IncomeTaxSettings; mcitApplies: boolean | null; basis: 'regular' | 'mcit';
  lines: { key: string; label: string; cents: number }[];
  taxDueCents: number; payableCents: number;
  opening: { documentId: string; number: string; date: string } | null; openingCents: number;
  dueCents: number; payments: BirPaymentLine[]; paidCents: number; leftCents: number;
  checks: WorksheetCheck[];
}
/** The deductions a year's 1702-RT takes (dated, per year): itemized by default until the accountant confirms, or the 40% OSD. */
export type DeductionMethod = 'itemized' | 'osd';
export interface DeductionSetting {
  id: number | null; year: number; method: DeductionMethod; effectiveFrom: string | null; reason: string | null; createdAt: string | null; createdBy: string | null; confirmed: boolean;
}
type DocRef = { documentId: string; number: string; date: string };
/** GET /api/tax/1702rt?year=: the year in whole pesos, the tax, the credits, payable or carried over; the provision, settlement and 1702 payments. */
export interface AnnualIncomeTaxWorksheet {
  year: number; from: string; to: string; returnDue: string | null;
  settings: IncomeTaxSettings; mcitApplies: boolean | null; basis: 'regular' | 'mcit'; deduction: DeductionSetting;
  lines: { key: string; label: string; cents: number }[];
  itemizedDeductionsCents: number; osdCents: number; taxDueCents: number; payableCents: number; provisionCents: number;
  quarterlyPayments: BirPaymentLine[];
  provision: (DocRef & { amountCents: number }) | null; settlement: (DocRef & { payableCents: number; carryOverCents: number }) | null; opening: DocRef | null;
  dueCents: number; payments: BirPaymentLine[]; paidCents: number; leftCents: number;
  checks: WorksheetCheck[];
}
/** GET /api/tax/1604e?year=: the alphalist per payee and ATC, and its tie-out to the four quarters. */
export interface EwtAnnualReturn {
  year: number; from: string; to: string; returnDue: string | null;
  alphalist: (EwtAtc & { supplierId: string | null; tin: string | null; registeredName: string; rateBp: number | null; quarters: [number, number, number, number]; baseCents: number; ewtCents: number })[];
  totals: { baseCents: number; ewtCents: number };
  quarters: { quarter: 1 | 2 | 3 | 4; period: string; qapCents: number; worksheetCents: number; registerCents: number; glCents: number; tied: boolean; dueCents: number; remittedCents: number; paidCents: number; leftCents: number }[];
  quartersCents: number; registerCents: number; glCents: number; tied: boolean; checks: WorksheetCheck[];
}
/** A year's annual report URL; with &format=csv the same URL downloads it for Excel. */
export const taxYearPath = (report: '1702rt' | '1604e', year: number) => `/api/tax/${report}?${new URLSearchParams({ year: String(year) })}`;
/** A tax register's URL; with &format=csv the same URL downloads it for Excel. */
/** `page`: a page of the rows (the screens ask for one; the Excel file, which has no page, gets every row). */
export const taxRegisterPath = (register: 'sales' | 'withholding-received' | 'purchases' | 'ewt', from: string, to: string, page?: { limit: number; offset: number }) =>
  `/api/tax/registers/${register}?${new URLSearchParams({ from, to, ...(page ? { limit: String(page.limit), offset: String(page.offset) } : {}) })}`;
/** A quarter's tax report URL; with &format=csv the same URL downloads it for Excel. */
export const taxQuarterPath = (report: '2307-to-issue' | '2550q' | '1601eq' | '1702q' | 'slsp/sales' | 'slsp/purchases' | 'sawt', year: number, quarter: number) => `/api/tax/${report}?${new URLSearchParams({ year: String(year), quarter: String(quarter) })}`;
/** The 0619-E worksheet's URL (month like 2026-07); with &format=csv it downloads for Excel. */
export const ewtMonthPath = (month: string) => `/api/tax/0619e?${new URLSearchParams({ month })}`;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export function createApi(fetchImpl: Fetch = (url, init) => fetch(url, init)) {
  let csrf = '';
  let onSignedOut: (e: ApiError) => void = () => {};

  /** A Blob body (an attachment) is sent as it is; anything else as JSON. */
  async function call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    if (method !== 'GET') headers['x-csrf-token'] = csrf;
    const raw = typeof Blob !== 'undefined' && body instanceof Blob;
    if (body !== undefined) headers['content-type'] = raw ? 'application/octet-stream' : 'application/json';
    const sent = body === undefined || raw ? undefined : JSON.stringify(body);
    // The same save tried again after its answer was lost goes with the same key, so the server gives back what it recorded.
    const attempt = headers['idempotency-key'] ? `${method} ${path} ${sent ?? ''}` : null;
    if (attempt) headers['idempotency-key'] = lostAnswers.keyFor(attempt, headers['idempotency-key']!);
    let res: Response;
    try {
      res = await fetchImpl(path, { method, headers, body: raw ? body : sent, credentials: 'same-origin' });
    } catch {
      if (!attempt) throw new ApiError('OFFLINE', 'Cannot reach the server. Check the connection and try again.', 0);
      lostAnswers.remember(attempt, headers['idempotency-key']!);
      throw new ApiError('OFFLINE', 'The connection dropped, so this may or may not have gone through. Press the button again when you are back online: it will not record twice.', 0);
    }
    if (attempt) lostAnswers.forget(attempt);
    const data = (await res.json().catch(() => null)) as { code?: string; message?: string; details?: unknown } | null;
    if (res.ok) return data as T;
    const e = new ApiError(data?.code ?? `HTTP_${res.status}`, data?.message ?? 'Something went wrong. Please try again.', res.status, data?.details);
    if (e.code === 'AUTH_REQUIRED' || e.code === 'PASSWORD_CHANGE_REQUIRED') onSignedOut(e);
    // An ERP screen opened on the website's address (an old tab, a phone's saved icon): the same page on the ERP's own.
    const erpUrl = e.code === 'ERP_ADDRESS' ? (e.details as { erpUrl?: string } | undefined)?.erpUrl : undefined;
    if (erpUrl && typeof window !== 'undefined' && !isWebsitePage(window.location.pathname)) window.location.replace(`${erpUrl}${window.location.pathname}${window.location.search}`);
    throw e;
  }
  const keep = <T extends { csrfToken: string }>(r: T) => ((csrf = r.csrfToken), r);
  const doc = (type: string, rest = '') => `/api/docs/${encodeURIComponent(type)}${rest}`;
  const one = (type: string, id: string, rest = '') => doc(type, `/${encodeURIComponent(id)}${rest}`);
  const idem = (key: string) => ({ 'idempotency-key': key });
  const customer = (id: string, rest: string) => `/api/col/customers/${encodeURIComponent(id)}/${rest}`;
  const qs = (id: string, rest: string) => `/api/qs/sales/${encodeURIComponent(id)}/${rest}`;
  const prdJob = (id: string, rest = '') => `/api/prd/jobs/${encodeURIComponent(id)}${rest}`;
  const emp = (id: string, rest = '') => `/api/emp/employees/${encodeURIComponent(id)}${rest}`;
  const version = (v: number) => ({ 'if-match': String(v) });

  return {
    /** Called when the session ended or a new password is required, so the app can show the right screen. */
    onSignedOut: (fn: (e: ApiError) => void) => void (onSignedOut = fn),
    setupStatus: () => call<{ needsFirstOwner: boolean }>('GET', '/api/setup/status'),
    firstOwner: (b: { username: string; displayName: string; password: string; freshPriceList?: boolean }) => call<{ csrfToken: string }>('POST', '/api/setup/first-owner', b).then(keep),
    login: (username: string, password: string) => call<{ csrfToken: string }>('POST', '/api/auth/login', { username, password }).then(keep),
    me: () => call<Me>('GET', '/api/auth/me').then(keep),
    logout: () => call<unknown>('POST', '/api/auth/logout'),
    /** Phone notifications (PUSH): the shop's public key, and turning them on or off for this phone. */
    pushKey: () => call<{ publicKey: string; phones: number }>('GET', '/api/push/key'),
    pushSubscribe: (body: { endpoint: string; keys: { p256dh: string; auth: string }; device: string }) => call<{ on: boolean; phones: number }>('POST', '/api/push/subscribe', body),
    pushUnsubscribe: (endpoint: string) => call<{ on: boolean; phones: number }>('POST', '/api/push/unsubscribe', { endpoint }),
    pushTest: () => call<{ sent: number; phones: number }>('POST', '/api/push/test', {}),
    changePassword: (currentPassword: string, newPassword: string) => call<unknown>('POST', '/api/auth/change-password', { currentPassword, newPassword }),
    /** The password again, for changes that need a fresh one (good for 5 minutes). */
    stepUp: (password: string) => call<{ ok: true }>('POST', '/api/auth/step-up', { password }),
    companyProfile: () => call<CompanyProfile>('GET', '/api/prt/company-profile'),
    companyProfileHistory: () => call<CompanyProfile[]>('GET', '/api/prt/company-profile/history'),
    saveCompanyProfile: (value: Omit<CompanyProfile, 'version' | 'supersededAt'>, version: number) => call<CompanyProfile>('PUT', '/api/prt/company-profile', value, { 'if-match': String(version) }),
    looseLeafSettings: () => call<{ looseLeafPaper: 'a4' | 'long' }>('GET', '/api/prt/settings'),
    saveLooseLeafPaper: (paper: 'a4' | 'long') => call<{ looseLeafPaper: 'a4' | 'long' }>('PUT', '/api/prt/settings/loose-leaf-paper', { paper }),
    bookPrintStatus: (year: number) => call<{ year: number; books: { book: string; title: string; lastPage: number }[] }>('GET', `/api/prt/books/status?year=${year}`),
    printableTypes: () => call<PrintableType[]>('GET', '/api/prt/printable-types'),
    printerTestPack: () => call<PrinterTestPack>('GET', '/api/prt/test-pack'),
    print2307: (year: number, quarter: number, supplierId?: string) => call<{ html: string; pages: number }>('GET',
      `/api/prt/2307?${new URLSearchParams({ year: String(year), quarter: String(quarter), ...(supplierId ? { supplierId } : {}) })}`),
    printDocument: (type: string, id: string, variant: PrintVariant = 'document') =>
      call<{ html: string; copyNumber: number }>('POST', `/api/prt/print/${encodeURIComponent(type)}/${encodeURIComponent(id)}`, { variant }),
    /** practice: this is the practice shop (PLAN C8). */
    health: () => call<{ serverTime: string; practice?: boolean }>('GET', '/api/health'),
    /** The signed-in person's own side-menu order (empty: the usual order). */
    menuOrder: () => call<MenuOrder>('GET', '/api/pref/menu'),
    saveMenuOrder: (order: MenuOrder) => call<MenuOrder>('PUT', '/api/pref/menu', order),
    dashHome: () => call<DashHomeData>('GET', '/api/dash/home'),
    dashCards: () => call<DashCards>('GET', '/api/dash/cards'),
    aiaSettings: () => call<AiaSettings>('GET', '/api/aia/settings'),
    /** `apiKey`: leave it out to keep the saved key; '' removes it. */
    aiaSaveSettings: (body: { isOn: boolean; greeting: string; knowledge: string; apiKey?: string; version: number }) => call<AiaSettings>('PUT', '/api/aia/settings', body),
    /** One short question to Google AI Studio with the saved key: works, or what went wrong (never the key). */
    aiaTest: () => call<{ ok: true; model: string; reply: string } | { ok: false; message: string }>('POST', '/api/aia/test', {}),
    aiaChats: () => call<AiaChats>('GET', '/api/aia/chats'),
    // TPL services: clients' stock programs, restocks, stock, deliveries with their invoice (types in modules/TPL/types.ts).
    tplPrograms: <T>() => call<T>('GET', '/api/tpl/programs'),
    tplProgram: <T>(id: string) => call<T>('GET', `/api/tpl/programs/${encodeURIComponent(id)}`),
    tplCreateProgram: <T>(body: object) => call<T>('POST', '/api/tpl/programs', body),
    tplChangeProgram: <T>(id: string, body: object) => call<T>('PUT', `/api/tpl/programs/${encodeURIComponent(id)}`, body),
    tplAddItem: <T>(programId: string, body: object) => call<T>('POST', `/api/tpl/programs/${encodeURIComponent(programId)}/items`, body),
    tplChangeItem: <T>(id: string, body: object) => call<T>('PUT', `/api/tpl/items/${encodeURIComponent(id)}`, body),
    tplStockCard: <T>(itemId: string) => call<T>('GET', `/api/tpl/items/${encodeURIComponent(itemId)}/card`),
    tplCount: <T>(itemId: string, body: { countedQty: number; reason: string }) => call<T>('POST', `/api/tpl/items/${encodeURIComponent(itemId)}/count`, body),
    /** Many at once, all or none (the owner's request, Oct 2026). */
    tplAddItems: <T>(programId: string, body: { items: object[] }) => call<T>('POST', `/api/tpl/programs/${encodeURIComponent(programId)}/items/bulk`, body),
    /** Change many items of a program at once: all or none (the owner's request, Oct 28, 2026). */
    tplChangeItems: <T>(programId: string, body: { items: object[] }) => call<T>('PUT', `/api/tpl/programs/${encodeURIComponent(programId)}/items/bulk`, body),
    tplCountMany: <T>(programId: string, body: { reason: string; lines: { itemId: string; countedQty: number }[] }) => call<T>('POST', `/api/tpl/programs/${encodeURIComponent(programId)}/count`, body),
    tplRestock: <T>(body: object) => call<T>('POST', '/api/tpl/restocks', body),
    tplPutIn: <T>(body: object) => call<T>('POST', '/api/tpl/put-in', body),
    tplDeliveryPreview: <T>(delivery: object) => call<T>('POST', '/api/tpl/deliveries/preview', { delivery }),
    tplDeliver: <T>(delivery: object, expectedTotalCents: number, key: string) => call<T>('POST', '/api/tpl/deliveries', { delivery, expectedTotalCents }, idem(key)),
    joReleaseReceived: (id: string, body: { receivedBy: string; receivedOn: string }) => call<{ receivedBy: string; receivedOn: string }>('POST', `/api/jo/releases/${encodeURIComponent(id)}/received`, body),
    tplDeliveryReceived: (id: string, body: { receivedBy: string; receivedOn: string }) => call<{ receivedBy: string; receivedOn: string }>('POST', `/api/tpl/deliveries/${encodeURIComponent(id)}/received`, body),
    tplCancelDelivery: <T>(id: string, reason: string, key: string) => call<T>('POST', `/api/tpl/deliveries/${encodeURIComponent(id)}/cancel`, { reason }, idem(key)),
    // Design proofs (PRF): what was sent on a job order, and a new design for it.
    prfProofs: (jobOrderId: string) => call<{ proofs: import('./modules/PRF/ProofPanel.tsx').StaffProof[] }>('GET', `/api/prf/job-orders/${encodeURIComponent(jobOrderId)}`),
    prfSend: (jobOrderId: string, body: { note?: string; files: { name: string; data: string }[] }) => call<{ id: string; version: number; token: string }>('POST', `/api/prf/job-orders/${encodeURIComponent(jobOrderId)}`, body),
    dashToday: () => call<import('./modules/DASH/Today.tsx').TodayItem[]>('GET', '/api/dash/today'),
    // Customer ratings (FBK).
    fbkJobOrder: (jobOrderId: string) => call<import('./modules/FBK/Ratings.tsx').FbkJobOrder>('GET', `/api/fbk/job-orders/${encodeURIComponent(jobOrderId)}`),
    fbkLink: (jobOrderId: string) => call<import('./modules/FBK/Ratings.tsx').FbkJobOrder>('POST', `/api/fbk/job-orders/${encodeURIComponent(jobOrderId)}/link`, {}),
    fbkRatings: (from: string, to: string) => call<import('./modules/FBK/Ratings.tsx').FbkList>('GET', `/api/fbk/ratings?from=${from}&to=${to}`),
    tplHome: <T>() => call<T>('GET', '/api/tpl/home'),
    tplValueSheet: <T>(date: string) => call<T>('GET', `/api/tpl/value-sheet?date=${encodeURIComponent(date)}`),
    shpValueSheet: (date: string) => call<{ items: { itemId: string; description: string; qty: number; lastCostCents: number | null }[] }>('GET', `/api/shp/value-sheet?date=${encodeURIComponent(date)}`),
    aiaChat: (id: string) => call<{ messages: AiaMessage[]; supportNumber: string | null }>('GET', `/api/aia/chats/${encodeURIComponent(id)}`),
    dashOwnerHealth: () => call<DashOwnerHealth>('GET', '/api/dash/owner-health'),
    dashOwnerCharts: () => call<DashOwnerCharts>('GET', '/api/dash/owner-charts'),
    /** `page`: only a page of them (`unread`: of the unread ones), for the home panel and the long list. */
    dashNotifications: (page?: { limit: number; offset: number; unread?: boolean }) =>
      call<DashNotification[]>('GET', `/api/dash/notifications${page ? `?${new URLSearchParams({ limit: String(page.limit), offset: String(page.offset), ...(page.unread ? { unread: '1' } : {}) })}` : ''}`),
    dashRead: (id: string) => call<{ ok: true }>('POST', '/api/dash/notifications/read', { id }),
    calItems: (from: string, to: string) => call<CalItem[]>('GET', `/api/cal?${new URLSearchParams({ from, to })}`),
    calCreate: (body: CalEventInput) => call<CalEvent>('POST', '/api/cal/events', body),
    calMove: (id: string, date: string, time?: string | null) => call<CalEvent>('POST', `/api/cal/events/${encodeURIComponent(id)}/move`, { date, time }),
    calCancel: (id: string, reason: string) => call<CalEvent>('POST', `/api/cal/events/${encodeURIComponent(id)}/cancel`, { reason }),
    calHistory: (id: string) => call<CalEvent[]>('GET', `/api/cal/events/${encodeURIComponent(id)}/history`),
    shopCertificate: () => call<{ ca: CertInfo | null; join?: JoinAddress }>('GET', '/api/system/tls'),
    systemHealth: () => call<SystemHealth>('GET', '/api/system/health'),
    systemCheck: () => call<SystemHealth>('POST', '/api/system/health/check'),
    practice: () => call<PracticeStatus>('GET', '/api/system/practice'),
    /** Needs a fresh password (step-up). */
    practiceReset: (from: 'made_up' | 'real' = 'made_up') => call<PracticeStatus>('POST', '/api/system/practice/reset', { from }),
    docTypes: () => call<DocTypeInfo[]>('GET', '/api/doc-types'),
    attachments: (type: string, id: string) => call<Attachment[]>('GET', one(type, id, '/attachments')),
    /** Needs the doc type's create permission; works on a recorded or cancelled document. */
    addAttachment: (type: string, id: string, file: File) => call<Attachment>('POST', one(type, id, '/attachments'), file, { 'x-file-name': encodeURIComponent(file.name) }),
    removeAttachment: (type: string, id: string, attachmentId: string, reason: string) =>
      call<Attachment>('POST', one(type, id, `/attachments/${encodeURIComponent(attachmentId)}/remove`), { reason }),
    report: <T>(path: string) => call<T>('GET', `/api/rpt/${path}`),
    auditLog: (query: string) => call<AuditLogPage>('GET', `/api/aud/log?${query}`),
    auditUsers: () => call<{ id: string; name: string }[]>('GET', '/api/aud/users'),
    auditChoices: () => call<{ actions: { value: string; label: string }[] }>('GET', '/api/aud/choices'),
    nightlyChecks: (before?: string) => call<{ rows: NightlyNight[]; nextBefore: string | null }>('GET', `/api/aud/nightly${before ? `?before=${before}` : ''}`),
    nightlyStatus: () => call<NightlyStatus>('GET', '/api/aud/nightly/status'),
    nightlyRunNow: () => call<NightlyRunNow>('POST', '/api/aud/nightly/run', {}),
    auditIntegrity: () => call<IntegrityReport>('GET', '/api/aud/integrity'),
    list: (type: string, q: DocListFilters & { status?: string; before?: string; limit?: number } = {}) =>
      call<DocHeader[]>('GET', doc(type, `?${new URLSearchParams(Object.entries(q).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))}`)),
    /** What is still owed on each listed bill (0: paid) and its due date. */
    apBillsOwed: (ids: string[]) => call<{ id: string; owedCents: number; payableCents: number; dueDate: string }[]>('GET', `/api/ap/bills/owed?${new URLSearchParams({ ids: ids.join(',') })}`),
    docCounts: (type: string, q: DocListFilters = {}) =>
      call<DocCounts>('GET', doc(type, `/counts?${new URLSearchParams(Object.entries(q).filter(([, v]) => v))}`)),
    get: (type: string, id: string) => call<DocDetail>('GET', one(type, id)),
    /** `businessDate` only for a type that may be backdated, by someone allowed to (the payroll run's period end). */
    /** replacesId: the preview of an edit, checked as if the record it replaces were cancelled, as Record does. */
    preview: (type: string, input: unknown, businessDate?: string, replacesId?: string) =>
      call<Preview>('POST', doc(type, '/preview'), { input, ...(businessDate ? { businessDate } : {}), ...(replacesId ? { replacesId } : {}) }),
    post: (type: string, input: unknown, expectedTotalCents: number, key: string, businessDate?: string) =>
      call<PostResult>('POST', doc(type, '/post'), { input, expectedTotalCents, ...(businessDate ? { businessDate } : {}) }, idem(key)),
    cancelPreview: (type: string, id: string) => call<CancelPreview>('GET', one(type, id, '/cancel-preview')),
    cancel: (type: string, id: string, reason: string, key: string) => call<unknown>('POST', one(type, id, '/cancel'), { reason }, idem(key)),
    reissue: (type: string, id: string, input: unknown, expectedTotalCents: number, reason: string, key: string, businessDate?: string) =>
      call<PostResult>('POST', one(type, id, '/reissue'), { input, expectedTotalCents, reason, ...(businessDate ? { businessDate } : {}) }, idem(key)),
    drafts: (type: string) => call<Draft[]>('GET', `/api/drafts?type=${encodeURIComponent(type)}`),
    createDraft: (docType: string, payload: Draft['payload']) => call<{ id: string; version: number }>('POST', '/api/drafts', { docType, payload }),
    saveDraft: (id: string, version: number, payload: Draft['payload']) =>
      call<{ id: string; version: number }>('PUT', `/api/drafts/${encodeURIComponent(id)}`, { payload }, { 'if-match': String(version) }),
    discardDraft: (id: string) => call<unknown>('POST', `/api/drafts/${encodeURIComponent(id)}/discard`),
    cashPlaces: () => call<CashPlace[]>('GET', '/api/cash/places'),
    cashAccounts: () => call<CashAccount[]>('GET', '/api/cash/places'),
    addCashPlace: (body: { name: string; kind: CashAccount['kind']; accountNo?: string; encoderSeesBalance: boolean }) => call<CashAccount>('POST', '/api/cash/places', body),
    updateCashPlace: (id: number, version: number, body: { accountNo?: string | null; encoderSeesBalance?: boolean }) =>
      call<CashAccount>('PUT', `/api/cash/places/${id}/settings`, body, { 'if-match': String(version) }),
    cashBook: (id: number, from: string, to: string) => call<CashBook>('GET', `/api/cash/places/${id}/book?${new URLSearchParams({ from, to })}`),
    cashRecons: () => call<ReconRow[]>('GET', '/api/cash/recons'),
    cashRecon: (id: string) => call<ReconReport>('GET', `/api/cash/recons/${id}`),
    startCashRecon: (bankId: number, month: string, endingBalanceCents: number) => call<ReconReport>('POST', '/api/cash/recons', { bankId, month, endingBalanceCents }),
    setReconEnding: (id: string, endingBalanceCents: number) => call<ReconReport>('PUT', `/api/cash/recons/${id}`, { endingBalanceCents }),
    addReconLines: (id: string, lines: { date: string; description: string; amountCents: number }[]) => call<ReconReport>('POST', `/api/cash/recons/${id}/lines`, { lines }),
    voidReconLine: (id: string, lineId: number) => call<ReconReport>('POST', `/api/cash/recons/${id}/lines/${lineId}/void`, {}),
    matchRecon: (id: string, statementLineIds: number[], journalLineIds: number[]) => call<ReconReport>('POST', `/api/cash/recons/${id}/match`, { statementLineIds, journalLineIds }),
    unmatchRecon: (id: string, matchNo: number) => call<ReconReport>('POST', `/api/cash/recons/${id}/unmatch`, { matchNo }),
    finishRecon: (id: string) => call<ReconReport>('POST', `/api/cash/recons/${id}/finish`, {}),
    /** Unlocks a bank's latest finished reconciliation (cash.recon.reopen), with the reason. */
    reopenRecon: (id: string, reason: string) => call<ReconReport>('POST', `/api/cash/recons/${id}/reopen`, { reason }),
    customer: (id: string) => call<CustomerRow>('GET', `/api/cus/customers/${encodeURIComponent(id)}`),
    /** The active groups of a customer, for a picker. */
    customerGroups: (id: string) => call<{ groups: CustomerGroup[] }>('GET', `/api/cus/customers/${encodeURIComponent(id)}`).then((r) => r.groups.filter((g) => g.is_active === 1)),
    /** Customers whose name or code has the words, every match up to `limit` (the pickers scroll through them all). */
    customers: (search: string, limit = 200) => call<CustomerRow[]>('GET', `/api/cus/customers?${new URLSearchParams({ search, limit: String(limit) })}`),
    openItems: (customerId: string, except?: string) => call<OpenItems>('GET', `${customer(customerId, 'open-items')}${except ? `?except=${encodeURIComponent(except)}` : ''}`),
    checksOnHand: () => call<ChecksOnHand>('GET', '/api/col/checks'),
    checksAtBank: () => call<CheckAtBank[]>('GET', '/api/col/checks/at-bank'),
    checkDepositPreview: (checks: CheckRef[], toCashPlaceId: number) => call<Preview>('POST', '/api/col/checks/deposit/preview', { checks, toCashPlaceId }),
    /** One fund transfer from Checks on hand to the bank for the ticked checks, which are then marked deposited. */
    checkDeposit: (checks: CheckRef[], toCashPlaceId: number, expectedTotalCents: number, key: string) =>
      call<{ transfer: PostResult; count: number }>('POST', '/api/col/checks/deposit', { checks, toCashPlaceId, expectedTotalCents }, idem(key)),
    checkReturn: (b: CheckRef & { chargeCents?: number; reason: string; cancelCollection: boolean }, key: string) =>
      call<{ transfer: PostResult; charge: PostResult | null; cancelled: boolean; summary: string }>('POST', '/api/col/checks/return', b, idem(key)),
    pdcs: () => call<PostDatedCheck[]>('GET', '/api/col/pdcs'),
    pdc: (id: string) => call<PostDatedCheck>('GET', `/api/col/pdcs/${encodeURIComponent(id)}`),
    addPdc: (b: NewPostDatedCheck) => call<PostDatedCheck>('POST', '/api/col/pdcs', b),
    voidPdc: (id: string, reason: string) => call<PostDatedCheck>('POST', `/api/col/pdcs/${encodeURIComponent(id)}/void`, { reason }),
    refundable: (customerId: string) => call<Refundable>('GET', customer(customerId, 'refundable')),
    transferable: (customerId: string) => call<Transferable>('GET', customer(customerId, 'transferable')),
    customerInvoices: (customerId: string) => call<CustomerInvoices>('GET', customer(customerId, 'invoices')),
    forfeitable: (customerId: string) => call<Forfeitable>('GET', customer(customerId, 'forfeitable')),
    unappliedDeposits: () => call<{ days: number; rows: UnappliedDepositRow[] }>('GET', '/api/col/unapplied-deposits'),
    joStatus: (id: string) => call<JoStatus>('GET', `/api/jo/orders/${encodeURIComponent(id)}/status`),
    /** The job order list: the document list's rows with each balance due; its search also reads what was ordered. */
    joList: (q: Omit<DocListFilters, 'flag'> & { unpaid?: '1'; status?: string; before?: string; limit?: number } = {}) =>
      call<JoListRow[]>('GET', `/api/jo/list?${new URLSearchParams(Object.entries(q).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))}`),
    joListSummary: () => call<JoListSummary>('GET', '/api/jo/list/summary'),
    joListCounts: (q: Omit<DocListFilters, 'flag'> & { unpaid?: '1' } = {}) =>
      call<DocCounts>('GET', `/api/jo/list/counts?${new URLSearchParams(Object.entries(q).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))}`),
    joDpInfo: (id: string) => call<DpInfo>('GET', `/api/jo/orders/${encodeURIComponent(id)}/dp-info`),
    joPickOrders: (q: string) => call<JoPick[]>('GET', `/api/jo/pick/orders?${new URLSearchParams({ q })}`),
    joPickReleases: (q: string) => call<ReleasePick[]>('GET', `/api/jo/pick/releases?${new URLSearchParams({ q })}`),
    joReleaseInfo: (id: string, also: string[] = []) => call<ReleaseInvoiceInfo>('GET', `/api/jo/releases/${encodeURIComponent(id)}/invoice-info${also.length ? `?also=${also.join(',')}` : ''}`),
    joWearers: (customerId: string) => call<CustomerWearers>('GET', `/api/jo/customers/${encodeURIComponent(customerId)}/wearers`),
    /** `alsoReleaseIds`: earlier releases of the job order to put on the same invoice; the booklet figures include them. */
    joReleasePreview: (release: unknown, alsoReleaseIds: string[] = []) => call<ReleasePreview>('POST', '/api/jo/releases/preview', { release, ...(alsoReleaseIds.length ? { alsoReleaseIds } : {}) }),
    /** The release (REL-) and, unless the invoice is to follow (invoice: null), its invoice record, in one transaction. */
    joRelease: (b: ReleaseBody, expectedTotalCents: number, key: string) =>
      call<{ release: PostResult; invoiceRecord: PostResult | null }>('POST', '/api/jo/releases', { ...b, expectedTotalCents }, idem(key)),
    customerWithholding: (id: string) => call<{ withholding_profile: import('./modules/CUS/withholding.ts').WithholdingProfile }>('GET', `/api/cus/customers/${encodeURIComponent(id)}`),
    addCustomer: (b: { kind: 'person' | 'organization'; displayName: string }) => call<CustomerRow & { duplicateWarnings: { id: string; reason: string }[] }>('POST', '/api/cus/customers', b),
    /** Active price list items whose name or code has the text, every match up to `limit` (the search scrolls through them all). */
    catItems: (search: string, limit = 200) => call<CatItem[]>('GET', `/api/cat/items?${new URLSearchParams({ search, active: '1', limit: String(limit) })}`),
    catPrice: (itemId: string, qty: number) => call<CatPrice>('GET', `/api/cat/items/${encodeURIComponent(itemId)}/price?${new URLSearchParams({ qty: String(qty) })}`),
    cusSizes: () => call<{ id: string; label: string; is_active: number }[]>('GET', '/api/cus/sizes'),
    qsPreview: (b: QsBody) => call<QsPreview>('POST', '/api/qs/sales/preview', b),
    qsRecord: (b: QsBody, expectedTotalCents: number, key: string) => call<QsRecorded>('POST', '/api/qs/sales', { ...b, expectedTotalCents }, idem(key)),
    qsReissue: (id: string, b: QsBody, expectedTotalCents: number, reason: string, key: string) =>
      call<QsRecorded>('POST', qs(id, 'reissue'), { ...b, expectedTotalCents, reason }, idem(key)),
    qsCancel: (id: string, reason: string, key: string) => call<unknown>('POST', qs(id, 'cancel'), { reason }, idem(key)),
    qsPayments: (id: string) => call<SalePayment[]>('GET', qs(id, 'payments')),
    prdCatalogue: () => call<PrdCatalogue>('GET', '/api/prd/catalogue'),
    prdBoard: () => call<BoardCard[]>('GET', '/api/prd/board'),
    prdTv: () => call<{ cards: BoardCard[]; steps: PrdStep[] }>('GET', '/api/prd/tv'),
    navSearch: (q: string) => call<NavResult[]>('GET', `/api/nav/search?${new URLSearchParams({ q })}`),
    prdJob: (id: string) => call<PrdJob>('GET', prdJob(id)),
    floorToday: () => call<FloorToday>('GET', '/api/prd/floor/today'),
    floorJob: (ref: string) => call<FloorJob>('GET', `/api/prd/floor/jobs/${encodeURIComponent(ref)}`),
    floorRecord: (body: FloorRecord) => call<{ id: string; pieces: number; amountCents: number; waiting: true }>('POST', '/api/prd/floor/record', body),
    floorOpen: () => call<FloorOpen>('GET', '/api/prd/floor/open'),
    floorNotifications: () => call<FloorNote[]>('GET', '/api/prd/floor/notifications'),
    floorRead: (ids: string[]) => call<{ read: number }>('POST', '/api/prd/floor/notifications/read', { ids }),
    myPayslips: () => call<{ payslips: OwnPayslip[] }>('GET', '/api/pay/my-payslips'),
    prdChecks: () => call<PrdChecks>('GET', '/api/prd/checks'),
    prdChecksCount: () => call<{ waiting: number }>('GET', '/api/prd/checks/count'),
    prdApproveScan: (id: string, pieces?: number) => call<{ number: string; pieces: number; amountCents: number }>('POST', `/api/prd/checks/${encodeURIComponent(id)}/approve`, pieces ? { pieces } : {}),
    prdRejectScan: (id: string, reason: string) => call<unknown>('POST', `/api/prd/checks/${encodeURIComponent(id)}/reject`, { reason }),
    workerSteps: (employeeId: string) => call<{ stepIds: number[] }>('GET', `/api/prd/worker-steps/${encodeURIComponent(employeeId)}`),
    setWorkerSteps: (employeeId: string, stepIds: number[]) => call<{ stepIds: number[] }>('PUT', `/api/prd/worker-steps/${encodeURIComponent(employeeId)}`, { stepIds }),
    prdSetup: (jo: string, lineNo: number, body: PrdSetup) => call<unknown>('POST', prdJob(jo, `/lines/${lineNo}/setup`), body),
    prdStep: (jo: string, lineNo: number, stepId: number, action: 'complete' | 'not-needed' | 'reopen', reason?: string) =>
      call<unknown>('POST', prdJob(jo, `/lines/${lineNo}/steps/${stepId}/${action}`), reason ? { reason } : {}),
    /** Send pieces back for rework: from the first step through every step again, labelled rework (what was done stays). */
    prdRework: (jo: string, lineNo: number, body: { pieces?: number; wearers?: number[]; wearerPieces?: { rowNo: number; pieces: number }[]; part?: 'upper' | 'lower'; reason: string; foundAtStepId?: number }) =>
      call<unknown>('POST', prdJob(jo, `/lines/${lineNo}/rework`), body),
    /** What an edit of a job order does to its production: `extra`, work kept as extras (confirmed before Record); `changed`, a warning. */
    prdCarryCheck: (jo: string, lines: unknown[]) => call<{ warnings: { kind: 'extra' | 'changed'; message: string }[] }>('POST', prdJob(jo, '/carry-check'), { lines }),
    prdWorkers: () => call<Worker[]>('GET', '/api/prd/workers'),
    /** A job order's production summary, and moving a recorded row to another worker (the owner's request, Oct 2026). */
    prdSummary: (jo: string) => call<PrdSummary>('GET', `${prdJob(jo)}/summary`),
    prdEntriesByJobOrder: (q = '') => call<{ rows: PrdEntriesByJo[] }>('GET', `/api/prd/entries/by-job-order${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
    prdReassign: (entryId: string, body: { rowNo: number; employeeId: string; reason: string }) => call<unknown>('POST', `/api/prd/entries/${encodeURIComponent(entryId)}/reassign`, body),
    estSheets: () => call<EstSheets>('GET', '/api/est/sheets'),
    estSheet: (itemId: string) => call<{ item: EstItem; sheet: EstCosting | EstPrices | null; garmentTypeGuess?: string | null }>('GET', `/api/est/sheets/${encodeURIComponent(itemId)}`),
    estPreview: (body: Omit<EstSheetInput, 'reason'>) => call<EstCosting>('POST', '/api/est/sheets/preview', body),
    estSave: (body: EstSheetInput) => call<EstCosting>('POST', '/api/est/sheets', body),
    estSetRules: (body: Omit<EstRules, 'id' | 'createdAt' | 'starter'>) => call<EstRules>('POST', '/api/est/rules', body),
    estPickers: (q = '') => call<{ items: { id: string; code: string; name: string }[]; supplies: { id: string; name: string; unit: string }[]; garmentTypes: string[] }>('GET', `/api/est/pickers?${new URLSearchParams({ q })}`),
    olkLinks: () => call<OlkLinkRow[]>('GET', '/api/olk/links'),
    olkLink: (id: string) => call<OlkLinkDetail>('GET', `/api/olk/links/${encodeURIComponent(id)}`),
    olkCreate: (body: OlkLinkInput) => call<OlkLinkDetail & { token: string }>('POST', '/api/olk/links', body),
    olkClose: (id: string) => call<OlkLinkDetail>('POST', `/api/olk/links/${encodeURIComponent(id)}/close`, {}),
    olkSetNote: (id: string, note: string) => call<OlkLinkDetail>('PUT', `/api/olk/links/${encodeURIComponent(id)}/note`, { note }),
    olkAddPicture: (id: string, picture: { name: string; data: string }) => call<OlkLinkDetail>('POST', `/api/olk/links/${encodeURIComponent(id)}/pictures`, picture),
    olkRemovePicture: (id: string, pictureId: string) => call<OlkLinkDetail>('POST', `/api/olk/links/${encodeURIComponent(id)}/pictures/${encodeURIComponent(pictureId)}/remove`, {}),
    olkClosesOn: (id: string, closesOn: string) => call<OlkLinkDetail>('POST', `/api/olk/links/${encodeURIComponent(id)}/closes-on`, { closesOn }),
    olkJobOrder: (id: string, body: { responseIds: string[]; together: boolean; customerId?: string }) => call<OlkJobOrder>('POST', `/api/olk/links/${encodeURIComponent(id)}/job-order`, body),
    olkPayJobOrders: (paymentId: string) => call<{ id: string; number: string; customerName: string; totalCents: number; dueDate: string }[]>('GET', `/api/olk/payments/${encodeURIComponent(paymentId)}/job-orders`),
    olkPayAccept: (paymentId: string, jobOrderId: string) => call<{ jobOrderId: string; jobOrderNumber: string; amountCents: number; note: string }>('POST', `/api/olk/payments/${encodeURIComponent(paymentId)}/accept`, { jobOrderId }),
    olkPayNotReceived: (paymentId: string, reason: string) => call<{ ok: true }>('POST', `/api/olk/payments/${encodeURIComponent(paymentId)}/not-received`, { reason }),
    olkPickers: (q = '') => call<{ items: { id: string; code: string; name: string }[]; customers: { id: string; name: string }[]; guide: OlkGuide[]; presets: Record<'top' | 'bottom', string[]> }>('GET', `/api/olk/pickers?${new URLSearchParams({ q })}`),
    rates: () => call<RateTable>('GET', '/api/rate/rates'),
    addRate: (body: Omit<PieceRate, 'id' | 'createdAt'>) => call<PieceRate>('POST', '/api/rate/rates', body),
    /** The same new rate for many items (garment types) at once: all saved, or none (the owner's request, Oct 27, 2026). */
    addRates: (body: Omit<PieceRate, 'id' | 'createdAt' | 'garmentType'> & { garmentTypes: string[] }) => call<{ count: number; rates: PieceRate[] }>('POST', '/api/rate/rates/bulk', body),
    /** Switch a garment type's piece rates off (refused while a job order item is made as it) or on again, with the reason. */
    switchGarmentType: (body: { garmentType: string; on: boolean; reason: string }) => call<{ garmentType: string; on: boolean }>('POST', '/api/rate/garment-types/switch', body),
    employees: (q: { search?: string; status?: 'active' | 'separated' | 'all'; order?: 'newest' } = {}) =>
      call<EmployeeRow[]>('GET', `/api/emp/employees?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
    employee: (id: string) => call<EmployeeDetail>('GET', emp(id)),
    leaveBalances: (year?: number) => call<LeaveBalances>('GET', `/api/emp/leave-balances${year ? `?year=${year}` : ''}`),
    addEmployee: (body: Record<string, unknown>) => call<EmployeeRecord>('POST', '/api/emp/employees', body),
    updateEmployee: (id: string, v: number, body: Record<string, unknown>) => call<EmployeeRecord>('PUT', emp(id), body, version(v)),
    floorAccounts: () => call<FloorAccount[]>('GET', '/api/emp/floor-accounts'),
    setFloorUser: (id: string, userId: string | null) => call<{ floorUser: FloorUser | null }>('PUT', emp(id, '/floor-user'), { userId }),
    savePayslipEmail: (id: string, v: number, body: { email: string | null; consent: boolean }) => call<{ email: string | null; consent: boolean }>('PUT', emp(id, '/payslip-email'), body, version(v)),
    savePayoutQr: (id: string, file: { name: string; data: string }) => call<{ payoutQr: PayoutQr | null }>('PUT', emp(id, '/payout-qr'), file),
    removePayoutQr: (id: string) => call<{ payoutQr: null }>('POST', emp(id, '/payout-qr/remove'), {}),
    /** The QR picture's address; the version keeps the browser from showing an older one. */
    payoutQrUrl: (id: string, version: number) => `${emp(id, '/payout-qr')}?v=${version}`,
    separateEmployee: (id: string, v: number, body: { separatedOn: string; reason: string }) => call<EmployeeRecord>('POST', emp(id, '/separate'), body, version(v)),
    addPay: (id: string, body: Omit<PayProfile, 'id' | 'createdAt' | 'dailyRateCents' | 'monthlyRateCents'> & { dailyRateCents?: number; monthlyRateCents?: number }) =>
      call<PayProfile>('POST', emp(id, '/pay'), body),
    payHistory: (employeeId: string) => call<{ rows: PayHistoryRow[] }>('GET', `/api/pay/employees/${encodeURIComponent(employeeId)}/history`).then((r) => r.rows),
    attendance: (from: string, to: string) => call<AttendanceGrid>('GET', `/api/emp/attendance?${new URLSearchParams({ from, to })}`),
    saveAttendance: (days: AttendanceSave[]) => call<{ saved: number; unchanged: number }>('POST', '/api/emp/attendance', { days }),
    /** The biometric's .xls report (base64) worked out for review; nothing is saved. */
    biometricPreview: (fileName: string, data: string) => call<BiometricPreview>('POST', '/api/emp/biometric/preview', { fileName, data }),
    biometricLink: (userId: string, employeeId: string | null, deviceName?: string) => call<unknown>('POST', '/api/emp/biometric/links', { userId, employeeId, ...(deviceName ? { deviceName } : {}) }),
    /** Without a year: the server's current year. */
    holidays: (year?: number) => call<{ year: number; holidays: Holiday[] }>('GET', `/api/emp/holidays${year ? `?year=${year}` : ''}`),
    addHoliday: (body: { date: string; name: string; kind: 'regular' | 'special'; source: string }) => call<Holiday>('POST', '/api/emp/holidays', body),
    deactivateHoliday: (id: number, reason: string) => call<Holiday>('POST', `/api/emp/holidays/${id}/deactivate`, { reason }),
    activateHoliday: (id: number) => call<Holiday>('POST', `/api/emp/holidays/${id}/activate`, {}),
    activeEmployees: () => call<ActiveEmployee[]>('GET', '/api/emp/active'),
    payPeriods: (payGroup: PayGroup) => call<PayPeriod[]>('GET', `/api/pay/periods?payGroup=${payGroup}`),
    payAfterCutoff: (payGroup: PayGroup, periodStart: string) => call<PayAfterCutoff>('GET', `/api/pay/after-cutoff?payGroup=${payGroup}&periodStart=${periodStart}`),
    payLateAdvances: (periodEnd: string) => call<PayLateAdvance[]>('GET', `/api/pay/late-advances?periodEnd=${periodEnd}`),
    payslips: (runId: string) => call<Payslips>('GET', `/api/pay/runs/${encodeURIComponent(runId)}/payslips`),
    runsToRelease: () => call<RunToRelease[]>('GET', '/api/pay/runs/to-release'),
    thirteenthYears: () => call<ThirteenthYears>('GET', '/api/pay/thirteenth/years'),
    releaseStatus: (runId: string) => call<ReleaseRow[]>('GET', `/api/pay/runs/${encodeURIComponent(runId)}/release-status`),
    releaseQrUrl: (runId: string, employeeId: string, version: number) => `/api/pay/runs/${encodeURIComponent(runId)}/payout-qr/${encodeURIComponent(employeeId)}?v=${version}`,
    govLoans: (q: { employeeId?: string; status?: 'open' | 'all' } = {}) => call<GovLoan[]>('GET', `/api/pay/loans?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
    addGovLoan: (body: GovLoanInput) => call<GovLoan>('POST', '/api/pay/loans', body),
    updateGovLoan: (id: string, v: number, body: Partial<Omit<GovLoanInput, 'employeeId' | 'kind'>>) => call<GovLoan>('PUT', `/api/pay/loans/${encodeURIComponent(id)}`, body, version(v)),
    stopGovLoan: (id: string, v: number, body: { fromMonth: string; reason: string }) => call<GovLoan>('POST', `/api/pay/loans/${encodeURIComponent(id)}/stop`, body, version(v)),
    priorPay: (q: { employeeId?: string; year?: number } = {}) =>
      call<PriorPay[]>('GET', `/api/pay/prior?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`),
    addPriorPay: (body: PriorAmounts & { employeeId: string; year: number; source: 'before' | 'previous'; employerName?: string; employerTin?: string; note?: string }) =>
      call<PriorPay>('POST', '/api/pay/prior', body),
    updatePriorPay: (id: string, v: number, body: Partial<PriorAmounts & { employerName: string | null; employerTin: string | null; note: string | null }>) =>
      call<PriorPay>('PUT', `/api/pay/prior/${encodeURIComponent(id)}`, body, version(v)),
    all2316: (year: number) => call<Data2316[]>('GET', `/api/pay/2316?year=${year}`),
    one2316: (year: number, employeeId: string) => call<Data2316>('GET', `/api/pay/2316?${new URLSearchParams({ year: String(year), employeeId })}`),
    caStatus: (employeeId: string) => call<CaStatus>('GET', `/api/ca/employees/${encodeURIComponent(employeeId)}`),
    /** Who owes on cash advances today, separated employees included. */
    caOwing: () => call<CaOwing[]>('GET', '/api/ca/employees'),
    /** Who had cash advances and has paid them all off, latest first (their history stays). */
    caPaidOff: () => call<CaOwing[]>('GET', '/api/ca/paid-off'),
    /** The operating expense accounts a write-off may be charged to (ca.writeoff). */
    caWriteoffAccounts: () => call<{ id: number; code: string; name: string }[]>('GET', '/api/ca/writeoff-accounts'),
    statMonths: () => call<{ month: string; check: SchemeCheck[] }[]>('GET', '/api/stat/months'),
    statMonth: (month: string) => call<StatMonth>('GET', `/api/stat/months/${encodeURIComponent(month)}`),
    statExposure: () => call<Exposure>('GET', '/api/stat/exposure'),
    statEmployerNumbers: () => call<EmployerNumberRow[]>('GET', '/api/stat/employer-numbers'),
    /** Needs a fresh password (step-up). */
    setEmployerNumber: (scheme: UploadScheme, number: string) => call<{ scheme: UploadScheme; number: string; changed: boolean }>('PUT', `/api/stat/employer-numbers/${scheme}`, { number }),
    /** An agency upload file (CSV) for a month: the bytes and the file's name, or the server's plain refusal (a missing ID number names the employee). */
    statUpload: async (month: string, scheme: UploadScheme): Promise<{ filename: string; blob: Blob }> => {
      let res: Response;
      try {
        res = await fetchImpl(`/api/stat/months/${encodeURIComponent(month)}/upload/${scheme.toLowerCase()}`, { method: 'GET', headers: {}, credentials: 'same-origin' });
      } catch {
        throw new ApiError('OFFLINE', 'Cannot reach the server. Check the connection and try again.', 0);
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { code?: string; message?: string; details?: unknown } | null;
        throw new ApiError(data?.code ?? `HTTP_${res.status}`, data?.message ?? 'Something went wrong. Please try again.', res.status, data?.details);
      }
      return { filename: /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `${scheme}-${month}.csv`, blob: await res.blob() };
    },
    /** D6: what of a payroll run's month is already remitted (the warning before a cancel). */
    runRemitted: (runId: string) => call<{ month: string; remitted: { scheme: Scheme; label: string; numbers: string[] }[] }>('GET', `/api/stat/runs/${encodeURIComponent(runId)}/remitted`),
    settings: () => call<Setting[]>('GET', '/api/settings'),
    /** A new version from today or later (acc.settings.manage); needs a fresh password (step-up). */
    addSetting: (key: string, body: { effectiveFrom: string; value: unknown; reason: string }) => call<SettingVersion>('POST', `/api/settings/${encodeURIComponent(key)}`, body),
    /** Users and roles (sec.users.manage). Every change but the two reads needs a fresh password (step-up). */
    users: () => call<UserRow[]>('GET', '/api/users'),
    addUser: (body: { username: string; displayName: string; roles: string[]; temporaryPassword: string }) => call<{ id: string }>('POST', '/api/users', body),
    setUserRoles: (id: string, roles: string[]) => call<{ ok: true }>('POST', `/api/users/${encodeURIComponent(id)}/roles`, { roles }),
    resetUserPassword: (id: string, temporaryPassword: string) => call<{ ok: true }>('POST', `/api/users/${encodeURIComponent(id)}/reset-password`, { temporaryPassword }),
    setUserActive: (id: string, active: boolean) => call<{ ok: true }>('POST', `/api/users/${encodeURIComponent(id)}/active`, { active }),
    roles: () => call<RoleGrid>('GET', '/api/roles'),
    setRolePermission: (role: string, permissionKey: string, granted: boolean) =>
      call<{ ok: true }>('POST', `/api/roles/${encodeURIComponent(role)}/permissions`, { permissionKey, granted }),
    /** The chart of accounts (acc.coa.view); changes need acc.coa.manage, `v` is the account's version (If-Match). Deactivating needs a fresh password. */
    coaAccounts: () => call<CoaAccount[]>('GET', '/api/acc/accounts'),
    /** `warning`: the type does not fit the code's first digit; the account was added all the same. */
    addAccount: (body: NewAccountBody) => call<CoaAccount & { warning?: string }>('POST', '/api/acc/accounts', body),
    renameAccount: (id: number, v: number, name: string) => call<CoaAccount>('PUT', `/api/acc/accounts/${id}`, { name }, version(v)),
    deactivateAccount: (id: number, v: number) => call<CoaAccount>('POST', `/api/acc/accounts/${id}/deactivate`, undefined, version(v)),
    activateAccount: (id: number, v: number) => call<CoaAccount>('POST', `/api/acc/accounts/${id}/activate`, undefined, version(v)),
    suppliers: () => call<SupplierRow[]>('GET', '/api/pur/suppliers'),
    supplies: () => call<SupplyRow[]>('GET', '/api/pur/supplies'),
    supplierList: (status: PurStatus) => call<SupplierRecord[]>('GET', `/api/pur/suppliers?status=${status}`),
    supplier: (id: string) => call<SupplierRecord>('GET', `/api/pur/suppliers/${encodeURIComponent(id)}`),
    addSupplier: (body: SupplierBody) => call<{ id: string; version: number }>('POST', '/api/pur/suppliers', body),
    updateSupplier: (id: string, v: number, body: SupplierBody) => call<{ success: true; version: number }>('PUT', `/api/pur/suppliers/${encodeURIComponent(id)}`, body, version(v)),
    deactivateSupplier: (id: string, v: number) => call<{ success: true }>('POST', `/api/pur/suppliers/${encodeURIComponent(id)}/deactivate`, undefined, version(v)),
    supplierContacts: (id: string) => call<SupplierContact[]>('GET', `/api/pur/suppliers/${encodeURIComponent(id)}/contacts`),
    /** The supplies a supplier sells (linked on its page), with each one's last cost. */
    supplierSupplies: (id: string) => call<SupplyRecord[]>('GET', `/api/pur/suppliers/${encodeURIComponent(id)}/supplies`),
    linkSupply: (supplierId: string, supplyId: string, linked: boolean) => call<unknown>('POST', `/api/pur/suppliers/${encodeURIComponent(supplierId)}/supplies`, { supplyId, linked }),
    supplySuppliers: (id: string) => call<{ id: string; name: string }[]>('GET', `/api/pur/supplies/${encodeURIComponent(id)}/suppliers`),
    addSupplierContact: (id: string, body: ContactBody) => call<{ id: string }>('POST', `/api/pur/suppliers/${encodeURIComponent(id)}/contacts`, body),
    deactivateSupplierContact: (supplierId: string, id: string) => call<{ success: true }>('POST', `/api/pur/suppliers/${encodeURIComponent(supplierId)}/contacts/${encodeURIComponent(id)}/deactivate`),
    supplierPurchaseOrders: (id: string) => call<SupplierPo[]>('GET', `/api/pur/suppliers/${encodeURIComponent(id)}/purchase-orders`),
    supplierReceivingReports: (id: string) => call<SupplierRr[]>('GET', `/api/pur/suppliers/${encodeURIComponent(id)}/receiving-reports`),
    supplyList: (status: PurStatus) => call<SupplyRecord[]>('GET', `/api/pur/supplies?status=${status}`),
    supply: (id: string) => call<SupplyRecord>('GET', `/api/pur/supplies/${encodeURIComponent(id)}`),
    addSupply: (body: SupplyBody) => call<{ id: string; version: number }>('POST', '/api/pur/supplies', body),
    updateSupply: (id: string, v: number, body: SupplyBody) => call<{ success: true; version: number }>('PUT', `/api/pur/supplies/${encodeURIComponent(id)}`, body, version(v)),
    deactivateSupply: (id: string, v: number) => call<{ success: true }>('POST', `/api/pur/supplies/${encodeURIComponent(id)}/deactivate`, undefined, version(v)),
    /** Posted purchase orders with something still to receive (pur.rr.create), for the receiving form. */
    openPurchaseOrders: () => call<PoStatus[]>('GET', '/api/pur/purchase-orders/open'),
    purchaseOrder: (id: string) => call<PoStatus>('GET', `/api/pur/purchase-orders/${encodeURIComponent(id)}`),
    receivingReport: (id: string) => call<RrDetail>('GET', `/api/pur/receiving-reports/${encodeURIComponent(id)}`),
    countSheet: (category: string, date: string) => call<CountSheet>('GET', `/api/inv/count-sheet?${new URLSearchParams({ category, date, format: 'json' })}`),
    expCategories: () => call<ExpCategory[]>('GET', '/api/exp/categories'),
    apLedger: (supplierId: string) => call<ApLedger>('GET', `/api/ap/suppliers/${encodeURIComponent(supplierId)}`),
    apBalances: () => call<ApBalance[]>('GET', '/api/ap/suppliers'),
    apOverview: () => call<PurchasesOverview>('GET', '/api/ap/overview'),
    purRequest: (id: string) => call<PurchaseRequestStatus>('GET', `/api/pur/requests/${encodeURIComponent(id)}`),
    purRequests: (state: 'waiting' | 'approved') => call<PurchaseRequestStatus[]>('GET', `/api/pur/requests?state=${state}`),
    purList: <K extends keyof PurListSummary>(kind: K, q: DocListFilters & { status?: string; before?: string; limit?: number } = {}) =>
      call<(K extends 'request' ? PurRequestListRow : K extends 'po' ? PoListRow : RrListRow)[]>('GET', `/api/pur/list/${kind}?${new URLSearchParams(Object.entries(q).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))}`),
    purListCounts: (kind: keyof PurListSummary, q: DocListFilters = {}) =>
      call<DocCounts>('GET', `/api/pur/list/${kind}/counts?${new URLSearchParams(Object.entries(q).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))}`),
    purListSummary: <K extends keyof PurListSummary>(kind: K) => call<PurListSummary[K]>('GET', `/api/pur/list/${kind}/summary`),
    purDecide: (id: string, decision: 'approved' | 'rejected', note?: string) => call<PurchaseRequestStatus>('POST', `/api/pur/requests/${encodeURIComponent(id)}/decide`, { decision, ...(note ? { note } : {}) }),
    eqPeople: () => call<EqPerson[]>('GET', '/api/eq/people'),
    /** What an officer owes the company and is owed (needs eq.ledger.view). */
    officerBalances: (personId: string) => call<{ dueFromCents: number; dueToCents: number }>('GET', `/api/eq/people/${encodeURIComponent(personId)}/ledger`),
    booklets: () => call<BookletUsage[]>('GET', '/api/tax/booklets'),
    booklet: (id: string) => call<BookletUsage>('GET', `/api/tax/booklets/${encodeURIComponent(id)}`),
    registerBooklet: (body: BookletInput) => call<Booklet>('POST', '/api/tax/booklets', body),
    setBookletActive: (id: string, v: number, active: boolean, note: string) => call<Booklet>('POST', `/api/tax/booklets/${encodeURIComponent(id)}/${active ? 'activate' : 'retire'}`, { note }, version(v)),
    salesRegister: (from: string, to: string, page?: { limit: number; offset: number }) => call<SalesRegister>('GET', taxRegisterPath('sales', from, to, page)),
    withholdingReceived: (from: string, to: string, page?: { limit: number; offset: number }) => call<WithholdingRegister>('GET', taxRegisterPath('withholding-received', from, to, page)),
    /** A customer's 2307 recorded as pending has come (tax.2307.receive); dated the server's today. */
    mark2307Received: (documentId: string, lineNo: number) =>
      call<{ documentId: string; number: string; lineNo: number; receivedOn: string }>('POST', '/api/tax/2307s/received', { documentId, lineNo }),
    purchasesRegister: (from: string, to: string, page?: { limit: number; offset: number }) => call<PurchasesRegister>('GET', taxRegisterPath('purchases', from, to, page)),
    ewtRegister: (from: string, to: string, page?: { limit: number; offset: number }) => call<EwtRegister>('GET', taxRegisterPath('ewt', from, to, page)),
    certificatesToIssue: (year: number, quarter: number) => call<CertificatesToIssue>('GET', taxQuarterPath('2307-to-issue', year, quarter)),
    vatWorksheet: (year: number, quarter: number) => call<VatWorksheet>('GET', taxQuarterPath('2550q', year, quarter)),
    uncollectedVat: () => call<UncollectedVat>('GET', '/api/tax/uncollected-vat'),
    slspSales: (year: number, quarter: number) => call<SlspSales>('GET', taxQuarterPath('slsp/sales', year, quarter)),
    slspPurchases: (year: number, quarter: number) => call<SlspPurchases>('GET', taxQuarterPath('slsp/purchases', year, quarter)),
    sawt: (year: number, quarter: number) => call<Sawt>('GET', taxQuarterPath('sawt', year, quarter)),
    /** A sale with no output VAT is zero-rated, exempt or not a sale (tax.slsp.classify); posts nothing. */
    classifySale: (journalId: string, saleClass: SaleClass, reason: string) =>
      call<{ journalId: string; number: string; saleClass: SaleClass }>('POST', '/api/tax/slsp/sale-class', { journalId, saleClass, reason }),
    ewtMonthWorksheet: (month: string) => call<EwtMonthWorksheet>('GET', ewtMonthPath(month)),
    ewtQuarterWorksheet: (year: number, quarter: number) => call<EwtQuarterWorksheet>('GET', taxQuarterPath('1601eq', year, quarter)),
    incomeTaxWorksheet: (year: number, quarter: number) => call<IncomeTaxWorksheet>('GET', taxQuarterPath('1702q', year, quarter)),
    incomeTaxSettings: () => call<{ current: IncomeTaxSettings; versions: IncomeTaxSettings[] }>('GET', '/api/tax/income-tax-settings'),
    /** A new version from today or later (acc.settings.manage); needs a fresh password (step-up). */
    addIncomeTaxSettings: (body: { effectiveFrom: string; value: IncomeTaxSettingsValue; reason: string }) => call<IncomeTaxSettings>('POST', '/api/tax/income-tax-settings', body),
    annualIncomeTaxWorksheet: (year: number) => call<AnnualIncomeTaxWorksheet>('GET', taxYearPath('1702rt', year)),
    ewtAnnualReturn: (year: number) => call<EwtAnnualReturn>('GET', taxYearPath('1604e', year)),
    incomeTaxDeductions: (year: number) => call<{ year: number; current: DeductionSetting; versions: DeductionSetting[] }>('GET', `/api/tax/income-tax-deductions?${new URLSearchParams({ year: String(year) })}`),
    /** A year's deduction method from today or later (acc.settings.manage); needs a fresh password (step-up). */
    addIncomeTaxDeduction: (body: { year: number; method: DeductionMethod; effectiveFrom: string; reason: string }) => call<DeductionSetting>('POST', '/api/tax/income-tax-deductions', body),
    opening: () => call<OpeningState>('GET', '/api/acc/opening'),
    monthEnd: (month?: string) => call<MonthEndChecklist>('GET', `/api/acc/month-end${month ? `?${new URLSearchParams({ month })}` : ''}`),
    goLiveDecisions: () => call<GoLiveRegister>('GET', '/api/acc/go-live-decisions'),
    reversalsDue: () => call<ReversalDue[]>('GET', '/api/acc/jv/reversals-due'),
    jvReversal: (id: string) => call<JvReversal>('GET', `/api/acc/jv/${encodeURIComponent(id)}/reversal`),
    changesAfterFiling: () => call<{ rows: ChangeAfterFiling[] }>('GET', '/api/tax/changes-after-filing'),
    filedReturns: () => call<FiledRegister>('GET', '/api/tax/filed-returns'),
    addFiledReturn: (body: FiledReturnInput) => call<FiledRegisterRow>('POST', '/api/tax/filed-returns', body),
    voidFiledReturn: (id: number, reason: string) => call<FiledRegisterRow>('POST', `/api/tax/filed-returns/${id}/void`, { reason }),
    recordGoLiveAnswer: (body: { decisionId: string; answer: string; decidedBy: string; decidedOn: string; note: string }) => call<GoLiveRegister>('POST', '/api/acc/go-live-decisions/answers', body),
    /** The accountant's sign-off of a month that has ended; needs a fresh password (step-up). */
    signOffMonth: (month: string, note: string) => call<MonthEndChecklist>('POST', '/api/acc/month-end/sign-off', { month, note }),
    /** Every return with something left to pay (GET /api/tax/payments/due): a VAT close or an opening's 2550Q, EWT withheld or opened. */
    taxPaymentsDue: () => call<{ form: BirForm; period: string; payableCents: number }[]>('GET', '/api/tax/payments/due'),
    /** Both need a fresh password (step-up). */
    setCutoverDate: (date: string) => call<OpeningState>('POST', '/api/acc/opening/cutover-date', { date }),
    closeOpening: () => call<OpeningState>('POST', '/api/acc/opening/close', {}),
    taxCalendar: (from: string, to: string) => call<TaxDeadline[]>('GET', `/api/tax/calendar?${new URLSearchParams({ from, to })}`),
    accounts: () => call<Account[]>('GET', '/api/acc/accounts'),
    loans: (status?: 'posted' | 'cancelled') => call<LoanRow[]>('GET', `/api/loan/loans${status ? `?status=${status}` : ''}`),
    financedAssets: () => call<FinancedPurchase[]>('GET', '/api/loan/financed-assets'),
    assetClasses: () => call<AssetClass[]>('GET', '/api/fa/classes'),
    assets: () => call<AssetRow[]>('GET', '/api/fa/assets'),
    asset: (id: string) => call<AssetPage>('GET', `/api/fa/assets/${encodeURIComponent(id)}`),
    depreciationGaps: () => call<DepreciationGaps>('GET', '/api/fa/depreciation-gaps'),
    /** The whole register, switched-off people included. */
    eqRegister: () => call<EqPersonRecord[]>('GET', '/api/eq/people?all=1'),
    eqBalances: () => call<EqBalance[]>('GET', '/api/eq/balances'),
    eqLedger: (personId: string) => call<EqLedger>('GET', `/api/eq/people/${encodeURIComponent(personId)}/ledger`),
    eqOwnerMoney: (personId: string) => call<EqDocument[]>('GET', `/api/eq/people/${encodeURIComponent(personId)}/owner-money`),
    eqOfficerTransactions: (personId: string) => call<EqDocument[]>('GET', `/api/eq/people/${encodeURIComponent(personId)}/officer-transactions`),
    loan: (id: string) => call<LoanDetail>('GET', `/api/loan/loans/${encodeURIComponent(id)}`),
    loanPayments: (id: string) => call<LoanPayment[]>('GET', `/api/loan/loans/${encodeURIComponent(id)}/payments`),
    loansLate: () => call<LateInstalment[]>('GET', '/api/loan/late'),
    sizerBoard: () => call<SizerBoard>('GET', '/api/szr/overview'),
    /** A new sizer set, in the shop (the owner's request, Oct 2026); its code is unique. */
    sizerSetCreate: (body: { code: string; garmentType: string; sizesIncluded: string }) => call<{ id: string; version: number }>('POST', '/api/szr/sets', body),
    /** A set's code, garment type or sizes changed, with its version (If-Match). */
    sizerSetUpdate: (id: string, v: number, body: { code: string; garmentType: string; sizesIncluded: string }) =>
      call<{ success: true; version: number }>('PUT', `/api/szr/sets/${encodeURIComponent(id)}`, body, version(v)),
    /** Switch a set off (not while it is lent); it leaves the list, its history stays. */
    sizerSetRecover: (id: string, v: number, reason: string) => call<{ success: true }>('POST', `/api/szr/sets/${encodeURIComponent(id)}/recover`, { reason }, version(v)),
    sizerSetDeactivate: (id: string, v: number) => call<{ success: true }>('POST', `/api/szr/sets/${encodeURIComponent(id)}/deactivate`, {}, version(v)),
    /** Lend a set that is in the shop to a customer; the date out is the server's today. */
    sizerLend: (body: { setId: string; customerId: string; expectedReturnDate: string }) => call<{ id: string; version: number }>('POST', '/api/szr/loans', body),
    /** Take a set back, with the loan's version (If-Match); it is back in the shop, or lost or damaged. */
    sizerReturn: (loanId: string, v: number, body: { status: 'in shop' | 'lost or damaged'; conditionOnReturn: string }) =>
      call<{ success: true }>('POST', `/api/szr/loans/${encodeURIComponent(loanId)}/return`, body, version(v)),
    /** Without a year and quarter: the quarter of the server's date. */
    vatSummary: (year?: number, quarter?: number) =>
      call<VatSummary>('GET', `/api/tax/vat-summary${year ? `?${new URLSearchParams({ year: String(year), quarter: String(quarter) })}` : ''}`),
    bakStatus: () => call<BackupStatus>('GET', '/api/bak/status'),
    bakRun: () => call<BackupMade>('POST', '/api/bak/run', {}),
    /** Only the two public keys (age1…) are sent; the secret keys stay in the browser. */
    bakSaveSettings: (v: number, body: Omit<BackupSettings, 'version'>) => call<BackupSettings>('PUT', '/api/bak/settings', body, version(v)),
    bakUsb: (drive: 'A' | 'B', dir: string) => call<{ drive: 'A' | 'B'; copied: number; onDrive: number }>('POST', '/api/bak/usb', { drive, dir }),
    bakBackups: () => call<BackupFile[]>('GET', '/api/bak/backups'),
    bakCheck: (b: { source: BackupSource; file: string; key: string; purpose: 'drill' | 'restore' }) => call<BackupCheck>('POST', '/api/bak/restore/check', b),
    bakApply: (stagedId: string) => call<{ file: string; restartNeeded: boolean; restarting: boolean; message: string }>('POST', '/api/bak/restore/apply', { stagedId }),
    bakRestored: () => call<{ restored: { file: string; at: string } | null }>('GET', '/api/bak/restored').then((r) => r.restored),
    comSettings: () => call<EmailSettings>('GET', '/api/com/settings'),
    /** Needs a fresh password (step-up). Leave `appPassword` out to keep the saved one. */
    comSaveSettings: (v: number, body: EmailSettingsInput) => call<EmailSettings>('PUT', '/api/com/settings', body, version(v)),
    comTestEmail: () => call<{ ok: true; message: string }>('POST', '/api/com/test-email', {}),
    comOutbox: (status?: OutboxRow['status'], kind?: EmailKind) => call<Outbox>('GET', `/api/com/outbox${status || kind ? `?${new URLSearchParams({ ...(status ? { status } : {}), ...(kind ? { kind } : {}) })}` : ''}`),
    comResend: (id: string) => call<{ success: true }>('POST', `/api/com/outbox/${encodeURIComponent(id)}/resend`, {}),
    comEmailStatement: (b: { customerId: string; from: string; to: string }) => call<{ id: string }>('POST', '/api/com/statements', b),
    comBulkStatements: (date: string) => call<BulkStatements>('GET', `/api/com/statements/bulk?date=${encodeURIComponent(date)}`),
    comSendBulkStatements: (date: string, customerIds: string[]) => call<{ queued: number }>('POST', '/api/com/statements/bulk', { date, customerIds }),
    migUploads: () => call<{ uploads: MigUpload[] }>('GET', '/api/mig/uploads').then((r) => r.uploads),
    /** The kind is not sent: the server reads it from the columns. */
    migUpload: (filename: string, csv: string) => call<MigUploaded>('POST', '/api/mig/upload', { filename, csv }),
    migReview: (uploadId: string) => call<{ rows: MigRow[] }>('GET', `/api/mig/uploads/${encodeURIComponent(uploadId)}/review`).then((r) => r.rows),
    migAccept: (rowId: string) => call<{ success: true }>('POST', `/api/mig/rows/${encodeURIComponent(rowId)}/accept`, {}),
    migFix: (rowId: string, manualData: Record<string, string | number>) => call<{ success: true }>('POST', `/api/mig/rows/${encodeURIComponent(rowId)}/fix`, { manualData }),
    migSizeSuggestions: (uploadId: string) => call<{ suggestions: MigSizeSuggestion[] }>('GET', `/api/mig/uploads/${encodeURIComponent(uploadId)}/size-suggestions`).then((r) => r.suggestions),
    migAssignSizes: (uploadId: string, body: MigAssignBody) => call<MigAssigned>('POST', `/api/mig/uploads/${encodeURIComponent(uploadId)}/assign-sizes`, body),
    /** All or nothing: if any row is refused, none is saved and the message names each one. */
    migAcceptPriceList: (uploadId: string) => call<{ success: true; accepted: number; left: number }>('POST', `/api/mig/uploads/${encodeURIComponent(uploadId)}/accept-price-list`, {}),
    migFixEmployees: (uploadId: string, fixes: MigEmployeeFix[]) => call<{ success: true; saved: number }>('POST', `/api/mig/uploads/${encodeURIComponent(uploadId)}/fix-employees`, { fixes }),
    migMerge: (rowId: string, mergeIntoRowId: string) => call<{ success: true }>('POST', `/api/mig/rows/${encodeURIComponent(rowId)}/merge`, { mergeIntoRowId }),
    /** The reason is sent for the day the server keeps it; today the server ignores it. */
    migExclude: (rowId: string, reason: string) => call<{ success: true }>('POST', `/api/mig/rows/${encodeURIComponent(rowId)}/exclude`, { reason }),
    migDryRun: (uploadId: string) => call<DryRunResult>('POST', `/api/mig/uploads/${encodeURIComponent(uploadId)}/dry-run`, {}),
    /** Needs a fresh password (step-up) and mig.commit. */
    migCommit: (uploadId: string, expectedMeasurementCellTenths: number) => call<MigCommitResult>('POST', `/api/mig/uploads/${encodeURIComponent(uploadId)}/commit`, { expectedMeasurementCellTenths }),
    migCommitted: (uploadId: string) => call<{ counts: MigCommitResult['counts']; checksums: { measurementCellTenths: number }; clearedAt: string | null }>('GET', `/api/mig/uploads/${encodeURIComponent(uploadId)}/commit`),
    /** Needs a fresh password (step-up) and mig.commit. */
    migClearStaging: (uploadId: string) => call<{ success: true; rowsCleared: number }>('POST', `/api/mig/uploads/${encodeURIComponent(uploadId)}/clear-staging`, {}),
  };
}

export type Api = ReturnType<typeof createApi>;
export const api = createApi();

/** One key per thing the user confirmed, so a retried click never records twice. */
export const newIdempotencyKey = (): string => globalThis.crypto.randomUUID();
