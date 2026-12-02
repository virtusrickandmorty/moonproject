/**
 * Recording a cancelled downpayment invoice again (the owner's request, Dec 2026: a downpayment invoice was typed in with
 * a wrong amount and cancelled, while its paper invoice still stands, and its number could not be used again). The new
 * record keeps the booklet number and job order, takes the right amount, names the cancelled one, and is done once, by
 * the accountant only, with a reason and their password typed again. Made-up customers only.
 */
import { beforeEach, expect, it } from 'vitest';
import { PASSWORD, createTestEnv, idem, type Client, type TestEnv } from '../../../../test/helpers.ts';
import { runInvariants } from '../../../engine/ledger/invariants.ts';
import { addSettingVersion } from '../../../engine/settings.ts';
import { tx } from '../../../platform/db/driver.ts';
import { stamp, today } from '../../../platform/clock.ts';
import { invoiceNumbersBetween, joMoney } from '../public.ts';
import { seedCustomers } from './cus-fixture.ts';

let env: TestEnv, encoder: Client, accountant: Client, c: ReturnType<typeof seedCustomers>;
beforeEach(async () => {
  env = await createTestEnv();
  [encoder, accountant] = [await env.as('encoder'), await env.as('accountant')];
  c = seedCustomers(env.db, encoder.userId);
  tx(env.db, () => addSettingVersion(env.db, { key: 'sales.deposit_vat_mode', effectiveFrom: today(env.clock), value: 'C', reason: 'Mode C for the test', userId: accountant.userId, at: stamp(env.clock), today: today(env.clock) }));
});

async function jobOrder(): Promise<string> {
  const input = { customerId: c.school, dueInDays: 15, priority: 'normal', paymentTerms: 'dp50', lines: [{ kind: 'made_to_order', description: 'Team jersey set', qty: 20, unitPriceCents: 280_000, discountCents: 0, roster: [] }] };
  const r = await encoder.post('/api/docs/jo.job_order/post', { input, expectedTotalCents: 5_600_000 }, idem());
  expect(r.statusCode, r.body).toBe(200);
  return r.json().id;
}
const DP = '/api/docs/jo.dp_invoice';
const codes = (issues: { code: string; level: string }[]) => issues.filter((i) => i.level === 'error').map((i) => i.code);
const stepUp = (who: Client) => who.post('/api/auth/step-up', { password: PASSWORD });

/** Downpayment invoice no. 0148 typed in as ₱8,120.00 (the paper says ₱7,120.00), then cancelled. */
async function typedWrongThenCancelled() {
  const jo = await jobOrder();
  const wrong = { jobOrderId: jo, invoiceNumber: '0148', amountCents: 812_000 };
  const r = await encoder.post(`${DP}/post`, { input: wrong, expectedTotalCents: 812_000 }, idem());
  expect(r.statusCode, r.body).toBe(200);
  const id = r.json().id as string;
  expect((await accountant.post(`${DP}/${id}/cancel`, { reason: 'Made-up: wrong amount typed' }, idem())).statusCode).toBe(200);
  return { jo, id, number: r.json().number as string, again: { jobOrderId: jo, invoiceNumber: '0148', amountCents: 712_000, againOf: id, note: 'Wrong amount typed' } };
}

it('records a cancelled downpayment invoice again with its number and the right amount, once', async () => {
  const { jo, id, number, again } = await typedWrongThenCancelled();
  // A plain new downpayment invoice cannot take the number.
  const { againOf: _a, note: _n, ...plain } = again;
  expect(codes((await accountant.post(`${DP}/preview`, { input: plain })).json().issues)).toContain('INVOICE_USED');

  expect((await stepUp(accountant)).statusCode).toBe(200);
  const p = await accountant.post(`${DP}/preview`, { input: again });
  expect(p.statusCode, p.body).toBe(200);
  expect(codes(p.json().issues)).toEqual([]);
  expect(p.json().summary).toContain(`It records ${number} again`);
  const r = await accountant.post(`${DP}/post`, { input: again, expectedTotalCents: 712_000 }, idem());
  expect(r.statusCode, r.body).toBe(200);
  expect((await accountant.get(`${DP}/${r.json().id}`)).json().doc).toMatchObject({ againOf: id, againOfNumber: number, invoiceNumber: '0148', amountCents: 712_000 });
  expect((await accountant.get(`${DP}/${id}`)).json().doc).toMatchObject({ againBy: { id: r.json().id, number: r.json().number } });
  expect(joMoney(env.db, jo)).toMatchObject({ invoicedCents: 712_000 });
  // The booklet shows no. 148 once, as used by the new record.
  expect(invoiceNumbersBetween(env.db, 147, 149)).toEqual([{ n: 148, number: r.json().number, status: 'posted' }]);
  expect(runInvariants(env.db).filter((x) => !x.ok)).toEqual([]);

  // Once only: neither the cancelled one again, nor the number on a new downpayment invoice.
  expect(codes((await accountant.post(`${DP}/preview`, { input: again })).json().issues)).toEqual(expect.arrayContaining(['AGAIN_DONE', 'INVOICE_USED']));
});

it('keeps the number and job order, needs a reason, and is for the accountant with their password again', async () => {
  const { again } = await typedWrongThenCancelled();
  const other = await jobOrder();
  // The accountant, before typing the password again.
  expect(codes((await accountant.post(`${DP}/preview`, { input: again })).json().issues)).toEqual(['AGAIN_PASSWORD']);
  expect((await accountant.post(`${DP}/post`, { input: again, expectedTotalCents: 712_000 }, idem())).statusCode).toBe(422);
  // Anyone else, even the owner who may cancel invoices.
  expect(codes((await encoder.post(`${DP}/preview`, { input: again })).json().issues)).toContain('AGAIN_ACCOUNTANT');
  const owner = await env.as('owner');
  await stepUp(owner);
  expect(codes((await owner.post(`${DP}/preview`, { input: again })).json().issues)).toContain('AGAIN_ACCOUNTANT');

  await stepUp(accountant);
  expect(codes((await accountant.post(`${DP}/preview`, { input: { ...again, invoiceNumber: '0149' } })).json().issues)).toContain('AGAIN_NUMBER');
  expect(codes((await accountant.post(`${DP}/preview`, { input: { ...again, jobOrderId: other } })).json().issues)).toContain('AGAIN_JOB_ORDER');
  const { note: _, ...noNote } = again;
  expect(codes((await accountant.post(`${DP}/preview`, { input: noNote })).json().issues)).toEqual(['AGAIN_NOTE']);
});
