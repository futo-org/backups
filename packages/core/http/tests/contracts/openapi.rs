use std::path::Path;

use http_server::openapi::{DocumentInfo, Operation};
use js_compat::stringify_pretty;

use super::{admin_routes, api_routes, orchestration_routes};

fn assert_document(info: &DocumentInfo<'_>, operations: &[Operation], tracked: &str) {
    let packages = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let expected = std::fs::read_to_string(packages.join(tracked)).unwrap();
    let document = stringify_pretty(&info.document(operations).unwrap().into()).unwrap();
    for (number, (actual, expected)) in document.lines().zip(expected.lines()).enumerate() {
        assert_eq!(actual, expected, "{tracked}:{}", number + 1);
    }
    assert_eq!(document.trim_end(), expected.trim_end());
}

#[test]
fn api_document_equals_the_tracked_spec() {
    let info = DocumentInfo { title: "yucca", description: "yucca API", servers: &["/"] };
    assert_document(&info, &api_routes::operations(), "yucca-api-client/openapi-specs.json");
}

#[test]
fn admin_document_equals_the_tracked_spec() {
    let info = DocumentInfo { title: "yucca-admin", description: "yucca admin API", servers: &["/"] };
    assert_document(&info, &admin_routes::operations(), "admin-web/openapi-specs.json");
}

#[test]
fn orchestration_document_equals_the_tracked_spec() {
    let info = DocumentInfo { title: "FUTO Backups", description: "FUTO Backups SDK", servers: &[] };
    let operations = orchestration_routes::operations();
    assert_document(&info, &operations, "yucca-sdk/orchestration-api/openapi-specs.json");
}
