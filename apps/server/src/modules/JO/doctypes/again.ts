/**
 * Recording an invoice again (a release invoice or a downpayment invoice, cancelled because it was typed in wrong while
 * the paper invoice still stands) is for the accountant only, with a reason and their password typed again (the owner's
 * request, Dec 2026). The reason is checked by each doc type.
 */
import type { Issue } from '@moonproject/shared';
import type { DocContext } from '../../../engine/documents/registry.ts';

export function againGuard(ctx: Pick<DocContext, 'roles' | 'steppedUp'>): Issue[] {
  if (!ctx.roles?.has('accountant')) return [{ field: 'againOf', code: 'AGAIN_ACCOUNTANT', level: 'error', message: 'Only the accountant can record an invoice again.' }];
  if (!ctx.steppedUp) return [{ field: 'againOf', code: 'AGAIN_PASSWORD', level: 'error', message: 'Enter your password again to record an invoice again.' }];
  return [];
}
