use component::Model;
use http_server::schema::{Zod, int, string, uuid};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordLinkRequestResponseDto {
    pub discord_username: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordLinkRequestCreateDto {
    #[zod(.max(64))]
    pub discord_user_id: String,
    #[zod(.max(120))]
    pub discord_username: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordLinkUsernameUpdateDto {
    #[zod(.max(120))]
    pub discord_username: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordLinkRequestCreatedDto {
    pub code: String,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordLinkDto {
    pub user_id: String,
    pub discord_user_id: String,
    pub discord_username: String,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteBatchCreateDto {
    #[zod(.max(64))]
    pub guild_id: String,
    #[zod(.max(64))]
    pub channel_id: String,
    #[zod(int().min(1).max(500))]
    pub max_claims: f64,
    #[zod(.max(64))]
    pub created_by_discord_user_id: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteBatchMessageDto {
    #[zod(.max(64))]
    pub message_id: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteBatchDto {
    pub id: String,
    pub max_claims: f64,
    pub claimed: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteBatchStatusDto {
    pub id: String,
    pub guild_id: String,
    pub channel_id: String,
    pub message_id: Option<String>,
    pub max_claims: f64,
    pub remaining: f64,
    pub cancelled_at: Option<JsDate>,
    pub created_by_discord_user_id: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteBatchListDto {
    pub items: Vec<DiscordInviteBatchStatusDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteCreateDto {
    #[zod(.max(64))]
    pub discord_user_id: String,
    #[zod(.max(120))]
    pub discord_username: String,
    #[model(optional)]
    #[zod(uuid().optional())]
    pub batch_id: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteCreatedDto {
    pub code: String,
    pub expires_at: JsDate,
    pub remaining: Option<f64>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteResponseDto {
    pub discord_username: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordTicketCreateDto {
    #[zod(.max(64))]
    pub thread_id: String,
    #[model(optional)]
    #[zod(string().max(64).optional())]
    pub staff_thread_id: Option<String>,
    #[zod(.max(64))]
    pub freshdesk_ticket_id: String,
    #[zod(.max(64))]
    pub discord_user_id: String,
    #[model(optional)]
    #[zod(uuid().optional())]
    pub user_id: Option<String>,
    #[model(optional)]
    #[zod(string().max(64).optional())]
    pub last_mirrored_message_id: Option<String>,
    #[model(optional)]
    #[zod(string().max(64).optional())]
    pub last_staff_mirrored_message_id: Option<String>,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct DiscordTicketUpdateDto {
    #[model(optional)]
    pub email_subscribed: Option<bool>,
    #[model(optional)]
    #[zod(string().max(64).optional())]
    pub last_mirrored_message_id: Option<String>,
    #[model(optional)]
    #[zod(string().max(64).optional())]
    pub last_staff_mirrored_message_id: Option<String>,
    #[model(optional)]
    #[zod(string().max(64).optional())]
    pub last_freshdesk_conversation_id: Option<String>,
    #[model(optional)]
    pub closed: Option<bool>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordTicketDto {
    pub id: String,
    pub thread_id: String,
    pub staff_thread_id: Option<String>,
    pub freshdesk_ticket_id: String,
    pub discord_user_id: String,
    pub user_id: Option<String>,
    pub email_subscribed: bool,
    pub last_mirrored_message_id: Option<String>,
    pub last_staff_mirrored_message_id: Option<String>,
    pub last_freshdesk_conversation_id: Option<String>,
    pub closed_at: Option<JsDate>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordTicketListDto {
    pub items: Vec<DiscordTicketDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordSupportModeEnableDto {
    #[zod(.max(64))]
    pub discord_user_id: String,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
#[model(rename_all = "kebab-case")]
pub enum DiscordSupportModeStatus {
    Enabled,
    AlreadyEnabled,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordSupportModeDto {
    pub status: DiscordSupportModeStatus,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct DiscordSupportModeTicket {
    pub thread_id: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordSupportModeTicketListDto {
    pub items: Vec<DiscordSupportModeTicket>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct DiscordTester {
    pub discord_user_id: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordPendingTestersDto {
    #[zod(.describe("Linked testers who still need the role"))]
    pub grants: Vec<DiscordTester>,
    #[zod(.describe("Testers the bot gave the role to but has not welcomed yet"))]
    pub welcomes: Vec<DiscordTester>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordTesterGrantDto {
    #[zod(.describe("False when the member already had the role"))]
    pub needs_welcome: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordUserSummaryDto {
    pub id: String,
    pub name: String,
    pub email: String,
    pub created_at: JsDate,
    pub connection_count: f64,
    pub repository_count: f64,
    pub last_seen_at: Option<JsDate>,
}
