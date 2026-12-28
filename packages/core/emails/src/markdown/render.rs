use std::fmt::Write;

use super::lexer::{Lexed, with_stack};
use super::token::{BlockToken, InlineId, InlineToken, List, Table};
use crate::js_text::trim;

pub mod class {
    pub const HEADINGS: [&str; 3] = [
        "mt-8 mb-4 text-2xl font-semibold text-dark",
        "mt-8 mb-3 text-xl font-semibold text-dark",
        "mt-6 mb-2 text-lg font-semibold text-dark",
    ];
    pub const PARAGRAPH: &str = "my-4 text-base leading-6 text-dark";
    pub const BUTTON: &str =
        "my-2 inline-block rounded-lg bg-primary px-6 py-3 text-base font-medium text-white no-underline";
    pub const LINK: &str = "text-primary underline";
    pub const IMAGE: &str = "my-4 max-w-full rounded-lg";
    pub const STRONG: &str = "font-semibold";
    pub const EMPHASIS: &str = "italic";
    pub const STRIKETHROUGH: &str = "line-through";
    pub const CODE: &str = "rounded bg-neutral-100 px-1 font-mono text-sm";
    pub const CODE_BLOCK: &str =
        "my-4 overflow-x-auto rounded-lg bg-neutral-100 p-4 font-mono text-sm leading-5 text-dark";
    pub const QUOTE: &str = "my-4 border-0 border-l-4 border-solid border-neutral-300 pl-4 text-subtle";
    pub const RULE: &str = "my-6 border-0 border-t border-solid border-neutral-200";
    pub const LIST: &str = "my-4 pl-6 text-base leading-6 text-dark";
    pub const ITEM: &str = "my-1";
    pub const TABLE: &str = "my-4 w-full border-collapse";
    pub const CELL: &str = "border border-solid border-neutral-200 px-3 py-2 text-left text-sm";
    pub const HEADER_CELL: &str = "border border-solid border-neutral-200 px-3 py-2 text-left text-sm font-semibold";
    pub const FOOTER: &str = "text-center text-xs text-muted";
    pub const FOOTER_LINK: &str = "text-muted underline";
    pub const FOOTER_RULE: &str = "mt-8 border-neutral-200";
}

fn entity(character: char) -> Option<&'static str> {
    match character {
        '&' => Some("&amp;"),
        '<' => Some("&lt;"),
        '>' => Some("&gt;"),
        '"' => Some("&quot;"),
        '\'' => Some("&#39;"),
        _ => None,
    }
}

pub fn escape_html(out: &mut String, text: &str) {
    escape(out, text, |_| false);
}

fn escape(out: &mut String, text: &str, keeps_ampersand: impl Fn(&str) -> bool) {
    let mut copied = 0;
    for (offset, special) in text.match_indices(['&', '<', '>', '"', '\'']) {
        let after = offset + 1;
        if special == "&" && keeps_ampersand(&text[after..]) {
            continue;
        }
        out.push_str(&text[copied..offset]);
        out.push_str(special.chars().next().and_then(entity).unwrap_or(special));
        copied = after;
    }
    out.push_str(&text[copied..]);
}

fn completes_entity(rest: &str) -> bool {
    let run = |text: &str, accepts: fn(&u8) -> bool, limit: usize| {
        let length = text.bytes().take_while(accepts).count();
        (1..=limit).contains(&length) && text[length..].starts_with(';')
    };
    match rest.strip_prefix('#') {
        Some(number) => {
            run(number, u8::is_ascii_digit, 7)
                || number.strip_prefix(['x', 'X']).is_some_and(|digits| run(digits, u8::is_ascii_hexdigit, 6))
        }
        None => run(rest, |byte| byte.is_ascii_alphanumeric() || *byte == b'_', usize::MAX),
    }
}

fn is_safe_url(url: &str) -> bool {
    ["http:", "https:", "mailto:"]
        .iter()
        .any(|scheme| url.get(..scheme.len()).is_some_and(|start| start.eq_ignore_ascii_case(scheme)))
}

pub struct Renderer<'l, F> {
    lexed: &'l Lexed,
    rewrite_url: F,
    out: String,
}

pub fn render<F: Fn(&str) -> String>(lexed: &Lexed, rewrite_url: F) -> String {
    let mut renderer = Renderer { lexed, rewrite_url, out: String::new() };
    renderer.blocks(&lexed.blocks);
    renderer.out
}

impl<F: Fn(&str) -> String> Renderer<'_, F> {
    fn open(&mut self, tag: &str, class: &str) {
        for part in ["<", tag, " class=\"", class, "\">"] {
            self.out.push_str(part);
        }
    }

    fn close(&mut self, tag: &str) {
        for part in ["</", tag, ">"] {
            self.out.push_str(part);
        }
    }

    fn element(&mut self, tag: &str, class: &str, content: impl FnOnce(&mut Self)) {
        self.open(tag, class);
        content(self);
        self.close(tag);
    }

    fn blocks(&mut self, tokens: &[BlockToken]) {
        with_stack(|| tokens.iter().for_each(|token| self.block(token)));
    }

    fn block(&mut self, token: &BlockToken) {
        match token {
            BlockToken::Space { .. } | BlockToken::Definition => {}
            BlockToken::Code { text } => {
                self.open("pre", class::CODE_BLOCK);
                self.out.push_str("<code>");
                escape_html(&mut self.out, text);
                self.out.push_str("</code></pre>");
            }
            BlockToken::Heading { depth, inline } => {
                let level = (*depth).min(3);
                self.element(["h1", "h2", "h3"][level - 1], class::HEADINGS[level - 1], |out| out.slot(*inline));
            }
            BlockToken::HorizontalRule => self.void("<hr", class::RULE),
            BlockToken::Blockquote(quote) => self.element("blockquote", class::QUOTE, |out| out.blocks(&quote.tokens)),
            BlockToken::List(list) => self.list(list),
            BlockToken::Html { text } => escape_html(&mut self.out, text),
            BlockToken::Table(table) => self.table(table),
            BlockToken::Paragraph { inline, .. } => self.element("p", class::PARAGRAPH, |out| out.slot(*inline)),
            BlockToken::Text { inline, .. } => self.slot(*inline),
            BlockToken::Checkbox { checked } => self.checkbox(*checked),
        }
    }

    fn void(&mut self, start: &str, class: &str) {
        for part in [start, " class=\"", class, "\" />"] {
            self.out.push_str(part);
        }
    }

    fn checkbox(&mut self, checked: bool) {
        self.out.push_str(if checked { "&#9745; " } else { "&#9744; " });
    }

    fn list(&mut self, list: &List) {
        let tag = if list.start.is_some() { "ol" } else { "ul" };
        self.out.push('<');
        self.out.push_str(tag);
        if let Some(start) = list.start.filter(|start| *start != 1) {
            let _ = write!(self.out, " start=\"{start}\"");
        }
        for part in [" class=\"", class::LIST, "\">"] {
            self.out.push_str(part);
        }
        for item in &list.items {
            self.element("li", class::ITEM, |out| out.blocks(&item.tokens));
        }
        self.close(tag);
    }

    fn table(&mut self, table: &Table) {
        self.open("table", class::TABLE);
        self.out.push_str("<thead>");
        self.row(table, &table.header, "th", class::HEADER_CELL);
        self.out.push_str("</thead><tbody>");
        for row in &table.rows {
            self.row(table, row, "td", class::CELL);
        }
        self.out.push_str("</tbody></table>");
    }

    fn row(&mut self, table: &Table, cells: &[InlineId], tag: &str, class: &str) {
        self.out.push_str("<tr>");
        for (cell, align) in cells.iter().zip(&table.aligns) {
            self.out.push('<');
            self.out.push_str(tag);
            if let Some(align) = align {
                for part in [" align=\"", align, "\""] {
                    self.out.push_str(part);
                }
            }
            for part in [" class=\"", class, "\">"] {
                self.out.push_str(part);
            }
            self.slot(*cell);
            self.close(tag);
        }
        self.out.push_str("</tr>");
    }

    fn slot(&mut self, id: InlineId) {
        self.inlines(self.lexed.inline(id));
    }

    fn inlines(&mut self, tokens: &[InlineToken]) {
        with_stack(|| tokens.iter().for_each(|token| self.inline(token)));
    }

    fn inline(&mut self, token: &InlineToken) {
        match token {
            InlineToken::Text { text, verbatim: true } => self.out.push_str(text),
            InlineToken::Text { text, .. } | InlineToken::Escape { text } => {
                escape(&mut self.out, text, completes_entity);
            }
            InlineToken::Html { text } => escape_html(&mut self.out, text),
            InlineToken::Link { href, title, tokens } => self.link(href, title, tokens),
            InlineToken::Image { href, title, text } => {
                self.out.push_str("<img src=\"");
                self.url(href);
                self.out.push_str("\" alt=\"");
                escape_html(&mut self.out, text);
                self.out.push('"');
                self.title(title);
                self.void("", class::IMAGE);
            }
            InlineToken::Strong(tokens) => self.element("strong", class::STRONG, |out| out.inlines(tokens)),
            InlineToken::Emphasis(tokens) => self.element("em", class::EMPHASIS, |out| out.inlines(tokens)),
            InlineToken::Strikethrough(tokens) => {
                self.element("del", class::STRIKETHROUGH, |out| out.inlines(tokens));
            }
            InlineToken::Code { text } => self.element("code", class::CODE, |out| escape_html(&mut out.out, text)),
            InlineToken::Break => self.out.push_str("<br>"),
            InlineToken::Checkbox { checked } => self.checkbox(*checked),
        }
    }

    fn link(&mut self, href: &str, title: &str, tokens: &[InlineToken]) {
        self.out.push_str("<a href=\"");
        self.url(href);
        self.out.push('"');
        let class = if title == "button" {
            class::BUTTON
        } else {
            self.title(title);
            class::LINK
        };
        for part in [" class=\"", class, "\">"] {
            self.out.push_str(part);
        }
        self.inlines(tokens);
        self.close("a");
    }

    fn title(&mut self, title: &str) {
        if !title.is_empty() {
            self.out.push_str(" title=\"");
            escape_html(&mut self.out, title);
            self.out.push('"');
        }
    }

    fn url(&mut self, href: &str) {
        let rewritten = (self.rewrite_url)(trim(href));
        if is_safe_url(&rewritten) {
            escape_html(&mut self.out, &rewritten);
        } else {
            self.out.push('#');
        }
    }
}
