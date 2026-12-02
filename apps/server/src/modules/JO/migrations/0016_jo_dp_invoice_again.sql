-- Record a cancelled downpayment invoice again (the owner's request, Dec 2026: a downpayment invoice was typed in with a
-- wrong amount and cancelled, while its paper invoice still stands). The new record keeps the booklet number and the job
-- order, names the cancelled one in again_of, and takes the amount on the paper. The booklet number stays unique per
-- chain: the first record has no again_of, each later one names the record it restores (like jo_invoice_records, 0013).
ALTER TABLE jo_dp_invoices ADD COLUMN again_of TEXT REFERENCES documents(id);
DROP INDEX jo_dp_invoices_number;
CREATE UNIQUE INDEX jo_dp_invoices_number ON jo_dp_invoices(CAST(invoice_number AS INTEGER), COALESCE(again_of, ''));
CREATE UNIQUE INDEX jo_dp_invoices_again ON jo_dp_invoices(again_of) WHERE again_of IS NOT NULL;
