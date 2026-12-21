//! The toolbar's "search everything" box ([`ColumnKind::Search`]).
//!
//! Staff at a counter type whatever they have in hand — a receipt number, an
//! order tag, a customer card or a phone — without saying which it is. A query
//! is read in one of three ways, and each way matches only the fields it can
//! sensibly mean, so a short number doesn't drag in every phone containing it:
//!
//! - **A prefixed reference** (`INV-12`, `rep 5`, `ORD-#7`, `C-23`): the
//!   number exactly, in that one field.
//! - **A bare number** (`12`): exactly, in every numbered field; and, from
//!   four digits up, anywhere in a phone number (staff often type the last
//!   digits only).
//! - **Phone-shaped text** (`+973 3311-2233`): its digits against the phone
//!   numbers' digits, either way round, so a stored number without the country
//!   code is still found.
//! - **Anything else**: "contains" on the names.
//!
//! [`ColumnKind::Search`]: super::ColumnKind::Search

use super::{
    columns::{SearchReference, SearchSpec},
    sql::{quote, BindValue},
};

/// A phone search needs at least this many digits: fewer would match nearly
/// every number on file.
const MIN_PHONE_DIGITS: usize = 4;

/// A stored phone number has to be at least this long before a query is
/// allowed to *end with* it — the case of staff typing the country code in
/// front of a number stored without one.
const MIN_STORED_PHONE_DIGITS: usize = 7;

/// How a query was read.
#[derive(Debug, PartialEq, Eq)]
pub enum SearchTerm {
    /// Matches nothing to search for: the filter says nothing.
    Empty,
    /// `INV-12`: one prefix, one number (leading zeros dropped).
    Reference { prefix: String, number: String },
    /// `12`: every reference; and the phones, when `phone` is set.
    Number { number: String, phone: bool },
    /// `+973 3311 2233`: digits against the phones only.
    Phone { digits: String },
    /// Anything else, against the names.
    Text(String),
}

/// Reads a query against the prefixes `spec` knows. A prefix it doesn't know
/// makes the query plain text, so a name like "Al 2" isn't misread.
pub fn read(spec: &SearchSpec, query: &str) -> SearchTerm {
    let query = query.trim();
    if query.is_empty() {
        return SearchTerm::Empty;
    }
    let compact: String = query.chars().filter(|c| !c.is_whitespace()).collect();

    // `INV-12`, `inv12`, `ORD-#7`.
    let letters: String = compact
        .chars()
        .take_while(char::is_ascii_alphabetic)
        .collect();
    if !letters.is_empty() {
        let rest = compact[letters.len()..].trim_start_matches('-');
        let rest = rest.strip_prefix('#').unwrap_or(rest);
        if is_digits(rest) {
            if let Some(reference) = spec
                .references
                .iter()
                .find(|reference| reference.prefix.eq_ignore_ascii_case(&letters))
            {
                if let Some(number) = reference_number(rest) {
                    return SearchTerm::Reference {
                        prefix: reference.prefix.to_string(),
                        number,
                    };
                }
            }
        }
        return SearchTerm::Text(query.to_string());
    }

    // `12`, `#12`, `33112233`.
    let bare = compact.strip_prefix('#').unwrap_or(&compact);
    if is_digits(bare) {
        let phone = bare.len() >= MIN_PHONE_DIGITS;
        return match reference_number(bare) {
            Some(number) => SearchTerm::Number { number, phone },
            None => SearchTerm::Phone {
                digits: bare.to_string(),
            },
        };
    }

    // `+973 3311-2233`, `(3311) 2233`.
    if compact
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, '+' | '-' | '(' | ')' | '.'))
    {
        let digits: String = compact.chars().filter(char::is_ascii_digit).collect();
        if digits.len() >= MIN_PHONE_DIGITS {
            return SearchTerm::Phone { digits };
        }
    }

    SearchTerm::Text(query.to_string())
}

fn is_digits(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

/// The number as the database prints it (no leading zeros), and only when it
/// fits a bigint — a longer run of digits can only be a phone.
fn reference_number(digits: &str) -> Option<String> {
    let trimmed = digits.trim_start_matches('0');
    if trimmed.is_empty() {
        return Some("0".to_string());
    }
    trimmed.parse::<i64>().ok().map(|number| number.to_string())
}

/// `ILIKE` reads `%` and `_` as wildcards and `\` as their escape; a name
/// search means the characters themselves.
fn literal_pattern(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '\\' | '%' | '_') {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}

/// The SQL for a query that matches; `None` when there's nothing to search
/// for. Every value becomes a bind parameter, including the fixed `only_when`
/// values from the spec.
pub fn predicate(spec: &SearchSpec, query: &str, binds: &mut Vec<BindValue>) -> Option<String> {
    let term = read(spec, query);
    let parts = match term {
        SearchTerm::Empty => return None,
        SearchTerm::Reference { prefix, number } => {
            binds.push(BindValue::Text(number));
            let value = binds.len();
            spec.references
                .iter()
                .filter(|reference| reference.prefix == prefix)
                .map(|reference| reference_predicate(reference, value, binds))
                .collect()
        }
        SearchTerm::Number { number, phone } => {
            binds.push(BindValue::Text(number));
            let value = binds.len();
            // A bare number means every series, so the kind conditions (there
            // only to tell prefixes apart) are dropped, and two prefixes over
            // one column (`INV`/`REP`) become one comparison.
            let mut parts: Vec<String> = Vec::new();
            for reference in spec.references {
                let part = unconditional_reference(reference, value);
                if !parts.contains(&part) {
                    parts.push(part);
                }
            }
            if phone {
                binds.push(BindValue::Text(query_digits(query)));
                parts.push(phone_predicate(spec, binds.len()));
            }
            parts
        }
        SearchTerm::Phone { digits } => {
            binds.push(BindValue::Text(digits));
            vec![phone_predicate(spec, binds.len())]
        }
        SearchTerm::Text(text) => {
            binds.push(BindValue::Text(literal_pattern(&text)));
            vec![format!(
                "{} ILIKE '%' || ${} || '%' ESCAPE '\\'",
                quote(spec.names),
                binds.len()
            )]
        }
    };

    Some(format!("COALESCE({}, FALSE)", group(parts)))
}

fn query_digits(query: &str) -> String {
    query.chars().filter(char::is_ascii_digit).collect()
}

fn group(parts: Vec<String>) -> String {
    match parts.len() {
        1 => parts.into_iter().next().unwrap_or_default(),
        _ => format!("({})", parts.join(" OR ")),
    }
}

/// Compared as text, so one bind serves bigint and bigint-array columns alike.
fn unconditional_reference(reference: &SearchReference, value: usize) -> String {
    let column = quote(reference.column);
    if reference.many {
        format!("${value} = ANY({column}::text[])")
    } else {
        format!("{column}::text = ${value}")
    }
}

fn reference_predicate(
    reference: &SearchReference,
    value: usize,
    binds: &mut Vec<BindValue>,
) -> String {
    let matches = unconditional_reference(reference, value);
    match reference.only_when {
        Some((column, required)) => {
            binds.push(BindValue::Text(required.to_string()));
            format!("({matches} AND {} = ${})", quote(column), binds.len())
        }
        None => matches,
    }
}

/// Each stored number is reduced to its digits (commas kept, so a list of
/// numbers stays a list) and matched two ways: the query inside it, or — for a
/// query carrying a country code — the query ending with it.
fn phone_predicate(spec: &SearchSpec, value: usize) -> String {
    format!(
        "EXISTS (SELECT 1 FROM unnest(string_to_array(regexp_replace({phones}, '[^0-9,]', '', 'g'), ',')) AS phone \
         WHERE phone <> '' AND (phone LIKE '%' || ${value} || '%' \
         OR (length(phone) >= {MIN_STORED_PHONE_DIGITS} AND ${value} LIKE '%' || phone)))",
        phones = quote(spec.phones),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: SearchSpec = SearchSpec {
        references: &[
            SearchReference::one("INV", "invoice_number").when("kind", "sale"),
            SearchReference::one("REP", "invoice_number").when("kind", "repair"),
            SearchReference::many("ORD", "order_numbers"),
            SearchReference::many("C", "customer_numbers"),
        ],
        phones: "customer_mobiles",
        names: "customer_names",
    };

    fn reference(prefix: &str, number: &str) -> SearchTerm {
        SearchTerm::Reference {
            prefix: prefix.to_string(),
            number: number.to_string(),
        }
    }

    #[test]
    fn prefixed_numbers_read_as_that_reference_in_any_spelling() {
        for query in [
            "INV-12", "inv12", "Inv - 12", "INV-#12", "INV-0012", " inv 12 ",
        ] {
            assert_eq!(read(&SPEC, query), reference("INV", "12"), "{query:?}");
        }
        assert_eq!(read(&SPEC, "rep-5"), reference("REP", "5"));
        assert_eq!(read(&SPEC, "ORD-7"), reference("ORD", "7"));
        assert_eq!(read(&SPEC, "c-23"), reference("C", "23"));
    }

    #[test]
    fn an_unknown_prefix_or_trailing_text_is_a_name() {
        for query in ["Ali", "Al 2", "XYZ-12", "INV-12a", "INV-"] {
            assert_eq!(
                read(&SPEC, query),
                SearchTerm::Text(query.to_string()),
                "{query:?}"
            );
        }
    }

    #[test]
    fn a_bare_number_searches_phones_only_from_four_digits() {
        assert_eq!(
            read(&SPEC, "12"),
            SearchTerm::Number {
                number: "12".to_string(),
                phone: false,
            }
        );
        assert_eq!(
            read(&SPEC, "#2233"),
            SearchTerm::Number {
                number: "2233".to_string(),
                phone: true,
            }
        );
    }

    #[test]
    fn punctuated_digits_read_as_a_phone() {
        assert_eq!(
            read(&SPEC, "+973 3311-2233"),
            SearchTerm::Phone {
                digits: "97333112233".to_string(),
            }
        );
        assert_eq!(read(&SPEC, "+97"), SearchTerm::Text("+97".to_string()));
    }

    #[test]
    fn a_number_too_long_for_a_reference_is_still_a_phone() {
        // i64::MAX is 9223372036854775807: nineteen digits still fit…
        let largest = i64::MAX.to_string();
        assert_eq!(
            read(&SPEC, &format!("C-{largest}")),
            reference("C", &largest)
        );
        assert_eq!(
            read(&SPEC, &format!("000{largest}")),
            SearchTerm::Number {
                number: largest.clone(),
                phone: true,
            }
        );
        // …one past it doesn't, and a run that long can only be a phone.
        let digits = "9223372036854775808".to_string();
        assert_eq!(read(&SPEC, &digits), SearchTerm::Phone { digits });
        assert_eq!(
            read(&SPEC, "C-9223372036854775808"),
            SearchTerm::Text("C-9223372036854775808".to_string())
        );
    }

    #[test]
    fn name_searches_match_wildcard_characters_literally() {
        let mut binds = Vec::new();
        let sql = predicate(&SPEC, r"100% a_b c\d", &mut binds).unwrap();
        assert!(
            sql.ends_with(r"ILIKE '%' || $1 || '%' ESCAPE '\', FALSE)"),
            "{sql}"
        );
        assert_eq!(binds, vec![BindValue::Text(r"100\% a\_b c\\d".to_string())]);
    }

    #[test]
    fn blank_queries_say_nothing() {
        let mut binds = Vec::new();
        assert_eq!(predicate(&SPEC, "  ", &mut binds), None);
        assert!(binds.is_empty());
    }

    #[test]
    fn a_prefixed_reference_checks_its_series() {
        let mut binds = Vec::new();
        let sql = predicate(&SPEC, "REP-5", &mut binds).unwrap();
        assert_eq!(
            sql,
            "COALESCE((base.\"invoice_number\"::text = $1 AND base.\"kind\" = $2), FALSE)"
        );
        assert_eq!(
            binds,
            vec![
                BindValue::Text("5".to_string()),
                BindValue::Text("repair".to_string()),
            ]
        );
    }

    #[test]
    fn an_array_reference_uses_any() {
        let mut binds = vec![BindValue::Int(1)];
        let sql = predicate(&SPEC, "ord-7", &mut binds).unwrap();
        assert_eq!(
            sql,
            "COALESCE($2 = ANY(base.\"order_numbers\"::text[]), FALSE)"
        );
        assert_eq!(binds[1], BindValue::Text("7".to_string()));
    }

    #[test]
    fn a_short_bare_number_matches_every_reference_but_no_phone() {
        let mut binds = Vec::new();
        let sql = predicate(&SPEC, "12", &mut binds).unwrap();
        assert_eq!(
            sql,
            "COALESCE((base.\"invoice_number\"::text = $1 \
             OR $1 = ANY(base.\"order_numbers\"::text[]) \
             OR $1 = ANY(base.\"customer_numbers\"::text[])), FALSE)"
        );
        assert_eq!(binds, vec![BindValue::Text("12".to_string())]);
    }

    #[test]
    fn a_long_bare_number_also_searches_phones() {
        let mut binds = Vec::new();
        let sql = predicate(&SPEC, "2233", &mut binds).unwrap();
        assert!(sql.contains("OR EXISTS (SELECT 1 FROM unnest("), "{sql}");
        assert!(sql.contains("phone LIKE '%' || $2 || '%'"), "{sql}");
        assert_eq!(
            binds,
            vec![
                BindValue::Text("2233".to_string()),
                BindValue::Text("2233".to_string()),
            ]
        );
    }

    #[test]
    fn a_phone_matches_digits_either_way_round() {
        let mut binds = Vec::new();
        let sql = predicate(&SPEC, "+973 3311 2233", &mut binds).unwrap();
        assert_eq!(
            sql,
            "COALESCE(EXISTS (SELECT 1 FROM unnest(string_to_array(regexp_replace(\
             base.\"customer_mobiles\", '[^0-9,]', '', 'g'), ',')) AS phone \
             WHERE phone <> '' AND (phone LIKE '%' || $1 || '%' \
             OR (length(phone) >= 7 AND $1 LIKE '%' || phone))), FALSE)"
        );
        assert_eq!(binds, vec![BindValue::Text("97333112233".to_string())]);
    }

    #[test]
    fn text_searches_the_names() {
        let mut binds = Vec::new();
        let sql = predicate(&SPEC, " Ali ", &mut binds).unwrap();
        assert_eq!(
            sql,
            "COALESCE(base.\"customer_names\" ILIKE '%' || $1 || '%' ESCAPE '\\', FALSE)"
        );
        assert_eq!(binds, vec![BindValue::Text("Ali".to_string())]);
    }
}
