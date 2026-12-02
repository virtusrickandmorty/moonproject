/**
 * Start-up: first owner if nobody exists yet, else sign in, forced password change, then the shell.
 * Everything shown comes from the server on each load; nothing is kept in browser storage (NR-11).
 */
import { leavePush } from './components/PushToggle.tsx';
import { ScreenGuard } from './components/ScreenGuard.tsx';
import { ProductionEntriesPage } from './modules/PRD/EntriesByJobOrder.tsx';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, type DocTypeInfo, type Me } from './api.ts';
import { Link, LinkAccess, match, navigate, useLocation } from './router.tsx';
import { Loading, ConfirmHost, Notice } from './components/ui.tsx';
import { ChangePasswordScreen, FirstOwnerScreen, LoginScreen } from './auth/AuthScreens.tsx';
import { Shell } from './shell/Shell.tsx';
import { docPath, isReportPath, labelOf, pagePermission } from './shell/menu.ts';
import { DocList, openedFrom, type ListForm, type ListView } from './generic/DocList.tsx';
import { JobOrderForm } from './modules/JO/JobOrderForm.tsx';
import { QuickSaleForm } from './modules/QS/QuickSaleForm.tsx';
import { PURCHASING_LISTS } from './modules/PUR/lists.tsx';
import { billList } from './modules/AP/lists.tsx';
import { JOB_ORDER_SEARCH, JOB_ORDER_UNPAID, jobOrderActions, jobOrderColumns, jobOrderDetail, JobOrderFigures, jobOrderOthers, jobOrderScan, jobOrderSource, jobOrderSummary } from './modules/JO/list.tsx';
import { DocForm, type FormMode } from './generic/DocForm.tsx';
import { DocView } from './generic/DocView.tsx';
import { FORMS, PAGES, VIEWS } from './modules/screens.ts';
import { JOB_ORDER_LATER } from './modules/QUO/quotation.ts';
import { DashHome } from './modules/DASH/Home.tsx';
import { FloorApp } from './modules/PRD/floor/FloorApp.tsx';
import { OrderLinkPage } from './modules/OLK/OrderLinkPage.tsx';
import { ProofPage } from './modules/PRF/ProofPage.tsx';
import { RatingPage } from './modules/FBK/RatingPage.tsx';
import { PracticeBanner } from './modules/PLT/PracticeBanner.tsx';
import { HealthDot } from './modules/PLT/HealthDot.tsx';
import { RestoredNotice } from './modules/BAK/RestoredNotice.tsx';
import { Site, isSitePath } from './shop/Site.tsx';
import { Toaster } from './components/Toasts.tsx';
import { useErpTheme } from './theme.ts';
import { isErpHost, manilaDate } from '@moonproject/shared';

/** The ERP's address in the website door's refusal (code ERP_ADDRESS), or null for any other error. */
const erpAddressOf = (e: ApiError) => (e.code === 'ERP_ADDRESS' ? ((e.details as { erpUrl?: string } | undefined)?.erpUrl ?? null) : null);

/** Leaves the website for the same page on the ERP's address (a staff bookmark, "Staff sign in"). */
function GoTo({ url }: { url: string }) {
  useEffect(() => window.location.replace(url), [url]);
  return <Loading size="lg" />;
}

type Stage = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'firstOwner' } | { kind: 'login'; message?: string } | { kind: 'ready'; me: Me; docTypes: DocTypeInfo[] }
  // Opened on the website's own address (www, the owner's request, Nov 2026): the website only, the ERP is on its own address.
  | { kind: 'website'; erpUrl: string };

/** The practice banner sits above everything, the sign-in page included (PLAN C8). */
export function App() {
  return (
    <>
      <PracticeBanner />
      <Stages />
      <Toaster />
      <ConfirmHost />
    </>
  );
}

function Stages() {
  const [stage, setStage] = useState<Stage>({ kind: 'loading' });
  const [fresh, setFresh] = useState(0); // a report's Refresh: the page is opened again (its filters are in the address)
  const location = useLocation();
  const signedIn = useCallback(async (me: Me) => setStage({ kind: 'ready', me, docTypes: me.mustChangePassword ? [] : await api.docTypes() }), []);

  useEffect(() => {
    api.onSignedOut((e) =>
      setStage((s) => (e.code === 'PASSWORD_CHANGE_REQUIRED' && s.kind === 'ready' ? { ...s, me: { ...s.me, mustChangePassword: true } } : { kind: 'login', message: e.message })),
    );
    (async () => ((await api.setupStatus()).needsFirstOwner ? setStage({ kind: 'firstOwner' }) : await signedIn(await api.me())))().catch((e: ApiError) =>
      setStage(e.status === 401 ? { kind: 'login' } : erpAddressOf(e) ? { kind: 'website', erpUrl: erpAddressOf(e)! } : { kind: 'error', message: e.message }),
    );
  }, [signedIn]);

  // An order link (the owner's request, Nov 2026): the customer's own page, the same signed in or not.
  const orderLink = /^\/l\/([\w-]{20,64})$/.exec(location.split('?')[0]!);
  // A design to approve (the owner's request, Nov 2026): the customer's own page too.
  const proofLink = /^\/p\/([\w-]{20,64})$/.exec(location.split('?')[0]!);
  // Rating an order (the owner's request, Nov 2026): the customer's own page too.
  const ratingLink = /^\/r\/([\w-]{20,64})$/.exec(location.split('?')[0]!);
  // Light or dark as the device or the person's menu says, on the ERP's screens only: never the website or an order link.
  // On the ERP's own address the signed-out pages are the sign-in, never the website (its installed phone app opens there).
  const erpAddress = isErpHost(window.location.hostname);
  const site = stage.kind === 'website' || (stage.kind === 'login' && !erpAddress) ? isSitePath(location.split('?')[0]!) : stage.kind === 'ready' && !stage.me.mustChangePassword && isSitePath(location.split('?')[0]!, true);
  useErpTheme(!orderLink && !proofLink && !ratingLink && !site);
  if (orderLink) return <OrderLinkPage token={orderLink[1]!} query={location.split('?')[1] ?? ''} />;
  if (proofLink) return <ProofPage token={proofLink[1]!} />;
  if (ratingLink) return <RatingPage token={ratingLink[1]!} />;
  if (stage.kind === 'loading') return <Loading size="lg" />;
  if (stage.kind === 'website') return isSitePath(location.split('?')[0]!) ? <Site /> : <GoTo url={`${stage.erpUrl}${location}`} />;
  if (stage.kind === 'error') return <div className="p-6"><Notice>{stage.message}</Notice></div>;
  if (stage.kind === 'firstOwner') return <FirstOwnerScreen onSignedIn={signedIn} />;
  // Signed out, the home page, services and support make up the public website; any other address (a staff bookmark, an expired session) asks to sign in.
  if (stage.kind === 'login') return isSitePath(location.split('?')[0]!) && !erpAddress
    ? <Site />
    : <LoginScreen message={stage.message} onSignedIn={(me) => { if (location.startsWith('/sign-in')) navigate('/'); return signedIn(me); }} />;
  if (stage.me.mustChangePassword) return <ChangePasswordScreen forced onDone={signedIn} />;
  if (isSitePath(location.split('?')[0]!, true)) return <Site staff />;

  const signOut = () => void leavePush().catch(() => undefined).then(() => api.logout()).catch(() => undefined).then(() => {
    navigate('/sign-in');
    setStage({ kind: 'login', message: 'You are signed out.' });
  });
  const [path = '/', query = ''] = location.split('?');
  // The floor app (the owner's request, Nov 2026): full screen, without the menu. A production worker's own sign-in (the
  // floor app without the production board) always opens it.
  const floorOnly = stage.me.permissions.includes('prd.floor') && !stage.me.permissions.includes('prd.view');
  if (stage.me.permissions.includes('prd.floor') && (floorOnly || path === '/floor' || path.startsWith('/floor/'))) {
    return <><RestoredNotice me={stage.me} /><FloorApp me={stage.me} /></>;
  }
  const fromQuotation = new URLSearchParams(query).get('from-quotation');
  // Production entries: every entry, or grouped by job order (the owner's request, Oct 2026).
  const withEntriesView = (key: string, list: ReactNode) => (key === 'prd.entry' ? <ProductionEntriesPage me={stage.me} list={list} /> : list);
  const typeOf = (key = '') => stage.docTypes.find((d) => d.key === key);
  const routes: [string, (p: Record<string, string>, t: DocTypeInfo) => ReactNode][] = [
    // Every list opens New, a document and its Edit over itself (?new, ?view=<id>, ?edit=<id>); their own addresses
    // (/docs/<type>/new, /docs/<type>/<id>, …/edit) still open the full page. Job orders: 20 a page.
    ['/docs/:type', (_, t) => withEntriesView(t.key, <DocList key={t.key} type={t} notice={fromQuotation && t.key === 'jo.job_order' ? JOB_ORDER_LATER(fromQuotation) : undefined}
      {...(t.key === 'pur.po' || t.key === 'pur.request' || t.key === 'pur.rr' || t.key === 'jo.opening' || t.key === 'quo.quotation' || t.key === 'qs.sale' ? { formSize: 'screen' as const } : {})}
      {...(PURCHASING_LISTS[t.key] ?? {})}
      {...(t.key === 'ap.bill' ? billList : {})}
      {...(t.key === 'jo.job_order' ? { pageSize: 20, formSize: 'screen' as const, searchTools: jobOrderScan, others: jobOrderOthers(stage.docTypes, (t, mode) => <Form type={t} me={stage.me} mode={mode} />), source: jobOrderSource, columns: jobOrderColumns, detail: jobOrderDetail, summary: jobOrderSummary(manilaDate(new Date())), summaryHead: 'Customer and order', head: <JobOrderFigures />, searchHint: JOB_ORDER_SEARCH, flag: JOB_ORDER_UNPAID, rowActions: jobOrderActions(stage.docTypes) } : {})}
      opened={openedFrom(query)} noEdit={VIEWS[t.key]?.noEdit} formTitled={t.key === 'jo.job_order' || t.key === 'pur.po' || t.key === 'pur.request' || t.key === 'pur.rr' || t.key === 'jo.opening' || t.key === 'qs.sale'}
      form={t.canCreate || (t.canPost && t.canCancel) ? ({ mode, close, setDirty, show }: Parameters<ListForm>[0]) => (mode.kind === 'new' ? t.canCreate : t.canPost && t.canCancel)
        ? (t.key === 'jo.job_order' ? <JobOrderForm type={t} me={stage.me} mode={mode} inDialog={{ close, setDirty, show }} />
          : t.key === 'qs.sale' ? (mode.kind === 'edit' ? <EditReady type={t} id={mode.id}><QuickSaleForm type={t} me={stage.me} mode={mode} inDialog={{ close, setDirty, show }} /></EditReady> : <QuickSaleForm type={t} me={stage.me} mode={mode} inDialog={{ close, setDirty, show }} />) : <Form type={t} me={stage.me} mode={mode} />)
        : NO_ACCESS : undefined}
      view={({ id, recorded, cancel, refresh }: Parameters<ListView>[0]) => <DocView key={id} type={t} id={id} recorded={recorded} parts={VIEWS[t.key]} inDialog={{ refresh }} startCancel={cancel} />} />)],
    ['/docs/:type/new', (_, t) => !t.canCreate ? NO_ACCESS : <Form key={location} type={t} me={stage.me} mode={{ kind: 'new', draftId: new URLSearchParams(query).get('draft') ?? undefined }} />],
    ['/docs/:type/:id/edit', (p, t) => !(t.canPost && t.canCancel) ? NO_ACCESS : <Form key={location} type={t} me={stage.me} mode={{ kind: 'edit', id: p.id! }} />],
    ['/docs/:type/:id', (p, t) => <DocView key={p.id} type={t} id={p.id!} recorded={query === 'recorded=1'} parts={VIEWS[t.key]} />],
  ];
  let page: ReactNode = <PageNotFound />;
  if (path === '/') page = <Home me={stage.me} docTypes={stage.docTypes} />;
  else if (path === '/account/password') page = <ChangePasswordScreen forced={false} onDone={(me) => signedIn(me).then(() => navigate('/'))} />;
  else {
    for (const [pattern, Page] of Object.entries(PAGES)) {
      const params = match(pattern, path);
      if (params) {
        // A page the user's role does not open shows that plainly, instead of a screen whose every call is refused.
        const needs = pagePermission(path);
        page = needs && !stage.me.permissions.includes(needs) ? NO_ACCESS : <Page key={`${path}#${fresh}`} me={stage.me} docTypes={stage.docTypes} params={params} />;
        break;
      }
    }
  }
  for (const [pattern, render] of routes) {
    const m = match(pattern, path);
    const t = typeOf(m?.type);
    if (m && t) {
      page = render(m, t); // first match wins, so /new is never read as an id
      break;
    }
  }
  if (path === '/prd/tv') return <><RestoredNotice me={stage.me} />{page}</>; // the TV board fills the screen, without the menu
  return (
    <LinkAccess.Provider value={(to) => mayOpen(to, stage.me, stage.docTypes)}>
      <Shell me={stage.me} docTypes={stage.docTypes} onSignOut={signOut} onRefreshReport={isReportPath(path) ? () => setFresh((n) => n + 1) : undefined} reportKey={`${path}#${fresh}`}>
        <RestoredNotice me={stage.me} /><ScreenGuard key={path}>{page}</ScreenGuard>
      </Shell>
    </LinkAccess.Provider>
  );
}

/** Whether this user may open an address: a document page by its type's rights, any other page by its menu permission. */
function mayOpen(to: string, me: Me, docTypes: DocTypeInfo[]): boolean {
  const path = to.split(/[?#]/)[0]!;
  const doc = /^\/docs\/([^/]+)(\/.*)?$/.exec(path);
  if (doc) {
    const t = docTypes.find((d) => d.key === doc[1]);
    if (!t) return false; // not a type this user may see
    if (doc[2] === '/new') return t.canCreate;
    if (doc[2]?.endsWith('/edit')) return t.canPost && t.canCancel;
    return true;
  }
  const needs = pagePermission(path);
  return !needs || me.permissions.includes(needs);
}

/** What a page shows to someone whose role does not include it. */
const NO_ACCESS = <Notice>You do not have access to this page. Ask the owner if your work needs it. <Link to="/" className="underline">Go home</Link></Notice>;

/** A module's own form when it has one (FORMS), else the generic form. */
function Form({ type, mode, me }: { type: DocTypeInfo; mode: FormMode; me: Me }) {
  const Custom = FORMS[type.key];
  const form = Custom ? <Custom type={type} mode={mode} me={me} /> : <DocForm type={type} mode={mode} />;
  return mode.kind === 'edit' ? <EditReady type={type} id={mode.id}>{form}</EditReady> : form;
}

/** An edit opens only once its document has loaded: a form with nothing to replace would record a new document beside it. */
function EditReady({ type, id, children }: { type: DocTypeInfo; id: string; children: ReactNode }) {
  const [state, setState] = useState<{ ready: boolean; error: string }>({ ready: false, error: '' });
  useEffect(() => {
    let current = true;
    api.get(type.key, id).then(() => { if (current) setState({ ready: true, error: '' }); }, (e: Error) => { if (current) setState({ ready: false, error: e.message }); });
    return () => { current = false; };
  }, [type.key, id]);
  if (state.error) return <Notice>{state.error}</Notice>;
  return state.ready ? <>{children}</> : <Loading />;
}

export function dailyActions(me: Me, docTypes: DocTypeInfo[]): { label: string; href: string }[] {
  const can = (p: string) => me.permissions.includes(p);
  const keys = can('dash.home.owner') ? ['jo.job_order', 'col.collection', 'exp.voucher', 'cash.count'] :
    can('dash.home.accountant') ? ['exp.voucher', 'ap.payment', 'pay.run', 'acc.jv'] :
    can('dash.home.production') ? ['prd.entry'] : ['jo.job_order', 'col.collection', 'jo.release', 'qs.sale'];
  const types = keys.flatMap((key) => docTypes.filter((d) => d.key === key && d.canCreate));
  const actions = types.map((d) => ({ label: `+ New ${labelOf(d)}`, href: docPath(d.key, '/new') }));
  if (can('dash.home.production') && !can('dash.home.owner') && !can('dash.home.accountant') && can('prd.view')) actions.unshift({ label: 'Production board', href: '/prd/board' });
  return actions.slice(0, 4);
}

function Home({ me, docTypes }: { me: Me; docTypes: DocTypeInfo[] }) {
  const links = dailyActions(me, docTypes);
  return (
    <div className="space-y-4">
      {/* The daily shortcuts sit beside the greeting (the owner's request, Oct 2026): one click, out of the cards' way. */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">Hello, {me.displayName}</h1>
          {me.permissions.includes('sec.health.view') && <HealthDot />}
        </div>
        {links.length > 0 && <nav aria-label="Daily actions" className="flex flex-wrap gap-2">
          {links.map((a) => <Link key={a.href} to={a.href} className="rounded-full bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 shadow-sm ring-1 ring-slate-200 hover:bg-indigo-50 hover:text-indigo-700">{a.label}</Link>)}
        </nav>}
      </div>
      {me.permissions.includes('dash.view') && <DashHome />}
      {docTypes.length === 0 && <p className="text-slate-600">Your role has no screens yet. Ask an owner.</p>}
    </div>
  );
}

/** An address that leads nowhere (the owner's picture, Oct 2026): a seamstress at work, and the ways back. */
function PageNotFound() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center py-8">
      <div className="w-full max-w-lg space-y-4 text-center">
        <img src="/page-not-found.gif" alt="A seamstress sewing at her machine" width={147} height={174} className="mx-auto h-auto w-64 [image-rendering:pixelated] sm:w-72" />
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-700">404</p>
          <h1 className="text-2xl font-bold text-[#010101]">Page not found</h1>
          <p className="text-sm text-slate-600">We are still sewing this one. The address may be mistyped, or the page was moved.</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Link to="/" className="inline-flex items-center rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700">Go home</Link>
          <button type="button" onClick={() => history.back()} className="inline-flex items-center rounded-md bg-white px-4 py-2 text-sm font-semibold text-slate-800 ring-1 ring-slate-300 hover:bg-indigo-50">Go back</button>
        </div>
      </div>
    </div>
  );
}
