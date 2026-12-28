use std::cell::{Ref, RefCell};

use html5ever::interface::{ElementFlags, NodeOrText, QuirksMode, TreeSink};
use html5ever::tendril::{StrTendril, TendrilSink};
use html5ever::{Attribute, LocalName, ParseOpts, QualName, local_name, ns, parse_document};

type NodeId = usize;

const DOCUMENT: NodeId = 0;

enum Data {
    Document,
    Doctype,
    Element(Element),
    Text(StrTendril),
    Comment(StrTendril),
    Instruction { target: StrTendril, data: StrTendril },
}

pub struct Element {
    pub name: QualName,
    pub attributes: Vec<Attribute>,
}

impl Element {
    pub fn tag(&self) -> &str {
        &self.name.local
    }

    pub fn attribute(&self, name: &str) -> Option<&str> {
        self.attributes.iter().find(|attribute| &*attribute.name.local == name).map(|attribute| &*attribute.value)
    }
}

struct Node {
    data: Data,
    parent: Option<NodeId>,
    children: Vec<NodeId>,
}

impl Node {
    fn new(data: Data) -> Self {
        Self { data, parent: None, children: Vec::new() }
    }
}

pub struct Dom {
    nodes: Vec<Node>,
}

pub enum View<'d> {
    Doctype,
    Element(&'d Element),
    Text(&'d str),
    Comment(&'d str),
    Instruction { target: &'d str, data: &'d str },
}

impl Dom {
    pub fn parse(html: &str) -> Self {
        parse_document(Builder::default(), ParseOpts::default()).one(html)
    }

    pub fn roots(&self) -> &[NodeId] {
        self.children(DOCUMENT)
    }

    pub fn children(&self, id: NodeId) -> &[NodeId] {
        &self.nodes[id].children
    }

    pub fn parent_tag(&self, id: NodeId) -> Option<&str> {
        match &self.nodes[self.nodes[id].parent?].data {
            Data::Element(element) => Some(element.tag()),
            _ => None,
        }
    }

    pub fn view(&self, id: NodeId) -> View<'_> {
        match &self.nodes[id].data {
            Data::Document | Data::Doctype => View::Doctype,
            Data::Element(element) => View::Element(element),
            Data::Text(text) => View::Text(text),
            Data::Comment(comment) => View::Comment(comment),
            Data::Instruction { target, data } => View::Instruction { target, data },
        }
    }

    pub fn elements_outside_templates(&mut self, mut visit: impl FnMut(&mut Element)) {
        let mut pending = self.roots().to_vec();
        while let Some(id) = pending.pop() {
            let Node { data, children, .. } = &mut self.nodes[id];
            let Data::Element(element) = data else { continue };
            visit(element);
            if element.name.local != local_name!("template") {
                pending.extend_from_slice(children);
            }
        }
    }

    pub fn body(&self) -> Option<NodeId> {
        self.nodes.iter().position(|node| {
            matches!(&node.data, Data::Element(element) if element.name.local == local_name!("body"))
                && node.parent.is_some()
        })
    }

    fn push(&mut self, data: Data) -> NodeId {
        self.nodes.push(Node::new(data));
        self.nodes.len() - 1
    }

    fn detach(&mut self, id: NodeId) {
        if let Some(parent) = self.nodes[id].parent.take() {
            self.nodes[parent].children.retain(|child| *child != id);
        }
    }

    fn insert(&mut self, parent: NodeId, index: usize, child: NodeOrText<NodeId>) {
        let id = match child {
            NodeOrText::AppendNode(id) => {
                self.detach(id);
                id
            }
            NodeOrText::AppendText(addition) => {
                let previous = index.checked_sub(1).map(|index| self.nodes[parent].children[index]);
                if let Some(previous) = previous
                    && let Data::Text(text) = &mut self.nodes[previous].data
                {
                    text.push_tendril(&addition);
                    return;
                }
                self.push(Data::Text(addition))
            }
        };
        self.nodes[id].parent = Some(parent);
        self.nodes[parent].children.insert(index, id);
    }

    fn append(&mut self, parent: NodeId, child: NodeOrText<NodeId>) {
        self.insert(parent, self.nodes[parent].children.len(), child);
    }
}

struct Builder(RefCell<Dom>);

impl Default for Builder {
    fn default() -> Self {
        Self(RefCell::new(Dom { nodes: vec![Node::new(Data::Document)] }))
    }
}

impl TreeSink for Builder {
    type Handle = NodeId;
    type Output = Dom;
    type ElemName<'a> = Ref<'a, QualName>;

    fn finish(self) -> Dom {
        self.0.into_inner()
    }

    fn parse_error(&self, _: std::borrow::Cow<'static, str>) {}

    fn get_document(&self) -> NodeId {
        DOCUMENT
    }

    fn elem_name<'a>(&'a self, target: &'a NodeId) -> Self::ElemName<'a> {
        Ref::map(self.0.borrow(), |dom| match &dom.nodes[*target].data {
            Data::Element(element) => &element.name,
            _ => unreachable!("the parser only asks for the names of elements"),
        })
    }

    fn create_element(&self, name: QualName, attributes: Vec<Attribute>, _: ElementFlags) -> NodeId {
        self.0.borrow_mut().push(Data::Element(Element { name, attributes }))
    }

    fn create_comment(&self, text: StrTendril) -> NodeId {
        self.0.borrow_mut().push(Data::Comment(text))
    }

    fn create_pi(&self, target: StrTendril, data: StrTendril) -> NodeId {
        self.0.borrow_mut().push(Data::Instruction { target, data })
    }

    fn append(&self, parent: &NodeId, child: NodeOrText<NodeId>) {
        self.0.borrow_mut().append(*parent, child);
    }

    fn append_based_on_parent_node(&self, element: &NodeId, previous: &NodeId, child: NodeOrText<NodeId>) {
        if self.0.borrow().nodes[*element].parent.is_some() {
            self.append_before_sibling(element, child);
        } else {
            self.append(previous, child);
        }
    }

    fn append_doctype_to_document(&self, _: StrTendril, _: StrTendril, _: StrTendril) {
        let mut dom = self.0.borrow_mut();
        let doctype = dom.push(Data::Doctype);
        dom.append(DOCUMENT, NodeOrText::AppendNode(doctype));
    }

    fn get_template_contents(&self, target: &NodeId) -> NodeId {
        *target
    }

    fn same_node(&self, left: &NodeId, right: &NodeId) -> bool {
        left == right
    }

    fn set_quirks_mode(&self, _: QuirksMode) {}

    fn append_before_sibling(&self, sibling: &NodeId, child: NodeOrText<NodeId>) {
        let mut dom = self.0.borrow_mut();
        if let NodeOrText::AppendNode(id) = child {
            dom.detach(id);
        }
        let Some(parent) = dom.nodes[*sibling].parent else { return };
        let index = dom.nodes[parent].children.iter().position(|child| child == sibling).unwrap_or_default();
        dom.insert(parent, index, child);
    }

    fn add_attrs_if_missing(&self, target: &NodeId, attributes: Vec<Attribute>) {
        if let Data::Element(element) = &mut self.0.borrow_mut().nodes[*target].data {
            for attribute in attributes {
                if element.attributes.iter().all(|existing| existing.name != attribute.name) {
                    element.attributes.push(attribute);
                }
            }
        }
    }

    fn remove_from_parent(&self, target: &NodeId) {
        self.0.borrow_mut().detach(*target);
    }

    fn reparent_children(&self, node: &NodeId, parent: &NodeId) {
        let mut dom = self.0.borrow_mut();
        let children = std::mem::take(&mut dom.nodes[*node].children);
        for child in &children {
            dom.nodes[*child].parent = Some(*parent);
        }
        dom.nodes[*parent].children.extend(children);
    }
}

pub fn style_attribute(style: &str) -> Attribute {
    Attribute { name: QualName::new(None, ns!(), LocalName::from("style")), value: style.into() }
}
