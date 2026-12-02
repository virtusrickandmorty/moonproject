-- Which cash advances a payroll's deduction pays (the owner's request, Dec 2026: the breakdown says which CA, given on
-- which day): each open advance by its instalment, the oldest first when the pay allows less. A copy as it stood when the
-- run was recorded, like pay_run_charges; what it paid of each advance is CA's ca_payroll_applied. Insert-only, like the run.
CREATE TABLE pay_run_ca_advances (
  run_employee_id   TEXT NOT NULL REFERENCES pay_run_employees(id),
  advance_id        TEXT NOT NULL REFERENCES documents(id),
  advance_number    TEXT NOT NULL,
  given_on          TEXT NOT NULL,
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  installment_cents INTEGER NOT NULL CHECK (installment_cents >= 0),
  deducted_cents    INTEGER NOT NULL CHECK (deducted_cents >= 0),
  left_after_cents  INTEGER NOT NULL CHECK (left_after_cents >= 0),
  PRIMARY KEY (run_employee_id, advance_id)
) STRICT;
CREATE TRIGGER pay_run_ca_advances_no_update BEFORE UPDATE ON pay_run_ca_advances
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: recorded payroll runs are cancelled, never edited'); END;
CREATE TRIGGER pay_run_ca_advances_no_delete BEFORE DELETE ON pay_run_ca_advances
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: recorded payroll runs are cancelled, never edited'); END;
