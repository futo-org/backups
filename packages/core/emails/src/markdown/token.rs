pub type InlineId = usize;

#[derive(Debug)]
pub enum BlockToken {
    Space { raw: String },
    Code { text: String },
    Heading { depth: usize, inline: InlineId },
    HorizontalRule,
    Blockquote(Blockquote),
    List(List),
    Html { text: String },
    Definition,
    Table(Table),
    Paragraph { text: String, inline: InlineId },
    Text { text: String, inline: InlineId },
    Checkbox { checked: bool },
}

#[derive(Debug)]
pub struct Blockquote {
    pub raw: String,
    pub text: String,
    pub tokens: Vec<BlockToken>,
}

#[derive(Debug)]
pub struct List {
    pub raw: String,
    pub start: Option<u32>,
    pub loose: bool,
    pub items: Vec<ListItem>,
}

#[derive(Debug)]
pub struct ListItem {
    pub raw: String,
    pub text: String,
    pub task: bool,
    pub tokens: Vec<BlockToken>,
}

#[derive(Debug)]
pub struct Table {
    pub aligns: Vec<Option<&'static str>>,
    pub header: Vec<InlineId>,
    pub rows: Vec<Vec<InlineId>>,
}

#[derive(Debug)]
pub enum InlineToken {
    Text { text: String, verbatim: bool },
    Escape { text: String },
    Html { text: String },
    Link { href: String, title: String, tokens: Vec<InlineToken> },
    Image { href: String, title: String, text: String },
    Strong(Vec<InlineToken>),
    Emphasis(Vec<InlineToken>),
    Strikethrough(Vec<InlineToken>),
    Code { text: String },
    Break,
    Checkbox { checked: bool },
}
