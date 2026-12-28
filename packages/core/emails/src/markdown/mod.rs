mod anchored;
mod block;
mod inline;
mod lexer;
mod render;
mod rules;
mod runs;
mod scan;
mod text;
mod token;

use component::Result;

pub use lexer::with_stack;
pub use render::{class, escape_html};
pub use scan::collapse_spaces;

pub fn to_email_html(markdown: &str, rewrite_url: impl Fn(&str) -> String) -> Result<String> {
    Ok(render::render(&lexer::lex(markdown)?, rewrite_url))
}
