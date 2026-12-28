use std::borrow::Cow;
use std::sync::LazyLock;

use component::Result;
use regress::Regex;

use super::lexer::{LIST_FRAME, Lexer, Link, QUOTE_FRAME, infinite_loop};
use super::rules::{
    BLOCK_BLOCKQUOTE, BLOCK_CODE, BLOCK_DEF, BLOCK_FENCES, BLOCK_HEADING, BLOCK_HR, BLOCK_HTML, BLOCK_LHEADING,
    BLOCK_LIST, BLOCK_PARAGRAPH, BLOCK_TABLE, INLINE_ANY_PUNCTUATION,
};
use super::scan::{
    after_line, collapse_spaces, column_align, ends_with_double_blank_line, expand_tabs, first_checkbox, first_line,
    group, is_blank, is_horizontal_rule, is_task, leading_spaces, list_item, split_cells, starts_bullet, starts_fence,
    starts_heading, starts_html, starts_quote, trim_trailing_blank_lines, unescape, unindent,
};
use super::token::{BlockToken, Blockquote, List, ListItem, Table};
use crate::js_text::{drop_last_units, is_space, skip_units, to_lowercase, trim, utf16_len};

static CODE_INDENT: LazyLock<Regex> = LazyLock::new(|| Regex::with_flags(r"^(?: {1,4}| {0,3}\t)", "m").unwrap());
static QUOTE_MARKER: LazyLock<Regex> = LazyLock::new(|| Regex::with_flags(r"^ {0,3}>[ \t]?", "m").unwrap());

const TAB: &str = "    ";

pub struct Definition {
    pub tag: String,
    pub link: Link,
}

fn trimmed_newlines(text: &str) -> &str {
    text.trim_end_matches('\n')
}

/// Keeps a quoted line that looks like a setext underline from turning the line before it into a heading.
fn indent_underlines(quoted: &str) -> String {
    let is_underline = |line: &str| {
        let line = line.trim_end_matches(' ');
        !line.is_empty() && (line.bytes().all(|byte| byte == b'=') || line.bytes().all(|byte| byte == b'-'))
    };
    let mut lines = quoted.split('\n');
    let mut indented = lines.next().unwrap_or_default().to_owned();
    for line in lines {
        indented.push('\n');
        match unindent(line, 3).filter(|rest| is_underline(rest)) {
            Some(underline) => indented.extend([TAB, underline]),
            None => indented.push_str(line),
        }
    }
    indented
}

fn strip_quote_markers(text: &str) -> String {
    QUOTE_MARKER.replace_all_with(text, |_| String::new())
}

/// regress lets these two match `s` and `k` when ignoring case, which JavaScript only does with the `u` flag.
/// The replacements are as long, so offsets stay valid.
fn without_ascii_folds(text: &str) -> Cow<'_, str> {
    if text.contains(['\u{17f}', '\u{212a}']) {
        Cow::Owned(text.replace('\u{17f}', "\u{142}").replace('\u{212a}', "\u{2122}"))
    } else {
        Cow::Borrowed(text)
    }
}

fn split_quote(lines: &str) -> (&str, Option<&str>) {
    let mut quoted = false;
    let mut offset = 0;
    for line in lines.split('\n') {
        if starts_quote(line, 3) {
            quoted = true;
        } else if quoted {
            return (&lines[..offset - 1], Some(&lines[offset..]));
        }
        offset += line.len() + 1;
    }
    (lines, None)
}

impl Lexer {
    pub(super) fn space(source: &str) -> Option<usize> {
        let mut end = 0;
        loop {
            let rest = &source[end..];
            let content = rest.trim_start_matches([' ', '\t']);
            let blank = rest.len() - content.len();
            if content.starts_with('\n') {
                end += blank + 1;
            } else {
                end += if content.is_empty() { blank } else { 0 };
                return (end > 0).then_some(end);
            }
        }
    }

    pub(super) fn code(source: &str) -> Option<(usize, String)> {
        let found = BLOCK_CODE.find(source)?;
        let raw = trim_trailing_blank_lines(&source[found.range()]);
        Some((raw.len(), CODE_INDENT.replace_all_with(raw, |_| String::new())))
    }

    pub(super) fn fences(source: &str) -> Option<(usize, String)> {
        let found = BLOCK_FENCES.find(source)?;
        let raw = &source[found.range()];
        let text = group(&found, source, 3).unwrap_or_default();
        let content = raw.trim_start_matches(is_space);
        let indent = raw.len() - content.len();
        if indent == 0 || !content.starts_with("```") {
            return Some((raw.len(), text.to_owned()));
        }
        let lines: Vec<_> = text
            .split('\n')
            .map(|line| {
                let indented = line.chars().take_while(|character| is_space(*character)).count() >= indent;
                if indented { skip_units(line, indent) } else { line }
            })
            .collect();
        Some((raw.len(), lines.join("\n")))
    }

    pub(super) fn heading(&mut self, source: &str) -> Option<(usize, BlockToken)> {
        let found = BLOCK_HEADING.find(source)?;
        let mut text = trim(group(&found, source, 2)?);
        if text.ends_with('#') {
            let without_hashes = text.trim_end_matches('#');
            if without_hashes.is_empty() || without_hashes.ends_with(' ') {
                text = trim(without_hashes);
            }
        }
        let depth = found.group(1)?.len();
        let inline = self.inline(text.to_owned());
        Some((trimmed_newlines(&source[found.range()]).len(), BlockToken::Heading { depth, inline }))
    }

    pub(super) fn horizontal_rule(source: &str) -> Option<usize> {
        BLOCK_HR.find(source).map(|found| trimmed_newlines(&source[found.range()]).len())
    }

    pub(super) fn html(source: &str) -> Option<&str> {
        unindent(source, 3).filter(|rest| rest.starts_with('<'))?;
        let found = BLOCK_HTML.find(&without_ascii_folds(source))?;
        Some(trim_trailing_blank_lines(&source[found.range()]))
    }

    pub(super) fn definition(source: &str) -> Option<(usize, Definition)> {
        let found = BLOCK_DEF.find(source)?;
        let href = group(&found, source, 2).unwrap_or_default();
        let href = href
            .strip_prefix('<')
            .and_then(|inner| inner.strip_suffix('>'))
            .filter(|inner| !inner.contains(['\n', '\r', '\u{2028}', '\u{2029}']))
            .unwrap_or(href);
        let title = group(&found, source, 3).map_or("", |quoted| &quoted[1..quoted.len() - 1]);
        let link =
            Link { href: unescape(href, &INLINE_ANY_PUNCTUATION), title: unescape(title, &INLINE_ANY_PUNCTUATION) };
        let tag = collapse_spaces(&to_lowercase(group(&found, source, 1)?));
        Some((trimmed_newlines(&source[found.range()]).len(), Definition { tag, link }))
    }

    pub(super) fn table(&mut self, source: &str) -> Option<(usize, BlockToken)> {
        let found = BLOCK_TABLE.find(source)?;
        let delimiters = group(&found, source, 2).filter(|delimiters| delimiters.contains([':', '|']))?;
        let headers = split_cells(group(&found, source, 1)?);
        let delimiters = delimiters.strip_prefix('|').unwrap_or(delimiters);
        let delimiters = delimiters.trim_end_matches(' ').strip_suffix('|').unwrap_or(delimiters);
        let aligns: Vec<_> = delimiters.split('|').map(column_align).collect();
        if headers.len() != aligns.len() {
            return None;
        }
        let header = headers.into_iter().map(|cell| self.inline(cell)).collect();
        let rows = group(&found, source, 3).filter(|rows| !trim(rows).is_empty()).map(|rows| {
            let last_line = rows.rfind('\n').filter(|offset| is_blank(&rows[offset + 1..]));
            &rows[..last_line.unwrap_or(rows.len())]
        });
        let rows = rows
            .into_iter()
            .flat_map(|rows| rows.split('\n'))
            .map(|row| {
                let mut cells = split_cells(row);
                cells.resize(aligns.len(), String::new());
                cells.into_iter().map(|cell| self.inline(cell)).collect()
            })
            .collect();
        let length = trimmed_newlines(&source[found.range()]).len();
        Some((length, BlockToken::Table(Table { aligns, header, rows })))
    }

    pub(super) fn underlined_heading(&mut self, source: &str) -> Option<(usize, BlockToken)> {
        let found = BLOCK_LHEADING.find(source)?;
        let inline = self.inline(trim(group(&found, source, 1)?).to_owned());
        let depth = if group(&found, source, 2)?.starts_with('=') { 1 } else { 2 };
        Some((trimmed_newlines(&source[found.range()]).len(), BlockToken::Heading { depth, inline }))
    }

    pub(super) fn paragraph(source: &str) -> Option<usize> {
        BLOCK_PARAGRAPH.find(source).map(|found| found.end())
    }

    pub(super) fn blockquote(&mut self, source: &str) -> Result<Option<Blockquote>> {
        let Some(found) = BLOCK_BLOCKQUOTE.find(source) else { return Ok(None) };
        let mut remaining = Some(trimmed_newlines(&source[found.range()]).to_owned());
        let mut quote = Blockquote { raw: String::new(), text: String::new(), tokens: Vec::new() };
        while let Some(lines) = remaining.take() {
            let (current, rest) = split_quote(&lines);
            let text = strip_quote_markers(&indent_underlines(current));
            append_line(&mut quote.raw, current);
            append_line(&mut quote.text, &text);

            let top_level = std::mem::replace(&mut self.top_level, true);
            self.block_tokens(&text, &mut quote.tokens, true)?;
            self.top_level = top_level;

            let Some(rest) = rest else { break };
            match quote.tokens.last_mut() {
                Some(BlockToken::Code { .. }) => break,
                Some(BlockToken::Blockquote(nested)) => {
                    let continued = format!("{}\n{}", nested.raw, strip_quote_markers(rest));
                    let replacement = self
                        .nested(QUOTE_FRAME, |lexer| lexer.blockquote(&continued))?
                        .ok_or_else(|| infinite_loop(&continued))?;
                    quote.raw.push('\n');
                    quote.raw.push_str(rest);
                    replace_tail(&mut quote.text, &nested.text, &replacement.text);
                    *nested = replacement;
                    break;
                }
                Some(BlockToken::List(nested)) => {
                    let continued = format!("{}\n{rest}", nested.raw);
                    let replacement = self.list(&continued)?.ok_or_else(|| infinite_loop(&continued))?;
                    replace_tail(&mut quote.raw, &nested.raw, &replacement.raw);
                    replace_tail(&mut quote.text, &nested.raw, &replacement.raw);
                    remaining = Some(skip_units(&continued, utf16_len(&replacement.raw)).to_owned());
                    *nested = replacement;
                }
                _ => remaining = Some(rest.to_owned()),
            }
        }
        Ok(Some(quote))
    }

    pub(super) fn list(&mut self, source: &str) -> Result<Option<List>> {
        let Some(found) = BLOCK_LIST.find(source) else { return Ok(None) };
        let bullet = trim(group(&found, source, 1).unwrap_or_default());
        let marker = bullet.as_bytes()[bullet.len() - 1];
        let start = (bullet.len() > 1).then(|| bullet[..bullet.len() - 1].parse().unwrap_or_default());
        let mut list = List { raw: String::new(), start, loose: false, items: Vec::new() };
        let mut ends_with_blank_line = false;
        let mut rest = source;
        while let Some((bullet, line)) = list_item(rest, marker).filter(|_| BLOCK_HR.find(rest).is_none()) {
            let (item, next) = scan_item(rest, bullet, line);
            rest = next;
            if !list.loose {
                if ends_with_blank_line {
                    list.loose = true;
                } else if ends_with_double_blank_line(&item.raw) {
                    ends_with_blank_line = true;
                }
            }
            list.raw.push_str(&item.raw);
            list.items.push(item);
        }
        let Some(last) = list.items.last_mut() else { return Ok(None) };
        for text in [&mut last.raw, &mut last.text, &mut list.raw] {
            text.truncate(text.trim_end_matches(is_space).len());
        }
        self.nested(LIST_FRAME, |lexer| lexer.list_items(&mut list))?;
        Ok(Some(list))
    }

    fn list_items(&mut self, list: &mut List) -> Result<()> {
        for item in &mut list.items {
            self.top_level = false;
            self.block_tokens(&item.text, &mut item.tokens, false)?;
            list.loose = list.loose
                || item.tokens.iter().any(
                    |token| matches!(token, BlockToken::Space { raw } if raw.bytes().filter(|byte| *byte == b'\n').count() > 1),
                );
        }
        for item in list.items.iter_mut().filter(|item| item.task) {
            let Some(BlockToken::Paragraph { inline, .. } | BlockToken::Text { inline, .. }) = item.tokens.first()
            else {
                continue;
            };
            self.strip_last_task_marker();
            let Some(checked) = first_checkbox(&item.raw) else { continue };
            if list.loose {
                self.prepend_checkbox(*inline, checked);
            } else {
                item.tokens.insert(0, BlockToken::Checkbox { checked });
            }
        }
        if list.loose {
            for token in list.items.iter_mut().flat_map(|item| &mut item.tokens) {
                if let BlockToken::Text { text, inline } = token {
                    *token = BlockToken::Paragraph { text: std::mem::take(text), inline: *inline };
                }
            }
        }
        Ok(())
    }
}

fn append_line(text: &mut String, line: &str) {
    if !text.is_empty() {
        text.push('\n');
    }
    text.push_str(line);
}

fn replace_tail(text: &mut String, tail: &str, replacement: &str) {
    text.truncate(drop_last_units(text, utf16_len(tail)).len());
    text.push_str(replacement);
}

fn scan_item<'t>(source: &'t str, bullet: &str, first: &'t str) -> (ListItem, &'t str) {
    let mut rest = after_line(source, &source[..bullet.len() + first.len()]);
    let mut raw = source[..source.len() - rest.len()].to_owned();
    let mut line = expand_tabs(first, bullet.len());
    let mut blank = trim(&line).is_empty();
    let mut text = String::new();
    let indent = if blank {
        bullet.len() + 1
    } else {
        let spaces = Some(leading_spaces(&line)).filter(|spaces| *spaces <= 4).unwrap_or(1);
        text.push_str(&line[spaces..]);
        spaces + bullet.len()
    };

    let next = first_line(rest);
    if blank && is_blank(next) {
        raw.push_str(next);
        raw.push('\n');
        rest = after_line(rest, next);
        return (new_item(raw, text), rest);
    }

    let limit = (indent - 1).min(3);
    while !rest.is_empty() {
        let next = first_line(rest);
        if starts_fence(next, limit)
            || starts_heading(next, limit)
            || starts_html(next, limit)
            || starts_quote(next, limit)
            || starts_bullet(next, limit)
            || is_horizontal_rule(next, limit)
        {
            break;
        }
        let expanded = next.replace('\t', TAB);
        let next_blank = trim(next).is_empty();
        let content = skip_units(&expanded, indent);
        let belongs = next_blank || leading_spaces(&expanded) >= indent;
        if !belongs && (blank || ends_paragraph(&line, limit)) {
            break;
        }
        text.push('\n');
        text.push_str(if belongs { content } else { next });
        blank = next_blank;
        raw.push_str(next);
        raw.push('\n');
        rest = after_line(rest, next);
        line = content.to_owned();
    }
    (new_item(raw, text), rest)
}

fn ends_paragraph(line: &str, limit: usize) -> bool {
    let expanded = line.replace('\t', TAB);
    (leading_spaces(&expanded) >= 4 && leading_spaces(&expanded) < expanded.len())
        || starts_fence(line, limit)
        || starts_heading(line, limit)
        || is_horizontal_rule(line, limit)
}

fn new_item(raw: String, text: String) -> ListItem {
    ListItem { task: is_task(&text), raw, text, tokens: Vec::new() }
}
