use regress::{Match, Regex};

use crate::js_text::{is_space, trim};

pub fn is_blank(line: &str) -> bool {
    line.bytes().all(|byte| matches!(byte, b' ' | b'\t'))
}

pub fn first_line(text: &str) -> &str {
    text.split('\n').next().unwrap_or_default()
}

pub fn after_line<'t>(text: &'t str, line: &str) -> &'t str {
    text.get(line.len() + 1..).unwrap_or_default()
}

pub fn leading_spaces(text: &str) -> usize {
    text.bytes().take_while(|byte| *byte == b' ').count()
}

pub fn unindent(text: &str, limit: usize) -> Option<&str> {
    let spaces = leading_spaces(text);
    (spaces <= limit).then(|| &text[spaces..])
}

pub fn starts_fence(line: &str, limit: usize) -> bool {
    unindent(line, limit).is_some_and(|rest| rest.starts_with("```") || rest.starts_with("~~~"))
}

pub fn starts_heading(line: &str, limit: usize) -> bool {
    unindent(line, limit).is_some_and(|rest| rest.starts_with('#'))
}

pub fn starts_quote(line: &str, limit: usize) -> bool {
    unindent(line, limit).is_some_and(|rest| rest.starts_with('>'))
}

pub fn starts_html(line: &str, limit: usize) -> bool {
    let Some(rest) = unindent(line, limit).and_then(|rest| rest.strip_prefix('<')) else { return false };
    rest.starts_with("!--")
        || (rest.starts_with(|character: char| character.is_ascii_alphabetic())
            && rest.split(['\r', '\u{2028}', '\u{2029}']).next().is_some_and(|rest| rest[1..].contains('>')))
}

pub fn is_horizontal_rule(line: &str, limit: usize) -> bool {
    let Some(rest) = unindent(line, limit) else { return false };
    let Some(marker @ (b'-' | b'_' | b'*')) = rest.bytes().next() else { return false };
    rest.bytes().all(|byte| byte == marker || byte == b' ') && rest.bytes().filter(|byte| *byte == marker).count() >= 3
}

pub fn starts_bullet(line: &str, limit: usize) -> bool {
    let Some(rest) = unindent(line, limit) else { return false };
    let after = match rest.bytes().next() {
        Some(b'*' | b'+' | b'-') => &rest[1..],
        _ => match ordered_marker(rest) {
            Some(width) => &rest[width..],
            None => return false,
        },
    };
    after.is_empty() || after.starts_with([' ', '\t'])
}

fn ordered_marker(text: &str) -> Option<usize> {
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    let delimited = matches!(text.as_bytes().get(digits), Some(b'.' | b')'));
    ((1..=9).contains(&digits) && delimited).then_some(digits + 1)
}

pub fn list_item(text: &str, marker: u8) -> Option<(&str, &str)> {
    let rest = unindent(text, 3)?;
    let width = match marker {
        b'.' | b')' => ordered_marker(rest).filter(|width| rest.as_bytes()[width - 1] == marker)?,
        _ => rest.as_bytes().first().filter(|byte| **byte == marker).map(|_| 1)?,
    };
    let (bullet, rest) = text.split_at(text.len() - rest.len() + width);
    let line = first_line(rest);
    (line.is_empty() || line.starts_with([' ', '\t'])).then_some((bullet, line))
}

pub fn task_marker(text: &str) -> Option<usize> {
    let after = ["[ ]", "[x]", "[X]"].iter().find_map(|marker| text.strip_prefix(marker))?;
    let spaces = leading_spaces(after);
    (spaces > 0).then_some(3 + spaces)
}

pub fn is_task(text: &str) -> bool {
    task_marker(text).is_some_and(|width| text[width..].starts_with(|character| !is_space(character)))
}

pub fn first_checkbox(text: &str) -> Option<bool> {
    let offset = ["[ ]", "[x]", "[X]"].iter().filter_map(|marker| text.find(marker)).min()?;
    Some(!text[offset..].starts_with("[ ]"))
}

pub fn ends_with_double_blank_line(text: &str) -> bool {
    let strip = |text: &str| Some(text.trim_end_matches([' ', '\t']).strip_suffix('\n')?.len());
    strip(text).and_then(|end| strip(&text[..end])).is_some()
}

pub fn expand_tabs(line: &str, start: usize) -> String {
    let mut column = start;
    let mut expanded = String::with_capacity(line.len());
    for character in line.chars() {
        if character == '\t' {
            let added = 4 - column % 4;
            expanded.extend(std::iter::repeat_n(' ', added));
            column += added;
        } else {
            expanded.push(character);
            column += 1;
        }
    }
    expanded
}

pub fn trim_trailing_blank_lines(text: &str) -> &str {
    let mut end = text.len();
    let mut blank = 0;
    for line in text.rsplit('\n') {
        if !is_blank(line) {
            break;
        }
        blank += 1;
        end = end.saturating_sub(line.len() + 1);
    }
    if blank < 2 { text } else { &text[..end] }
}

pub fn split_cells(row: &str) -> Vec<String> {
    let mut cells = Vec::new();
    let mut start = 0;
    let mut backslashes = 0;
    for (offset, byte) in row.bytes().enumerate() {
        if byte == b'|' && backslashes % 2 == 0 {
            cells.push(&row[start..offset]);
            start = offset + 1;
        }
        backslashes = if byte == b'\\' { backslashes + 1 } else { 0 };
    }
    cells.push(&row[start..]);
    if trim(cells[0]).is_empty() {
        cells.remove(0);
    }
    if cells.last().is_some_and(|cell| trim(cell).is_empty()) {
        cells.pop();
    }
    cells.into_iter().map(|cell| trim(cell).replace("\\|", "|")).collect()
}

pub fn column_align(delimiter: &str) -> Option<&'static str> {
    let dashes = delimiter.trim_matches(' ');
    match (dashes.starts_with(':'), dashes.ends_with(':')) {
        (true, true) => Some("center"),
        (true, false) => Some("left"),
        (false, true) => Some("right"),
        (false, false) => None,
    }
}

pub enum Closing {
    Missing,
    Unbalanced,
    At(usize),
}

pub fn closing_parenthesis(text: &str) -> Closing {
    if !text.contains(')') {
        return Closing::Missing;
    }
    let mut level = 0usize;
    let mut characters = text.char_indices();
    while let Some((offset, character)) = characters.next() {
        match character {
            '\\' => {
                characters.next();
            }
            '(' => level += 1,
            ')' if level == 0 => return Closing::At(offset),
            ')' => level -= 1,
            _ => {}
        }
    }
    if level > 0 { Closing::Unbalanced } else { Closing::Missing }
}

pub fn group<'t>(found: &Match, text: &'t str, index: usize) -> Option<&'t str> {
    found.group(index).map(|range| &text[range])
}

pub fn unescape(text: &str, rule: &Regex) -> String {
    rule.replace_all_with(text, |found| text[found.group(1).unwrap_or_default()].to_owned())
}

pub fn collapse_spaces(text: &str) -> String {
    let mut collapsed = String::with_capacity(text.len());
    let mut in_space = false;
    for character in text.chars() {
        let space = is_space(character);
        if !space {
            collapsed.push(character);
        } else if !in_space {
            collapsed.push(' ');
        }
        in_space = space;
    }
    collapsed
}
