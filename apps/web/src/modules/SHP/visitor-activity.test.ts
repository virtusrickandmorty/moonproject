/** What website visitors do, in words (the owner's request, Dec 2026). */
import { expect, it } from 'vitest';
import { howLong, outcome, pageName, stepsInWords, visitLine, type Visit } from './VisitorActivity.tsx';

const visit = (more: Partial<Visit> = {}): Visit => ({ visitorTag: 'A1B2', startedAt: '2026-12-03T09:50:00.000+08:00', lastAt: '2026-12-03T09:59:30.000+08:00', seconds: 570, live: false,
  device: 'phone', city: 'Silang', source: 'facebook.com', visitNumber: 2, pageNow: '/checkout', pages: 2, steps: [], moreSteps: 0, ...more });

it('reads a visit step by step, the same step in a row once', () => {
  const at = '2026-12-03T09:50:00.000+08:00';
  expect(stepsInWords([{ at, kind: 'page', page: '/' }, { at, kind: 'product', product: 'Polo shirt' }, { at, kind: 'product', product: 'Polo shirt' },
    { at, kind: 'cart', product: 'Polo shirt' }, { at, kind: 'search', query: 'hoodie', results: 0 }, { at, kind: 'search', query: 'polo', results: 3 }, { at, kind: 'page', page: '/order/SO-12' }])
    .map((s) => [s.text, s.times])).toEqual([['Opened Shop', 1], ['Looked at Polo shirt', 2], ['Added Polo shirt to the cart', 1], ['Searched "hoodie": nothing found', 1],
    ['Searched "polo": 3 found', 1], ['Opened Order SO-12', 1]]);
  expect(visitLine(visit())).toBe('Phone · Silang · from facebook.com · 2nd visit');
  expect(visitLine(visit({ city: null, source: null, visitNumber: 1, device: 'computer' }))).toBe('Computer · typed the address or a saved link · first visit');
  expect(visitLine(visit({ visitNumber: 11 }))).toContain('11th visit');
  expect(pageName('/services')).toBe('Services');
});

it('says how long and what came of it', () => {
  expect([howLong(45), howLong(60), howLong(200), howLong(3900)]).toEqual(['45 s', '1 min', '3 min 20 s', '1 h 5 min']);
  const at = '2026-12-03T09:50:00.000+08:00';
  expect(outcome(visit({ steps: [{ at, kind: 'cart', product: 'Polo' }] })).text).toBe('Left with items in the cart');
  expect(outcome(visit({ steps: [{ at, kind: 'cart', product: 'Polo' }, { at, kind: 'checkout' }, { at, kind: 'order', product: 'Polo' }] })).text).toBe('Ordered');
  expect(outcome(visit({ pages: 1 })).text).toBe('One page');
});
