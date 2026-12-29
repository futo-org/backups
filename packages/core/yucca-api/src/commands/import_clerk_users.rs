use std::process::ExitCode;

use component::{Error, Result, ToJs};
use http_server::schema::{object, string};
use js_compat::{JsObject, JsValue, json_parse, stringify_pretty};

use super::arguments::{Arguments, Kind};
use crate::app::Machine;
use crate::repositories::clerk::ClerkRepository;
use crate::utils::clerk_import::{
    ClerkImportOptions, ClerkImportPlan, get_password_hashes, parse_zitadel_export, plan_clerk_import, run_clerk_import,
};
use crate::utils::files;
use crate::utils::js::{from_js_error, from_zod_error};

const OPTIONS: [(&str, Kind); 4] =
    [("apply", Kind::Flag), ("sync-passwords-since", Kind::Text), ("org", Kind::Text), ("mapping", Kind::Text)];
const SECRET_KEY: &str = "CLERK_SECRET_KEY";
const USAGE: &str = "usage: import-clerk-users <zitadel-export.json> [--org <id>]... \
                     [--sync-passwords-since <previous-export.json>] [--apply --mapping <out.json>]";

async fn read_json(path: &str) -> Result<JsValue> {
    json_parse(&files::read_text(path).await?).map_err(from_js_error)
}

fn secret_key(machine: &Machine) -> Result<String> {
    let given = machine.env.get(SECRET_KEY);
    let environment = if given.is_undefined() { JsObject::new() } else { JsObject::new().with(SECRET_KEY, given) };
    let parsed = object([(SECRET_KEY, string().starts_with("sk_"))]).parse(environment.into());
    let parsed = parsed.map_err(|error| from_zod_error(&error))?;
    Ok(parsed.get(SECRET_KEY).and_then(JsValue::as_str).unwrap_or_default().to_owned())
}

fn summarize(mode: &str, zitadel_users: usize, plan: &ClerkImportPlan) -> JsObject {
    JsObject::new()
        .with("mode", mode)
        .with("zitadelUsers", zitadel_users as f64)
        .with("toCreate", plan.create.len() as f64)
        .with("alreadyInClerk", plan.existing.len() as f64)
        .with("passwordsToSync", plan.sync_password.len() as f64)
        .with("hashFormats", plan.hash_formats.to_js())
        .with("withoutPassword", plan.without_password)
        .with("unsupportedHashes", plan.unsupported_hashes.to_js())
        .with("withOtp", plan.with_otp)
        .with("unverifiedEmails", plan.unverified_emails)
        .with("idpLinked", plan.idp_linked)
        .with("skippedStates", plan.skipped_states.to_js())
        .with("skippedWithoutEmail", plan.skipped_without_email.to_js())
}

fn print(summary: JsObject) {
    println!("{}", stringify_pretty(&summary.into()).unwrap_or_default());
}

pub async fn run(arguments: impl Iterator<Item = String>, machine: Machine) -> Result<ExitCode> {
    let arguments = Arguments::parse(arguments, &OPTIONS)?;
    let secret_key = secret_key(&machine)?;
    let export = arguments.positional().ok_or_else(|| Error::plain(USAGE))?;
    let is_applied = arguments.has("apply");
    let mapping = arguments.text("mapping");
    if is_applied && mapping.is_none() {
        return Err(Error::plain("--apply needs --mapping <out.json> for remap-subs"));
    }

    let users = parse_zitadel_export(read_json(export).await?, Some(arguments.all("org")))?;
    let previous_password_hashes = match arguments.text("sync-passwords-since") {
        Some(previous) => Some(get_password_hashes(&parse_zitadel_export(read_json(&previous).await?, None)?)),
        None => None,
    };
    let env = machine.env.clone();
    let clerk = ClerkRepository::new(machine.plain_ctx(env), Some(secret_key), None);
    let user_count = users.len();
    let plan =
        plan_clerk_import(users, clerk.list_users().await?, Some(ClerkImportOptions { previous_password_hashes }));
    let summary = summarize(if is_applied { "applied" } else { "dry-run" }, user_count, &plan);
    let Some(mapping) = mapping.filter(|_| is_applied) else {
        print(summary);
        return Ok(ExitCode::SUCCESS);
    };

    let result = run_clerk_import(&clerk, plan).await;
    let mapped = result.mappings.len() as f64;
    files::write_text(&mapping, &stringify_pretty(&result.mappings.to_js()).unwrap_or_default())?;
    let has_failures = !result.failures.is_empty();
    print(
        summary
            .with("created", result.created)
            .with("passwordsSynced", result.passwords_synced)
            .with("mappings", mapped)
            .with("failures", result.failures.to_js()),
    );
    Ok(if has_failures { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
