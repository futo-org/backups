use js_compat::{JsObject, JsValue, json_parse, stringify, stringify_pretty, stringify_within};

const LEVELS: usize = 100_000;

fn nested(open: &str, close: &str) -> String {
    format!("{}1{}", open.repeat(LEVELS), close.repeat(LEVELS))
}

fn on_a_small_stack(test: impl FnOnce() + Send) {
    std::thread::scope(|scope| {
        std::thread::Builder::new().stack_size(256 * 1024).spawn_scoped(scope, test).unwrap().join().unwrap();
    });
}

#[test]
fn any_depth_survives_a_round_trip() {
    for (open, close) in [("[", "]"), ("{\"a\":", "}"), ("[{\"a\":", "}]"), ("[0,", ",0]")] {
        on_a_small_stack(|| {
            let text = nested(open, close);
            let value = json_parse(&text).unwrap();
            assert!(stringify(&value).unwrap() == text);
            let mut copy = value.clone();
            assert!(copy == value);
            assert!(format!("{value:?}").len() > LEVELS);
            assert_eq!(copy.get("missing"), None);
            copy = JsValue::Null;
            assert!(copy != value);
        });
    }
}

#[test]
fn pretty_printing_survives_depth() {
    on_a_small_stack(|| {
        let text = format!("{}{}", "[".repeat(5000), "]".repeat(5000));
        let pretty = stringify_pretty(&json_parse(&text).unwrap()).unwrap();
        assert!(pretty.split_whitespace().collect::<String>() == text);
    });
}

#[test]
fn only_values_that_leave_the_fast_path_of_v8_overflow() {
    let deep = |levels: usize| json_parse(&format!("{}{}", "[".repeat(levels), "]".repeat(levels))).unwrap();
    let plain = JsObject::new().with("value", deep(10));
    let object_count =
        |count: usize| (0..count).fold(plain.clone(), |object, index| object.with(format!("k{index}"), 1));
    let fails = |object: JsObject| stringify_within(&object.into(), 10).is_err();
    assert!(!fails(plain.clone()) && !fails(object_count(126)));
    assert!(fails(object_count(127)));
    assert!(fails(plain.clone().with("0", 1)));
    assert!(fails(plain.clone().with("at", js_compat::JsDate(0))));
    assert!(fails(plain.with("query", JsObject::bare())));
    assert!(!fails(JsObject::bare().with("value", deep(9))));
}
