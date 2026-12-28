use std::borrow::Cow;

use crate::text::{Block, TextBuilder};

pub fn escape_text(out: &mut String, text: &str) {
    escape(out, text, |byte| match byte {
        b'&' => Some("&amp;"),
        b'<' => Some("&lt;"),
        b'>' => Some("&gt;"),
        _ => None,
    });
}

pub fn escape_attribute(out: &mut String, value: &str) {
    escape(out, value, |byte| match byte {
        b'&' => Some("&amp;"),
        b'"' => Some("&quot;"),
        _ => None,
    });
}

fn escape(out: &mut String, text: &str, entity: fn(u8) -> Option<&'static str>) {
    out.reserve(text.len());
    let bytes = text.as_bytes();
    let mut copied = 0;
    for (offset, byte) in bytes.iter().enumerate() {
        let (replacement, width) = match entity(*byte) {
            Some(replacement) => (replacement, 1),
            None if *byte == 0xc2 && bytes[offset + 1] == 0xa0 => ("&nbsp;", 2),
            None => continue,
        };
        out.push_str(&text[copied..offset]);
        out.push_str(replacement);
        copied = offset + width;
    }
    out.push_str(&text[copied..]);
}

fn normalize<'t>(value: &'t str, null: &str) -> Cow<'t, str> {
    if value.bytes().any(|byte| matches!(byte, b'\r' | b'\0')) {
        Cow::Owned(value.replace("\r\n", "\n").replace('\r', "\n").replace('\0', null))
    } else {
        Cow::Borrowed(value)
    }
}

pub struct Document {
    html: String,
    text: TextBuilder,
}

impl Document {
    pub fn new() -> Self {
        Self { html: String::with_capacity(16 * 1024), text: TextBuilder::new() }
    }

    pub fn finish(self) -> (String, String) {
        (self.html, self.text.finish())
    }

    pub fn into_html(self) -> String {
        self.html
    }

    pub fn markup(&mut self, markup: &str) {
        self.html.push_str(markup);
    }

    pub fn hidden_text(&mut self, text: &str) {
        escape_text(&mut self.html, &normalize(text, ""));
    }

    pub fn text(&mut self, text: &str) {
        let text = normalize(text, "");
        escape_text(&mut self.html, &text);
        self.text.inline(&text);
    }

    pub fn space(&mut self) {
        self.text(" ");
    }

    pub fn line_break(&mut self) {
        self.markup("<br>");
        self.text.line_break();
    }

    pub fn horizontal_line(&mut self, style: &str) {
        self.open_tag("hr", "", style);
        self.text.horizontal_line();
    }

    pub fn block(&mut self, tag: &str, attributes: &str, style: &str, block: Block, content: impl FnOnce(&mut Self)) {
        self.open_tag(tag, attributes, style);
        self.text.open(block);
        content(self);
        self.text.close();
        self.close_tag(tag);
    }

    pub fn link(&mut self, href: &str, style: &str, content: impl FnOnce(&mut Self)) {
        let href = normalize(href, "\u{fffd}");
        self.markup("<a href=\"");
        escape_attribute(&mut self.html, &href);
        self.markup("\" target=\"_blank\" style=\"");
        self.markup(style);
        self.markup("\">");
        self.text.open_link();
        content(self);
        self.text.close_link(&href);
        self.close_tag("a");
    }

    fn open_tag(&mut self, tag: &str, attributes: &str, style: &str) {
        for part in ["<", tag, attributes] {
            self.markup(part);
        }
        if !style.is_empty() {
            for part in [" style=\"", style, "\""] {
                self.markup(part);
            }
        }
        self.markup(">");
    }

    fn close_tag(&mut self, tag: &str) {
        for part in ["</", tag, ">"] {
            self.markup(part);
        }
    }
}
