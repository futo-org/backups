//! `spawn` of `node:child_process`.

use std::io;
use std::pin::pin;
use std::process::{ExitStatus, Stdio as Handle};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use async_trait::async_trait;
use bytes::Bytes;
use component::{ChildProcess, Error, ProcessCommand, ProcessEvent, Processes, Result, Stdio};
use js_compat::JsValue;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot};

use crate::system_error::{code, stream_error, system_error};

const READ_SIZE: usize = 64 * 1024;

pub struct NativeProcesses;

impl Processes for NativeProcesses {
    fn spawn(&self, command: ProcessCommand) -> Result<Box<dyn ChildProcess>> {
        check(&command)?;
        let (sender, events) = mpsc::unbounded_channel();
        let child = match native(&command).spawn() {
            Ok(child) => child,
            Err(error) => {
                let (error, errno) = spawn_error(&error, &command);
                let _ = sender.send(ProcessEvent::Error(error));
                let _ = sender.send(ProcessEvent::Close { code: Some(errno), signal: None });
                return Ok(Box::new(NativeProcess { pid: None, running: Running::default(), input: None, events }));
            }
        };
        Ok(Box::new(start(child, sender, events)))
    }
}

fn check(command: &ProcessCommand) -> Result<()> {
    let invalid = |message: String| {
        Err(Error::type_error(message).with_code("ERR_INVALID_ARG_VALUE").with_field("code", "ERR_INVALID_ARG_VALUE"))
    };
    if command.program.is_empty() {
        return invalid("The argument 'file' cannot be empty. Received ''".to_owned());
    }
    let named = command.arguments.iter().enumerate().map(|(index, argument)| (format!("args[{index}]"), argument));
    let mut texts = std::iter::once(("file".to_owned(), &command.program)).chain(named);
    match texts.find(|(_, text)| text.contains('\0')) {
        Some((name, text)) => {
            let shown = text.replace('\0', "\\x00");
            invalid(format!("The argument '{name}' must be a string without null bytes. Received '{shown}'"))
        }
        None => Ok(()),
    }
}

fn native(command: &ProcessCommand) -> Command {
    let handle = |stdio| match stdio {
        Stdio::Pipe => Handle::piped(),
        Stdio::Ignore => Handle::null(),
        Stdio::Inherit => Handle::inherit(),
    };
    let mut native = Command::new(&command.program);
    native.args(&command.arguments);
    native.stdin(handle(command.stdin)).stdout(handle(command.stdout)).stderr(handle(command.stderr));
    if let Some(environment) = &command.environment {
        native.env_clear().envs(environment.iter().map(|(name, value)| (name, value)));
    }
    if let Some(directory) = &command.directory {
        native.current_dir(directory);
    }
    if command.detached {
        detach(&mut native);
    }
    native
}

#[cfg(unix)]
fn detach(command: &mut Command) {
    // SAFETY: setsid is safe to call between fork and exec, and nothing else runs there.
    unsafe {
        command.pre_exec(|| if libc::setsid() == -1 { Err(io::Error::last_os_error()) } else { Ok(()) });
    }
}

#[cfg(not(unix))]
fn detach(_: &mut Command) {}

fn spawn_error(error: &io::Error, command: &ProcessCommand) -> (Error, i32) {
    let (code, program) = (code(error), command.program.as_str());
    let arguments = command.arguments.iter().map(|argument| argument.as_str().into()).collect::<Vec<JsValue>>();
    let error = system_error(format!("spawn {program} {}", code.name), &code, &format!("spawn {program}"))
        .with_field("path", program)
        .with_field("spawnargs", JsValue::Array(arguments.into()));
    (error, code.number)
}

/// The child until it has exited, so that no signal goes to another process that was given its number.
#[derive(Clone, Default)]
struct Running(Arc<Mutex<Option<Child>>>);

impl Running {
    fn lock(&self) -> MutexGuard<'_, Option<Child>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn wait(&self) -> io::Result<ExitStatus> {
        std::future::poll_fn(|context| {
            let mut running = self.lock();
            let child = running.as_mut().expect("the child is waited for once");
            let exited = pin!(child.wait()).poll(context);
            if exited.is_ready() {
                *running = None;
            }
            exited
        })
        .await
    }
}

enum Input {
    Write(Bytes, oneshot::Sender<Result<()>>),
    End,
}

fn start(
    mut child: Child,
    sender: mpsc::UnboundedSender<ProcessEvent>,
    events: mpsc::UnboundedReceiver<ProcessEvent>,
) -> NativeProcess {
    let pid = child.id();
    let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    let running = Running(Arc::new(Mutex::new(Some(child))));
    let input = stdin.map(|stdin| {
        let (input, received) = mpsc::unbounded_channel();
        tokio::spawn(feed(stdin, received, running.clone()));
        input
    });
    let watched = running.clone();
    tokio::spawn(async move {
        let exited = async {
            let (code, signal) = watched.wait().await.map_or((None, None), |status| outcome(&status));
            let _ = sender.send(ProcessEvent::Exit { code, signal: signal.clone() });
            (code, signal)
        };
        let out = forward(stdout, ProcessEvent::Stdout, &sender);
        let err = forward(stderr, ProcessEvent::Stderr, &sender);
        let ((code, signal), (), ()) = tokio::join!(exited, out, err);
        let _ = sender.send(ProcessEvent::Close { code, signal });
    });
    NativeProcess { pid, running, input, events }
}

/// Reads to the end even if nobody listens, so that the child is never stuck on a full pipe.
async fn forward(
    stream: Option<impl AsyncRead + Unpin>,
    event: fn(Bytes) -> ProcessEvent,
    sender: &mpsc::UnboundedSender<ProcessEvent>,
) {
    let Some(mut stream) = stream else { return };
    loop {
        let mut chunk = Vec::with_capacity(READ_SIZE);
        match stream.read_buf(&mut chunk).await {
            Ok(1..) => drop(sender.send(event(chunk.into()))),
            _ => return,
        }
    }
}

async fn feed(stdin: ChildStdin, mut received: mpsc::UnboundedReceiver<Input>, running: Running) {
    let (mut stdin, mut is_ended) = (Some(stdin), false);
    while let Some(input) = received.recv().await {
        let Input::Write(chunk, done) = input else {
            (stdin, is_ended) = (None, true);
            continue;
        };
        let written = match &mut stdin {
            _ if is_ended => Err(refused("ERR_STREAM_WRITE_AFTER_END", "write after end")),
            Some(stdin) if running.lock().is_some() => {
                stdin.write_all(&chunk).await.map_err(|error| stream_error(&error, "write"))
            }
            _ => Err(refused("ERR_STREAM_DESTROYED", "Cannot call write after a stream was destroyed")),
        };
        if written.is_err() {
            stdin = None;
        }
        let _ = done.send(written);
    }
}

fn refused(code: &str, message: &str) -> Error {
    Error::plain(message).with_code(code).with_field("code", code)
}

struct NativeProcess {
    pid: Option<u32>,
    running: Running,
    input: Option<mpsc::UnboundedSender<Input>>,
    events: mpsc::UnboundedReceiver<ProcessEvent>,
}

#[async_trait]
impl ChildProcess for NativeProcess {
    fn pid(&self) -> Option<u32> {
        self.pid
    }

    fn kill(&self, signal: &str) -> bool {
        self.running.lock().as_mut().is_some_and(|child| send_signal(child, signal))
    }

    async fn write(&self, chunk: Bytes) -> Result<()> {
        let (done, written) = oneshot::channel();
        let input = self.input.as_ref().filter(|input| input.send(Input::Write(chunk, done)).is_ok());
        match input {
            Some(_) => written.await.unwrap_or(Ok(())),
            None => Err(Error::type_error("Cannot read properties of null (reading 'write')")),
        }
    }

    fn end(&self) {
        if let Some(input) = &self.input {
            let _ = input.send(Input::End);
        }
    }

    async fn next_event(&mut self) -> Option<ProcessEvent> {
        self.events.recv().await
    }
}

#[cfg(unix)]
const SIGNALS: [(&str, i32); 27] = [
    ("SIGHUP", libc::SIGHUP),
    ("SIGINT", libc::SIGINT),
    ("SIGQUIT", libc::SIGQUIT),
    ("SIGILL", libc::SIGILL),
    ("SIGTRAP", libc::SIGTRAP),
    ("SIGABRT", libc::SIGABRT),
    ("SIGBUS", libc::SIGBUS),
    ("SIGFPE", libc::SIGFPE),
    ("SIGKILL", libc::SIGKILL),
    ("SIGUSR1", libc::SIGUSR1),
    ("SIGSEGV", libc::SIGSEGV),
    ("SIGUSR2", libc::SIGUSR2),
    ("SIGPIPE", libc::SIGPIPE),
    ("SIGALRM", libc::SIGALRM),
    ("SIGTERM", libc::SIGTERM),
    ("SIGCHLD", libc::SIGCHLD),
    ("SIGCONT", libc::SIGCONT),
    ("SIGSTOP", libc::SIGSTOP),
    ("SIGTSTP", libc::SIGTSTP),
    ("SIGTTIN", libc::SIGTTIN),
    ("SIGTTOU", libc::SIGTTOU),
    ("SIGURG", libc::SIGURG),
    ("SIGXCPU", libc::SIGXCPU),
    ("SIGXFSZ", libc::SIGXFSZ),
    ("SIGWINCH", libc::SIGWINCH),
    ("SIGIO", libc::SIGIO),
    ("SIGSYS", libc::SIGSYS),
];

#[cfg(unix)]
fn send_signal(child: &mut Child, signal: &str) -> bool {
    let number = SIGNALS.iter().find(|(name, _)| *name == signal).map(|(_, number)| *number);
    let pid = child.id().and_then(|pid| i32::try_from(pid).ok());
    // SAFETY: the child has not been waited for, so the number is still its own.
    pid.zip(number).is_some_and(|(pid, number)| unsafe { libc::kill(pid, number) } == 0)
}

#[cfg(unix)]
fn outcome(status: &ExitStatus) -> (Option<i32>, Option<String>) {
    use std::os::unix::process::ExitStatusExt;

    let name = |number| SIGNALS.iter().find(|(_, known)| *known == number).map(|(name, _)| (*name).to_owned());
    (status.code(), status.signal().and_then(name))
}

/// There are no signals on Windows: these end the process at once.
#[cfg(not(unix))]
fn send_signal(child: &mut Child, signal: &str) -> bool {
    matches!(signal, "SIGTERM" | "SIGKILL" | "SIGINT" | "SIGQUIT") && child.start_kill().is_ok()
}

#[cfg(not(unix))]
fn outcome(status: &ExitStatus) -> (Option<i32>, Option<String>) {
    (status.code(), None)
}
