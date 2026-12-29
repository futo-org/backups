use component::{Ctx, Error, FromJs, HttpRequest, HttpResponse, Model, Result, component};
use http_server::schema::{Schema, array, enumeration, number, object, string};
use js_compat::uri::encode_uri_component;
use js_compat::{JsObject, stringify};

use crate::env::AdminEnv;
use crate::utils::js::{Answer, fetch, from_zod_error, is_success, join_url, response_json, response_text};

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

fn parse<T: FromJs>(schema: &Schema, response: &HttpResponse) -> Result<T> {
    T::from_js(schema.parse(response_json(response)?).map_err(|error| from_zod_error(&error))?)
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
        parse::<Started>(&started_schema(), &response.read().await?).map(|started| started.id)
    }

    #[js(null)]
    pub async fn get_investigation(&self, id: &str) -> Result<Option<ColumboJob>> {
        let path = format!("{INVESTIGATIONS}/{}", encode_uri_component(id));
        let response = self.request("GET", &path, None, &[NOT_FOUND]).await?;
        if response.head.status == NOT_FOUND {
            return Ok(None);
        }
        parse(&job_schema(), &response.read().await?).map(Some)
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
