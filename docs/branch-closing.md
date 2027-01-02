# Branch closing

`/branch-closing` is where a branch records its opening cash and expenses, counts
its takings at the end of the day, and locks the day. Sales staff do all of that;
correcting an opening, voiding an expense, reopening a day and changing the
setting below need a manager.

## Whose money it is

Every payment and refund stores the branch that handled it
(`invoice_payments.branch_id`, `invoice_refunds.branch_id`), separately from the
branch that issued the invoice. A customer who bought in Riffa and pays the rest
in Manama is in Manama's drawer. Payment and refund dialogs have a **Taken at**
(or **Refunded at**) picker that starts at the user's default location; left
blank, the server uses the invoice's own branch. Any later writer that names no
branch gets the same default from a database trigger.

Sales, VAT and credits are reported at the invoice's issuing branch.

Migration `0008` gives earlier payments and refunds their invoice's branch, which
is the best guess available. Money on an invoice with no branch at all stays
unassigned and appears in no branch's report; a manager can set it with
**Correct payment**.

## The day

A day runs midnight to midnight in `TIMEZONE`. Any day up to today can be
written until it is closed, so a forgotten day is closed late, with a note.
From a branch's first opening on, earlier days with an opening, expense, sale or
money movement but no closing are listed on the page.

1. **Opening cash.** If the day before it was closed, the page shows what that
   closing left in the drawer, and a different opening needs a note. A manager's
   correction adds a new row; the original is kept.
2. **Expenses.** Cash, Benefit or card. Voiding keeps the row and its reason.
3. **Close.** Expected cash is opening + net cash taken − cash expenses + cash
   added − cash taken out. Benefit and card compare with their net takings;
   expenses paid that way don't change them. Coupons are reported, not counted.
   A difference, cash added, or a late closing needs a note.

Closing stores the count, the comparison and every figure behind them. The
request carries the report's `fingerprint`, and is refused (409) if anything was
recorded since the page loaded.

Once today is closed, that branch refuses new invoices, payments, collections
with a payment, and refunds (409). A manager can **reopen** the day with a
reason: the earlier closing stays on the report and the day is counted again.

## Changes after closing

A manager can still correct or remove an old payment, and an invoice can still
be edited. The closed report never changes. It lists each later change under
**Changed after closing** and, when they change what the count should have been,
compares the saved count with the corrected records.

## Requiring opening cash

`branch.require_opening` is off by default. When a manager turns it on for a
branch, that branch can't take sales, payments or refunds until the day's
opening cash is saved.

## In the code

- `backend/src/features/branch_closing/`: `guard.rs` is what sales and money
  writes call (`ensure_open`, `money_branch`); `reconciliation.rs` holds the
  arithmetic.
- Money writes take a shared advisory lock per branch and closing takes it
  exclusively, so a payment in flight is either in the closing or refused.
  A new code path that takes or returns money must call `money_branch`.
- Sums are done in whole fils. `compareCounts` in
  `frontend/src/features/branch-closing/lib/branch-day.ts` mirrors `compare` in
  `reconciliation.rs`; change them together.
- The CSV and the printout are written from the same tables in
  `lib/export-branch-day.ts`.
