use component::Model;
use http_server::schema::{Zod, int, iso_datetime_offset, string, url, uuid};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SupportLogSessionCreateRequestDto {
    #[zod(.min(1).max(64))]
    pub job_id: String,
    #[zod(.min(1).max(64))]
    pub job_name: String,
    #[zod(.describe("Whether the streamed lines carry file paths or redacted placeholders"))]
    pub includes_paths: bool,
    #[model(optional)]
    #[zod(string().max(64).optional())]
    pub client_version: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct SupportLogSessionTokenDto {
    #[zod(uuid())]
    pub id: String,
    #[zod(.describe("Bearer token for the support-logs streamer, bound to this session"))]
    pub token: String,
    #[zod(url().describe("Where to POST the session’s log batches"))]
    pub url: String,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct SupportLogSessionStatsRequestDto {
    #[zod(uuid())]
    pub report_id: String,
    #[zod(int().min(0))]
    pub lines: f64,
    #[zod(int().min(0))]
    pub bytes: f64,
    #[zod(int().min(0))]
    pub batches: f64,
    #[zod(int().min(0))]
    pub dropped_lines: f64,
    #[model(optional)]
    #[zod(iso_datetime_offset().optional())]
    pub last_batch_at: Option<String>,
    #[zod(.default(false))]
    pub finished: bool,
}
