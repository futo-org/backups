use super::tokenizer::{Attribute, Sink, tokenize};
use crate::js_text::to_lowercase;

type NodeId = usize;

pub enum Kind {
    Text(String),
    Element { name: String, attributes: Vec<Attribute>, children: Vec<NodeId> },
    Other,
}

struct Node {
    kind: Kind,
    parent: Option<NodeId>,
}

pub struct Tree {
    nodes: Vec<Node>,
    roots: Vec<NodeId>,
}

impl Tree {
    pub fn read(html: &str) -> Self {
        let mut builder =
            Builder { tree: Self { nodes: Vec::new(), roots: Vec::new() }, open: Vec::new(), foreign: vec![false] };
        tokenize(html, &mut builder);
        builder.tree
    }

    pub fn kind(&self, id: NodeId) -> &Kind {
        &self.nodes[id].kind
    }

    pub fn parent_name(&self, id: NodeId) -> Option<&str> {
        self.nodes[id].parent.map(|parent| self.name(parent))
    }

    fn name(&self, id: NodeId) -> &str {
        match self.kind(id) {
            Kind::Element { name, .. } => name,
            _ => "",
        }
    }

    /// The outermost `body` elements in document order or, without any, every root.
    pub fn bases(&self) -> Vec<NodeId> {
        let mut bases = Vec::new();
        let mut pending: Vec<_> = self.roots.iter().rev().copied().collect();
        while let Some(id) = pending.pop() {
            match self.kind(id) {
                Kind::Element { name, .. } if name == "body" => bases.push(id),
                Kind::Element { children, .. } => pending.extend(children.iter().rev()),
                _ => {}
            }
        }
        if bases.is_empty() { self.roots.clone() } else { bases }
    }

    fn siblings(&mut self, parent: Option<NodeId>) -> &mut Vec<NodeId> {
        match parent.map(|parent| &mut self.nodes[parent].kind) {
            Some(Kind::Element { children, .. }) => children,
            _ => &mut self.roots,
        }
    }
}

struct Builder {
    tree: Tree,
    open: Vec<NodeId>,
    foreign: Vec<bool>,
}

fn implied_closes(name: &str) -> &'static [&'static str] {
    match name {
        "tr" => &["tr", "th", "td"],
        "th" => &["th"],
        "td" => &["thead", "th", "td"],
        "body" => &["head", "link", "script"],
        "li" => &["li"],
        "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "address" | "article" | "aside" | "blockquote" | "details"
        | "div" | "dl" | "fieldset" | "figcaption" | "figure" | "footer" | "form" | "header" | "hr" | "main"
        | "nav" | "ol" | "pre" | "section" | "table" | "ul" => &["p"],
        "select" | "input" | "output" | "button" | "datalist" | "textarea" => {
            &["input", "option", "optgroup", "select", "button", "datalist", "textarea"]
        }
        "option" => &["option"],
        "optgroup" => &["optgroup", "option"],
        "dd" | "dt" => &["dd", "dt"],
        "rt" | "rp" => &["rt", "rp"],
        "tbody" | "tfoot" => &["thead", "tbody"],
        _ => &[],
    }
}

fn is_void(name: &str) -> bool {
    matches!(
        name,
        "area"
            | "base"
            | "basefont"
            | "br"
            | "col"
            | "command"
            | "embed"
            | "frame"
            | "hr"
            | "img"
            | "input"
            | "isindex"
            | "keygen"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

fn foreign_context(name: &str) -> Option<bool> {
    match name {
        "math" | "svg" => Some(true),
        "mi" | "mo" | "mn" | "ms" | "mtext" | "annotation-xml" | "foreignobject" | "desc" | "title" => Some(false),
        _ => None,
    }
}

impl Builder {
    fn append(&mut self, kind: Kind) -> NodeId {
        let parent = self.open.last().copied();
        let id = self.tree.nodes.len();
        self.tree.nodes.push(Node { kind, parent });
        self.tree.siblings(parent).push(id);
        id
    }

    fn open_element(&mut self, name: String, attributes: Vec<Attribute>) {
        let closes = implied_closes(&name);
        while self.open.last().is_some_and(|last| closes.contains(&self.tree.name(*last))) {
            self.open.pop();
        }
        let is_void = is_void(&name);
        let foreign = foreign_context(&name);
        let element = self.append(Kind::Element { name, attributes, children: Vec::new() });
        if !is_void {
            self.open.push(element);
            self.foreign.extend(foreign);
        }
    }
}

impl Sink for Builder {
    fn text(&mut self, addition: &str) {
        let parent = self.open.last().copied();
        if let Some(last) = self.tree.siblings(parent).last().copied()
            && let Kind::Text(text) = &mut self.tree.nodes[last].kind
        {
            text.push_str(addition);
        } else {
            self.append(Kind::Text(addition.to_owned()));
        }
    }

    fn open(&mut self, name: &str, attributes: Vec<Attribute>, self_closing: bool) {
        let name = to_lowercase(name);
        let is_void = is_void(&name);
        self.open_element(name, attributes);
        if self_closing && !is_void && self.foreign.last() == Some(&true) {
            self.open.pop();
        }
    }

    fn close(&mut self, name: &str) {
        let name = to_lowercase(name);
        if foreign_context(&name).is_some() {
            self.foreign.pop();
        }
        if is_void(&name) {
            if name == "br" {
                self.append(Kind::Element { name, attributes: Vec::new(), children: Vec::new() });
            }
        } else if let Some(position) = self.open.iter().rposition(|open| self.tree.name(*open) == name) {
            self.open.truncate(position);
        } else if name == "p" {
            self.open_element(name, Vec::new());
            self.open.pop();
        }
    }

    fn other(&mut self) {
        self.append(Kind::Other);
    }
}
