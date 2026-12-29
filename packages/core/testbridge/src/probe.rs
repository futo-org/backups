use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use component::bridge::{ClassInfo, Member, Registered, decode_error};
use component::{
    AbortSignal, AsyncIter, Callback, CronJob, CronReporter, Ctx, Error, Foreign, HttpRequest, JsMap, JsSet, JsUrl,
    Level, Maybe, Model, ProcessCommand, ProcessEvent, Rest, Result, Row, SyncCallback, component, js_function,
};
use db::{Db, FromRow};
use js_compat::{JsDate, JsObject, JsValue};

pub const CLASSES: &[ClassInfo] = &[ProbeCollaborator::INFO, ProbeRepository::INFO, ProbeService::INFO];
pub const MODULES: &[(&str, &[Member])] = &[("probe", &[slug::MEMBER, slug_later::MEMBER, start_cron::MEMBER])];

#[derive(Clone, Debug, Model)]
pub struct Item {
    pub id: String,
    pub size: f64,
    pub note: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct SeenItem {
    pub id: String,
    pub size: f64,
    pub note: Option<String>,
    pub seen: bool,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct Patch {
    pub name: Maybe<String>,
}

#[derive(Clone, Model)]
pub struct Lease {
    pub id: String,
    pub renew: SyncCallback<(), f64>,
}

#[derive(Clone, Debug, Model)]
pub struct Settings {
    pub origin: JsValue,
    pub limit: JsValue,
    pub empty: JsValue,
}

#[derive(Clone, Debug, Model)]
pub struct Finished {
    pub output: String,
    pub code: Option<i32>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub enum ParcelState {
    Packed,
    Sent,
}

#[derive(Clone, Debug, Model)]
pub struct Parcel {
    pub object: String,
    pub state: ParcelState,
    pub weight: u32,
    pub fragile: bool,
    pub tags: JsSet<String>,
    pub link: JsUrl,
    pub row: Option<String>,
    #[model(rename = "rest")]
    pub remainder: Vec<f64>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct FailureReport {
    pub name: String,
    pub code: Option<String>,
    pub is_http: bool,
    pub is_not_found: bool,
    pub is_error: bool,
    pub errors: Vec<String>,
    pub detail: JsValue,
}

#[component]
pub struct ProbeCollaborator {}

#[component]
impl ProbeCollaborator {
    pub fn new() -> Self {
        Self {}
    }

    pub fn join(&self, first: &str, second: &str, #[js(optional)] third: Option<&str>) -> String {
        let words = [first, second].into_iter().chain(third);
        words.collect::<Vec<_>>().join(" ")
    }

    pub async fn load(&self, id: &str) -> Result<Foreign<Item>> {
        Ok(Item { id: id.into(), size: 1.0, note: None, rest: Rest::default() }.into())
    }

    pub async fn lease(&self, work: Callback<(Lease,), String>) -> Result<String> {
        work.call((Lease { id: "native".into(), renew: SyncCallback::new(|()| Ok(1.0)) },)).await
    }

    pub fn watch(&self) -> Result<AsyncIter<String>> {
        Ok(AsyncIter::generate(|yielder| async move {
            yielder.emit("first".into()).await;
            yielder.emit("second".into()).await;
            Ok(())
        }))
    }

    pub fn closed(&self) {}
}

struct Closing(ProbeCollaborator);

impl Drop for Closing {
    fn drop(&mut self) {
        self.0.closed();
    }
}

#[component]
pub struct ProbeService {
    ctx: Ctx,
    collaborator: ProbeCollaborator,
    mode: Mutex<String>,
}

#[component]
impl ProbeService {
    pub fn new(ctx: Ctx, collaborator: ProbeCollaborator) -> Self {
        Self { ctx, collaborator, mode: Mutex::new("idle".into()) }
    }

    #[js(static)]
    pub fn version(suffix: &str) -> String {
        format!("1{suffix}")
    }

    #[js(static)]
    pub fn full_version() -> String {
        format!("v{}", Self::version(".0"))
    }

    #[js(get)]
    pub fn mode(&self) -> String {
        self.mode.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    #[js(set, name = "mode")]
    pub fn set_mode(&self, mode: String) {
        *self.mode.lock().unwrap_or_else(PoisonError::into_inner) = mode;
    }

    pub fn mode_twice(&self) -> String {
        format!("{} {}", self.mode(), self.mode())
    }

    pub fn greet(&self, name: &str, punctuation: Option<&str>) -> String {
        self.collaborator.join("Hello", name, punctuation)
    }

    pub fn describe(&self, item: &Item) -> String {
        format!("{}:{}", item.id, js_compat::number_to_string(item.size))
    }

    pub async fn load(&self, id: &str) -> Result<String> {
        Ok(self.describe(&*self.collaborator.load(id).await?))
    }

    pub async fn copy(&self, id: &str) -> Result<SeenItem> {
        let Item { id, size, note, rest } = self.collaborator.load(id).await?.into_inner();
        Ok(SeenItem { id, size, note, seen: true, rest })
    }

    pub async fn same(&self, id: &str) -> Result<Foreign<Item>> {
        self.collaborator.load(id).await
    }

    pub fn echo(&self, value: JsValue) -> JsValue {
        value
    }

    pub fn invert(&self, entries: JsMap<String, i64>) -> JsMap<i64, String> {
        JsMap(entries.0.into_iter().map(|(key, value)| (value, key)).collect())
    }

    pub fn union(&self, left: JsSet<i64>, right: JsSet<i64>) -> JsSet<i64> {
        JsSet(left.0.into_iter().chain(right.0).collect())
    }

    pub fn reverse(&self, bytes: Bytes) -> Bytes {
        bytes.iter().rev().copied().collect()
    }

    pub fn half(&self, value: f64) -> f64 {
        value / 2.0
    }

    pub fn tomorrow(&self, date: JsDate) -> JsDate {
        JsDate(date.0 + 86_400_000)
    }

    pub fn host(&self, url: JsUrl) -> String {
        let authority = url.0.split("//").nth(1).unwrap_or_default();
        authority.split('/').next().unwrap_or_default().into()
    }

    pub fn patch(&self, dto: &Patch) -> String {
        match dto.name.clone().defined() {
            None => "keep".into(),
            Some(None) => "clear".into(),
            Some(Some(name)) => format!("set {name}"),
        }
    }

    pub fn find(&self, id: &str) -> Option<Item> {
        (id == "known").then(|| Item { id: id.into(), size: 2.0, note: None, rest: Rest::default() })
    }

    #[js(null)]
    pub fn find_or_null(&self, id: &str) -> Option<Item> {
        self.find(id)
    }

    pub fn fail(&self, id: &str) -> Result<()> {
        Err(Error::not_found(format!("No item {id}")))
    }

    pub async fn wrap(&self, id: &str) -> Result<Foreign<Item>> {
        let failed =
            |error| Error::http("BadGatewayException", 502, "Bad Gateway", "Upstream failed").with_cause(error);
        self.collaborator.load(id).await.map_err(failed)
    }

    pub async fn code_of(&self, id: &str) -> Option<String> {
        self.collaborator.load(id).await.err().and_then(|error| error.code().map(str::to_owned))
    }

    pub async fn report(&self, id: &str) -> Option<FailureReport> {
        let error = self.collaborator.load(id).await.err()?;
        let nested = error.fields().get("errors").and_then(JsValue::as_array).unwrap_or_default();
        Some(FailureReport {
            name: error.name().to_owned(),
            code: error.code().map(str::to_owned),
            is_http: error.is_instance_of("HttpException"),
            is_not_found: error.is_instance_of("NotFoundException"),
            is_error: error.is_error(),
            errors: nested.iter().map(|value| decode_error(value.clone()).message().to_owned()).collect(),
            detail: error.fields().get("detail").and_then(|detail| detail.get("reason")).cloned().unwrap_or_default(),
        })
    }

    pub async fn load_all(&self, ids: Vec<String>) -> Result<Vec<String>> {
        let loads = ids.iter().map(async |id| Ok(self.collaborator.load(id).await?.id.clone()));
        futures::future::try_join_all(loads).await
    }

    pub async fn load_until(&self, id: &str, signal: AbortSignal) -> Result<Foreign<Item>> {
        signal.race(self.collaborator.load(id)).await
    }

    pub fn forward(&self, parcel: Parcel, arguments: &str, target: &str, component: &str) -> Parcel {
        let state = if arguments.is_empty() { parcel.state } else { ParcelState::Sent };
        let rest = if arguments.is_empty() { parcel.rest } else { parcel.rest.without(&["state"]) };
        Parcel { state, row: Some(format!("{arguments}{target}{component}")), rest, ..parcel }
    }

    pub fn extend(&self, value: JsObject) -> JsObject {
        value.with("added", 1)
    }

    pub async fn wait_for(&self, delay: u32) -> f64 {
        let started_at = self.ctx.now();
        self.ctx.clock.sleep(Duration::from_millis(delay.into())).await;
        (self.ctx.now().0 - started_at.0) as f64
    }

    pub async fn heartbeats(&self, period: u32, count: u32) -> Vec<f64> {
        let mut interval = self.ctx.clock.interval(Duration::from_millis(period.into()));
        let mut beats = Vec::new();
        for _ in 0..count {
            interval.tick().await;
            beats.push(self.ctx.now().0 as f64);
        }
        beats
    }

    pub async fn until_aborted(&self, signal: AbortSignal) -> Result<()> {
        signal.throw_if_aborted()?;
        signal.cancelled().await;
        signal.throw_if_aborted()
    }

    pub async fn leased(&self, suffix: String) -> Result<String> {
        let work = Callback::new(move |(lease,): (Lease,)| {
            let id = format!("{}{suffix}", lease.id);
            async move { Ok(id) }
        });
        self.collaborator.lease(work).await
    }

    pub async fn visit(&self, ids: Vec<String>, visitor: Callback<(String,), String>) -> Result<Vec<String>> {
        let mut seen = Vec::new();
        for id in ids {
            seen.push(visitor.call((id,)).await?);
        }
        Ok(seen)
    }

    pub fn measure(&self, words: Vec<String>, measurer: SyncCallback<(String,), f64>) -> Result<Vec<f64>> {
        words.into_iter().map(|word| measurer.call((word,))).collect()
    }

    pub fn counter(&self, start: f64) -> SyncCallback<(), f64> {
        let next = Arc::new(Mutex::new(start));
        SyncCallback::new(move |()| {
            let mut next = next.lock().unwrap_or_else(PoisonError::into_inner);
            *next += 1.0;
            Ok(*next - 1.0)
        })
    }

    pub fn pages(&self, ids: Vec<String>) -> AsyncIter<Foreign<Item>> {
        let collaborator = self.collaborator.clone();
        AsyncIter::generate(|yielder| async move {
            let closing = Closing(collaborator);
            for id in ids {
                yielder.emit(closing.0.load(&id).await?).await;
            }
            Ok(())
        })
    }

    pub async fn first_watched(&self, count: u32) -> Result<Vec<String>> {
        let mut watched = self.collaborator.watch()?;
        let mut seen = Vec::new();
        while let Some(item) = watched.next().await {
            seen.push(item?);
            if seen.len() == count as usize {
                break;
            }
        }
        Ok(seen)
    }

    #[js(observable)]
    pub fn updates(&self, ids: Vec<String>) -> AsyncIter<Foreign<Item>> {
        let collaborator = self.collaborator.clone();
        AsyncIter::generate(|yielder| async move {
            for id in ids {
                yielder.emit(collaborator.load(&id).await?).await;
            }
            Ok(())
        })
    }

    pub fn settings(&self) -> Settings {
        let read = |name| self.ctx.env.get(name);
        Settings { origin: read("ORIGIN"), limit: read("LIMIT"), empty: read("EMPTY") }
    }

    pub fn announce(&self, id: &str) {
        self.ctx.log.log(Level::Warn, Some("ProbeService"), &format!("Announcing {id}"), JsObject::new());
    }

    pub async fn request(&self, url: String) -> Result<String> {
        let request = HttpRequest {
            method: "POST",
            url,
            headers: vec![("x-probe".into(), "1".into())],
            body: Some(Bytes::from_static(b"ping")),
            signal: None,
            follow_redirects: true,
        };
        let response = self.ctx.http.send(request).await?;
        Ok(format!("{} {}", response.status, String::from_utf8_lossy(&response.body)))
    }

    pub async fn feed(&self, program: String, input: Bytes) -> Result<()> {
        let child = self.ctx.processes.spawn(ProcessCommand { program, ..ProcessCommand::default() })?;
        child.write(input).await
    }

    pub async fn run(&self, program: String, arguments: Vec<String>) -> Result<Finished> {
        let command = ProcessCommand { program, arguments, ..ProcessCommand::default() };
        let mut child = self.ctx.processes.spawn(command)?;
        let mut output = Vec::new();
        while let Some(event) = child.next_event().await {
            match event {
                ProcessEvent::Stdout(chunk) => output.extend_from_slice(&chunk),
                ProcessEvent::Error(error) => return Err(error),
                ProcessEvent::Close { code, .. } => {
                    return Ok(Finished { output: String::from_utf8_lossy(&output).into_owned(), code });
                }
                ProcessEvent::Stderr(_) | ProcessEvent::Exit { .. } => {}
            }
        }
        Err(Error::plain("the process closed without an event"))
    }
}

#[derive(Clone, Debug, Model, Row)]
pub struct NamedItem {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Model)]
pub struct Stores {
    pub items: ProbeRepository,
}

#[component]
pub struct ProbeRepository {
    db: Db,
}

#[component]
impl ProbeRepository {
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    pub async fn rename(&self, id: &str, name: &str) -> Result<Option<NamedItem>> {
        let sql = "update \"items\" set \"name\" = $1 where \"id\" = $2 returning *";
        self.db.query(sql, &[name.into(), id.into()]).await?.first().map(NamedItem::from_row).transpose()
    }

    pub async fn together(&self, operation: Callback<(Stores,), String>) -> Result<Option<NamedItem>> {
        self.db
            .transaction(async |trx| {
                let stores = Stores { items: ProbeRepository::new(trx) };
                let name = operation.call((stores.clone(),)).await?;
                stores.items.rename("after", &name).await
            })
            .await
    }

    pub async fn rename_all(&self, names: JsObject, approve: Callback<(Db, String), ()>) -> Result<()> {
        let sql = "update \"items\" set \"name\" = $1 where \"id\" = $2";
        let rename = async |trx: Db| {
            for (id, name) in names.iter() {
                trx.query(sql, &[name.as_str().into(), id.into()]).await?;
                approve.call((trx.clone(), id.to_owned())).await?;
            }
            Ok(())
        };
        self.db.transaction(rename).await
    }
}

#[js_function]
pub fn slug(text: &str) -> String {
    text.to_lowercase().replace(' ', "-")
}

#[js_function]
pub async fn slug_later(ctx: &Ctx, text: &str, delay: u32) -> String {
    ctx.clock.sleep(Duration::from_millis(delay.into())).await;
    slug(text)
}

struct CronLog(SyncCallback<(String,), ()>);

impl CronReporter for CronLog {
    fn failed(&self, error: &Error) {
        let _ = self.0.call((format!("failed: {}", error.message()),));
    }

    fn missed(&self, message: &str) {
        let _ = self.0.call((message.into(),));
    }
}

#[js_function]
pub fn start_cron(
    ctx: &Ctx,
    cron_time: String,
    time_zone: Maybe<String>,
    on_tick: Callback<(), ()>,
    log: SyncCallback<(String,), ()>,
    stop: AbortSignal,
) -> Result<()> {
    CronJob { cron_time, time_zone, on_tick }.start(ctx, Arc::new(CronLog(log)), stop)
}
