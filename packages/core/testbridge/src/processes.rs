use std::sync::Arc;

use async_trait::async_trait;
use bytes::Bytes;
use component::{
    ChildProcess, Error, FromJs, ProcessCommand, ProcessEvent, Processes, Result, Stdio, ToJs, bridge::decode_error,
};
use js_compat::{JsObject, JsValue};
use tokio::sync::mpsc;

use crate::seams::host_if_present;
use crate::world::World;

pub struct JsProcesses;

impl Processes for JsProcesses {
    fn spawn(&self, command: ProcessCommand) -> Result<Box<dyn ChildProcess>> {
        let (id, events, reply) = World::current().subscribe("process", &payload(&command));
        if let Some(error) = reply.get("error") {
            return Err(decode_error(error.clone()));
        }
        let pid = reply.get("value").and_then(JsValue::as_f64).map(|pid| pid as u32);
        Ok(Box::new(JsProcess { id, pid, events, release: Arc::new(Release(id)) }))
    }
}

fn payload(command: &ProcessCommand) -> JsValue {
    let stdio = [command.stdin, command.stdout, command.stderr].map(|stdio| match stdio {
        Stdio::Pipe => "pipe",
        Stdio::Ignore => "ignore",
        Stdio::Inherit => "inherit",
    });
    let mut options = JsObject::new().with("stdio", stdio.to_vec());
    if let Some(environment) = &command.environment {
        let entries = environment.iter().map(|(name, value)| (name.as_str(), value.as_str()));
        options.insert("env", entries.collect::<JsObject>());
    }
    if let Some(directory) = &command.directory {
        options.insert("cwd", directory.as_str());
    }
    if command.detached {
        options.insert("detached", true);
    }
    JsValue::Array(vec![command.program.as_str().into(), command.arguments.to_js(), options.into()].into())
}

struct Release(u64);

impl Drop for Release {
    fn drop(&mut self) {
        host_if_present(|world| world.unsubscribe("process.release", self.0));
    }
}

struct JsProcess {
    id: u64,
    pid: Option<u32>,
    events: mpsc::UnboundedReceiver<JsValue>,
    release: Arc<Release>,
}

#[async_trait]
impl ChildProcess for JsProcess {
    fn pid(&self) -> Option<u32> {
        self.pid
    }

    fn kill(&self, signal: &str) -> bool {
        let payload = JsValue::Array(vec![(self.id as f64).into(), signal.into()].into());
        World::current().ask("process.kill", &payload).as_bool().unwrap_or_default()
    }

    async fn write(&self, chunk: Bytes) -> Result<()> {
        let payload = JsValue::Array(vec![(self.release.0 as f64).into(), chunk.to_js()].into());
        let written = World::current().request("process.write", &payload);
        written.await.map(|_| ())
    }

    fn end(&self) {
        World::current().ask("process.end", &(self.id as f64).into());
    }

    async fn next_event(&mut self) -> Option<ProcessEvent> {
        self.events.recv().await.map(|event| read_event(&event).unwrap_or_else(ProcessEvent::Error))
    }
}

fn read_event(event: &JsValue) -> Result<ProcessEvent> {
    let fields = event.as_array().unwrap_or_default();
    let field = |index: usize| fields.get(index).cloned().unwrap_or_default();
    let status = || Ok::<_, Error>((Option::<i32>::from_js(field(1))?, Option::<String>::from_js(field(2))?));
    match field(0).as_str() {
        Some("stdout") => Bytes::from_js(field(1)).map(ProcessEvent::Stdout),
        Some("stderr") => Bytes::from_js(field(1)).map(ProcessEvent::Stderr),
        Some("exit") => status().map(|(code, signal)| ProcessEvent::Exit { code, signal }),
        Some("close") => status().map(|(code, signal)| ProcessEvent::Close { code, signal }),
        _ => Ok(ProcessEvent::Error(decode_error(field(1)))),
    }
}
