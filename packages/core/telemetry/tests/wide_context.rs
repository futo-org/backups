use js_compat::{JsObject, JsValue, stringify};
use telemetry::WideContextRepository;

fn applied(context: &WideContextRepository) -> String {
    let mut event = JsObject::new();
    context.apply_context(&mut event);
    stringify(&JsValue::Object(event)).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_requests_keep_their_own_context() {
    assert!(WideContextRepository::current().is_none());
    let requests = (0..64).map(|index| {
        tokio::spawn(async move {
            let context = WideContextRepository::new();
            context
                .scope(async {
                    for step in 0..10 {
                        tokio::task::yield_now().await;
                        WideContextRepository::current().unwrap().add_context("request", (index * 100 + step).into());
                    }
                })
                .await;
            assert!(WideContextRepository::current().is_none());
            assert_eq!(applied(&context), format!("{{\"request\":{}}}", index * 100 + 9));
        })
    });
    for request in requests.collect::<Vec<_>>() {
        request.await.unwrap();
    }
}

#[tokio::test]
async fn a_nested_scope_shadows_the_outer_one() {
    let (outer, inner) = (WideContextRepository::new(), WideContextRepository::new());
    outer
        .scope(async {
            inner.scope(async { WideContextRepository::current().unwrap().set_error_cause("inner".into()) }).await;
            WideContextRepository::current().unwrap().add_context("scope", "outer".into());
        })
        .await;
    assert_eq!(applied(&inner), r#"{"error.cause":"inner"}"#);
    assert_eq!(applied(&outer), r#"{"scope":"outer"}"#);
}
