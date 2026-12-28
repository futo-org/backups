use std::path::Path;
use std::{fs, io};

use http_server::openapi::{DocumentError, DocumentInfo, Operation};
use js_compat::{JsObject, stringify_pretty};

#[derive(Clone, Copy, Debug)]
pub struct OpenApiOptions {
    pub title: &'static str,
    pub description: &'static str,
    pub output_path: &'static str,
}

impl OpenApiOptions {
    pub fn specification(&self, operations: &[Operation]) -> Result<JsObject, DocumentError> {
        DocumentInfo { title: self.title, description: self.description, servers: &["/"] }.document(operations)
    }

    pub fn write(&self, specification: JsObject, package: &Path) -> io::Result<()> {
        let text = stringify_pretty(&specification.into()).unwrap_or_default();
        fs::write(package.join(self.output_path), text)
    }
}
