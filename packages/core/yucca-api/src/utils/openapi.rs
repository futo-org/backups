use std::path::Path;

use component::Result;
use http_server::openapi::{DocumentError, DocumentInfo, Operation};
use js_compat::{JsObject, stringify_pretty};

use crate::utils::files;

#[derive(Clone, Copy, Debug)]
pub struct OpenApiOptions {
    pub title: &'static str,
    pub description: &'static str,
    pub output_path: &'static str,
}

impl OpenApiOptions {
    pub fn specification(&self, operations: &[Operation]) -> std::result::Result<JsObject, DocumentError> {
        DocumentInfo { title: self.title, description: self.description, servers: &["/"] }.document(operations)
    }

    pub fn write(&self, specification: JsObject, package: &Path) -> Result<()> {
        let text = stringify_pretty(&specification.into()).unwrap_or_default();
        files::write_text(&files::resolve(package, self.output_path).to_string_lossy(), &text)
    }
}
