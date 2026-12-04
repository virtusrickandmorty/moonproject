/**
 * Tax a customer already withheld on a job order (the owner's request, Dec 2026: "allow to deduct all the amount of the
 * JO in withholding tax because some downpayments were not deducted with withholding"). A customer who paid the
 * downpayment in full withholds at the last payment on the whole job order: the collection form offers that, and the
 * collection's check accepts it, less what was withheld on the job order before so nothing is withheld twice.
 * Counted from standing documents: collections paid on the job order (a collection paid on several things shares its
 * tax by what each got) and 2307s received with no cash on its invoices (col_cwt_only, the job order as receivable).
 */
import { applyRate, vatFromGross } from '@moonproject/shared';
import type { Db } from '../../platform/db/driver.ts';

export interface Withheld { cwtCents: number; vatWithheldCents: number }

/** Tax withheld on a job order so far; `exceptId` leaves out a collection being edited (it is cancelled when the edit is recorded). */
export function withheldOn(db: Db, jobOrderId: string, exceptId?: string): Withheld {
  const shares = db.prepare(`SELECT c.cwt_cents AS cwt, c.vat_withheld_cents AS vat, a.amount_cents AS amount,
      (SELECT SUM(x.amount_cents) FROM col_applications x WHERE x.document_id = c.document_id)
        + (SELECT COALESCE(SUM(s.amount_cents), 0) FROM col_sale_applications s WHERE s.document_id = c.document_id) + c.unapplied_cents AS base
    FROM col_applications a JOIN col_collections c ON c.document_id = a.document_id JOIN documents d ON d.id = c.document_id
    WHERE a.job_order_id = @jo AND d.status = 'posted' AND d.id <> @except AND (c.cwt_cents > 0 OR c.vat_withheld_cents > 0)`)
    .all({ jo: jobOrderId, except: exceptId ?? '' }) as { cwt: number; vat: number; amount: number; base: number }[];
  const share = (cents: number, r: { amount: number; base: number }) => (r.base > 0 ? Math.round((cents * r.amount) / r.base) : 0);
  const { only } = db.prepare(`SELECT COALESCE(SUM(w.cwt_cents), 0) AS only FROM col_cwt_only w JOIN documents d ON d.id = w.document_id
    WHERE w.ar_ref_id = ? AND d.status = 'posted' AND d.id <> ?`).get(jobOrderId, exceptId ?? '') as { only: number };
  return {
    cwtCents: shares.reduce((s, r) => s + share(r.cwt, r), 0) + only,
    vatWithheldCents: shares.reduce((s, r) => s + share(r.vat, r), 0),
  };
}

/**
 * Tax due on the whole of a job order of `totalCents` (VAT included) at `bp`, less what was withheld on it before:
 * never below zero.
 */
export function wholeJobOrderTax(totalCents: number, vatBp: number, bp: number, before: number): number {
  return Math.max(0, applyRate(vatFromGross(totalCents, vatBp).netCents, bp) - before);
}
