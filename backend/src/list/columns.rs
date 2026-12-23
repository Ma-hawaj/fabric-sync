use crate::error::AppError;

/// How a column's values are compared. This — not the client-supplied
/// `variant` — decides which operators are legal and how a filter's text is
/// parsed into a bind parameter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ColumnKind {
    Text,
    Number,
    Date,
    Bool,
    Uuid,
    /// A Postgres `text[]`, filtered with array overlap rather than equality.
    TextArray,
    /// The toolbar's "search everything" box: one typed query matched against
    /// several output columns at once, each by its own rule (see
    /// [`super::search`]). It filters only, never sorts, and the column's own
    /// `sql` is never read.
    Search(&'static SearchSpec),
}

/// What a [`ColumnKind::Search`] column searches. Every name here is a fixed
/// output column of the wrapped query, never anything a client sent.
#[derive(Debug, PartialEq, Eq)]
pub struct SearchSpec {
    /// Numbered references (`INV-12`, `ORD-7`, `C-23`), matched exactly. A
    /// bare number tries every one of them.
    pub references: &'static [SearchReference],
    /// Phone numbers: one number, or several joined with commas. Matched on
    /// their digits alone.
    pub phones: &'static str,
    /// Names, matched as "contains" when the query isn't a number.
    pub names: &'static str,
}

#[derive(Debug, PartialEq, Eq)]
pub struct SearchReference {
    /// What staff type in front of the number, as the app prints it (`INV`).
    pub prefix: &'static str,
    /// The numeric output column — or array of numbers, when `many`.
    pub column: &'static str,
    pub many: bool,
    /// An extra `column = value` the row must meet for the prefix to apply:
    /// invoice numbers run one series per kind, so `REP-5` is the repair
    /// invoice 5 and not the sale invoice 5.
    pub only_when: Option<(&'static str, &'static str)>,
}

impl SearchReference {
    pub const fn one(prefix: &'static str, column: &'static str) -> Self {
        Self {
            prefix,
            column,
            many: false,
            only_when: None,
        }
    }

    pub const fn many(prefix: &'static str, column: &'static str) -> Self {
        Self {
            prefix,
            column,
            many: true,
            only_when: None,
        }
    }

    pub const fn when(self, column: &'static str, value: &'static str) -> Self {
        Self {
            only_when: Some((column, value)),
            ..self
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ColumnDef {
    /// The name of a column in the wrapped query's output. Always a fixed
    /// string from this registry — never anything a client sent.
    pub sql: &'static str,
    pub kind: ColumnKind,
    /// A different output column to filter on, when what a column is searched
    /// by isn't what it sorts by (a fabric family sorts by its name but is
    /// found by any of its colours' names too). `None` filters on `sql`.
    pub filter_sql: Option<&'static str>,
}

impl ColumnDef {
    pub const fn new(sql: &'static str, kind: ColumnKind) -> Self {
        Self {
            sql,
            kind,
            filter_sql: None,
        }
    }

    /// A "search everything" column; see [`ColumnKind::Search`].
    pub const fn search(spec: &'static SearchSpec) -> Self {
        Self::new("", ColumnKind::Search(spec))
    }

    /// Filters on `filter_sql` (same kind) while still sorting on `sql`.
    pub const fn filtered_on(self, filter_sql: &'static str) -> Self {
        Self {
            filter_sql: Some(filter_sql),
            ..self
        }
    }
}

/// Everything the shared list layer needs to know about one endpoint: the query
/// to wrap, which public field names may be filtered or sorted, and the tie
/// breaker that keeps paging stable.
pub struct ListSpec {
    /// The feature's existing `SELECT`, with its trailing `ORDER BY` removed —
    /// ordering is applied outside the wrapper.
    pub base_sql: &'static str,
    /// Public field name (as the frontend column id spells it) to column.
    pub columns: &'static [(&'static str, ColumnDef)],
    /// Appended after any client sort so the order is total; without it, rows
    /// that tie on the sorted column can swap between pages.
    pub default_order: &'static str,
}

impl ListSpec {
    /// Resolves a client-supplied field name against the whitelist. This is the
    /// single point where a client string could otherwise reach SQL as an
    /// identifier, so every path into the builder goes through here.
    pub fn column(&self, id: &str) -> Result<ColumnDef, AppError> {
        self.columns
            .iter()
            .find(|(name, _)| *name == id)
            .map(|(_, def)| *def)
            .ok_or_else(|| AppError::BadRequest(format!("unknown column `{id}`")))
    }
}
