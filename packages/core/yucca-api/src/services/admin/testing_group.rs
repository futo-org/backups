use backups_shared::email::{EmailMessage, EmailRepository, EmailSendOptions};
use backups_shared::features::{FEATURE_FLAGS, TestingGroupScope, feature_flag_by_key, testing_group_grants};
use component::{Ctx, Error, Maybe, Model, Result, component};
use emails::{RenderedEmail, TestingGroupAddedEmailProps, render_testing_group_added_email};
use futures::try_join;
use indexmap::IndexSet;
use js_compat::utf16::to_lower_case;
use js_compat::{JsObject, JsValue, to_number, trim};
use telemetry::{LoggerRepository, WideContextRepository};

use crate::dto::admin::testing_group::{
    TestingGroupCreateRequestDto, TestingGroupDto, TestingGroupInviteLinkCreateRequestDto, TestingGroupInviteLinkDto,
    TestingGroupInviteLinkResponseDto, TestingGroupListResponseDto, TestingGroupMembersAddRequestDto,
    TestingGroupMembersAddResponseDto, TestingGroupResponseDto, TestingGroupUpdateRequestDto,
};
use crate::dto::auth::AuthDto;
use crate::env::Env;
use crate::repositories::email_suppression::EmailSuppressionRepository;
use crate::repositories::testing_group::{
    NewTestingGroup, NewTestingGroupInviteLink, TestingGroupMemberSummary, TestingGroupRepository, TestingGroupUpdate,
    TestingGroupWithMemberCount,
};
use crate::schema::tables::email_suppression::EmailSuppressionReason;
use crate::schema::tables::testing_group::TestingGroup;
use crate::schema::tables::testing_group_invite_link::TestingGroupInviteLink;
use crate::utils::database::is_unique_violation;
use crate::utils::invite_token::generate_invite_token;
use crate::utils::js::join_url;

#[derive(Clone, Debug, Model)]
pub struct TestingGroupDetails {
    pub group: TestingGroupDto,
    pub members: Vec<TestingGroupMemberSummary>,
    pub invite_links: Vec<TestingGroupInviteLinkDto>,
}

struct Scope {
    stage: Option<String>,
    flags: Vec<String>,
}

impl Scope {
    fn new(stage: Option<String>, flags: Vec<String>) -> Result<Self> {
        let is_unknown = |flag: &&str| feature_flag_by_key(flag).is_none();
        let unknown: Vec<&str> = flags.iter().map(String::as_str).filter(is_unknown).collect();
        if !unknown.is_empty() {
            return Err(Error::bad_request(format!("Unknown feature flags: {}", unknown.join(", "))));
        }
        if stage.is_none() && flags.is_empty() {
            return Err(Error::bad_request("A testing group needs a stage or at least one feature flag"));
        }
        Ok(Self { stage, flags: unique(flags) })
    }
}

fn unique(values: Vec<String>) -> Vec<String> {
    values.into_iter().collect::<IndexSet<_>>().into_iter().collect()
}

fn trimmed(text: Option<&str>) -> Option<String> {
    text.map(trim).filter(|text| !text.is_empty()).map(str::to_owned)
}

fn unknown_group(id: &str) -> Error {
    Error::not_found(format!("No testing group with id {id}"))
}

fn taken_name(error: Error) -> Error {
    if is_unique_violation(&error) {
        return Error::conflict("A testing group with this name already exists");
    }
    error
}

fn to_group_dto(group: TestingGroup, member_count: f64) -> TestingGroupDto {
    let scope = TestingGroupScope { stage: group.stage, flags: group.flags };
    let granted = FEATURE_FLAGS.iter().filter(|flag| testing_group_grants(&scope, flag));
    TestingGroupDto {
        id: group.id,
        name: group.name,
        description: group.description,
        granted_flags: granted.map(|flag| flag.key.to_owned()).collect(),
        stage: scope.stage,
        flags: scope.flags,
        discord_tester_role: group.discord_tester_role,
        member_count,
        created_at: group.created_at,
        updated_at: group.updated_at,
    }
}

fn to_listed_group_dto(row: TestingGroupWithMemberCount) -> TestingGroupDto {
    let member_count = to_number(&row.member_count);
    let group = TestingGroup {
        id: row.id,
        name: row.name,
        description: row.description,
        stage: row.stage,
        flags: row.flags,
        created_at: row.created_at,
        updated_at: row.updated_at,
        discord_tester_role: row.discord_tester_role,
        rest: row.rest,
    };
    to_group_dto(group, member_count)
}

#[component]
pub struct TestingGroupService {
    ctx: Ctx,
    testing_groups: TestingGroupRepository,
    suppressions: EmailSuppressionRepository,
    email: EmailRepository,
    logger: LoggerRepository,
    wide_context: WideContextRepository,
}

#[component]
impl TestingGroupService {
    pub fn new(
        ctx: Ctx,
        testing_groups: TestingGroupRepository,
        suppressions: EmailSuppressionRepository,
        email: EmailRepository,
        logger: LoggerRepository,
        wide_context: WideContextRepository,
    ) -> Self {
        Self { ctx, testing_groups, suppressions, email, logger, wide_context }
    }

    pub async fn list(&self) -> Result<TestingGroupListResponseDto> {
        let groups = self.testing_groups.list().await?;
        Ok(TestingGroupListResponseDto { items: groups.into_iter().map(to_listed_group_dto).collect() })
    }

    pub async fn get(&self, id: &str) -> Result<TestingGroupDetails> {
        let group = self.get_or_throw(id).await?;
        let (members, links) = try_join!(self.testing_groups.list_members(id), self.testing_groups.list_links(id))?;
        Ok(TestingGroupDetails {
            group: to_group_dto(group, members.len() as f64),
            members,
            invite_links: links.into_iter().map(|link| self.to_invite_link_dto(link)).collect::<Result<_>>()?,
        })
    }

    pub async fn create(&self, auth: &AuthDto, dto: TestingGroupCreateRequestDto) -> Result<TestingGroupResponseDto> {
        let Scope { stage, flags } = Scope::new(dto.stage.value(), dto.flags.unwrap_or_default())?;
        let group = NewTestingGroup {
            id: Maybe::Absent,
            name: trim(&dto.name).into(),
            description: Maybe::or_null(trimmed(dto.description.as_ref().value().map(String::as_str))),
            discord_tester_role: dto.discord_tester_role.unwrap_or_default().into(),
            stage: Maybe::or_null(stage),
            flags: flags.into(),
            created_at: Maybe::Absent,
            updated_at: Maybe::Absent,
        };
        let group = self.testing_groups.create(group).await.map_err(taken_name)?;
        self.log(format!("Testing group '{}' created by {}", group.name, auth.sub));
        Ok(TestingGroupResponseDto { group: to_group_dto(group, 0.0) })
    }

    pub async fn update(
        &self,
        auth: &AuthDto,
        id: &str,
        dto: TestingGroupUpdateRequestDto,
    ) -> Result<TestingGroupResponseDto> {
        let current = self.get_or_throw(id).await?;
        let stage = dto.stage.defined().unwrap_or(current.stage);
        let Scope { stage, flags } = Scope::new(stage, dto.flags.unwrap_or(current.flags))?;
        let description = match dto.description.defined() {
            Some(description) => trimmed(description.as_deref()),
            None => current.description,
        };
        let change = TestingGroupUpdate {
            name: dto.name.map_or(current.name, |name| trim(&name).to_owned()).into(),
            description: Maybe::or_null(description),
            discord_tester_role: dto.discord_tester_role.unwrap_or(current.discord_tester_role).into(),
            stage: Maybe::or_null(stage.clone()),
            flags: flags.clone().into(),
        };
        let updated = self.testing_groups.update(id, change).await.map_err(taken_name)?;
        let group = updated.ok_or_else(|| unknown_group(id))?;

        let context = JsObject::new()
            .with("id", id)
            .with("stage", stage.map_or(JsValue::Null, Into::into))
            .with("flags", flags)
            .with("discordTesterRole", group.discord_tester_role)
            .with("updatedBy", auth.sub.as_str());
        self.wide_context.assign_context(JsObject::new().with("testingGroup", context));
        self.log(format!("Testing group '{}' updated by {}", group.name, auth.sub));
        let member_count = self.testing_groups.count_members(id).await?;
        Ok(TestingGroupResponseDto { group: to_group_dto(group, member_count) })
    }

    pub async fn delete(&self, auth: &AuthDto, id: &str) -> Result<()> {
        if !self.testing_groups.delete(id).await? {
            return Err(unknown_group(id));
        }
        self.log(format!("Testing group {id} deleted by {}", auth.sub));
        Ok(())
    }

    pub async fn add_members(
        &self,
        auth: &AuthDto,
        id: &str,
        dto: TestingGroupMembersAddRequestDto,
    ) -> Result<TestingGroupMembersAddResponseDto> {
        let group = self.get_or_throw(id).await?;
        let user_ids = unique(dto.user_ids);
        let users = self.testing_groups.get_users(&user_ids).await?;
        let is_missing = |user_id: &&str| !users.iter().any(|user| user.id == *user_id);
        let missing: Vec<&str> = user_ids.iter().map(String::as_str).filter(is_missing).collect();
        if !missing.is_empty() {
            return Err(Error::bad_request(format!("Unknown users: {}", missing.join(", "))));
        }

        let added = self.testing_groups.add_members(id, user_ids, &auth.sub).await?;
        let count = added.len();
        self.log(format!("{count} users added to testing group '{}' by {}", group.name, auth.sub));

        let notified = if dto.notify {
            let new_users = users.into_iter().filter(|user| added.contains(&user.id) && !user.disabled);
            self.notify(group.name, new_users.map(|user| user.email).collect()).await?
        } else {
            0.0
        };
        Ok(TestingGroupMembersAddResponseDto { added, notified })
    }

    pub async fn remove_member(&self, auth: &AuthDto, id: &str, user_id: &str) -> Result<()> {
        self.get_or_throw(id).await?;
        if !self.testing_groups.remove_member(id, user_id).await? {
            return Err(Error::not_found(format!("User {user_id} is not in this testing group")));
        }
        self.log(format!("User {user_id} removed from testing group {id} by {}", auth.sub));
        Ok(())
    }

    pub async fn create_invite_link(
        &self,
        auth: &AuthDto,
        id: &str,
        dto: TestingGroupInviteLinkCreateRequestDto,
    ) -> Result<TestingGroupInviteLinkResponseDto> {
        self.get_or_throw(id).await?;
        let link = NewTestingGroupInviteLink {
            id: Maybe::Absent,
            testing_group_id: id.into(),
            label: Maybe::or_null(trimmed(dto.label.as_deref())),
            token: generate_invite_token(&self.ctx),
            max_uses: Maybe::or_null(dto.max_uses),
            uses: Maybe::Absent,
            expires_at: Maybe::or_null(dto.expires_at),
            revoked_at: Maybe::Absent,
            created_by: auth.sub.clone(),
            created_at: Maybe::Absent,
        };
        let link = self.testing_groups.create_link(link).await?;
        Ok(TestingGroupInviteLinkResponseDto { invite_link: self.to_invite_link_dto(link)? })
    }

    pub async fn revoke_invite_link(&self, id: &str, link_id: &str) -> Result<TestingGroupInviteLinkResponseDto> {
        if self.testing_groups.get_link(id, link_id).await?.is_none() {
            return Err(Error::not_found(format!("No invite link with id {link_id} in this testing group")));
        }
        self.testing_groups.revoke_link(link_id).await?;
        let deleted = || Error::type_error("Cannot read properties of undefined (reading 'token')");
        let link = self.testing_groups.get_link(id, link_id).await?.ok_or_else(deleted)?;
        Ok(TestingGroupInviteLinkResponseDto { invite_link: self.to_invite_link_dto(link)? })
    }

    async fn notify(&self, group_name: String, emails: Vec<String>) -> Result<f64> {
        if emails.is_empty() || !self.email.is_enabled() {
            return Ok(0.0);
        }
        let lowered: Vec<String> = emails.iter().map(|email| to_lower_case(email)).collect();
        let reasons = [EmailSuppressionReason::Bounced, EmailSuppressionReason::Complained];
        let suppressed = self.suppressions.suppressed_among(&lowered, &reasons).await?;
        let recipients: Vec<String> =
            emails.into_iter().filter(|email| !suppressed.contains(&to_lower_case(email))).collect();
        if recipients.is_empty() {
            return Ok(0.0);
        }

        let dashboard_url = join_url(&Env::new(&self.ctx).web_base_url(), "/dashboard")?.href().to_owned();
        let RenderedEmail { subject, html_body, text_body } =
            render_testing_group_added_email(&TestingGroupAddedEmailProps { group_name, dashboard_url });
        let messages = recipients.into_iter().map(|to| EmailMessage {
            to,
            subject: subject.clone(),
            html_body: html_body.clone(),
            text_body: text_body.clone(),
            tag: Some("testing-group-added".into()),
            headers: None,
        });
        match self.email.send_batch(messages.collect(), EmailSendOptions::default()).await {
            Ok(results) => Ok(results.iter().filter(|result| result.error_code == 0.0).count() as f64),
            Err(error) => {
                self.logger.error(error.into(), Some("Failed to send testing group emails".into()));
                Ok(0.0)
            }
        }
    }

    async fn get_or_throw(&self, id: &str) -> Result<TestingGroup> {
        self.testing_groups.get(id).await?.ok_or_else(|| unknown_group(id))
    }

    fn to_invite_link_dto(&self, link: TestingGroupInviteLink) -> Result<TestingGroupInviteLinkDto> {
        let mut invite_url = join_url(&Env::new(&self.ctx).web_base_url(), "/testing-groups/join")?;
        invite_url.set_search_param("token", &link.token);
        Ok(TestingGroupInviteLinkDto {
            id: link.id,
            label: link.label,
            invite_url: invite_url.href().to_owned(),
            max_uses: link.max_uses,
            uses: link.uses,
            expires_at: link.expires_at,
            revoked_at: link.revoked_at,
            created_by: link.created_by,
            created_at: link.created_at,
        })
    }

    fn log(&self, message: String) {
        self.logger.info(message.into(), None);
    }
}
