use std::any::Any;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::mem::{ManuallyDrop, take};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::rc::Rc;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::task::{Context, Wake, Waker};
use std::thread::ThreadId;

use component::bridge::{self, Entered, ExportedFunction};
use component::{AbortSignal, AsyncIter, BoxFuture, Error, Result, ToJs};
use http_server::server::Server;
use js_compat::{JsObject, JsValue};
use napi::bindgen_prelude::{FnArgs, Function, FunctionRef};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Env, Status};
use tokio::runtime::{EnterGuard, Runtime};
use tokio::sync::{mpsc, oneshot};

use crate::codec::{decode, encode};

pub type HostArguments = FnArgs<(String, f64, String)>;
type Poke = ThreadsafeFunction<(), (), (), Status, false, true>;
type Task = BoxFuture<'static, ()>;

// Worlds are never dropped: a task still pending when the thread ends would call back into a realm that is gone.
thread_local! {
    static WORLDS: ManuallyDrop<RefCell<Vec<Rc<World>>>> = const { ManuallyDrop::new(RefCell::new(Vec::new())) };
    static CURRENT: RefCell<Option<Rc<World>>> = const { RefCell::new(None) };
}

fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("a runtime for native input and output")
    })
}

struct Shared {
    ready: Mutex<VecDeque<u64>>,
    inbox: Mutex<Vec<Task>>,
    thread: ThreadId,
    poke: Poke,
}

impl Shared {
    fn is_running(self: &Arc<Self>) -> bool {
        std::thread::current().id() == self.thread
            && CURRENT.with_borrow(|world| world.as_ref().is_some_and(|world| Arc::ptr_eq(&world.shared, self)))
    }
}

/// Starts tasks in a world from any thread.
pub struct Injector(Arc<Shared>);

impl Injector {
    pub fn spawn(&self, task: Task) {
        self.0.inbox.lock().unwrap_or_else(PoisonError::into_inner).push(task);
        self.0.poke.call((), ThreadsafeFunctionCallMode::NonBlocking);
    }
}

struct TaskWaker {
    task: u64,
    shared: Arc<Shared>,
}

impl Wake for TaskWaker {
    fn wake(self: Arc<Self>) {
        self.shared.ready.lock().unwrap_or_else(PoisonError::into_inner).push_back(self.task);
        if !self.shared.is_running() {
            self.shared.poke.call((), ThreadsafeFunctionCallMode::NonBlocking);
        }
    }
}

#[derive(Default)]
pub struct Tables {
    pub pending: RefCell<HashMap<u64, oneshot::Sender<Result<JsValue>>>>,
    pub channels: RefCell<HashMap<u64, mpsc::UnboundedSender<JsValue>>>,
    pub instances: RefCell<HashMap<u32, Rc<dyn Any>>>,
    pub functions: RefCell<HashMap<u64, Rc<ExportedFunction>>>,
    pub streams: RefCell<HashMap<u64, AsyncIter<JsValue>>>,
    pub signals: RefCell<HashMap<u32, AbortSignal>>,
    pub servers: RefCell<HashMap<u16, Server>>,
}

pub struct World {
    env: Env,
    host: FunctionRef<HostArguments, String>,
    shared: Arc<Shared>,
    tasks: RefCell<HashMap<u64, Task>>,
    depth: Cell<u32>,
    next: Cell<u64>,
    pub tables: Tables,
}

pub struct Inside {
    world: Rc<World>,
    previous: Option<Rc<World>>,
    _host: Entered,
    _runtime: EnterGuard<'static>,
}

impl Drop for Inside {
    fn drop(&mut self) {
        self.world.depth.set(self.world.depth.get() - 1);
        CURRENT.set(self.previous.take());
    }
}

impl World {
    pub fn create(env: Env, host: Function<HostArguments, String>, poke: Function<(), ()>) -> napi::Result<u32> {
        let poke = poke.build_threadsafe_function().weak::<true>().callee_handled::<false>().build()?;
        let shared =
            Shared { ready: Mutex::default(), inbox: Mutex::default(), thread: std::thread::current().id(), poke };
        let host = host.create_ref()?;
        let world = Rc::new(Self {
            env,
            host,
            shared: Arc::new(shared),
            tasks: RefCell::default(),
            depth: Cell::new(0),
            next: Cell::new(1),
            tables: Tables::default(),
        });
        WORLDS.with(|worlds| {
            let mut worlds = worlds.borrow_mut();
            worlds.push(world);
            Ok(worlds.len() as u32 - 1)
        })
    }

    pub fn find(id: u32) -> Rc<Self> {
        WORLDS.with(|worlds| worlds.borrow()[id as usize].clone())
    }

    pub fn current() -> Rc<Self> {
        CURRENT
            .with_borrow(Clone::clone)
            .expect("the JavaScript host is only reachable from tasks started with ctx.spawn or by a bridged call")
    }

    pub fn enter(self: &Rc<Self>) -> Inside {
        self.depth.set(self.depth.get() + 1);
        Inside {
            world: self.clone(),
            previous: CURRENT.replace(Some(self.clone())),
            _host: bridge::enter(self.clone()),
            _runtime: runtime().enter(),
        }
    }

    pub fn next_id(&self) -> u64 {
        self.next.replace(self.next.get() + 1)
    }

    pub fn host(&self, operation: &str, id: u64, payload: &str) -> String {
        let env = self.env;
        self.host
            .borrow_back(&env)
            .and_then(|host| host.call((operation.to_owned(), id as f64, payload.to_owned()).into()))
            .unwrap_or_else(|error| panic!("host operation {operation} failed: {error}"))
    }

    pub fn ask(&self, operation: &str, payload: &JsValue) -> JsValue {
        decode(&self.host(operation, 0, &encode(payload)))
    }

    pub fn try_ask(&self, operation: &str, payload: &JsValue) -> Result<JsValue> {
        open_reply(&self.host(operation, 0, &encode(payload)))
    }

    pub fn request(&self, operation: &str, payload: &JsValue) -> BoxFuture<'static, Result<JsValue>> {
        let (_, reply) = self.request_with_id(operation, payload);
        reply
    }

    pub fn request_with_id(&self, operation: &str, payload: &JsValue) -> (u64, BoxFuture<'static, Result<JsValue>>) {
        let id = self.next_id();
        let (sender, receiver) = oneshot::channel();
        self.tables.pending.borrow_mut().insert(id, sender);
        self.host(operation, id, &encode(payload));
        let reply = async move { receiver.await.unwrap_or_else(|_| Err(Error::plain("the test realm is gone"))) };
        (id, Box::pin(reply))
    }

    pub fn subscribe(&self, operation: &str, payload: &JsValue) -> (u64, mpsc::UnboundedReceiver<JsValue>, JsValue) {
        let id = self.next_id();
        let (sender, receiver) = mpsc::unbounded_channel();
        self.tables.channels.borrow_mut().insert(id, sender);
        let reply = decode(&self.host(operation, id, &encode(payload)));
        (id, receiver, reply)
    }

    pub fn unsubscribe(&self, operation: &str, id: u64) {
        if self.tables.channels.borrow_mut().remove(&id).is_some() {
            self.host(operation, id, "");
        }
    }

    pub fn spawn(&self, task: Task) {
        let id = self.next_id();
        self.poll(id, task);
    }

    fn poll(&self, id: u64, mut task: Task) {
        let waker = Waker::from(Arc::new(TaskWaker { task: id, shared: self.shared.clone() }));
        let progress = catch_unwind(AssertUnwindSafe(|| task.as_mut().poll(&mut Context::from_waker(&waker))));
        match progress {
            Ok(poll) if poll.is_pending() => {
                self.tasks.borrow_mut().insert(id, task);
            }
            Ok(_) => {}
            Err(panic) => {
                self.host("task.failed", 0, &encode(&panic_error(panic).to_js()));
            }
        }
    }

    pub fn is_outermost(&self) -> bool {
        self.depth.get() == 1
    }

    pub fn injector(&self) -> Injector {
        Injector(self.shared.clone())
    }

    pub fn drain(&self) {
        let injected = take(&mut *self.shared.inbox.lock().unwrap_or_else(PoisonError::into_inner));
        for task in injected {
            self.spawn(task);
        }
        while let Some(id) = self.take_ready() {
            let task = self.tasks.borrow_mut().remove(&id);
            if let Some(task) = task {
                self.poll(id, task);
            }
        }
    }

    fn take_ready(&self) -> Option<u64> {
        self.shared.ready.lock().unwrap_or_else(PoisonError::into_inner).pop_front()
    }

    pub fn has_ready_tasks(&self) -> bool {
        !self.shared.ready.lock().unwrap_or_else(PoisonError::into_inner).is_empty()
    }
}

pub fn panic_error(panic: Box<dyn Any + Send>) -> Error {
    match panic.downcast::<Error>() {
        Ok(error) => *error,
        Err(panic) => {
            let text = panic.downcast_ref::<String>().map(String::as_str);
            let text = text.or_else(|| panic.downcast_ref::<&str>().copied()).unwrap_or("unknown panic");
            Error::plain(format!("Rust panicked: {text}"))
        }
    }
}

pub fn guarded<T>(work: impl FnOnce() -> Result<T>) -> Result<T> {
    catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|panic| Err(panic_error(panic)))
}

pub fn reply(outcome: Result<JsValue>) -> String {
    let (key, value) = match outcome {
        Ok(value) => ("value", value),
        Err(error) => ("error", error.to_js()),
    };
    encode(&JsObject::new().with(key, value).into())
}

pub fn open_reply(text: &str) -> Result<JsValue> {
    let JsValue::Object(mut reply) = decode(text) else {
        return Ok(JsValue::Undefined);
    };
    match reply.remove("error") {
        Some(error) => Err(bridge::decode_error(error)),
        None => Ok(reply.remove("value").unwrap_or_default()),
    }
}
