use backups_shared::features::TESTING_GROUP_STAGES;
use component::{Maybe, Model};
use http_server::schema::{Schema, Zod, array, enumeration, int, single_line_text, string, uuid};
use js_compat::JsDate;

fn name() -> Schema {
    single_line_text().min(1).max(100)
}

fn description() -> Schema {
    single_line_text().max(500).nullable().optional()
}

fn stage() -> Schema {
    enumeration(TESTING_GROUP_STAGES).nullable()
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupDto {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    #[zod(stage().describe("Grants every flag at this stage or a riper one"))]
    pub stage: Option<String>,
    #[zod(.describe("Flags granted on top of the stage"))]
    pub flags: Vec<String>,
    #[zod(.describe("Registered flags the group turns on right now"))]
    pub granted_flags: Vec<String>,
    #[zod(.describe("Members with a linked Discord account get the tester role"))]
    pub discord_tester_role: bool,
    pub member_count: f64,
    pub created_at: JsDate,
    pub updated_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupMemberDto {
    pub user_id: String,
    pub email: String,
    pub name: String,
    #[zod(.describe("Admin sub, or invite-link when the user joined through a link"))]
    pub added_by: String,
    pub invite_link_id: Option<String>,
    pub invite_link_label: Option<String>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupInviteLinkDto {
    pub id: String,
    pub label: Option<String>,
    pub invite_url: String,
    pub max_uses: Option<f64>,
    pub uses: f64,
    pub expires_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub created_by: String,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupListResponseDto {
    pub items: Vec<TestingGroupDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupResponseDto {
    pub group: TestingGroupDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupGetResponseDto {
    pub group: TestingGroupDto,
    pub members: Vec<TestingGroupMemberDto>,
    pub invite_links: Vec<TestingGroupInviteLinkDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupCreateRequestDto {
    #[zod(name())]
    pub name: String,
    #[zod(description())]
    pub description: Maybe<String>,
    #[zod(stage().optional())]
    pub stage: Maybe<String>,
    #[model(optional)]
    #[zod(array(string()).max(100).optional())]
    pub flags: Option<Vec<String>>,
    #[model(optional)]
    pub discord_tester_role: Option<bool>,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct TestingGroupUpdateRequestDto {
    #[model(optional)]
    #[zod(name().optional())]
    pub name: Option<String>,
    #[zod(description())]
    pub description: Maybe<String>,
    #[zod(stage().optional())]
    pub stage: Maybe<String>,
    #[model(optional)]
    #[zod(array(string()).max(100).optional())]
    pub flags: Option<Vec<String>>,
    #[model(optional)]
    pub discord_tester_role: Option<bool>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupMembersAddRequestDto {
    #[zod(array(uuid()).min(1).max(500))]
    pub user_ids: Vec<String>,
    #[zod(.describe("Email each newly added member"))]
    pub notify: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupMembersAddResponseDto {
    #[zod(.describe("User ids that were not members yet"))]
    pub added: Vec<String>,
    #[zod(.describe("Newly added members the email reached"))]
    pub notified: f64,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct TestingGroupInviteLinkCreateRequestDto {
    #[model(optional)]
    #[zod(single_line_text().max(100).optional().describe("Internal note, e.g. where the link was shared"))]
    pub label: Option<String>,
    #[model(optional)]
    #[zod(int().min(1).max(2_147_483_647).optional().describe("Unlimited when omitted"))]
    pub max_uses: Option<f64>,
    #[model(optional)]
    #[zod(.describe("Never expires when omitted"))]
    pub expires_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupInviteLinkResponseDto {
    pub invite_link: TestingGroupInviteLinkDto,
}
