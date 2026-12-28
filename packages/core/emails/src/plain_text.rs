use component::{Error, Result};
use js_compat::{number_to_string, to_number};

use crate::js_text::{is_space, take_units};
use crate::markdown::with_stack;
use crate::reader::{Attribute, Kind, Tree};
use crate::text::{Block, TextBuilder};

const PREVIEW_ID: &str = "__better-svelte-email-preview";
const BULLET: &str = " * ";
const MAXIMUM_INPUT: usize = 1 << 24;

pub fn to_plain_text(html: &str) -> Result<String> {
    let tree = Tree::read(if html.len() > MAXIMUM_INPUT { take_units(html, MAXIMUM_INPUT) } else { html });
    let mut writer = Writer { tree: &tree, text: TextBuilder::new() };
    writer.nodes(&tree.bases())?;
    Ok(writer.text.finish())
}

fn block(tag: &str) -> Option<Block> {
    match tag {
        "article" | "aside" | "div" | "footer" | "form" | "header" | "main" | "nav" | "section" => {
            Some(Block::Plain { breaks: 1 })
        }
        "p" | "table" => Some(Block::Plain { breaks: 2 }),
        "h1" | "h2" | "h3" => Some(Block::Heading { leading: 3 }),
        "h4" | "h5" | "h6" => Some(Block::Heading { leading: 2 }),
        "blockquote" => Some(Block::Quote),
        "pre" => Some(Block::Preformatted),
        _ => None,
    }
}

fn letters(mut number: f64, first: u32) -> String {
    let mut letters = Vec::new();
    loop {
        number -= 1.0;
        let letter = f64::from(first) + number % 26.0;
        letters.push(char::from_u32(letter as u32).unwrap_or_default());
        number = f64::from((number / 26.0).trunc().rem_euclid(4_294_967_296.0) as u32 as i32);
        if number <= 0.0 {
            return letters.iter().rev().collect();
        }
    }
}

fn roman(number: f64) -> Result<String> {
    const ONES: [&str; 4] = ["I", "X", "C", "M"];
    const FIVES: [&str; 3] = ["V", "L", "D"];
    let symbol = |symbols: &'static [&str], index: usize| *symbols.get(index).unwrap_or(&"undefined");
    let mut digits = Vec::new();
    for (index, character) in number_to_string(number).chars().rev().enumerate() {
        let digit = character.to_digit(10);
        digits.push(match digit {
            Some(digit) if digit % 5 < 4 => {
                let one = ONES
                    .get(index)
                    .ok_or_else(|| Error::type_error("Cannot read properties of undefined (reading 'repeat')"))?;
                let five = if digit < 5 { "" } else { symbol(&FIVES, index) };
                format!("{five}{}", one.repeat(digit as usize % 5))
            }
            Some(4) => [symbol(&ONES, index), symbol(&FIVES, index)].concat(),
            _ => [symbol(&ONES, index), symbol(&ONES, index + 1)].concat(),
        });
    }
    Ok(digits.into_iter().rev().collect())
}

struct Writer<'t> {
    tree: &'t Tree,
    text: TextBuilder,
}

impl Writer<'_> {
    fn nodes(&mut self, nodes: &[usize]) -> Result<()> {
        with_stack(|| nodes.iter().try_for_each(|node| self.node(*node)))
    }

    fn node(&mut self, node: usize) -> Result<()> {
        match self.tree.kind(node) {
            Kind::Text(text) => {
                self.text.inline(text);
                Ok(())
            }
            Kind::Element { name, attributes, children } => self.element(node, name, attributes, children),
            Kind::Other => Ok(()),
        }
    }

    fn element(&mut self, node: usize, name: &str, attributes: &[Attribute], children: &[usize]) -> Result<()> {
        let attribute = |name: &str| {
            let found = attributes.iter().find(|attribute| attribute.name == name);
            found.map_or("", |attribute| &*attribute.value)
        };
        if attribute("id") == PREVIEW_ID {
            return Ok(());
        }
        match name {
            "img" | "script" | "style" => {}
            "br" => self.text.line_break(),
            "wbr" => self.text.allow_break(),
            "hr" => self.text.horizontal_line(),
            "a" => {
                self.text.open_link();
                self.nodes(children)?;
                self.text.close_link(attribute("href"));
            }
            "ul" => self.list(node, children, || Ok(BULLET.to_owned()))?,
            "ol" => {
                let start = attribute("start");
                let mut next = if start.is_empty() { 1.0 } else { to_number(start) };
                self.list(node, children, || {
                    let number = next;
                    next += 1.0;
                    let marker = match attribute("type") {
                        "a" => letters(number, 'a'.into()),
                        "A" => letters(number, 'A'.into()),
                        "i" => roman(number)?.to_lowercase(),
                        "I" => roman(number)?,
                        _ => number_to_string(number),
                    };
                    Ok(format!(" {marker}. "))
                })?;
            }
            tag => match block(tag) {
                Some(block) => {
                    self.text.open(block);
                    self.nodes(children)?;
                    self.text.close();
                }
                None => self.nodes(children)?,
            },
        }
        Ok(())
    }

    fn list(&mut self, node: usize, children: &[usize], mut marker: impl FnMut() -> Result<String>) -> Result<()> {
        let nested = self.tree.parent_name(node) == Some("li");
        let mut items = Vec::new();
        for child in children {
            let marker = match self.tree.kind(*child) {
                Kind::Text(text) if text.chars().all(is_space) => continue,
                Kind::Element { name, .. } if name == "li" => {
                    let marker = marker()?;
                    if nested { marker.trim_start().to_owned() } else { marker }
                }
                _ => String::new(),
            };
            items.push((*child, marker));
        }
        let width = items.iter().map(|(_, marker)| marker.len()).max().unwrap_or_default();
        self.text.open(Block::List { breaks: if nested { 1 } else { 2 } });
        for (child, marker) in items {
            self.text.open(Block::Item { marker, width });
            self.nodes(&[child])?;
            self.text.close();
        }
        self.text.close();
        Ok(())
    }
}
