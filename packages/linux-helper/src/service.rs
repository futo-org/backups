use std::collections::{HashMap, HashSet};
use std::os::fd::{AsFd, OwnedFd as StdOwnedFd};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::{Notify, oneshot};
use zbus::export::futures_core::Stream;
use zbus::message::{Flags, Header};
use zbus::names::{BusName, OwnedUniqueName};
use zbus::object_server::SignalEmitter;
use zbus::{Connection, DBusError, Fd, OwnedObjectPath, fdo, interface};

use crate::caller::CallerProcess;
use crate::constants::{
    ACTION_CLEAN_UP, ACTION_CONFIRM_OWNER, ACTION_SNAPSHOT, BUS_NAME, CANCEL_GRACE, IDLE_CHECK_INTERVAL, IDLE_EXIT,
    JOB_PATH_PREFIX, OBJECT_PATH, PROTOCOL, VERSION,
};
use crate::engine::{Engine, Launched, Request, StartError};
use crate::namespace::{self, Credentials};
use crate::polkit::Verdict;
use crate::wire::{self, FinishedFolder, ProbeFolder};
use crate::{folder_channel, polkit, users, validate};

const FOLDER_PREPARATION_LIMIT: Duration = Duration::from_secs(20);
const SNAPSHOT_PROMPT_LIMIT: Duration = Duration::from_secs(5 * 60);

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

struct RunningJob {
    id: String,
    client: Option<OwnedUniqueName>,
    cancel: Arc<Notify>,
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

    fn require_running(&self) -> Result<(), HelperError> {
        if self.stopping.load(Ordering::SeqCst) {
            return Err(HelperError::Unsupported("the helper is stopping".into()));
        }
        Ok(())
    }

    fn reserve(&self, uid: u32, cancel: Arc<Notify>) -> Result<Slot<'_>, HelperError> {
        let mut jobs = self.lock();
        self.require_running()?;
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
                job.cancel.notify_one();
            }
        }
    }

    fn stop(&self) {
        let jobs = self.lock();
        self.stopping.store(true, Ordering::SeqCst);
        for job in jobs.values() {
            job.cancel.notify_one();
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
    folder_readers: Arc<Mutex<HashSet<u32>>>,
    #[cfg(test)]
    folder_caller_uids: Mutex<HashMap<OwnedUniqueName, u32>>,
}

struct FolderSlot {
    readers: Arc<Mutex<HashSet<u32>>>,
    uid: u32,
}

type FinishFolderWork<T> = Box<dyn FnOnce(T) + Send>;

struct FolderWork<T> {
    slot: Arc<Mutex<Option<FolderSlot>>>,
    finish: oneshot::Sender<FinishFolderWork<T>>,
}

impl<T> FolderWork<T> {
    fn take_slot(&self) -> Option<FolderSlot> {
        self.slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take()
    }

    async fn finish<U: Send + 'static>(self, work: impl FnOnce(T) -> U + Send + 'static) -> Result<U, HelperError> {
        let (send, receive) = oneshot::channel();
        self.finish
            .send(Box::new(move |value| {
                let _ = send.send(work(value));
            }))
            .map_err(|_| HelperError::Failed("the folder worker stopped".into()))?;
        receive.await.map_err(|error| HelperError::Failed(format!("folder worker: {error}")))
    }
}

impl Drop for FolderSlot {
    fn drop(&mut self) {
        self.readers.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&self.uid);
    }
}

impl FolderSlot {
    async fn run<T: Send + 'static>(
        self,
        deadline: Instant,
        timed_out: impl FnOnce() -> HelperError,
        work: impl FnOnce() -> Result<T, HelperError> + Send + 'static,
    ) -> Result<FolderWork<T>, HelperError> {
        self.run_until(tokio::time::sleep_until(deadline.into()), move || Instant::now() < deadline, timed_out, work)
            .await
    }

    async fn run_until<T: Send + 'static>(
        self,
        expiry: impl Future<Output = ()>,
        still_wanted: impl Fn() -> bool + Clone + Send + 'static,
        timed_out: impl FnOnce() -> HelperError,
        work: impl FnOnce() -> Result<T, HelperError> + Send + 'static,
    ) -> Result<FolderWork<T>, HelperError> {
        let (send, receive) = oneshot::channel();
        let wanted_at_start = still_wanted.clone();
        std::thread::Builder::new()
            .name("folder-request".into())
            .spawn(move || {
                if !wanted_at_start() {
                    drop(work);
                    return;
                }
                match work() {
                    Ok(value) => {
                        let slot = Arc::new(Mutex::new(Some(self)));
                        let (finish, next) = oneshot::channel::<FinishFolderWork<T>>();
                        let _ = send.send(Ok(FolderWork { slot: slot.clone(), finish }));
                        match next.blocking_recv() {
                            Ok(finish) => {
                                drop(slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take());
                                finish(value);
                            }
                            Err(_) => drop(value),
                        }
                    }
                    Err(error) => {
                        drop(self);
                        let _ = send.send(Err(error));
                    }
                }
            })
            .map_err(|error| HelperError::Failed(format!("starting a folder worker: {error}")))?;
        let result = tokio::select! {
            biased;
            () = expiry => return Err(timed_out()),
            result = receive => result,
        };
        if !still_wanted() {
            return Err(timed_out());
        }
        result.map_err(|error| HelperError::Failed(format!("folder worker: {error}")))?
    }

    async fn read(
        self,
        channel: &Fd<'_>,
        probe: bool,
        deadline: Instant,
    ) -> Result<FolderWork<folder_channel::Directories>, HelperError> {
        let socket = duplicate(channel)?;
        self.run(deadline, folder_timeout, move || {
            folder_channel::receive(socket, probe, deadline).map_err(folder_error)
        })
        .await
    }
}

fn folder_error(error: std::io::Error) -> HelperError {
    HelperError::InvalidArgs(format!("folder channel: {error}"))
}

fn folder_timeout() -> HelperError {
    folder_error(folder_channel::timed_out())
}

fn preparation_timeout() -> HelperError {
    HelperError::Failed("the helper could not prepare the folders in time".into())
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
            folder_readers: Arc::default(),
            #[cfg(test)]
            folder_caller_uids: Mutex::default(),
        })
    }

    fn folder_slot(&self, caller: &Caller) -> Result<FolderSlot, HelperError> {
        let uid = caller.uid;
        let mut readers = self.folder_readers.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !readers.insert(uid) {
            return Err(HelperError::Busy("a folder request is already running for this user".into()));
        }
        Ok(FolderSlot { readers: self.folder_readers.clone(), uid })
    }

    async fn folder_caller(
        &self,
        connection: &Connection,
        header: &Header<'_>,
        deadline: Instant,
    ) -> Result<Caller, HelperError> {
        let caller = tokio::time::timeout_at(deadline.into(), caller(connection, header))
            .await
            .map_err(|_| folder_timeout())??;
        #[cfg(test)]
        let caller = {
            let uid = self.folder_caller_uids.lock().unwrap().get(&caller.name).copied().unwrap_or(caller.uid);
            Caller { uid, ..caller }
        };
        Ok(caller)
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

    #[zbus(property)]
    fn protocol(&self) -> u32 {
        PROTOCOL
    }

    async fn probe(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
        folders_channel: Fd<'_>,
    ) -> Result<Vec<ProbeFolder>, HelperError> {
        let started = Instant::now();
        let _busy = self.state.busy();
        let deadline = started + folder_channel::READ_LIMIT;
        let caller = self.state.folder_caller(connection, &header, deadline).await?;
        let slot = self.state.folder_slot(&caller)?;
        if let Some(problem) = self.state.engine.snapshots_off() {
            return Err(HelperError::Unsupported(problem.into()));
        }
        let frame = slot.read(&folders_channel, true, deadline).await?;
        let slot = frame.take_slot().expect("the frame still holds its folder slot");
        let (folders, _) = frame.finish(std::convert::identity).await?;
        let engine = self.state.engine.clone();
        slot.run(started + FOLDER_PREPARATION_LIMIT, preparation_timeout, move || {
            let credentials = if caller.uid == 0 { None } else { Some(credentials(&caller)?) };
            let rows = engine.probe(&folders, credentials);
            Ok(wire::probe_folders(&rows, folders.len()))
        })
        .await?
        .finish(std::convert::identity)
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn start_backup(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
        folders_channel: Fd<'_>,
        stdout: Fd<'_>,
        stderr: Fd<'_>,
        args: Vec<String>,
        env: HashMap<String, String>,
    ) -> Result<OwnedObjectPath, HelperError> {
        let started = Instant::now();
        let deadline = started + folder_channel::READ_LIMIT;
        let _busy = self.state.busy();
        let mut caller = self.state.folder_caller(connection, &header, deadline).await?;
        if caller.uid == 0 {
            return Err(HelperError::AccessDenied("backups as root are not supported".into()));
        }
        let uid = caller.uid;
        let cancel = Arc::new(Notify::new());
        let slot = self.state.slots.reserve(uid, cancel.clone())?;
        let process = caller
            .process
            .take()
            .ok_or_else(|| HelperError::Unsupported("the bus did not report the caller's process".into()))?;
        let (folders, writable) = self
            .state
            .folder_slot(&caller)?
            .read(&folders_channel, false, deadline)
            .await?
            .finish(std::convert::identity)
            .await?;
        let startup_deadline =
            started + if caller.interactive { SNAPSHOT_PROMPT_LIMIT } else { FOLDER_PREPARATION_LIMIT };
        let authorization = tokio::time::timeout_at(
            startup_deadline.into(),
            require(connection, &caller, ACTION_SNAPSHOT, caller.interactive, HashMap::new()),
        );
        tokio::select! {
            answer = authorization => {
                answer.map_err(|_| HelperError::Failed("the snapshot authorization did not answer in time".into()))??;
            }
            () = cancel.notified() => {
                self.state.slots.require_running()?;
                return Err(HelperError::Failed("the backup was cancelled before it started".into()));
            }
        }
        self.state.slots.require_running()?;

        let client = caller.name.clone();
        let folder_slot = self.state.folder_slot(&caller)?;
        let (stdout, stderr) = (duplicate(&stdout)?, duplicate(&stderr)?);
        let engine = self.state.engine.clone();
        let preparation_deadline = startup_deadline.min(Instant::now() + FOLDER_PREPARATION_LIMIT);
        let prepared = folder_slot
            .run(preparation_deadline, preparation_timeout, move || {
                engine
                    .prepare_start(Request {
                        credentials: credentials(&caller)?,
                        caller: Some(process),
                        folders,
                        writable,
                        stdout,
                        stderr,
                        args,
                        env,
                    })
                    .map_err(HelperError::from)
            })
            .await?;
        drop(prepared.take_slot());
        let path = OwnedObjectPath::try_from(format!(
            "{JOB_PATH_PREFIX}/{}",
            self.state.next_job.fetch_add(1, Ordering::SeqCst)
        ))
        .map_err(|error| HelperError::Failed(error.to_string()))?;
        let registration =
            Registration::new(connection, path.clone(), JobObject { owner: uid, cancel: cancel.clone() }).await?;

        let engine = self.state.engine.clone();
        let started = prepared
            .finish(move |prepared| engine.start_prepared(prepared).map(|job| Launched::new(engine, job)))
            .await
            .and_then(|started| started.map_err(HelperError::from));
        let launched = match started {
            Ok(launched) => launched,
            Err(error) => {
                eprintln!("backup for uid {uid} not started: {error}");
                registration.remove().await;
                return Err(error);
            }
        };
        eprintln!(
            "backup {} for uid {} started as {} (restic pid {})",
            launched.job().id,
            uid,
            path.as_str(),
            launched.job().pid
        );
        slot.commit(launched.job().id.clone(), client.clone());
        registration.commit();
        tokio::spawn(run_job(self.state.clone(), connection.clone(), path.clone(), client, launched, cancel));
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
    cancel: Arc<Notify>,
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
        self.cancel.notify_one();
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
    cancel: Arc<Notify>,
) {
    let mut job = launched.hand_off();
    if !still_connected(&connection, &client).await {
        cancel.notify_one();
    }
    let status = tokio::select! {
        status = &mut job.exit => status,
        () = cancel.notified() => {
            namespace::signal(&job.pidfd, libc::SIGINT);
            match tokio::time::timeout(CANCEL_GRACE, &mut job.exit).await {
                Ok(status) => status,
                Err(_) => {
                    namespace::signal(&job.pidfd, libc::SIGKILL);
                    (&mut job.exit).await
                }
            }
        }
    };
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
    use super::*;

    fn name() -> OwnedUniqueName {
        OwnedUniqueName::try_from(":1.42").unwrap()
    }

    #[test]
    fn releases_a_slot_that_was_never_committed() {
        let slots = Slots::default();
        let slot = slots.reserve(1000, Arc::new(Notify::new())).unwrap();
        assert!(matches!(slots.reserve(1000, Arc::new(Notify::new())), Err(HelperError::Busy(_))));
        drop(slot);
        assert!(slots.lock().is_empty());
        assert!(slots.reserve(1000, Arc::new(Notify::new())).is_ok());
    }

    #[test]
    fn keeps_a_committed_slot_until_it_is_released() {
        let slots = Slots::default();
        slots.reserve(1000, Arc::new(Notify::new())).unwrap().commit("0123456789abcdef".into(), name());
        assert_eq!(slots.lock().get(&1000).map(|job| job.id.as_str()), Some("0123456789abcdef"));
        assert!(matches!(slots.reserve(1000, Arc::new(Notify::new())), Err(HelperError::Busy(_))));
        slots.release(1000);
        assert!(slots.lock().is_empty());
    }

    #[tokio::test]
    async fn a_client_can_reserve_its_next_backup_on_finished() {
        let slots = Slots::default();
        let uid = 1000;
        slots.reserve(uid, Arc::new(Notify::new())).unwrap().commit("first".into(), name());
        let (finished, signal) = tokio::sync::oneshot::channel();
        let (allow_removal, removal) = tokio::sync::oneshot::channel();

        tokio::join!(
            slots.finish(uid, async {
                finished.send(()).unwrap();
                removal.await.unwrap();
            }),
            async {
                signal.await.unwrap();
                slots.reserve(uid, Arc::new(Notify::new())).unwrap().commit("next".into(), name());
                allow_removal.send(()).unwrap();
            },
        );
        assert_eq!(slots.lock().get(&uid).unwrap().id, "next");
    }

    #[test]
    fn cancels_the_jobs_of_a_departed_client() {
        let slots = Slots::default();
        let cancel = Arc::new(Notify::new());
        slots.reserve(1000, cancel.clone()).unwrap().commit("0123456789abcdef".into(), name());
        slots.cancel_client(":1.42");
        let notified = cancel.notified();
        tokio::pin!(notified);
        assert!(notified.as_mut().enable());
    }

    #[test]
    fn refuses_new_slots_once_stopping() {
        let slots = Slots::default();
        let cancel = Arc::new(Notify::new());
        slots.reserve(1000, cancel.clone()).unwrap().commit("0123456789abcdef".into(), name());
        slots.stop();
        assert!(matches!(slots.reserve(1001, Arc::new(Notify::new())), Err(HelperError::Unsupported(_))));
        let notified = cancel.notified();
        tokio::pin!(notified);
        assert!(notified.as_mut().enable());
    }

    #[test]
    fn a_missing_authentication_agent_has_an_error_of_its_own() {
        let error = no_agent();
        assert_eq!(error.name().as_str(), "org.futo.Backups.Helper1.Error.NoAgent");
        assert!(error.description().is_some_and(|text| text.contains("authentication agent")));
    }
}

#[cfg(test)]
#[path = "service_channel_tests.rs"]
mod channel_tests;
