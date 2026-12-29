use component::{Ctx, Error, Maybe, Model, Result, component};
use futures::try_join;
use js_compat::JsDate;
use telemetry::LoggerRepository;

use crate::dto::admin::billing::{BillingDomainEntitlementCreateDto, UserBillingEntitlementCreateDto};
use crate::dto::auth::AuthDto;
use crate::repositories::billing_entitlement::{
    BillingEntitlementRepository, BillingEntitlementWithEmail, NewBillingEntitlement,
};
use crate::repositories::user::{UserIdentity, UserRepository};
use crate::schema::tables::billing_entitlement::BillingEntitlement;
use crate::services::billing::{BillingService, UserEntitlement};
use crate::services::storage_grant_email::{
    GrantedEntitlement, StorageGrantEmailService, StorageGrantEmailStatus, StorageGrantRecipient,
};

#[derive(Clone, Debug, Model)]
pub struct UserEntitlements {
    #[model(undefined)]
    pub family_owner_id: Option<String>,
    pub current: Option<UserEntitlement>,
    pub entitlements: Vec<BillingEntitlementWithEmail>,
}

#[derive(Clone, Debug, Model)]
pub struct EntitlementList {
    pub entitlements: Vec<BillingEntitlementWithEmail>,
}

#[derive(Clone, Debug, Model)]
pub struct EntitlementOfEmail {
    #[model(flatten)]
    pub entitlement: BillingEntitlement,
    pub email: Option<String>,
}

#[derive(Clone, Debug, Model)]
pub struct CreatedEntitlement {
    #[model(flatten)]
    pub entitlement: BillingEntitlement,
    pub email: String,
    #[model(undefined)]
    pub email_status: Option<StorageGrantEmailStatus>,
}

#[component]
pub struct BillingEntitlementService {
    ctx: Ctx,
    billing: BillingService,
    notifications: StorageGrantEmailService,
    entitlements: BillingEntitlementRepository,
    users: UserRepository,
    logger: LoggerRepository,
}

#[component]
impl BillingEntitlementService {
    pub fn new(
        ctx: Ctx,
        billing: BillingService,
        notifications: StorageGrantEmailService,
        entitlements: BillingEntitlementRepository,
        users: UserRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, billing, notifications, entitlements, users, logger }
    }

    pub async fn get_user_entitlements(&self, user_id: &str) -> Result<UserEntitlements> {
        self.get_user(user_id).await?;
        let payer_id = self.billing.get_payer_id(user_id).await?;
        let (current, entitlements) =
            try_join!(self.billing.get_entitlement(&payer_id), self.entitlements.get_for_user(user_id))?;
        let family_owner_id = Some(payer_id).filter(|payer_id| payer_id != user_id);
        Ok(UserEntitlements { family_owner_id, current, entitlements })
    }

    pub async fn list_entitlements(&self) -> Result<EntitlementList> {
        Ok(EntitlementList { entitlements: self.entitlements.list().await? })
    }

    pub async fn add_user_entitlement(
        &self,
        auth: &AuthDto,
        user_id: &str,
        dto: UserBillingEntitlementCreateDto,
    ) -> Result<CreatedEntitlement> {
        let UserIdentity { id, email, disabled, .. } = self.get_user(user_id).await?;
        let grant = NewBillingEntitlement {
            user_id: user_id.to_owned().into(),
            domain: Maybe::Absent,
            free_gigabytes: Maybe::or_undefined(dto.free_gigabytes),
            requires_subscription: Maybe::or_undefined(dto.requires_subscription),
            keep_minimum: Maybe::or_undefined(dto.keep_minimum),
            ends_at: Maybe::or_null(self.to_ends_at(dto.ends_at)?),
            reason: dto.reason,
            created_by: auth.sub.clone(),
            created_at: self.ctx.now(),
        };
        let entitlement = self.entitlements.create(grant).await?;
        self.log(format!("Entitlement {} granted to user {user_id} by {}", entitlement.id, auth.sub));

        let user = StorageGrantRecipient { id, email: email.clone(), disabled };
        let granted = GrantedEntitlement {
            id: entitlement.id.clone(),
            free_gigabytes: entitlement.free_gigabytes,
            requires_subscription: entitlement.requires_subscription,
            keep_minimum: entitlement.keep_minimum,
            ends_at: entitlement.ends_at,
        };
        let email_status = self.notifications.send(user, granted, dto.email_template.as_deref()).await?;
        Ok(CreatedEntitlement { entitlement, email, email_status })
    }

    pub async fn add_domain_entitlement(
        &self,
        auth: &AuthDto,
        dto: BillingDomainEntitlementCreateDto,
    ) -> Result<EntitlementOfEmail> {
        let grant = NewBillingEntitlement {
            user_id: Maybe::Absent,
            domain: dto.domain.clone().into(),
            free_gigabytes: Maybe::Absent,
            requires_subscription: Maybe::or_undefined(dto.requires_subscription),
            keep_minimum: Maybe::or_undefined(dto.keep_minimum),
            ends_at: Maybe::or_null(self.to_ends_at(dto.ends_at)?),
            reason: dto.reason,
            created_by: auth.sub.clone(),
            created_at: self.ctx.now(),
        };
        let entitlement = self.entitlements.create(grant).await?;
        self.log(format!("Entitlement {} granted to @{} by {}", entitlement.id, dto.domain, auth.sub));
        Ok(EntitlementOfEmail { entitlement, email: None })
    }

    pub async fn revoke_entitlement(&self, auth: &AuthDto, id: &str) -> Result<EntitlementOfEmail> {
        let Some(existing) = self.entitlements.get(id).await? else {
            return Err(Error::not_found("Entitlement not found"));
        };
        let Some(entitlement) = self.entitlements.revoke(id, &auth.sub).await? else {
            return Err(Error::conflict("This entitlement is already revoked"));
        };
        self.log(format!("Entitlement {id} revoked by {}", auth.sub));
        Ok(EntitlementOfEmail { entitlement, email: existing.email })
    }

    fn to_ends_at(&self, ends_at: Option<JsDate>) -> Result<Option<JsDate>> {
        if ends_at.is_some_and(|ends_at| ends_at <= self.ctx.now()) {
            return Err(Error::bad_request("Choose an end date in the future"));
        }
        Ok(ends_at)
    }

    async fn get_user(&self, user_id: &str) -> Result<UserIdentity> {
        self.users.get_by_id(user_id).await?.ok_or_else(|| Error::not_found("User not found"))
    }

    fn log(&self, message: String) {
        self.logger.info(message.into(), None);
    }
}
