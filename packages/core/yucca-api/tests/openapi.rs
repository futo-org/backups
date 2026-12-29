use std::fs;
use std::path::Path;

use js_compat::{JsObject, JsValue, json_parse};
use yucca_api::constants::{ADMIN_OPENAPI, API_OPENAPI};
use yucca_api::utils::openapi::OpenApiOptions;

fn without_operations(specification: JsValue) -> JsValue {
    let JsValue::Object(mut specification) = specification else { panic!("a specification is an object") };
    specification.insert("paths", JsObject::new());
    specification.insert("components", JsObject::new().with("schemas", JsObject::new()));
    specification.into()
}

fn assert_describes_as_the_original(options: &OpenApiOptions) {
    let package = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../yucca-api");
    let original = fs::read_to_string(package.join(options.output_path)).unwrap();
    let specification = options.specification(&[]).unwrap();

    assert_eq!(JsValue::from(specification), without_operations(json_parse(&original).unwrap()));
}

#[test]
fn the_specifications_describe_the_same_apis_as_the_original() {
    assert_describes_as_the_original(&API_OPENAPI);
    assert_describes_as_the_original(&ADMIN_OPENAPI);
}

#[test]
fn a_written_specification_has_the_layout_of_the_original() {
    let package = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../yucca-api");
    let original = fs::read_to_string(package.join(API_OPENAPI.output_path)).unwrap();
    let directory = Path::new(env!("CARGO_TARGET_TMPDIR")).join("openapi");
    let output = directory.join(API_OPENAPI.output_path);
    fs::create_dir_all(&directory).unwrap();
    fs::create_dir_all(output.parent().unwrap()).unwrap();

    let JsValue::Object(specification) = json_parse(&original).unwrap() else { panic!("not an object") };
    API_OPENAPI.write(specification, &directory).unwrap();

    assert_eq!(fs::read_to_string(output).unwrap(), original.trim_end());
}
