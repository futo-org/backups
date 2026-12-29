use std::process::ExitCode;
use std::sync::Arc;

use component::{Callback, Result, ToJs};
use db::{Db, Postgres};
use js_compat::{JsObject, json_parse, stringify_pretty};
use tokio::io::AsyncReadExt;

use super::arguments::{Arguments, Kind};
use crate::app::Machine;
use crate::env::ParsedEnv;
use crate::repositories::user::UserRepository;
use crate::utils::database::postgres_options;
use crate::utils::files;
use crate::utils::js::from_js_error;
use crate::utils::sub_remap::{SubMapping, SubRemapOptions, parse_sub_mappings, remap_subs, reverse_sub_mappings};

const OPTIONS: [(&str, Kind); 3] = [("apply", Kind::Flag), ("reverse", Kind::Flag), ("allow-unmapped", Kind::Flag)];

async fn read_input() -> Result<String> {
    let mut input = Vec::new();
    let read = tokio::io::stdin().read_to_end(&mut input).await;
    read.map_err(|error| host::stream_error(&error, "read"))?;
    let text = String::from_utf8_lossy(&input);
    Ok(text.strip_prefix('\u{FEFF}').unwrap_or(&text).to_owned())
}

async fn read_mappings(arguments: &Arguments) -> Result<Vec<SubMapping>> {
    let input = match arguments.positional() {
        Some(path) => files::read_text(path).await?,
        None => read_input().await?,
    };
    let mappings = parse_sub_mappings(json_parse(&input).map_err(from_js_error)?)?;
    Ok(if arguments.has("reverse") { reverse_sub_mappings(mappings) } else { mappings })
}

pub async fn run(arguments: impl Iterator<Item = String>, machine: Machine) -> Result<ExitCode> {
    let env = Arc::new(ParsedEnv::load_shared(machine.env.clone())?);
    let arguments = Arguments::parse(arguments, &OPTIONS)?;
    let ctx = machine.plain_ctx(env);
    let options = SubRemapOptions { apply: arguments.has("apply"), allow_unmapped: arguments.has("allow-unmapped") };

    let mappings = Arc::new(read_mappings(&arguments).await?);
    let postgres = Postgres::new(postgres_options(&ctx));
    let users = UserRepository::new(ctx, Db::new(postgres));
    let remap = Callback::new(move |(users,): (UserRepository,)| {
        let mappings = mappings.clone();
        async move { remap_subs(&users, &mappings, options).await }
    });
    let plan = users.with_transaction(remap).await?;

    let summary = JsObject::new()
        .with("mode", if options.apply { "applied" } else { "dry-run" })
        .with("direction", if arguments.has("reverse") { "reverse" } else { "forward" })
        .with("updates", plan.updates.len() as f64)
        .with("alreadyRemapped", plan.already_remapped)
        .with("unused", plan.unused)
        .with("unmapped", plan.unmapped.to_js())
        .with("conflicts", plan.conflicts.to_js());
    println!("{}", stringify_pretty(&summary.into()).unwrap_or_default());
    Ok(ExitCode::SUCCESS)
}
