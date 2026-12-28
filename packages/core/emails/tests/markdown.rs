#![allow(clippy::disallowed_methods)]

mod support;

use emails::*;
use serde_json::Value;
use support::{cases, digest, fixture, optional_text, report, text};

fn input(value: &Value) -> MarkdownEmailInput {
    MarkdownEmailInput {
        subject: text(&value["subject"]),
        markdown: text(&value["markdown"]),
        preview: optional_text(&value["preview"]),
        marketing: value
            .get("marketing")
            .map(|marketing| EmailMarketing { postal_address: optional_text(&marketing["postalAddress"]) }),
    }
}

fn recipient(value: &Value) -> EmailVariables {
    EmailVariables {
        name: text(&value["name"]),
        email: text(&value["email"]),
        invite_code: optional_text(&value["inviteCode"]),
        invite_url: optional_text(&value["inviteUrl"]),
        unsubscribe_url: optional_text(&value["unsubscribeUrl"]),
    }
}

fn render(case: &Value) -> Result<RenderedEmail, String> {
    compile_markdown_email(&input(&case[0]))
        .map(|template| template.render(&recipient(&case[1])))
        .map_err(|error| error.message().to_owned())
}

#[test]
fn sample_campaigns_equal_the_originals() {
    let mut samples = 0;
    for entry in std::fs::read_dir(fixture("campaigns")).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|extension| extension == "json") {
            let case: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let email = render(&case).unwrap();
            assert_eq!(email.subject, text(&case[2]));
            assert_eq!(email.html_body, std::fs::read_to_string(path.with_extension("html")).unwrap());
            assert_eq!(email.text_body, std::fs::read_to_string(path.with_extension("txt")).unwrap());
            samples += 1;
        }
    }
    assert_eq!(samples, 6);
}

#[test]
fn generated_campaigns_equal_the_originals() {
    let cases = cases("markdown.jsonl", "EMAIL_MARKDOWN_CASES");
    let failures: Vec<_> = cases
        .iter()
        .filter_map(|case| {
            let actual = render(case).map(|email| [email.subject, digest(&email.html_body), digest(&email.text_body)]);
            let expected = match case[2].as_str() {
                Some(message) => Err(message.to_owned()),
                None => Ok([text(&case[2][0]), text(&case[2][1]), text(&case[2][2])]),
            };
            (actual != expected).then(|| format!("{actual:?}\n{expected:?}\n{case}"))
        })
        .collect();
    report(&failures, cases.len());
}

#[test]
fn invite_variables_are_found_like_the_originals() {
    let cases = cases("markdown.jsonl", "EMAIL_MARKDOWN_CASES");
    let with_invite = cases.iter().filter(|case| case[3].as_bool().unwrap()).count();
    assert!(with_invite > 0 && with_invite < cases.len());
    for case in &cases {
        assert_eq!(uses_invite_variables(&input(&case[0])), case[3].as_bool().unwrap(), "{case}");
    }
}

#[test]
fn deep_nesting_equals_the_originals() {
    let cases = cases("nesting.jsonl", "EMAIL_NESTING_CASES");
    let failures: Vec<_> = cases
        .iter()
        .filter_map(|case| {
            let count = usize::try_from(case[2].as_u64().unwrap()).unwrap();
            let (opening, closing) = (text(&case[0]).repeat(count), text(&case[1]).repeat(count));
            let input = MarkdownEmailInput {
                subject: "s".to_owned(),
                markdown: format!("{opening}x{closing}"),
                ..MarkdownEmailInput::default()
            };
            let actual = match compile_markdown_email(&input) {
                Ok(template) => {
                    let email = template.render(&EmailVariables::default());
                    serde_json::json!([digest(&email.html_body), digest(&email.text_body)])
                }
                Err(error) => Value::from(error.message()),
            };
            (actual != case[3]).then(|| format!("{actual}\n{case}"))
        })
        .collect();
    report(&failures, cases.len());
}
