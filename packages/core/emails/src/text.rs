use crate::js_text::{to_uppercase, utf16_len};

const LINE_WIDTH: usize = 80;
const MINIMUM_WIDTH: usize = 20;

#[derive(Debug)]
pub enum Block {
    Plain { breaks: usize },
    Heading { leading: usize },
    Preformatted,
    Quote,
    List { breaks: usize },
    Item { marker: String, width: usize },
}

impl Block {
    fn leading(&self) -> usize {
        match *self {
            Self::Plain { breaks } | Self::List { breaks } => breaks,
            Self::Heading { leading } => leading,
            Self::Preformatted | Self::Quote => 2,
            Self::Item { .. } => 1,
        }
    }

    fn trailing(&self) -> usize {
        match *self {
            Self::Heading { .. } => 2,
            _ => self.leading(),
        }
    }

    fn reserved(&self) -> usize {
        match *self {
            Self::Quote => 2,
            Self::Item { width, .. } => width,
            _ => 0,
        }
    }

    fn decorate(&self, text: String) -> String {
        match self {
            Self::Quote => {
                text.trim_matches('\n').split('\n').flat_map(|line| ["\n> ", line]).collect::<String>().split_off(1)
            }
            Self::Item { marker, width } => {
                let indent = format!("\n{:width$}", "");
                format!("{marker:width$}{}", text.replace('\n', &indent))
            }
            _ => text,
        }
    }
}

struct Frame {
    block: Block,
    text: String,
    width: usize,
    available: i64,
    words: usize,
    last_word: usize,
    last_word_units: usize,
    leading: usize,
    pending_breaks: usize,
    pending_space: bool,
    break_opportunity: bool,
    preformatted: bool,
}

impl Frame {
    fn new(block: Block, width: usize, preformatted: bool) -> Self {
        Self {
            leading: block.leading(),
            preformatted: preformatted || matches!(block, Block::Preformatted),
            block,
            text: String::new(),
            width,
            available: width as i64,
            words: 0,
            last_word: 0,
            last_word_units: 0,
            pending_breaks: 0,
            pending_space: false,
            break_opportunity: false,
        }
    }

    fn start_lines(&mut self, count: usize) {
        self.text.extend(std::iter::repeat_n('\n', count));
        self.words = 0;
        self.available = self.width as i64;
    }

    fn append_word(&mut self, word: &str, units: usize) {
        if self.words > 0 {
            self.text.push(' ');
            self.available -= 1;
        }
        self.last_word = self.text.len();
        self.last_word_units = units;
        self.text.push_str(word);
        self.words += 1;
        self.available -= units as i64;
    }

    fn push_word(&mut self, word: &str) {
        if self.available <= 0 {
            self.start_lines(1);
        }
        let units = utf16_len(word);
        if (units + usize::from(self.words > 0)) as i64 <= self.available {
            return self.append_word(word, units);
        }
        if self.words > 0 {
            self.start_lines(1);
        }
        let mut rest = word;
        while let Some(split) = self.split_point(rest) {
            let (part, remainder) = rest.split_at(split);
            self.append_word(part, split);
            self.start_lines(1);
            rest = remainder;
        }
        self.append_word(rest, utf16_len(rest));
    }

    // html-to-text is called without wrap characters and searches for the text of `undefined` instead.
    fn split_point(&self, word: &str) -> Option<usize> {
        if utf16_len(word) <= self.width {
            return None;
        }
        crate::js_text::take_units(word, self.width).rfind("undefined").map(|offset| offset + 1)
    }

    fn concat_word(&mut self, word: &str) {
        let units = utf16_len(word);
        if self.break_opportunity && units as i64 > self.available {
            self.push_word(word);
            self.break_opportunity = false;
        } else if self.words == 0 {
            self.push_word(word);
        } else if units as i64 <= self.available {
            self.text.push_str(word);
            self.last_word_units += units;
            self.available -= units as i64;
        } else {
            self.rewrap_last_word(word);
        }
    }

    fn rewrap_last_word(&mut self, suffix: &str) {
        let mut word = self.text.split_off(self.last_word);
        word.push_str(suffix);
        self.words -= 1;
        self.available += self.last_word_units as i64;
        if self.words > 0 {
            self.text.pop();
            self.available += 1;
        }
        self.push_word(&word);
    }

    fn append_block(&mut self, text: &str, leading: usize, trailing: usize) {
        let breaks = self.pending_breaks.max(leading);
        if self.text.is_empty() {
            self.leading = breaks;
        } else {
            self.text.extend(std::iter::repeat_n('\n', breaks));
        }
        self.text.push_str(text);
        self.words = 0;
        self.available = self.width as i64;
        self.pending_breaks = trailing;
    }
}

pub struct TextBuilder {
    frames: Vec<Frame>,
    headings: usize,
    links_with_text: Vec<bool>,
}

fn is_space(character: char) -> bool {
    matches!(character, ' ' | '\t' | '\r' | '\n' | '\u{c}' | '\u{200b}')
}

impl TextBuilder {
    pub fn new() -> Self {
        let root = Frame::new(Block::Plain { breaks: 1 }, LINE_WIDTH, false);
        Self { frames: vec![root], headings: 0, links_with_text: Vec::new() }
    }

    fn frame(&mut self) -> &mut Frame {
        self.frames.last_mut().expect("the root frame is never closed")
    }

    pub fn open(&mut self, block: Block) {
        let parent = self.frame();
        let width = match block {
            Block::List { .. } => parent.width,
            _ => parent.width.saturating_sub(block.reserved()).max(MINIMUM_WIDTH),
        };
        let preformatted = parent.preformatted;
        self.headings += usize::from(matches!(block, Block::Heading { .. }));
        self.frames.push(Frame::new(block, width, preformatted));
    }

    pub fn close(&mut self) {
        let Some(frame) = self.frames.pop() else { return };
        let Frame { block, text, leading, pending_breaks, .. } = frame;
        self.headings -= usize::from(matches!(block, Block::Heading { .. }));
        match block {
            Block::List { .. } if text.is_empty() => {}
            Block::List { breaks } => self.frame().append_block(&text, leading, breaks),
            _ => {
                let trailing = pending_breaks.max(block.trailing());
                self.frame().append_block(&block.decorate(text), leading, trailing);
            }
        }
    }

    pub fn inline(&mut self, text: &str) {
        self.add_words(text, true);
    }

    fn add_words(&mut self, text: &str, transform: bool) {
        let uppercase = transform && self.headings > 0;
        let frame = self.frames.last_mut().expect("the root frame is never closed");
        if frame.preformatted {
            frame.text.push_str(text);
            return;
        }
        let mut words = text.split(is_space).filter(|word| !word.is_empty()).peekable();
        let has_words = words.peek().is_some();
        if text.is_empty() || (frame.pending_breaks > 0 && !has_words) {
            return;
        }
        if frame.pending_breaks > 0 {
            frame.start_lines(frame.pending_breaks);
            frame.pending_breaks = 0;
        }
        let mut separate = frame.pending_space || text.starts_with(is_space);
        for word in words {
            let uppercased = uppercase.then(|| to_uppercase(word));
            let word = uppercased.as_deref().unwrap_or(word);
            if separate {
                frame.push_word(word);
            } else {
                frame.concat_word(word);
            }
            separate = true;
        }
        frame.pending_space = (frame.pending_space && !has_words) || text.ends_with(is_space);
        if transform && has_words {
            self.links_with_text.iter_mut().for_each(|with_text| *with_text = true);
        }
    }

    pub fn line_break(&mut self) {
        let frame = self.frame();
        if frame.preformatted {
            frame.text.push('\n');
        } else {
            frame.start_lines(1);
        }
    }

    pub fn allow_break(&mut self) {
        self.frame().break_opportunity = true;
    }

    pub fn horizontal_line(&mut self) {
        const RULE: &str = "--------------------------------------------------------------------------------";
        self.open(Block::Plain { breaks: 2 });
        self.inline(RULE);
        self.close();
    }

    pub fn open_link(&mut self) {
        self.links_with_text.push(false);
    }

    pub fn close_link(&mut self, href: &str) {
        let with_text = self.links_with_text.pop().unwrap_or_default();
        let target = href.strip_prefix("mailto:").unwrap_or(href);
        if target.is_empty() || target.starts_with('#') {
            return;
        }
        if with_text {
            self.add_words(" [", false);
            self.add_words(target, false);
            self.add_words("]", false);
        } else {
            self.add_words(target, false);
        }
    }

    pub fn finish(mut self) -> String {
        std::mem::take(&mut self.frame().text)
    }
}
