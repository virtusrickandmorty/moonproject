-- What a payroll's cash-advance deduction paid of each advance (the owner's request, Dec 2026: the payroll repays the
-- advances it deducts, each by its own instalment, a ticked late one included). Written by the payroll run when it is
-- recorded (PAY); it counts while the run stands, as a repayment applied to the advance does. Payroll runs recorded
-- before this paid the balance only, the oldest advance first. Insert-only.
CREATE TABLE ca_payroll_applied (
  document_id  TEXT NOT NULL REFERENCES documents(id),
  employee_id  TEXT NOT NULL,
  advance_id   TEXT NOT NULL REFERENCES documents(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  PRIMARY KEY (document_id, advance_id)
) STRICT;
CREATE INDEX ca_payroll_applied_advance ON ca_payroll_applied(advance_id);
CREATE INDEX ca_payroll_applied_employee ON ca_payroll_applied(employee_id);
CREATE TRIGGER ca_payroll_applied_no_update BEFORE UPDATE ON ca_payroll_applied
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: recorded payroll runs are cancelled, never edited'); END;
CREATE TRIGGER ca_payroll_applied_no_delete BEFORE DELETE ON ca_payroll_applied
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: recorded payroll runs are cancelled, never edited'); END;
