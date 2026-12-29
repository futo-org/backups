use component::Model;
use http_server::schema::{Zod, email};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FamilyMemberDto {
    pub user_id: String,
    pub name: String,
    pub email: String,
    pub joined_at: JsDate,
    pub is_owner: bool,
    #[zod(.describe(
        "Billed bytes across the member’s connections; only the owner and the member themselves see it."
    ))]
    pub billable_bytes: Option<f64>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FamilyInviteDto {
    pub id: String,
    pub email: String,
    pub created_at: JsDate,
    pub expires_at: JsDate,
    pub email_sent: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct FamilyResponseDto {
    pub id: String,
    pub is_owner: bool,
    #[zod(.describe("The caller owns this family and has the families feature."))]
    pub can_invite: bool,
    pub members: Vec<FamilyMemberDto>,
    #[zod(.describe("Pending invites; empty unless the caller is the owner."))]
    pub invites: Vec<FamilyInviteDto>,
    #[zod(.describe("Billed bytes across every member; owner only."))]
    pub total_billable_bytes: Option<f64>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FamilyInviteCreateRequestDto {
    #[zod(email().max(320))]
    pub email: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct FamilyInviteCreateResponseDto {
    pub invite: FamilyInviteDto,
    #[zod(.describe("Single-use link to share; also emailed when email delivery is configured."))]
    pub invite_url: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct FamilyInvitePreviewDto {
    pub owner_name: String,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FamilyJoinRequestDto {
    #[zod(.min(1).max(128))]
    pub token: String,
}
