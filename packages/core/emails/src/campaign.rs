use component::Result;
use js_compat::uri::encode_uri_component;
use sha2::{Digest, Sha256};

use crate::components::{SUPPORT_URL, page};
use crate::dom::Dom;
use crate::js_text::{is_space, trim};
use crate::markdown::{class, escape_html, to_email_html};
use crate::plain_text::to_plain_text;
use crate::props::RenderedEmail;
use crate::serialize::{inline_styles, serialize};

const RAW_URL_SCHEME: &str = "https://";

#[derive(Clone, Debug, Default)]
pub struct EmailVariables {
    pub name: String,
    pub email: String,
    pub invite_code: Option<String>,
    pub invite_url: Option<String>,
    pub unsubscribe_url: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct EmailMarketing {
    pub postal_address: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct MarkdownEmailInput {
    pub subject: String,
    pub markdown: String,
    pub preview: Option<String>,
    pub marketing: Option<EmailMarketing>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Variable {
    Name,
    Email,
    InviteCode,
    InviteUrl,
}

#[derive(Clone, Debug)]
struct Slot {
    variable: Variable,
    fallback: String,
}

struct FoundSlot<'t> {
    start: usize,
    end: usize,
    variable: Variable,
    fallback: &'t str,
}

impl FoundSlot<'_> {
    fn slot(&self) -> Slot {
        Slot { variable: self.variable, fallback: self.fallback.to_owned() }
    }
}

const NAMES: [(&str, Variable); 4] = [
    ("name", Variable::Name),
    ("email", Variable::Email),
    ("inviteCode", Variable::InviteCode),
    ("inviteUrl", Variable::InviteUrl),
];

/// `{{ name }}` or `{{ name | fallback }}`, where the fallback goes on to the first closing brace.
fn slot_at(source: &str, start: usize) -> Option<FoundSlot<'_>> {
    let after = source[start..].strip_prefix("{{")?.trim_start_matches(is_space);
    let (variable, after) =
        NAMES.into_iter().find_map(|(name, variable)| Some((variable, after.strip_prefix(name)?)))?;
    let after = after.trim_start_matches(is_space);
    let (fallback, after) = match after.strip_prefix('|') {
        Some(fallback) => fallback.split_at(fallback.find('}')?),
        None => ("", after),
    };
    let after = after.strip_prefix("}}")?;
    Some(FoundSlot { start, end: source.len() - after.len(), variable, fallback: trim(fallback) })
}

fn find_slot(source: &str, from: usize) -> Option<FoundSlot<'_>> {
    let starts = source[from..].match_indices('{');
    starts.filter_map(|(offset, _)| slot_at(source, from + offset)).next()
}

fn replace_slots(source: &str, mut replacement: impl FnMut(FoundSlot) -> String) -> String {
    let mut out = String::with_capacity(source.len());
    let mut copied = 0;
    while let Some(found) = find_slot(source, copied) {
        out.push_str(&source[copied..found.start]);
        copied = found.end;
        out.push_str(&replacement(found));
    }
    out.push_str(&source[copied..]);
    out
}

impl Slot {
    fn resolve<'v>(&'v self, variables: &'v EmailVariables) -> &'v str {
        let value = match self.variable {
            Variable::Name => &variables.name,
            Variable::Email => &variables.email,
            Variable::InviteCode => variables.invite_code.as_deref().unwrap_or_default(),
            Variable::InviteUrl => variables.invite_url.as_deref().unwrap_or_default(),
        };
        if value.is_empty() { &self.fallback } else { value }
    }
}

pub fn uses_invite_variables(input: &MarkdownEmailInput) -> bool {
    [Some(&input.subject), Some(&input.markdown), input.preview.as_ref()].into_iter().flatten().any(|source| {
        let mut slots = source.match_indices('{').filter_map(|(start, _)| slot_at(source, start));
        slots.any(|slot| matches!(slot.variable, Variable::InviteCode | Variable::InviteUrl))
    })
}

pub fn fill_email_variables(template: &str, variables: &EmailVariables) -> String {
    replace_slots(template, |found| found.slot().resolve(variables).to_owned())
}

/// Variables become alphanumeric tokens that survive Markdown, URL encoding and upper-casing. The original
/// draws the namespace at random; a digest of the content renders a template to the same bytes every time
/// and, like a random one, cannot be written into that content by accident.
struct Tokens {
    namespace: String,
    slots: Vec<Slot>,
}

impl Tokens {
    fn new(sources: [&str; 3]) -> Self {
        let digest = Sha256::digest(sources.join("\0"));
        Self { namespace: format!("yv{}", hex::encode(&digest[..6])), slots: Vec::new() }
    }

    fn insert(&mut self, source: &str) -> String {
        replace_slots(source, |found| {
            self.slots.push(found.slot());
            format!("{}t{}x", self.namespace, self.slots.len() - 1)
        })
    }

    fn index(&self, text: &str) -> Option<(usize, usize)> {
        let digits = text.bytes().take_while(u8::is_ascii_digit).count();
        let index = text[..digits].parse().ok().filter(|index| *index < self.slots.len())?;
        text[digits..].starts_with(['x', 'X']).then_some((index, digits + 1))
    }

    fn mark_url(&self, href: &str) -> String {
        let token = format!("{}t", self.namespace);
        if let Some(rest) = href.strip_prefix(&token)
            && let Some((index, length)) = self.index(rest)
            && length == rest.len()
            && self.slots[index].variable == Variable::InviteUrl
        {
            return format!("{RAW_URL_SCHEME}{}r{index}x", self.namespace);
        }
        let mut marked = String::with_capacity(href.len());
        let mut copied = 0;
        for (offset, _) in href.match_indices(&token) {
            let after = offset + token.len();
            if self.index(&href[after..]).is_some() {
                marked.push_str(&href[copied..after - 1]);
                marked.push('u');
                copied = after;
            }
        }
        marked.push_str(&href[copied..]);
        marked
    }

    fn segment(&self, source: &str) -> Vec<Segment> {
        let lowercase = source.to_ascii_lowercase();
        let mut segments = Vec::new();
        let mut literal = 0;
        for (offset, namespace) in lowercase.match_indices(&self.namespace) {
            let after = offset + namespace.len();
            let Some((fill, length)) = self.fill(&lowercase[after..]) else { continue };
            let start = match fill {
                Fill::RawUrl(_) if lowercase[literal..offset].ends_with(RAW_URL_SCHEME) => {
                    offset - RAW_URL_SCHEME.len()
                }
                Fill::RawUrl(_) => continue,
                _ => offset,
            };
            segments.push(Segment { literal: source[literal..start].to_owned(), fill });
            literal = after + length;
        }
        segments.push(Segment { literal: source[literal..].to_owned(), fill: Fill::Nothing });
        segments
    }

    fn fill(&self, token: &str) -> Option<(Fill, usize)> {
        const UNSUBSCRIBE: &str = "unsubx";
        if token.starts_with(UNSUBSCRIBE) {
            return Some((Fill::UnsubscribeUrl, UNSUBSCRIBE.len()));
        }
        let kind = match token.as_bytes().first()? {
            b't' => Fill::Text,
            b'u' => Fill::UrlComponent,
            b'r' => Fill::RawUrl,
            _ => return None,
        };
        self.index(&token[1..]).map(|(index, length)| (kind(index), length + 1))
    }
}

#[derive(Clone, Copy, Debug)]
enum Fill {
    Nothing,
    Text(usize),
    UrlComponent(usize),
    RawUrl(usize),
    UnsubscribeUrl,
}

#[derive(Clone, Debug)]
struct Segment {
    literal: String,
    fill: Fill,
}

#[derive(Clone, Debug)]
pub struct MarkdownEmailTemplate {
    subject: String,
    slots: Vec<Slot>,
    html: Vec<Segment>,
    text: Vec<Segment>,
}

impl MarkdownEmailTemplate {
    pub fn render(&self, variables: &EmailVariables) -> RenderedEmail {
        RenderedEmail {
            subject: fill_email_variables(&self.subject, variables),
            html_body: self.fill(&self.html, variables, escape_html),
            text_body: self.fill(&self.text, variables, String::push_str),
        }
    }

    fn fill(&self, segments: &[Segment], variables: &EmailVariables, write: fn(&mut String, &str)) -> String {
        let mut out = String::with_capacity(segments.iter().map(|segment| segment.literal.len() + 32).sum());
        for Segment { literal, fill } in segments {
            out.push_str(literal);
            match *fill {
                Fill::Nothing => {}
                Fill::Text(index) => write(&mut out, self.slots[index].resolve(variables)),
                Fill::UrlComponent(index) => {
                    write(&mut out, &encode_uri_component(self.slots[index].resolve(variables)));
                }
                Fill::RawUrl(index) => {
                    let url = self.slots[index].resolve(variables);
                    write(&mut out, if url.is_empty() { "#" } else { url });
                }
                Fill::UnsubscribeUrl => write(&mut out, variables.unsubscribe_url.as_deref().unwrap_or_default()),
            }
        }
        out
    }
}

fn svelte_hash(html: &str) -> String {
    let mut hash = 5381i32;
    for character in html.chars().rev().filter(|character| *character != '\r') {
        for unit in character.encode_utf16(&mut [0; 2]).iter().rev() {
            hash = (hash << 5).wrapping_sub(hash) ^ i32::from(*unit);
        }
    }
    base36(hash.cast_unsigned())
}

fn base36(mut number: u32) -> String {
    let mut digits = Vec::new();
    loop {
        digits.push(char::from_digit(number % 36, 36).unwrap_or_default());
        number /= 36;
        if number == 0 {
            return digits.iter().rev().collect();
        }
    }
}

fn footer_paragraph(content: &str) -> String {
    format!(
        r#"<p style="font-size:14px;line-height:24px;margin:16px 0" class="{}"><!---->{content}<!----><!----></p>"#,
        class::FOOTER
    )
}

fn footer_link(href: &str, label: &str) -> String {
    format!(
        r#"<a href="{href}" target="_blank" class="{}" style="text-decoration-line:none;color:#067df7"><!---->{label}<!----></a><!---->"#,
        class::FOOTER_LINK
    )
}

/// Written as Svelte does, styles not yet inlined: marked leaves the text after a raw `<code>` unescaped, so
/// an unfinished tag in there swallows what follows and reads it this way.
fn footer(marketing: Option<&EmailMarketing>, namespace: &str) -> String {
    let rule = format!(
        r#"<hr style="width:100%;border:none;border-top-width:1px;border-top-style:solid;border-color:#eaeaea" class="{}"/>"#,
        class::FOOTER_RULE
    );
    let Some(marketing) = marketing else {
        let link = footer_link(SUPPORT_URL, "Get help");
        let notice = footer_paragraph(&format!("FUTO Backups \u{b7} automated message, replies are not read. {link}"));
        return format!("{rule}<!----> <!--[-1--><!---->{notice}<!----><!--]-->");
    };
    let link = footer_link(&format!("{namespace}unsubx"), "Unsubscribe");
    let notice = footer_paragraph(&format!(
        "You're receiving FUTO Backups news because of your account or your interest in the beta. {link}"
    ));
    let address = match marketing.postal_address.as_deref().filter(|address| !address.is_empty()) {
        Some(address) => {
            let address = footer_paragraph(&address.replace('&', "&amp;").replace('<', "&lt;"));
            format!("<!--[0--><!---->{address}<!----><!--]-->")
        }
        None => "<!--[-1--><!--]-->".to_owned(),
    };
    format!("{rule}<!----> <!--[0--><!---->{notice}<!----><!----> {address}<!--]-->")
}

pub fn compile_markdown_email(input: &MarkdownEmailInput) -> Result<MarkdownEmailTemplate> {
    let preview = input.preview.as_deref().unwrap_or_default();
    let mut tokens = Tokens::new([&input.subject, &input.markdown, preview]);
    let preview = tokens.insert(if preview.is_empty() { &input.subject } else { preview });
    let markdown = tokens.insert(&input.markdown);
    let html = to_email_html(&markdown, |href| tokens.mark_url(href))?;

    let page = page(
        &preview,
        |doc| {
            for part in ["<!--", &svelte_hash(&html), "-->", &html, "<!---->"] {
                doc.markup(part);
            }
        },
        |doc| doc.markup(&footer(input.marketing.as_ref(), &tokens.namespace)),
    );

    let mut dom = Dom::parse(&page.into_html());
    inline_styles(&mut dom);
    let html = serialize(&dom);
    Ok(MarkdownEmailTemplate {
        subject: input.subject.clone(),
        text: tokens.segment(&to_plain_text(&html)?),
        html: tokens.segment(&html),
        slots: tokens.slots,
    })
}
