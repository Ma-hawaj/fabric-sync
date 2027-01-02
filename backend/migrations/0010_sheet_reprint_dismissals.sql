-- Staff deciding that an order changed after its sheet was printed needs no new
-- sheet. Kept beside the print it applies to, not as a print: nothing came out
-- of the printer. It covers only the version it was given for, so a later change
-- asks for a new sheet again, and printing clears it.
ALTER TABLE order_sheet_prints
    ADD COLUMN dismissed_version TEXT,
    ADD COLUMN dismissed_at TIMESTAMPTZ,
    ADD COLUMN dismissed_by TEXT,
    ADD CONSTRAINT order_sheet_prints_dismissal_check CHECK (
        num_nonnulls(dismissed_version, dismissed_at, dismissed_by) IN (0, 3)
    );
