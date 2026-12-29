use super::entities;

pub struct Attribute {
    pub name: String,
    pub value: String,
}

pub trait Sink {
    fn text(&mut self, text: &str);
    fn open(&mut self, name: &str, attributes: Vec<Attribute>, self_closing: bool);
    fn close(&mut self, name: &str);
    fn other(&mut self);
}

/// Reads HTML as htmlparser2 does, which knows no tree construction rules and only these raw elements.
const RAW: [&str; 5] = ["script", "style", "title", "textarea", "xmp"];

fn is_space(byte: u8) -> bool {
    matches!(byte, b' ' | b'\n' | b'\t' | b'\x0c' | b'\r')
}

fn ends_name(byte: u8) -> bool {
    matches!(byte, b'/' | b'>') || is_space(byte)
}

pub fn tokenize(html: &str, sink: &mut impl Sink) {
    let mut tokenizer = Tokenizer { html, bytes: html.as_bytes(), start: 0, index: 0 };
    while tokenizer.step(sink).is_some() {}
    if tokenizer.start < html.len() {
        sink.text(&html[tokenizer.start..]);
    }
}

struct Tokenizer<'h> {
    html: &'h str,
    bytes: &'h [u8],
    /// Where the text not yet handed over starts; the end of the input once an unfinished tag dropped it.
    start: usize,
    index: usize,
}

impl Tokenizer<'_> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.index).copied()
    }

    fn find(&self, accepts: impl Fn(u8) -> bool) -> Option<usize> {
        self.bytes[self.index..].iter().position(|byte| accepts(*byte)).map(|offset| self.index + offset)
    }

    fn skip_spaces(&mut self) {
        while self.peek().is_some_and(is_space) {
            self.index += 1;
        }
    }

    fn drop_unfinished(&mut self) {
        self.start = self.bytes.len();
    }

    fn flush(&mut self, end: usize, sink: &mut impl Sink) {
        if self.start < end {
            sink.text(&self.html[self.start..end]);
        }
    }

    fn resume_text(&mut self, index: usize) {
        self.index = index;
        self.start = index;
    }

    fn entity(&mut self, sink: &mut impl Sink) {
        let Some(entity) = entities::decode(&self.html[self.index..], false) else {
            self.index += 1;
            return;
        };
        self.flush(self.index, sink);
        sink.text(&entity.decoded);
        self.resume_text(self.index + entity.length);
    }

    fn step(&mut self, sink: &mut impl Sink) -> Option<()> {
        self.index = self.find(|byte| matches!(byte, b'<' | b'&'))?;
        if self.bytes[self.index] == b'&' {
            self.entity(sink);
            return Some(());
        }
        self.flush(self.index, sink);
        self.start = self.index;
        self.index += 1;
        match self.peek()? {
            b'!' => self.declaration(sink),
            b'?' => {
                self.index += 1;
                self.instruction(sink)
            }
            b'/' => {
                self.index += 1;
                self.closing_tag(sink)
            }
            byte if byte.is_ascii_alphabetic() => self.opening_tag(sink),
            _ => Some(()),
        }
    }

    fn instruction(&mut self, sink: &mut impl Sink) -> Option<()> {
        self.start = self.index;
        self.index = self.find(|byte| byte == b'>')?;
        self.end_other(self.index + 1, sink)
    }

    fn end_other(&mut self, end: usize, sink: &mut impl Sink) -> Option<()> {
        sink.other();
        self.resume_text(end);
        Some(())
    }

    fn declaration(&mut self, sink: &mut impl Sink) -> Option<()> {
        self.index += 1;
        self.start = self.index;
        let rest = &self.html[self.index..];
        if let Some(comment) = rest.strip_prefix("--") {
            let content = self.index + 2;
            let dashes = comment.len() - comment.trim_start_matches('-').len();
            let length = match comment[dashes..].starts_with('>') {
                true => Some(dashes + 1),
                false => comment.find("-->").map(|offset| offset + 3),
            };
            return self.end_other(content + length.unwrap_or(comment.len()), sink);
        }
        if let Some(section) = rest.strip_prefix("[CDATA[") {
            let length = section.find("]]>").map_or(section.len(), |offset| offset + 3);
            return self.end_other(self.index + rest.len() - section.len() + length, sink);
        }
        let skipped = match rest.as_bytes().first()? {
            b'[' => 1,
            b'-' => 1 + rest[1..].chars().next()?.len_utf8(),
            _ => rest.chars().next()?.len_utf8(),
        };
        self.index += skipped;
        self.index = self.find(|byte| byte == b'>')?;
        self.end_other(self.index + 1, sink)
    }

    fn closing_tag(&mut self, sink: &mut impl Sink) -> Option<()> {
        self.skip_spaces();
        match self.peek()? {
            b'>' => {
                self.index += 1;
                Some(())
            }
            byte if byte.is_ascii_alphabetic() => self.end_closing_tag(sink),
            _ => self.instruction(sink),
        }
    }

    fn end_closing_tag(&mut self, sink: &mut impl Sink) -> Option<()> {
        self.start = self.index;
        let Some(end) = self.find(|byte| byte == b'>' || is_space(byte)) else {
            self.drop_unfinished();
            return None;
        };
        sink.close(&self.html[self.start..end]);
        self.index = end;
        let after = self.find(|byte| byte == b'>').map(|end| end + 1);
        self.resume_text(after.unwrap_or(self.bytes.len()));
        after.map(|_| ())
    }

    fn opening_tag(&mut self, sink: &mut impl Sink) -> Option<()> {
        let start = self.index;
        let Some((name_end, attributes, self_closing)) = self.tag_parts() else {
            self.drop_unfinished();
            return None;
        };
        let name = &self.html[start..name_end];
        sink.open(name, attributes, self_closing);
        self.resume_text(self.index);
        match RAW.iter().find(|raw| !self_closing && raw.eq_ignore_ascii_case(name)) {
            Some(raw) => self.raw_text(raw, sink),
            None => Some(()),
        }
    }

    fn tag_parts(&mut self) -> Option<(usize, Vec<Attribute>, bool)> {
        self.index = self.find(ends_name)?;
        let name_end = self.index;
        let mut attributes = Vec::new();
        let mut follows_slash = false;
        loop {
            self.skip_spaces();
            match self.peek()? {
                b'>' => {
                    self.index += 1;
                    return Some((name_end, attributes, follows_slash));
                }
                b'/' => {
                    self.index += 1;
                    follows_slash = true;
                }
                _ => {
                    follows_slash = false;
                    attributes.push(self.attribute()?);
                }
            }
        }
    }

    fn attribute(&mut self) -> Option<Attribute> {
        let start = self.index;
        self.index += 1;
        self.index = self.find(|byte| byte == b'=' || ends_name(byte))?;
        let name = crate::js_text::to_lowercase(&self.html[start..self.index]);
        self.skip_spaces();
        if self.peek()? != b'=' {
            return Some(Attribute { name, value: String::new() });
        }
        self.index += 1;
        self.skip_spaces();
        let value = match self.peek()? {
            quote @ (b'"' | b'\'') => {
                self.index += 1;
                let value = self.attribute_value(|byte| byte == quote)?;
                self.index += 1;
                value
            }
            _ => self.attribute_value(|byte| byte == b'>' || is_space(byte))?,
        };
        Some(Attribute { name, value })
    }

    fn attribute_value(&mut self, ends: impl Fn(u8) -> bool) -> Option<String> {
        let mut value = String::new();
        let mut copied = self.index;
        loop {
            self.index = self.find(|byte| byte == b'&' || ends(byte))?;
            if self.bytes[self.index] != b'&' {
                value.push_str(&self.html[copied..self.index]);
                return Some(value);
            }
            match entities::decode(&self.html[self.index..], true) {
                Some(entity) => {
                    value.push_str(&self.html[copied..self.index]);
                    value.push_str(&entity.decoded);
                    self.index += entity.length;
                    copied = self.index;
                }
                None => self.index += 1,
            }
        }
    }

    /// The end tag is matched on `byte | 0x20`, so some control characters pass for its punctuation.
    fn raw_text(&mut self, name: &str, sink: &mut impl Sink) -> Option<()> {
        let end_tag = [b"</", name.as_bytes()].concat();
        let decodes_entities = name == "title";
        let mut matched = 0;
        loop {
            let byte = self.peek()?;
            if matched == end_tag.len() {
                if byte == b'>' || is_space(byte) {
                    let end = self.index - end_tag.len();
                    self.flush(end, sink);
                    self.index = end + 2;
                    return self.end_closing_tag(sink);
                }
                matched = 0;
            }
            if byte | 0x20 == end_tag[matched] {
                matched += 1;
            } else if matched > 0 {
                matched = usize::from(byte == b'<');
            } else if !decodes_entities {
                self.index = self.find(|byte| byte == b'<')?;
                matched = 1;
            } else if byte == b'&' {
                self.entity(sink);
                continue;
            }
            self.index += 1;
        }
    }
}
