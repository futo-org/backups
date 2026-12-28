#![cfg(feature = "server")]

mod support;

use std::sync::Arc;

use backups_shared::email::{
    EmailMessage, EmailRepository, EmailSendOptions, sign_unsubscribe_token, verify_unsubscribe_token,
};
use component::{AbortSignal, Error, FromJs, HttpResponse, ToJs};
use js_compat::{JsObject, JsValue};
use support::world::{AbortAt, World};
use support::{array, assert_json, describe_error, digest, fixture, json, number, rows, text};

fn response(value: &JsValue) -> HttpResponse {
    let [status, status_text, headers, body] = array(value) else { panic!("{value:?}") };
    let body = match body.as_str() {
        Some(body) => body.as_bytes().to_vec(),
        None => hex::decode(text(body.get("hex").unwrap())).unwrap(),
    };
    HttpResponse {
        status: number(status) as u16,
        status_text: text(status_text).to_owned(),
        url: String::new(),
        headers: match headers {
            JsValue::Array(_) => rows(headers).map(|[name, value]| (text(name).into(), text(value).into())).collect(),
            headers => {
                headers.as_object().unwrap().iter().map(|(name, value)| (name.into(), text(value).into())).collect()
            }
        },
        body: body.into(),
    }
}

fn messages(batch: &JsValue) -> Vec<EmailMessage> {
    match batch {
        JsValue::Number(length) => (0..*length as usize)
            .map(|index| EmailMessage {
                to: index.to_string(),
                subject: "s".into(),
                html_body: "h".into(),
                text_body: "t".into(),
                ..EmailMessage::default()
            })
            .collect(),
        batch => array(batch).iter().map(|message| EmailMessage::from_js(message.clone()).unwrap()).collect(),
    }
}

fn planned_abort(plan: &JsValue) -> Option<AbortAt> {
    let plan = array(plan);
    let index = plan.get(1).map(|index| number(index) as usize)?;
    Some(match text(&plan[0]) {
        "sleep" => AbortAt::Sleep(index),
        "fetch" => AbortAt::Fetch(index),
        _ => AbortAt::Log(index),
    })
}

fn describe_failure(error: &Error) -> JsObject {
    describe_error(error).with("cause", error.cause().map(describe_error))
}

async fn run(world: &World, repository: &EmailRepository, scenario: &JsValue) -> JsValue {
    world.now.fetch_add(number(scenario.get("pause").unwrap()) as i64, std::sync::atomic::Ordering::Relaxed);
    world.trace.lock().unwrap().clear();
    *world.responses.lock().unwrap() =
        array(scenario.get("responses").unwrap()).iter().map(|value| Ok(response(value))).collect();
    let signal = scenario.get("abort").map(|_| AbortSignal::new());
    let plan = scenario.get("abort").map(planned_abort);
    if let (Some(None), Some(signal)) = (plan, &signal) {
        signal.abort(Error::aborted());
    }
    *world.abort.lock().unwrap() = plan.flatten().zip(signal.clone());
    let idempotency_key = scenario.get("idempotencyKey").map(|key| text(key).to_owned());
    let options = EmailSendOptions { idempotency_key, signal };
    let outcome = match scenario.get("batch") {
        Some(batch) => repository.send_batch(messages(batch), options).await.map(|results| results.to_js()),
        None => {
            let message = EmailMessage::from_js(scenario.get("message").unwrap().clone()).unwrap();
            repository.send(message, options).await.map(|()| JsValue::Null)
        }
    };
    match outcome {
        Ok(JsValue::Array(results)) if results.len() > 50 => {
            JsObject::new().with("ok", digest(&json(&JsValue::Array(results))))
        }
        Ok(result) => JsObject::new().with("ok", result),
        Err(error) => JsObject::new().with("error", describe_failure(&error)),
    }
    .into()
}

fn compact(entry: &JsValue) -> JsValue {
    let mut entry = entry.clone();
    if let JsValue::Array(columns) = &mut entry
        && let Some(JsValue::Object(details)) = columns.get_mut(1)
        && let Some(body) = details.get("body").map(|body| text(body).to_owned())
        && body.encode_utf16().count() > 700
    {
        details.insert("body", digest(&body));
    }
    entry
}

#[tokio::test]
async fn sends_like_the_typescript_repository() {
    let vectors = fixture("email.json");
    for [variables, enabled, expected_error, scenarios] in rows(vectors.get("environments").unwrap()) {
        let world = World::at(number(vectors.get("now").unwrap()) as i64);
        *world.variables.lock().unwrap() =
            variables.as_object().unwrap().iter().map(|(name, value)| (name.into(), text(value).into())).collect();
        let repository = match EmailRepository::new(Arc::clone(&world).ctx()) {
            Ok(repository) => repository,
            Err(error) => {
                assert_json(&describe_error(&error).into(), expected_error, &json(variables));
                continue;
            }
        };
        assert_eq!(Some(repository.is_enabled()), enabled.as_bool(), "{variables:?}");
        for [scenario, result, trace, now] in rows(scenarios) {
            let context = format!("{} {}", json(variables), json(scenario));
            let actual = run(&world, &repository, scenario).await;
            let actual_trace: Vec<JsValue> = world.trace.lock().unwrap().iter().map(compact).collect();
            assert_json(&actual_trace.into(), trace, &context);
            assert_json(&actual, result, &context);
            assert_eq!(world.now.load(std::sync::atomic::Ordering::Relaxed) as f64, number(now), "{context}");
        }
    }
}

#[test]
fn unsubscribe_tokens() {
    let vectors = fixture("email.json");
    for [email, secret, token] in rows(vectors.get("signed").unwrap()) {
        assert_eq!(sign_unsubscribe_token(text(email), text(secret)), text(token));
    }
    for [token, secret, email] in rows(vectors.get("verified").unwrap()) {
        let actual = verify_unsubscribe_token(text(token), text(secret));
        assert_eq!(actual.as_deref(), email.as_str(), "{token:?} {secret:?}");
    }
}
