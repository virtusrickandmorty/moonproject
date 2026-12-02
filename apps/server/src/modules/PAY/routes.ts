import type { FastifyInstance } from 'fastify';
import { isPractice, markPractice } from './practice.ts';
import { z } from 'zod';
import { badRequest, notFound, toCsv, type CsvCell } from '@moonproject/shared';
import type { AppDeps } from '../../app.ts';
import { stamp, today } from '../../platform/clock.ts';
import { tx } from '../../platform/db/driver.ts';
import { resolveAccount } from '../../engine/ledger/accounts.ts';
import { BACKDATE_PERMISSION, clockGuard } from '../../engine/documents/lifecycle.ts';
import { currentUser } from '../../engine/security/routes.ts';
import { PAY_GROUPS, employee, employeesInGroup, payoutOf, payoutQrOf, payoutQrPicture } from '../EMP/public.ts';
import { runDoc } from './doctypes/run.ts';
import { releaseStatus } from './doctypes/release.ts';
import { addDays, periodEndOf, periodRuleOf } from './run-calc.ts';
import { listLoans, registerLoan, stopLoan, updateLoan, withTotals } from './loans.ts';
import { annualTableAt, hdmfRateAt, payRulesAt, phicRateAt, sssRateAt, wtaxTableAt } from './statutory.ts';
import { addPrior, updatePrior } from './prior.ts';
import { afterCutoff } from './after-cutoff.ts';
import { advancesBetween } from '../CA/public.ts';
import { ownPayslips } from './own.ts';
import { payHistory } from './history.ts';
import { data2316, employeesPaidIn, priorRows } from './year-end.ts';
import { SCHEDULE_1, SCHEDULE_2, alphalist, asCsv } from './alphalist.ts';

export function payRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, clock } = deps;
  if (deps.practice) markPractice(db);

  /**
   * Payslips of a run (F4): per employee the earning lines, deductions (each government loan with what is left of it),
   * net pay, the cash-advance balance after the run, year-to-date gross pay, tax and 13th-month accrual from recorded
   * runs up to this one, and the year's 13th-month pay once recorded (TH13-).
   */
  app.get<{ Params: { id: string } }>('/api/pay/runs/:id/payslips', { config: { permission: 'pay.run.view' } }, async (req) => {
    const head = db.prepare(`SELECT d.number, d.status, d.business_date AS payDate, d.posted_at AS postedAt FROM documents d WHERE d.id = ? AND d.doc_type = 'pay.run'`).get(req.params.id) as
      | { number: string; status: string; payDate: string; postedAt: string }
      | undefined;
    if (!head) throw notFound('The payroll run');
    const run = runDoc.load(db, req.params.id);
    const ca = resolveAccount(db, { role: 'EMP_ADVANCES' }).id;
    const caAfter = db.prepare(
      `SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) FROM journal_lines l JOIN journals j ON j.id = l.journal_id
       WHERE l.account_id = ? AND l.party_type = 'employee' AND l.party_id = ? AND j.created_at <= ?`,
    ).pluck();
    const ytd = db.prepare(
      `SELECT COALESCE(SUM(e.gross_cents), 0) AS grossCents, COALESCE(SUM(e.wtax_cents - e.wtax_refund_cents), 0) AS wtaxCents, COALESCE(SUM(e.thirteenth_cents), 0) AS thirteenthCents
       FROM pay_run_employees e JOIN pay_runs r ON r.document_id = e.document_id
       JOIN documents d ON d.id = r.document_id WHERE d.status = 'posted' AND e.employee_id = ? AND r.period_end BETWEEN ? AND ?`,
    );
    const thirteenth = db.prepare(
      `SELECT d.id, d.number, t.amount_cents AS amountCents FROM pay_thirteenth_employees t JOIN pay_thirteenths h ON h.document_id = t.document_id JOIN documents d ON d.id = t.document_id
       WHERE d.status = 'posted' AND h.year = ? AND t.employee_id = ? ORDER BY d.number`,
    );
    return {
      number: head.number, status: head.status, payDate: head.payDate, payGroup: run.payGroup, periodStart: run.periodStart, periodEnd: run.periodEnd, contributionMonth: run.contributionMonth,
      employees: run.employees.map((e) => ({
        ...e, caBalanceAfterCents: caAfter.get(ca, e.employeeId, head.postedAt) as number,
        ytd: ytd.get(e.employeeId, `${run.periodEnd.slice(0, 4)}-01-01`, run.periodEnd) as { grossCents: number; wtaxCents: number; thirteenthCents: number },
        thirteenthPaid: thirteenth.all(+run.periodEnd.slice(0, 4), e.employeeId) as { id: string; number: string; amountCents: number }[],
      })),
    };
  });

  /** The signed-in worker's own payslips for the floor app (own.ts): net pay and its breakdown, theirs only. */
  /** One employee's payrolls for their page; their 13th-month pay only for those who may see it. */
  app.get<{ Params: { id: string } }>('/api/pay/employees/:id/history', { config: { permission: 'pay.run.view' } }, async (req) =>
    ({ rows: payHistory(db, req.params.id, currentUser(req).permissions.has('pay.thirteenth.view')) }));
  app.get('/api/pay/my-payslips', { config: { permission: 'pay.own.view' } }, async (req) => ({ payslips: ownPayslips(db, currentUser(req).userId) }));

  /** Government loans (loans.ts): the register with what payroll deducted and what is left; `status=all` includes ended and stopped ones. */
  app.get('/api/pay/loans', { config: { permission: 'pay.loans.view' } }, async (req) => {
    const q = z.object({ employeeId: z.uuid().optional(), status: z.enum(['open', 'all']).optional() }).strict().parse(req.query);
    return listLoans(db, q, today(clock));
  });
  const who = (req: Parameters<typeof currentUser>[0]) => ({ userId: currentUser(req).userId, at: stamp(clock), today: today(clock) });
  const write = <T extends Parameters<typeof withTotals>[1]>(fn: () => T) => tx(db, () => (clockGuard({ db, clock }), withTotals(db, fn(), today(clock))));
  app.post('/api/pay/loans', { config: { permission: 'pay.loans.manage' } }, async (req) => write(() => registerLoan(db, req.body, who(req))));
  app.put<{ Params: { id: string } }>('/api/pay/loans/:id', { config: { permission: 'pay.loans.manage' } }, async (req) =>
    write(() => updateLoan(db, req.params.id, req.headers['if-match'], req.body, who(req))),
  );
  app.post<{ Params: { id: string } }>('/api/pay/loans/:id/stop', { config: { permission: 'pay.loans.manage' } }, async (req) =>
    write(() => stopLoan(db, req.params.id, req.headers['if-match'], req.body, who(req))),
  );

  /**
   * Who in a run still has net pay to release (the release form), with how each is paid and the version of their bank or
   * GCash QR code, if any (the owner's request, Oct 2026), so whoever releases can scan it to send the pay.
   */
  app.get<{ Params: { id: string } }>('/api/pay/runs/:id/release-status', { config: { permission: 'pay.release.post' } }, async (req) =>
    releaseStatus(db, req.params.id).map((s) => {
      const p = payoutOf(db, s.employeeId);
      return { ...s, payoutMethod: p?.method ?? 'cash', payoutAccount: p?.account ?? null, payoutQrVersion: payoutQrOf(db, s.employeeId)?.version ?? null };
    }),
  );
  /** The QR picture of someone paid in that run, for whoever releases it (who may not see the employee records). */
  app.get<{ Params: { id: string; employeeId: string } }>('/api/pay/runs/:id/payout-qr/:employeeId', { config: { permission: 'pay.release.post' } }, async (req, reply) => {
    const q = releaseStatus(db, req.params.id).some((s) => s.employeeId === req.params.employeeId) ? payoutQrPicture(db, req.params.employeeId) : null;
    if (!q) throw notFound('The QR code');
    return reply.type(q.type).header('Content-Security-Policy', "sandbox; default-src 'none'; frame-ancestors 'none'").header('Cache-Control', 'private, no-store').send(q.data);
  });

  /** Recorded runs and 13th-month pay with net pay not yet released, newest first (the release form's picker). */
  app.get('/api/pay/runs/to-release', { config: { permission: 'pay.release.post' } }, async () => {
    const runs = db
      .prepare(
        `SELECT id, number, kind, payGroup, periodStart, periodEnd FROM (
           SELECT d.id, d.number, d.posted_at, 'run' AS kind, r.pay_group AS payGroup, r.period_start AS periodStart, r.period_end AS periodEnd FROM pay_runs r JOIN documents d ON d.id = r.document_id WHERE d.status = 'posted'
           UNION ALL
           SELECT d.id, d.number, d.posted_at, 'thirteenth', t.pay_group, t.year || '-01-01', t.year || '-12-31' FROM pay_thirteenths t JOIN documents d ON d.id = t.document_id WHERE d.status = 'posted'
         ) ORDER BY posted_at DESC, number DESC`,
      )
      .all() as { id: string; number: string; kind: 'run' | 'thirteenth'; payGroup: string; periodStart: string; periodEnd: string }[];
    // The newest 50 with pay still due: picked after the check, so an old run with one person left unpaid stays on the list.
    return runs.map((r) => ({ ...r, dueCents: releaseStatus(db, r.id).reduce((s, x) => s + x.leftCents, 0) })).filter((r) => r.dueCents > 0).slice(0, 50);
  });

  /**
   * The latest periods of a pay group (ended by today), whether each is recorded, and how many it would pay. `bookOn` is
   * the date the run form sends (PAY-1): the period's last day when that has passed and the user may backdate, else null
   * (today).
   */
  app.get('/api/pay/periods', { config: { permission: 'pay.run.create' } }, async (req) => {
    const { payGroup } = z.object({ payGroup: z.enum(PAY_GROUPS) }).strict().parse(req.query);
    const now = today(clock);
    const backdate = currentUser(req).permissions.has(BACKDATE_PERMISSION);
    const rule = periodRuleOf(db);
    const starts: string[] = [];
    // The practice shop also offers the period under way and the next one (PAY practice.ts); the real shop, ended ones only.
    const from = isPractice(db) ? addDays(now, 31) : now;
    for (let d = from; starts.length < (isPractice(db) ? 8 : 6) && d > addDays(now, -120); d = addDays(d, -1)) {
      const end = periodEndOf(payGroup, d, rule);
      if (end && (end <= now || (isPractice(db) && d <= addDays(now, 16)))) starts.push(d);
    }
    const recorded = db.prepare(`SELECT d.id, d.number FROM pay_runs r JOIN documents d ON d.id = r.document_id WHERE d.status = 'posted' AND r.pay_group = ? AND r.period_start = ?`);
    return starts.map((periodStart) => {
      const periodEnd = periodEndOf(payGroup, periodStart, rule)!;
      return {
        periodStart, periodEnd, employees: employeesInGroup(db, payGroup, periodStart, periodEnd).length,
        recorded: (recorded.get(payGroup, periodStart) as { id: string; number: string } | undefined) ?? null, bookOn: backdate && periodEnd < now ? periodEnd : null,
        ...(periodEnd > now ? { notEnded: true } : {}),
      };
    });
  });

  /** Piece work after a period's last day, not paid yet: the run screen shows what the payroll leaves for the next one. */
  app.get('/api/pay/after-cutoff', { config: { permission: 'pay.run.create' } }, async (req) => {
    const { payGroup, periodStart } = z.object({ payGroup: z.enum(PAY_GROUPS), periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict().parse(req.query);
    const periodEnd = periodEndOf(payGroup, periodStart, periodRuleOf(db));
    if (!periodEnd) throw badRequest('NOT_A_PERIOD', `${periodStart} does not start a payroll period.`);
    return { periodEnd, employees: afterCutoff(db, payGroup, periodStart, periodEnd) };
  });

  /**
   * Cash advances given after a period's last day, in its month and up to today (the owner's request, Dec 2026): the run
   * screen offers them to deduct on that payroll. Only for a run dated its period's last day (one who may backdate);
   * a run dated today takes them anyway.
   */
  app.get('/api/pay/late-advances', { config: { permission: 'pay.run.create' } }, async (req) => {
    const { periodEnd } = z.object({ periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict().parse(req.query);
    const now = today(clock);
    if (!currentUser(req).permissions.has(BACKDATE_PERMISSION) || periodEnd >= now) return [];
    const monthEnd = `${periodEnd.slice(0, 7)}-31`;
    return advancesBetween(db, periodEnd, monthEnd < now ? monthEnd : now);
  });

  /** The 13th-month pay form's years (this year, and last year early in January) and what each group has recorded. */
  app.get('/api/pay/thirteenth/years', { config: { permission: 'pay.thirteenth.create' } }, async () => {
    const year = +today(clock).slice(0, 4);
    const recorded = db
      .prepare(`SELECT t.pay_group AS payGroup, t.year, d.id, d.number FROM pay_thirteenths t JOIN documents d ON d.id = t.document_id WHERE d.status = 'posted' AND t.year >= ? AND t.separated_employee_id IS NULL ORDER BY t.year DESC, d.number`)
      .all(year - 1) as { payGroup: string; year: number; id: string; number: string }[];
    return { years: [year, year - 1], recorded };
  });

  /**
   * Pay before Virtus (prior.ts): this shop's pay before it used Virtus and a previous employer's, per employee
   * and year; changes with If-Match. The accountant's only.
   */
  app.get('/api/pay/prior', { config: { permission: 'pay.prior.view' } }, async (req) => {
    const q = z.object({ employeeId: z.uuid().optional(), year: z.coerce.number().int().min(2000).max(2100).optional() }).strict().parse(req.query);
    return priorRows(db, q);
  });
  const priorWho = (req: Parameters<typeof currentUser>[0]) => ({ userId: currentUser(req).userId, at: stamp(clock), today: today(clock) });
  app.post('/api/pay/prior', { config: { permission: 'pay.prior.manage' } }, async (req) => tx(db, () => (clockGuard({ db, clock }), addPrior(db, req.body, priorWho(req)))));
  app.put<{ Params: { id: string } }>('/api/pay/prior/:id', { config: { permission: 'pay.prior.manage' } }, async (req) =>
    tx(db, () => (clockGuard({ db, clock }), updatePrior(db, req.params.id, req.headers['if-match'], req.body, priorWho(req)))),
  );

  /** A year from the query (?year=2026), this year or earlier. */
  const yearOf = (raw: unknown) => {
    const y = Number(raw);
    if (!Number.isInteger(y) || y < 2000 || y > +today(clock).slice(0, 4)) throw badRequest('BAD_YEAR', 'Pick a year, like 2026.');
    return y;
  };
  const canSeeIds = (req: Parameters<typeof currentUser>[0]) => currentUser(req).permissions.has('emp.view_ids');

  /**
   * BIR 2316 data (year-end.ts): with employeeId, one employee's; without, everyone with pay in the year. TINs only with
   * emp.view_ids.
   */
  app.get<{ Querystring: { year?: string; employeeId?: string } }>('/api/pay/2316', { config: { permission: 'pay.yearend.view' } }, async (req) => {
    const year = yearOf(req.query.year);
    if (req.query.employeeId !== undefined) {
      const e = z.uuid().safeParse(req.query.employeeId).success ? employee(db, req.query.employeeId) : undefined;
      if (!e) throw notFound('The employee');
      return data2316(db, e, year, canSeeIds(req));
    }
    return employeesPaidIn(db, year).map((e) => data2316(db, e, year, canSeeIds(req)));
  });

  /** The 1604-C alphalist (alphalist.ts): JSON, or CSV for the BIR data entry with ?format=csv (&schedule=1 or 2; both when left out). */
  app.get<{ Querystring: { year?: string; format?: string; schedule?: string } }>('/api/pay/alphalist', { config: { permission: 'pay.yearend.view' } }, async (req, reply) => {
    const year = yearOf(req.query.year);
    const list = alphalist(employeesPaidIn(db, year).map((e) => data2316(db, e, year, canSeeIds(req))));
    if (req.query.format !== 'csv') return { year, columns1: SCHEDULE_1, schedule1: list.schedule1, columns2: SCHEDULE_2, schedule2: list.schedule2 };
    const one = req.query.schedule;
    if (one !== undefined && one !== '1' && one !== '2') throw badRequest('BAD_SCHEDULE', 'Pick schedule 1 or 2.');
    const rows: CsvCell[][] = [];
    if (one !== '2') rows.push(...(one ? [] : [[`1604-C ${year} Schedule 1: employees other than minimum wage earners`]]), SCHEDULE_1, ...list.schedule1.map(asCsv));
    if (!one) rows.push([]);
    if (one !== '1') rows.push(...(one ? [] : [[`1604-C ${year} Schedule 2: minimum wage earners`]]), SCHEDULE_2, ...list.schedule2.map(asCsv));
    reply.header('Content-Disposition', `attachment; filename="alphalist-1604c-${year}${one ? `-schedule-${one}` : ''}.csv"`);
    reply.type('text/csv; charset=utf-8');
    return toCsv(rows);
  });

  /** The statutory tables and pay rules in force today (F1), for the accountant to check. */
  app.get('/api/pay/statutory', { config: { permission: 'pay.run.view' } }, async () => {
    const d = today(clock);
    return {
      asOf: d, sss: sssRateAt(db, d), phic: phicRateAt(db, d), hdmf: hdmfRateAt(db, d), rules: payRulesAt(db, d) ?? null,
      wtax: { weekly: wtaxTableAt(db, 'weekly', d), semiMonthly: wtaxTableAt(db, 'semi_monthly', d), monthly: wtaxTableAt(db, 'monthly', d), annual: annualTableAt(db, d) },
    };
  });
}
