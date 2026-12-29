use component::Model;
use http_server::schema::Zod;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupInvitePreviewDto {
    pub name: String,
    pub description: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupJoinRequestDto {
    #[zod(.min(1).max(128))]
    pub token: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TestingGroupJoinResponseDto {
    #[zod(.describe("The link was not used up because the user was already in the group"))]
    pub already_member: bool,
}
