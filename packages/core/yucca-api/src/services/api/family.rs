use backups_shared::constants::{FAMILY_REJOIN_WAIT_DAYS, FAMILY_REJOIN_WAIT_MS};
use backups_shared::email::{EmailMessage, EmailRepository, EmailSendOptions};
use backups_shared::features::FAMILIES;
use backups_shared::logger::LoggerRepository;
use component::{Ctx, Error, Result, component};
use emails::{FamilyInviteEmailProps, RenderedEmail, render_family_invite_email};
use futures::try_join;
use js_compat::{JsDate, JsValue, utf16};

use crate::constants::INVITE_TTL_MS;
use crate::dto::api::auth::AuthDto;
use crate::dto::api::family::{
    FamilyInviteCreateRequestDto, FamilyInviteCreateResponseDto, FamilyInviteDto, FamilyInvitePreviewDto,
    FamilyMemberDto, FamilyResponseDto,
};
use crate::enums::DatabaseLock;
use crate::env::ApiEnv;
use crate::repositories::billing_account::{
    AccountMember, BillingAccountRepository, InviteFilter, LockOptions, Membership, NewBillingAccountInvite,
    PendingInvite,
};
use crate::repositories::crypto::CryptoRepository;
use crate::repositories::database::DatabaseRepository;
use crate::schema::tables::billing_account_invite::BillingAccountInvite;
use crate::services::api::billing_checkout::BillingCheckoutService;
use crate::utils::js::{date, join_url, parse_url, to_number};
use crate::utils::usage_math::format_utc_day;

const FOR_UPDATE: Option<LockOptions> = Some(LockOptions { for_update: Some(true) });

fn invite_not_found() -> Error {
    Error::not_found("This family invite is invalid, expired or already used")
        .with_class("FamilyInviteNotFoundException")
}

fn billable_bytes(member: &AccountMember) -> f64 {
    if member.billable_bytes.is_undefined() { 0.0 } else { to_number(&member.billable_bytes) }
}

impl From<BillingAccountInvite> for FamilyInviteDto {
    fn from(invite: BillingAccountInvite) -> Self {
        Self {
            id: invite.id,
            email: invite.email,
            created_at: invite.created_at,
            expires_at: invite.expires_at,
            email_sent: invite.email_sent_at.is_some(),
        }
    }
}

#[component]
pub struct FamilyService {
    ctx: Ctx,
    billing_accounts: BillingAccountRepository,
    checkouts: BillingCheckoutService,
    database: DatabaseRepository,
    crypto: CryptoRepository,
    email: EmailRepository,
    logger: LoggerRepository,
}

#[component]
impl FamilyService {
    pub fn new(
        ctx: Ctx,
        billing_accounts: BillingAccountRepository,
        checkouts: BillingCheckoutService,
        database: DatabaseRepository,
        crypto: CryptoRepository,
        email: EmailRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, billing_accounts, checkouts, database, crypto, email, logger }
    }

    pub async fn get(&self, auth: &AuthDto) -> Result<FamilyResponseDto> {
        let Membership { billing_account_id, owner_id } =
            self.billing_accounts.get_or_create_membership(&auth.id, None).await?;
        let is_owner = owner_id == auth.id;
        let pending_invites = async {
            if is_owner { self.billing_accounts.get_pending_invites(&billing_account_id).await } else { Ok(Vec::new()) }
        };
        let (members, invites) = try_join!(self.billing_accounts.get_members(&billing_account_id), pending_invites)?;
        let usage: Vec<f64> = members.iter().map(billable_bytes).collect();
        let total = is_owner.then(|| usage.iter().fold(0.0, |total, bytes| total + bytes));
        let describe = |(member, bytes): (AccountMember, f64)| FamilyMemberDto {
            is_owner: member.id == owner_id,
            billable_bytes: (is_owner || member.id == auth.id).then_some(bytes),
            user_id: member.id,
            name: member.name,
            email: member.email,
            joined_at: member.joined_at,
        };

        Ok(FamilyResponseDto {
            can_invite: is_owner && auth.features.get(FAMILIES.key) == Some(&JsValue::Bool(true)),
            is_owner,
            members: members.into_iter().zip(usage).map(describe).collect(),
            invites: invites.into_iter().map(FamilyInviteDto::from).collect(),
            total_billable_bytes: total,
            id: billing_account_id,
        })
    }

    pub async fn invite(
        &self,
        auth: &AuthDto,
        dto: &FamilyInviteCreateRequestDto,
    ) -> Result<FamilyInviteCreateResponseDto> {
        let email = utf16::to_lower_case(&dto.email);
        let Membership { billing_account_id, .. } = self.get_owned_membership(auth).await?;

        let members = self.billing_accounts.get_members(&billing_account_id).await?;
        if members.iter().any(|member| utf16::to_lower_case(&member.email) == email) {
            return Err(Error::conflict(format!("{email} is already in your family")));
        }

        let token = self.crypto.random_hex(32);
        let (service, secret, address) = (self.clone(), token.clone(), email.clone());
        let replace = move |accounts| {
            let (service, secret) = (service.clone(), secret.clone());
            let (account, address) = (billing_account_id.clone(), address.clone());
            async move { service.replace_invite(&accounts, account, address, &secret).await }
        };
        let invite = self.billing_accounts.transact(replace).await?;

        let invite_url = self.invite_url(&token)?;
        let email_sent = self.send_invite_email(&invite.id, email, &auth.name, &invite_url).await;

        Ok(FamilyInviteCreateResponseDto { invite: FamilyInviteDto { email_sent, ..invite.into() }, invite_url })
    }

    async fn replace_invite(
        &self,
        billing_accounts: &BillingAccountRepository,
        billing_account_id: String,
        email: String,
        token: &str,
    ) -> Result<BillingAccountInvite> {
        billing_accounts.lock_accounts(std::slice::from_ref(&billing_account_id)).await?;
        let same_address = InviteFilter { id: None, email: Some(email.clone()) };
        billing_accounts.revoke_pending_invites(&billing_account_id, same_address).await?;
        let invite = NewBillingAccountInvite {
            billing_account_id,
            email,
            token_hash: self.crypto.sha256_hex(token),
            expires_at: date((self.ctx.now().millis() + INVITE_TTL_MS) as f64)?,
        };
        billing_accounts.create_invite(invite).await
    }

    pub async fn revoke_invite(&self, auth: &AuthDto, id: &str) -> Result<()> {
        let membership = self.get_owned_membership(auth).await?;
        let filter = InviteFilter { id: Some(id.to_owned()), email: None };
        if !self.billing_accounts.revoke_pending_invites(&membership.billing_account_id, filter).await? {
            return Err(Error::not_found(format!("No pending invite with id {id}")));
        }
        Ok(())
    }

    pub async fn preview(&self, token: &str) -> Result<FamilyInvitePreviewDto> {
        let token_hash = self.crypto.sha256_hex(token);
        let invite = self.billing_accounts.get_pending_invite_by_token_hash(&token_hash, None).await?;
        let invite = invite.ok_or_else(invite_not_found)?;
        Ok(FamilyInvitePreviewDto { owner_name: invite.owner_name, expires_at: invite.expires_at })
    }

    pub async fn join(&self, auth: &AuthDto, token: &str) -> Result<()> {
        let (service, user_id, secret) = (self.clone(), auth.id.clone(), token.to_owned());
        let join = move || {
            let (service, user_id, token) = (service.clone(), user_id.clone(), secret.clone());
            async move { service.join_locked(user_id, token).await }
        };
        let cancelled_payments = self.database.with_key(DatabaseLock::UserBilling, &auth.id, join).await?;

        self.checkouts.sync_cancelled_payments(&cancelled_payments).await
    }

    async fn join_locked(&self, user_id: String, token: String) -> Result<Vec<String>> {
        let (service, user, secret) = (self.clone(), user_id.clone(), token.clone());
        let check = move |accounts| {
            let (service, user_id, token) = (service.clone(), user.clone(), secret.clone());
            async move { service.get_join(&accounts, &user_id, &token).await.map(|_| ()) }
        };
        self.billing_accounts.transact(check).await?;

        let cancelled_payments = self.checkouts.close_checkouts_to_join_family(&user_id).await?;

        let service = self.clone();
        let change = move |accounts| {
            let (service, user_id, token) = (service.clone(), user_id.clone(), token.clone());
            async move { service.change_family(&accounts, &user_id, &token).await }
        };
        self.billing_accounts.transact(change).await?;
        Ok(cancelled_payments)
    }

    async fn change_family(
        &self,
        billing_accounts: &BillingAccountRepository,
        user_id: &str,
        token: &str,
    ) -> Result<()> {
        let (membership, invite) = self.get_join(billing_accounts, user_id, token).await?;
        billing_accounts.mark_invite_accepted(&invite.id, user_id).await?;
        billing_accounts.move_member(user_id, &invite.billing_account_id).await?;
        billing_accounts.delete_account(&membership.billing_account_id).await
    }

    pub async fn remove_member(&self, auth: &AuthDto, user_id: &str) -> Result<()> {
        if user_id == auth.id {
            return Err(Error::bad_request("The family owner cannot be removed"));
        }
        let membership = self.get_owned_membership(auth).await?;
        self.detach(user_id, membership.billing_account_id).await
    }

    pub async fn leave(&self, auth: &AuthDto) -> Result<()> {
        let membership = self.billing_accounts.get_or_create_membership(&auth.id, None).await?;
        if membership.owner_id == auth.id {
            return Err(Error::bad_request("The family owner cannot leave; remove the other members instead"));
        }
        self.detach(&auth.id, membership.billing_account_id).await
    }

    async fn detach(&self, user_id: &str, billing_account_id: String) -> Result<()> {
        let user_id = user_id.to_owned();
        let detach = move |accounts: BillingAccountRepository| {
            let (user_id, billing_account_id) = (user_id.clone(), billing_account_id.clone());
            async move {
                accounts.lock_user(&user_id).await?;
                let membership = accounts.get_membership(&user_id, FOR_UPDATE).await?;
                if membership.is_none_or(|membership| membership.billing_account_id != billing_account_id) {
                    return Err(Error::not_found(format!("User {user_id} is not in this family")));
                }
                let own_account = accounts.get_or_create_owned_account(&user_id).await?;
                accounts.move_member(&user_id, &own_account).await
            }
        };
        self.billing_accounts.transact(detach).await
    }

    async fn get_join(
        &self,
        billing_accounts: &BillingAccountRepository,
        user_id: &str,
        token: &str,
    ) -> Result<(Membership, PendingInvite)> {
        let membership = billing_accounts.get_or_create_membership(user_id, FOR_UPDATE).await?;
        let token_hash = self.crypto.sha256_hex(token);
        let invite = billing_accounts.get_pending_invite_by_token_hash(&token_hash, FOR_UPDATE).await?;
        let invite = invite.ok_or_else(invite_not_found)?;

        let accounts = [membership.billing_account_id.clone(), invite.billing_account_id.clone()];
        billing_accounts.lock_accounts(&accounts).await?;

        if invite.billing_account_id == membership.billing_account_id {
            return Err(Error::conflict("You are already in this family"));
        }
        if membership.owner_id != user_id {
            return Err(Error::conflict("Leave your current family before joining another"));
        }
        if billing_accounts.count_members(&membership.billing_account_id).await? > 1.0 {
            return Err(Error::conflict("Remove the members of your own family before joining another"));
        }
        if let Some(available_at) = self.waits_until(billing_accounts.get_last_left_family_at(user_id).await?) {
            return Err(Error::conflict(format!(
                "You left a family in the last {FAMILY_REJOIN_WAIT_DAYS} days. You can join one again after {}.",
                format_utc_day(available_at)
            )));
        }

        Ok((membership, invite))
    }

    fn waits_until(&self, left_at: Option<JsDate>) -> Option<JsDate> {
        let available_at = JsDate::from_f64((left_at?.millis() + FAMILY_REJOIN_WAIT_MS) as f64)?;
        Some(available_at).filter(|available_at| *available_at > self.ctx.now())
    }

    async fn get_owned_membership(&self, auth: &AuthDto) -> Result<Membership> {
        let membership = self.billing_accounts.get_or_create_membership(&auth.id, None).await?;
        if membership.owner_id != auth.id {
            return Err(Error::forbidden("Only the family owner can manage the family"));
        }
        Ok(membership)
    }

    async fn send_invite_email(&self, invite_id: &str, to: String, owner_name: &str, invite_url: &str) -> bool {
        if !self.email.is_enabled() {
            return false;
        }
        let props = FamilyInviteEmailProps { owner_name: owner_name.into(), invite_url: invite_url.into() };
        let RenderedEmail { subject, html_body, text_body } = render_family_invite_email(&props);
        let tag = Some("family-invite".into());
        let message = EmailMessage { to, subject, html_body, text_body, tag, headers: None };
        let sent = async {
            self.email.send(message, EmailSendOptions::default()).await?;
            self.billing_accounts.mark_invite_email_sent(invite_id).await
        };
        match sent.await {
            Ok(()) => true,
            Err(error) => {
                self.logger.error_cause(&error, "Failed to send family invite email");
                false
            }
        }
    }

    fn invite_url(&self, token: &str) -> Result<String> {
        let origin = parse_url(&ApiEnv::new(&self.ctx).oidc_redirect_uri())?.origin();
        let mut url = join_url(&origin, "/family/join")?;
        url.set_search_param("token", token);
        Ok(url.href().to_owned())
    }
}
