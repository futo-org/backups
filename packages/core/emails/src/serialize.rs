use html5ever::{Attribute, ns};

use crate::document::{escape_attribute, escape_text};
use crate::dom::{Dom, Element, View, style_attribute};
use crate::js_text::trim;
use crate::markdown::{class, collapse_spaces, with_stack};

macro_rules! monospace {
    ($before:literal, $after:literal) => {
        concat!(
            $before,
            "font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New',\n    monospace;font-size:14px;line-height:20px",
            $after
        )
    };
}

macro_rules! cell {
    ($after:literal) => {
        concat!(
            "border-style:solid;border-width:1px;border-style:solid;border-color:rgb(229, 229, 229);padding-left:12px;padding-right:12px;padding-top:8px;padding-bottom:8px;text-align:left;font-size:14px;line-height:20px",
            $after
        )
    };
}

const STYLES: [(&str, &str); 22] = [
    (
        class::HEADINGS[0],
        "margin-top:32px;margin-bottom:16px;font-size:24px;line-height:32px;font-weight:600;color:rgb(70, 70, 70)",
    ),
    (
        class::HEADINGS[1],
        "margin-top:32px;margin-bottom:12px;font-size:20px;line-height:28px;font-weight:600;color:rgb(70, 70, 70)",
    ),
    (
        class::HEADINGS[2],
        "margin-top:24px;margin-bottom:8px;font-size:18px;line-height:28px;font-weight:600;color:rgb(70, 70, 70)",
    ),
    (
        class::PARAGRAPH,
        "margin-top:16px;margin-bottom:16px;font-size:16px;line-height:24px;line-height:24px;color:rgb(70, 70, 70)",
    ),
    (
        class::BUTTON,
        "margin-top:8px;margin-bottom:8px;display:inline-block;border-radius:8px;background-color:rgb(185, 82, 1);padding-left:24px;padding-right:24px;padding-top:12px;padding-bottom:12px;font-size:16px;line-height:24px;font-weight:500;color:rgb(255, 255, 255);text-decoration-line:none",
    ),
    (class::LINK, "color:rgb(185, 82, 1);text-decoration-line:underline"),
    (class::IMAGE, "margin-top:16px;margin-bottom:16px;max-width:100%;border-radius:8px"),
    (class::STRONG, "font-weight:600"),
    (class::EMPHASIS, "font-style:italic"),
    (class::STRIKETHROUGH, "text-decoration-line:line-through"),
    (
        class::CODE,
        monospace!("border-radius:4px;background-color:rgb(245, 245, 245);padding-left:4px;padding-right:4px;", ""),
    ),
    (
        class::CODE_BLOCK,
        monospace!(
            "margin-top:16px;margin-bottom:16px;overflow-x:auto;border-radius:8px;background-color:rgb(245, 245, 245);padding:16px;",
            ";line-height:20px;color:rgb(70, 70, 70)"
        ),
    ),
    (
        class::QUOTE,
        "margin-top:16px;margin-bottom:16px;border-style:solid;border-width:0px;border-left-style:solid;border-left-width:4px;border-style:solid;border-color:rgb(212, 212, 212);padding-left:16px;color:rgb(115, 115, 115)",
    ),
    (
        class::RULE,
        "margin-top:24px;margin-bottom:24px;border-style:solid;border-width:0px;border-top-style:solid;border-top-width:1px;border-style:solid;border-color:rgb(229, 229, 229)",
    ),
    (
        class::LIST,
        "margin-top:16px;margin-bottom:16px;padding-left:24px;font-size:16px;line-height:24px;line-height:24px;color:rgb(70, 70, 70)",
    ),
    (class::ITEM, "margin-top:4px;margin-bottom:4px"),
    (class::TABLE, "margin-top:16px;margin-bottom:16px;width:100%;border-collapse:collapse"),
    (class::CELL, cell!("")),
    (class::HEADER_CELL, cell!(";font-weight:600")),
    (class::FOOTER, "text-align:center;font-size:12px;line-height:16px;color:rgb(89, 89, 89)"),
    (class::FOOTER_LINK, "color:rgb(89, 89, 89);text-decoration-line:underline"),
    (class::FOOTER_RULE, "margin-top:32px;border-color:rgb(229, 229, 229)"),
];

fn style_of(class: &str) -> Option<&'static str> {
    STYLES.iter().find(|(name, _)| *name == class).map(|(_, style)| *style)
}

fn position(attributes: &[Attribute], name: &str) -> Option<usize> {
    attributes.iter().position(|attribute| &*attribute.name.local == name)
}

fn inline_style(element: &mut Element) {
    let attributes = &mut element.attributes;
    attributes.retain(|attribute| !matches!(&*attribute.name.local, "onload" | "onerror"));
    let Some(index) = position(attributes, "class").filter(|index| !attributes[*index].value.is_empty()) else {
        return;
    };
    let class = &attributes[index].value;
    let style = style_of(class);
    let unknown = if style.is_some() { String::new() } else { trim(&collapse_spaces(class)).to_owned() };
    append_style(attributes, style.unwrap_or_default());
    if unknown.is_empty() {
        attributes.remove(index);
    } else {
        attributes[index].value = unknown.into();
    }
}

fn append_style(attributes: &mut Vec<Attribute>, style: &str) {
    let index = position(attributes, "style");
    let existing = index.map_or("", |index| &*attributes[index].value);
    let declarations = [existing, style].into_iter().flat_map(|style| style.split(';')).map(trim);
    let combined = declarations.filter(|declaration| !declaration.is_empty()).collect::<Vec<_>>().join(";");
    match index {
        _ if combined.is_empty() => {}
        Some(index) => attributes[index].value = combined.into(),
        None => attributes.push(style_attribute(&combined)),
    }
}

pub fn inline_styles(dom: &mut Dom) {
    dom.elements_outside_templates(inline_style);
}

fn is_void(element: &Element) -> bool {
    element.name.ns == ns!(html)
        && matches!(
            element.tag(),
            "area"
                | "base"
                | "basefont"
                | "bgsound"
                | "br"
                | "col"
                | "embed"
                | "frame"
                | "hr"
                | "img"
                | "input"
                | "keygen"
                | "link"
                | "meta"
                | "param"
                | "source"
                | "track"
                | "wbr"
        )
}

fn holds_raw_text(element: &Element) -> bool {
    element.name.ns == ns!(html)
        && matches!(
            element.tag(),
            "style" | "script" | "xmp" | "iframe" | "noembed" | "noframes" | "plaintext" | "noscript"
        )
}

const DOCTYPE: &str = "<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\" \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\">";

pub fn serialize(dom: &Dom) -> String {
    let mut out = String::with_capacity(16 * 1024);
    write_nodes(dom, dom.roots(), false, &mut out);
    out
}

fn write_nodes(dom: &Dom, nodes: &[usize], raw_text: bool, out: &mut String) {
    for node in nodes {
        match dom.view(*node) {
            View::Doctype => out.push_str(DOCTYPE),
            View::Element(element) => write_element(dom, *node, element, out),
            View::Text(text) if raw_text => out.push_str(text),
            View::Text(text) => escape_text(out, text),
            View::Comment(comment) => out.extend(["<!--", comment, "-->"]),
            View::Instruction { target, data } => out.extend(["<?", target, " ", data, ">"]),
        }
    }
}

fn write_element(dom: &Dom, node: usize, element: &Element, out: &mut String) {
    out.extend(["<", element.tag()]);
    for attribute in &element.attributes {
        out.push(' ');
        if let Some(prefix) = &attribute.name.prefix {
            out.extend([&**prefix, ":"]);
        }
        out.extend([&*attribute.name.local, "=\""]);
        escape_attribute(out, &attribute.value);
        out.push('"');
    }
    out.push('>');
    if !is_void(element) {
        with_stack(|| write_nodes(dom, dom.children(node), holds_raw_text(element), out));
        out.extend(["</", element.tag(), ">"]);
    }
}
