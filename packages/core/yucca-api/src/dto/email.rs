use backups_shared::connections::CONNECTION_TYPES;
use component::Model;
use http_server::schema::{Schema, Zod, array, email, enumeration, int, object, single_line_text, string, uuid};
use js_compat::{JsDate, JsObject, JsValue};

use crate::dto::pagination::{cursor_schema, limit_schema};

const MAX_MARKDOWN: i32 = 100_000;

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[zod(id = "EmailCategory", .describe(
    "transactional: account and service notices, sent to everyone selected. marketing: news and announcements, \
     skips unsubscribed addresses and carries an unsubscribe link and List-Unsubscribe headers"
))]
pub enum EmailCategory {
    Transactional,
    Marketing,
}

fn transactional_by_default() -> Schema {
    EmailCategory::schema().default(EmailCategory::Transactional.as_str())
}

fn subject() -> Schema {
    single_line_text().min(1).max(200)
}

fn preview() -> Schema {
    single_line_text().max(200).optional().describe("Inbox preview line; defaults to the subject")
}

fn is_not_blank(text: &JsValue) -> bool {
    !js_compat::trim(text.as_str().unwrap_or_default()).is_empty()
}

fn expected_recipient_count() -> Schema {
    int()
        .min(1)
        .describe("Recipient count the sender confirmed; the send is refused if the audience resolved differently")
}

fn scheduled_at() -> Schema {
    JsDate::schema().optional().describe("Send at this time instead of now; recipients are fixed when scheduling")
}

fn empty() -> JsValue {
    JsValue::Array(Vec::new().into())
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
#[zod(id = "EmailAudienceDto")]
pub struct EmailAudience {
    #[zod(.default(false).describe("Every account"))]
    pub all_users: bool,
    #[zod(.default(false).describe(
        "Include disabled accounts in the user segments (explicit userIds are always included)"
    ))]
    pub include_disabled: bool,
    #[zod(array(uuid()).max(10_000).default(empty()))]
    pub user_ids: Vec<String>,
    #[zod(array(email()).max(10_000).default(empty()).describe("Arbitrary addresses, with or without an account"))]
    pub emails: Vec<String>,
    #[zod(.max(50).default(empty()).describe("Users whose resolved flag is on"))]
    pub feature_flags: Vec<String>,
    #[zod(array(enumeration(CONNECTION_TYPES)).max(10).default(empty()).describe("Users with a connection of type"))]
    pub connection_types: Vec<String>,
    #[zod(.default(false).describe("Allowlist entries with an email that have not signed up"))]
    pub allowlist_pending: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "EmailRecipientDto")]
pub struct EmailRecipient {
    pub email: String,
    pub name: String,
    pub user_id: Option<String>,
    #[zod(.describe("Unused allowlist invite code for this address, if any"))]
    pub invite_code: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailAudienceRequestDto {
    pub audience: EmailAudience,
    #[zod(transactional_by_default())]
    pub category: EmailCategory,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailAudienceResponseDto {
    #[zod(.describe("Recipients after suppressions"))]
    pub count: f64,
    #[zod(.describe("Addresses left out because they unsubscribed, complained or bounced"))]
    pub suppressed_count: f64,
    #[zod(.describe(
        "Recipients with no unused allowlist invite; {{inviteCode}}/{{inviteUrl}} would be empty for them"
    ))]
    pub without_invite_count: f64,
    #[zod(.describe("First recipients, sorted by email"))]
    pub sample: Vec<EmailRecipient>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct EmailPreviewRecipient {
    pub email: String,
    pub name: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailPreviewRequestDto {
    #[zod(subject())]
    pub subject: String,
    #[zod(.max(MAX_MARKDOWN))]
    pub markdown: String,
    #[model(optional)]
    #[zod(preview())]
    pub preview: Option<String>,
    #[zod(transactional_by_default())]
    pub category: EmailCategory,
    #[model(optional)]
    pub recipient: Option<EmailPreviewRecipient>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailPreviewResponseDto {
    pub subject: String,
    pub html: String,
    pub text: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailTestRequestDto {
    #[zod(subject())]
    pub subject: String,
    #[zod(.max(MAX_MARKDOWN))]
    pub markdown: String,
    #[model(optional)]
    #[zod(preview())]
    pub preview: Option<String>,
    #[zod(transactional_by_default())]
    pub category: EmailCategory,
    #[zod(email())]
    pub to: String,
    #[model(optional)]
    #[zod(single_line_text().max(200).optional())]
    pub name: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailCampaignCreateRequestDto {
    #[zod(subject())]
    pub subject: String,
    #[zod(.max(MAX_MARKDOWN).refine(is_not_blank).error("The message is empty"))]
    pub markdown: String,
    #[model(optional)]
    #[zod(preview())]
    pub preview: Option<String>,
    pub category: EmailCategory,
    pub audience: EmailAudience,
    #[zod(expected_recipient_count())]
    pub expected_recipient_count: f64,
    #[model(optional)]
    #[zod(scheduled_at())]
    pub scheduled_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailDraftRequestDto {
    #[zod(single_line_text().max(200).default(""))]
    pub subject: String,
    #[zod(.max(MAX_MARKDOWN).default(""))]
    pub markdown: String,
    #[model(optional)]
    #[zod(single_line_text().max(200).optional())]
    pub preview: Option<String>,
    #[zod(.default(JsValue::Null))]
    pub category: Option<EmailCategory>,
    pub audience: EmailAudience,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailCampaignSendRequestDto {
    #[zod(expected_recipient_count())]
    pub expected_recipient_count: f64,
    #[model(optional)]
    #[zod(scheduled_at())]
    pub scheduled_at: Option<JsDate>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
pub enum EmailCampaignStatus {
    Draft,
    Scheduled,
    Sending,
    Interrupted,
    Sent,
    Partial,
}

fn stored_audience() -> Schema {
    object(EmailAudience::schema().extend([("connectionTypes", array(string()))]).shape())
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailCampaignDto {
    pub id: String,
    pub category: Option<EmailCategory>,
    pub subject: String,
    pub markdown: String,
    pub preview: Option<String>,
    #[zod(stored_audience())]
    pub audience: JsObject,
    pub created_by: String,
    pub recipient_count: f64,
    pub pending_count: f64,
    pub sent_count: f64,
    pub failed_count: f64,
    pub suppressed_count: f64,
    #[zod(.describe("interrupted: the process stopped mid-send; retry resumes the pending recipients"))]
    pub status: EmailCampaignStatus,
    pub created_at: JsDate,
    pub updated_at: JsDate,
    pub scheduled_at: Option<JsDate>,
    pub started_at: Option<JsDate>,
    pub completed_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailCampaignResponseDto {
    pub campaign: EmailCampaignDto,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
pub enum EmailCampaignStage {
    Draft,
    Scheduled,
    Dispatched,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct EmailCampaignListQueryDto {
    #[model(optional)]
    #[zod(cursor_schema())]
    pub cursor: Option<String>,
    #[model(optional)]
    #[zod(limit_schema())]
    pub limit: Option<String>,
    #[model(optional)]
    pub stage: Option<EmailCampaignStage>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailCampaignListResponseDto {
    pub items: Vec<EmailCampaignDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
pub enum EmailRecipientStatus {
    Pending,
    Sent,
    Failed,
    Suppressed,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "EmailCampaignRecipientDto")]
pub struct EmailCampaignRecipient {
    pub id: String,
    pub email: String,
    pub name: String,
    pub user_id: Option<String>,
    pub status: EmailRecipientStatus,
    pub error: Option<String>,
    pub sent_at: Option<JsDate>,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct EmailCampaignRecipientListQueryDto {
    #[model(optional)]
    #[zod(cursor_schema())]
    pub cursor: Option<String>,
    #[model(optional)]
    #[zod(limit_schema())]
    pub limit: Option<String>,
    #[model(optional)]
    pub status: Option<EmailRecipientStatus>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailCampaignRecipientListResponseDto {
    pub items: Vec<EmailCampaignRecipient>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
pub enum EmailSuppressionReason {
    Unsubscribed,
    Complained,
    Bounced,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "EmailSuppressionDto")]
pub struct EmailSuppression {
    pub id: String,
    pub email: String,
    pub reason: EmailSuppressionReason,
    pub source: String,
    pub detail: Option<String>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct EmailSuppressionListQueryDto {
    #[model(optional)]
    #[zod(cursor_schema())]
    pub cursor: Option<String>,
    #[model(optional)]
    #[zod(limit_schema())]
    pub limit: Option<String>,
    #[model(optional)]
    #[zod(single_line_text().max(200).optional())]
    pub q: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailSuppressionListResponseDto {
    pub items: Vec<EmailSuppression>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailSuppressionCreateRequestDto {
    #[zod(email())]
    pub email: String,
    #[zod(.default(EmailSuppressionReason::Unsubscribed.as_str()))]
    pub reason: EmailSuppressionReason,
    #[model(optional)]
    #[zod(single_line_text().max(500).optional())]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailSuppressionResponseDto {
    pub suppression: EmailSuppression,
}
