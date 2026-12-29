use std::borrow::Cow;
use std::fmt;
use std::iter::Peekable;
use std::str::Chars;

use fancy_regex::Regex;

const SPACE: &str = r"\t-\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
const DOT: &str = r"[^\n\r\u{2028}\u{2029}]";
const BOUNDARY: &str = "(?:(?<=[0-9A-Za-z_])(?![0-9A-Za-z_])|(?<![0-9A-Za-z_])(?=[0-9A-Za-z_]))";
const NO_BOUNDARY: &str = "(?:(?<=[0-9A-Za-z_])(?=[0-9A-Za-z_])|(?<![0-9A-Za-z_])(?![0-9A-Za-z_]))";
const SURROGATES: &str = "\u{e000}\u{e001}";

/// An ECMAScript regular expression, translated so that matching does not backtrack over plain repetitions.
pub struct Pattern {
    source: String,
    flags: String,
    regex: Regex,
}

impl Pattern {
    /// Panics on a pattern that is invalid, or that the translation cannot express.
    pub fn new(source: &str, flags: &str) -> Self {
        let translated = translate(source, flags);
        let regex = Regex::new(&translated)
            .unwrap_or_else(|error| panic!("invalid regular expression /{source}/{flags}: {error}"));
        Self { source: source.to_owned(), flags: flags.to_owned(), regex }
    }

    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn test(&self, text: &str) -> bool {
        self.regex.is_match(&*self.units(text)).unwrap_or(false)
    }

    /// Without the `u` flag a pattern sees two code units where the text has one astral character.
    fn units<'a>(&self, text: &'a str) -> Cow<'a, str> {
        if self.flags.contains('u') || !text.bytes().any(|byte| byte >= 0xf0) {
            return Cow::Borrowed(text);
        }
        let mut units = String::with_capacity(text.len() * 2);
        for character in text.chars() {
            match character.len_utf16() {
                1 => units.push(character),
                _ => units.push_str(SURROGATES),
            }
        }
        Cow::Owned(units)
    }
}

impl fmt::Display for Pattern {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "/{}/{}", self.source, self.flags)
    }
}

fn translate(source: &str, flags: &str) -> String {
    assert!(flags.chars().all(|flag| "iu".contains(flag)), "unsupported flags in /{source}/{flags}");
    assert!(source.chars().all(|character| character.len_utf16() == 1), "astral character in /{source}/{flags}");
    let mut output = String::from(if flags.contains('i') { "(?i)" } else { "" });
    let mut characters = source.chars().peekable();
    let mut is_class = false;
    while let Some(character) = characters.next() {
        match character {
            '\\' => translate_escape(&mut characters, is_class, &mut output),
            '.' if !is_class => output.push_str(DOT),
            '[' if is_class => output.push_str(r"\["),
            '[' => {
                is_class = true;
                output.push('[');
            }
            ']' => {
                is_class = false;
                output.push(']');
            }
            '&' | '~' => output.extend(['\\', character]),
            character => output.push(character),
        }
    }
    output
}

fn translate_escape(characters: &mut Peekable<Chars<'_>>, is_class: bool, output: &mut String) {
    let mut set = |negation: &str, members: &str| match (is_class, negation) {
        (true, "") => output.push_str(members),
        _ => output.extend(["[", negation, members, "]"]),
    };
    match characters.next().expect("pattern ends with a backslash") {
        'd' => set("", "0-9"),
        'D' => set("^", "0-9"),
        'w' => set("", "0-9A-Za-z_"),
        'W' => set("^", "0-9A-Za-z_"),
        's' => set("", SPACE),
        'S' => set("^", SPACE),
        'b' if !is_class => output.push_str(BOUNDARY),
        'B' if !is_class => output.push_str(NO_BOUNDARY),
        'u' if characters.peek() != Some(&'{') => {
            let digits: String = characters.take(4).collect();
            output.extend([r"\u{", &digits, "}"]);
        }
        kept @ ('u' | 'x' | 'p' | 'P' | 't' | 'n' | 'r' | 'f' | 'v') => output.extend(['\\', kept]),
        escaped if escaped.is_ascii_alphanumeric() => panic!("unsupported escape \\{escaped}"),
        '/' => output.push('/'),
        literal => output.extend(['\\', literal]),
    }
}

#[cfg(test)]
mod tests {
    use super::Pattern;

    #[test]
    fn repeated_groups_do_not_backtrack_exponentially() {
        let domain = Pattern::new(r"^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$", "");
        assert!(!domain.test(&format!("{}.o", "x".repeat(63))));
        assert!(!domain.test(&"x.".repeat(20_000)));
        assert!(domain.test(&format!("{}.io", "x".repeat(63))));
    }
}
