/**
 * Payroll (PLAN E11, F3, D5 PAY-RUN / PAY-REL / CA-GIVE): goldens to the centavo (G-23, G-24, daily MWE, holidays and
 * the tax path, weekly piece pay), paid once (N-11), corrections into the next run, G-29 cancel order, and the API rules.
 * Every figure below is worked out by hand from F1 and F3. Made-up people only.
 */
import { describe, expect, it } from 'vitest';
import { cashPlaceId, idem } from '../../../../test/helpers.ts';
import { runInvariants } from '../../../engine/ledger/invariants.ts';
import { trialBalance } from '../../../engine/ledger/queries.ts';
import { tx } from '../../../platform/db/driver.ts';
import { advanceSchedule, caStatement, owing, paidOff } from '../../CA/public.ts';
import { advanceDoc } from '../../CA/doctypes/advance.ts';
import { repaymentDoc } from '../../CA/doctypes/repayment.ts';
import { seedCustomers } from '../../JO/tests/cus-fixture.ts';
import { jobOrderDoc } from '../../JO/doctypes/job-order.ts';
import { entryDoc } from '../../PRD/doctypes/entry.ts';
import { setupLine } from '../../PRD/production.ts';
import { unpaidAssignments } from '../../PRD/public.ts';
import { runDoc } from '../doctypes/run.ts';
import { releaseDoc } from '../doctypes/release.ts';
import { codes, fails, journal, partyBalance, world } from './world.ts';

describe('G-24: monthly office staff ₱15,000, semi-monthly (F3 example C)', () => {
  it('cutoff 1 takes PhilHealth for the month; cutoff 2 trues SSS and Pag-IBIG up to the month; the 13th month accrues each run', async () => {
    const w = await world('2026-09-15');
    const clerk = w.person('Carla Opisina', { payType: 'monthly', payGroup: 'SEMI_MONTHLY', monthlyRateCents: 1_500_000 }, { costCentre: 'office' });
    const c1 = w.record(runDoc, { payGroup: 'SEMI_MONTHLY', periodStart: '2026-09-01' });
    expect(c1.number).toBe('PAY-000001');
    // SSS on ₱7,500 (EE 375, ER 750, EC 10); PhilHealth 5% of ₱15,000 split (375/375); Pag-IBIG 2% of ₱7,500 (150/150).
    expect(journal(w.env, c1.id)).toEqual(['2110 Cr 6,600.00', '2111 Cr 625.00', '2401 Cr 1,135.00', '2402 Cr 750.00', '2403 Cr 300.00', '6101 Dr 7,500.00', '6102 Dr 1,285.00', '6103 Dr 625.00']);

    w.at('2026-09-30');
    const c2 = w.record(runDoc, { payGroup: 'SEMI_MONTHLY', periodStart: '2026-09-16' });
    // PLAN I2 G-24 line for line, plus the ACC-18 accrual (Dr 6103 / Cr 2111 625.00) that D5 PAY-RUN and F3 add each run.
    expect(journal(w.env, c2.id)).toEqual(['2110 Cr 7,075.00', '2111 Cr 625.00', '2401 Cr 1,145.00', '2403 Cr 100.00', '6101 Dr 7,500.00', '6102 Dr 820.00', '6103 Dr 625.00']);
    expect(partyBalance(w.env, '2110', clerk)).toBe(-(660_000 + 707_500));

    // The later run of the month was worked out on top of cutoff 1, so it goes first.
    expect((fails(() => w.cancel(runDoc, c1.id), 'HAS_DEPENDENTS') as { number: string }[]).map((d) => d.number)).toEqual(['PAY-000002']);
    w.cancel(runDoc, c2.id);
    w.cancel(runDoc, c1.id);
    expect(runInvariants(w.db).filter((r) => !r.ok)).toEqual([]);
  });

  it('with the 13th-month accrual switched off (ACC-18), cutoff 2 is exactly G-24', async () => {
    const w = await world('2026-09-15');
    w.db.prepare(
      `INSERT INTO pay_rules (effective_from, minimum_wage_cents, reg_holiday_off_bp, reg_holiday_worked_bp, reg_holiday_rest_bp, special_worked_bp, special_rest_bp, rest_day_worked_bp,
         ot_ordinary_bp, ot_premium_bp, accrue_13th, min_net_pay_cents, source, created_at) VALUES ('2026-09-01', 55000, 10000, 20000, 26000, 13000, 15000, 13000, 12500, 13000, 0, 0, 'Test: expense when paid', 'x')`,
    ).run();
    w.person('Carla Opisina', { payType: 'monthly', payGroup: 'SEMI_MONTHLY', monthlyRateCents: 1_500_000 }, { costCentre: 'office' });
    w.record(runDoc, { payGroup: 'SEMI_MONTHLY', periodStart: '2026-09-01' });
    w.at('2026-09-30');
    const c2 = w.record(runDoc, { payGroup: 'SEMI_MONTHLY', periodStart: '2026-09-16' });
    expect(journal(w.env, c2.id)).toEqual(['2110 Cr 7,075.00', '2401 Cr 1,145.00', '2403 Cr 100.00', '6101 Dr 7,500.00', '6102 Dr 820.00']);
  });
});

describe('monthly staff hired mid-period, with an absence', () => {
  it('₱18,000 a month hired 10 August: 6 of 15 days of the half-month, less one day at the equivalent daily rate', async () => {
    const w = await world('2026-08-15');
    const dee = w.person('Dee Bago', { payType: 'monthly', payGroup: 'SEMI_MONTHLY', monthlyRateCents: 1_800_000 }, { costCentre: 'office', hireDate: '2026-08-10' });
    w.attend([{ employeeId: dee, date: '2026-08-12', status: 'absent' }]);
    const run = w.record(runDoc, { payGroup: 'SEMI_MONTHLY', periodStart: '2026-08-01' });
    const [e] = runDoc.load(w.db, run.id).employees;
    // ₱9,000 × 6/15 = 3,600.00; the day off at ₱18,000 × 12 / 313 = 690.10. SSS minimum MSC; PhilHealth on the monthly rate (450 each);
    // Pag-IBIG 2% of 2,909.90 (58.20 each); no tax; 13th month 2,909.90 / 12 = 242.49.
    expect(e!.lines.map((l) => [l.description, l.amountCents])).toEqual([['Absent, no work no pay', -69_010], ['Half-month salary, 6 of 15 days', 360_000]]);
    expect(journal(w.env, run.id)).toEqual(['2110 Cr 2,151.70', '2111 Cr 242.49', '2401 Cr 760.00', '2402 Cr 900.00', '2403 Cr 116.40', '6101 Dr 2,909.90', '6102 Dr 1,018.20', '6103 Dr 242.49']);
    expect(codes(w.preview(runDoc, { payGroup: 'SEMI_MONTHLY', periodStart: '2026-08-01' }).issues, 'warning')).toEqual(['PRORATED']);
  });
});

describe('G-23 and G-29: a daily MWE with a cash advance, released, then cancelled in order', () => {
  it('CA ₱2,000 given, ₱1,000 deducted; release; the run waits for its release; cancels restore the CA balance', async () => {
    const w = await world('2026-09-30');
    const ana = w.person('Ana Tahi', { payType: 'daily', payGroup: 'SEMI_DAILY', dailyRateCents: 55_000, isMwe: true });
    const cash = cashPlaceId(w.db, '1101');
    const ca = w.record(advanceDoc, { employeeId: ana, cashPlaceId: cash, amountCents: 200_000, installmentCents: 100_000 });
    expect(journal(w.env, ca.id)).toEqual(['1101 Cr 2,000.00', '1210 Dr 2,000.00']);
    w.attend([...['16', '17', '18', '19', '22', '23', '24', '25', '26'].map((d) => ({ employeeId: ana, date: `2026-09-${d}`, status: 'present' })), { employeeId: ana, date: '2026-09-21', status: 'present', otMinutes: 120 }]);

    const run = w.record(runDoc, { payGroup: 'SEMI_DAILY', periodStart: '2026-09-16' });
    // 10 days × ₱550 = 5,500.00; 2 h OT at 125% of ₱68.75 = 171.88. SSS on ₱5,671.88 → MSC 5,500 (EE 275, ER 550, EC 10);
    // PhilHealth on ₱550 × 313/12 = 14,345.83 (358.65 each); Pag-IBIG 2% (113.44 each); an MWE pays no tax; CA 1,000.00.
    expect(journal(w.env, run.id)).toEqual(['1210 Cr 1,000.00', '2110 Cr 3,924.79', '2111 Cr 458.33', '2401 Cr 835.00', '2402 Cr 717.30', '2403 Cr 226.88', '5202 Dr 5,671.88', '5203 Dr 1,032.09', '5204 Dr 458.33']);
    expect([partyBalance(w.env, '1210', ana), advanceSchedule(w.db, ana).outstandingCents]).toEqual([100_000, 100_000]); // G-23: CA ledger = GL 1210
    const slip = runDoc.load(w.db, run.id).employees[0]!;
    expect(slip.lines.map((l) => [l.description, l.qty, l.amountCents])).toEqual([['Days worked', 10_000, 550_000], ['Overtime (125% of the hourly rate)', 120, 17_188]]);
    expect(fails(() => w.cancel(advanceDoc, ca.id), 'HAS_DEPENDENTS')).toEqual([{ id: run.id, number: 'PAY-000001' }]);

    const rel = w.record(releaseDoc, { runId: run.id, employeeIds: [ana], tenders: [{ cashPlaceId: cash, amountCents: 392_479 }] });
    expect(journal(w.env, rel.id)).toEqual(['1101 Cr 3,924.79', '2110 Dr 3,924.79']);
    expect(codes(w.preview(releaseDoc, { runId: run.id, employeeIds: [ana], tenders: [{ cashPlaceId: cash, amountCents: 392_479 }] }).issues)).toEqual(['RELEASED']);

    // G-29: blocked until the release is cancelled; after both mirrors the CA balance is back.
    expect((fails(() => w.cancel(runDoc, run.id), 'HAS_DEPENDENTS') as { number: string }[]).map((d) => d.number)).toEqual(['POUT-000001']);
    w.cancel(releaseDoc, rel.id);
    w.cancel(runDoc, run.id);
    expect([partyBalance(w.env, '1210', ana), partyBalance(w.env, '2110', ana)]).toEqual([200_000, 0]);
    w.cancel(advanceDoc, ca.id);
    expect(runInvariants(w.db).filter((r) => !r.ok)).toEqual([]);
  });
});

describe('holidays, rest day, overtime, SIL and the tax path (F1)', () => {
  it('₱1,000/day, not an MWE, 16–31 August: special day worked, rest day worked, SIL, regular holiday off, a half day', async () => {
    const w = await world('2026-08-31');
    const ben = w.person('Ben Gawa', { payType: 'daily', payGroup: 'SEMI_DAILY', dailyRateCents: 100_000 }, { hireDate: '2024-06-03' });
    const day = (d: string, status: string, otMinutes?: number) => ({ employeeId: ben, date: `2026-08-${d}`, status, ...(otMinutes ? { otMinutes } : {}) });
    w.attend([
      ...['17', '18', '19', '20', '25', '26', '27', '28', '29'].map((d) => day(d, 'present')),
      day('21', 'holiday_worked', 60), day('22', 'half_day'), day('23', 'rest_day_worked'), day('24', 'leave'), day('31', 'holiday_off'),
    ]);
    const run = w.record(runDoc, { payGroup: 'SEMI_DAILY', periodStart: '2026-08-16' });
    const [e] = runDoc.load(w.db, run.id).employees;
    // A day worked at a premium is a day of basic pay plus the premium (payroll Example A), so the special day and the
    // rest day count as days worked (9.5 + 2 = 11.5) and their 30% premiums are lines of their own.
    expect(e!.lines.map((l) => [l.description, l.qty, l.amountCents])).toEqual([
      ['Days worked', 11_500, 1_150_000],
      ['Special day worked, premium (30%)', 1_000, 30_000],
      ['Overtime (169% of the hourly rate)', 60, 21_125], // 130% × 130% for OT on a special day
      ['Rest day worked, premium (30%)', 1_000, 30_000],
      ['Paid leave (SIL)', 1_000, 100_000],
      ['Regular holiday, not worked (100%)', 1_000, 100_000],
    ]);
    // Gross 14,311.25. SSS MSC 14,500 (725 / 1,450 / EC 10); PhilHealth on 26,083.33 (652.08 each); Pag-IBIG on 10,000 (200 each);
    // tax on 14,311.25 − 1,577.08 = 12,734.17 → 15% over 10,417 = 347.58; 13th month on basic 11,500 + SIL 1,000 = 1,041.67.
    expect([e!.grossCents, e!.taxableCents, e!.wtaxCents, e!.netCents]).toEqual([1_431_125, 1_273_417, 34_758, 1_238_659]);
    expect(journal(w.env, run.id)).toEqual(['2110 Cr 12,386.59', '2111 Cr 1,041.67', '2310 Cr 347.58', '2401 Cr 2,185.00', '2402 Cr 1,304.16', '2403 Cr 400.00', '5202 Dr 14,311.25', '5203 Dr 2,312.08', '5204 Dr 1,041.67']);
  });
});

describe('weekly piece pay (F3 example B shape), paid once, corrections next run (N-11, D6)', () => {
  it('pays the week, marks the rows paid, carries a correction and a shortfall into the next run, and cancels in order', async () => {
    const w = await world('2026-09-22');
    const eli = w.person('Eli Tahi', { payType: 'piece', payGroup: 'WEEKLY_PIECE' });
    const cash = cashPlaceId(w.db, '1101');
    const cs = seedCustomers(w.db, w.userId);
    const jo = w.record(jobOrderDoc, { customerId: cs.school, dueInDays: 20, priority: 'normal', paymentTerms: 'full', lines: [{ kind: 'made_to_order', description: 'Team shirt', qty: 50, unitPriceCents: 30_000, discountCents: 0, roster: [] }] }).id;
    tx(w.db, () => setupLine(w.db, jo, 1, { templateId: 1, stepIds: [4, 6, 8], garmentType: 'T-shirt', complexity: 'standard' }, w.who()));
    const over = 'Cut earlier by the old shop (made up)';
    w.record(entryDoc, { jobOrderId: jo, stepId: 6, rows: [{ lineNo: 1, employeeId: eli, pieces: 30 }], overCapReason: over }); // ₱40.00 a piece

    w.at('2026-09-26');
    const r1 = w.record(runDoc, { payGroup: 'WEEKLY_PIECE', periodStart: '2026-09-21' });
    // 30 × ₱40 = 1,200.00. SSS minimum MSC 5,000 (250 / 500 / 10); PhilHealth on the minimum wage's monthly equivalent,
    // ₱550 × 313/12 = 14,345.83 (358.65 each, payroll Example B); Pag-IBIG on ₱1,200 (EE 1% = 12, ER 24).
    expect(journal(w.env, r1.id)).toEqual(['2110 Cr 579.35', '2111 Cr 100.00', '2401 Cr 760.00', '2402 Cr 717.30', '2403 Cr 36.00', '5201 Dr 1,200.00', '5203 Dr 892.65', '5204 Dr 100.00']);
    const piece = w.db.prepare(`SELECT l.ref_doc_id FROM journal_lines l JOIN accounts a ON a.id = l.account_id JOIN journals j ON j.id = l.journal_id WHERE j.source_id = ? AND a.code = '5201'`).pluck().get(r1.id);
    expect(piece).toBe(jo); // piece labor tagged with its job order
    const row = w.db.prepare('SELECT id, pay_run_line_id FROM prd_assignments').get() as { id: string; pay_run_line_id: string };
    expect(w.db.prepare('SELECT assignment_id FROM pay_run_lines WHERE id = ?').pluck().get(row.pay_run_line_id)).toBe(row.id);
    expect(unpaidAssignments(w.db, '2026-12-31', eli)).toEqual([]); // N-11
    const rel = w.record(releaseDoc, { runId: r1.id, employeeIds: [eli], tenders: [{ cashPlaceId: cash, amountCents: 57_935 }] });

    w.at('2026-09-28');
    w.record(entryDoc, { jobOrderId: jo, stepId: 6, rows: [{ lineNo: 1, employeeId: eli, pieces: -2, correctionOf: row.id }, { lineNo: 1, employeeId: eli, pieces: 10 }], overCapReason: over });
    w.at('2026-10-03');
    const r2 = w.record(runDoc, { payGroup: 'WEEKLY_PIECE', periodStart: '2026-09-28' });
    // October: −2 + 10 pieces = 320.00. SSS 250 and PhilHealth 70 of 358.65 fit; 291.85 of employee shares is carried (EE_SHORT).
    expect(journal(w.env, r2.id)).toEqual(['2111 Cr 26.67', '2401 Cr 760.00', '2402 Cr 428.65', '2403 Cr 6.40', '5201 Dr 320.00', '5203 Dr 875.05', '5204 Dr 26.67']);
    const [e2] = runDoc.load(w.db, r2.id).employees;
    expect([e2!.eeShortCents, e2!.netCents, e2!.lines.map((l) => l.amountCents)]).toEqual([29_185, 0, [-8_000, 40_000]]);
    expect(codes(w.preview(runDoc, { payGroup: 'WEEKLY_PIECE', periodStart: '2026-09-21' }).issues)).toEqual(['DUPLICATE_RUN']);

    // G-29: the release first, then the run; its rows are unpaid again and a new run pays them the same way.
    fails(() => w.cancel(runDoc, r1.id), 'HAS_DEPENDENTS');
    w.cancel(releaseDoc, rel.id);
    w.cancel(runDoc, r1.id);
    expect(unpaidAssignments(w.db, '2026-12-31', eli).map((a) => a.pieces)).toEqual([30]);
    const again = w.record(runDoc, { payGroup: 'WEEKLY_PIECE', periodStart: '2026-09-21' });
    expect(journal(w.env, again.id)).toEqual(journal(w.env, r1.id));
    expect(journal(w.env, r1.id, 'reversal')).toEqual(['2110 Dr 579.35', '2111 Dr 100.00', '2401 Dr 760.00', '2402 Dr 717.30', '2403 Dr 36.00', '5201 Cr 1,200.00', '5203 Cr 892.65', '5204 Cr 100.00']);
    expect(runInvariants(w.db).filter((r) => !r.ok)).toEqual([]);
  });
});

describe('run rules and the API', () => {
  it('periods, nobody to pay, people not in the run, cash-advance and negative-pay checks, strict input, totals, idempotency, permissions', async () => {
    const w = await world('2026-09-30');
    const ana = w.person('Ana Tahi', { payType: 'daily', payGroup: 'SEMI_DAILY', dailyRateCents: 50_000 });
    const eli = w.person('Eli Tahi', { payType: 'piece', payGroup: 'WEEKLY_PIECE' });
    w.attend(['21', '22', '23'].map((d) => ({ employeeId: ana, date: `2026-09-${d}`, status: 'present' })));
    const semi = { payGroup: 'SEMI_DAILY' as const, periodStart: '2026-09-16' };
    const errs = (input: Parameters<typeof runDoc.compute>[0]) => codes(w.preview(runDoc, input).issues);
    expect(errs({ payGroup: 'WEEKLY_PIECE', periodStart: '2026-09-22' })).toEqual(['PERIOD']);
    expect(errs({ payGroup: 'SEMI_DAILY', periodStart: '2026-09-05' })).toEqual(['PERIOD']);
    expect(errs({ payGroup: 'WEEKLY_PIECE', periodStart: '2026-09-28' })).toEqual(['PERIOD_OPEN']);
    expect(errs({ payGroup: 'SEMI_MONTHLY', periodStart: '2026-09-16' })).toEqual(['NOBODY']);
    expect(errs({ ...semi, lines: [{ employeeId: eli, kind: 'allowance', amountCents: 10_000, reason: 'Transport (made up)' }] })).toEqual(['NOT_IN_RUN']);
    expect(errs({ ...semi, advances: [{ employeeId: ana, amountCents: 1 }] })).toEqual(['CA_OVER']);
    expect(errs({ ...semi, lines: [{ employeeId: ana, kind: 'adjustment', amountCents: -200_000, reason: 'Damaged cloth (made up)' }] })).toEqual(['NEGATIVE_PAY']);
    expect(errs({ ...semi, skip: [{ employeeId: ana, reason: 'On leave the whole period' }] })).toEqual(['NOBODY']);
    const warn = w.preview(runDoc, semi).issues.filter((i) => i.level === 'warning').map((i) => i.code);
    expect(warn).toEqual(['MIN_WAGE']); // ₱500 a day is below the ₱550 minimum (ACC-06b: warn only)

    const acct = await w.env.as('accountant');
    const post = (input: object, expected: number, key = idem()) => acct.post('/api/docs/pay.run/post', { input, expectedTotalCents: expected }, key);
    const gross = w.preview(runDoc, semi).totalCents;
    expect(gross).toBe(150_000);
    for (const extra of [{ periodEnd: '2026-09-30' }, { totalCents: 1 }, { status: 'posted' }, { date: '2026-09-30' }, { netCents: 1 }]) {
      expect((await post({ ...semi, ...extra }, gross)).statusCode, JSON.stringify(extra)).toBe(400);
    }
    expect((await post(semi, 1)).json().code).toBe('TOTALS_CHANGED');
    const k = idem();
    const first = (await post(semi, gross, k)).json();
    expect((await post(semi, gross, k)).json().id).toBe(first.id); // N-02
    expect((await post(semi, gross)).json().code).toBe('VALIDATION'); // DUPLICATE_RUN

    const slips = (await acct.get(`/api/pay/runs/${first.id}/payslips`)).json();
    expect(slips.employees[0]).toMatchObject({ name: 'Ana Tahi', grossCents: 150_000, caBalanceAfterCents: 0, ytd: { grossCents: 150_000, wtaxCents: 0 } });
    expect((await acct.get('/api/pay/periods?payGroup=SEMI_DAILY')).json()[0]).toMatchObject({ periodStart: '2026-09-16', periodEnd: '2026-09-30', employees: 1, recorded: { id: first.id } });
    expect((await acct.get('/api/pay/statutory')).json().sss).toMatchObject({ eeBp: 500, erBp: 1_000 });
    expect((await acct.get('/api/pay/runs/to-release')).json().map((r: { number: string }) => r.number)).toEqual(['PAY-000001']);

    const enc = await w.env.as('encoder');
    for (const url of ['/api/docs/pay.run', `/api/pay/runs/${first.id}/payslips`, '/api/pay/statutory']) expect((await enc.get(url)).statusCode, url).toBe(403);
    expect((await enc.post('/api/docs/pay.run/preview', { input: semi })).statusCode).toBe(403);
    expect((await enc.get(`/api/ca/employees/${ana}`)).json()).toMatchObject({ outstandingCents: 0, installmentCents: 0 });
    const prod = await w.env.as('production');
    expect((await prod.post('/api/docs/ca.advance/preview', { input: { employeeId: ana, cashPlaceId: 1, amountCents: 100, installmentCents: 100 } })).statusCode).toBe(403);
    expect(codes(w.preview(advanceDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 100_000, installmentCents: 200_000 }).issues)).toEqual(['INSTALLMENT']);
  });
});

describe('PAY-1: a run is dated the last day of its period once that has passed, so its journal falls in that month', () => {
  const g24 = ['2110 Cr 7,075.00', '2111 Cr 625.00', '2401 Cr 1,145.00', '2403 Cr 100.00', '6101 Dr 7,500.00', '6102 Dr 820.00', '6103 Dr 625.00'];

  it('a Sep 16–30 run recorded on Oct 1 is dated Sep 30 by the accountant; undated it is booked in October, with a warning', async () => {
    const w = await world('2026-09-15');
    w.person('Carla Opisina', { payType: 'monthly', payGroup: 'SEMI_MONTHLY', monthlyRateCents: 1_500_000 }, { costCentre: 'office' });
    w.record(runDoc, { payGroup: 'SEMI_MONTHLY', periodStart: '2026-09-01' }); // recorded on the period's last day
    w.at('2026-10-01');
    const input = { payGroup: 'SEMI_MONTHLY' as const, periodStart: '2026-09-16' };
    expect(codes(w.preview(runDoc, input).issues, 'warning')).toEqual(['BOOKED_LATER']);
    expect(codes(w.preview(runDoc, input, '2026-09-29').issues)).toEqual(['PERIOD_OPEN']);
    expect(codes(w.preview(runDoc, input, '2026-09-30').issues, 'warning')).toEqual([]);

    // The run form asks the server which date to send: the period's last day for someone who may backdate, else none.
    const acct = await w.env.as('accountant');
    const owner = await w.env.as('owner'); // acc.backdate is the accountant's by default
    expect((await acct.get('/api/pay/periods?payGroup=SEMI_MONTHLY')).json().slice(0, 2)).toMatchObject([{ periodStart: '2026-09-16', bookOn: '2026-09-30' }, { periodStart: '2026-09-01', bookOn: '2026-09-15' }]);
    expect((await owner.get('/api/pay/periods?payGroup=SEMI_MONTHLY')).json()[0]).toMatchObject({ periodStart: '2026-09-16', bookOn: null });
    expect((await owner.post('/api/docs/pay.run/preview', { input, businessDate: '2026-09-30' })).statusCode).toBe(403);
    const pre = (await acct.post('/api/docs/pay.run/preview', { input, businessDate: '2026-09-30' })).json();
    const c2 = (await acct.post('/api/docs/pay.run/post', { input, expectedTotalCents: pre.totalCents, businessDate: '2026-09-30' }, idem())).json();
    expect([c2.number, c2.businessDate]).toEqual(['PAY-000002', '2026-09-30']);
    expect(w.db.prepare('SELECT business_date FROM journals WHERE source_id = ?').pluck().get(c2.id)).toBe('2026-09-30');
    expect(journal(w.env, c2.id)).toEqual(g24);
    // September carries the month's office pay and shares; nothing lands in October.
    const tb = (asOf: string) => Object.fromEntries(trialBalance(w.db, asOf).rows.filter((r) => ['6101', '6102', '6103'].includes(r.code)).map((r) => [r.code, r.debitCents]));
    expect(tb('2026-09-30')).toEqual({ '6101': 1_500_000, '6102': 210_500, '6103': 125_000 });
    expect(tb('2026-10-31')).toEqual(tb('2026-09-30'));
    expect(runInvariants(w.db).filter((r) => !r.ok)).toEqual([]);
  });

  it('the Dec 16–31 run recorded on 2 January stays in the old year: its journal is dated Dec 31 and numbered in JE-2026', async () => {
    const w = await world('2027-01-02');
    w.person('Carla Opisina', { payType: 'monthly', payGroup: 'SEMI_MONTHLY', monthlyRateCents: 1_500_000 }, { costCentre: 'office' });
    const run = w.recordOn(runDoc, { payGroup: 'SEMI_MONTHLY', periodStart: '2026-12-16' }, '2026-12-31');
    expect(w.db.prepare('SELECT number, business_date FROM journals WHERE source_id = ?').get(run.id)).toEqual({ number: 'JE-2026-000001', business_date: '2026-12-31' });
    expect(runDoc.load(w.db, run.id).contributionMonth).toBe('2026-12');
    expect(trialBalance(w.db, '2026-12-31').rows.find((r) => r.code === '6101')?.debitCents).toBe(750_000);
    // A document recorded the same day without a date opens the 2027 series.
    const ca = w.record(advanceDoc, { employeeId: w.db.prepare('SELECT id FROM emp_employees').pluck().get() as string, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 50_000, installmentCents: 50_000 });
    expect(w.db.prepare('SELECT number FROM journals WHERE source_id = ?').pluck().get(ca.id)).toBe('JE-2027-000001');
    expect(runInvariants(w.db).filter((r) => !r.ok)).toEqual([]);
  });

  it('a cash advance given after the period ends is not deducted by the run dated at the period end', async () => {
    const w = await world('2026-09-30');
    const ana = w.person('Ana Tahi', { payType: 'daily', payGroup: 'SEMI_DAILY', dailyRateCents: 55_000, isMwe: true });
    w.attend(['16', '17', '18', '19', '21', '22', '23', '24', '25', '26'].map((d) => ({ employeeId: ana, date: `2026-09-${d}`, status: 'present' })));
    w.at('2026-10-01');
    w.record(advanceDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 200_000, installmentCents: 100_000 });
    const input = { payGroup: 'SEMI_DAILY' as const, periodStart: '2026-09-16' };
    expect(runDoc.compute(input, { db: w.db, businessDate: '2026-10-01', at: '', userId: w.userId, can: () => true }).employees[0]!.caCents).toBe(100_000);
    expect(codes(w.preview(runDoc, { ...input, advances: [{ employeeId: ana, amountCents: 50_000 }] }, '2026-09-30').issues)).toEqual(['CA_OVER']);
    const run = w.recordOn(runDoc, input, '2026-09-30');
    expect(runDoc.load(w.db, run.id).employees[0]!.caCents).toBe(0);
    expect(advanceSchedule(w.db, ana).outstandingCents).toBe(200_000); // deducted from the next payroll
    expect(runInvariants(w.db).filter((r) => !r.ok)).toEqual([]);
  });

  it('a cash advance given after the period ends can be picked: deducted on that payroll, dated the day it was given', async () => {
    // The owner's request, Dec 2026: tick an advance given after the period to deduct it now, not on the next payroll.
    const w = await world('2026-09-15');
    const ana = w.person('Ana Tahi', { payType: 'daily', payGroup: 'SEMI_DAILY', dailyRateCents: 55_000, isMwe: true });
    const ben = w.person('Ben Tahi', { payType: 'daily', payGroup: 'SEMI_DAILY', dailyRateCents: 55_000, isMwe: true });
    const days = ['01', '02', '03', '04', '05', '07', '08', '09', '10', '11', '12', '14', '15'];
    w.attend([ana, ben].flatMap((id) => days.map((d) => ({ employeeId: id, date: `2026-09-${d}`, status: 'present' }))));
    w.at('2026-09-17');
    const a = w.record(advanceDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 200_000, installmentCents: 100_000 });
    const b = w.record(advanceDoc, { employeeId: ben, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 60_000, installmentCents: 30_000 });
    w.at('2026-10-01');
    const c = w.record(advanceDoc, { employeeId: ben, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 40_000, installmentCents: 40_000 });
    const input = { payGroup: 'SEMI_DAILY' as const, periodStart: '2026-09-01' };
    // Dated the period's last day, the advance came later: the run must be dated on or after it, in the same month.
    expect(codes(w.preview(runDoc, { ...input, lateAdvances: [a.id] }, '2026-09-15').issues)).toEqual(['LATE_ADVANCE_DATE']);
    expect(codes(w.preview(runDoc, { ...input, lateAdvances: [c.id] }, '2026-10-01').issues)).toContain('LATE_ADVANCE_MONTH');
    expect(codes(w.preview(runDoc, { ...input, lateAdvances: ['no-such-advance'] }, '2026-09-17').issues)).toEqual(['LATE_ADVANCE']);

    const run = w.recordOn(runDoc, { ...input, lateAdvances: [a.id] }, '2026-09-17');
    const paid = runDoc.load(w.db, run.id);
    expect(paid.lateAdvances).toEqual([a.id]);
    // Ana's is deducted by its plan; Ben's, given the same day but not ticked, waits for the next payroll.
    expect(paid.employees.find((e) => e.employeeId === ana)!.caCents).toBe(100_000);
    expect(paid.employees.find((e) => e.employeeId === ben)!.caCents).toBe(0);
    expect(advanceSchedule(w.db, ana).outstandingCents).toBe(100_000);
    expect(advanceSchedule(w.db, ben).outstandingCents).toBe(100_000);
    expect(b.id).not.toBe(a.id);
    expect(runInvariants(w.db).filter((r) => !r.ok)).toEqual([]);
  });

  it('the breakdown names each cash advance deducted, the day it was given, and what is left of it, the oldest paid first', async () => {
    // The owner's request, Dec 2026: "make it detailed in the breakdown what date being CA".
    const w = await world('2026-09-03');
    const ana = w.person('Ana Tahi', { payType: 'daily', payGroup: 'SEMI_DAILY', dailyRateCents: 55_000, isMwe: true });
    const old = w.record(advanceDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 100_000, installmentCents: 60_000 });
    w.at('2026-09-10');
    const later = w.record(advanceDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 50_000, installmentCents: 25_000 });
    w.at('2026-09-16');
    const days = ['01', '02', '03', '04', '05', '07', '08', '09', '10', '11', '12', '14', '15'];
    w.attend(days.map((d) => ({ employeeId: ana, date: `2026-09-${d}`, status: 'present' })));
    const input = { payGroup: 'SEMI_DAILY' as const, periodStart: '2026-09-01' };
    const shown = (w.preview(runDoc, input).doc as ReturnType<typeof runDoc.load>).employees[0]!;
    expect(shown.caCents).toBe(85_000);
    // ₱850.00: each advance its own instalment, the one given Sep 3 and the one given Sep 10.
    expect(shown.caAdvances).toEqual([
      { advanceId: old.id, number: old.number, givenOn: '2026-09-03', amountCents: 100_000, installmentCents: 60_000, deductedCents: 60_000, leftAfterCents: 40_000 },
      { advanceId: later.id, number: later.number, givenOn: '2026-09-10', amountCents: 50_000, installmentCents: 25_000, deductedCents: 25_000, leftAfterCents: 25_000 },
    ]);
    // Recorded, the run keeps it as it was worked out.
    const run = w.record(runDoc, input);
    expect(runDoc.load(w.db, run.id).employees[0]!.caAdvances).toEqual(shown.caAdvances);
    // Recorded, the payroll repays each advance by its part: the cash advance page lists it, and each is open by the rest.
    const after = advanceSchedule(w.db, ana);
    expect(after.open.map((a) => [a.number, a.openCents])).toEqual([[later.number, 25_000], [old.number, 40_000]]);
    expect(after.settlements).toEqual([expect.objectContaining({ documentId: run.id, kind: 'payroll', amountCents: 85_000, balanceAfterCents: 65_000, advanceNumber: expect.stringContaining(old.number) })]);
    expect(after.settlements[0]!.advanceNumber).toContain(later.number);
    // Cancelled, the payroll no longer repays them.
    w.cancel(runDoc, run.id);
    expect(advanceSchedule(w.db, ana).open.map((a) => [a.number, a.openCents])).toEqual([[later.number, 50_000], [old.number, 100_000]]);
    expect(runInvariants(w.db).filter((r) => !r.ok)).toEqual([]);
  });

  it('the cash advance statement lists every advance, payroll deduction and payback with what was owed after, cancelled ones left out', async () => {
    // The owner's request, Dec 2026: "break down the cash advance owed, we cannot understand what is in there and how it happened".
    const w = await world('2026-09-03');
    const ana = w.person('Ana Tahi', { payType: 'daily', payGroup: 'SEMI_DAILY', dailyRateCents: 55_000, isMwe: true });
    const old = w.record(advanceDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 100_000, installmentCents: 60_000, note: 'For the rent' });
    w.at('2026-09-10');
    const later = w.record(advanceDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 50_000, installmentCents: 25_000 });
    w.at('2026-09-16');
    w.attend(['01', '02', '03', '04', '05', '07', '08', '09', '10', '11', '12', '14', '15'].map((d) => ({ employeeId: ana, date: `2026-09-${d}`, status: 'present' })));
    const run = w.record(runDoc, { payGroup: 'SEMI_DAILY' as const, periodStart: '2026-09-01' });
    const paid = w.record(repaymentDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 10_000, reference: 'Cash at the counter (made up)' });
    const undone = w.record(repaymentDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 5_000 });
    w.cancel(repaymentDoc, undone.id);

    const lines = caStatement(w.db, ana);
    expect(lines).toEqual([
      { documentId: old.id, number: old.number, businessDate: '2026-09-03', kind: 'advance', givenCents: 100_000, paidCents: 0, balanceAfterCents: 100_000, installmentCents: 60_000, note: 'For the rent' },
      { documentId: later.id, number: later.number, businessDate: '2026-09-10', kind: 'advance', givenCents: 50_000, paidCents: 0, balanceAfterCents: 150_000, installmentCents: 25_000 },
      { documentId: run.id, number: run.number, businessDate: '2026-09-16', kind: 'payroll', givenCents: 0, paidCents: 85_000, balanceAfterCents: 65_000,
        periodStart: '2026-09-01', periodEnd: '2026-09-15', advances: expect.stringContaining(old.number) },
      { documentId: paid.id, number: paid.number, businessDate: '2026-09-16', kind: 'repayment', givenCents: 0, paidCents: 10_000, balanceAfterCents: 55_000, note: 'Cash at the counter (made up)' },
    ]);
    // The last line is what is owed, and the list of who owes adds it up the same way.
    expect(advanceSchedule(w.db, ana).outstandingCents).toBe(55_000);
    expect(owing(w.db)).toEqual([{ employeeId: ana, name: 'Ana Tahi', owedCents: 55_000, givenCents: 150_000, paidCents: 95_000, lastDate: '2026-09-16' }]);
    expect(paidOff(w.db)).toEqual([]);
    // Paid off, Ana leaves the list of who owes but stays on the paid-off list with her whole statement.
    w.at('2026-09-18');
    w.record(repaymentDoc, { employeeId: ana, cashPlaceId: cashPlaceId(w.db, '1101'), amountCents: 55_000 });
    expect(owing(w.db)).toEqual([]);
    expect(paidOff(w.db)).toEqual([{ employeeId: ana, name: 'Ana Tahi', owedCents: 0, givenCents: 150_000, paidCents: 150_000, lastDate: '2026-09-18' }]);
    expect(caStatement(w.db, ana).map((l) => l.balanceAfterCents)).toEqual([100_000, 150_000, 65_000, 55_000, 0]);
  });
});

describe('audit codex2-independent-01: run warnings CONTRIB_OFF and REPEAT_PIECES (B2-F6, B2-F3)', () => {
  it('names the contributions switched off with their reason and lists piece rows kept as a different sheet, amounts unchanged', async () => {
    const w = await world('2026-09-22');
    const eli = w.person('Eli Tahi', { payType: 'piece', payGroup: 'WEEKLY_PIECE' });
    const fe = w.person('Fe Tahi', { payType: 'piece', payGroup: 'WEEKLY_PIECE' });
    const cs = seedCustomers(w.db, w.userId);
    const jo = w.record(jobOrderDoc, { customerId: cs.school, dueInDays: 20, priority: 'normal', paymentTerms: 'full', lines: [{ kind: 'made_to_order', description: 'Team shirt', qty: 50, unitPriceCents: 30_000, discountCents: 0, roster: [] }] });
    tx(w.db, () => setupLine(w.db, jo.id, 1, { templateId: 1, stepIds: [6, 8], garmentType: 'T-shirt', complexity: 'standard' }, w.who()));
    const sheet = { jobOrderId: jo.id, stepId: 6, rows: [{ lineNo: 1, employeeId: eli, pieces: 10 }, { lineNo: 1, employeeId: fe, pieces: 5 }] };
    w.record(entryDoc, sheet);
    w.record(entryDoc, { ...sheet, rows: [{ lineNo: 1, employeeId: eli, pieces: 10, repeatReason: 'Second bundle, its own sheet' }] });
    w.db.prepare(`UPDATE emp_employees SET sss_on = 0, hdmf_on = 0, statutory_off_reason = 'Covered as a voluntary member (made up)' WHERE id = ?`).run(eli);

    w.at('2026-09-26');
    const input = { payGroup: 'WEEKLY_PIECE' as const, periodStart: '2026-09-21' };
    const warnings = w.preview(runDoc, input).issues.filter((i) => i.code === 'CONTRIB_OFF' || i.code === 'REPEAT_PIECES').map((i) => [i.level, i.code, i.message]);
    expect(warnings).toEqual([
      ['warning', 'CONTRIB_OFF', 'Eli Tahi: SSS and Pag-IBIG are switched off, so nothing is taken or paid for them. Reason saved: "Covered as a voluntary member (made up)".'],
      ['warning', 'REPEAT_PIECES', `Eli Tahi: ${jo.number} Sewing 2026-09-22, 10 pcs matches a sheet already recorded and was kept as a different sheet ("Second bundle, its own sheet"). Check it is not paid twice.`],
    ]);
    const run = w.record(runDoc, input);
    // 25 pieces × ₱40.00 = 1,000.00 piece labor, both sheets paid as recorded: the warnings change no amount.
    expect(journal(w.env, run.id).find((l) => l.startsWith('5201'))).toBe('5201 Dr 1,000.00');
  });
});
