mod campaign;
mod components;
mod document;
mod dom;
mod js_text;
mod markdown;
mod plain_text;
mod props;
mod reader;
mod serialize;
mod templates;
mod text;

pub use campaign::{
    EmailMarketing, EmailVariables, MarkdownEmailInput, MarkdownEmailTemplate, compile_markdown_email,
    fill_email_variables, uses_invite_variables,
};
pub use props::*;
pub use templates::*;
