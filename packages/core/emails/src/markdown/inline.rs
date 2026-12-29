use std::sync::LazyLock;

use component::Result;
use regress::Regex;

use super::lexer::{INLINE_FRAME, Lexer, Link, infinite_loop};
use super::rules::{
    INLINE_ANY_PUNCTUATION, INLINE_AUTOLINK, INLINE_BACKPEDAL, INLINE_BLOCK_SKIP, INLINE_BR, INLINE_CODE,
    INLINE_DEL_L_DELIM, INLINE_EM_STRONG_L_DELIM, INLINE_LINK, INLINE_NOLINK, INLINE_PUNCTUATION, INLINE_REFLINK,
    INLINE_REFLINK_SEARCH, INLINE_TAG, INLINE_URL,
};
use super::runs::{Runs, Side};
use super::scan::{Closing, closing_parenthesis, collapse_spaces, group, unescape};
use super::text::TextScanner;
use super::token::InlineToken;
use crate::js_text::{is_space, take_units, to_lowercase, trim, utf16_len};

static LETTER_OR_NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::with_flags(r"[\p{L}\p{N}]", "u").unwrap());

/// Stands for half of a surrogate pair, which is neither punctuation nor alphanumeric.
const ASTRAL: char = '\u{e000}';

struct Delimiters {
    /// The source with links, code and escapes blanked out, byte for byte.
    masked: String,
    asterisks: Runs,
    underscores: Runs,
    tildes: Runs,
}

impl Delimiters {
    fn new(masked: String) -> Self {
        let runs = |marker| Runs::find(&masked, marker);
        Self { asterisks: runs('*'), underscores: runs('_'), tildes: runs('~'), masked }
    }
}

struct Cursor<'t> {
    rest: &'t str,
    offset: usize,
    delimiters: &'t Delimiters,
    /// Whether a link can still end after this point.
    before_parenthesis: bool,
    starts_url: bool,
    previous: Option<char>,
}

impl Cursor<'_> {
    fn follows_punctuation(&self) -> bool {
        self.previous.is_none_or(|previous| INLINE_PUNCTUATION.find(previous.encode_utf8(&mut [0; 4])).is_some())
    }

    fn follows_alphanumeric(&self) -> bool {
        self.previous.is_some_and(is_letter_or_number)
    }
}

fn is_letter_or_number(character: char) -> bool {
    LETTER_OR_NUMBER.find(character.encode_utf8(&mut [0; 4])).is_some()
}

struct Target<'t> {
    raw: &'t str,
    text: &'t str,
    link: Link,
}

fn blanked(length: usize) -> String {
    format!("[{}]", "a".repeat(length - 2))
}

fn starts_tag(tag: &str, opening: &str, names: &[&str]) -> bool {
    let Some(rest) = tag.strip_prefix(opening) else { return false };
    names.iter().any(|name| {
        rest.get(..name.len()).is_some_and(|start| start.eq_ignore_ascii_case(name))
            && rest[name.len()..].starts_with(|character| character == '>' || is_space(character))
    })
}

const RAW_TAGS: [&str; 4] = ["pre", "code", "kbd", "script"];

impl Lexer {
    fn link_label<'t>(&self, reference: &'t str) -> Option<(usize, &'t str)> {
        let start = reference.rfind('[')?;
        let label = &reference[start + 1..reference.len() - 1];
        self.links.contains_key(label).then_some((start, label))
    }

    fn contains_link(&self, text: &str) -> bool {
        if !text.contains('[') {
            return false;
        }
        let inline = INLINE_BLOCK_SKIP
            .find_iter(text)
            .any(|found| INLINE_LINK.find(&text[found.range()]).is_some() && !text[..found.start()].ends_with('!'));
        inline
            || INLINE_REFLINK_SEARCH.find_iter(text).any(|found| {
                let reference = &text[found.range()];
                !reference.starts_with('!')
                    && self
                        .link_label(reference)
                        .is_some_and(|(start, _)| start < 2 || !self.contains_link(&reference[1..start - 1]))
            })
    }

    fn mask_references(&self, text: &str) -> String {
        INLINE_REFLINK_SEARCH.replace_all_with(text, |found| {
            let reference = &text[found.range()];
            let Some((start, label)) = self.link_label(reference) else { return reference.to_owned() };
            if start > 1 && !reference.starts_with('!') && self.contains_link(&reference[1..start - 1]) {
                return format!("[{}]{}", self.mask_references(&reference[1..start - 1]), blanked(label.len() + 2));
            }
            blanked(reference.len())
        })
    }

    fn mask(&self, source: &str) -> String {
        let masked = if source.contains('[') && !self.links.is_empty() {
            self.mask_references(source)
        } else {
            source.to_owned()
        };
        let masked = if masked.contains('\\') {
            INLINE_ANY_PUNCTUATION.replace_all_with(&masked, |found| "+".repeat(found.range().len()))
        } else {
            masked
        };
        if masked.contains(['[', '`', '<']) {
            INLINE_BLOCK_SKIP.replace_all_with(&masked, |found| blanked(found.range().len()))
        } else {
            masked
        }
    }

    pub(super) fn inline_tokens(&mut self, source: &str, tokens: &mut Vec<InlineToken>) -> Result<()> {
        let delimiters = Delimiters::new(self.mask(source));
        let last_parenthesis = source.rfind(')').unwrap_or_default();
        let mut scanner = TextScanner::new(source);
        let mut offset = 0;
        let mut previous = None;
        while offset < source.len() {
            let before_parenthesis = offset < last_parenthesis;
            let starts_url = scanner.starts_link(offset);
            let rest = &source[offset..];
            let cursor = Cursor { rest, offset, delimiters: &delimiters, before_parenthesis, starts_url, previous };
            previous = None;
            if let Some((length, token)) = self.span(&cursor)? {
                if length == 0 {
                    return Err(infinite_loop(cursor.rest));
                }
                offset += length;
                match token {
                    InlineToken::Text { text, verbatim } => push_text(tokens, &text, verbatim),
                    token => tokens.push(token),
                }
                continue;
            }
            let text = &source[offset..scanner.end(offset)];
            offset += text.len();
            previous = match text.chars().next_back() {
                Some('_') => cursor.previous,
                Some(last) if last.len_utf16() == 2 => Some(ASTRAL),
                last => last,
            };
            push_text(tokens, text, self.in_raw_block);
        }
        Ok(())
    }

    fn span(&mut self, cursor: &Cursor) -> Result<Option<(usize, InlineToken)>> {
        let rest = cursor.rest;
        match rest.as_bytes()[0] {
            b'\\' => Ok(escape(rest).or_else(|| line_break(rest))),
            b'<' => Ok(self.tag(rest).or_else(|| autolink(rest))),
            b'[' | b'!' => self.link_or_reference(cursor),
            b'*' | b'_' => match self.emphasis(cursor)? {
                None => Ok(self.url(cursor)),
                span => Ok(span),
            },
            b'`' => Ok(code_span(rest)),
            b'~' => self.strikethrough(cursor),
            b' ' | b'\n' => Ok(line_break(rest)),
            _ => Ok(self.url(cursor)),
        }
    }

    fn tag(&mut self, rest: &str) -> Option<(usize, InlineToken)> {
        let found = INLINE_TAG.find(rest)?;
        let tag = &rest[found.range()];
        if self.in_link {
            self.in_link = !tag.get(..4).is_some_and(|start| start.eq_ignore_ascii_case("</a>"));
        } else {
            self.in_link = tag.get(..3).is_some_and(|start| start.eq_ignore_ascii_case("<a "));
        }
        if self.in_raw_block {
            self.in_raw_block = !starts_tag(tag, "</", &RAW_TAGS);
        } else {
            self.in_raw_block = starts_tag(tag, "<", &RAW_TAGS);
        }
        Some((tag.len(), InlineToken::Html { text: tag.to_owned() }))
    }

    fn link_or_reference(&mut self, cursor: &Cursor) -> Result<Option<(usize, InlineToken)>> {
        let rest = cursor.rest;
        if cursor.before_parenthesis
            && let Some(target) = inline_link(rest)
            && let Some(token) = self.output_link(&target)?
        {
            return Ok(Some((target.raw.len(), token)));
        }
        let Some(found) = INLINE_REFLINK.find(rest).or_else(|| INLINE_NOLINK.find(rest)) else { return Ok(None) };
        let label = group(&found, rest, 2).or_else(|| group(&found, rest, 1)).unwrap_or_default();
        let Some(link) = self.links.get(&to_lowercase(&collapse_spaces(label))).cloned() else {
            return Ok(Some((1, InlineToken::Text { text: rest[..1].to_owned(), verbatim: false })));
        };
        let target = Target { raw: &rest[found.range()], text: group(&found, rest, 1).unwrap_or_default(), link };
        Ok(self.output_link(&target)?.map(|token| (target.raw.len(), token)))
    }

    fn output_link(&mut self, target: &Target) -> Result<Option<InlineToken>> {
        let text = target.text.replace("\\[", "[").replace("\\]", "]");
        let outer_in_raw_block = self.in_raw_block;
        let outer_link_emitted = std::mem::take(&mut self.link_emitted);
        self.in_link = true;
        let tokens = self.nested_tokens(&text)?;
        let text_has_link = std::mem::replace(&mut self.link_emitted, outer_link_emitted);
        self.in_link = false;
        let Link { href, title } = target.link.clone();
        if target.raw.starts_with('!') {
            return Ok(Some(InlineToken::Image { href, title, text }));
        }
        if text_has_link {
            self.in_raw_block = outer_in_raw_block;
            return Ok(None);
        }
        self.link_emitted = true;
        Ok(Some(InlineToken::Link { href, title, tokens }))
    }

    fn nested_tokens(&mut self, source: &str) -> Result<Vec<InlineToken>> {
        let mut tokens = Vec::new();
        self.nested(INLINE_FRAME, |lexer| lexer.inline_tokens(source, &mut tokens))?;
        Ok(tokens)
    }

    fn emphasis(&mut self, cursor: &Cursor) -> Result<Option<(usize, InlineToken)>> {
        let Some(end) = emphasis_end(cursor) else { return Ok(None) };
        let raw = &cursor.rest[..end.offset];
        let token = if end.single {
            InlineToken::Emphasis(self.nested_tokens(&raw[1..raw.len() - 1])?)
        } else {
            InlineToken::Strong(self.nested_tokens(&raw[2..raw.len() - 2])?)
        };
        Ok(Some((raw.len(), token)))
    }

    fn strikethrough(&mut self, cursor: &Cursor) -> Result<Option<(usize, InlineToken)>> {
        let Some((offset, width)) = strikethrough_end(cursor) else { return Ok(None) };
        let tokens = self.nested_tokens(&cursor.rest[width..offset - width])?;
        Ok(Some((offset, InlineToken::Strikethrough(tokens))))
    }

    fn url(&self, cursor: &Cursor) -> Option<(usize, InlineToken)> {
        if self.in_link || !cursor.starts_url {
            return None;
        }
        let rest = cursor.rest;
        let found = INLINE_URL.find(rest)?;
        let mut url = &rest[found.range()];
        if found.group(2).is_some() {
            return Some(plain_link(url, format!("mailto:{url}"), url.len()));
        }
        loop {
            let trimmed = INLINE_BACKPEDAL.find(url).map_or("", |found| &url[found.range()]);
            if trimmed == url {
                break;
            }
            url = trimmed;
        }
        let scheme = if group(&found, rest, 1) == Some("www.") { "http://" } else { "" };
        Some(plain_link(url, format!("{scheme}{url}"), url.len()))
    }
}

fn push_text(tokens: &mut Vec<InlineToken>, addition: &str, verbatim: bool) {
    match tokens.last_mut() {
        Some(InlineToken::Text { text, .. }) => text.push_str(addition),
        _ => tokens.push(InlineToken::Text { text: addition.to_owned(), verbatim }),
    }
}

fn plain_link(text: &str, href: String, length: usize) -> (usize, InlineToken) {
    let tokens = vec![InlineToken::Text { text: text.to_owned(), verbatim: false }];
    (length, InlineToken::Link { href, title: String::new(), tokens })
}

fn escape(rest: &str) -> Option<(usize, InlineToken)> {
    let escaped = rest.as_bytes().get(1).filter(|byte| byte.is_ascii_punctuation())?;
    Some((2, InlineToken::Escape { text: char::from(*escaped).to_string() }))
}

fn line_break(rest: &str) -> Option<(usize, InlineToken)> {
    INLINE_BR.find(rest).map(|found| (found.end(), InlineToken::Break))
}

fn code_span(rest: &str) -> Option<(usize, InlineToken)> {
    let found = INLINE_CODE.find(rest)?;
    let mut text = group(&found, rest, 2)?.replace('\n', " ");
    if text.starts_with(' ') && text.ends_with(' ') && text.bytes().any(|byte| byte != b' ') {
        text = text[1..text.len() - 1].to_owned();
    }
    Some((found.end(), InlineToken::Code { text }))
}

fn autolink(rest: &str) -> Option<(usize, InlineToken)> {
    let found = INLINE_AUTOLINK.find(rest)?;
    let text = group(&found, rest, 1)?;
    let scheme = if found.group(2).is_some() { "mailto:" } else { "" };
    Some(plain_link(text, format!("{scheme}{text}"), found.end()))
}

fn inline_link(rest: &str) -> Option<Target<'_>> {
    let found = INLINE_LINK.find(rest)?;
    let mut raw = &rest[found.range()];
    let text = group(&found, rest, 1)?;
    let mut href = group(&found, rest, 2)?;
    let mut title = group(&found, rest, 3).map_or("", |quoted| &quoted[1..quoted.len() - 1]);
    if let Some(bracketed) = trim(href).strip_prefix('<') {
        let inner = bracketed.strip_suffix('>')?;
        if (inner.len() - inner.trim_end_matches('\\').len()) % 2 == 1 {
            return None;
        }
        href = inner;
    } else {
        match closing_parenthesis(href) {
            Closing::Unbalanced => return None,
            Closing::Missing => {}
            Closing::At(end) => {
                let prefix = usize::from(raw.starts_with('!')) + 3 + text.len();
                let tail = take_units(&raw[prefix..], utf16_len(&href[..end]) + 1);
                raw = trim(&raw[..prefix + tail.len()]);
                href = &href[..end];
                title = "";
            }
        }
        href = trim(href);
    }
    let link = Link { href: unescape(href, &INLINE_ANY_PUNCTUATION), title: unescape(title, &INLINE_ANY_PUNCTUATION) };
    Some(Target { raw, text, link })
}

struct EmphasisEnd {
    offset: usize,
    single: bool,
}

fn emphasis_end(cursor: &Cursor) -> Option<EmphasisEnd> {
    let opening = INLINE_EM_STRONG_L_DELIM.find(cursor.rest)?;
    let follows_punctuation = opening.group(1).is_some() || opening.group(3).is_some();
    if !follows_punctuation && opening.group(2).is_none() && opening.group(4).is_none() {
        return None;
    }
    if (opening.group(4).is_some() && cursor.follows_alphanumeric())
        || (follows_punctuation && !cursor.follows_punctuation())
    {
        return None;
    }
    let marker = cursor.rest.as_bytes()[0];
    let width = cursor.rest.bytes().take_while(|byte| *byte == marker).count();
    let inside_run = cursor.previous == Some(char::from(marker));
    let Delimiters { masked, asterisks, underscores, .. } = cursor.delimiters;
    let runs = if marker == b'*' { asterisks } else { underscores };
    let mut open = width;
    let mut skipped = 0;
    for run in runs.after(masked, cursor.offset + width) {
        let length = run.length;
        match run.side {
            Side::Opening => {
                open += length;
                continue;
            }
            Side::Either if !width.is_multiple_of(3) && (width + length).is_multiple_of(3) => {
                skipped += length;
                continue;
            }
            Side::Either if inside_run => return None,
            _ => {}
        }
        if open > length {
            open -= length;
            continue;
        }
        let closing = length.min(open + skipped);
        return Some(EmphasisEnd {
            offset: run.start - cursor.offset + closing,
            single: !width.min(closing).is_multiple_of(2),
        });
    }
    None
}

fn strikethrough_end(cursor: &Cursor) -> Option<(usize, usize)> {
    let opening = INLINE_DEL_L_DELIM.find(cursor.rest)?;
    if opening.group(1).is_some() && !cursor.follows_punctuation() {
        return None;
    }
    let width = cursor.rest.bytes().take_while(|byte| *byte == b'~').count();
    let Delimiters { masked, tildes, .. } = cursor.delimiters;
    let mut open = width;
    for run in tildes.after(masked, cursor.offset + width).iter().filter(|run| run.length == width) {
        if run.side == Side::Opening {
            open += width;
        } else if open > width {
            open -= width;
        } else {
            return Some((run.start - cursor.offset + open, width));
        }
    }
    None
}
