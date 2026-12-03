/**
 * Website shop > Visitors, what each visitor does (the owner's request, Dec 2026: "see and read the behavior of the
 * visitor"). From SHP activity: who is on the website now, how visitors behave (how long they stay, pages a visit, who
 * leaves after one page, first-time and returning, the pages they arrive on and leave from), and the latest visits read
 * step by step ("Phone · Silang · from facebook.com: opened Shop, looked at Polo shirt, added it to the cart…").
 * Anonymous: a visitor is a short tag of the random id their browser keeps, never a name.
 */
import { useEffect, useState } from 'react';
import { userAway } from '../../live.ts';

type StepKind = 'page' | 'product' | 'cart' | 'wish' | 'search' | 'category' | 'checkout' | 'order' | 'quote';
export interface Step { at: string; kind: StepKind; page?: string; product?: string; query?: string; results?: number; category?: string }
export interface Visit {
  visitorTag: string; startedAt: string; lastAt: string; seconds: number; live: boolean;
  device: string; city: string | null; source: string | null; visitNumber: number;
  pageNow: string | null; pages: number; steps: Step[]; moreSteps: number;
}
export interface Activity {
  from: string; to: string; days: number; liveMinutes: number; live: Visit[]; recent: Visit[]; moreVisits: number;
  behaviour: {
    visits: number; typicalSeconds: number; pagesPerVisit: number; leftAfterOnePage: number; visitsWithPages: number;
    newVisitors: number; returningVisitors: number; lengths: { label: string; visits: number }[];
    entryPages: { page: string; visits: number }[]; exitPages: { page: string; visits: number }[];
  };
}

export const PAGE: Record<string, string> = { '/': 'Shop', '/shop': 'Shop', '/services': 'Services', '/about': 'About us', '/support': 'Support', '/track': 'Track order', '/checkout': 'Checkout', '/orders': 'My orders', '/terms': 'Terms' };
export const pageName = (p: string | null | undefined) => (!p ? 'a page' : PAGE[p] ?? (p.startsWith('/order/') ? `Order ${p.slice(7)}` : p));
const n = (v: number) => v.toLocaleString('en-PH');
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '–');
const card = 'min-w-0 space-y-3 rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200/70';
const th = 'py-1 pr-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500';

/** "45 s", "3 min 20 s", "1 h 5 min". */
export function howLong(s: number): string {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(s / 3600)} h${Math.floor((s % 3600) / 60) ? ` ${Math.floor((s % 3600) / 60)} min` : ''}`;
}
const time = (at: string) => new Date(at).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' });
const dayAndTime = (at: string) => new Date(at).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' });
const nth = (v: number) => `${v}${v % 100 >= 11 && v % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][v % 10] ?? 'th'}`;

/** One step in words. */
export function stepText(s: Step): string {
  switch (s.kind) {
    case 'page': return `Opened ${pageName(s.page)}`;
    case 'product': return `Looked at ${s.product}`;
    case 'cart': return `Added ${s.product} to the cart`;
    case 'wish': return `Saved ${s.product} to the wishlist`;
    case 'search': return `Searched "${s.query}": ${s.results ? `${n(s.results)} found` : 'nothing found'}`;
    case 'category': return `Picked the category ${s.category}`;
    case 'checkout': return 'Reached the checkout';
    case 'order': return `Ordered ${s.product}`;
    case 'quote': return 'Asked for a quotation';
  }
}
/** The steps with the same one in a row shown once ("Looked at Polo shirt ×2"). */
export function stepsInWords(steps: Step[]): { at: string; kind: StepKind; text: string; times: number }[] {
  const out: { at: string; kind: StepKind; text: string; times: number }[] = [];
  for (const s of steps) {
    const text = stepText(s), last = out.at(-1);
    if (last && last.text === text) last.times++; else out.push({ at: s.at, kind: s.kind, text, times: 1 });
  }
  return out;
}
/** Where the visitor is from and on: "Phone · Silang · from facebook.com · 2nd visit". */
export const visitLine = (v: Visit) => [v.device.replace(/^./, (c) => c.toUpperCase()), v.city, v.source ? `from ${v.source}` : 'typed the address or a saved link',
  v.visitNumber > 1 ? `${nth(v.visitNumber)} visit` : 'first visit'].filter(Boolean).join(' · ');
/** What came of the visit, the strongest first. */
export function outcome(v: Visit): { text: string; tone: string } {
  const did = (k: StepKind) => v.steps.some((s) => s.kind === k);
  if (did('order')) return { text: 'Ordered', tone: 'bg-emerald-50 text-emerald-800 ring-emerald-200' };
  if (did('quote')) return { text: 'Asked for a quotation', tone: 'bg-emerald-50 text-emerald-800 ring-emerald-200' };
  if (did('checkout')) return { text: 'Left at the checkout', tone: 'bg-amber-50 text-amber-800 ring-amber-200' };
  if (did('cart')) return { text: 'Left with items in the cart', tone: 'bg-amber-50 text-amber-800 ring-amber-200' };
  if (did('product') || did('search') || did('category') || did('wish')) return { text: 'Browsed', tone: 'bg-slate-50 text-slate-700 ring-slate-200' };
  return { text: v.pages > 1 ? 'Read pages' : 'One page', tone: 'bg-slate-50 text-slate-600 ring-slate-200' };
}

/** Asked every half minute while the tab is open and someone is at the computer. */
export function useActivity(days: number, visits: number) {
  const [data, setData] = useState<Activity | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const load = (first: boolean) => fetch(`/api/shp/activity?days=${days}&visits=${visits}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() as Promise<Activity> : Promise.reject(new Error('What visitors do could not be loaded.'))))
      .then((d) => { if (live) { setData(d); setError(''); } }, (e: Error) => { if (live && first) setError(e.message); });
    void load(true);
    const timer = setInterval(() => { if (document.visibilityState === 'visible' && !userAway()) void load(false); }, 30_000);
    return () => { live = false; clearInterval(timer); };
  }, [days, visits]);
  return { data, error };
}

/** Who is on the website now. */
export function LiveNow({ data }: { data: Activity }) {
  return (
    <section className={card} aria-label="On the website now">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">On the website now: <span className="tabular-nums">{n(data.live.length)}</span> {data.live.length === 1 ? 'visitor' : 'visitors'}</h2>
        <p className="text-xs text-slate-500">Seen in the last {data.liveMinutes} minutes; it updates every half minute.</p>
      </div>
      {data.live.length === 0 ? <p className="text-sm text-slate-500">Nobody on the website right now.</p> : (
        <ul className="divide-y divide-slate-100">
          {data.live.map((v) => {
            const last = stepsInWords(v.steps).filter((s) => s.kind !== 'page').at(-1);
            return (
              <li key={`${v.visitorTag}${v.startedAt}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm">
                <span><span className="mr-2 inline-block h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" /><span className="font-medium">On {pageName(v.pageNow)}</span>
                  <span className="text-slate-500"> · {visitLine(v)}</span></span>
                <span className="text-slate-600">{howLong(v.seconds)} on the website · {n(v.pages)} {v.pages === 1 ? 'page' : 'pages'}{last ? ` · last: ${last.text}` : ''}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** How visitors behave over the period. */
export function Behaviour({ data }: { data: Activity }) {
  const b = data.behaviour;
  const lengthTop = Math.max(1, ...b.lengths.map((l) => l.visits));
  const visitors = b.newVisitors + b.returningVisitors;
  return (
    <section className={card} aria-label="How visitors behave">
      <h2 className="font-semibold">How visitors behave</h2>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {([['A typical visit', howLong(b.typicalSeconds), 'half the visits are shorter, half longer'],
          ['Pages a visit', String(b.pagesPerVisit), 'on average'],
          ['Left after one page', `${n(b.leftAfterOnePage)} · ${pct(b.leftAfterOnePage, b.visitsWithPages)}`, 'of the visits: opened one page, clicked nothing'],
          ['Came back', `${n(b.returningVisitors)} · ${pct(b.returningVisitors, visitors)}`, `of ${n(visitors)} visitors came more than once; ${n(b.newVisitors)} came once`]] as const).map(([label, value, hint]) => (
          <div key={label} className="rounded-lg bg-slate-50 p-3"><dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
            <dd className="text-xl font-bold tabular-nums text-slate-900">{value}</dd><dd className="text-xs text-slate-500">{hint}</dd></div>
        ))}
      </dl>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-700">How long they stay</h3>
          <ul className="mt-2 space-y-2">
            {b.lengths.map((l) => (
              <li key={l.label} className="space-y-1" title={`${l.label}: ${n(l.visits)} visits`}>
                <div className="flex justify-between text-sm"><span>{l.label}</span><span className="tabular-nums text-slate-700">{n(l.visits)}</span></div>
                <div className="h-2 rounded-full bg-slate-100"><div className="h-full rounded-full bg-indigo-600" style={{ width: `${(l.visits / lengthTop) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
        </div>
        {([['Where they arrive', b.entryPages, 'The first page of a visit.'], ['Where they leave', b.exitPages, 'The last page they opened: many leaving from the same page can mean it puts them off.']] as const).map(([title, rows, hint]) => (
          <div key={title} className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-700">{title}</h3>
            {rows.length === 0 ? <p className="mt-2 text-sm text-slate-500">No visits yet.</p> :
              <table className="mt-1 w-full text-sm"><thead><tr><th className={th}>Page</th><th className={`${th} text-right`}>Visits</th></tr></thead>
                <tbody>{rows.map((r) => <tr key={r.page} className="border-t border-slate-100"><td className="py-1.5 pr-3">{pageName(r.page)}</td><td className="text-right tabular-nums">{n(r.visits)}</td></tr>)}</tbody></table>}
            <p className="mt-1 text-xs text-slate-500">{hint}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/** The latest visits, each read step by step. */
export function Journeys({ data, onMore }: { data: Activity; onMore?: () => void }) {
  const [only, setOnly] = useState<'all' | 'shopped'>('all');
  const shown = only === 'all' ? data.recent : data.recent.filter((v) => v.steps.some((s) => ['cart', 'checkout', 'order', 'quote'].includes(s.kind)));
  return (
    <section className={card} aria-label="Visits step by step">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Visits step by step <span className="text-sm font-normal text-slate-500">(the latest first)</span></h2>
        <div className="flex gap-1 rounded-lg bg-slate-100 p-1" role="group" aria-label="Which visits">
          {([['all', 'All visits'], ['shopped', 'Cart, checkout, order or quotation']] as const).map(([v, label]) => <button key={v} type="button" aria-pressed={only === v} onClick={() => setOnly(v)}
            className={`rounded-md px-3 py-1 text-sm font-medium ${only === v ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200' : 'text-slate-600'}`}>{label}</button>)}
        </div>
      </div>
      {shown.length === 0 ? <p className="text-sm text-slate-500">{data.recent.length ? 'None of these visits went that far.' : 'No visits in this period yet.'}</p> : (
        <ul className="divide-y divide-slate-100">
          {shown.map((v) => {
            const o = outcome(v), steps = stepsInWords(v.steps);
            return (
              <li key={`${v.visitorTag}${v.startedAt}`}>
                <details className="group py-2">
                  <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                    <span className="tabular-nums text-slate-500 sm:w-28 sm:shrink-0">{dayAndTime(v.startedAt)}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${o.tone}`}>{o.text}</span>
                    {v.live && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 ring-1 ring-emerald-200">On the website now</span>}
                    {/* On a phone the visit's line takes its own row. */}
                    <span className="w-full min-w-0 text-slate-700 sm:w-auto sm:flex-1">{visitLine(v)} · {howLong(v.seconds)} · {n(v.pages)} {v.pages === 1 ? 'page' : 'pages'}</span>
                    <span className="text-xs text-indigo-700 group-open:hidden">Show the steps</span><span className="hidden text-xs text-indigo-700 group-open:inline">Hide</span>
                  </summary>
                  <ol className="mt-2 space-y-1 border-l-2 border-slate-200 pl-4 text-sm">
                    {v.moreSteps > 0 && <li className="text-slate-500">…{n(v.moreSteps)} earlier steps</li>}
                    {steps.map((s, i) => (
                      <li key={i} className="flex gap-3"><span className="w-16 shrink-0 tabular-nums text-slate-500">{time(s.at)}</span>
                        <span className={['cart', 'checkout', 'order', 'quote'].includes(s.kind) ? 'font-medium text-slate-900' : 'text-slate-700'}>{s.text}{s.times > 1 ? ` ×${s.times}` : ''}</span></li>
                    ))}
                    {steps.length === 0 && <li className="text-slate-500">Only read the page, no clicks yet.</li>}
                    <li className="flex gap-3 text-slate-500"><span className="w-16 shrink-0 tabular-nums">{time(v.lastAt)}</span>{v.live ? `Still on ${pageName(v.pageNow)}` : `Last seen on ${pageName(v.pageNow)}`}</li>
                  </ol>
                  <p className="mt-1 pl-4 text-xs text-slate-500">Visitor {v.visitorTag}: a tag from the random number their browser keeps, not a name. The times are when the website sent them, within about 15 seconds.</p>
                </details>
              </li>
            );
          })}
        </ul>
      )}
      {data.moreVisits > 0 && onMore && <button type="button" onClick={onMore} className="rounded-lg px-3 py-1.5 text-sm font-medium text-indigo-700 ring-1 ring-slate-200 hover:bg-slate-50">Show more visits ({n(data.moreVisits)} more)</button>}
    </section>
  );
}
