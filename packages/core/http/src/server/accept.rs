struct Accepted<'a> {
    kind: &'a str,
    subtype: &'a str,
    parameters: usize,
    quality: f64,
}

struct Priority {
    quality: f64,
    specificity: u8,
    order: usize,
}

fn split_outside_quotes(text: &str, separator: char) -> impl Iterator<Item = &str> {
    let mut is_quoted = false;
    text.split(move |character| {
        is_quoted ^= character == '"';
        character == separator && !is_quoted
    })
}

fn parse(range: &str) -> Option<Accepted<'_>> {
    let mut parts = split_outside_quotes(range, ';').map(str::trim);
    let (kind, subtype) = parts.next()?.split_once('/')?;
    let is_token = |text: &str| !text.is_empty() && !text.contains(char::is_whitespace);
    if !is_token(kind) || !is_token(subtype) {
        return None;
    }
    let mut accepted = Accepted { kind, subtype, parameters: 0, quality: 1.0 };
    for (key, value) in parts.map(|part| part.split_once('=').unwrap_or((part, ""))) {
        if key.eq_ignore_ascii_case("q") {
            accepted.quality = js_compat::numbers::parse_float(value.trim_matches('"'));
            break;
        }
        accepted.parameters += 1;
    }
    Some(accepted)
}

/// None of the offered types has parameters, so a range with some never matches.
fn specificity(accepted: &Accepted<'_>, kind: &str, subtype: &str) -> Option<u8> {
    let level = |range: &str, offered: &str, weight| match range {
        "*" => Some(0),
        range if range.eq_ignore_ascii_case(offered) => Some(weight),
        _ => None,
    };
    if accepted.parameters > 0 {
        return None;
    }
    Some(level(accepted.kind, kind, 4)? | level(accepted.subtype, subtype, 2)?)
}

/// `request.accepts(offered)` for full media types: the index of the preferred one.
pub fn preferred(accept: Option<&str>, offered: &[(&str, &str)]) -> Option<usize> {
    let Some(accept) = accept.filter(|accept| !accept.is_empty()) else { return Some(0) };
    let accepted: Vec<_> = split_outside_quotes(accept, ',').filter_map(|range| parse(range.trim())).collect();
    let priority = |(kind, subtype): &(&str, &str)| {
        let matches = accepted.iter().enumerate().filter_map(|(order, accepted)| {
            let specificity = specificity(accepted, kind, subtype)?;
            Some(Priority { quality: accepted.quality, specificity, order })
        });
        matches.max_by(|a, b| {
            a.specificity.cmp(&b.specificity).then(a.quality.total_cmp(&b.quality)).then(a.order.cmp(&b.order))
        })
    };
    let ranked = offered.iter().enumerate().filter_map(|(index, offer)| Some((index, priority(offer)?)));
    let ranked = ranked.filter(|(_, priority)| priority.quality > 0.0);
    let best = ranked.min_by(|(a_index, a), (b_index, b)| {
        (b.quality.total_cmp(&a.quality))
            .then(b.specificity.cmp(&a.specificity))
            .then(a.order.cmp(&b.order))
            .then(a_index.cmp(b_index))
    });
    best.map(|(index, _)| index)
}
