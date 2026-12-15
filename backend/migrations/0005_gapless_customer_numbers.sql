-- Customer numbers (C-6216) were an identity column. A sequence hands out a
-- value the moment it is asked and never takes it back, so every insert that
-- failed afterwards skipped a number: an invoice for a new customer refused
-- later in its transaction (stock, gift cards, payments), a duplicate
-- name + phone (409), a measurement that failed to save with a new customer,
-- and up to 32 values on a server crash. Allocate from a counter row instead,
-- as invoice numbers do: the counter is updated inside the inserting
-- transaction, so a rollback returns the number.
--
-- The cost is that concurrent customer creations serialise on the counter row
-- until they commit, exactly as concurrent invoices already do.

CREATE TABLE customer_number_counter (
    -- One row; the constant key keeps a second from being added.
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    last_number BIGINT NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);

-- Carry on from the highest number in use, or from wherever the sequence had
-- already reached, so no number handed out before this migration is reused.
INSERT INTO customer_number_counter (last_number)
SELECT GREATEST(
    COALESCE((SELECT MAX(customer_number) FROM customers), 0),
    COALESCE(pg_sequence_last_value(
        pg_get_serial_sequence('customers', 'customer_number')::regclass
    ), 0)
);

ALTER TABLE customers ALTER COLUMN customer_number DROP IDENTITY;
ALTER TABLE customers ALTER COLUMN customer_number SET NOT NULL;

-- An explicit number (imports keep a customer's legacy Measurement No) is
-- kept, and the counter moves up to it so the app carries on from there.
CREATE FUNCTION assign_customer_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.customer_number IS NULL THEN
        UPDATE customer_number_counter SET last_number = last_number + 1
        RETURNING last_number INTO NEW.customer_number;
    ELSE
        UPDATE customer_number_counter
        SET last_number = GREATEST(last_number, NEW.customer_number);
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER customers_assign_number BEFORE INSERT ON customers
    FOR EACH ROW EXECUTE FUNCTION assign_customer_number();

-- The number is the customer's permanent identity: printed on measurement IDs
-- (C-6216-001) and quoted by staff.
CREATE FUNCTION preserve_customer_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.customer_number IS DISTINCT FROM OLD.customer_number THEN
        RAISE EXCEPTION 'customer numbers cannot be changed'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER customers_preserve_number BEFORE UPDATE OF customer_number ON customers
    FOR EACH ROW EXECUTE FUNCTION preserve_customer_number();
