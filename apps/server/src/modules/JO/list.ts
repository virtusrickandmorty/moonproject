/**
 * The job order list (read-only): the rows of the general document list (newest first, the same paging, status and date
 * filters), with each order's balance due (PLAN H3, worked out from the ledger, NR-2), and a search that also reads
 * what was ordered. The search takes each typed word on its own, in any order, singular or plural, and ignores hyphens and
 * spaces inside a word, so "rowing jerseys" finds "Jersey for the rowing team" and "tshirt" finds "T-shirt".
 * `unpaid=1` keeps only the recorded job orders with a balance left to pay (the owner's request, Dec 2026); the balance
 * comes from the ledger, so it is worked out per order after the search and dates.
 */
import type { FastifyInstance } from 'fastify';
import { AppError, isBusinessDate } from '@moonproject/shared';
import type { Db } from '../../platform/db/driver.ts';
import { today, type Clock } from '../../platform/clock.ts';
import { joMoney } from './public.ts';
import { awaitingInvoice } from './doctypes/invoice-record.ts';
import { releasableLines } from './doctypes/release.ts';
import { currentStage, isAbandoned, stockPlaceOf } from './stages.ts';
import { isOutForDelivery } from './received.ts';

export type JoListFilters = { q?: string; from?: string; to?: string; unpaid?: string };

/** A typed word as the patterns it is looked for with: as typed, and without its plural ending. */
export function searchWords(q: string): string[] {
  return [...new Set(q.toLowerCase().split(/[\s,;/]+/).map((w) => w.trim()).filter(Boolean))].slice(0, 8)
    .map((w) => (w.length > 4 && w.endsWith('es') && /(s|x|z|ch|sh)es$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}
const like = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/** Hyphens and spaces taken out, so "t-shirt", "t shirt" and "tshirt" read the same. */
const squeeze = (sql: string) => `REPLACE(REPLACE(LOWER(${sql}), '-', ''), ' ', '')`;

function filtersOf(query: JoListFilters): { where: string; params: Record<string, string | null> } {
  const q = (query.q ?? '').trim();
  if (q.length > 100) throw new AppError('BAD_SEARCH', 'Type at most 100 characters to search.', 400);
  for (const [which, d] of [['first', query.from], ['last', query.to]] as const) {
    if (d !== undefined && d !== '' && !isBusinessDate(d)) throw new AppError('BAD_DATE', `Type the ${which} date like 2026-09-30.`, 400);
  }
  if (query.unpaid !== undefined && query.unpaid !== '' && query.unpaid !== '1') throw new AppError('BAD_FILTER', 'Unpaid is 1 or left out.', 400);
  const params: Record<string, string | null> = { from: query.from || null, to: query.to || null };
  const each = searchWords(q).map((w, i) => {
    params[`w${i}`] = like(w);
    params[`s${i}`] = like(w.replace(/-/g, ''));
    return `(LOWER(d.number) LIKE @w${i} ESCAPE '\\' OR LOWER(d.summary) LIKE @w${i} ESCAPE '\\' OR LOWER(o.customer_name) LIKE @w${i} ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM jo_lines l WHERE l.document_id = d.id AND (LOWER(l.description) LIKE @w${i} ESCAPE '\\' OR ${squeeze('l.description')} LIKE @s${i} ESCAPE '\\')))`;
  });
  const where = [...each, '(@from IS NULL OR d.business_date >= @from)', '(@to IS NULL OR d.business_date <= @to)'].join(' AND ');
  return { where, params };
}

/** The first item of an order the search words are found in, to show why it matched; null when no item has them all. */
function matchedItem(db: Db, id: string, words: string[]): string | null {
  const lines = db.prepare('SELECT description FROM jo_lines WHERE document_id = ? ORDER BY line_no').pluck().all(id) as string[];
  const flat = (s: string) => s.toLowerCase().replace(/[-\s]/g, '');
  return lines.find((l) => words.every((w) => l.toLowerCase().includes(w) || flat(l).includes(w.replace(/-/g, '')))) ?? null;
}

export function joListRoutes(app: FastifyInstance, db: Db, clock: Clock): void {
  const FROM = 'FROM documents d JOIN jo_orders o ON o.document_id = d.id WHERE d.doc_type = \'jo.job_order\'';

  /** As GET /api/docs/jo.job_order, with `balanceDueCents` (0 once cancelled), `matchedItem` when a search found it in an item, and `awaitingInvoice`. */
  app.get<{ Querystring: JoListFilters & { limit?: string; before?: string; status?: string } }>('/api/jo/list', { config: { permission: 'jo.view' } }, async (req) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 25) || 25, 1), 200);
    const { where, params } = filtersOf(req.query);
    // Unpaid: only recorded orders, the balance worked out for each until the page is full (a cancelled one owes nothing).
    const unpaid = req.query.unpaid === '1';
    if (unpaid && req.query.status === 'cancelled') return [];
    const found = db.prepare(`SELECT d.id, d.number, d.business_date, d.status, d.total_cents, d.summary, d.posted_at, d.cancelled_at, d.cancel_reason,
        d.replaces_id, d.replaced_by_id, d.external_number, o.customer_name, o.due_date, o.priority,
        (SELECT COALESCE(SUM(l.qty), 0) FROM jo_lines l WHERE l.document_id = d.id) AS pieces ${FROM} AND (@before IS NULL OR d.posted_at < @before) AND (@status IS NULL OR d.status = @status)
        AND ${where} ORDER BY d.posted_at DESC, d.number DESC ${unpaid ? '' : 'LIMIT @limit'}`)
      .all({ ...params, before: req.query.before ?? null, status: unpaid ? 'posted' : req.query.status ?? null, ...(unpaid ? {} : { limit }) }) as Record<string, unknown>[];
    const balance = new Map<string, number>();
    const owed = (r: Record<string, unknown>) => {
      const id = r.id as string;
      if (!balance.has(id)) balance.set(id, r.status === 'posted' ? joMoney(db, id).balanceDueCents : 0);
      return balance.get(id)!;
    };
    const rows = unpaid ? found.filter((r) => owed(r) > 0).slice(0, limit) : found;
    const words = searchWords(req.query.q ?? '');
    return rows.map((r) => ({
      id: r.id, number: r.number, businessDate: r.business_date, status: r.status, totalCents: r.total_cents, summary: r.summary,
      postedAt: r.posted_at, cancelledAt: r.cancelled_at ?? null, cancelReason: r.cancel_reason ?? null, replacesId: r.replaces_id ?? null,
      replacedById: r.replaced_by_id ?? null, externalNumber: r.external_number ?? null,
      // What the row shows instead of the long summary (the owner's request, Oct 2026): who, how many, when, how far.
      customerName: r.customer_name, dueDate: r.due_date, priority: r.priority, pieces: r.pieces,
      stage: currentStage(db, r.id as string),
      // Everything is out but a delivery's receiver is not typed yet: shown as Out for delivery (the owner's rule, Nov 2026).
      outForDelivery: r.status === 'posted' && isOutForDelivery(db, r.id as string, currentStage(db, r.id as string)),
      balanceDueCents: owed(r),
      matchedItem: words.length ? matchedItem(db, r.id as string, words) : null,
      // Releases waiting for their booklet invoice (the row's Invoice action); none once cancelled.
      awaitingInvoice: r.status === 'posted' ? awaitingInvoice(db, r.id as string).map((x) => ({ id: x.id, number: x.number })) : [],
      // Something may go out now (the row's Release slip action): an item whose production is done, pieces left.
      ...(() => {
        // Made for stock (TPL, the website shop): its finished pieces go into stock, never on a release slip.
        const place = stockPlaceOf(db, r.id as string);
        const ready = r.status === 'posted' && !isAbandoned(db, r.id as string) && releasableLines(db, r.id as string).size > 0;
        return { readyToRelease: ready && !place, stockPlace: place && ready ? place : null };
      })(),
    }));
  });

  /**
   * The job orders at a glance (the list's figures, the owner's request, Oct 2026): recorded job orders not yet fully
   * released, those in production, ready to release, past their due date, and the balance left to collect on them all.
   */
  app.get('/api/jo/list/summary', { config: { permission: 'jo.view' } }, async () => {
    const date = today(clock);
    const rows = db.prepare(`SELECT d.id, o.due_date AS dueDate ${FROM} AND d.status = 'posted'`).all() as { id: string; dueDate: string }[];
    let open = 0, inProduction = 0, ready = 0, late = 0, balanceDueCents = 0;
    for (const r of rows) {
      balanceDueCents += joMoney(db, r.id).balanceDueCents;
      const stage = currentStage(db, r.id);
      if (stage === 'released' || stage === 'closed' || isAbandoned(db, r.id)) continue;
      open++;
      if (stage === 'in_production') inProduction++;
      if (stage === 'ready' || (stage === 'partially_released' && !isOutForDelivery(db, r.id, stage))) ready++;
      if (r.dueDate < date) late++;
    }
    return { open, inProduction, ready, late, balanceDueCents };
  });

  /** How many job orders the same filters find, recorded and cancelled (the list's tabs). */
  app.get<{ Querystring: JoListFilters }>('/api/jo/list/counts', { config: { permission: 'jo.view' } }, async (req) => {
    const { where, params } = filtersOf(req.query);
    if (req.query.unpaid === '1') {
      // Unpaid: the recorded orders these filters find with a balance left to pay; a cancelled one owes nothing.
      const ids = db.prepare(`SELECT d.id ${FROM} AND d.status = 'posted' AND ${where}`).pluck().all(params) as string[];
      const n = ids.filter((id) => joMoney(db, id).balanceDueCents > 0).length;
      return { all: n, posted: n, cancelled: 0 };
    }
    const rows = db.prepare(`SELECT d.status, COUNT(*) AS n ${FROM} AND ${where} GROUP BY d.status`).all(params) as { status: string; n: number }[];
    const n = (status: string) => rows.find((r) => r.status === status)?.n ?? 0;
    return { all: n('posted') + n('cancelled'), posted: n('posted'), cancelled: n('cancelled') };
  });
}
