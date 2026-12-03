/** Public shop/support workloads are bounded before parsing; signed-in staff routes keep their existing options. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Clock } from '../../platform/clock.ts';
import { requestRateLimiter } from './sessions.ts';

export const PUBLIC_TRACK_REQUESTS = 20;
export const PUBLIC_EVENT_REQUESTS = 60;
/** "Still here" from open website pages, every half minute each (SHP activity): room for a family or an office on one network. */
export const PUBLIC_PRESENCE_REQUESTS = 240;
const SHOP_PAGES = new Set(['/', '/shop', '/services', '/about', '/support', '/checkout', '/orders', '/track', '/terms']);
const isShopRoute = (url: string) => url.startsWith('/api/shp/') || url.startsWith('/api/sup/') || url === '/robots.txt' || url === '/sitemap.xml';

function isPublicShopRequest(req: FastifyRequest): boolean {
  if (req.routeOptions.config.permission !== 'public') return false;
  const route = req.routeOptions.url ?? '';
  if (isShopRoute(route)) return true;
  if (route !== '/*') return false;
  // Fastify has already decoded the wildcard path; queries do not change the page's allowance.
  const path = '/' + (req.params as { '*': string })['*'];
  return SHOP_PAGES.has(path) || /^\/order\/([A-Z]+-\d{1,9})$/.test(path);
}

// Order links (OLK), design proof links (PRF) and rating links (FBK): a customer's private link, with the same allowance.
const isLinkRequest = (req: FastifyRequest) => req.routeOptions.config.permission === 'public' && /^\/api\/(olk|prf|fbk)\//.test(req.routeOptions.url ?? '');

export function publicRequestLimits(app: FastifyInstance, clock: Clock): void {
  const all = requestRateLimiter(clock, 120, 5 * 60_000);
  const forms = requestRateLimiter(clock, 30, 5 * 60_000);
  const tracking = requestRateLimiter(clock, PUBLIC_TRACK_REQUESTS, 10 * 60_000);
  // The website's visitor counting (SHP insights) has its own allowance, so it never uses up a shopper's.
  const counting = requestRateLimiter(clock, PUBLIC_EVENT_REQUESTS, 5 * 60_000);
  const presence = requestRateLimiter(clock, PUBLIC_PRESENCE_REQUESTS, 5 * 60_000);

  // Order links: a whole team may answer from one school or office network, so more room than a shopper has.
  const links = requestRateLimiter(clock, 600, 5 * 60_000);
  const linkForms = requestRateLimiter(clock, 120, 5 * 60_000);

  app.addHook('onRoute', (route) => {
    if (route.config?.permission !== 'public' || !isShopRoute(route.url)) return;
    // Picture forms already declare limits including their base64 overhead; preserve those.
    route.bodyLimit ??= route.url === '/api/shp/orders' ? 32 * 1024
      : route.url === '/api/shp/orders/:number/reviews' ? 8 * 1024 : 4 * 1024;
  });

  app.addHook('onRequest', async (req) => {
    if (isLinkRequest(req)) {
      links(req.ip);
      if (req.method !== 'GET' && req.method !== 'HEAD') linkForms(req.ip);
      return;
    }
    if (!isPublicShopRequest(req)) return;
    // The visitor's address: forwarded by the shop PC's own Cloudflare connector, else the socket's (app.ts trustProxy).
    if (req.routeOptions.url === '/api/shp/events') return counting(req.ip);
    if (req.routeOptions.url === '/api/shp/presence') return presence(req.ip);
    all(req.ip);
    if (req.routeOptions.url === '/api/shp/track') tracking(req.ip);
    else if (req.method !== 'GET' && req.method !== 'HEAD') forms(req.ip);
  });
}
