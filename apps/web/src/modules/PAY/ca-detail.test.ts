/** The cash advances behind a payroll's deduction, in words (the owner's request, Dec 2026). Made-up numbers. */
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { caAdvanceText } from './run.ts';
import { CaAdvances } from './entry.tsx';

const a = { advanceId: 'a1', number: 'CA-000012', givenOn: '2026-11-20', amountCents: 200_000, installmentCents: 50_000, deductedCents: 50_000, leftAfterCents: 150_000 };

it('names the advance, the day it was given, its plan, this payroll and what is left', () => {
  expect(caAdvanceText(a)).toBe('CA-000012, given November 20, 2026 (₱2,000.00, ₱500.00 a payroll): ₱500.00 now, ₱1,500.00 left');
  expect(caAdvanceText({ ...a, deductedCents: 0, leftAfterCents: 200_000 })).toBe('CA-000012, given November 20, 2026 (₱2,000.00, ₱500.00 a payroll): nothing this payroll (the pay allows no more), ₱2,000.00 left');
  expect(renderToStaticMarkup(createElement(CaAdvances, { list: [a] }))).toContain('aria-label="Cash advances deducted"');
  expect(renderToStaticMarkup(createElement(CaAdvances, { list: [] }))).toBe('');
});
