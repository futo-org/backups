use component::{Ctx, Error, HttpRequest, Model, Result, component};
use http_server::schema::{Schema, array, enumeration, number, object, string};
use js_compat::uri::encode_uri_component;
use js_compat::{JsObject, stringify};

use crate::env::AdminEnv;
use crate::utils::js::{Answer, fetch, is_success, join_url, parse_with, response_json, response_text};

const INVESTIGATIONS: &str = "/internal/investigations/adhoc";
const NOT_FOUND: u16 = 404;

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum ColumboJobStatus {
    Running,
    Done,
    Failed,
}

#[derive(Clone, Debug, Model)]
pub struct ColumboJob {
    pub id: String,
    pub status: ColumboJobStatus,
    #[model(optional)]
    pub note: Option<String>,
    #[model(optional)]
    pub queries: Option<Vec<String>>,
    #[model(optional)]
    pub error: Option<String>,
    #[model(optional)]
    pub tool_calls: Option<f64>,
    #[model(optional)]
    pub prompt_tokens: Option<f64>,
    #[model(optional)]
    pub completion_tokens: Option<f64>,
}

#[derive(Model)]
struct Started {
    id: String,
}

fn started_schema() -> Schema {
    object([("id", string())])
}

fn job_schema() -> Schema {
    object([
        ("id", string()),
        ("status", enumeration(["running", "done", "failed"])),
        ("note", string().optional()),
        ("queries", array(string()).optional()),
        ("error", string().optional()),
        ("toolCalls", number().optional()),
        ("promptTokens", number().optional()),
        ("completionTokens", number().optional()),
    ])
}

#[component]
pub struct ColumboRepository {
    ctx: Ctx,
}

#[component]
impl ColumboRepository {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx }
    }

    #[js(get)]
    pub fn enabled(&self) -> bool {
        !AdminEnv::new(&self.ctx).columbo_url().is_empty()
    }

    pub async fn start_investigation(&self, user_id: &str, prompt: &str) -> Result<String> {
        let body = JsObject::new().with("userId", user_id).with("prompt", prompt);
        let response = self.request("POST", INVESTIGATIONS, Some(body), &[]).await?;
        parse_with(&started_schema(), response_json(&response.read().await?)?).map(|Started { id }| id)
    }

    #[js(null)]
    pub async fn get_investigation(&self, id: &str) -> Result<Option<ColumboJob>> {
        let path = format!("{INVESTIGATIONS}/{}", encode_uri_component(id));
        let response = self.request("GET", &path, None, &[NOT_FOUND]).await?;
        if response.head.status == NOT_FOUND {
            return Ok(None);
        }
        parse_with(&job_schema(), response_json(&response.read().await?)?).map(Some)
    }

    async fn request(
        &self,
        method: &'static str,
        path: &str,
        body: Option<JsObject>,
        allowed_statuses: &[u16],
    ) -> Result<Answer> {
        let env = AdminEnv::new(&self.ctx);
        let request = HttpRequest {
            method,
            url: join_url(&env.columbo_url(), path)?.href().to_owned(),
            headers: vec![
                ("Content-Type".to_owned(), "application/json".to_owned()),
                ("X-Internal-Secret".to_owned(), env.internal_secret()),
            ],
            body: body.and_then(|body| stringify(&body.into())).map(Into::into),
            signal: None,
            follow_redirects: true,
        };
        let answer = fetch(&self.ctx, request).await?;
        if is_success(&answer.head) || allowed_statuses.contains(&answer.head.status) {
            return Ok(answer);
        }
        let response = answer.read().await?;
        let (status, reason, text) = (response.status, &response.status_text, response_text(&response));
        Err(Error::plain(format!("columbo {method} {path} failed: {status} {reason} — {text}")))
    }
}
