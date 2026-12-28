use std::io::Read;
use std::sync::{Arc, OnceLock};

use brotli_decompressor::Decompressor;
use bytes::Bytes;
use component::Result;
use http::Method;
use http::header::CONTENT_TYPE;
use js_compat::uri::decode_uri_component;
use js_compat::{JsObject, JsValue, json_parse, stringify, stringify_pretty};

use super::file::{self, Entity};
use super::head::Head;
use super::reply::{Body, Conditions, empty, full};
use crate::openapi::yaml;

const PAGE: &str = include_str!("../../assets/swagger-ui.html");
const SCRIPT: &str = include_str!("../../assets/swagger-ui-init.js");
const FILES: &[u8] = include_bytes!("../../assets/swagger-ui.br");
const PACKED_BUFFER: usize = 64 * 1024;

pub(super) struct Documentation {
    pub page: Bytes,
    /// The page when the target ends with a slash: its links are relative.
    pub page_below: Bytes,
    pub script: Bytes,
    pub json: Bytes,
    pub yaml: Bytes,
}

fn text(value: Option<String>) -> Bytes {
    value.unwrap_or_default().into()
}

impl Documentation {
    pub fn new(document: JsObject, title: &str) -> Self {
        let page = |base: &str| PAGE.replacen("{title}", title, 1).replace("{base}", base).into();
        let document = JsValue::from(document);
        let (json, yaml) = (text(stringify(&document)), yaml::dump(&document).into());
        let custom = JsObject::new().with("persistAuthorization", true);
        let options = JsObject::new().with("swaggerDoc", document).with("customOptions", custom);
        let options = stringify_pretty(&options.into()).unwrap_or_default();
        Self {
            page: page("./doc/"),
            page_below: page("./"),
            script: SCRIPT.replacen("{options}", &options, 1).into(),
            json,
            yaml,
        }
    }
}

struct EmbeddedFile {
    name: String,
    content_type: String,
    content: Bytes,
}

/// `express.static` over the files of `swagger-ui-dist`, unpacked when the first one is asked for.
#[derive(Clone, Default)]
pub(super) struct StaticFiles(Arc<OnceLock<(f64, Vec<EmbeddedFile>)>>);

fn unpack() -> (f64, Vec<EmbeddedFile>) {
    let mut packed = Vec::new();
    Decompressor::new(FILES, PACKED_BUFFER).read_to_end(&mut packed).expect("the packed files are intact");
    let packed = Bytes::from(packed);
    let end = packed.iter().position(|byte| *byte == b'\n').expect("the packed files have an index");
    let index = std::str::from_utf8(&packed[..end]).ok().and_then(|index| json_parse(index).ok()).unwrap_or_default();
    let mut start = end + 1;
    let mut read = |file: &JsValue| {
        let [JsValue::String(name), JsValue::Number(size), JsValue::String(content_type)] = file.as_array()? else {
            return None;
        };
        let content = packed.slice(start..start + *size as usize);
        start += content.len();
        Some(EmbeddedFile { name: name.clone(), content_type: content_type.clone(), content })
    };
    let files = index.get("files").and_then(JsValue::as_array).unwrap_or_default();
    let modified = index.get("modified").and_then(JsValue::as_f64).unwrap_or_default();
    (modified, files.iter().filter_map(&mut read).collect())
}

/// The file a path names, as `send` resolves it. A directory stands for its `index.html`.
fn resolve(path: &str) -> Option<String> {
    let decoded = decode_uri_component(path).ok().filter(|path| !path.contains('\0'))?;
    let mut names = Vec::new();
    for name in decoded.split('/').filter(|name| !matches!(*name, "" | ".")) {
        if name == ".." {
            names.pop()?;
        } else {
            names.push(name);
        }
    }
    if path.ends_with('/') {
        names.push("index.html");
    }
    Some(names.join("/"))
}

impl StaticFiles {
    /// Nothing when there is no such file, and the request goes on to the routes.
    pub async fn send(&self, conditions: &Conditions, head: &mut Head, path: &str) -> Option<Result<Body>> {
        if !matches!(conditions.method, Method::GET | Method::HEAD) {
            return None;
        }
        let name = resolve(path)?;
        let files = self.clone();
        tokio::task::spawn_blocking(move || files.0.get_or_init(unpack).0).await.ok()?;
        let (modified_ms, files) = self.0.get()?;
        let file = files.iter().find(|file| file.name == name)?;
        Some(send(conditions, head, file, *modified_ms))
    }
}

fn send(conditions: &Conditions, head: &mut Head, file: &EmbeddedFile, modified_ms: f64) -> Result<Body> {
    let entity = Entity { size: file.content.len() as u64, modified_ms };
    entity.announce(head)?;
    file::set(head, CONTENT_TYPE, &file.content_type)?;
    let Some((start, length)) = entity.select(conditions, head)? else { return Ok(empty()) };
    if conditions.method == Method::HEAD {
        return Ok(empty());
    }
    let start = start as usize;
    Ok(full(file.content.slice(start..start + length as usize)))
}

#[cfg(test)]
mod tests {
    use super::resolve;

    #[test]
    fn paths_resolve_like_send() {
        for (path, name) in [
            ("/swagger-ui.css", Some("swagger-ui.css")),
            ("//a/./b", Some("a/b")),
            ("//", Some("index.html")),
            ("/a%2Fb/", Some("a/b/index.html")),
            ("/a/../b", Some("b")),
            ("/../b", None),
            ("/%00", None),
            ("/%zz", None),
        ] {
            assert_eq!(resolve(path).as_deref(), name, "{path}");
        }
    }
}
