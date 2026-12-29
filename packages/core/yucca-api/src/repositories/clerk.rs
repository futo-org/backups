use std::time::Duration;

use async_trait::async_trait;
use component::{Ctx, Error, FromJs, HttpRequest, Model, OpenResponse, Result, ToJs, component};
use http_server::schema::{Schema, array, object, string};
use js_compat::uri::encode_uri_component;
use js_compat::{JsValue, json_parse, stringify, to_number};

use crate::utils::clerk_import::{ClerkPasswordInput, ClerkUserInput, ClerkUserRef, ClerkUserStore, CreatedClerkUser};
use crate::utils::js::{from_js_error, from_zod_error};

const DEFAULT_BASE_URL: &str = "https://api.clerk.com/v1";
const PAGE_SIZE: usize = 500;
const MAX_ATTEMPTS: u32 = 5;
const NOT_FOUND: u16 = 404;
const RATE_LIMITED: u16 = 429;

/// api.clerk.com sits behind Cloudflare, which rejects some default client user agents (error 1010).
const USER_AGENT: &str = "futo-backups";

#[derive(Clone, Debug, Model, PartialEq)]
#[model(rename_all = "snake_case")]
pub struct ClerkUser {
    pub id: String,
    pub external_id: Option<String>,
}

#[component]
pub struct ClerkRepository {
    ctx: Ctx,
    secret_key: Option<String>,
    base_url: String,
}

#[component]
impl ClerkRepository {
    pub fn new(ctx: Ctx, secret_key: Option<String>, base_url: Option<String>) -> Self {
        Self { ctx, secret_key, base_url: base_url.unwrap_or_else(|| DEFAULT_BASE_URL.to_owned()) }
    }

    pub fn is_configured(&self) -> bool {
        self.secret_key.as_ref().is_some_and(|key| !key.is_empty())
    }

    pub async fn list_users(&self) -> Result<Vec<ClerkUserRef>> {
        let mut users = Vec::new();
        for offset in (0..).step_by(PAGE_SIZE) {
            let path = format!("/users?limit={PAGE_SIZE}&offset={offset}");
            let page: Vec<ClerkUser> = parse_with(&array(user_schema()), self.request("GET", &path, None).await?)?;
            let is_last = page.len() < PAGE_SIZE;
            users.extend(page.into_iter().map(|ClerkUser { id, external_id }| ClerkUserRef { id, external_id }));
            if is_last {
                break;
            }
        }
        Ok(users)
    }

    pub async fn create_user(&self, input: ClerkUserInput) -> Result<ClerkUser> {
        parse_with(&user_schema(), self.request("POST", "/users", Some(input.into_js())).await?)
    }

    pub async fn update_password(&self, clerk_id: &str, input: ClerkPasswordInput) -> Result<()> {
        let updated = self.request("PATCH", &user_path(clerk_id), Some(input.into_js())).await?;
        parse_with::<ClerkUser>(&user_schema(), updated).map(drop)
    }

    pub async fn delete_user(&self, clerk_id: &str) -> Result<()> {
        let path = user_path(clerk_id);
        let response = self.send("DELETE", &path, None).await?;
        if response.status == NOT_FOUND {
            return Ok(());
        }
        parse(response, "DELETE", &path).await.map(drop)
    }

    async fn request(&self, method: &'static str, path: &str, body: Option<JsValue>) -> Result<JsValue> {
        parse(self.send(method, path, body).await?, method, path).await
    }

    async fn send(&self, method: &'static str, path: &str, body: Option<JsValue>) -> Result<OpenResponse> {
        let secret_key = self.secret_key.as_deref().unwrap_or("undefined");
        let request = HttpRequest {
            method,
            url: format!("{}{path}", self.base_url),
            headers: vec![
                ("Authorization".to_owned(), format!("Bearer {secret_key}")),
                ("Content-Type".to_owned(), "application/json".to_owned()),
                ("User-Agent".to_owned(), USER_AGENT.to_owned()),
            ],
            body: body.as_ref().and_then(stringify).map(Into::into),
            signal: None,
            follow_redirects: true,
        };
        let mut attempt = 1;
        loop {
            let response = self.ctx.http.open(request.clone()).await?;
            if response.status != RATE_LIMITED || attempt >= MAX_ATTEMPTS {
                return Ok(response);
            }
            let delay = retry_delay(&response.headers, attempt);
            drop(response);
            self.ctx.clock.sleep(delay).await;
            attempt += 1;
        }
    }
}

#[async_trait]
impl ClerkUserStore for ClerkRepository {
    async fn create_user(&self, input: ClerkUserInput) -> Result<CreatedClerkUser> {
        self.create_user(input).await.map(|user| CreatedClerkUser { id: user.id })
    }

    async fn update_password(&self, clerk_id: &str, input: ClerkPasswordInput) -> Result<()> {
        self.update_password(clerk_id, input).await
    }
}

fn user_schema() -> Schema {
    object([("id", string()), ("external_id", string().nullable())])
}

fn user_path(clerk_id: &str) -> String {
    format!("/users/{}", encode_uri_component(clerk_id))
}

fn parse_with<T: FromJs>(schema: &Schema, body: JsValue) -> Result<T> {
    T::from_js(schema.parse(body).map_err(|error| from_zod_error(&error))?)
}

fn retry_delay(headers: &[(String, String)], attempt: u32) -> Duration {
    let requested = headers.iter().find(|(name, _)| name == "retry-after").map_or(0.0, |(_, value)| to_number(value));
    let seconds = if requested == 0.0 || requested.is_nan() { f64::from(attempt) } else { requested };
    Duration::from_millis((seconds * 1000.0) as u64)
}

async fn parse(response: OpenResponse, method: &str, path: &str) -> Result<JsValue> {
    let response = response.read().await?;
    let body = response.body.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&response.body);
    let text = String::from_utf8_lossy(body);
    if !(200..300).contains(&response.status) {
        let path = path.split('?').next().unwrap_or_default();
        return Err(Error::plain(format!("Clerk {method} {path} failed with {}: {text}", response.status)));
    }
    json_parse(&text).map_err(from_js_error)
}
