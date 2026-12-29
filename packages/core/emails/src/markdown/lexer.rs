use std::collections::HashMap;

use component::{Error, Result};

use super::token::{BlockToken, InlineId, InlineToken};

const REPORT: &str = "\nPlease report this to https://github.com/markedjs/marked.";

/// Nesting that exhausts Node's default stack, measured per kind on the original.
const STACK: usize = 100_000;
pub const QUOTE_FRAME: usize = 47;
pub const LIST_FRAME: usize = 94;
pub const INLINE_FRAME: usize = 35;

/// One regress search takes close to 192 KiB of stack when built with full debug information.
const STACK_RED_ZONE: usize = 512 * 1024;
const STACK_SEGMENT: usize = 2 * 1024 * 1024;

pub fn with_stack<T>(run: impl FnOnce() -> T) -> T {
    stacker::maybe_grow(STACK_RED_ZONE, STACK_SEGMENT, run)
}

#[derive(Clone, Debug)]
pub struct Link {
    pub href: String,
    pub title: String,
}

#[derive(Debug, Default)]
struct Slot {
    source: String,
    tokens: Vec<InlineToken>,
}

#[derive(Default)]
pub struct Lexer {
    pub links: HashMap<String, Link>,
    slots: Vec<Slot>,
    queue: Vec<InlineId>,
    pub top_level: bool,
    pub in_link: bool,
    pub in_raw_block: bool,
    pub link_emitted: bool,
    stack: usize,
}

pub struct Lexed {
    pub blocks: Vec<BlockToken>,
    slots: Vec<Slot>,
}

impl Lexed {
    pub fn inline(&self, id: InlineId) -> &[InlineToken] {
        &self.slots[id].tokens
    }
}

pub fn lex(source: &str) -> Result<Lexed> {
    let mut lexer = Lexer { top_level: true, ..Lexer::default() };
    let source = source.replace("\r\n", "\n").replace('\r', "\n");
    let mut blocks = Vec::new();
    lexer.block_tokens(&source, &mut blocks, false)?;
    for id in std::mem::take(&mut lexer.queue) {
        let Slot { source, mut tokens } = std::mem::take(&mut lexer.slots[id]);
        lexer.inline_tokens(&source, &mut tokens)?;
        lexer.slots[id].tokens = tokens;
    }
    Ok(Lexed { blocks, slots: lexer.slots })
}

pub fn infinite_loop(source: &str) -> Error {
    let unit = source.encode_utf16().next().unwrap_or_default();
    Error::plain(format!("Infinite loop on byte: {unit}{REPORT}"))
}

impl Lexer {
    pub fn nested<T>(&mut self, frame: usize, run: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        if self.stack + frame > STACK {
            return Err(Error::new("RangeError", format!("Maximum call stack size exceeded{REPORT}")));
        }
        self.stack += frame;
        let result = with_stack(|| run(self));
        self.stack -= frame;
        result
    }

    pub fn inline(&mut self, source: String) -> InlineId {
        self.slots.push(Slot { source, tokens: Vec::new() });
        self.queue.push(self.slots.len() - 1);
        self.slots.len() - 1
    }

    pub fn prepend_checkbox(&mut self, id: InlineId, checked: bool) {
        self.slots[id].tokens.insert(0, InlineToken::Checkbox { checked });
    }

    /// marked strips the marker of the last queued task, which need not be the item it is working on.
    pub fn strip_last_task_marker(&mut self) {
        for id in self.queue.iter().rev() {
            let source = &mut self.slots[*id].source;
            if super::scan::is_task(source) {
                source.drain(..super::scan::task_marker(source).unwrap_or_default());
                return;
            }
        }
    }

    fn continue_last_text(&mut self, tokens: &mut [BlockToken], addition: &str) -> bool {
        let Some(BlockToken::Paragraph { text, .. } | BlockToken::Text { text, .. }) = tokens.last_mut() else {
            return false;
        };
        text.push('\n');
        text.push_str(addition);
        if let Some(id) = self.queue.last() {
            self.slots[*id].source.clone_from(text);
        }
        true
    }

    pub fn block_tokens(
        &mut self,
        source: &str,
        tokens: &mut Vec<BlockToken>,
        mut last_paragraph_clipped: bool,
    ) -> Result<()> {
        let mut rest = source;
        let mut previous_length = usize::MAX;
        while !rest.is_empty() {
            if rest.len() >= previous_length {
                return Err(infinite_loop(rest));
            }
            previous_length = rest.len();
            let after = |length: usize| &rest[length..];

            if let Some(length) = Self::space(rest) {
                match tokens.last_mut() {
                    Some(last) if length == 1 => last.append_newline(),
                    _ => tokens.push(BlockToken::Space { raw: rest[..length].to_owned() }),
                }
                rest = after(length);
                continue;
            }
            if let Some((length, text)) = Self::code(rest) {
                if !self.continue_last_text(tokens, &text) {
                    tokens.push(BlockToken::Code { text });
                }
                rest = after(length);
                continue;
            }
            if let Some((length, token)) = self.container(rest)? {
                rest = after(length);
                tokens.push(token);
                continue;
            }
            if let Some((length, definition)) = Self::definition(rest) {
                if !self.continue_last_text(tokens, &rest[..length])
                    && let std::collections::hash_map::Entry::Vacant(entry) = self.links.entry(definition.tag)
                {
                    entry.insert(definition.link);
                    tokens.push(BlockToken::Definition);
                }
                rest = after(length);
                continue;
            }
            if let Some((length, token)) = self.table(rest) {
                rest = after(length);
                tokens.push(token);
                continue;
            }
            if let Some((length, token)) = self.underlined_heading(rest) {
                rest = after(length);
                tokens.push(token);
                continue;
            }
            if self.top_level
                && let Some(length) = Self::paragraph(rest)
            {
                let text = &rest[..length];
                let clipped = std::mem::take(&mut last_paragraph_clipped);
                let continued = clipped
                    && matches!(tokens.last(), Some(BlockToken::Paragraph { .. }))
                    && self.continue_last_text(tokens, text);
                if !continued {
                    let inline = self.inline(text.to_owned());
                    tokens.push(BlockToken::Paragraph { text: text.to_owned(), inline });
                }
                rest = after(length);
                continue;
            }
            let text = super::scan::first_line(rest);
            if text.is_empty() {
                return Err(infinite_loop(rest));
            }
            let continued =
                matches!(tokens.last(), Some(BlockToken::Text { .. })) && self.continue_last_text(tokens, text);
            if !continued {
                let inline = self.inline(text.to_owned());
                tokens.push(BlockToken::Text { text: text.to_owned(), inline });
            }
            rest = after(text.len());
        }
        self.top_level = true;
        Ok(())
    }

    fn container(&mut self, source: &str) -> Result<Option<(usize, BlockToken)>> {
        if let Some((length, text)) = Self::fences(source) {
            return Ok(Some((length, BlockToken::Code { text })));
        }
        if let Some(found) = self.heading(source) {
            return Ok(Some(found));
        }
        if let Some(length) = Self::horizontal_rule(source) {
            return Ok(Some((length, BlockToken::HorizontalRule)));
        }
        if let Some(quote) = self.nested(QUOTE_FRAME, |lexer| lexer.blockquote(source))? {
            return Ok(Some((raw_length(source, &quote.raw), BlockToken::Blockquote(quote))));
        }
        if let Some(list) = self.list(source)? {
            return Ok(Some((raw_length(source, &list.raw), BlockToken::List(list))));
        }
        Ok(Self::html(source).map(|text| (text.len(), BlockToken::Html { text: text.to_owned() })))
    }
}

/// `src.substring(token.raw.length)`: the raw text of a merged token need not be a prefix of the source.
fn raw_length(source: &str, raw: &str) -> usize {
    source.len() - crate::js_text::skip_units(source, crate::js_text::utf16_len(raw)).len()
}

impl BlockToken {
    fn append_newline(&mut self) {
        match self {
            Self::Space { raw } => raw.push('\n'),
            Self::Blockquote(quote) => quote.raw.push('\n'),
            Self::List(list) => list.raw.push('\n'),
            _ => {}
        }
    }
}
