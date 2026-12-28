use crate::document::escape_text;
use crate::dom::{Dom, Element, View};
use crate::js_text::is_space;
use crate::markdown::with_stack;
use crate::text::{Block, TextBuilder};

const PREVIEW_ID: &str = "__better-svelte-email-preview";
const BULLET: &str = " * ";

pub fn to_plain_text(dom: &Dom) -> String {
    let mut writer = Writer { dom, text: TextBuilder::new() };
    match dom.body() {
        Some(body) => writer.nodes(dom.children(body)),
        None => writer.nodes(dom.roots()),
    }
    writer.text.finish()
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

struct Writer<'d> {
    dom: &'d Dom,
    text: TextBuilder,
}

impl Writer<'_> {
    fn nodes(&mut self, nodes: &[usize]) {
        with_stack(|| nodes.iter().for_each(|node| self.node(*node)));
    }

    fn node(&mut self, node: usize) {
        match self.dom.view(node) {
            View::Text(text) => self.text.inline(text),
            View::Element(element) => self.element(node, element),
            _ => {}
        }
    }

    fn element(&mut self, node: usize, element: &Element) {
        let children = self.dom.children(node);
        if element.attribute("id") == Some(PREVIEW_ID) {
            return;
        }
        match element.tag() {
            "img" | "script" | "style" => {}
            "textarea" => self.escaped_text(children),
            "br" => self.text.line_break(),
            "wbr" => self.text.allow_break(),
            "hr" => self.text.horizontal_line(),
            "a" => {
                self.text.open_link();
                self.nodes(children);
                self.text.close_link(element.attribute("href").unwrap_or_default());
            }
            "ul" => self.list(node, |_| BULLET.to_owned()),
            "ol" => {
                let first = element.attribute("start").and_then(|start| start.parse().ok()).unwrap_or(1);
                self.list(node, |index| format!(" {}. ", first + index));
            }
            tag => match block(tag) {
                Some(block) => {
                    self.text.open(block);
                    self.nodes(children);
                    self.text.close();
                }
                None => self.nodes(children),
            },
        }
    }

    /// The original reads the text back from the HTML and does not decode entities in this element.
    fn escaped_text(&mut self, children: &[usize]) {
        for child in children {
            if let View::Text(text) = self.dom.view(*child) {
                let mut escaped = String::new();
                escape_text(&mut escaped, text);
                self.text.inline(&escaped);
            }
        }
    }

    fn list(&mut self, node: usize, marker: impl Fn(usize) -> String) {
        let nested = self.dom.parent_tag(node) == Some("li");
        let mut count = 0;
        let mut items = Vec::new();
        for child in self.dom.children(node) {
            let marker = match self.dom.view(*child) {
                View::Text(text) if text.chars().all(is_space) => continue,
                View::Element(element) if element.tag() == "li" => {
                    count += 1;
                    let marker = marker(count - 1);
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
            self.nodes(&[child]);
            self.text.close();
        }
        self.text.close();
    }
}
