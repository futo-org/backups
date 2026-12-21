use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::os::fd::{AsFd, OwnedFd as StdOwnedFd};
use std::pin::Pin;
use std::process::ExitStatus;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::{Notify, Semaphore, oneshot};
use zbus::export::futures_core::Stream;
use zbus::message::{Flags, Header};
use zbus::names::{BusName, OwnedUniqueName};
use zbus::object_server::SignalEmitter;
use zbus::{Connection, DBusError, Fd, OwnedObjectPath, fdo, interface};

use crate::caller::CallerProcess;
use crate::constants::{
    ACTION_CLEAN_UP, ACTION_CONFIRM_OWNER, ACTION_SNAPSHOT, BUS_NAME, CANCEL_GRACE, IDLE_CHECK_INTERVAL, IDLE_EXIT,
    JOB_PATH_PREFIX, LEFTOVER_RETRY_DELAY, LEFTOVER_RETRY_MAX_DELAY, OBJECT_PATH, PROTOCOL, SIGNAL_SPACING, VERSION,
};
use crate::engine::{Engine, Launched, Request, StartError};
use crate::journal::Cleaned;
use crate::namespace::{self, Credentials};
use crate::polkit::Verdict;
use crate::wire::{self, FinishedCleanup, FinishedFolder, ProbeFolder};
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

    fn require_running(&self) -> Result<(), HelperError> {
        if self.stopping.load(Ordering::SeqCst) {
            return Err(HelperError::Unsupported("the helper is stopping".into()));
        }
        Ok(())
    }

    fn reserve(&self, uid: u32, cancel: Arc<Cancels>) -> Result<Slot<'_>, HelperError> {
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

const ACTION_RECENT_LOG: &str = "org.futo.backups.recent-log";
const RECENT_LOG_USER_CAPACITY: usize = 500;
const RECENT_LOG_SERVICE_CAPACITY: usize = 32;

#[derive(Default)]
struct RecentLog(Mutex<RecentLogLines>);

#[derive(Default)]
struct RecentLogLines {
    sequence: u64,
    users: HashMap<u32, VecDeque<(u64, String)>>,
    service: VecDeque<(u64, String)>,
}

impl RecentLog {
    fn record(&self, uid: Option<u32>, message: String) {
        let mut lines = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let RecentLogLines { sequence, users, service } = &mut *lines;
        let (entries, capacity) = match uid {
            Some(uid) => (users.entry(uid).or_default(), RECENT_LOG_USER_CAPACITY),
            None => (service, RECENT_LOG_SERVICE_CAPACITY),
        };
        for line in message.lines() {
            if entries.len() == capacity {
                entries.pop_front();
            }
            entries.push_back((*sequence, line.chars().take(4096).collect()));
            *sequence += 1;
        }
    }

    fn for_user(&self, uid: u32) -> Vec<String> {
        let lines = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut entries: Vec<_> = lines.service.iter().chain(lines.users.get(&uid).into_iter().flatten()).collect();
        entries.sort_unstable_by_key(|(sequence, _)| *sequence);
        entries.into_iter().map(|(_, line)| line.clone()).collect()
    }
}

pub struct State {
    recent_log: RecentLog,
    engine: Arc<Engine>,
    slots: Slots,
    next_job: AtomicU64,
    busy: AtomicUsize,
    last_activity: Mutex<tokio::time::Instant>,
    folder_readers: Arc<Mutex<HashSet<u32>>>,
    diagnostic_readers: Arc<Mutex<HashSet<u32>>>,
    #[cfg(test)]
    caller_uids: Mutex<HashMap<OwnedUniqueName, u32>>,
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
    fn reserve(readers: &Arc<Mutex<HashSet<u32>>>, uid: u32) -> Result<Self, HelperError> {
        if !readers.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(uid) {
            return Err(HelperError::Busy("a folder request is already running for this user".into()));
        }
        Ok(Self { readers: readers.clone(), uid })
    }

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
            recent_log: RecentLog::default(),
            engine: Arc::new(engine),
            slots: Slots::default(),
            next_job: AtomicU64::new(1),
            busy: AtomicUsize::new(0),
            last_activity: Mutex::new(tokio::time::Instant::now()),
            folder_readers: Arc::default(),
            diagnostic_readers: Arc::default(),
            #[cfg(test)]
            caller_uids: Mutex::default(),
        })
    }

    fn folder_slot(&self, caller: &Caller) -> Result<FolderSlot, HelperError> {
        FolderSlot::reserve(&self.folder_readers, caller.uid)
    }

    async fn folder_caller(
        &self,
        connection: &Connection,
        header: &Header<'_>,
        deadline: Instant,
    ) -> Result<Caller, HelperError> {
        tokio::time::timeout_at(deadline.into(), self.caller(connection, header)).await.map_err(|_| folder_timeout())?
    }

    async fn caller(&self, connection: &Connection, header: &Header<'_>) -> Result<Caller, HelperError> {
        let caller = caller(connection, header).await?;
        #[cfg(test)]
        let caller = {
            let uid = self.caller_uids.lock().unwrap().get(&caller.name).copied().unwrap_or(caller.uid);
            Caller { uid, ..caller }
        };
        Ok(caller)
    }

    fn busy(&self) -> Busy<'_> {
        let _slots = self.slots.lock();
        self.busy.fetch_add(1, Ordering::SeqCst);
        self.touch();
        Busy(self)
    }

    fn touch(&self) {
        *self.last_activity.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = tokio::time::Instant::now();
    }

    fn idle(&self, jobs: &HashMap<u32, RunningJob>) -> bool {
        jobs.is_empty()
            && self.busy.load(Ordering::SeqCst) == 0
            && self.last_activity.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).elapsed() >= IDLE_EXIT
    }

    fn stop_if_idle(&self) -> bool {
        let jobs = self.slots.lock();
        if !self.idle(&jobs) {
            return false;
        }
        self.slots.stopping.store(true, Ordering::SeqCst);
        true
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
    if caller.uid == 0 {
        return Ok(Credentials { uid: 0, gid: 0, groups: vec![0] });
    }
    users::credentials(caller.uid, caller.groups.as_deref()).map_err(HelperError::Unsupported)
}

async fn require(
    connection: &Connection,
    caller: &Caller,
    action: &str,
    interactive: bool,
    details: HashMap<&str, &str>,
) -> Result<(), HelperError> {
    if caller.uid == 0 {
        return Ok(());
    }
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

impl Helper {
    async fn probe_folders(
        &self,
        header: Header<'_>,
        connection: &Connection,
        folders_channel: Fd<'_>,
        readers: &Arc<Mutex<HashSet<u32>>>,
    ) -> Result<Vec<ProbeFolder>, HelperError> {
        let started = Instant::now();
        let _busy = self.state.busy();
        let deadline = started + folder_channel::READ_LIMIT;
        let caller = self.state.folder_caller(connection, &header, deadline).await?;
        let slot = FolderSlot::reserve(readers, caller.uid)?;
        if let Some(problem) = self.state.engine.snapshots_off() {
            return Err(HelperError::Unsupported(problem.into()));
        }
        let frame = slot.read(&folders_channel, true, deadline).await?;
        let slot = frame.take_slot().expect("the frame still holds its folder slot");
        let (folders, _) = frame.finish(std::convert::identity).await?;
        let engine = self.state.engine.clone();
        let uid = caller.uid;
        let rows = slot
            .run(started + FOLDER_PREPARATION_LIMIT, preparation_timeout, move || {
                let credentials = if caller.uid == 0 { None } else { Some(credentials(&caller)?) };
                let rows = engine.probe(&folders, credentials);
                Ok(wire::probe_folders(&rows, folders.len()))
            })
            .await?
            .finish(std::convert::identity)
            .await?;
        if !rows.is_empty() {
            let count = rows.len();
            let noun = if count == 1 { "folder" } else { "folders" };
            self.state.recent_log.record(Some(uid), format!("probe completed for {count} {noun}"));
        }
        Ok(rows)
    }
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

    async fn recent_log(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> Result<Vec<String>, HelperError> {
        let _busy = self.state.busy();
        let started = Instant::now();
        let caller = tokio::time::timeout(FOLDER_PREPARATION_LIMIT, self.state.caller(connection, &header))
            .await
            .map_err(|_| HelperError::Failed("the caller lookup did not answer in time".into()))??;
        let deadline = started + if caller.interactive { SNAPSHOT_PROMPT_LIMIT } else { FOLDER_PREPARATION_LIMIT };
        tokio::time::timeout_at(
            deadline.into(),
            require(connection, &caller, ACTION_RECENT_LOG, caller.interactive, HashMap::new()),
        )
        .await
        .map_err(|_| HelperError::Failed("the authorization did not answer in time".into()))??;
        Ok(self.state.recent_log.for_user(caller.uid))
    }

    async fn probe(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
        folders_channel: Fd<'_>,
    ) -> Result<Vec<ProbeFolder>, HelperError> {
        self.probe_folders(header, connection, folders_channel, &self.state.folder_readers).await
    }

    async fn probe_diagnostics(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
        folders_channel: Fd<'_>,
    ) -> Result<Vec<ProbeFolder>, HelperError> {
        self.probe_folders(header, connection, folders_channel, &self.state.diagnostic_readers).await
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
        let uid = caller.uid;
        let cancel = Arc::new(Cancels::new());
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
            () = cancel.requested() => {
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
                self.state.recent_log.record(Some(uid), "backup could not start".into());
                registration.remove().await;
                return Err(error);
            }
        };
        let message = format!(
            "backup {} for uid {} started as {} (restic pid {})",
            launched.job().id,
            uid,
            path.as_str(),
            launched.job().pid
        );
        eprintln!("{message}");
        self.state.recent_log.record(Some(uid), message);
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
        let caller = self.state.caller(connection, &header).await?;
        if caller.uid == 0 {
            return Ok(true);
        }
        let details =
            if reason.is_empty() { HashMap::new() } else { HashMap::from([("polkit.message", reason.as_str())]) };
        match polkit::authorized(connection, &caller.name, ACTION_CONFIRM_OWNER, true, details).await? {
            Verdict::Authorized => Ok(true),
            Verdict::NotAuthorized => Ok(false),
            Verdict::NoAgent => Err(no_agent()),
        }
    }

    async fn leftovers(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> Result<Vec<String>, HelperError> {
        let _busy = self.state.busy();
        let uid = self.state.caller(connection, &header).await?.uid;
        let engine = self.state.engine.clone();
        blocking(move || engine.leftovers(uid)).await
    }

    async fn clean_up(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> Result<u32, HelperError> {
        let _busy = self.state.busy();
        let caller = self.state.caller(connection, &header).await?;
        if self.state.slots.stopping.load(Ordering::SeqCst) {
            return Err(HelperError::Unsupported("the helper is stopping".into()));
        }
        require(connection, &caller, ACTION_CLEAN_UP, true, HashMap::new()).await?;
        if let Some(problem) = self.state.engine.snapshots_off() {
            return Err(HelperError::Failed(problem.into()));
        }
        let engine = self.state.engine.clone();
        let cleaned = blocking(move || engine.clean_all()).await?;
        cleanup_reply(cleaned)
    }
}

fn cleanup_reply(cleaned: Cleaned) -> Result<u32, HelperError> {
    for problem in &cleaned.problems {
        eprintln!("clean up: {problem}");
    }
    if cleaned.skipped_jobs > 0 {
        return Err(HelperError::Busy("a cleanup is already running".into()));
    }
    Ok(cleaned.removed)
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
    async fn cleanup(emitter: &SignalEmitter<'_>, cleanup: FinishedCleanup) -> zbus::Result<()>;

    #[zbus(signal)]
    async fn finished(emitter: &SignalEmitter<'_>, exit_code: i32, folders: Vec<FinishedFolder>) -> zbus::Result<()>;
}

async fn emit_job_result(
    emitter: &SignalEmitter<'_>,
    exit_code: i32,
    folders: Vec<FinishedFolder>,
    cleanup: FinishedCleanup,
    job_id: &str,
) {
    if let Err(error) = JobObject::cleanup(emitter, cleanup).await {
        eprintln!("backup {job_id}: could not emit Cleanup: {error}");
    }
    if let Err(error) = JobObject::finished(emitter, exit_code, folders).await {
        eprintln!("backup {job_id}: could not emit Finished: {error}");
    }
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
            let message = format!("backup {}: waiting for restic failed: {error}", job.id);
            eprintln!("{message}");
            state.recent_log.record(Some(job.uid), message);
            -1
        }
        Err(_) => -1,
    };

    state.recent_log.record(Some(job.uid), format!("backup {} exited with code {exit_code}", job.id));
    let folders = wire::finished_folders(&job.rows);
    let engine = state.engine.clone();
    let job_id = job.id.clone();
    let uid = job.uid;
    let cleaned = tokio::task::spawn_blocking(move || engine.finish(&job)).await;
    let pending = match cleaned {
        Ok(cleaned) => {
            for problem in cleaned.problems {
                eprintln!("backup {job_id}: {problem}");
                state.recent_log.record(Some(uid), format!("backup {job_id}: {problem}"));
            }
            cleaned.pending
        }
        Err(error) => {
            eprintln!("backup {job_id}: cleanup failed: {error}");
            state.engine.pending_for_job(&job_id, "snapshot cleanup did not finish")
        }
    };
    eprintln!("backup {job_id} for uid {uid} finished with exit code {exit_code}");

    let notify_and_remove = async {
        match SignalEmitter::new(&connection, path.clone()) {
            Ok(emitter) => {
                let emitter = emitter.set_destination(BusName::from(client.clone()));
                emit_job_result(&emitter, exit_code, folders, pending.into(), &job_id).await;
            }
            Err(error) => eprintln!("backup {job_id}: {error}"),
        }
        let _ = connection.object_server().remove::<JobObject, _>(path).await;
    };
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

struct CleanupBackoff {
    deadline: Option<tokio::time::Instant>,
    delay: Duration,
}

impl CleanupBackoff {
    fn new() -> Self {
        Self { deadline: None, delay: LEFTOVER_RETRY_DELAY }
    }

    fn due(&mut self, now: tokio::time::Instant, has_leftovers: bool) -> bool {
        if !has_leftovers {
            *self = Self::new();
            return false;
        }
        now >= *self.deadline.get_or_insert(now + self.delay)
    }

    fn retried(&mut self, now: tokio::time::Instant) {
        self.delay = (self.delay * 2).min(LEFTOVER_RETRY_MAX_DELAY);
        self.deadline = Some(now + self.delay);
    }
}

trait LeftoverCleanup: Send + Sync + 'static {
    fn has_leftovers(cleanup: Arc<Self>) -> impl Future<Output = Result<bool, HelperError>> + Send;
    fn clean_all(cleanup: Arc<Self>) -> impl Future<Output = Result<Cleaned, HelperError>> + Send;
}

impl LeftoverCleanup for Engine {
    async fn has_leftovers(cleanup: Arc<Self>) -> Result<bool, HelperError> {
        blocking(move || Engine::has_leftovers(&cleanup)).await
    }

    async fn clean_all(cleanup: Arc<Self>) -> Result<Cleaned, HelperError> {
        blocking(move || Engine::clean_all(&cleanup)).await
    }
}

async fn clean_leftovers(cleanup: Arc<impl LeftoverCleanup>) {
    match LeftoverCleanup::clean_all(cleanup).await {
        Ok(cleaned) => {
            if cleaned.removed > 0 {
                eprintln!("removed {} snapshots left behind by earlier runs", cleaned.removed);
            }
            for problem in cleaned.problems {
                eprintln!("leftover: {problem}");
            }
        }
        Err(error) => eprintln!("leftover cleanup failed: {error}"),
    }
}

struct RetryTask {
    stop: Arc<Notify>,
    task: tokio::task::JoinHandle<()>,
}

impl RetryTask {
    fn start(cleanup: Arc<impl LeftoverCleanup>) -> Self {
        let stop = Arc::new(Notify::new());
        let task = tokio::spawn(retry_leftovers(cleanup, stop.clone()));
        Self { stop, task }
    }

    fn stop(self) -> impl Future<Output = ()> {
        self.stop.notify_one();
        async move {
            if let Err(error) = self.task.await {
                eprintln!("leftover retry task failed: {error}");
            }
        }
    }
}

async fn retry_leftovers(cleanup: Arc<impl LeftoverCleanup>, stop: Arc<Notify>) {
    clean_leftovers(cleanup.clone()).await;
    let mut backoff = CleanupBackoff::new();
    let mut checks = tokio::time::interval(IDLE_CHECK_INTERVAL);
    checks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let checked = tokio::select! {
            biased;
            () = stop.notified() => return,
            checked = async {
                checks.tick().await;
                LeftoverCleanup::has_leftovers(cleanup.clone()).await
            } => checked,
        };
        match checked {
            Ok(has_leftovers) if backoff.due(tokio::time::Instant::now(), has_leftovers) => {
                clean_leftovers(cleanup.clone()).await;
                backoff.retried(tokio::time::Instant::now());
            }
            Ok(_) => {}
            Err(error) => eprintln!("could not check for leftover snapshots: {error}"),
        }
    }
}

async fn serve_until_stopped(
    state: &State,
    cleanup: Arc<impl LeftoverCleanup>,
    terminate: impl Future<Output = ()>,
    release: impl Future<Output = zbus::Result<bool>>,
) {
    tokio::pin!(terminate);
    loop {
        let retries = RetryTask::start(cleanup.clone());
        let idle_exit = loop {
            tokio::select! {
                biased;
                () = &mut terminate => break false,
                () = tokio::time::sleep(IDLE_CHECK_INTERVAL) => {
                    if state.idle(&state.slots.lock()) {
                        break true;
                    }
                }
            }
        };
        let stopped = retries.stop();
        if idle_exit {
            let finish = async {
                stopped.await;
                clean_leftovers(cleanup.clone()).await;
            };
            tokio::pin!(finish);
            tokio::select! {
                biased;
                () = &mut terminate => {
                    state.slots.stop();
                    finish.await;
                }
                () = &mut finish => {
                    if state.stop_if_idle() {
                        state.recent_log.record(None, "exiting after idle timeout".into());
                        break;
                    }
                    continue;
                }
            }
        } else {
            state.slots.stop();
            stopped.await;
        }
        while state.busy.load(Ordering::SeqCst) > 0 || !state.slots.lock().is_empty() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        clean_leftovers(cleanup.clone()).await;
        break;
    }
    if let Err(error) = release.await {
        eprintln!("could not release {BUS_NAME}: {error}");
    }
}

pub async fn serve(engine: Engine) -> zbus::Result<()> {
    let state = State::new(engine);
    let connection =
        zbus::connection::Builder::system().serve_at(OBJECT_PATH, Helper { state: state.clone() }).build().await?;
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .map_err(|error| zbus::Error::Failure(error.to_string()))?;
    let bus = fdo::DBusProxy::new(&connection).await?;
    let changes = bus.receive_name_owner_changed().await?;
    let mut watcher = tokio::spawn(watch_clients(state.clone(), changes));
    state.recent_log.record(None, format!("serving {BUS_NAME}, version {VERSION}, protocol {PROTOCOL}"));
    connection.request_name(BUS_NAME).await?;
    eprintln!("serving {BUS_NAME}");
    if let Some(missing) = crate::kernel::missing() {
        eprintln!("disk snapshots are off: {missing}");
    }

    let stop = async {
        tokio::select! {
            _ = terminate.recv() => {}
            _ = &mut watcher => {}
        }
    };
    serve_until_stopped(&state, state.engine.clone(), stop, connection.release_name(BUS_NAME)).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::os::unix::process::ExitStatusExt;

    use super::*;

    struct FakeCleanup {
        leftovers: AtomicBool,
        calls: tokio::sync::mpsc::UnboundedSender<tokio::time::Instant>,
        permits: Option<tokio::sync::Semaphore>,
    }

    impl FakeCleanup {
        fn new(permits: Option<usize>) -> (Arc<Self>, tokio::sync::mpsc::UnboundedReceiver<tokio::time::Instant>) {
            let (calls, receiver) = tokio::sync::mpsc::unbounded_channel();
            (
                Arc::new(Self {
                    leftovers: AtomicBool::new(true),
                    calls,
                    permits: permits.map(tokio::sync::Semaphore::new),
                }),
                receiver,
            )
        }

        fn finish_call(&self) {
            self.permits.as_ref().unwrap().add_permits(1);
        }
    }

    impl LeftoverCleanup for FakeCleanup {
        async fn has_leftovers(cleanup: Arc<Self>) -> Result<bool, HelperError> {
            Ok(cleanup.leftovers.load(Ordering::SeqCst))
        }

        async fn clean_all(cleanup: Arc<Self>) -> Result<Cleaned, HelperError> {
            cleanup.calls.send(tokio::time::Instant::now()).unwrap();
            if let Some(permits) = &cleanup.permits {
                permits.acquire().await.unwrap().forget();
            }
            Ok(Cleaned::default())
        }
    }

    async fn next_call(calls: &mut tokio::sync::mpsc::UnboundedReceiver<tokio::time::Instant>) -> tokio::time::Instant {
        tokio::time::timeout(Duration::from_secs(1), calls.recv()).await.expect("cleanup not called").unwrap()
    }

    async fn advance(duration: Duration) {
        tokio::time::advance(duration).await;
        tokio::task::yield_now().await;
    }

    #[tokio::test(start_paused = true)]
    async fn leftover_retries_back_off_to_ten_minutes_and_reset_when_the_journal_empties() {
        let (cleanup, mut calls) = FakeCleanup::new(None);
        let retries = RetryTask::start(cleanup.clone());
        let mut previous = next_call(&mut calls).await;
        for seconds in [30, 60, 120, 240, 480, 600, 600] {
            let delay = Duration::from_secs(seconds);
            advance(delay - IDLE_CHECK_INTERVAL).await;
            assert!(calls.try_recv().is_err());
            advance(IDLE_CHECK_INTERVAL).await;
            let called = calls.try_recv().unwrap();
            assert_eq!(called - previous, delay);
            previous = called;
        }

        cleanup.leftovers.store(false, Ordering::SeqCst);
        advance(LEFTOVER_RETRY_MAX_DELAY * 2).await;
        assert!(calls.try_recv().is_err());

        cleanup.leftovers.store(true, Ordering::SeqCst);
        advance(IDLE_CHECK_INTERVAL).await;
        advance(LEFTOVER_RETRY_DELAY - IDLE_CHECK_INTERVAL).await;
        assert!(calls.try_recv().is_err());
        advance(IDLE_CHECK_INTERVAL).await;
        assert!(calls.try_recv().is_ok());
        retries.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn stopping_retries_waits_for_a_scheduled_cleanup_to_return() {
        let (cleanup, mut calls) = FakeCleanup::new(Some(1));
        let retries = RetryTask::start(cleanup.clone());
        next_call(&mut calls).await;
        advance(LEFTOVER_RETRY_DELAY).await;
        assert!(calls.try_recv().is_ok());

        let stopping = tokio::spawn(retries.stop());
        advance(LEFTOVER_RETRY_MAX_DELAY).await;
        assert!(!stopping.is_finished());
        assert!(calls.try_recv().is_err());

        cleanup.finish_call();
        stopping.await.unwrap();
        assert!(calls.try_recv().is_err());
    }

    #[test]
    fn explicit_cleanup_reports_busy_if_another_pass_claimed_a_job() {
        assert!(matches!(
            cleanup_reply(Cleaned { skipped_jobs: 1, removed: 2, ..Cleaned::default() }),
            Err(HelperError::Busy(_))
        ));
        assert_eq!(cleanup_reply(Cleaned { removed: 2, ..Cleaned::default() }).unwrap(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn idle_shutdown_joins_retries_and_restarts_them_if_work_arrives() {
        for terminate_during_cleanup in [false, true] {
            let id = crate::journal::new_job_id().unwrap();
            let directory = std::env::temp_dir().join(format!("futo-helper-idle-{id}"));
            std::fs::create_dir(&directory).unwrap();
            let state = State::new(Engine::open_for_test(&directory, &directory.join("run")).unwrap());
            let (cleanup, mut calls) = FakeCleanup::new(Some(0));
            let (stop, terminate) = oneshot::channel();
            let (released, mut release) = oneshot::channel();
            let task = tokio::spawn({
                let state = state.clone();
                let cleanup = cleanup.clone();
                async move {
                    serve_until_stopped(&state, cleanup, async { terminate.await.unwrap() }, async {
                        assert!(state.slots.stopping.load(Ordering::SeqCst));
                        released.send(()).unwrap();
                        Ok(true)
                    })
                    .await;
                }
            });

            next_call(&mut calls).await;
            advance(IDLE_EXIT).await;
            assert!(state.idle(&state.slots.lock()));
            assert!(calls.try_recv().is_err());
            assert!(!state.slots.stopping.load(Ordering::SeqCst));
            assert!(release.try_recv().is_err());

            cleanup.finish_call();
            next_call(&mut calls).await;
            assert!(!state.slots.stopping.load(Ordering::SeqCst));
            assert!(release.try_recv().is_err());
            let busy = state.busy();
            let cancel = Arc::new(Cancels::new());
            let slot = state.slots.reserve(1000, cancel.clone()).unwrap();
            if terminate_during_cleanup {
                stop.send(()).unwrap();
                tokio::time::timeout(Duration::from_secs(1), cancel.requested()).await.expect("job not cancelled");
                assert!(matches!(
                    state.slots.reserve(1001, Arc::new(Cancels::new())),
                    Err(HelperError::Unsupported(_))
                ));
                assert!(release.try_recv().is_err());
                cleanup.finish_call();
                advance(Duration::from_secs(1)).await;
                assert!(calls.try_recv().is_err());
                assert!(release.try_recv().is_err());
            } else {
                cleanup.finish_call();
                next_call(&mut calls).await;
                assert!(release.try_recv().is_err());
                assert!(!state.slots.stopping.load(Ordering::SeqCst));
                cleanup.finish_call();
            }
            drop(slot);
            drop(busy);
            if !terminate_during_cleanup {
                advance(IDLE_EXIT).await;
            }
            next_call(&mut calls).await;
            assert!(release.try_recv().is_err());
            cleanup.finish_call();
            tokio::time::timeout(Duration::from_secs(1), task).await.expect("service did not exit").unwrap();
            release.try_recv().unwrap();
            drop(state);
            std::fs::remove_dir_all(directory).unwrap();
        }
    }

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

    #[tokio::test(start_paused = true)]
    async fn two_cancels_made_before_the_wait_still_escalate_with_spaced_signals() {
        let (exits, mut exit) = oneshot::channel();
        let (sent, mut signals) = tokio::sync::mpsc::unbounded_channel();
        let signal = move |signal| sent.send((signal, tokio::time::Instant::now())).unwrap();
        let cancel = Cancels::new();
        cancel.request();
        cancel.request();

        let (status, ()) = tokio::join!(wait_for_exit(&mut exit, &cancel, Duration::from_secs(30), signal), async {
            let (first, first_at) = signals.recv().await.unwrap();
            let (second, second_at) = signals.recv().await.unwrap();
            assert_eq!((first, second), (libc::SIGINT, libc::SIGINT));
            assert!(second_at - first_at >= SIGNAL_SPACING);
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

#[cfg(test)]
#[path = "service_channel_tests.rs"]
mod channel_tests;
