use backups_shared::logger::LoggerRepository;
use component::{Error, Result, component};

use crate::dto::api::auth::AuthDto;
use crate::dto::api::testing_group::{TestingGroupInvitePreviewDto, TestingGroupJoinResponseDto};
use crate::repositories::testing_group::{TestingGroupJoinResult, TestingGroupRepository};

fn invite_not_found() -> Error {
    Error::not_found("This testing group invite is invalid, expired or used up")
        .with_class("TestingGroupInviteNotFoundException")
}

#[component]
pub struct TestingGroupService {
    testing_groups: TestingGroupRepository,
    logger: LoggerRepository,
}

#[component]
impl TestingGroupService {
    pub fn new(testing_groups: TestingGroupRepository, logger: LoggerRepository) -> Self {
        Self { testing_groups, logger }
    }

    pub async fn preview(&self, token: &str) -> Result<TestingGroupInvitePreviewDto> {
        let group = if token.is_empty() { None } else { self.testing_groups.get_usable_link(token).await? };
        let group = group.ok_or_else(invite_not_found)?;
        Ok(TestingGroupInvitePreviewDto { name: group.name, description: group.description })
    }

    pub async fn join(&self, auth: &AuthDto, token: &str) -> Result<TestingGroupJoinResponseDto> {
        let result = self.testing_groups.join(token, &auth.id).await?;
        match result {
            TestingGroupJoinResult::Invalid => return Err(invite_not_found()),
            TestingGroupJoinResult::Joined => {
                self.logger.info(&format!("User {} joined a testing group through an invite link", auth.id));
            }
            TestingGroupJoinResult::AlreadyMember => {}
        }
        Ok(TestingGroupJoinResponseDto { already_member: result == TestingGroupJoinResult::AlreadyMember })
    }
}
