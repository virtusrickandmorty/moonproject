/** What website visitors do (the owner's request, Dec 2026): who is on now, each visit step by step, how visitors behave. */
import { beforeEach, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from '../../../../test/helpers.ts';

let env: TestEnv;
beforeEach(async () => { env = await createTestEnv('2026-12-03T02:00:00Z'); });

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile';
const post = (url: string, body: object, ip = '10.40.0.1', more: Record<string, string> = {}) => env.app.inject({ method: 'POST', url, remoteAddress: ip,
  headers: { 'content-type': 'application/json', 'user-agent': PHONE, ...more }, payload: JSON.stringify(body) });
const events = (visitor: string, session: string, list: object[], more: Record<string, string> = {}) => post('/api/shp/events', { visitor, session, events: list }, undefined, more);
const here = (visitor: string, session: string, page?: string) => post('/api/shp/presence', { visitor, session, ...(page ? { page } : {}) });

it('shows who is on the website now, each visit in steps, and how long visits last', async () => {
  // Visitor A: first came yesterday; today opens the shop, looks at a product twice, adds it to the cart, reaches the checkout.
  env.clock.set('2026-12-02T03:00:00Z');
  expect((await events('visitora0000001', 'sessionyesterday', [{ kind: 'page', page: '/' }])).statusCode).toBe(204);
  env.clock.set('2026-12-03T01:50:00Z');
  expect((await events('visitora0000001', 'sessiona0000001', [{ kind: 'page', page: '/', source: 'facebook.com' }, { kind: 'product', productId: 'polo-1' },
    { kind: 'product', productId: 'polo-1' }, { kind: 'cart', productId: 'polo-1' }, { kind: 'page', page: '/checkout' }, { kind: 'checkout' }], { 'cf-ipcity': 'Silang' })).statusCode).toBe(204);
  expect((await here('visitora0000001', 'sessiona0000001', '/checkout')).statusCode).toBe(204);
  env.clock.set('2026-12-03T01:59:30Z');
  expect((await here('visitora0000001', 'sessiona0000001', '/checkout')).statusCode).toBe(204);
  // Visitor B only reads the About page: no click, seen by "still here" alone, gone 10 minutes ago.
  env.clock.set('2026-12-03T01:45:00Z');
  await here('visitorb0000001', 'sessionb0000001', '/about');
  env.clock.set('2026-12-03T01:50:00Z');
  await here('visitorb0000001', 'sessionb0000001', '/about');
  env.clock.set('2026-12-03T02:00:00Z');

  const owner = await env.as('owner');
  const a = (await owner.get('/api/shp/activity?days=7')).json();
  expect(a.live).toHaveLength(1);
  expect(a.live[0]).toMatchObject({ live: true, device: 'phone', city: 'Silang', source: 'facebook.com', visitNumber: 2, pageNow: '/checkout', pages: 2, seconds: 570 });
  expect(a.live[0].steps.map((s: { kind: string }) => s.kind)).toEqual(['page', 'product', 'product', 'cart', 'page', 'checkout']);
  expect(a.live[0].steps[3]).toMatchObject({ kind: 'cart', product: 'A product no longer shown' });
  // Newest first: A (still here), B (left at 1:50), A's visit yesterday.
  expect(a.recent.map((v: { seconds: number; live: boolean; pageNow: string }) => [v.live, v.pageNow, v.seconds])).toEqual([[true, '/checkout', 570], [false, '/about', 300], [false, '/', 0]]);
  expect(a.behaviour).toMatchObject({ visits: 3, typicalSeconds: 300, newVisitors: 1, returningVisitors: 1, leftAfterOnePage: 1, visitsWithPages: 2, pagesPerVisit: 1.5,
    entryPages: [{ page: '/', visits: 2 }], exitPages: [{ page: '/', visits: 1 }, { page: '/checkout', visits: 1 }] });
  expect(a.behaviour.lengths.map((l: { visits: number }) => l.visits)).toEqual([1, 0, 0, 2, 0]);
  // Fewer visits asked, the rest counted.
  expect((await owner.get('/api/shp/activity?days=7&visits=1')).json()).toMatchObject({ moreVisits: 2 });
  // Staff only, and nothing that names the visitor is kept.
  expect((await env.app.inject({ method: 'GET', url: '/api/shp/activity' })).statusCode).toBe(401);
  const cols = (env.db.prepare('PRAGMA table_info(shp_presence)').all() as { name: string }[]).map((c) => c.name);
  expect(cols.some((c) => /ip|address|agent|name|email/.test(c))).toBe(false);
});

it('keeps a visit to the browser that started it, refuses what is not "still here", and limits each address on its own allowance', async () => {
  await here('visitora0000001', 'sessiona0000001', '/');
  env.clock.advance(60_000);
  await here('visitorz0000001', 'sessiona0000001', '/support');
  expect(env.db.prepare('SELECT visitor, page, beats FROM shp_presence').all()).toEqual([{ visitor: 'visitora0000001', page: '/', beats: 1 }]);
  expect((await here('x', 'sessiona0000001')).statusCode).toBe(400);
  expect((await post('/api/shp/presence', { visitor: 'visitora0000001', session: 'sessiona0000001', page: 'https://evil.example' })).statusCode).toBe(400);
  expect((await post('/api/shp/presence', { visitor: 'visitora0000001', session: 'sessiona0000001', name: 'Juan' })).statusCode).toBe(400);
  for (let i = 0; i < 240; i++) expect((await post('/api/shp/presence', { visitor: 'visitorc0000001', session: 'sessionc0000001' }, '10.40.0.9')).statusCode).toBe(204);
  expect((await post('/api/shp/presence', { visitor: 'visitorc0000001', session: 'sessionc0000001' }, '10.40.0.9')).statusCode).toBe(429);
  // Counting and the shop still answer that address: each has its own allowance.
  expect((await post('/api/shp/events', { visitor: 'visitorc0000001', session: 'sessionc0000001', events: [{ kind: 'page', page: '/' }] }, '10.40.0.9')).statusCode).toBe(204);
  expect((await env.app.inject({ method: 'GET', url: '/api/shp/products', remoteAddress: '10.40.0.9' })).statusCode).toBe(200);
});
