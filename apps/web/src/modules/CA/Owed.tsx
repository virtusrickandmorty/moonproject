/**
 * Cash advances owed (PLAN E11: the CA ledger per employee is GL 1210): who owes, and one employee's cash advance view
 * with the open advances, the deduction per payroll, and "Pay back" and "Write off".
 * Broken down (the owner's request, Dec 2026: "we cannot understand what is in there and how it happened"): the list
 * shows what each was given and what came back; the employee's view adds it up (given − payroll − paid back − written
 * off = owes now), dates each open advance, and lists every change as a passbook, payroll deductions before December
 * included, with what was owed after each.
 */
import { useEffect, useState } from 'react';
import { api, type CaOwing, type CaStatementLine, type CaStatus, type DocTypeInfo, type Me } from '../../api.ts';
import { Loading, Notice, Panel, peso } from '../../components/ui.tsx';
import { Link } from '../../router.tsx';
import { docPath } from '../../shell/menu.ts';
import { Crumb } from '../../shell/crumbs.tsx';
import { useLiveReload } from '../../live.ts';
import { Paged } from '../../components/RowPages.tsx';

const link = 'rounded-md bg-white px-3 py-2 text-sm font-medium ring-1 ring-slate-300 hover:bg-slate-100';
/** Where each kind of record opens. */
const DOC = { advance: 'ca.advance', opening: 'ca.opening', payroll: 'pay.run', repayment: 'ca.repayment', writeoff: 'ca.writeoff', other: '' } as const;
const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** What a statement line was, in words. */
export function statementText(l: CaStatementLine): string {
  const more = (...v: (string | undefined | false)[]) => v.filter(Boolean).join(' · ');
  switch (l.kind) {
    case 'advance': return more('Cash advance given', l.installmentCents ? `${peso(l.installmentCents)} to be deducted each payroll` : 'no payroll deduction set', l.note);
    case 'opening': return more('Owed before the system was used (opening balance)', l.note);
    case 'payroll': return more(`Deducted from the payroll${l.periodStart && l.periodEnd ? ` for ${shortDate(l.periodStart)} to ${shortDate(l.periodEnd)}` : ''}`, l.advances && `paid ${l.advances}`);
    case 'repayment': return more('Paid back', l.advances && `for ${l.advances}`, l.note);
    case 'writeoff': return more('Written off (will not be collected)', l.note);
    case 'other': return l.note ?? 'Other change';
  }
}

/** Every advance given, newest first, with what is still open of it (0: paid off). */
export const everyAdvance = (s: Pick<CaStatus, 'statement' | 'open'>) => s.statement.filter((l) => l.kind === 'advance').reverse()
  .map((l) => ({ ...l, openCents: s.open.find((o) => o.documentId === l.documentId)?.openCents ?? 0 }));

/** Given − payroll − paid back − written off = owes now, with how many of each. */
export function addUp(lines: CaStatementLine[]) {
  const sum = (kinds: CaStatementLine['kind'][], f: (l: CaStatementLine) => number) => {
    const of = lines.filter((l) => kinds.includes(l.kind));
    return { cents: of.reduce((s, l) => s + f(l), 0), count: of.length };
  };
  return {
    given: sum(['advance'], (l) => l.givenCents - l.paidCents), opening: sum(['opening'], (l) => l.givenCents - l.paidCents),
    payroll: sum(['payroll'], (l) => l.paidCents - l.givenCents), repaid: sum(['repayment'], (l) => l.paidCents - l.givenCents),
    writtenOff: sum(['writeoff'], (l) => l.paidCents - l.givenCents), other: sum(['other'], (l) => l.givenCents - l.paidCents),
    owes: lines.at(-1)?.balanceAfterCents ?? 0,
  };
}

export function CaOwed() {
  const [rows, setRows] = useState<CaOwing[] | null>(null);
  const [error, setError] = useState('');
  const [paid, setPaid] = useState<CaOwing[] | null>(null);
  useEffect(() => { void api.caOwing().then(setRows, (e: Error) => setError(e.message)); void api.caPaidOff().then(setPaid, () => setPaid([])); }, []);
  useLiveReload(() => Promise.all([api.caOwing().then(setRows), api.caPaidOff().then(setPaid)]));
  if (error) return <Notice>{error}</Notice>;
  if (!rows) return <Loading />;
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">Cash advances owed</h1>
      {rows.length === 0 ? <p className="text-slate-500">Nobody owes on cash advances.</p> : (<>
        <p className="text-sm text-slate-600">What each one was given, what came back (taken from the payroll, paid back or written off), and what is left. Open a name to see every advance and deduction with its date.</p>
        <Paged rows={rows}>{(page) => (<div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="text-left text-slate-500"><tr><th>Employee</th><th className="text-right">Given</th><th className="text-right">Came back</th><th className="text-right">Owes now</th><th className="pl-3">Last change</th></tr></thead>
          <tbody>
            {page.map((r) => (
              <tr key={r.employeeId} className="border-t border-slate-100">
                <td className="py-1"><Link to={`/ca/employees/${r.employeeId}`} className="underline">{r.name}</Link></td>
                <td className="text-right tabular-nums">{peso(r.givenCents)}</td>
                <td className="text-right tabular-nums">{peso(r.paidCents)}</td>
                <td className="text-right font-semibold tabular-nums">{peso(r.owedCents)}</td>
                <td className="whitespace-nowrap pl-3 text-slate-600">{r.lastDate ? shortDate(r.lastDate) : ''}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="border-t-2 border-slate-200 font-semibold"><td className="py-1">All</td>
            <td className="text-right tabular-nums">{peso(rows.reduce((s, r) => s + r.givenCents, 0))}</td><td className="text-right tabular-nums">{peso(rows.reduce((s, r) => s + r.paidCents, 0))}</td>
            <td className="text-right tabular-nums">{peso(rows.reduce((s, r) => s + r.owedCents, 0))}</td><td /></tr></tfoot>
        </table></div>)}</Paged>
      </>)}
      {/* Paid off: their history stays (the owner's request, Dec 2026: the names left the list once paid). */}
      <h2 className="pt-2 text-lg font-semibold">Paid off</h2>
      {!paid ? <Loading /> : paid.length === 0 ? <p className="text-sm text-slate-500">Nobody has paid off all their cash advances yet.</p> : (<>
        <p className="text-sm text-slate-600">They owe nothing now. Open a name to see their advances and how each was paid.</p>
        <Paged rows={paid}>{(page) => (<div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="text-left text-slate-500"><tr><th>Employee</th><th className="text-right">Given</th><th className="text-right">Came back</th><th className="pl-3">Paid off on</th></tr></thead>
          <tbody>
            {page.map((r) => (
              <tr key={r.employeeId} className="border-t border-slate-100">
                <td className="py-1"><Link to={`/ca/employees/${r.employeeId}`} className="underline">{r.name}</Link></td>
                <td className="text-right tabular-nums">{peso(r.givenCents)}</td>
                <td className="text-right tabular-nums">{peso(r.paidCents)}</td>
                <td className="whitespace-nowrap pl-3 text-slate-600">{r.lastDate ? shortDate(r.lastDate) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table></div>)}</Paged>
      </>)}
    </div>
  );
}

export function CaEmployeePage({ me, docTypes, params }: { me: Me; docTypes: DocTypeInfo[]; params?: Record<string, string> }) {
  const id = params?.id ?? '';
  const [s, setS] = useState<CaStatus | null>(null);
  const [error, setError] = useState('');
  useEffect(() => void api.caStatus(id).then(setS, (e: Error) => setError(e.message)), [id]);
  useLiveReload(() => api.caStatus(id).then(setS));
  if (error) return <Notice>{error}</Notice>;
  if (!s) return <Loading />;
  const may = (key: string) => docTypes.some((d) => d.key === key && d.canPost);
  const sum = addUp(s.statement);
  const advances = everyAdvance(s);
  const parts: [string, string, number, boolean][] = ([
    [`Cash advances given`, `${sum.given.count} ${sum.given.count === 1 ? 'advance' : 'advances'}`, sum.given.cents, false],
    ...(sum.opening.count ? [['Owed before the system (opening balance)', '', sum.opening.cents, false] as [string, string, number, boolean]] : []),
    [`Deducted from the payroll`, `${sum.payroll.count} ${sum.payroll.count === 1 ? 'payroll' : 'payrolls'}`, -sum.payroll.cents, true],
    [`Paid back`, `${sum.repaid.count} ${sum.repaid.count === 1 ? 'time' : 'times'}`, -sum.repaid.cents, true],
    ...(sum.writtenOff.count ? [['Written off', `${sum.writtenOff.count}`, -sum.writtenOff.cents, true] as [string, string, number, boolean]] : []),
    ...(sum.other.count ? [['Other changes', `${sum.other.count}`, sum.other.cents, false] as [string, string, number, boolean]] : []),
  ]);
  return (
    <div className="max-w-3xl space-y-4">
      <Crumb label={s.name} /><h1 className="text-2xl font-semibold">Cash advances of {s.name}{s.active ? '' : ' (separated)'}</h1>
      <p>Owes <b className="tabular-nums">{peso(s.outstandingCents)}</b> now{s.installmentCents ? `; ${peso(s.installmentCents)} is deducted each payroll` : ''}.</p>
      <div className="flex flex-wrap gap-2">
        {s.outstandingCents > 0 && may('ca.repayment') && <Link to={docPath('ca.repayment', `/new?employee=${id}`)} className={link}>Pay back</Link>}
        {s.outstandingCents > 0 && may('ca.writeoff') && <Link to={docPath('ca.writeoff', `/new?employee=${id}`)} className={link}>Write off</Link>}
        {s.active && may('ca.advance') && <Link to={docPath('ca.advance', '/new')} className={link}>Give an advance</Link>}
        {me.permissions.includes('emp.view') && <Link to={`/emp/employees/${id}`} className="self-center underline">Employee record</Link>}
      </div>
      <Panel title="How it adds up">
        <table className="w-full max-w-lg text-sm">
          <tbody>
            {parts.map(([label, count, cents, minus]) => (
              <tr key={label} className="border-t border-slate-100 first:border-0">
                <td className="py-1">{label}{count && <span className="text-slate-500"> ({count})</span>}</td>
                <td className="text-right tabular-nums">{minus ? `− ${peso(-cents)}` : peso(cents)}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-slate-300 font-semibold"><td className="py-1">Owes now</td><td className="text-right tabular-nums">{peso(sum.owes)}</td></tr>
          </tbody>
        </table>
        <p className="mt-2 text-xs text-slate-500">Each line is listed with its date in the statement below. Cancelled records are left out: a cancelled one is undone and counts for nothing.</p>
      </Panel>
      {/* Every advance, the paid-off ones too (the owner's request, Dec 2026: a history even after repaid), newest first. */}
      <Panel title="Every advance">
        {advances.length === 0 ? <p className="text-sm text-slate-500">None.</p> : (<>
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead className="text-left text-slate-500"><tr><th>Advance</th><th>Given on</th><th className="text-right">Amount</th><th className="text-right">Paid so far</th><th className="text-right">Still open</th><th className="text-right">Each payroll</th></tr></thead>
            <tbody>
              {advances.map((a) => (
                <tr key={a.documentId ?? a.number} className="border-t border-slate-100">
                  <td className="py-1">{a.documentId ? <Link to={docPath('ca.advance', `/${a.documentId}`)} className="underline">{a.number}</Link> : a.number}</td>
                  <td className="whitespace-nowrap">{shortDate(a.businessDate)}</td>
                  <td className="text-right tabular-nums">{peso(a.givenCents)}</td><td className="text-right tabular-nums">{peso(a.givenCents - a.openCents)}</td>
                  <td className="text-right tabular-nums">{a.openCents > 0 ? <b>{peso(a.openCents)}</b> : <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 ring-1 ring-emerald-200">Paid off</span>}</td>
                  <td className="text-right tabular-nums">{a.installmentCents !== undefined ? peso(a.installmentCents) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <p className="mt-2 text-xs text-slate-500">Each payroll deducts the "each payroll" amounts of the advances still open added up{s.installmentCents ? ` (${peso(s.installmentCents)})` : ''}, never more than what is owed. The oldest advance is paid first.</p>
        </>)}
      </Panel>
      <Panel title="Statement: every change, oldest first">
        {s.statement.length === 0 ? <p className="text-sm text-slate-500">Nothing recorded yet.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead className="text-left text-slate-500"><tr><th>Date</th><th>Record</th><th>What happened</th><th className="text-right">Given</th><th className="text-right">Taken back</th><th className="text-right">Owes after</th></tr></thead>
            <tbody>
              {s.statement.map((x, i) => (
                <tr key={`${x.number}${i}`} className="border-t border-slate-100 align-top">
                  <td className="whitespace-nowrap py-1 pr-2">{shortDate(x.businessDate)}</td>
                  <td className="whitespace-nowrap pr-2">{x.documentId && DOC[x.kind] ? <Link to={docPath(DOC[x.kind], `/${x.documentId}`)} className="underline">{x.number}</Link> : x.number}</td>
                  <td className="pr-2">{statementText(x)}</td>
                  <td className="text-right tabular-nums">{x.givenCents ? peso(x.givenCents) : ''}</td>
                  <td className="text-right tabular-nums">{x.paidCents ? `− ${peso(x.paidCents)}` : ''}</td>
                  <td className="text-right font-medium tabular-nums">{peso(x.balanceAfterCents)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Panel>
    </div>
  );
}
