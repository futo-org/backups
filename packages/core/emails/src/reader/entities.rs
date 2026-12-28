use std::ops::Range;

const TRIE: &[u8] = include_bytes!("../../assets/entities.trie");
const VALUE_LENGTH_SHIFT: u16 = 14;
/// A value that only a semicolon ends or, on a node without value, a run of characters.
const MARKED: u16 = 1 << 13;
const VALUE: u16 = MARKED - 1;

fn word(index: usize) -> u16 {
    u16::from_le_bytes([TRIE[index * 2], TRIE[index * 2 + 1]])
}

#[derive(Clone, Copy)]
struct Node {
    index: usize,
    word: u16,
}

impl Node {
    fn at(index: usize) -> Self {
        Self { index, word: word(index) }
    }

    fn value_length(self) -> usize {
        usize::from(self.word >> VALUE_LENGTH_SHIFT)
    }

    fn count(self) -> usize {
        usize::from(self.word >> 7 & 0x3f)
    }

    fn character(self) -> u8 {
        (self.word & 0x7f) as u8
    }

    fn is_marked(self) -> bool {
        self.word & MARKED != 0
    }

    fn run(self) -> Option<usize> {
        (self.value_length() == 0 && self.is_marked()).then(|| self.count())
    }

    fn follows_run(self, text: &[u8]) -> bool {
        text.first() == Some(&self.character())
            && text[1..].iter().enumerate().all(|(offset, byte)| self.packed(self.index + 1, offset) == *byte)
    }

    fn packed(self, start: usize, offset: usize) -> u8 {
        word(start + offset / 2).to_le_bytes()[offset % 2]
    }

    fn branch(self, byte: u8) -> Option<Self> {
        let branches = self.index + self.value_length().max(1);
        let (count, first) = (self.count(), self.character());
        if count == 0 {
            return (first != 0 && byte == first).then(|| Self::at(branches));
        }
        if first != 0 {
            let offset = usize::from(byte.checked_sub(first)?);
            return (offset < count).then(|| word(branches + offset))?.checked_sub(1).map(|next| Self::at(next.into()));
        }
        let position = (0..count).find(|offset| self.packed(branches, *offset) == byte)?;
        Some(Self::at(word(branches + count.div_ceil(2) + position).into()))
    }

    fn decoded(self) -> String {
        let units = match self.value_length() {
            1 => vec![self.word & VALUE],
            length => (1..length).map(|offset| word(self.index + offset)).collect(),
        };
        String::from_utf16_lossy(&units)
    }
}

pub struct Entity {
    pub decoded: String,
    pub length: usize,
}

/// `source` starts at the ampersand and goes on past the text or attribute value that holds it.
pub fn decode(source: &str, in_attribute: bool) -> Option<Entity> {
    let name = &source.as_bytes()[1..];
    if name.first() == Some(&b'#') { numeric(name) } else { named(name, in_attribute) }
}

fn numeric(name: &[u8]) -> Option<Entity> {
    let is_hexadecimal = matches!(name.get(1), Some(b'x' | b'X'));
    let (start, radix) = if is_hexadecimal { (2, 16) } else { (1, 10) };
    let digits = name[start..].iter().map_while(|byte| char::from(*byte).to_digit(radix));
    let (count, number) = digits
        .fold((0, 0u32), |(count, number), digit| (count + 1, number.saturating_mul(radix).saturating_add(digit)));
    if count == 0 {
        return None;
    }
    let end = start + count;
    let semicolon = usize::from(name.get(end) == Some(&b';'));
    Some(Entity { decoded: code_point(number).to_string(), length: 1 + end + semicolon })
}

fn code_point(number: u32) -> char {
    const WINDOWS_1252: Range<u32> = 0x80..0xa0;
    const REPLACEMENTS: &str = "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ";
    if WINDOWS_1252.contains(&number) {
        return REPLACEMENTS.chars().nth((number - WINDOWS_1252.start) as usize).unwrap_or_default();
    }
    char::from_u32(number).filter(|character| *character != '\0').unwrap_or(char::REPLACEMENT_CHARACTER)
}

fn named(name: &[u8], in_attribute: bool) -> Option<Entity> {
    let mut node = Node::at(0);
    let mut unterminated: Option<(Node, usize)> = None;
    let entity = |(node, length): (Node, usize)| Entity { decoded: node.decoded(), length: length + 1 };
    let mut offset = 0;
    loop {
        if let Some(length) = node.run() {
            if !name.get(offset..offset + length).is_some_and(|text| node.follows_run(text)) {
                return unterminated.map(entity);
            }
            offset += length;
            node = Node::at(node.index + 1 + length / 2);
        }
        let Some(byte) = name.get(offset).copied() else {
            return unterminated.filter(|(last, _)| !in_attribute || last.index == node.index).map(entity);
        };
        if byte == b';' && node.value_length() != 0 && node.is_marked() {
            return Some(entity((node, offset + 1)));
        }
        let Some(next) = node.branch(byte) else {
            let is_open_ended = node.value_length() == 0 || byte == b'=' || byte.is_ascii_alphanumeric();
            return unterminated.filter(|_| !in_attribute || !is_open_ended).map(entity);
        };
        node = next;
        offset += 1;
        if node.value_length() != 0 {
            if byte == b';' {
                return Some(entity((node, offset)));
            }
            if !node.is_marked() {
                unterminated = Some((node, offset));
            }
        }
    }
}
