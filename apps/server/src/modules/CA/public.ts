/** CA contract for other modules (PAY). The CA ledger per employee is GL 1210 read from journals (PLAN D9 L10). */
import type { Db } from '../../platform/db/driver.ts';
import { resolveAccount } from '../../engine/ledger/accounts.ts';
import { accountBalance } from '../../engine/ledger/queries.ts';
import { employee } from '../EMP/public.ts';

/** What the employee still owes on cash advances (debit balance of 1210 for them), optionally up to a business date. */
export const caBalance = (db: Db, employeeId: string, asOf?: string): number =>
  accountBalance(db, resolveAccount(db, { role: 'EMP_ADVANCES' }).id, { party: { type: 'employee', id: employeeId }, ...(asOf ? { asOf } : {}) });

/**
 * What can be deducted (or repaid, or written off) on a business date without the balance going negative on that day or
 * any later one: the lowest balance from that date on (a payroll dated earlier than today, PAY-1, must leave later
 * deductions covered).
 */
export function owedFrom(db: Db, employeeId: string, asOf: string): number {
  return lowestFrom(db, resolveAccount(db, { role: 'EMP_ADVANCES' }).id, `l.party_type = 'employee' AND l.party_id = ?`, employeeId, asOf);
}

/**
 * The lowest balance from a date on, of the lines that stand: a cancelled document and its mirror cancel out whatever
 * their dates, so a payroll cancelled in October and redone on its September date still finds what it took back.
 */
function lowestFrom(db: Db, accountId: number, lines: string, key: string, asOf: string): number {
  const days = db
    .prepare(
      `SELECT j.business_date AS day, SUM(l.debit_cents - l.credit_cents) AS net FROM journal_lines l JOIN journals j ON j.id = l.journal_id
       WHERE l.account_id = ? AND j.sealed = 1 AND ${lines} AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = j.source_id AND d.status = 'cancelled')
       GROUP BY j.business_date ORDER BY j.business_date`,
    )
    .all(accountId, key) as { day: string; net: number }[];
  let balance = days.filter((d) => d.day <= asOf).reduce((s, d) => s + d.net, 0);
  let lowest = balance;
  for (const d of days.filter((x) => x.day > asOf)) lowest = Math.min(lowest, (balance += d.net));
  return lowest;
}

/**
 * Employees who owe on cash advances today (GL 1210 by party), by name: the ones a repayment or write-off can be for.
 * With what they were given in all and what came back (payroll, paid back, written off), cancelled records left out, and
 * the day of the last change (the owner's request, Dec 2026: "break down the cash advance owed").
 */
export function owing(db: Db): { employeeId: string; name: string; owedCents: number; givenCents: number; paidCents: number; lastDate: string | null }[] {
  return caLedgers(db, 'owedCents > 0');
}

/**
 * Employees who had cash advances and owe nothing now (the owner's request, Dec 2026: "a history even after repaid";
 * they left the list once paid off), the last change first: the day it was paid off.
 */
export function paidOff(db: Db): { employeeId: string; name: string; owedCents: number; givenCents: number; paidCents: number; lastDate: string | null }[] {
  return caLedgers(db, 'owedCents <= 0 AND givenCents > 0').sort((a, b) => (b.lastDate ?? '').localeCompare(a.lastDate ?? '') || a.name.localeCompare(b.name));
}

function caLedgers(db: Db, having: string): { employeeId: string; name: string; owedCents: number; givenCents: number; paidCents: number; lastDate: string | null }[] {
  const rows = db
    .prepare(
      `SELECT l.party_id AS employeeId, SUM(l.debit_cents - l.credit_cents) AS owedCents,
         SUM(CASE WHEN d.status = 'cancelled' THEN 0 ELSE l.debit_cents END) AS givenCents, SUM(CASE WHEN d.status = 'cancelled' THEN 0 ELSE l.credit_cents END) AS paidCents,
         MAX(CASE WHEN d.status = 'cancelled' THEN NULL ELSE j.business_date END) AS lastDate
       FROM journal_lines l JOIN journals j ON j.id = l.journal_id LEFT JOIN documents d ON d.id = j.source_id AND j.source_type = 'document'
       WHERE l.account_id = ? AND j.sealed = 1 AND l.party_type = 'employee' GROUP BY l.party_id HAVING ${having}`,
    )
    .all(resolveAccount(db, { role: 'EMP_ADVANCES' }).id) as { employeeId: string; owedCents: number; givenCents: number; paidCents: number; lastDate: string | null }[];
  return rows.map((r) => ({ ...r, name: employee(db, r.employeeId)?.name ?? '?' })).sort((a, b) => a.name.localeCompare(b.name) || a.employeeId.localeCompare(b.employeeId));
}

export interface OpenAdvance { documentId: string; number: string; amountCents: number; installmentCents: number; openCents: number; /** The day it was given. */ businessDate: string }
/**
 * A recorded repayment (CAR-), write-off (CAW-) or payroll deduction (the advances it paid, Dec 2026) and what the
 * employee owed right after it, in ledger order; a repayment applied to one advance names it, a payroll the advances.
 */
export interface Settlement {
  documentId: string; number: string; kind: 'repayment' | 'writeoff' | 'payroll'; businessDate: string; amountCents: number; balanceAfterCents: number; advanceNumber?: string;
}

/** Repayments and write-offs still recorded (up to asOf), oldest first, each with the 1210 balance after its journal. */
function settlements(db: Db, employeeId: string, asOf?: string): Settlement[] {
  const recorded = db
    .prepare(
      `SELECT d.id AS documentId, d.number, 'repayment' AS kind, d.business_date AS businessDate, r.amount_cents AS amountCents, a.number AS advanceNumber
       FROM ca_repayments r JOIN documents d ON d.id = r.document_id LEFT JOIN documents a ON a.id = r.advance_id
       WHERE r.employee_id = @e AND d.status = 'posted' AND (@asOf IS NULL OR d.business_date <= @asOf)
       UNION ALL
       SELECT d.id, d.number, 'writeoff', d.business_date, w.amount_cents, NULL
       FROM ca_writeoffs w JOIN documents d ON d.id = w.document_id WHERE w.employee_id = @e AND d.status = 'posted' AND (@asOf IS NULL OR d.business_date <= @asOf)
       UNION ALL
       SELECT d.id, d.number, 'payroll', d.business_date, SUM(p.amount_cents), GROUP_CONCAT(a.number, ', ')
       FROM ca_payroll_applied p JOIN documents d ON d.id = p.document_id JOIN documents a ON a.id = p.advance_id
       WHERE p.employee_id = @e AND d.status = 'posted' AND (@asOf IS NULL OR d.business_date <= @asOf) GROUP BY d.id`,
    )
    .all({ e: employeeId, asOf: asOf ?? null }) as (Omit<Settlement, 'balanceAfterCents' | 'advanceNumber'> & { advanceNumber: string | null })[];
  if (!recorded.length) return [];
  const byId = new Map(recorded.map((s) => [s.documentId, s]));
  const ledger = db
    .prepare(
      `SELECT j.source_id AS sourceId, j.source_type = 'document' AND j.posting_kind = 'original' AS original, SUM(l.debit_cents - l.credit_cents) AS net
       FROM journal_lines l JOIN journals j ON j.id = l.journal_id
       WHERE l.account_id = ? AND j.sealed = 1 AND l.party_type = 'employee' AND l.party_id = ? GROUP BY j.id ORDER BY j.business_date, j.created_at, j.number`,
    )
    .all(resolveAccount(db, { role: 'EMP_ADVANCES' }).id, employeeId) as { sourceId: string; original: number; net: number }[];
  const out: Settlement[] = [];
  let balance = 0;
  for (const l of ledger) {
    balance += l.net;
    const s = l.original ? byId.get(l.sourceId) : undefined;
    if (s) { const { advanceNumber, ...rest } = s; out.push({ ...rest, balanceAfterCents: balance, ...(advanceNumber ? { advanceNumber } : {}) }); }
  }
  return out;
}

/**
 * One change to what an employee owes on cash advances, as a passbook line (the owner's request, Dec 2026: "we cannot
 * understand what is in there and how it happened"): an advance given, a payroll deduction, a payback, a write-off or an
 * opening balance, with what was owed right after it. From GL 1210 itself, so the last line is what is owed.
 */
export interface StatementLine {
  documentId: string | null; number: string; businessDate: string;
  kind: 'advance' | 'opening' | 'payroll' | 'repayment' | 'writeoff' | 'other';
  givenCents: number; paidCents: number; balanceAfterCents: number;
  /** An advance's deduction each payroll. */ installmentCents?: number;
  /** A payroll's period. */ periodStart?: string; periodEnd?: string;
  /** The advances a payroll or a payback paid, when known (payrolls from December 2026). */ advances?: string;
  /** The note, reason or bank reference typed on it. */ note?: string;
}

/**
 * Everything that changed what an employee owes on cash advances, oldest first, cancelled records (and their reversals)
 * left out: they cancel each other.
 */
export function caStatement(db: Db, employeeId: string): StatementLine[] {
  const rows = db
    .prepare(
      `SELECT j.source_id AS sourceId, d.id AS documentId, d.doc_type AS docType, COALESCE(d.number, j.number) AS number, j.business_date AS businessDate, j.memo,
         SUM(l.debit_cents) AS given, SUM(l.credit_cents) AS paid
       FROM journal_lines l JOIN journals j ON j.id = l.journal_id LEFT JOIN documents d ON d.id = j.source_id AND j.source_type = 'document'
       WHERE l.account_id = ? AND j.sealed = 1 AND l.party_type = 'employee' AND l.party_id = ? AND (d.id IS NULL OR d.status <> 'cancelled')
       GROUP BY j.id ORDER BY j.business_date, j.created_at, j.number`,
    )
    .all(resolveAccount(db, { role: 'EMP_ADVANCES' }).id, employeeId) as
    { documentId: string | null; docType: string | null; number: string; businessDate: string; memo: string | null; given: number; paid: number }[];
  const advance = db.prepare('SELECT installment_cents AS installmentCents, note FROM ca_advances WHERE document_id = ?');
  const repayment = db.prepare('SELECT r.reference, r.note, a.number AS advance FROM ca_repayments r LEFT JOIN documents a ON a.id = r.advance_id WHERE r.document_id = ?');
  const writeoff = db.prepare('SELECT reason FROM ca_writeoffs WHERE document_id = ?');
  const run = db.prepare('SELECT period_start AS periodStart, period_end AS periodEnd FROM pay_runs WHERE document_id = ?');
  const runAdvances = db.prepare(`SELECT GROUP_CONCAT(a.advance_number, ', ') FROM pay_run_ca_advances a JOIN pay_run_employees e ON e.id = a.run_employee_id
    WHERE e.document_id = ? AND e.employee_id = ? AND a.deducted_cents > 0`).pluck();
  const text = (...v: (string | null | undefined)[]) => v.filter((x) => x && x.trim()).join(' · ') || undefined;
  let balance = 0;
  return rows.map((r) => {
    balance += r.given - r.paid;
    const base = { documentId: r.documentId, number: r.number, businessDate: r.businessDate, givenCents: r.given, paidCents: r.paid, balanceAfterCents: balance };
    const id = r.documentId ?? '';
    switch (r.docType) {
      case 'ca.advance': { const a = advance.get(id) as { installmentCents: number; note: string | null } | undefined; return { ...base, kind: 'advance' as const, ...(a ? { installmentCents: a.installmentCents } : {}), ...(a?.note ? { note: a.note } : {}) }; }
      case 'ca.opening': return { ...base, kind: 'opening' as const, ...(r.memo ? { note: r.memo } : {}) };
      case 'pay.run': {
        const p = run.get(id) as { periodStart: string; periodEnd: string } | undefined, paidOff = runAdvances.get(id, employeeId) as string | null;
        return { ...base, kind: 'payroll' as const, ...(p ?? {}), ...(paidOff ? { advances: paidOff } : {}) };
      }
      case 'ca.repayment': {
        const p = repayment.get(id) as { reference: string | null; note: string | null; advance: string | null } | undefined, note = text(p?.reference, p?.note);
        return { ...base, kind: 'repayment' as const, ...(p?.advance ? { advances: p.advance } : {}), ...(note ? { note } : {}) };
      }
      case 'ca.writeoff': { const w = writeoff.get(id) as { reason: string } | undefined; return { ...base, kind: 'writeoff' as const, ...(w?.reason ? { note: w.reason } : {}) }; }
      default: return { ...base, kind: r.documentId ? 'other' as const : 'opening' as const, ...(r.memo ? { note: r.memo } : {}) };
    }
  });
}

/** What standing payroll runs paid of an advance (ca_payroll_applied, Dec 2026): with the repayments, it pays it. */
export function payrollApplied(db: Db, advanceId: string): number {
  return db.prepare(`SELECT COALESCE(SUM(p.amount_cents), 0) FROM ca_payroll_applied p JOIN documents d ON d.id = p.document_id WHERE p.advance_id = ? AND d.status = 'posted'`)
    .pluck().get(advanceId) as number;
}

/**
 * A payroll run being recorded (PAY): what its deduction paid of each advance of the employee. Call inside the run's
 * transaction; parts of nothing are left out.
 */
export function applyPayroll(db: Db, documentId: string, employeeId: string, parts: readonly { advanceId: string; amountCents: number }[]): void {
  const insert = db.prepare('INSERT INTO ca_payroll_applied (document_id, employee_id, advance_id, amount_cents) VALUES (?, ?, ?, ?)');
  for (const p of parts) if (p.amountCents > 0) insert.run(documentId, employeeId, p.advanceId, p.amountCents);
}

/** Recorded repayments applied to an advance (up to asOf): it cannot be cancelled before them, and they pay it. */
export function appliedRepayments(db: Db, advanceId: string, asOf?: string): { id: string; number: string; amountCents: number }[] {
  return db
    .prepare(
      `SELECT d.id, d.number, r.amount_cents AS amountCents FROM ca_repayments r JOIN documents d ON d.id = r.document_id
       WHERE r.advance_id = @a AND d.status = 'posted' AND (@asOf IS NULL OR d.business_date <= @asOf) ORDER BY d.posted_at`,
    )
    .all({ a: advanceId, asOf: asOf ?? null }) as { id: string; number: string; amountCents: number }[];
}

/**
 * The payroll deduction plan (E11 "installment plan per run"): repayments settle the oldest advance first, so the open
 * advances are the newest ones that make up the balance. The deduction per run is the sum of their instalments, never
 * more than the balance.
 * A payroll passes its date (PAY-1: the period's last day, maybe before today): advances given after it are not deducted
 * yet, and what is owed is the lowest balance from that day on, so 1210 never goes negative on any day.
 * Repayments and write-offs come along with the balance after each (the employee's cash advance view).
 * `leaveOut` (a payroll with advances picked after its period, the owner's request, Dec 2026): the advances dated after
 * `after` and not in `keep` wait for the next payroll; what is unpaid of them is not deducted now.
 */
export function advanceSchedule(
  db: Db, employeeId: string, asOf?: string, leaveOut?: { after: string; keep: ReadonlySet<string> },
): { outstandingCents: number; installmentCents: number; open: OpenAdvance[]; settlements: Settlement[] } {
  const all = db
    .prepare(
      `SELECT c.document_id AS documentId, d.number, c.amount_cents AS amountCents, c.installment_cents AS installmentCents, d.business_date AS businessDate
       FROM ca_advances c JOIN documents d ON d.id = c.document_id WHERE c.employee_id = @e AND d.status = 'posted' AND (@asOf IS NULL OR d.business_date <= @asOf)
       ORDER BY d.posted_at DESC, d.number DESC`,
    )
    .all({ e: employeeId, asOf: asOf ?? null }) as Omit<OpenAdvance, 'openCents'>[];
  // A repayment applied to an advance and a payroll's part of it (Dec 2026) pay it.
  const unpaidOf = (a: { documentId: string; amountCents: number }) =>
    a.amountCents - appliedRepayments(db, a.documentId).reduce((sum, r) => sum + r.amountCents, 0) - payrollApplied(db, a.documentId);
  const waits = (a: { documentId: string; businessDate: string }) => !!leaveOut && a.businessDate > leaveOut.after && !leaveOut.keep.has(a.documentId);
  const waiting = all.filter(waits).reduce((s, a) => s + Math.max(0, unpaidOf(a)), 0);
  const owed = asOf ? owedFrom(db, employeeId, asOf) : caBalance(db, employeeId);
  const outstanding = waiting > 0 ? Math.max(0, owed - waiting) : owed;
  const advances = all.filter((a) => !waits(a));
  const open: OpenAdvance[] = [];
  let left = outstanding;
  for (const a of advances) {
    if (left <= 0) break;
    // A repayment applied to this advance pays it (the owner's request, Nov 2026): paid in full, it is no longer
    // deducted. The rest of the balance stays on the other advances, newest first. A repayment dated after a payroll
    // made later counts too, as it does in what is owed (owedFrom: the lowest balance from that day on).
    const unpaid = unpaidOf(a);
    if (unpaid <= 0) continue;
    const openCents = Math.min(unpaid, left);
    open.push({ ...a, openCents });
    left -= openCents;
  }
  const planned = open.reduce((s, a) => s + a.installmentCents, 0);
  return { outstandingCents: outstanding, installmentCents: Math.min(planned, Math.max(0, outstanding)), open, settlements: settlements(db, employeeId, asOf) };
}

/** One cash advance: its employee, number, date and whether it stands (a payroll picking it checks these). */
export function advanceOf(db: Db, documentId: string): { employeeId: string; number: string; businessDate: string; posted: boolean } | undefined {
  const r = db
    .prepare(`SELECT c.employee_id AS employeeId, d.number, d.business_date AS businessDate, d.status FROM ca_advances c JOIN documents d ON d.id = c.document_id WHERE c.document_id = ?`)
    .get(documentId) as { employeeId: string; number: string; businessDate: string; status: string } | undefined;
  return r && { employeeId: r.employeeId, number: r.number, businessDate: r.businessDate, posted: r.status === 'posted' };
}

/**
 * Cash advances given after a day and up to another, not paid back yet (the owner's request, Dec 2026: a payroll may
 * pick them, although they came after its period ended), oldest first.
 */
export function advancesBetween(db: Db, after: string, until: string): { documentId: string; number: string; employeeId: string; employeeName: string; businessDate: string; amountCents: number; installmentCents: number; unpaidCents: number }[] {
  const rows = db
    .prepare(
      `SELECT c.document_id AS documentId, d.number, c.employee_id AS employeeId, c.employee_name AS employeeName, d.business_date AS businessDate, c.amount_cents AS amountCents,
         c.installment_cents AS installmentCents FROM ca_advances c JOIN documents d ON d.id = c.document_id
       WHERE d.status = 'posted' AND d.business_date > ? AND d.business_date <= ? ORDER BY d.business_date, d.number`,
    )
    .all(after, until) as Omit<ReturnType<typeof advancesBetween>[number], 'unpaidCents'>[];
  return rows
    .map((a) => ({ ...a, employeeName: employee(db, a.employeeId)?.name ?? a.employeeName, unpaidCents: Math.min(a.amountCents - appliedRepayments(db, a.documentId).reduce((s, r) => s + r.amountCents, 0) - payrollApplied(db, a.documentId), caBalance(db, a.employeeId)) }))
    .filter((a) => a.unpaidCents > 0);
}

/** A damage or loss charge still owed by an employee (CA ca_charges): what is left (GL 1290, by the charge) and its instalment. */
export interface OpenCharge { id: string; number: string; what: string; installmentCents: number; owedCents: number }

/**
 * An employee's recorded damage or loss charges with something still owed on a business date, oldest first: what the
 * next payroll takes back (PAY), an instalment each, at most 20% of the pay.
 */
export function openCharges(db: Db, employeeId: string, asOf?: string): OpenCharge[] {
  const account = resolveAccount(db, { role: 'OTHER_RECEIVABLES' }).id;
  const rows = db.prepare(`SELECT c.document_id AS id, d.number, c.what, c.installment_cents AS installmentCents FROM ca_charges c JOIN documents d ON d.id = c.document_id
      WHERE c.employee_id = @employeeId AND d.status = 'posted' AND (@asOf IS NULL OR d.business_date <= @asOf) ORDER BY d.posted_at`)
    .all({ employeeId, asOf: asOf ?? null }) as Omit<OpenCharge, 'owedCents'>[];
  return rows
    // As with an advance (owedFrom): what a payroll recorded out of order took already is not taken twice.
    .map((c) => ({ ...c, owedCents: asOf ? lowestFrom(db, account, 'l.ref_doc_id = ?', c.id, asOf) : accountBalance(db, account, { refDocId: c.id }) }))
    .filter((c) => c.owedCents > 0);
}
