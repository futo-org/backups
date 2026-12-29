use component::Model;
use http_server::schema::Zod;
use js_compat::JsDate;

use crate::dto::admin::billing::staff_reason;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "FamilyMemberAdminDto")]
pub struct FamilyMemberAdmin {
    pub user_id: String,
    pub name: String,
    pub email: String,
    pub joined_at: JsDate,
    pub is_owner: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "FamilyInviteAdminDto")]
pub struct FamilyInviteAdmin {
    pub id: String,
    pub email: String,
    pub created_at: JsDate,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FamilyAdminDto {
    #[zod(.describe("Billing account id"))]
    pub id: String,
    pub owner_id: String,
    pub members: Vec<FamilyMemberAdmin>,
    pub invites: Vec<FamilyInviteAdmin>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserFamilyResponseDto {
    #[zod(.describe("Null when the user has no billing account membership"))]
    pub family: Option<FamilyAdminDto>,
    pub rejoin_available_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserFamilyLiftWaitRequestDto {
    #[zod(staff_reason())]
    pub reason: String,
}
