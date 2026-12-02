/**
 * Watching what website visitors do (the owner's request, Dec 2026: "in the console make an insight monitoring of the
 * marketing website to see and read the behavior of the visitor"). Builds on the anonymous counting (insights.ts):
 *  - "Still here": while a website page is open and in view, the browser says so every half minute (POST
 *    /api/shp/presence), so a visitor who only reads is seen and each visit's length is known (shp_presence).
 *  - GET /api/shp/activity (shp.view): who is on the website now, each recent visit as steps in order (pages, products
 *    opened, cart, searches, checkout…), and how visitors behave: how long they stay, pages a visit, who leaves after one
 *    page, first-time and returning visitors, the pages they arrive on and the pages they leave from.
 * Still anonymous: a random id from the visitor's browser, never a name, address, cookie or IP; "Don't count me", a
 * browser asking not to be tracked, and staff are not counted (the website's own insights.ts decides).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { manilaDate, manilaTimestamp } from '@moonproject/shared';
import type { AppDeps } from '../../app.ts';
import type { Db } from '../../platform/db/driver.ts';
import { stamp, today } from '../../platform/clock.ts';
import { cityOf, deviceOf, plusDays } from './insights.ts';

/** A visit counts as "on the website now" while its last sign of life is this recent (the browser says so every 30 s). */
export const LIVE_MS = 2 * 60_000;
const id = z.string().regex(/^[a-z0-9]{8,40}$/);
const beat = z.object({ visitor: id, session: id, page: z.string().regex(/^\/[A-Za-z0-9/_-]{0,80}$/).optional() }).strict();

export function shpActivityRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, clock } = deps;
  // "Still here" from an open website page (anyone; limited by its own allowance in engine/security/public-requests.ts).
  app.post('/api/shp/presence', { config: { permission: 'public' }, bodyLimit: 1024 }, async (req, reply) => {
    const b = beat.parse(req.body);
    const at = stamp(clock);
    // A visit belongs to the browser that started it: another visitor id on the same visit changes nothing.
    db.prepare(`INSERT INTO shp_presence (session, visitor, day, first_at, last_at, page, device, city, beats) VALUES (@session, @visitor, @day, @at, @at, @page, @device, @city, 1)
      ON CONFLICT (session) DO UPDATE SET last_at = MAX(last_at, excluded.last_at), page = COALESCE(excluded.page, page), beats = beats + 1 WHERE visitor = excluded.visitor`)
      .run({ session: b.session, visitor: b.visitor, day: today(clock), at, page: b.page ?? null,
        device: deviceOf(String(req.headers['user-agent'] ?? '')), city: cityOf(req.headers['cf-ipcity']) });
    return reply.code(204).send();
  });

  app.get('/api/shp/activity', { config: { permission: 'shp.view' } }, async (req) => {
    const q = req.query as { days?: string; visits?: string };
    const days = Math.min(365, Math.max(1, Number(q.days ?? 30) || 30));
    const visits = Math.min(200, Math.max(1, Number(q.visits ?? 30) || 30));
    return activity(db, clock.now(), days, visits);
  });
}

export type StepKind = 'page' | 'product' | 'cart' | 'wish' | 'search' | 'category' | 'checkout' | 'order' | 'quote';
export interface Step { at: string; kind: StepKind; page?: string; product?: string; query?: string; results?: number; category?: string }
export interface Visit {
  /** A short tag of the visitor's random id, to see the same browser come back; not a name. */
  visitorTag: string;
  startedAt: string; lastAt: string; seconds: number; live: boolean;
  device: string; city: string | null; source: string | null;
  /** 1 on the visitor's first visit, 2 on the next… */
  visitNumber: number;
  pageNow: string | null; pages: number;
  steps: Step[]; moreSteps: number;
}

interface Row { session: string; visitor: string; first_at: string; last_at: string }
const secondsBetween = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));
const STEPS = 60;
/** How long visits last, in plain bands. */
const LENGTHS: [string, number][] = [['Under 10 seconds', 10], ['10 seconds to 1 minute', 60], ['1 to 3 minutes', 180], ['3 to 10 minutes', 600], ['Over 10 minutes', Infinity]];

/** Visits whose last sign of life is in [from, to] days, newest first: events and "still here" together. */
function visitsBetween(db: Db, from: string, to: string): Row[] {
  return db.prepare(`SELECT session, MIN(visitor) AS visitor, MIN(first_at) AS first_at, MAX(last_at) AS last_at FROM (
      SELECT session, MIN(visitor) AS visitor, MIN(at) AS first_at, MAX(at) AS last_at FROM shp_events WHERE day BETWEEN @from AND @to GROUP BY session
      UNION ALL SELECT session, visitor, first_at, last_at FROM shp_presence WHERE day BETWEEN @from AND @to
    ) GROUP BY session ORDER BY last_at DESC, session`).all({ from, to }) as Row[];
}

/** One visit, as its steps in order. */
function visitOf(db: Db, r: Row, liveSince: string): Visit {
  const presence = db.prepare('SELECT * FROM shp_presence WHERE session = ?').get(r.session) as { device: string; city: string | null; page: string | null; first_at: string; last_at: string } | undefined;
  const events = db.prepare(`SELECT e.at, e.kind, e.page, e.query, e.results, e.category, e.source, e.device, e.city, p.name AS product
    FROM shp_events e LEFT JOIN shp_products p ON p.id = e.product_id WHERE e.session = ? ORDER BY e.id`).all(r.session) as
    { at: string; kind: StepKind; page: string | null; query: string | null; results: number | null; category: string | null; source: string | null; device: string; city: string | null; product: string | null }[];
  const steps = events.map((e): Step => ({ at: e.at, kind: e.kind, ...(e.page ? { page: e.page } : {}), ...(['product', 'cart', 'wish', 'order'].includes(e.kind) ? { product: e.product ?? 'A product no longer shown' } : {}),
    ...(e.query ? { query: e.query } : {}), ...(e.results !== null ? { results: e.results } : {}), ...(e.category ? { category: e.category } : {}) }));
  const pagesSeen = events.filter((e) => e.kind === 'page');
  // Which visit of this browser it is: its earlier visits started before this one.
  const { earlier } = db.prepare(`SELECT COUNT(*) AS earlier FROM (SELECT session FROM shp_events WHERE visitor = @v AND session <> @s GROUP BY session HAVING MIN(at) < @at
      UNION SELECT session FROM shp_presence WHERE visitor = @v AND session <> @s AND first_at < @at)`).get({ v: r.visitor, s: r.session, at: r.first_at }) as { earlier: number };
  return {
    visitorTag: r.visitor.slice(0, 4).toUpperCase(),
    startedAt: r.first_at, lastAt: r.last_at, seconds: secondsBetween(r.first_at, r.last_at), live: r.last_at >= liveSince,
    device: presence?.device ?? events[0]?.device ?? 'computer', city: presence?.city ?? events.find((e) => e.city)?.city ?? null,
    source: pagesSeen[0]?.source ?? null, visitNumber: earlier + 1,
    pageNow: presence?.page ?? pagesSeen.at(-1)?.page ?? null, pages: pagesSeen.length,
    steps: steps.slice(-STEPS), moreSteps: Math.max(0, steps.length - STEPS),
  };
}

/** Who is on the website now, the latest `visits` visits as steps, and how visitors behaved over the last `days` days. */
export function activity(db: Db, now: Date, days: number, visits = 30) {
  const to = manilaDate(now), from = plusDays(to, -(days - 1));
  const liveSince = manilaTimestamp(new Date(now.getTime() - LIVE_MS));
  const all = visitsBetween(db, from, to);
  // Now: the visits seen in the last two minutes (yesterday's too, past midnight).
  const nowRows = visitsBetween(db, plusDays(to, -1), to).filter((r) => r.last_at >= liveSince);
  const live = nowRows.map((r) => visitOf(db, r, liveSince));
  const recent = all.slice(0, visits).map((r) => visitOf(db, r, liveSince));

  // How they behave, over the period.
  const perVisit = new Map((db.prepare(`SELECT session, SUM(kind = 'page') AS pages, SUM(kind <> 'page') AS actions,
      (SELECT x.page FROM shp_events x WHERE x.session = e.session AND x.kind = 'page' ORDER BY x.id LIMIT 1) AS entry,
      (SELECT x.page FROM shp_events x WHERE x.session = e.session AND x.kind = 'page' ORDER BY x.id DESC LIMIT 1) AS exit
    FROM shp_events e WHERE day BETWEEN ? AND ? GROUP BY session`).all(from, to) as { session: string; pages: number; actions: number; entry: string | null; exit: string | null }[])
    .map((v) => [v.session, v]));
  const lengths = all.map((r) => secondsBetween(r.first_at, r.last_at)).sort((a, b) => a - b);
  const middle = lengths.length ? (lengths.length % 2 ? lengths[(lengths.length - 1) / 2]! : Math.round((lengths[lengths.length / 2 - 1]! + lengths[lengths.length / 2]!) / 2)) : 0;
  const withPages = [...perVisit.values()].filter((v) => v.pages > 0);
  const tally = (pick: (v: { entry: string | null; exit: string | null }) => string | null) => Object.entries(withPages.reduce<Record<string, number>>((acc, v) => {
    const p = pick(v); if (p) acc[p] = (acc[p] ?? 0) + 1; return acc;
  }, {})).map(([page, visits]) => ({ page, visits })).sort((a, b) => b.visits - a.visits || a.page.localeCompare(b.page)).slice(0, 8);
  // First-time or returning: a returning visitor had a visit before this period, or more than one in it.
  const visitors = db.prepare(`SELECT visitor, MIN(first_at) AS first, COUNT(*) AS visits FROM (
      SELECT visitor, session, MIN(at) AS first_at FROM shp_events GROUP BY visitor, session
      UNION SELECT visitor, session, first_at FROM shp_presence) WHERE visitor IN (
      SELECT visitor FROM shp_events WHERE day BETWEEN @from AND @to UNION SELECT visitor FROM shp_presence WHERE day BETWEEN @from AND @to)
    GROUP BY visitor`).all({ from, to }) as { visitor: string; first: string; visits: number }[];
  const returning = visitors.filter((v) => v.visits > 1).length;

  return {
    from, to, days, liveMinutes: LIVE_MS / 60_000, live, recent, moreVisits: Math.max(0, all.length - recent.length),
    behaviour: {
      visits: all.length,
      typicalSeconds: middle,
      pagesPerVisit: withPages.length ? Math.round((withPages.reduce((s, v) => s + v.pages, 0) / withPages.length) * 10) / 10 : 0,
      leftAfterOnePage: withPages.filter((v) => v.pages === 1 && v.actions === 0).length,
      visitsWithPages: withPages.length,
      newVisitors: visitors.length - returning, returningVisitors: returning,
      lengths: LENGTHS.map(([label, under], i) => ({ label, visits: lengths.filter((s) => s >= (i ? LENGTHS[i - 1]![1] : 0) && s < under).length })),
      entryPages: tally((v) => v.entry), exitPages: tally((v) => v.exit),
    },
  };
}
