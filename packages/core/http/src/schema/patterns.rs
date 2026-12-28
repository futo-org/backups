pub(super) const EMAIL: &str =
    r"^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$";
pub(super) const UUID: &str = r"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$";
pub(super) const GUID: &str = r"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$";
pub(super) const DATE: &str = r"^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))$";
pub(super) const DATETIME: &str = r"^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z))$";
pub(super) const DATETIME_OFFSET: &str = r"^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|([+-](?:[01]\d|2[0-3]):[0-5]\d)))$";
pub(super) const DOMAIN: &str = r"^([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$";
pub(super) const HTTP_PROTOCOL: &str = "^https?$";

fn number(digits: &[u8]) -> Option<u32> {
    digits.iter().try_fold(0, |total, digit| digit.is_ascii_digit().then(|| total * 10 + u32::from(digit - b'0')))
}

fn hex_groups(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

pub(super) fn is_guid(text: &str) -> bool {
    hex_groups(text)
}

pub(super) fn is_uuid(text: &str) -> bool {
    let bytes = text.as_bytes();
    let versioned = || matches!(bytes[14], b'1'..=b'8') && matches!(bytes[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B');
    hex_groups(text)
        && (versioned()
            || text == "00000000-0000-0000-0000-000000000000"
            || text == "ffffffff-ffff-ffff-ffff-ffffffffffff")
}

pub(super) fn is_date(text: &str) -> bool {
    is_date_bytes(text.as_bytes())
}

fn is_date_bytes(bytes: &[u8]) -> bool {
    let [y1, y2, y3, y4, b'-', m1, m2, b'-', d1, d2] = *bytes else { return false };
    let (Some(year), Some(month), Some(day)) = (number(&[y1, y2, y3, y4]), number(&[m1, m2]), number(&[d1, d2])) else {
        return false;
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}

fn is_hour_minute(bytes: &[u8]) -> bool {
    let [h1, h2, b':', m1, m2] = *bytes else { return false };
    number(&[h1, h2]).is_some_and(|hour| hour < 24) && number(&[m1, m2]).is_some_and(|minute| minute < 60)
}

fn strip_seconds(bytes: &[u8]) -> Option<&[u8]> {
    let [b':', s1, s2, rest @ ..] = bytes else { return Some(bytes) };
    number(&[*s1, *s2]).filter(|second| *second < 60)?;
    let [b'.', fraction @ ..] = rest else { return Some(rest) };
    let digits = fraction.iter().take_while(|byte| byte.is_ascii_digit()).count();
    (digits > 0).then(|| &fraction[digits..])
}

fn datetime_zone(text: &str) -> Option<&[u8]> {
    let (date, time) = text.as_bytes().split_at_checked(10)?;
    let (b'T', time) = time.split_first()? else { return None };
    let (clock, rest) = time.split_at_checked(5)?;
    (is_date_bytes(date) && is_hour_minute(clock)).then(|| strip_seconds(rest))?
}

pub(super) fn is_datetime(text: &str) -> bool {
    datetime_zone(text) == Some(b"Z")
}

pub(super) fn is_datetime_offset(text: &str) -> bool {
    match datetime_zone(text) {
        Some(b"Z") => true,
        Some([b'+' | b'-', offset @ ..]) => is_hour_minute(offset),
        _ => false,
    }
}

pub(super) fn is_email(text: &str) -> bool {
    let Some((local, domain)) = text.split_once('@') else { return false };
    let Some((last, head)) = local.as_bytes().split_last() else { return false };
    let word = |byte: &u8| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'+' | b'-');
    word(last)
        && head.iter().all(|byte| word(byte) || matches!(byte, b'\'' | b'.'))
        && !text.starts_with('.')
        && !text.contains("..")
        && is_label_sequence(domain, |label| {
            label.as_bytes()[0].is_ascii_alphanumeric()
                && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}

pub(super) fn is_domain(text: &str) -> bool {
    is_label_sequence(text, |label| {
        let bytes = label.as_bytes();
        bytes.len() <= 63
            && bytes[0].is_ascii_alphanumeric()
            && bytes[bytes.len() - 1].is_ascii_alphanumeric()
            && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
    })
}

fn is_label_sequence(text: &str, label: fn(&str) -> bool) -> bool {
    let Some((labels, suffix)) = text.rsplit_once('.') else { return false };
    suffix.len() >= 2
        && suffix.bytes().all(|byte| byte.is_ascii_alphabetic())
        && labels.split('.').all(|part| !part.is_empty() && label(part))
}

pub(super) fn starts_like_http(text: &str) -> bool {
    let bytes = text.as_bytes();
    let has =
        |prefix: &str| bytes.len() >= prefix.len() && bytes[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes());
    has("http://") || has("https://")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::pattern::Pattern;

    struct Random(u64);

    impl Random {
        fn below(&mut self, limit: usize) -> usize {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 % limit as u64) as usize
        }
    }

    fn agrees(source: &str, matcher: fn(&str) -> bool, seeds: &[&str], alphabet: &str) {
        let pattern = Pattern::new(source, "");
        let alphabet: Vec<char> = alphabet.chars().collect();
        let mut random = Random(0x9e37_79b9_7f4a_7c15);
        let mut accepted = 0;
        for round in 0..60_000 {
            let mut text: Vec<char> = seeds[random.below(seeds.len())].chars().collect();
            for _ in 0..round % 4 {
                let position = random.below(text.len() + 1);
                let replacement = alphabet[random.below(alphabet.len())];
                match random.below(3) {
                    0 => text.insert(position, replacement),
                    1 if position < text.len() => text[position] = replacement,
                    _ if position < text.len() => {
                        text.remove(position);
                    }
                    _ => {}
                }
            }
            let text: String = text.into_iter().collect();
            let expected = pattern.test(&text);
            accepted += usize::from(expected);
            assert_eq!(matcher(&text), expected, "{text:?} against {source}");
        }
        assert!(accepted > 10_000, "{accepted} accepted inputs for {source}");
    }

    #[test]
    fn matchers_agree_with_the_regular_expressions() {
        let uuids = [
            "123e4567-e89b-12d3-a456-426614174000",
            "00000000-0000-0000-0000-000000000000",
            "ffffffff-ffff-ffff-ffff-ffffffffffff",
            "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF",
        ];
        agrees(UUID, is_uuid, &uuids, "0189abfABFg-");
        agrees(GUID, is_guid, &uuids, "0189abfABFg-");
        let dates = ["2024-02-29", "1900-02-28", "2000-02-29", "1999-12-31", "0000-04-30"];
        agrees(DATE, is_date, &dates, "0123456789- \u{661}");
        let times = [
            "2024-02-29T23:59Z",
            "2023-01-31T00:00:00Z",
            "2023-11-30T12:30:59.123456Z",
            "2023-11-30T12:30:59+05:30",
            "2023-11-30T12:30-23:59",
        ];
        agrees(DATETIME, is_datetime, &times, "0123456789-:.TZ+ \n");
        agrees(DATETIME_OFFSET, is_datetime_offset, &times, "0123456789-:.TZ+ \n");
        agrees(EMAIL, is_email, &["foo.bar@example.com", "a@b.co", "o'neil+x_y-z@sub-1.example.org"], "a.@-_'+1 \né");
        let domains =
            ["example.com", "a.b-c.org", &format!("{}.io", "x".repeat(63)), &format!("{}.io", "x".repeat(64))];
        agrees(DOMAIN, is_domain, &domains, "aZ9-._é");
    }
}
