-- Armhole is sometimes recorded as two numbers ("22-33"). The first stays in
-- `armhole`; the optional second number lives beside it, so both keep the same
-- numeric precision as every other measurement and nothing existing changes.
ALTER TABLE measurements ADD COLUMN armhole_second NUMERIC(7, 3);
