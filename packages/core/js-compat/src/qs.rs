use crate::numbers::parse_int_decimal;
use crate::uri::{decode_uri_component, escaped_byte};
use crate::{JsObject, JsValue};

const PARAMETER_LIMIT: usize = 1000;
const DEPTH: usize = 32;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum QsCharset {
    #[default]
    Utf8,
    Latin1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QsError {
    TooManyParameters,
    TooDeep,
}

impl QsError {
    pub fn status(self) -> u16 {
        match self {
            Self::TooManyParameters => 413,
            Self::TooDeep => 400,
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::TooManyParameters => "too many parameters",
            Self::TooDeep => "The input exceeded the depth",
        }
    }

    /// The type `body-parser` gives the error.
    pub fn kind(self) -> &'static str {
        match self {
            Self::TooManyParameters => "parameters.too.many",
            Self::TooDeep => "querystring.parse.rangeError",
        }
    }
}

/// `body-parser`'s extended urlencoded parser over qs 6.14.1.
pub fn parse_urlencoded_body(body: &str, charset: QsCharset) -> Result<JsObject, QsError> {
    if body.is_empty() {
        return Ok(JsObject::new());
    }
    let parameters = body.bytes().filter(|byte| *byte == b'&').count() + 1;
    if parameters > PARAMETER_LIMIT {
        return Err(QsError::TooManyParameters);
    }
    let limit = parameters.max(100);
    let mut root = Node::default();
    for (key, value) in parse_values(body, charset, limit).entries() {
        if key.is_empty() {
            continue;
        }
        let segments = split_key(&key)?;
        root = merge(root, nest(&segments, value, limit));
    }
    match JsValue::from(root) {
        JsValue::Object(object) => Ok(object),
        _ => Ok(JsObject::new()),
    }
}

#[derive(Clone, Debug)]
enum Node {
    Text(String),
    True,
    List(Vec<Option<Node>>),
    Map { entries: Vec<(String, Node)>, overflow: Option<usize> },
}

impl Default for Node {
    fn default() -> Self {
        Self::Map { entries: Vec::new(), overflow: None }
    }
}

impl From<Node> for JsValue {
    fn from(node: Node) -> Self {
        match node {
            Node::Text(text) => Self::String(text),
            Node::True => Self::Bool(true),
            Node::List(items) => Self::Array(items.into_iter().flatten().map(Self::from).collect()),
            Node::Map { entries, .. } => Self::Object(entries.into_iter().collect()),
        }
    }
}

impl Node {
    fn entries(self) -> Vec<(String, Node)> {
        match self {
            Self::Map { entries, .. } => entries,
            _ => Vec::new(),
        }
    }

    fn is_primitive(&self) -> bool {
        matches!(self, Self::Text(_) | Self::True)
    }

    fn property_name(&self) -> String {
        match self {
            Self::Text(text) => text.clone(),
            _ => "true".to_owned(),
        }
    }

    fn from_items(items: Vec<Option<Node>>, overflow: Option<usize>) -> Self {
        let entries =
            items.into_iter().enumerate().filter_map(|(index, item)| Some((index.to_string(), item?))).collect();
        Self::Map { entries, overflow }
    }
}

fn set(entries: &mut Vec<(String, Node)>, key: String, value: Node) {
    match entries.iter_mut().find(|(existing, _)| *existing == key) {
        Some((_, slot)) => *slot = value,
        None => entries.push((key, value)),
    }
}

fn combine(existing: Node, value: Node, limit: usize) -> Node {
    if let Node::Map { mut entries, overflow: Some(last) } = existing {
        set(&mut entries, (last + 1).to_string(), value);
        return Node::Map { entries, overflow: Some(last + 1) };
    }
    let mut items = Vec::new();
    for part in [existing, value] {
        match part {
            Node::List(list) => items.extend(list),
            part => items.push(Some(part)),
        }
    }
    limited(items, limit)
}

fn limited(items: Vec<Option<Node>>, limit: usize) -> Node {
    if items.len() > limit {
        let last = items.len() - 1;
        return Node::from_items(items, Some(last));
    }
    Node::List(items)
}

fn decode(text: &str, charset: QsCharset) -> String {
    let spaced = text.replace('+', " ");
    match charset {
        QsCharset::Utf8 => match decode_uri_component(&spaced) {
            Ok(decoded) => decoded.into_owned(),
            Err(_) => spaced,
        },
        QsCharset::Latin1 => {
            let mut out = String::with_capacity(spaced.len());
            let mut rest = spaced.as_str();
            while let Some(index) = rest.find('%') {
                out.push_str(&rest[..index]);
                match escaped_byte(rest.as_bytes(), index) {
                    Some(byte) => {
                        out.push(char::from(byte));
                        rest = &rest[index + 3..];
                    }
                    None => {
                        out.push('%');
                        rest = &rest[index + 1..];
                    }
                }
            }
            out.push_str(rest);
            out
        }
    }
}

fn unescape_brackets(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find('%') {
        out.push_str(&rest[..index]);
        let bracket = match escaped_byte(rest.as_bytes(), index) {
            Some(byte @ (b'[' | b']')) => char::from(byte),
            _ => {
                out.push('%');
                rest = &rest[index + 1..];
                continue;
            }
        };
        out.push(bracket);
        rest = &rest[index + 3..];
    }
    out.push_str(rest);
    out
}

fn parse_values(body: &str, charset: QsCharset, limit: usize) -> Node {
    let body = unescape_brackets(body);
    let mut values: indexmap::IndexMap<String, Node> = indexmap::IndexMap::new();
    for part in body.split('&') {
        let equals = part.find("]=").map(|index| index + 1).or_else(|| part.find('='));
        let (key, value) = match equals {
            Some(equals) => (decode(&part[..equals], charset), decode(&part[equals + 1..], charset)),
            None => (decode(part, charset), String::new()),
        };
        let value = Node::Text(value);
        match values.get_mut(&key) {
            Some(existing) => *existing = combine(std::mem::take(existing), value, limit),
            None => {
                values.insert(key, value);
            }
        }
    }
    let mut entries: Vec<_> = values.into_iter().collect();
    entries.sort_by_key(|(key, _)| crate::value::array_index(key).map_or((1, 0), |index| (0, index)));
    Node::Map { entries, overflow: None }
}

fn split_key(key: &str) -> Result<Vec<&str>, QsError> {
    let Some(first) = next_brackets(key, 0) else {
        return Ok(vec![key]);
    };
    let mut segments = Vec::new();
    if first.0 > 0 {
        segments.push(&key[..first.0]);
    }
    let brackets = std::iter::successors(Some(first), |(_, end)| next_brackets(key, *end));
    for (depth, (start, end)) in brackets.enumerate() {
        if depth == DEPTH {
            return Err(QsError::TooDeep);
        }
        segments.push(&key[start..end]);
    }
    Ok(segments)
}

fn next_brackets(key: &str, from: usize) -> Option<(usize, usize)> {
    let mut open = None;
    for (index, byte) in key.bytes().enumerate().skip(from) {
        match byte {
            b'[' => open = Some(index),
            b']' => {
                if let Some(start) = open {
                    return Some((start, index + 1));
                }
            }
            _ => {}
        }
    }
    None
}

fn nest(segments: &[&str], value: Node, limit: usize) -> Node {
    segments.iter().rev().fold(value, |leaf, segment| {
        if *segment == "[]" {
            return match leaf {
                overflow @ Node::Map { overflow: Some(_), .. } => overflow,
                Node::List(items) => limited(items, limit),
                leaf => limited(vec![Some(leaf)], limit),
            };
        }
        let name = segment.strip_prefix('[').and_then(|name| name.strip_suffix(']'));
        let key = name.unwrap_or(segment);
        let index = parse_int_decimal(key);
        if name.is_some() && index >= 0.0 && index <= limit as f64 && crate::number_to_string(index) == key {
            let mut items: Vec<Option<Node>> = Vec::new();
            items.resize_with(index as usize, || None);
            items.push(Some(leaf));
            return Node::List(items);
        }
        let entries = if key == "__proto__" { Vec::new() } else { vec![(key.to_owned(), leaf)] };
        Node::Map { entries, overflow: None }
    })
}

fn merge(target: Node, source: Node) -> Node {
    if matches!(&source, Node::Text(text) if text.is_empty()) {
        return target;
    }
    if source.is_primitive() {
        return merge_primitive(target, source);
    }
    if target.is_primitive() {
        return prepend(target, source);
    }
    match (target, source) {
        (Node::List(mut items), Node::List(added)) => {
            for (index, item) in added.into_iter().enumerate() {
                let Some(item) = item else { continue };
                match items.get_mut(index) {
                    Some(slot @ Some(_)) => {
                        if slot.as_ref().is_some_and(Node::is_primitive) || item.is_primitive() {
                            items.push(Some(item));
                        } else {
                            *slot = slot.take().map(|existing| merge(existing, item));
                        }
                    }
                    Some(slot) => *slot = Some(item),
                    None => {
                        items.resize_with(index, || None);
                        items.push(Some(item));
                    }
                }
            }
            Node::List(items)
        }
        (target, source) => {
            let (mut entries, overflow) = match target {
                Node::Map { entries, overflow } => (entries, overflow),
                Node::List(items) => (Node::from_items(items, None).entries(), None),
                Node::Text(_) | Node::True => (Vec::new(), None),
            };
            let added = match source {
                Node::List(items) => Node::from_items(items, None).entries(),
                source => source.entries(),
            };
            for (key, value) in added {
                match entries.iter_mut().find(|(existing, _)| *existing == key) {
                    Some((_, slot)) => *slot = merge(std::mem::take(slot), value),
                    None => entries.push((key, value)),
                }
            }
            Node::Map { entries, overflow }
        }
    }
}

fn merge_primitive(target: Node, source: Node) -> Node {
    match target {
        Node::List(mut items) => {
            items.push(Some(source));
            Node::List(items)
        }
        Node::Map { mut entries, overflow: Some(last) } => {
            set(&mut entries, (last + 1).to_string(), source);
            Node::Map { entries, overflow: Some(last + 1) }
        }
        Node::Map { mut entries, overflow: None } => {
            let key = source.property_name();
            if key != "__proto__" {
                set(&mut entries, key, Node::True);
            }
            Node::Map { entries, overflow: None }
        }
        target => Node::List(vec![Some(target), Some(source)]),
    }
}

fn prepend(target: Node, source: Node) -> Node {
    match source {
        Node::Map { entries, overflow: Some(last) } => {
            let mut shifted = vec![("0".to_owned(), target)];
            for (key, value) in entries {
                set(&mut shifted, crate::number_to_string(parse_int_decimal(&key) + 1.0), value);
            }
            Node::Map { entries: shifted, overflow: Some(last + 1) }
        }
        Node::List(items) => Node::List(std::iter::once(Some(target)).chain(items).collect()),
        source => Node::List(vec![Some(target), Some(source)]),
    }
}
