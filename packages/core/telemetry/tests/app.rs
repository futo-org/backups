//! A whole application on the native host, compared with the same one in TypeScript (`oracle/app.mjs`).

#![allow(dead_code)]

mod support;

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use component::{BoxFuture, Ctx, Error, HttpRequest, HttpResponse, Result};
use db::{Columns, Db, Notice, Observer, Postgres, PostgresOptions, QueryEvent, Sql};
use http::{HeaderName, Method};
use http_server::server::{App, Failure, Next, Pipeline, Reply, Request, Route, Stage, parse_uuid};
use js_compat::{JsObject, JsValue, json_parse, stringify};
use support::capture::CaptureServer;
use support::context::{Recorder, environment};
use support::wire::Style;
use support::{array, assert_telemetry, number, text};
use telemetry::{
    LoggingExceptionFilter, LoggingInterceptor, NestLogger, OtelEnv, Telemetry, WideContextRepository, WideRequest,
};

const TOKEN: HeaderName = HeaderName::from_static("x-token");

struct Role {
    ctx: Ctx,
    env: OtelEnv,
    console: NestLogger,
}

fn header<'a>(headers: &'a http::HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

fn wide_request<'a>(method: &'a Method, path: &'a str, headers: &'a http::HeaderMap) -> WideRequest<'a> {
    WideRequest {
        method: method.as_str(),
        path,
        request_id: header(headers, "x-request-id"),
        sdk_version: header(headers, "x-sdk-version"),
        host_app: header(headers, "x-host-app"),
        host_version: header(headers, "x-host-version"),
    }
}

fn wide_context() -> WideContextRepository {
    WideContextRepository::current().unwrap()
}

#[async_trait]
impl Pipeline<()> for Role {
    fn scope(&self, request: BoxFuture<'static, ()>) -> BoxFuture<'static, ()> {
        Box::pin(async move { WideContextRepository::new().scope(request).await })
    }

    async fn guard(&self, _route: &Route<()>, request: &mut Request) -> Result<()> {
        let token = request.header(&TOKEN).ok_or_else(|| Error::unauthorized_with("Missing token"))?;
        wide_context().add_context("customerId", token.into());
        Ok(())
    }

    async fn intercept(&self, route: &Route<()>, request: Request, next: Next<'_, ()>) -> Result<Reply> {
        let interceptor = LoggingInterceptor::new(self.ctx.clone(), wide_context(), &self.env);
        let intercepted =
            interceptor.intercept(&wide_request(&request.method, &request.path, &request.headers), &route.label);
        let result = next.run(request).await;
        match &result {
            Ok(_) => intercepted.complete(route.status),
            Err(error) => intercepted.error(error),
        }
        result
    }

    fn failed(&self, failure: &Failure<'_, ()>) {
        if failure.stage == Stage::Guard {
            let request = wide_request(failure.method, failure.path, failure.headers);
            let route = failure.route.map(|route| route.pattern.source());
            LoggingExceptionFilter::new(self.ctx.clone(), wide_context()).log_rejection(failure.error, &request, route);
        }
        if failure.error.http_body().is_none() {
            self.console.exception(Some("ExceptionsHandler"), failure.error);
        }
    }
}

struct Silent;

impl Observer for Silent {
    fn query_failed(&self, _event: &QueryEvent<'_>, _error: &Error) {}
    fn notice(&self, _notice: &Notice) {}
}

fn database() -> Postgres {
    let variable = |name| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
    Postgres::new(PostgresOptions {
        host: variable("POSTGRES_HOST"),
        port: variable("POSTGRES_PORT").parse().unwrap(),
        username: variable("POSTGRES_USERNAME"),
        password: variable("POSTGRES_PASSWORD"),
        database: variable("POSTGRES_DATABASE"),
        max_connections: 10,
        observer: Arc::new(Silent),
        ..PostgresOptions::default()
    })
}

struct Items {
    ctx: Ctx,
    db: Db,
}

async fn insert(db: &Db, item: &JsValue) -> Result<JsObject> {
    let nullable = |key| text(item, key).map(str::to_owned);
    let data = db::SqlParam::json(item.get("data").unwrap_or(&JsValue::Null))?;
    let price = number(item, "price");
    let fill = |row: &mut Columns| {
        row.set_defined("id", nullable("id"))
            .set_defined("name", nullable("name"))
            .set("price", price)
            .set("size", text(item, "size").unwrap_or("0"))
            .set("data", data);
    };
    let mut sql = Sql::insert_into("telemetry_app_items", fill);
    sql.push(" returning *");
    Ok(db.run(&sql).await?.first_or_throw()?.into_object())
}

fn json_body(response: &HttpResponse) -> JsValue {
    json_parse(str::from_utf8(&response.body).unwrap()).unwrap()
}

impl Items {
    async fn list(&self) -> Result<Reply> {
        let rows = self.db.query(r#"select * from "telemetry_app_items" order by "name""#, &[]).await?;
        Ok(rows.into_objects().map(JsValue::from).collect::<Vec<_>>().into())
    }

    async fn get(&self, request: Request) -> Result<Reply> {
        let id = parse_uuid(request.params.get("id").and_then(JsValue::as_str).unwrap())?;
        wide_context().add_context("repositoryId", id.into());
        let rows = self.db.query(r#"select * from "telemetry_app_items" where "id" = $1"#, &db::params![id]).await?;
        let item = rows.first().ok_or_else(|| Error::not_found("Item not found"))?;
        Ok(item.into_object().into())
    }

    async fn create(&self, request: Request) -> Result<Reply> {
        insert(&self.db, &request.body).await.map(Reply::from)
    }

    async fn replace_all(&self, request: Request) -> Result<Reply> {
        let items = request.body.as_array().unwrap();
        let replace = |transaction: Db| async move {
            transaction.query(r#"delete from "telemetry_app_items""#, &[]).await?;
            for item in items {
                insert(&transaction, item).await?;
            }
            Ok(Reply::EMPTY)
        };
        self.db.transaction(replace).await
    }

    async fn remove(&self, request: Request) -> Result<Reply> {
        let id = request.params.get("id").and_then(JsValue::as_str).unwrap();
        self.db.query(r#"delete from "telemetry_app_items" where "id" = $1"#, &db::params![id]).await?;
        Ok(Reply::EMPTY)
    }

    async fn echo(&self, request: Request) -> Result<Reply> {
        let headers = request.headers.iter().map(|(name, value)| (name.as_str(), value.to_str().unwrap()));
        let mut headers: JsObject = headers.collect();
        let host = headers.remove("host").unwrap();
        Ok(JsObject::new()
            .with("isLocal", host.as_str().unwrap().starts_with("127.0.0.1:"))
            .with("headers", headers)
            .with("body", request.body)
            .into())
    }

    async fn relay(&self, request: Request) -> Result<Reply> {
        let host = request.header(&http::header::HOST).unwrap();
        let headers = [("Content-Type", "application/json"), ("X-Token", "relay")];
        let body = stringify(&request.body);
        let response = self.fetch("POST", format!("http://{host}/api/echo"), &headers, body).await?;
        let content_type = response.headers.iter().find(|(name, _)| name == "content-type");
        Ok(JsObject::new()
            .with("status", response.status)
            .with("type", content_type.map(|(_, value)| value.as_str()))
            .with("answer", json_body(&response))
            .into())
    }

    async fn refused(&self) -> Result<Reply> {
        self.fetch("GET", "http://127.0.0.1:2/".to_owned(), &[], None).await?;
        Ok(Reply::EMPTY)
    }

    async fn cause(&self) -> Result<Reply> {
        wide_context().set_error_cause("the disk is full".into());
        Err(Error::plain("Could not save").with_cause(Error::type_error("No space")))
    }

    async fn slow(&self) -> Result<Reply> {
        self.ctx.clock.sleep(Duration::from_millis(520)).await;
        Ok(JsObject::new().with("ok", true).into())
    }

    async fn environment(&self) -> Result<Reply> {
        let absent = Some(self.ctx.env.get("APP_ABSENT")).filter(|value| !value.is_nullish());
        Ok(JsObject::new()
            .with("region", self.ctx.env.get("APP_REGION"))
            .with("absent", absent.unwrap_or(JsValue::Null))
            .into())
    }

    async fn fetch(
        &self,
        method: &'static str,
        url: String,
        headers: &[(&str, &str)],
        body: Option<String>,
    ) -> Result<HttpResponse> {
        let headers = headers.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        let body = body.map(Into::into);
        self.ctx.http.send(HttpRequest { method, url, headers, body, signal: None, follow_redirects: true }).await
    }
}

macro_rules! routes {
    ($items:ident, $($method:ident $pattern:literal $label:literal $status:literal => |$request:ident| $call:expr;)*) => {
        vec![$({
            let $items = $items.clone();
            Route::new(Method::$method, $pattern, $label, (), move |$request| {
                let $items = $items.clone();
                async move { $call.await }
            })
            .status($status)
        }),*]
    };
}

fn routes(items: Items) -> Vec<Route<()>> {
    let items = Arc::new(items);
    routes! { items,
        GET "/api/items" "AppController.list" 200 => |_request| items.list();
        GET "/api/items/:id" "AppController.get" 200 => |request| items.get(request);
        POST "/api/items" "AppController.create" 201 => |request| items.create(request);
        POST "/api/items/replace" "AppController.replaceAll" 200 => |request| items.replace_all(request);
        DELETE "/api/items/:id" "AppController.remove" 204 => |request| items.remove(request);
        POST "/api/echo" "AppController.echo" 200 => |request| items.echo(request);
        POST "/api/relay" "AppController.relay" 201 => |request| items.relay(request);
        GET "/api/refused" "AppController.refused" 200 => |_request| items.refused();
        GET "/api/cause" "AppController.cause" 200 => |_request| items.cause();
        GET "/api/slow" "AppController.slow" 200 => |_request| items.slow();
        GET "/api/environment" "AppController.environment" 200 => |_request| items.environment();
    }
}

fn scenario() -> JsValue {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/app.jsonl");
    let recorded = std::fs::read_to_string(path).unwrap();
    let refused = nix::errno::Errno::ECONNREFUSED as i32;
    json_parse(&recorded.replace("-61", &format!("-{refused}"))).unwrap()
}

async fn send(client: &host::NativeHttp, origin: &str, request: &JsValue) -> HttpResponse {
    let method = text(request, "method").unwrap();
    let request = HttpRequest {
        method: ["GET", "POST", "DELETE"].into_iter().find(|known| *known == method).unwrap(),
        url: format!("{origin}{}", text(request, "path").unwrap()),
        headers: request
            .get("headers")
            .and_then(JsValue::as_object)
            .unwrap()
            .iter()
            .map(|(name, value)| (name.to_owned(), value.as_str().unwrap().to_owned()))
            .collect(),
        body: text(request, "body").map(|body| body.to_owned().into()),
        signal: None,
        follow_redirects: true,
    };
    component::HttpClient::send(client, request).await.unwrap()
}

fn recorded(response: HttpResponse) -> JsValue {
    let headers = response.headers.into_iter().filter(|(name, _)| name != "date");
    JsObject::new()
        .with("status", response.status)
        .with("statusText", response.status_text)
        .with("headers", headers.map(|(name, value)| vec![name, value]).collect::<Vec<_>>())
        .with("body", String::from_utf8_lossy(&response.body))
        .into()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_application_answers_and_reports_like_the_original() {
    let scenario = scenario();
    let collector = CaptureServer::start(None).await;
    let env = environment(&scenario, &collector.origin);
    let recorder = Arc::new(Recorder::default());
    let telemetry = Telemetry::start_with_output(&env, recorder.clone()).unwrap();
    let console = NestLogger::new(&env, recorder.clone());
    let ctx = Ctx { env: Arc::new(env), ..host::ctx(telemetry.logger(), telemetry.metrics()) };

    let postgres = database();
    let db = Db::new(postgres.clone());
    for statement in array(&scenario, "schema") {
        db.query(statement.as_str().unwrap(), &[]).await.unwrap();
    }
    let role = Role { ctx: ctx.clone(), env: telemetry.env().clone(), console };
    let app = App::new(routes(Items { ctx, db }), role).prefix("/api");
    let server = app.serve(tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap()).unwrap();
    let origin = format!("http://{}", server.local_addr());

    let client = host::NativeHttp::new();
    let expected = scenario.get("expected").unwrap();
    for (request, expected) in array(&scenario, "requests").iter().zip(array(expected, "responses")) {
        let response = send(&client, &origin, request).await;
        assert_eq!(&recorded(response), expected, "{request:?}");
    }
    server.stop().await;
    postgres.close().await;
    telemetry.shutdown().await;
    assert_telemetry("app", &recorder, &collector.finish(), expected, Style { timing: false, summary: false });
}
