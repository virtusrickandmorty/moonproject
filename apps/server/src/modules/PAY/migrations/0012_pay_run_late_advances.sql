-- Cash advances picked on a payroll run although given after its period ended (the owner's request, Dec 2026). A run
-- is dated its period's last day (PAY-1), so an advance given after that day was left for the next payroll. Picked, it
-- is deducted on this one by its plan, and the run is dated on or after the advance (the same month), so the cash
-- advances (1210) of the employee never go below nothing on any day. Insert-only, like the run.
CREATE TABLE pay_run_late_advances (
  document_id TEXT NOT NULL REFERENCES documents(id),
  advance_id  TEXT NOT NULL REFERENCES documents(id),
  PRIMARY KEY (document_id, advance_id)
) STRICT;
CREATE TRIGGER pay_run_late_advances_no_update BEFORE UPDATE ON pay_run_late_advances
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: recorded payroll runs are cancelled, never edited'); END;
CREATE TRIGGER pay_run_late_advances_no_delete BEFORE DELETE ON pay_run_late_advances
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: recorded payroll runs are cancelled, never edited'); END;
