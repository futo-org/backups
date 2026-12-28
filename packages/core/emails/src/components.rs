use crate::document::Document;
use crate::js_text::{substring_with_replacement, utf16_len};
use crate::text::Block;

pub const SUPPORT_URL: &str = "https://docs.futo.cloud/help/support";
const PREVIEW_LENGTH: usize = 150;
const PREVIEW_FILLER: &str = "&nbsp;\u{200c}\u{200b}\u{200d}\u{200e}\u{200f}\u{feff}";

const SECTION_ATTRIBUTES: &str =
    " align=\"center\" width=\"100%\" border=\"0\" cellspacing=\"0\" cellpadding=\"0\" role=\"presentation\"";
const CONTAINER_ATTRIBUTES: &str =
    " align=\"center\" width=\"100%\" role=\"presentation\" cellspacing=\"0\" cellpadding=\"0\" border=\"0\"";
const TABLE: Block = Block::Plain { breaks: 2 };

macro_rules! paragraph_style {
    ($style:literal) => {
        concat!("font-size:14px;line-height:24px;margin:16px 0", $style)
    };
}

pub mod paragraph {
    pub const BODY: &str = paragraph_style!("");
    pub const COMPACT: &str = paragraph_style!(";margin:0");
    pub const SNUG: &str = paragraph_style!(";margin-top:8px;margin-bottom:8px");
    pub const NO_TOP: &str = paragraph_style!(";margin-top:0");
    pub const DEADLINE: &str = paragraph_style!(";margin-bottom:0;font-weight:600");
    pub const AT_RISK: &str = paragraph_style!(";margin:0;font-weight:600;color:rgb(220, 38, 38)");
    pub const NOTE: &str = paragraph_style!(";font-size:14px;line-height:20px;color:rgb(115, 115, 115)");
    pub const FALLBACK: &str =
        paragraph_style!(";overflow-wrap: anywhere;font-size:14px;line-height:20px;color:rgb(115, 115, 115)");
    pub const FOOTER: &str =
        paragraph_style!(";text-align:center;font-size:12px;line-height:16px;color:rgb(89, 89, 89)");
    pub const DANGER: &str =
        paragraph_style!(";font-size:18px;line-height:28px;font-weight:600;color:rgb(220, 38, 38)");
    pub const WARNING: &str =
        paragraph_style!(";font-size:18px;line-height:28px;font-weight:600;color:rgb(180, 83, 9)");
    pub const SUCCESS: &str =
        paragraph_style!(";font-size:18px;line-height:28px;font-weight:600;color:rgb(21, 128, 61)");
}

pub mod title {
    pub const PLAIN: &str = "margin-top:0;margin-bottom:16px;font-size:18px;line-height:28px;font-weight:600";
    pub const DANGER: &str =
        "margin-top:0;margin-bottom:16px;font-size:18px;line-height:28px;font-weight:600;color:rgb(220, 38, 38)";
    pub const COMPACT: &str = "margin:0;font-size:18px;line-height:28px;font-weight:600";
}

macro_rules! card_style {
    ($margin:literal, $middle:literal) => {
        concat!(
            "margin-top:",
            $margin,
            ";margin-bottom:",
            $margin,
            ";border-radius:12px;",
            $middle,
            ";padding-left:20px;padding-right:20px;padding-top:16px;padding-bottom:16px"
        )
    };
}

pub mod section {
    pub const CARD: &str = card_style!("16px", "background-color:rgb(245, 245, 245)");
    pub const SPACED_CARD: &str = card_style!("24px", "background-color:rgb(245, 245, 245)");
    pub const AT_RISK: &str =
        card_style!("16px", "border-style:solid;border-width:2px;border-style:solid;border-color:rgb(220, 38, 38)");
    pub const BUTTON: &str = "margin-top:32px;margin-bottom:32px;text-align:center";
    pub const INVITE_CODE: &str = "margin-top:24px;margin-bottom:24px;border-radius:12px;background-color:rgb(245, 245, 245);padding-left:16px;padding-right:16px;padding-top:20px;padding-bottom:20px;text-align:center;font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New',\n    monospace;font-size:24px;line-height:32px;letter-spacing:1.6px;color:rgb(70, 70, 70)";
}

macro_rules! button_style {
    ($color:literal) => {
        concat!(
            "line-height:100%;text-decoration:none;display:inline-block;max-width:100%;border-radius:8px;background-color:",
            $color,
            ";padding-left:24px;padding-right:24px;padding-top:12px;padding-bottom:12px;font-size:16px;line-height:24px;font-weight:500;color:rgb(255, 255, 255)"
        )
    };
}

pub mod button {
    pub const PRIMARY: &str = button_style!("rgb(185, 82, 1)");
    pub const DANGER: &str = button_style!("rgb(220, 38, 38)");
}

mod link {
    pub const PLAIN: &str = "text-decoration-line:none;color:#067df7";
    pub const TEXT: &str =
        "text-decoration-line:none;color:#067df7;color:rgb(151, 64, 1);text-decoration-line:underline";
    pub const MUTED: &str =
        "text-decoration-line:none;color:#067df7;color:rgb(89, 89, 89);text-decoration-line:underline";
}

/// The Svelte SSR markers ship in every email. Production serves the dev build of the templates
/// (`.mise/config.toml` pins `NODE_ENV=development`), whose `{@html}` markers carry a hash.
impl Document {
    fn anchor(&mut self) {
        self.markup("<!---->");
    }

    pub fn next(&mut self) {
        self.anchor();
        self.space();
    }

    pub fn last(&mut self) {
        self.anchor();
    }

    pub fn lead(&mut self, text: &str) {
        self.anchor();
        self.text(text);
    }

    pub fn branch(&mut self, index: usize, content: impl FnOnce(&mut Self)) {
        self.markup(["<!--[0-->", "<!--[1-->", "<!--[2-->"][index]);
        content(self);
        self.markup("<!--]-->");
    }

    pub fn otherwise(&mut self, content: impl FnOnce(&mut Self)) {
        self.markup("<!--[-1-->");
        content(self);
        self.markup("<!--]-->");
    }

    pub fn strong(&mut self, text: &str) {
        self.markup("<strong>");
        self.text(text);
        self.markup("</strong>");
    }

    pub fn paragraph(&mut self, style: &str, content: impl FnOnce(&mut Self)) {
        self.element("p", style, Block::Plain { breaks: 2 }, content);
    }

    pub fn title(&mut self, style: &str, content: impl FnOnce(&mut Self)) {
        self.element("h2", style, Block::Heading { leading: 3 }, content);
    }

    fn element(&mut self, tag: &str, style: &str, block: Block, content: impl FnOnce(&mut Self)) {
        self.anchor();
        self.block(tag, "", style, block, |doc| {
            content(doc);
            doc.markup("<!----><!---->");
        });
        self.anchor();
    }

    pub fn labelled(&mut self, label: &str, value: &str) {
        self.paragraph(paragraph::COMPACT, |doc| {
            doc.strong(label);
            doc.space();
            doc.text(value);
        });
    }

    pub fn section(&mut self, style: &str, content: impl FnOnce(&mut Self)) {
        self.block("table", SECTION_ATTRIBUTES, style, TABLE, |doc| {
            doc.markup("<tbody><tr><td>");
            content(doc);
            doc.markup("<!----></td></tr></tbody>");
        });
    }

    fn container(&mut self, style: &str, content: impl FnOnce(&mut Self)) {
        self.block("table", CONTAINER_ATTRIBUTES, style, TABLE, |doc| {
            doc.markup("<tbody><tr style=\"width: 100%;\"><td>");
            content(doc);
            doc.markup("<!----></td></tr></tbody>");
        });
    }

    pub fn button(&mut self, href: &str, style: &str, label: &str) {
        self.section(section::BUTTON, |doc| {
            doc.link(href, style, |doc| {
                doc.markup("<span><!--1koam05--><!--[if mso]><i style=\"letter-spacing: 0px;mso-font-width:-100%;mso-text-raise:0pt\" hidden>&nbsp;</i><![endif]--><!----></span>");
                doc.space();
                doc.markup("<span style=\"max-width:100%;display:inline-block;line-height:120%;text-decoration:none;text-transform:none;mso-padding-alt:0px\">");
                doc.lead(label);
                doc.markup("<!----></span>");
                doc.space();
                doc.markup("<span style=\"display: none;\"><!--93zljc--><!--[if mso]><i style=\"letter-spacing: 0px;mso-font-width:-100%\" hidden>&nbsp;</i><![endif]--><!----></span>");
            });
        });
    }

    pub fn plain_link(&mut self, href: &str, label: &str) {
        self.styled_link(href, link::PLAIN, label);
    }

    pub fn text_link(&mut self, href: &str, label: &str) {
        self.link(href, link::TEXT, |doc| {
            doc.lead(label);
            doc.markup("<!----><!---->");
        });
        self.anchor();
    }

    fn styled_link(&mut self, href: &str, style: &str, label: &str) {
        self.link(href, style, |doc| {
            doc.lead(label);
            doc.anchor();
        });
        self.anchor();
    }

    pub fn button_fallback(&mut self, href: &str) {
        self.paragraph(paragraph::FALLBACK, |doc| {
            doc.lead("If the button doesn't work, open ");
            doc.text_link(href, href);
            doc.text(".");
        });
    }

    fn preview(&mut self, preview: &str) {
        let visible = utf16_len(preview).min(PREVIEW_LENGTH);
        self.markup("<div id=\"__better-svelte-email-preview\" style=\"display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0\" data-skip-in-text=\"true\">");
        self.hidden_text(&substring_with_replacement(preview, PREVIEW_LENGTH));
        self.markup(" <div>");
        for _ in visible..PREVIEW_LENGTH {
            self.markup(PREVIEW_FILLER);
        }
        self.markup("</div></div>");
    }

    fn support_footer(&mut self) {
        self.horizontal_line("width:100%;border:none;border-top-width:1px;border-top-style:solid;border-color:#eaeaea;margin-top:32px;border-color:rgb(229, 229, 229)");
        self.next();
        self.otherwise(|doc| {
            doc.paragraph(paragraph::FOOTER, |doc| {
                doc.lead("FUTO Backups \u{b7} automated message, replies are not read. ");
                doc.styled_link(SUPPORT_URL, link::MUTED, "Get help");
            });
        });
    }
}

pub fn layout(preview: &str, content: impl FnOnce(&mut Document)) -> Document {
    page(preview, content, Document::support_footer)
}

pub fn page(preview: &str, content: impl FnOnce(&mut Document), footer: impl FnOnce(&mut Document)) -> Document {
    let mut doc = Document::new();
    doc.markup("<!--[--><!--10l900b--><!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\" \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\"><!----><html id=\"__better-svelte-email\" lang=\"en\" dir=\"ltr\"><head><meta http-equiv=\"content-type\" content=\"text/html; charset=UTF-8\"> <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\"> <meta name=\"x-apple-disable-message-reformatting\"> <meta http-equiv=\"x-ua-compatible\" content=\"IE=edge\"> <!----></head><!----> <body>");
    doc.block("table", SECTION_ATTRIBUTES, "", TABLE, |doc| {
        doc.markup("<tbody><tr><td style=\"margin:0;background-color:rgb(245, 245, 245);padding:8px;font-family:ui-sans-serif, system-ui, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol',\n    'Noto Color Emoji';font-size:16px;line-height:24px;color:rgb(70, 70, 70)\">");
        doc.preview(preview);
        doc.next();
        doc.container("max-width:37.5em;margin-left:auto;margin-right:auto;margin-top:40px;margin-bottom:40px;max-width:448px", |doc| {
            doc.container("max-width:37.5em;border-radius:24px;border-style:solid;border-width:1px;border-style:solid;border-color:rgb(212, 212, 212);background-color:rgb(255, 255, 255);padding:40px", |doc| {
                doc.element("h1", "margin-top:0;margin-bottom:24px;text-align:center;font-size:24px;line-height:32px;font-weight:600;color:rgb(70, 70, 70)", Block::Heading { leading: 3 }, |doc| doc.lead("FUTO Backups"));
                doc.next();
                content(doc);
                doc.anchor();
            });
            doc.next();
            footer(doc);
        });
        doc.markup("<!----><!----></td></tr></tbody>");
    });
    doc.markup("</body><!----><!----></html><!--]-->");
    doc
}
