use backups_shared::constants::FAMILY_REJOIN_WAIT_MS;
use component::{Ctx, Error, Maybe, Model, Result, ToJs, component};
use futures::try_join;
use js_compat::{JsDate, JsObject, JsValue};

use crate::dto::admin::family::{FamilyAdminDto, FamilyInviteAdmin, FamilyMemberAdmin, UserFamilyLiftWaitRequestDto};
use crate::dto::admin::user::{
    UserAccountDeletionRequestDto, UserDiscordLinkDto, UserDiscordLinkRequestDto, UserListQueryDto,
    UserUpdateRequestDto,
};
use crate::dto::auth::AuthDto;
use crate::dto::pagination::SortOrder;
use crate::repositories::billing_account::BillingAccountRepository;
use crate::repositories::clerk::ClerkRepository;
use crate::repositories::connection::NewAuditEntry;
use crate::repositories::discord_link::DiscordLinkRepository;
use crate::repositories::session::SessionRepository;
use crate::repositories::user::{UserListOptions, UserRepository, UserSortField, UserUpdate};
use crate::schema::enums::AuditAction;
use crate::schema::tables::discord_link::DiscordLink;
use crate::schema::tables::user::User;
use crate::services::admin::billing_admin::{BillingAdminService, StaffRequest};
use crate::utils::pagination::{CursorPage, resolve_limit};

#[derive(Clone, Debug, Model)]
pub struct UserDetails {
    pub user: User,
    pub discord_link: Option<UserDiscordLinkDto>,
}

#[derive(Clone, Debug, Model)]
pub struct UpdatedUser {
    pub user: User,
}

impl From<DiscordLink> for UserDiscordLinkDto {
    fn from(link: DiscordLink) -> Self {
        Self {
            discord_user_id: link.discord_user_id,
            discord_username: link.discord_username,
            created_at: link.created_at,
        }
    }
}

fn after_rejoin_wait(left_at: JsDate) -> JsDate {
    JsDate(left_at.millis() + FAMILY_REJOIN_WAIT_MS)
}

#[component]
pub struct UserService {
    ctx: Ctx,
    users: UserRepository,
    sessions: SessionRepository,
    discord_links: DiscordLinkRepository,
    billing_accounts: BillingAccountRepository,
    billing_admin: BillingAdminService,
    clerk: ClerkRepository,
}

#[component]
impl UserService {
    pub fn new(
        ctx: Ctx,
        users: UserRepository,
        sessions: SessionRepository,
        discord_links: DiscordLinkRepository,
        billing_accounts: BillingAccountRepository,
        billing_admin: BillingAdminService,
        clerk: ClerkRepository,
    ) -> Self {
        Self { ctx, users, sessions, discord_links, billing_accounts, billing_admin, clerk }
    }

    pub async fn list(&self, query: &UserListQueryDto) -> Result<CursorPage<User>> {
        let options = UserListOptions {
            cursor: query.cursor.clone(),
            limit: resolve_limit(query.limit.as_deref()),
            q: query.q.clone().filter(|q| !q.is_empty()),
            sort: query.sort.as_deref().and_then(UserSortField::parse).unwrap_or(UserSortField::CreatedAt),
            order: query.order.unwrap_or(SortOrder::Desc),
        };
        self.users.list(options).await
    }

    pub async fn get(&self, id: &str) -> Result<UserDetails> {
        let (user, link) = try_join!(self.users.get(id), self.discord_links.get_by_user_id(id))?;
        Ok(UserDetails { user, discord_link: link.map(Into::into) })
    }

    pub async fn get_family(&self, id: &str) -> Result<JsObject> {
        let (membership, departure) = try_join!(
            self.billing_accounts.get_membership(id, None),
            self.billing_accounts.get_latest_waiting_departure(id, self.waiting_since()),
        )?;
        let rejoin_available_at = departure.and_then(|departure| departure.left_at).map(after_rejoin_wait).to_js();

        let Some(membership) = membership else {
            let answer = JsObject::new().with("family", JsValue::Null);
            return Ok(answer.with("rejoinAvailableAt", rejoin_available_at));
        };
        let (members, invites) = try_join!(
            self.billing_accounts.get_members(&membership.billing_account_id),
            self.billing_accounts.get_pending_invites(&membership.billing_account_id),
        )?;
        let members = members.into_iter().map(|member| FamilyMemberAdmin {
            is_owner: member.id == membership.owner_id,
            user_id: member.id,
            name: member.name,
            email: member.email,
            joined_at: member.joined_at,
        });
        let invites = invites.into_iter().map(|invite| FamilyInviteAdmin {
            id: invite.id,
            email: invite.email,
            created_at: invite.created_at,
            expires_at: invite.expires_at,
        });
        let (members, invites) = (members.collect(), invites.collect());
        let family =
            FamilyAdminDto { id: membership.billing_account_id, owner_id: membership.owner_id, members, invites };
        Ok(JsObject::new().with("rejoinAvailableAt", rejoin_available_at).with("family", family.into_js()))
    }

    pub async fn lift_family_wait(&self, auth: &AuthDto, id: &str, dto: &UserFamilyLiftWaitRequestDto) -> Result<()> {
        let detail = JsObject::new().with("staffSub", auth.sub.as_str()).with("reason", dto.reason.as_str());
        let audit = NewAuditEntry {
            action: AuditAction::LiftFamilyWait.as_str().into(),
            user_id: Some(id.into()),
            detail: detail.into(),
        };
        if !self.billing_accounts.lift_rejoin_wait(id, self.waiting_since(), audit).await? {
            return Err(Error::conflict("This user is not waiting to join a family"));
        }
        Ok(())
    }

    pub async fn link_discord(&self, id: &str, dto: &UserDiscordLinkRequestDto) -> Result<UserDiscordLinkDto> {
        self.users.get(id).await?;
        let username = dto.discord_username.as_deref().unwrap_or_default();
        self.discord_links.link(id, &dto.discord_user_id, username).await.map(Into::into)
    }

    pub async fn unlink_discord(&self, id: &str) -> Result<()> {
        if !self.discord_links.unlink(id).await? {
            return Err(Error::not_found(format!("No discord link for user {id}")));
        }
        Ok(())
    }

    pub async fn update(&self, id: &str, dto: &UserUpdateRequestDto) -> Result<UpdatedUser> {
        if dto.disabled == Some(false) && self.users.get(id).await?.deletion_requested_at.value().is_some() {
            return Err(Error::conflict("This account is being deleted"));
        }
        if dto.disabled == Some(true) {
            self.sessions.delete_by_user(id).await?;
        }
        let change = UserUpdate { disabled: Maybe::or_absent(dto.disabled), ..UserUpdate::default() };
        self.users.update(id, change).await?;
        Ok(UpdatedUser { user: self.users.get(id).await? })
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        if self.users.has_repositories(id).await? {
            return Err(Error::conflict("Cannot delete a user that still owns repositories"));
        }
        if self.users.has_open_billing(id).await? {
            return Err(Error::conflict("Cannot delete a user with an open subscription or checkout"));
        }
        self.users.delete(id).await
    }

    pub async fn delete_account(&self, auth: &AuthDto, id: &str, dto: UserAccountDeletionRequestDto) -> Result<()> {
        let UserAccountDeletionRequestDto { reason, delete_from_auth_provider } = dto;
        if delete_from_auth_provider && !self.clerk.is_configured() {
            return Err(Error::not_implemented("CLERK_SECRET_KEY is not configured"));
        }

        let user = self.users.get(id).await?;
        let request = StaffRequest { user_id: id.into(), staff_sub: auth.sub.clone(), reason: reason.clone() };
        self.billing_admin.close_for_account_deletion(request).await?;

        if delete_from_auth_provider {
            self.clerk.delete_user(&user.sub).await?;
        }

        let detail = JsObject::new()
            .with("staffSub", auth.sub.as_str())
            .with("reason", reason)
            .with("user", JsObject::new().with("id", id).with("sub", user.sub).with("email", user.email))
            .with("deleteFromAuthProvider", delete_from_auth_provider);
        let audit = NewAuditEntry {
            action: AuditAction::DeleteAccount.as_str().into(),
            user_id: Some(id.into()),
            detail: detail.into(),
        };
        self.users.request_deletion(id, audit).await
    }

    fn waiting_since(&self) -> JsDate {
        JsDate(self.ctx.now().millis() - FAMILY_REJOIN_WAIT_MS)
    }
}
