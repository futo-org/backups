//! Compares child processes with those of `node:child_process`.

mod support;

use std::error::Error;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use component::{ChildProcess, ProcessCommand, ProcessEvent, Processes, Stdio};
use host::NativeProcesses;
use js_compat::{JsArray, JsObject, JsValue, json_parse, stringify};
use tokio::time::sleep;

use support::{describe, list, text, without_class};

#[derive(Default)]
struct Seen {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    events: Vec<JsValue>,
}

fn array(items: impl IntoIterator<Item = JsValue>) -> JsValue {
    JsValue::Array(items.into_iter().collect::<JsArray>())
}

fn ended(name: &str, code: Option<i32>, signal: Option<String>) -> JsValue {
    array([name.into(), code.map_or(JsValue::Null, JsValue::from), signal.map_or(JsValue::Null, JsValue::from)])
}

impl Seen {
    /// Whether the process has exited with this event.
    fn add(&mut self, event: ProcessEvent) -> bool {
        match event {
            ProcessEvent::Stdout(chunk) => self.stdout.extend_from_slice(&chunk),
            ProcessEvent::Stderr(chunk) => self.stderr.extend_from_slice(&chunk),
            ProcessEvent::Error(error) => self.events.push(array(["error".into(), describe(&error)])),
            ProcessEvent::Close { code, signal } => self.events.push(ended("close", code, signal)),
            ProcessEvent::Exit { code, signal } => {
                self.events.push(ended("exit", code, signal));
                return true;
            }
        }
        false
    }
}

fn command(case: &JsValue) -> ProcessCommand {
    let owned = |value: &JsValue| value.as_str().unwrap().to_owned();
    let stdio = |name| if text(case, name) == Some("ignore") { Stdio::Ignore } else { Stdio::Pipe };
    let environment = case.get("environment").and_then(JsValue::as_object);
    ProcessCommand {
        program: text(case, "program").unwrap().to_owned(),
        arguments: list(case.get("arguments")).iter().map(owned).collect(),
        environment: environment
            .map(|entries| entries.iter().map(|(key, value)| (key.to_owned(), owned(value))).collect()),
        directory: text(case, "directory").map(str::to_owned),
        detached: case.get("detached").is_some(),
        stdin: stdio("stdin"),
        stdout: stdio("stdout"),
        stderr: stdio("stderr"),
    }
}

async fn step(
    child: &mut Box<dyn ChildProcess>,
    seen: &mut Seen,
    action: &str,
    value: Option<&str>,
) -> Option<JsValue> {
    match action {
        "wait" => sleep(Duration::from_millis(200)).await,
        "exit" => while child.next_event().await.is_some_and(|event| !seen.add(event)) {},
        "end" => child.end(),
        "kill" => return Some(child.kill(value.unwrap()).into()),
        _ => {
            let written = child.write(value.unwrap().to_owned().into()).await;
            return Some(written.map_or_else(|error| describe(&error), |()| JsValue::Null));
        }
    }
    None
}

async fn run(case: &JsValue) -> JsValue {
    let mut child = match NativeProcesses.spawn(command(case)) {
        Ok(child) => child,
        Err(error) => return JsObject::new().with("thrown", describe(&error)).into(),
    };
    let (mut seen, mut steps) = (Seen::default(), Vec::new());
    let started = child.pid().is_some();
    for action in list(case.get("steps")) {
        let action = list(Some(&action));
        let value = action.get(1).and_then(JsValue::as_str);
        steps.extend(step(&mut child, &mut seen, action[0].as_str().unwrap(), value).await);
    }
    while let Some(event) = child.next_event().await {
        seen.add(event);
    }
    JsObject::new()
        .with("stdout", String::from_utf8(seen.stdout).unwrap())
        .with("stderr", String::from_utf8(seen.stderr).unwrap())
        .with("events", array(seen.events))
        .with("steps", array(steps))
        .with("started", started)
        .into()
}

fn write_program(path: &Path, contents: &str, mode: u32) -> std::io::Result<()> {
    std::fs::write(path, contents)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
}

#[tokio::test(flavor = "multi_thread")]
async fn child_processes_end_as_those_of_node() -> Result<(), Box<dyn Error>> {
    let directory = tempfile::tempdir()?;
    write_program(&directory.path().join("plain"), "echo never", 0o644)?;
    write_program(&directory.path().join("parity-script"), "#!/bin/sh\necho \"$1 $VALUE\"\n", 0o755)?;
    let oracle = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/oracle/processes.mjs");
    let output = Command::new("node").arg(oracle).arg(directory.path()).output()?;
    let oracle = json_parse(std::str::from_utf8(&output.stdout)?)?;
    let mut different = Vec::new();
    for (case, expected) in list(oracle.get("cases")).iter().zip(list(oracle.get("outcomes"))) {
        let (expected, actual) = (without_class(&expected), stringify(&run(case).await).unwrap());
        if expected != actual {
            let name = stringify(case).unwrap();
            different.push(format!("{name:.200}\n  expected {expected:.600}\n    actual {actual:.600}"));
        }
    }
    assert!(different.is_empty(), "{} differ\n{}", different.len(), different.join("\n"));
    Ok(())
}
