use std::sync::LazyLock;

use regress::Regex;

use crate::js_text::is_space;

static PUNCTUATION: LazyLock<Regex> = LazyLock::new(|| Regex::with_flags(r"[\p{P}\p{S}]", "u").unwrap());

#[derive(Clone, Copy, PartialEq, Eq)]
enum Class {
    Space,
    Punctuation,
    Other,
}

fn class(marker: char, character: char) -> Class {
    if is_space(character) {
        Class::Space
    } else if marker == '*' && character == '~' {
        Class::Other
    } else if is_punctuation(character) {
        Class::Punctuation
    } else {
        Class::Other
    }
}

pub fn is_punctuation(character: char) -> bool {
    match character.is_ascii() {
        true => character.is_ascii_punctuation(),
        false => PUNCTUATION.find(character.encode_utf8(&mut [0; 4])).is_some(),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Opening,
    Closing,
    Either,
}

pub struct Run {
    pub start: usize,
    pub length: usize,
    /// Where the character before the run starts; a run needs one to delimit anything.
    before: usize,
    pub side: Side,
}

/// The delimiter runs that marked finds with `emStrongRDelimAst`, `emStrongRDelimUnd` and `delRDelim`, collected
/// once for a whole text instead of being searched for again from every opening delimiter.
pub struct Runs {
    marker: char,
    runs: Vec<Run>,
}

impl Runs {
    pub fn find(text: &str, marker: char) -> Self {
        let mut runs = Vec::new();
        let mut from = 0;
        while let Some(offset) = text[from..].find(marker) {
            let start = from + offset;
            let length = text[start..].bytes().take_while(|byte| char::from(*byte) == marker).count();
            from = start + length;
            let Some(before) = text[..start].chars().next_back() else { continue };
            let after = text[from..].chars().next().map(|after| class(marker, after));
            if let Some(side) = Self::side(marker, length, class(marker, before), after) {
                runs.push(Run { start, length, before: start - before.len_utf8(), side });
            }
        }
        Self { marker, runs }
    }

    fn side(marker: char, length: usize, before: Class, after: Option<Class>) -> Option<Side> {
        if marker == '~' && length > 2 {
            return None;
        }
        match (before, after.unwrap_or(Class::Space)) {
            (Class::Space, Class::Space) => None,
            (Class::Other, Class::Other) => (marker != '_').then_some(Side::Either),
            (Class::Punctuation, Class::Punctuation) => Some(Side::Either),
            (Class::Space, _) | (Class::Punctuation, Class::Other) => Some(Side::Opening),
            (_, Class::Space) | (Class::Other, Class::Punctuation) => Some(Side::Closing),
        }
    }

    pub fn after(&self, text: &str, offset: usize) -> &[Run] {
        let from = self.skipped(text, offset);
        &self.runs[self.runs.partition_point(|run| run.before < from)..]
    }

    /// Both emphasis rules jump over the first pair of the other marker that has one of their own inside.
    fn skipped(&self, text: &str, offset: usize) -> usize {
        let other = match self.marker {
            '*' => "__",
            '_' => "**",
            _ => return offset,
        };
        let next = |from: usize| text[from..].find(['_', '*']).map(|found| from + found);
        let inside = next(offset)
            .filter(|start| text[*start..].starts_with(other))
            .and_then(|start| next(start + 2))
            .filter(|start| text[*start..].starts_with(self.marker))
            .and_then(|start| next(start + 1));
        inside.filter(|end| text[*end..].starts_with(other)).unwrap_or(offset)
    }
}
