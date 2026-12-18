use std::collections::HashMap;
use std::io;
use std::os::fd::{AsFd, OwnedFd as StdOwnedFd};
use std::pin::Pin;
use std::process::ExitStatus;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::{Semaphore, oneshot};
use zbus::export::futures_core::Stream;
use zbus::message::{Flags, Header};
use zbus::names::{BusName, OwnedUniqueName};
use zbus::object_server::SignalEmitter;
use zbus::{Connection, DBusError, Fd, OwnedObjectPath, fdo, interface};

use crate::caller::CallerProcess;
use crate::constants::{
    ACTION_CLEAN_UP, ACTION_CONFIRM_OWNER, ACTION_SNAPSHOT, BUS_NAME, CANCEL_GRACE, IDLE_CHECK_INTERVAL, IDLE_EXIT,
    JOB_PATH_PREFIX, MAX_CONCURRENT_PROBES, OBJECT_PATH, SIGNAL_SPACING, VERSION,
};
use crate::engine::{Engine, Launched, Request, StartError};
use crate::namespace::{self, Credentials};
use crate::polkit::Verdict;
use crate::wire::{self, FinishedFolder, ProbeFolder};
use crate::{polkit, users, validate};

#[derive(Debug, DBusError)]
#[zbus(prefix = "org.futo.Backups.Helper1.Error")]
pub enum HelperError {
    #[zbus(error)]
    ZBus(zbus::Error),
    AccessDenied(String),
    InvalidArgs(String),
    Busy(String),
    Unsupported(String),
    Failed(String),
    NoAgent(String),
}

impl From<StartError> for HelperError {
    fn from(error: StartError) -> Self {
        match error {
            StartError::InvalidArgs(message) => HelperError::InvalidArgs(message),
            StartError::Unsupported(message) => HelperError::Unsupported(message),
            StartError::Failed(message) => HelperError::Failed(message),
        }
    }
}

impl From<fdo::Error> for HelperError {
    fn from(error: fdo::Error) -> Self {
        HelperError::ZBus(error.into())
    }
}

struct Cancels {
    requests: Semaphore,
    client_left: AtomicBool,
}

impl Cancels {
    fn new() -> Self {
        Cancels { requests: Semaphore::new(0), client_left: AtomicBool::new(false) }
    }

    fn request(&self) {
        self.requests.add_permits(1);
    }

    fn client_left(&self) {
        if !self.client_left.swap(true, Ordering::SeqCst) {
            self.request();
        }
    }

    async fn requested(&self) {
        if let Ok(permit) = self.requests.acquire().await {
            permit.forget();
        }
    }
}

struct RunningJob {
    id: String,
    client: Option<OwnedUniqueName>,
    cancel: Arc<Cancels>,
}

#[derive(Default)]
struct Slots {
    jobs: Mutex<HashMap<u32, RunningJob>>,
    stopping: AtomicBool,
}

struct Slot<'a> {
    slots: &'a Slots,
    uid: u32,
    armed: bool,
}

impl Slots {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u32, RunningJob>> {
        self.jobs.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn reserve(&self, uid: u32, cancel: Arc<Cancels>) -> Result<Slot<'_>, HelperError> {
        let mut jobs = self.lock();
        if self.stopping.load(Ordering::SeqCst) {
            return Err(HelperError::Unsupported("the helper is stopping".into()));
        }
        if jobs.contains_key(&uid) {
            return Err(HelperError::Busy("a backup is already running for this user".into()));
        }
        jobs.insert(uid, RunningJob { id: String::new(), client: None, cancel });
        Ok(Slot { slots: self, uid, armed: true })
    }

    fn release(&self, uid: u32) {
        self.lock().remove(&uid);
    }

    async fn finish(&self, uid: u32, notify_and_remove: impl Future<Output = ()>) {
        self.release(uid);
        notify_and_remove.await;
    }

    fn cancel_client(&self, client: &str) {
        for job in self.lock().values() {
            if job.client.as_ref().is_some_and(|name| name.as_str() == client) {
                job.cancel.client_left();
            }
        }
    }

    fn stop(&self) {
        let jobs = self.lock();
        self.stopping.store(true, Ordering::SeqCst);
        for job in jobs.values() {
            job.cancel.request();
        }
    }
}

impl Slot<'_> {
    fn commit(mut self, id: String, client: OwnedUniqueName) {
        if let Some(job) = self.slots.lock().get_mut(&self.uid) {
            job.id = id;
            job.client = Some(client);
        }
        self.armed = false;
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        if self.armed {
            self.slots.release(self.uid);
        }
    }
}

struct Registration {
    connection: Connection,
    path: OwnedObjectPath,
    armed: bool,
}

impl Registration {
    async fn new(connection: &Connection, path: OwnedObjectPath, object: JobObject) -> Result<Self, HelperError> {
        if connection.object_server().at(path.clone(), object).await?.is_some() {
            return Err(HelperError::Failed(format!("{} is already in use", path.as_str())));
        }
        Ok(Self { connection: connection.clone(), path, armed: true })
    }

    fn commit(mut self) {
        self.armed = false;
    }

    async fn remove(mut self) {
        self.armed = false;
        let _ = self.connection.object_server().remove::<JobObject, _>(self.path.clone()).await;
    }
}

fn duplicate(fd: &Fd<'_>) -> Result<StdOwnedFd, HelperError> {
    fd.as_fd().try_clone_to_owned().map_err(|error| HelperError::Failed(format!("file descriptor: {error}")))
}

fn duplicate_all(fds: &[Fd<'_>]) -> Result<Vec<StdOwnedFd>, HelperError> {
    fds.iter().map(duplicate).collect()
}

impl Drop for Registration {
    fn drop(&mut self) {
        if self.armed {
            let (connection, path) = (self.connection.clone(), self.path.clone());
            tokio::spawn(async move {
                let _ = connection.object_server().remove::<JobObject, _>(path).await;
            });
        }
    }
}

pub struct State {
    engine: Arc<Engine>,
    slots: Slots,
    next_job: AtomicU64,
    busy: AtomicUsize,
    last_activity: Mutex<Instant>,
    probes: Semaphore,
}

struct Busy<'a>(&'a State);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.touch();
        self.0.busy.fetch_sub(1, Ordering::SeqCst);
    }
}

impl State {
    pub fn new(engine: Engine) -> Arc<State> {
        Arc::new(State {
            engine: Arc::new(engine),
            slots: Slots::default(),
            next_job: AtomicU64::new(1),
            busy: AtomicUsize::new(0),
            last_activity: Mutex::new(Instant::now()),
            probes: Semaphore::new(MAX_CONCURRENT_PROBES),
        })
    }

    fn busy(&self) -> Busy<'_> {
        self.busy.fetch_add(1, Ordering::SeqCst);
        self.touch();
        Busy(self)
    }

    fn touch(&self) {
        *self.last_activity.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Instant::now();
    }

    fn idle(&self) -> bool {
        self.busy.load(Ordering::SeqCst) == 0
            && self.slots.lock().is_empty()
            && self.last_activity.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).elapsed() >= IDLE_EXIT
    }
}

struct Caller {
    name: OwnedUniqueName,
    uid: u32,
    groups: Option<Vec<u32>>,
    process: Option<CallerProcess>,
    interactive: bool,
}

async fn caller(connection: &Connection, header: &Header<'_>) -> Result<Caller, HelperError> {
    let name = header.sender().ok_or_else(|| HelperError::AccessDenied("no sender".into()))?.to_owned();
    let bus = fdo::DBusProxy::new(connection).await?;
    let (uid, groups, process) = match bus.get_connection_credentials(BusName::from(name.clone())).await {
        Ok(credentials) => {
            let (uid, groups, pid) =
                (credentials.unix_user_id(), credentials.unix_group_ids().cloned(), credentials.process_id());
            let pidfd = credentials.into_process_fd().map(Into::into);
            (uid, groups, pid.map(|pid| CallerProcess { pid, pidfd }))
        }
        Err(_) => (Some(bus.get_connection_unix_user(BusName::from(name.clone())).await?), None, None),
    };
    let uid = uid.ok_or_else(|| HelperError::AccessDenied("the bus did not report the caller's user".into()))?;
    let interactive = header.primary().flags().contains(Flags::ALLOW_INTERACTIVE_AUTH);
    Ok(Caller { name: name.into(), uid, groups, process, interactive })
}

fn credentials(caller: &Caller) -> Result<Credentials, HelperError> {
    users::credentials(caller.uid, caller.groups.as_deref()).map_err(HelperError::Unsupported)
}

async fn require(
    connection: &Connection,
    caller: &Caller,
    action: &str,
    interactive: bool,
    details: HashMap<&str, &str>,
) -> Result<(), HelperError> {
    match polkit::authorized(connection, &caller.name, action, interactive, details).await? {
        Verdict::Authorized => Ok(()),
        Verdict::NotAuthorized => Err(HelperError::AccessDenied(format!("not authorized for {action}"))),
        Verdict::NoAgent => Err(no_agent()),
    }
}

fn no_agent() -> HelperError {
    HelperError::NoAgent("no polkit authentication agent is running for the caller's session".into())
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, HelperError> {
    tokio::task::spawn_blocking(work).await.map_err(|error| HelperError::Failed(error.to_string()))
}

pub struct Helper {
    state: Arc<State>,
}

#[interface(name = "org.futo.Backups.Helper1")]
impl Helper {
    #[zbus(property)]
    fn version(&self) -> String {
        VERSION.to_owned()
    }

    async fn probe(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
        folders: Vec<Fd<'_>>,
    ) -> Result<Vec<ProbeFolder>, HelperError> {
        let _busy = self.state.busy();
        validate::probe_count(folders.len()).map_err(HelperError::InvalidArgs)?;
        let caller = caller(connection, &header).await?;
        if let Some(problem) = self.state.engine.snapshots_off() {
            return Err(HelperError::Unsupported(problem.into()));
        }
        let credentials = if caller.uid == 0 { None } else { Some(credentials(&caller)?) };
        let _permit = self.state.probes.acquire().await.map_err(|error| HelperError::Failed(error.to_string()))?;
        let engine = self.state.engine.clone();
        let count = folders.len();
        let folders = duplicate_all(&folders)?;
        let rows = blocking(move || engine.probe(&folders, credentials)).await?;
        Ok(wire::probe_folders(&rows, count))
    }

    #[allow(clippy::too_many_arguments)]
    async fn start_backup(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
        folders: Vec<Fd<'_>>,
        writable: Vec<Fd<'_>>,
        stdout: Fd<'_>,
        stderr: Fd<'_>,
        args: Vec<String>,
        env: HashMap<String, String>,
    ) -> Result<OwnedObjectPath, HelperError> {
        let _busy = self.state.busy();
        validate::counts(folders.len(), writable.len()).map_err(HelperError::InvalidArgs)?;
        let mut caller = caller(connection, &header).await?;
        if caller.uid == 0 {
            return Err(HelperError::AccessDenied("backups as root are not supported".into()));
        }
        let process = caller
            .process
            .take()
            .ok_or_else(|| HelperError::Unsupported("the bus did not report the caller's process".into()))?;
        require(connection, &caller, ACTION_SNAPSHOT, caller.interactive, HashMap::new()).await?;
        let request = Request {
            credentials: credentials(&caller)?,
            caller: Some(process),
            folders: duplicate_all(&folders)?,
            writable: duplicate_all(&writable)?,
            stdout: duplicate(&stdout)?,
            stderr: duplicate(&stderr)?,
            args,
            env,
        };

        let cancel = Arc::new(Cancels::new());
        let slot = self.state.slots.reserve(caller.uid, cancel.clone())?;
        let path = OwnedObjectPath::try_from(format!(
            "{JOB_PATH_PREFIX}/{}",
            self.state.next_job.fetch_add(1, Ordering::SeqCst)
        ))
        .map_err(|error| HelperError::Failed(error.to_string()))?;
        let registration =
            Registration::new(connection, path.clone(), JobObject { owner: caller.uid, cancel: cancel.clone() })
                .await?;

        let engine = self.state.engine.clone();
        let started = match blocking(move || engine.start(request)).await {
            Ok(started) => started.map_err(HelperError::from),
            Err(error) => Err(error),
        };
        let job = match started {
            Ok(job) => job,
            Err(error) => {
                eprintln!("backup for uid {} not started: {error}", caller.uid);
                registration.remove().await;
                return Err(error);
            }
        };
        let launched = Launched::new(self.state.engine.clone(), job);
        eprintln!(
            "backup {} for uid {} started as {} (restic pid {})",
            launched.job().id,
            caller.uid,
            path.as_str(),
            launched.job().pid
        );
        slot.commit(launched.job().id.clone(), caller.name.clone());
        registration.commit();
        tokio::spawn(run_job(self.state.clone(), connection.clone(), path.clone(), caller.name, launched, cancel));
        Ok(path)
    }

    async fn confirm_owner(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
        reason: String,
    ) -> Result<bool, HelperError> {
        let _busy = self.state.busy();
        validate::confirm_reason(&reason).map_err(HelperError::InvalidArgs)?;
        let caller = caller(connection, &header).await?;
        let details =
            if reason.is_empty() { HashMap::new() } else { HashMap::from([("polkit.message", reason.as_str())]) };
        match polkit::authorized(connection, &caller.name, ACTION_CONFIRM_OWNER, true, details).await? {
            Verdict::Authorized => Ok(true),
            Verdict::NotAuthorized => Ok(false),
            Verdict::NoAgent => Err(no_agent()),
        }
    }

    async fn clean_up(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> Result<u32, HelperError> {
        let _busy = self.state.busy();
        let caller = caller(connection, &header).await?;
        require(connection, &caller, ACTION_CLEAN_UP, true, HashMap::new()).await?;
        if let Some(problem) = self.state.engine.snapshots_off() {
            return Err(HelperError::Failed(problem.into()));
        }
        let engine = self.state.engine.clone();
        let cleaned = blocking(move || engine.clean_all()).await?;
        for problem in &cleaned.problems {
            eprintln!("clean up: {problem}");
        }
        Ok(cleaned.removed)
    }
}

pub struct JobObject {
    owner: u32,
    cancel: Arc<Cancels>,
}

#[interface(name = "org.futo.Backups.Helper1.Job")]
impl JobObject {
    async fn cancel(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> Result<(), HelperError> {
        let caller = caller(connection, &header).await?;
        if caller.uid != self.owner && caller.uid != 0 {
            return Err(HelperError::AccessDenied("not your backup".into()));
        }
        self.cancel.request();
        Ok(())
    }

    #[zbus(signal)]
    async fn finished(emitter: &SignalEmitter<'_>, exit_code: i32, folders: Vec<FinishedFolder>) -> zbus::Result<()>;
}

async fn still_connected(connection: &Connection, client: &OwnedUniqueName) -> bool {
    let Ok(bus) = fdo::DBusProxy::new(connection).await else {
        return true;
    };
    bus.name_has_owner(BusName::from(client.clone())).await.unwrap_or(true)
}

async fn run_job(
    state: Arc<State>,
    connection: Connection,
    path: OwnedObjectPath,
    client: OwnedUniqueName,
    launched: Launched,
    cancel: Arc<Cancels>,
) {
    let mut job = launched.hand_off();
    if !still_connected(&connection, &client).await {
        cancel.client_left();
    }
    let status =
        wait_for_exit(&mut job.exit, &cancel, CANCEL_GRACE, |signal| namespace::signal(&job.pidfd, signal)).await;
    let exit_code = match status {
        Ok(Ok(status)) => namespace::exit_code(&status),
        Ok(Err(error)) => {
            eprintln!("backup {}: waiting for restic failed: {error}", job.id);
            -1
        }
        Err(_) => -1,
    };

    let folders = wire::finished_folders(&job.rows);
    let engine = state.engine.clone();
    let job_id = job.id.clone();
    let uid = job.uid;
    let cleaned = tokio::task::spawn_blocking(move || engine.finish(&job)).await;
    match cleaned {
        Ok(cleaned) => {
            for problem in &cleaned.problems {
                eprintln!("backup {job_id}: {problem}");
            }
        }
        Err(error) => eprintln!("backup {job_id}: cleanup failed: {error}"),
    }
    eprintln!("backup {job_id} for uid {uid} finished with exit code {exit_code}");

    let notify_and_remove = async {
        match SignalEmitter::new(&connection, path.clone()) {
            Ok(emitter) => {
                let emitter = emitter.set_destination(BusName::from(client.clone()));
                if let Err(error) = JobObject::finished(&emitter, exit_code, folders).await {
                    eprintln!("backup {job_id}: could not emit Finished: {error}");
                }
            }
            Err(error) => eprintln!("backup {job_id}: {error}"),
        }
        let _ = connection.object_server().remove::<JobObject, _>(path).await;
    };
    // Keep shutdown waiting for the notification and object removal after freeing the slot.
    let _busy = state.busy();
    state.slots.finish(uid, notify_and_remove).await;
}

// restic started with --graceful-stop takes its first SIGINT as a request to stop safely and the next one as a cancel,
// but two SIGINTs sent back to back reach it as one, so a repeated Cancel waits until SIGNAL_SPACING has passed.
async fn wait_for_exit(
    exit: &mut oneshot::Receiver<io::Result<ExitStatus>>,
    cancel: &Cancels,
    grace: Duration,
    signal: impl Fn(libc::c_int),
) -> Result<io::Result<ExitStatus>, oneshot::error::RecvError> {
    tokio::select! {
        status = &mut *exit => return status,
        () = cancel.requested() => signal(libc::SIGINT),
    }
    let deadline = tokio::time::sleep(grace);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            status = &mut *exit => return status,
            () = async {
                tokio::time::sleep(SIGNAL_SPACING).await;
                cancel.requested().await;
            } => signal(libc::SIGINT),
            () = &mut deadline => break,
        }
    }
    signal(libc::SIGKILL);
    exit.await
}

async fn next<S: Stream + Unpin>(stream: &mut S) -> Option<S::Item> {
    std::future::poll_fn(|context| Pin::new(&mut *stream).poll_next(context)).await
}

async fn watch_clients(state: Arc<State>, mut changes: fdo::NameOwnerChangedStream) {
    while let Some(change) = next(&mut changes).await {
        let Ok(args) = change.args() else {
            continue;
        };
        if args.new_owner().is_none()
            && let BusName::Unique(name) = args.name()
        {
            state.slots.cancel_client(name.as_str());
        }
    }
}

pub async fn serve(engine: Engine) -> zbus::Result<()> {
    let state = State::new(engine);
    tokio::task::spawn_blocking({
        let engine = state.engine.clone();
        move || {
            let cleaned = engine.clean_all();
            if cleaned.removed > 0 {
                eprintln!("removed {} snapshots left behind by earlier runs", cleaned.removed);
            }
            for problem in cleaned.problems {
                eprintln!("leftover: {problem}");
            }
        }
    });
    let connection =
        zbus::connection::Builder::system().serve_at(OBJECT_PATH, Helper { state: state.clone() }).build().await?;
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .map_err(|error| zbus::Error::Failure(error.to_string()))?;
    let bus = fdo::DBusProxy::new(&connection).await?;
    let changes = bus.receive_name_owner_changed().await?;
    let mut watcher = tokio::spawn(watch_clients(state.clone(), changes));
    connection.request_name(BUS_NAME).await?;
    eprintln!("serving {BUS_NAME}");
    if let Some(missing) = crate::kernel::missing() {
        eprintln!("disk snapshots are off: {missing}");
    }

    loop {
        tokio::select! {
            _ = terminate.recv() => break,
            _ = &mut watcher => break,
            () = tokio::time::sleep(IDLE_CHECK_INTERVAL) => {
                if state.idle() {
                    break;
                }
            }
        }
    }

    state.slots.stop();
    while state.busy.load(Ordering::SeqCst) > 0 || !state.slots.lock().is_empty() {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    if let Err(error) = connection.release_name(BUS_NAME).await {
        eprintln!("could not release {BUS_NAME}: {error}");
    }
    let engine = state.engine.clone();
    if engine.has_leftovers() {
        let cleaned = blocking(move || engine.clean_all()).await;
        if let Ok(cleaned) = cleaned {
            for problem in cleaned.problems {
                eprintln!("leftover: {problem}");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::os::unix::process::ExitStatusExt;

    use super::*;

    fn name() -> OwnedUniqueName {
        OwnedUniqueName::try_from(":1.42").unwrap()
    }

    #[test]
    fn releases_a_slot_that_was_never_committed() {
        let slots = Slots::default();
        let slot = slots.reserve(1000, Arc::new(Cancels::new())).unwrap();
        assert!(matches!(slots.reserve(1000, Arc::new(Cancels::new())), Err(HelperError::Busy(_))));
        drop(slot);
        assert!(slots.lock().is_empty());
        assert!(slots.reserve(1000, Arc::new(Cancels::new())).is_ok());
    }

    #[test]
    fn keeps_a_committed_slot_until_it_is_released() {
        let slots = Slots::default();
        slots.reserve(1000, Arc::new(Cancels::new())).unwrap().commit("0123456789abcdef".into(), name());
        assert_eq!(slots.lock().get(&1000).map(|job| job.id.as_str()), Some("0123456789abcdef"));
        assert!(matches!(slots.reserve(1000, Arc::new(Cancels::new())), Err(HelperError::Busy(_))));
        slots.release(1000);
        assert!(slots.lock().is_empty());
    }

    #[tokio::test]
    async fn a_client_can_reserve_its_next_backup_on_finished() {
        let slots = Slots::default();
        let uid = 1000;
        slots.reserve(uid, Arc::new(Cancels::new())).unwrap().commit("first".into(), name());
        let (finished, signal) = tokio::sync::oneshot::channel();
        let (allow_removal, removal) = tokio::sync::oneshot::channel();

        tokio::join!(
            slots.finish(uid, async {
                finished.send(()).unwrap();
                removal.await.unwrap();
            }),
            async {
                signal.await.unwrap();
                slots.reserve(uid, Arc::new(Cancels::new())).unwrap().commit("next".into(), name());
                allow_removal.send(()).unwrap();
            },
        );
        assert_eq!(slots.lock().get(&uid).unwrap().id, "next");
    }

    #[test]
    fn cancels_the_jobs_of_a_departed_client() {
        let slots = Slots::default();
        let cancel = Arc::new(Cancels::new());
        slots.reserve(1000, cancel.clone()).unwrap().commit("0123456789abcdef".into(), name());
        slots.cancel_client(":1.42");
        assert_eq!(cancel.requests.available_permits(), 1);
    }

    #[test]
    fn refuses_new_slots_once_stopping() {
        let slots = Slots::default();
        let cancel = Arc::new(Cancels::new());
        slots.reserve(1000, cancel.clone()).unwrap().commit("0123456789abcdef".into(), name());
        slots.stop();
        assert!(matches!(slots.reserve(1001, Arc::new(Cancels::new())), Err(HelperError::Unsupported(_))));
        assert_eq!(cancel.requests.available_permits(), 1);
    }

    type Exit = Result<io::Result<ExitStatus>, oneshot::error::RecvError>;

    fn exited(code: i32) -> io::Result<ExitStatus> {
        Ok(ExitStatus::from_raw(code << 8))
    }

    fn code(status: Exit) -> i32 {
        namespace::exit_code(&status.unwrap().unwrap())
    }

    fn recorded_signals() -> (impl Fn(libc::c_int), tokio::sync::mpsc::UnboundedReceiver<libc::c_int>) {
        let (sent, signals) = tokio::sync::mpsc::unbounded_channel();
        (
            move |signal| {
                let _ = sent.send(signal);
            },
            signals,
        )
    }

    #[tokio::test]
    async fn an_exit_without_a_cancel_is_reported_as_is() {
        let (exits, mut exit) = oneshot::channel();
        exits.send(exited(3)).unwrap();
        let (signal, mut signals) = recorded_signals();

        let status = wait_for_exit(&mut exit, &Cancels::new(), Duration::from_secs(30), signal).await;

        assert_eq!(code(status), 3);
        assert!(signals.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_cancel_asks_restic_to_stop_and_waits_for_it_within_the_grace() {
        let (exits, mut exit) = oneshot::channel();
        let (signal, mut signals) = recorded_signals();
        let cancel = Cancels::new();
        cancel.request();

        let (status, ()) = tokio::join!(wait_for_exit(&mut exit, &cancel, Duration::from_secs(30), signal), async {
            assert_eq!(signals.recv().await, Some(libc::SIGINT));
            exits.send(exited(130)).unwrap();
        });

        assert_eq!(code(status), 130);
        assert!(signals.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_restic_that_ignores_the_stop_is_killed_after_the_grace() {
        let (exits, mut exit) = oneshot::channel();
        let (signal, mut signals) = recorded_signals();
        let cancel = Cancels::new();
        cancel.request();
        let started = Instant::now();

        let (status, ()) = tokio::join!(wait_for_exit(&mut exit, &cancel, Duration::from_millis(300), signal), async {
            assert_eq!(signals.recv().await, Some(libc::SIGINT));
            assert_eq!(signals.recv().await, Some(libc::SIGKILL));
            exits.send(Ok(ExitStatus::from_raw(libc::SIGKILL))).unwrap();
        });

        assert_eq!(code(status), -libc::SIGKILL);
        assert!(started.elapsed() >= Duration::from_millis(300));
    }

    #[tokio::test]
    async fn a_second_cancel_during_the_grace_interrupts_restic_again() {
        let (exits, mut exit) = oneshot::channel();
        let (signal, mut signals) = recorded_signals();
        let cancel = Cancels::new();
        cancel.request();

        let (status, ()) = tokio::join!(wait_for_exit(&mut exit, &cancel, Duration::from_secs(30), signal), async {
            assert_eq!(signals.recv().await, Some(libc::SIGINT));
            cancel.request();
            assert_eq!(signals.recv().await, Some(libc::SIGINT));
            exits.send(exited(130)).unwrap();
        });

        assert_eq!(code(status), 130);
        assert!(signals.try_recv().is_err());
    }

    #[tokio::test]
    async fn two_cancels_made_before_the_wait_still_escalate_with_spaced_signals() {
        let (exits, mut exit) = oneshot::channel();
        let (signal, mut signals) = recorded_signals();
        let cancel = Cancels::new();
        cancel.request();
        cancel.request();

        let (status, ()) = tokio::join!(wait_for_exit(&mut exit, &cancel, Duration::from_secs(30), signal), async {
            assert_eq!(signals.recv().await, Some(libc::SIGINT));
            let first = Instant::now();
            assert_eq!(signals.recv().await, Some(libc::SIGINT));
            assert!(first.elapsed() >= SIGNAL_SPACING);
            exits.send(exited(130)).unwrap();
        });

        assert_eq!(code(status), 130);
    }

    #[test]
    fn a_client_that_leaves_cancels_its_job_once() {
        let cancel = Cancels::new();

        cancel.client_left();
        cancel.client_left();
        cancel.request();

        assert_eq!(cancel.requests.available_permits(), 2);
    }

    #[test]
    fn restic_gets_thirty_seconds_to_stop_before_it_is_killed() {
        assert_eq!(CANCEL_GRACE, Duration::from_secs(30));
    }

    #[test]
    fn a_missing_authentication_agent_has_an_error_of_its_own() {
        let error = no_agent();
        assert_eq!(error.name().as_str(), "org.futo.Backups.Helper1.Error.NoAgent");
        assert!(error.description().is_some_and(|text| text.contains("authentication agent")));
    }
}
