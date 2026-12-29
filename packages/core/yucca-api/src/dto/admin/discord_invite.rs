use component::Model;
use http_server::schema::{Zod, enumeration, string};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteClaimDto {
    pub id: String,
    #[zod(string())]
    pub discord_user_id: Option<String>,
    pub discord_username: Option<String>,
    pub batch_id: Option<String>,
    pub invite_used: bool,
    pub invite_used_at: Option<JsDate>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteClaimListResponseDto {
    pub items: Vec<DiscordInviteClaimDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteBatchDto {
    pub id: String,
    pub guild_id: String,
    pub channel_id: String,
    pub message_id: Option<String>,
    pub max_claims: f64,
    pub claimed: f64,
    pub used: f64,
    pub created_by_discord_user_id: String,
    pub cancelled_at: Option<JsDate>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteBatchListResponseDto {
    pub items: Vec<DiscordInviteBatchDto>,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct DiscordInviteBatchCancelQueryDto {
    #[model(optional)]
    #[zod(enumeration(["true", "false"]).optional().describe("Also delete the batch’s unredeemed claims"))]
    pub revoke_unused: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DiscordInviteBatchCancelResponseDto {
    pub batch: DiscordInviteBatchDto,
    #[zod(.describe("Unredeemed claims deleted by --revoke-unused"))]
    pub revoked_claims: f64,
}
