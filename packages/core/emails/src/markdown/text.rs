fn is_address(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b".!#$%&'*+/=?_`{|}~-".contains(&byte)
}

fn starts_url(text: &[u8]) -> bool {
    let starts = |scheme: &[u8]| text.get(..scheme.len()).is_some_and(|start| start.eq_ignore_ascii_case(scheme));
    starts(b"http") || starts(b"ftp://") || text.starts_with(b"www.")
}

/// Finds where marked's `text` rule stops. Every search goes on from the end of the last one, so what it learns about
/// a stretch of address characters is kept until the stretch ends.
pub struct TextScanner<'s> {
    source: &'s str,
    addresses: std::ops::Range<usize>,
    leads_to_at: bool,
}

impl<'s> TextScanner<'s> {
    pub fn new(source: &'s str) -> Self {
        Self { source, addresses: 0..0, leads_to_at: false }
    }

    pub fn starts_address(&mut self, offset: usize) -> bool {
        if !self.addresses.contains(&offset) {
            let rest = &self.source.as_bytes()[offset..];
            let length = rest.iter().take_while(|byte| is_address(**byte)).count();
            self.addresses = offset..offset + length;
            self.leads_to_at = length > 0 && rest.get(length) == Some(&b'@');
        }
        self.leads_to_at
    }

    pub fn starts_link(&mut self, offset: usize) -> bool {
        starts_url(&self.source.as_bytes()[offset..]) || self.starts_address(offset)
    }

    fn after_spaces(&self, offset: usize) -> usize {
        offset + super::scan::leading_spaces(&self.source[offset..])
    }

    fn ends_line(&self, offset: usize) -> bool {
        self.source.as_bytes().get(self.after_spaces(offset)) == Some(&b'\n')
    }

    fn width(&self, offset: usize) -> usize {
        self.source[offset..].chars().next().map_or(0, char::len_utf8)
    }

    pub fn end(&mut self, start: usize) -> usize {
        let bytes = self.source.as_bytes();
        let first = bytes[start];
        let mut offset = match first {
            b'`' | b'~' => start + bytes[start..].iter().take_while(|byte| **byte == first).count(),
            _ => start + self.width(start),
        };
        if self.starts_address(offset) {
            return offset;
        }
        while let Some(byte) = bytes.get(offset).copied() {
            let stops = matches!(byte, b'\\' | b'<' | b'!' | b'[' | b'`' | b'*' | b'~' | b'_');
            if stops || self.ends_line(offset) || starts_url(&bytes[offset..]) {
                return offset;
            }
            let next = if byte == b' ' { self.after_spaces(offset) } else { offset + self.width(offset) };
            if (byte != b' ' && self.ends_line(next)) || (!is_address(byte) && self.starts_address(next)) {
                return next;
            }
            offset = next;
        }
        offset
    }
}
