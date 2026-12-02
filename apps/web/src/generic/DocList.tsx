/**
 * Generic list for any doc type (PLAN H2): newest first, search and date filters, status filter with counts, the user's
 * drafts on top. Numbered pages of 25 (Newer / Older; the owner's request, Oct 2026: every table in pages), or a screen's
 * own size; `showOlder` keeps the older way, 25 rows and "Show older" adding to them. Its New form,
 * its documents and their Edit open in dialogs over the list, each with its own address (?new, ?view=<id>, ?edit=<id>),
 * so Back closes them and a link still opens them; each row has its quick actions (print, edit, cancel).
 */
import { useLiveChange } from '../live.ts';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type DocCounts, type DocHeader, type DocListFilters, type DocTypeInfo, type Draft, type PrintVariant } from '../api.ts';
import { addRewrite, Link, navigate } from '../router.tsx';
import { askConfirm, Button, Loading, Dialog, Field, Notice, PageBar, Panel, StatusChip, choosePageRows, inputClass, manilaTime, peso, showDate, useExit, useRowsPerPage } from '../components/ui.tsx';
import { docPath, labelOf, pluralLabelOf } from '../shell/menu.ts';
import { printDocument } from './DocView.tsx';
import type { FormMode } from './DocForm.tsx';

const PAGE = 25;
const FILTERS = [['', 'All'], ['posted', 'Recorded'], ['cancelled', 'Cancelled']] as const;
type ListState = { key: string; rows: DocHeader[]; counts?: DocCounts; more: boolean; busy: boolean; error: string; before?: string };
const waiting = (key: string): ListState => ({ key, rows: [], more: false, busy: true, error: '' });

/**
 * Rows and status counts always use the same search and dates. Counts cover all pages and statuses. `peek` (numbered
 * pages) asks for one row more than the page, so the Older button shows only when an older page exists.
 */
export async function documentPage(type: string, filters: DocListFilters, status: string, before?: string, size = PAGE, peek = false, source?: ListSource) {
  const list = source ? source.list : (q: Parameters<ListSource['list']>[0]) => api.list(type, q);
  const count = source ? source.counts : (q: DocListFilters) => api.docCounts(type, q);
  const [rows, counts] = await Promise.all([list({ ...filters, status, before, limit: size + (peek ? 1 : 0) }), count(filters)]);
  return { rows: rows.slice(0, size), counts, more: peek ? rows.length > size : rows.length === size };
}

export function ListMessage({ state, filtered, canCreate, onRetry, onClear, onNew }: { state: ListState; filtered: boolean; canCreate: boolean; onRetry: () => void; onClear: () => void; onNew: () => void }) {
  if (state.busy) return <Loading label="Loading… Please wait for the records to arrive." />;
  if (state.error) return <Notice>{state.error} Check the connection, then <Button onClick={onRetry}>Retry list</Button>.</Notice>;
  if (state.rows.length > 0) return null;
  return <Notice tone="note">{filtered ? 'No records match these filters.' : 'Nothing here yet.'} {filtered ? <Button onClick={onClear}>Clear filters</Button> : canCreate ? <Button onClick={onNew}>Create a record</Button> : 'Ask the owner if you expected a record here.'}</Notice>;
}

/** A New (or draft) form, or an Edit, shown in a dialog over the list; `close` when it is done; `show` opens what it recorded. */
export type ListForm = (p: { mode: FormMode; close: () => void; setDirty: (dirty: boolean) => void; show: (id: string) => void }) => ReactNode;
/** A document shown in a dialog over the list; `refresh` reloads the list (after a cancel); `cancel` opens its cancel at once. */
export type ListView = (p: { id: string; recorded: boolean; cancel: boolean; refresh: () => void }) => ReactNode;

/**
 * What the address opens over a list: ?view=<id> (&recorded=1 just recorded, &act=cancel its cancel), ?new (&draft=<id>),
 * ?edit=<id>; and another type's New form or document (?with=<type>, then &doc=<id> once recorded, or the form's own
 * prefill such as &jo=<id>, which the form reads from the address as on its own page).
 */
export type Opened = { kind: 'view'; id: string; recorded: boolean; cancel: boolean } | { kind: 'new'; draftId?: string } | { kind: 'edit'; id: string }
  | { kind: 'other'; typeKey: string; docId?: string; recorded: boolean; params: string };
export function openedFrom(query: string): Opened | undefined {
  const q = new URLSearchParams(query);
  const other = q.get('with');
  if (other) {
    const doc = q.get('doc') ?? undefined;
    const params = new URLSearchParams([...q.entries()].filter(([k]) => !['with', 'doc', 'recorded'].includes(k))).toString();
    return { kind: 'other', typeKey: other, ...(doc ? { docId: doc } : {}), recorded: q.get('recorded') === '1', params };
  }
  const view = q.get('view');
  const edit = q.get('edit');
  if (view) return { kind: 'view', id: view, recorded: q.get('recorded') === '1', cancel: q.get('act') === 'cancel' };
  if (edit) return { kind: 'edit', id: edit };
  if (q.has('new')) return { kind: 'new', draftId: q.get('draft') ?? undefined };
  return undefined;
}
export function openedPath(base: string, o: Opened): string {
  if (o.kind === 'other') return `${base}?with=${encodeURIComponent(o.typeKey)}${o.docId ? `&doc=${encodeURIComponent(o.docId)}${o.recorded ? '&recorded=1' : ''}` : o.params ? `&${o.params}` : ''}`;
  if (o.kind === 'view') return `${base}?view=${encodeURIComponent(o.id)}${o.recorded ? '&recorded=1' : ''}${o.cancel ? '&act=cancel' : ''}`;
  if (o.kind === 'edit') return `${base}?edit=${encodeURIComponent(o.id)}`;
  return `${base}?new${o.draftId ? `&draft=${encodeURIComponent(o.draftId)}` : ''}`;
}
/**
 * While the list is on screen, its own document pages open over it instead: a form that recorded (…/<id>?recorded=1,
 * in the form's place), an Edit (…/<id>/edit), New (…/new) and a link to one of them (…/<id>).
 */
export function overList(base: string, to: string, others: readonly string[] = []): { to: string; replace?: boolean } | null {
  const [path = '', query = ''] = to.split('?');
  // Another type's New form, or one of its documents (a payment taken on a job order), opens over this list too.
  const other = others.find((t) => path.startsWith(`/docs/${t}/`));
  if (other) {
    const rest = path.slice(`/docs/${other}/`.length).split('/').map(decodeURIComponent);
    if (rest.length !== 1 || !rest[0]) return null;
    if (rest[0] === 'new') return { to: openedPath(base, { kind: 'other', typeKey: other, recorded: false, params: query }) };
    if (query === 'recorded=1') return { to: openedPath(base, { kind: 'other', typeKey: other, docId: rest[0], recorded: true, params: '' }), replace: true };
    return query ? null : { to: openedPath(base, { kind: 'other', typeKey: other, docId: rest[0], recorded: false, params: '' }) };
  }
  if (!path.startsWith(`${base}/`)) return null;
  const q = new URLSearchParams(query);
  const rest = path.slice(base.length + 1).split('/').map(decodeURIComponent);
  if (rest.length === 1 && rest[0] === 'new') return [...q.keys()].every((k) => k === 'draft') ? { to: openedPath(base, { kind: 'new', draftId: q.get('draft') ?? undefined }) } : null;
  if (rest.length === 2 && rest[1] === 'edit' && !query) return { to: openedPath(base, { kind: 'edit', id: rest[0]! }) };
  if (rest.length !== 1 || !rest[0]) return null;
  if (query === 'recorded=1') return { to: openedPath(base, { kind: 'view', id: rest[0], recorded: true, cancel: false }), replace: true };
  return query ? null : { to: openedPath(base, { kind: 'view', id: rest[0], recorded: false, cancel: false }) };
}

/** Where a list's rows come from when a module has its own (the job order list, with balances): same filters, paging and counts. */
export interface ListSource {
  list: (q: DocListFilters & { status?: string; before?: string; limit?: number }) => Promise<DocHeader[]>;
  counts: (q: DocListFilters) => Promise<DocCounts>;
}
/** A column a screen adds after Amount (a job order's balance). */
export interface ListColumn { head: string; figure?: boolean; cell: (r: DocHeader) => ReactNode }

/** A small button at the end of a row; a click on it does not open the row. */
export function QuickAction({ label, title, onClick, tone = 'plain', disabled }: { label: string; title?: string; onClick: () => void; tone?: 'plain' | 'danger'; disabled?: boolean }) {
  const look = tone === 'danger' ? 'bg-white text-red-700 ring-red-200 hover:bg-red-50' : 'bg-white text-slate-700 ring-slate-300 hover:bg-indigo-50 hover:ring-indigo-200';
  return <button type="button" title={title ?? label} disabled={disabled} onClick={(e) => (e.stopPropagation(), onClick())} className={`whitespace-nowrap rounded-md px-2 py-1 text-xs font-semibold ring-1 transition-colors disabled:opacity-40 ${look}`}>{label}</button>;
}

/** The less used actions of a row (Print, Job ticket, Edit, Cancel) behind one "⋯" button, so a row stays one line. */
export function RowMenu({ label, items }: { label: string; items: { label: string; onClick: () => void; danger?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (items.length === 0) return null;
  return (
    <div ref={box} className="relative" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className={`flex size-7 items-center justify-center rounded-md text-lg leading-none text-slate-600 ring-1 transition-colors hover:bg-indigo-50 hover:text-indigo-700 ${open ? 'bg-indigo-50 ring-indigo-200' : 'bg-white ring-slate-300'}`}>⋯</button>
      {open && (
        <div role="menu" className="absolute right-0 top-8 z-30 min-w-40 overflow-hidden rounded-lg bg-white py-1 text-left text-sm shadow-lg ring-1 ring-slate-200">
          {items.map((i) => (
            <button key={i.label} type="button" role="menuitem" onClick={() => { setOpen(false); i.onClick(); }}
              className={`block w-full px-3 py-2 text-left no-underline ${i.danger ? 'text-red-700 hover:bg-red-50' : 'text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'}`}>{i.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * `notice`: a line a screen that sent the user here wants shown (a quotation that could not open the Job Order form yet).
 * `pageSize`: numbered pages of this many rows (Newer / Older; 25 when not given). `showOlder`: "Show older" instead,
 * adding 25 rows at a time. `form` and `view` open over the
 * list what the address names (`opened`, from openedFrom). `noEdit`: no Edit on its rows (its view has none either).
 * `rowActions`: a screen's own quick actions for a row, before Print, Edit and Cancel (a job order's Make payment).
 * `formTitled`: the form shows no heading of its own in a dialog, so the dialog shows its title. `formSize`: "screen" for a
 * form that needs the whole width (a job order with its breakdown beside it).
 * `summary` and `summaryHead`: a module's own words for a row in place of its summary, under its own heading; `head`:
 * what a module shows above the list (the job orders' figures).
 * `amountHead`: the Amount column's own name (a request's Estimate), or null for none (a receiving report moves no money).
 * `source`, `columns`, `detail` and `searchHint`: a module's own rows, its columns after Amount, a line under a row's
 * summary (why a search found it) and what its search reads. `others`: other document types whose New form and documents
 * open over this list (a job order's payment, invoice and release), with what shows them. `flag`: the list's own on/off
 * filter beside the status buttons (the job orders' Unpaid balance), sent as `flag=1` to its `source`.
 */
export function DocList({ type, notice, pageSize, showOlder = false, form, view, opened, noEdit, rowActions, formTitled, formSize = 'full', source, columns = [], detail, searchHint, others, searchTools, summary, summaryHead = 'What', head, amountHead = 'Amount', flag }: {
  summary?: (r: DocHeader) => ReactNode; summaryHead?: string; head?: ReactNode; amountHead?: string | null;
  type: DocTypeInfo; notice?: string; pageSize?: number; showOlder?: boolean; form?: ListForm; view?: ListView; opened?: Opened; noEdit?: boolean; rowActions?: (r: DocHeader) => ReactNode; formTitled?: boolean; formSize?: 'full' | 'screen';
  source?: ListSource; columns?: ListColumn[]; detail?: (r: DocHeader) => ReactNode; searchHint?: string;
  flag?: { label: string; title: string };
  /** Beside the search box (the job orders' Scan QR): given a way to search for words at once. */
  searchTools?: (search: (q: string) => void) => ReactNode;
  others?: { types: readonly string[]; title: (typeKey: string) => string; render: (p: { typeKey: string; docId?: string; recorded: boolean; refresh: () => void }) => ReactNode };
}) {
  const [status, setStatus] = useState('');
  const [typed, setTyped] = useState({ q: '', from: '', to: '' });
  const [applied, setApplied] = useState(typed);
  const [flagOn, setFlagOn] = useState(false);
  const filters: DocListFilters = flag && flagOn ? { ...applied, flag: '1' } : applied;
  const setFilters = setApplied;
  const key = JSON.stringify([type.key, status, filters]);
  const [loaded, setLoaded] = useState<ListState>(() => waiting(key));
  const state = loaded.key === key ? loaded : waiting(key);
  const { rows, counts, more } = state;
  const asked = useRef(0);
  // Numbered pages: where each page starts (the server pages by "recorded before"); the first page starts at the top.
  const [starts, setStarts] = useState<(string | undefined)[]>([undefined]);
  const [pageNo, setPageNo] = useState(0);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [error, setError] = useState('');
  const [printError, setPrintError] = useState('');
  const [printVariants, setPrintVariants] = useState<PrintVariant[]>([]);
  const dirty = useRef(false); // something typed in the dialog's form and not saved
  const base = docPath(type.key);
  // Over the list only what it can show: a form needs `form`, a document needs `view`.
  const wanted = opened && (opened.kind === 'view' ? view : opened.kind === 'other' ? others?.types.includes(opened.typeKey) : form) ? opened : undefined;
  const [shown, leaving] = useExit(wanted);
  const pushed = useRef(''); // the dialog address this list opened itself, so closing it is Back
  const fail = (e: Error) => setError(e.message);
  const numbered = !showOlder;
  // Numbered pages follow the person's rows-per-page choice (20, 50 or 100), unless the screen fixed its own size.
  const chosen = useRowsPerPage();
  const size = pageSize ?? (numbered ? chosen : PAGE);

  const load = useCallback(
    async (before?: string, quiet = false) => {
      const n = ++asked.current;
      // "Show older" adds to the rows on screen; a numbered page replaces them. A quiet reload (a live change) keeps the
      // rows on screen until the new ones arrive.
      const adding = !numbered && !!before;
      if (!quiet) setLoaded((s) => ({ ...(adding && s.key === key ? s : waiting(key)), busy: true, error: '', before }));
      try {
        const page = await documentPage(type.key, filters, status, before, size, numbered, source);
        if (n === asked.current) setLoaded((s) => ({ ...page, key, rows: adding ? [...s.rows, ...page.rows] : page.rows, busy: false, error: '', before }));
      } catch (e) {
        if (n === asked.current) setLoaded((s) => ({ ...s, busy: false, error: (e as Error).message }));
      }
    },
    [key, size, numbered], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [draftRetry, setDraftRetry] = useState(0);
  const loadDrafts = () => setDraftRetry((n) => n + 1);
  useEffect(() => { setStarts([undefined]); setPageNo(0); void load(); return () => { asked.current++; }; }, [load]);
  // Someone recorded or changed something (here or on another computer): the page on show and the drafts again, quietly.
  // After "Show older" the list holds still rather than jump back to the newest rows.
  useLiveChange(() => {
    if (!numbered && state.before) return;
    void load(numbered ? starts[pageNo] : undefined, true);
    loadDrafts();
  });
  const over = !!(view && form);
  const otherTypes = others?.types.join(',') ?? '';
  // A link that opens over the list (pushed, not in place of a form that recorded) is closed again with Back.
  useEffect(() => (over ? addRewrite((to) => {
    const out = overList(base, to, otherTypes ? otherTypes.split(',') : []);
    if (out && !out.replace) pushed.current = out.to;
    return out;
  }) : undefined), [base, over, otherTypes]);
  useEffect(() => {
    let active = true;
    api.printableTypes().then((types) => { if (active) setPrintVariants(types.find((item) => item.key === type.key)?.variants ?? []); }, () => undefined);
    return () => { active = false; };
  }, [type.key]);
  useEffect(() => {
    let active = true;
    setDrafts([]); setError('');
    if (type.canCreate) void api.drafts(type.key).then((ds) => { if (active) setDrafts(ds); }, (e: Error) => { if (active) fail(e); });
    return () => { active = false; };
  }, [type.key, type.canCreate, draftRetry]);
  const clear = () => { setTyped({ q: '', from: '', to: '' }); setFilters({ q: '', from: '', to: '' }); setStatus(''); setFlagOn(false); };
  const filtered = !!(filters.q || filters.from || filters.to || status || filters.flag);
  const pending = JSON.stringify(typed) !== JSON.stringify(applied);

  const goTo = (n: number) => {
    const before = n > pageNo ? rows.at(-1)?.postedAt : starts[n];
    if (n > pageNo) setStarts((s) => [...s.slice(0, n), before]);
    setPageNo(n); void load(before); window.scrollTo(0, 0);
  };
  /** Opens something over the list; closing it later is Back. */
  const openOver = (o: Opened) => {
    const to = openedPath(base, o);
    pushed.current = to;
    navigate(to);
  };
  /**
   * Back to the bare list (×, Escape, Close): the list's own address in place of the dialog's, so closing never reopens
   * an earlier dialog; the browser's Back still steps back through what was opened.
   */
  const closeOver = () => {
    if (window.location.pathname !== base) return; // the user already went elsewhere
    pushed.current = '';
    navigate(base, { replace: true });
  };
  /** Before a form's dialog closes (×, Escape or its Close button): asks first when something typed is not saved. */
  const mayCloseForm = async () =>
    !dirty.current || askConfirm('What you typed is lost unless you save it as a draft first.', { title: 'Close this form?', yes: 'Close the form', no: 'Keep typing', danger: true });
  const formClosed = () => { dirty.current = false; loadDrafts(); closeOver(); };
  const closeForm = async () => { if (await mayCloseForm()) formClosed(); };
  const rowPath = (id: string) => (view ? openedPath(base, { kind: 'view', id, recorded: false, cancel: false }) : docPath(type.key, `/${id}`));
  /** Recorded from a form over the list: the list starts over at its first page (the new one is on top) and opens it in the form's place. */
  const showRecorded = (id: string) => {
    dirty.current = false; loadDrafts();
    setStarts([undefined]); setPageNo(0); void load();
    navigate(openedPath(base, { kind: 'view', id, recorded: true, cancel: false }), { replace: true });
  };
  const openNew = (draftId?: string) => (form ? (dirty.current = false, openOver({ kind: 'new', draftId })) : navigate(docPath(type.key, draftId ? `/new?draft=${draftId}` : '/new')));
  const print = (id: string, variant: PrintVariant) => void printDocument(type.key, id, variant).then((e) => setPrintError(e ?? ''));
  const canEdit = type.canCancel && type.canPost && !noEdit;
  /** A row's Edit or Cancel: over the list, or on the document's own page when this list has no dialogs. */
  const act = (o: Opened, page: string) => (over ? openOver(o) : navigate(docPath(type.key, page)));
  /** A row's quick actions, the same in the table and on a phone's card. */
  const actions = (r: DocHeader) => (
    <>
      {rowActions?.(r)}
      {printVariants.includes('document') && <QuickAction label="Print" title={`Print ${r.number}`} onClick={() => print(r.id, 'document')} />}
      {printVariants.includes('job_ticket') && <QuickAction label="Job ticket" title={`Print the job ticket of ${r.number}`} onClick={() => print(r.id, 'job_ticket')} />}
      {r.status === 'posted' && canEdit && <QuickAction label="Edit" title={`Edit ${r.number}`} onClick={() => act({ kind: 'edit', id: r.id }, `/${r.id}/edit`)} />}
      {r.status === 'posted' && type.canCancel && <QuickAction label="Cancel" title={`Cancel ${r.number}`} tone="danger" onClick={() => act({ kind: 'view', id: r.id, recorded: false, cancel: true }, `/${r.id}`)} />}
    </>
  );
  /** The table's actions: the screen's own ones in the row, the rest in the menu. */
  const tableActions = (r: DocHeader) => {
    const more = [
      ...(printVariants.includes('document') ? [{ label: 'Print', onClick: () => print(r.id, 'document') }] : []),
      ...(printVariants.includes('job_ticket') ? [{ label: 'Print job ticket', onClick: () => print(r.id, 'job_ticket') }] : []),
      ...(r.status === 'posted' && canEdit ? [{ label: 'Edit', onClick: () => act({ kind: 'edit', id: r.id }, `/${r.id}/edit`) }] : []),
      ...(r.status === 'posted' && type.canCancel ? [{ label: 'Cancel…', danger: true, onClick: () => act({ kind: 'view', id: r.id, recorded: false, cancel: true }, `/${r.id}`) }] : []),
    ];
    return <>{rowActions?.(r)}<RowMenu label={`More actions for ${r.number}`} items={more} /></>;
  };
  const total = counts?.[status === 'posted' || status === 'cancelled' ? status : 'all'];
  const first = numbered ? pageNo * size : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-[#010101]">{pluralLabelOf(type)}</h1>
        </div>
        {type.canCreate && <Button tone="primary" onClick={() => openNew()}>+ New {labelOf(type)}</Button>}
      </div>
      {notice && <Notice tone="info">{notice}</Notice>}
      {head}
      {error && <Notice>{error} <Button onClick={loadDrafts}>Retry drafts</Button></Notice>}
      {printError && <Notice>{printError}</Notice>}
      {drafts.length > 0 && (
        <Panel title="Your drafts (not recorded yet)">
          {drafts.map((d) => (
            <p key={d.id} className="flex gap-4 text-sm">
              <span className="flex-1">Draft saved {manilaTime(d.updatedAt)}</span>
              {form ? <button type="button" className="text-indigo-700 hover:underline" onClick={() => openNew(d.id)}>Open</button>
                : <Link to={docPath(type.key, `/new?draft=${d.id}`)} className="text-indigo-700 hover:underline">Open</Link>}
              <button type="button" className="text-slate-500 hover:underline" onClick={() => api.discardDraft(d.id).then(loadDrafts, fail)}>Discard</button>
            </p>
          ))}
        </Panel>
      )}
      {/* The status buttons on the left; the search, its dates and the Search button on the right, in half the page. */}
      <div className="flex flex-col-reverse gap-3 rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-200/70 xl:flex-row xl:items-end xl:justify-between">
        <div className="flex flex-wrap items-center gap-2">
        <div className="flex w-fit flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
          {FILTERS.map(([v, label]) => (
            <button key={v} type="button" aria-pressed={status === v} onClick={() => setStatus(v)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${status === v ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200' : 'text-slate-600 hover:text-slate-900'}`}>
              {label}{counts && <>{' '}<span className="sr-only">(</span><span className={`rounded-full px-1.5 text-xs tabular-nums ${status === v ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-200/70 text-slate-600'}`}>{counts[v || 'all']}</span><span className="sr-only">)</span></>}
            </button>
          ))}
        </div>
        {flag && (
          <button type="button" aria-pressed={flagOn} title={flag.title} onClick={() => setFlagOn(!flagOn)}
            className={`rounded-lg px-3 py-2 text-sm font-medium ring-1 transition-colors ${flagOn ? 'bg-amber-50 text-amber-800 ring-amber-300' : 'bg-white text-slate-600 ring-slate-200 hover:text-slate-900'}`}>
            {flag.label}
          </button>
        )}
        </div>
        {/* The search, its dates and the button on one line (they wrap on a phone). */}
        <form className="w-full space-y-1 xl:w-2/3" onSubmit={(e) => { e.preventDefault(); const next = { ...typed, q: typed.q.trim() }; setTyped(next); if (JSON.stringify(next) === JSON.stringify(applied)) void load(); else setFilters(next); }}>
          <div className="flex flex-wrap items-end gap-2 sm:flex-nowrap">
            <div className="basis-full sm:min-w-40 sm:flex-1 sm:basis-auto"><Field label="Search records"><input type="search" maxLength={100} className={inputClass} placeholder={searchHint ?? "Number, customer, supplier or words in the summary"} value={typed.q} onChange={(e) => setTyped({ ...typed, q: e.target.value })} /></Field></div>
            <div className="flex-1 sm:w-36 sm:flex-none sm:shrink-0"><Field label="From date"><input type="date" className={inputClass} value={typed.from} onChange={(e) => setTyped({ ...typed, from: e.target.value })} /></Field></div>
            <div className="flex-1 sm:w-36 sm:flex-none sm:shrink-0"><Field label="To date"><input type="date" className={inputClass} value={typed.to} min={typed.from || undefined} onChange={(e) => setTyped({ ...typed, to: e.target.value })} /></Field></div>
            <Button type="submit" tone="primary" className="shrink-0">Search</Button>
            {searchTools?.((q) => { const next = { ...typed, q }; setTyped(next); setFilters(next); })}
            {(filtered || typed.q || typed.from || typed.to) && <Button className="whitespace-nowrap" onClick={clear}>Clear filters</Button>}
          </div>
          {pending && <p className="text-sm text-slate-500">Filters not applied yet. Press Search.</p>}
        </form>
      </div>
      <ListMessage state={state} filtered={filtered} canCreate={type.canCreate} onRetry={() => void load(state.before)} onClear={clear} onNew={() => openNew()} />
      {counts && <p className="text-xs text-slate-500">Showing {rows.length === 0 ? '0' : `${first + 1} to ${first + rows.length}`} of {total} matching records, newest first.</p>}
      {/* On a phone each record is a card (number, status, date, what, amount and its quick actions); a table from a tablet up. */}
      {rows.length > 0 && (
      <ul className="space-y-3 md:hidden" aria-label={pluralLabelOf(type)}>
        {rows.map((r) => (
          <li key={r.id} onClick={() => navigate(rowPath(r.id))} className={`cursor-pointer space-y-2 rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200/70 active:bg-indigo-50 ${r.status === 'cancelled' ? 'text-slate-400' : ''}`}>
            <div className="flex items-center gap-2">
              <Link to={rowPath(r.id)} onClick={(e) => e.stopPropagation()} className={`font-semibold text-indigo-700 ${r.status === 'cancelled' ? 'line-through' : ''}`}>{r.number}</Link>
              <StatusChip status={r.status} />
              <span className="ml-auto text-sm text-slate-500">{showDate(r.businessDate)}</span>
            </div>
            {summary ? summary(r) : <p className={`line-clamp-3 text-sm ${r.status === 'cancelled' ? 'line-through' : 'text-slate-700'}`}>{r.summary}</p>}
            {detail?.(r)}
            <p className="flex flex-wrap gap-x-4 text-sm">
              {amountHead !== null && <span>{amountHead} <b className="tabular-nums">{peso(r.totalCents)}</b></span>}
              {columns.map((c) => <span key={c.head}>{c.head} <span className="tabular-nums">{c.cell(r)}</span></span>)}
            </p>
            <div className="flex flex-wrap gap-1.5">{actions(r)}</div>
          </li>
        ))}
      </ul>
      )}
      {rows.length > 0 && (
      <div className="hidden overflow-x-auto rounded-xl bg-white p-2 shadow-sm ring-1 ring-slate-200/70 md:block">
        <table className="w-full text-sm [&_td]:px-4 [&_td]:py-3 [&_th]:px-4 [&_th]:py-3">
          <thead className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-muted">
            <tr><th>Number</th><th>Date</th><th>{summaryHead}</th>{amountHead !== null && <th className="text-right">{amountHead}</th>}{columns.map((c) => <th key={c.head} className={c.figure ? 'text-right' : ''}>{c.head}</th>)}<th>Status</th><th className="text-right">Actions</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} onClick={() => navigate(rowPath(r.id))} className={`cursor-pointer border-t border-slate-100 hover:bg-indigo-50 ${r.status === 'cancelled' ? 'text-slate-400 line-through' : ''}`}>
                <td className="whitespace-nowrap font-semibold"><Link to={rowPath(r.id)} onClick={(e) => e.stopPropagation()} className="text-indigo-700 no-underline hover:underline">{r.number}</Link></td>
                <td className="whitespace-nowrap">{showDate(r.businessDate)}</td>
                <td className="min-w-48 max-w-sm">{summary ? summary(r) : <span className="line-clamp-2 text-slate-700" title={r.summary}>{r.summary}</span>}{detail?.(r)}</td>
                {amountHead !== null && <td className="text-right tabular-nums">{peso(r.totalCents)}</td>}
                {columns.map((c) => <td key={c.head} className={c.figure ? 'whitespace-nowrap text-right tabular-nums' : ''}>{c.cell(r)}</td>)}
                <td><StatusChip status={r.status} /></td>
                <td><div className="flex items-center justify-end gap-1">{tableActions(r)}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
      {!numbered && more && <Button disabled={state.busy} onClick={() => void load(rows.at(-1)?.postedAt)}>Show older</Button>}
      {numbered && (pageNo > 0 || more) && (
        <PageBar first={first + 1} last={first + rows.length} total={total} page={pageNo + 1} pages={total ? Math.ceil(total / size) : null}
          hasPrevious={pageNo > 0} hasNext={more} busy={state.busy} onPrevious={() => goTo(pageNo - 1)} onNext={() => goTo(pageNo + 1)}
          {...(pageSize ? {} : { onRows: (r: number) => choosePageRows(r) })} />
      )}
      {view && shown?.kind === 'view' && (
        <Dialog key={`view-${shown.id}-${shown.cancel}`} title={labelOf(type)} size="full" hideTitle leaving={leaving} onClose={closeOver}>
          {view({ id: shown.id, recorded: shown.recorded, cancel: shown.cancel, refresh: () => void load(starts[pageNo]) })}
        </Dialog>
      )}
      {others && shown?.kind === 'other' && (
        <Dialog key={`other-${shown.typeKey}-${shown.docId ?? 'new'}`} title={others.title(shown.typeKey)} size="full" hideTitle leaving={leaving}
          onClose={() => { closeOver(); void load(starts[pageNo]); }}>
          {others.render({ typeKey: shown.typeKey, docId: shown.docId, recorded: shown.recorded, refresh: () => void load(starts[pageNo]) })}
        </Dialog>
      )}
      {form && shown && shown.kind !== 'view' && shown.kind !== 'other' && (
        <Dialog key={shown.kind === 'edit' ? `edit-${shown.id}` : `new-${shown.draftId ?? ''}`} title={shown.kind === 'edit' ? `Edit ${labelOf(type)}` : `New ${labelOf(type)}`}
          size={formSize} hideTitle={!formTitled} leaving={leaving} beforeClose={mayCloseForm} onClose={formClosed}>
          {form({ mode: shown.kind === 'edit' ? { kind: 'edit', id: shown.id } : { kind: 'new', draftId: shown.draftId }, setDirty: (d) => { dirty.current = d; }, close: () => void closeForm(), show: showRecorded })}
        </Dialog>
      )}
    </div>
  );
}
