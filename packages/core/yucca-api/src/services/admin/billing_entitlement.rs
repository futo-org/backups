use component::{Ctx, Error, Maybe, Model, Result, component};
use futures::try_join;
use js_compat::{JsDate, JsObject};
use telemetry::LoggerRepository;

use crate::dto::admin::billing::{
    BillingDomainEntitlementCreateDto, StorageCreditIssueDto, UserBillingEntitlementCreateDto,
};
use crate::dto::auth::AuthDto;
use crate::dto::billing::StorageBalance;
use crate::repositories::billing_entitlement::{
    BillingEntitlementRepository, BillingEntitlementWithEmail, NewBillingEntitlement,
};
use crate::repositories::storage_credit::{IssuedCredit, NewStorageCredit, StorageCreditRepository};
use crate::repositories::user::{UserIdentity, UserRepository};
use crate::schema::tables::billing_entitlement::BillingEntitlement;
use crate::schema::tables::storage_credit::StorageCreditSource;
use crate::services::billing::{BillingService, UserEntitlement};
use crate::services::storage_grant_email::{
    GrantedEntitlement, StorageGrantEmailService, StorageGrantEmailStatus, StorageGrantRecipient,
};

#[derive(Clone, Debug, Model)]
pub struct UserEntitlements {
    #[model(undefined)]
    pub storage_credits: Option<StorageBalance>,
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

#[derive(Clone, Debug, Model)]
pub struct StorageCreditResult {
    pub id: String,
    pub created: bool,
    #[model(undefined)]
    pub email_status: Option<StorageGrantEmailStatus>,
}

#[component]
pub struct BillingEntitlementService {
    ctx: Ctx,
    billing: BillingService,
    notifications: StorageGrantEmailService,
    entitlements: BillingEntitlementRepository,
    credits: StorageCreditRepository,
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
        credits: StorageCreditRepository,
        users: UserRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, billing, notifications, entitlements, credits, users, logger }
    }

    pub async fn get_user_entitlements(&self, user_id: &str) -> Result<UserEntitlements> {
        self.get_user(user_id).await?;
        let payer_id = self.billing.get_payer_id(user_id).await?;
        let (current, entitlements, storage_credits) =
            try_join!(self.billing.get_entitlement(&payer_id), self.entitlements.get_for_user(user_id), async {
                self.credits.balances(user_id, self.ctx.now(), None).await
            },)?;
        let family_owner_id = Some(payer_id).filter(|payer_id| payer_id != user_id);
        Ok(UserEntitlements { storage_credits, family_owner_id, current, entitlements })
    }

    pub async fn list_entitlements(&self) -> Result<EntitlementList> {
        Ok(EntitlementList { entitlements: self.entitlements.list().await? })
    }

    pub async fn issue_storage_credits(
        &self,
        auth: &AuthDto,
        user_id: &str,
        dto: StorageCreditIssueDto,
    ) -> Result<StorageCreditResult> {
        let UserIdentity { id, email, disabled, .. } = self.get_user(user_id).await?;
        let credit = NewStorageCredit {
            user_id: user_id.to_owned(),
            source: StorageCreditSource::Staff,
            reference: dto.request_id,
            megabyte_months: dto.gigabyte_months * 1000.0,
            reason: dto.reason,
            created_by: auth.sub.clone(),
            created_at: self.ctx.now(),
            ends_at: self.to_ends_at(dto.ends_at)?,
        };
        let IssuedCredit { credit, created } = self.credits.issue(credit).await?;
        let email_status = if created {
            let user = StorageGrantRecipient { id, email, disabled };
            let granted = GrantedEntitlement {
                id: credit.id.clone(),
                free_gigabytes: Some(dto.gigabyte_months),
                requires_subscription: false,
                keep_minimum: false,
                ends_at: credit.ends_at,
                is_credit: Some(true),
            };
            self.notifications.send(user, granted, dto.email_template.as_deref()).await?
        } else {
            None
        };
        let fields = JsObject::new()
            .with("creditId", credit.id.as_str())
            .with("created", created)
            .with("staff", auth.sub.as_str());
        self.logger.info(fields.into(), Some("Storage credit request".into()));
        Ok(StorageCreditResult { id: credit.id, created, email_status })
    }

    pub async fn revoke_storage_credits(&self, auth: &AuthDto, user_id: &str, id: &str) -> Result<()> {
        if self.credits.revoke(user_id, id, &auth.sub).await?.is_none() {
            return Err(Error::conflict("These credits cannot be withdrawn. Refresh the balance."));
        }
        let fields = JsObject::new().with("creditId", id).with("staff", auth.sub.as_str());
        self.logger.info(fields.into(), Some("Unused storage credits withdrawn".into()));
        Ok(())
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
            is_credit: None,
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
