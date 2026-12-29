mod arguments;
mod import_clerk_users;
mod remap_subs;
mod sync_openapi;

use std::process::ExitCode;

use component::Result;

use crate::app::{Machine, print_error, run};
use crate::env::Role;

const USAGE: &str = "usage: yucca-api <api | admin | worker | import-clerk-users | remap-subs | sync-openapi>";

fn exit_code(result: Result<ExitCode>) -> ExitCode {
    result.unwrap_or_else(|error| {
        print_error(&error);
        ExitCode::FAILURE
    })
}

pub async fn execute(mut arguments: impl Iterator<Item = String>, machine: Machine) -> ExitCode {
    let command = arguments.next().unwrap_or_default();
    let role = match command.as_str() {
        "api" => Role::Api,
        "admin" => Role::Admin,
        "worker" => Role::Worker,
        "import-clerk-users" => return exit_code(import_clerk_users::run(arguments, machine).await),
        "remap-subs" => return exit_code(remap_subs::run(arguments, machine).await),
        "sync-openapi" => return exit_code(sync_openapi::run(&machine)),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::FAILURE;
        }
    };
    run(role, machine).await;
    ExitCode::FAILURE
}
