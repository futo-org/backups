use component::{Ctx, JsMap, Maybe, Model, Rest, Result, Row, component, js_function};
use db::{Db, FromRow, Sql, params};
use indexmap::IndexSet;
use js_compat::JsDate;

use crate::schema::tables::billing_entitlement::BillingEntitlement;
use crate::utils::database::number_in;
use crate::utils::entitlement::EntitlementGrant;

#[derive(Clone, Debug, Model)]
pub struct NewBillingEntitlement {
    pub user_id: Maybe<String>,
    pub domain: Maybe<String>,
    pub free_gigabytes: Maybe<f64>,
    pub requires_subscription: Maybe<bool>,
    pub keep_minimum: Maybe<bool>,
    pub ends_at: Maybe<JsDate>,
    pub reason: String,
    pub created_by: String,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, Row)]
pub struct BillingEntitlementWithEmail {
    pub id: String,
    pub user_id: Option<String>,
    pub domain: Option<String>,
    pub ends_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub revoked_by: Option<String>,
    pub reason: String,
    pub created_by: String,
    pub created_at: JsDate,
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub email: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Row)]
struct GrantRow {
    user_id: String,
    free_gigabytes: Option<f64>,
    requires_subscription: bool,
    keep_minimum: bool,
    ends_at: Option<JsDate>,
    revoked_at: Option<JsDate>,
    created_at: JsDate,
}

#[js_function]
pub async fn count_entitled_users(db: &Db, now: JsDate) -> Result<f64> {
    const COUNT: &str = "select count(distinct \"users\".\"id\") as \"count\" from \"users\" \
         left join \"billingAccountMembers\" on \"billingAccountMembers\".\"userId\" = \"users\".\"id\" \
         left join \"billingAccounts\" on \"billingAccounts\".\"id\" = \"billingAccountMembers\".\"billingAccountId\" \
         inner join \"users\" as \"payers\" \
         on \"payers\".\"id\" = coalesce(\"billingAccounts\".\"ownerId\", \"users\".\"id\") \
         inner join \"billingEntitlements\" on (\"billingEntitlements\".\"userId\" = \"payers\".\"id\" \
         or \"billingEntitlements\".\"domain\" = lower(split_part(\"payers\".\"email\", '@', 2))) \
         where \"billingEntitlements\".\"createdAt\" <= $1 and \"billingEntitlements\".\"revokedAt\" is null \
         and (\"billingEntitlements\".\"requiresSubscription\" = $2 or \"payers\".\"id\" in \
         (select \"billingCustomers\".\"userId\" from \"billingSubscriptions\" \
         inner join \"billingCustomers\" on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" \
         where \"billingSubscriptions\".\"status\" = $3 and \"billingSubscriptions\".\"endedAt\" is null)) \
         and (\"billingEntitlements\".\"endsAt\" is null or \"billingEntitlements\".\"endsAt\" > $4)";
    let row = db.query(COUNT, &params![now, false, "active", now]).await?.first_or_throw()?;
    Ok(number_in(&row, "count"))
}

#[component]
pub struct BillingEntitlementRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl BillingEntitlementRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create(&self, entitlement: NewBillingEntitlement) -> Result<BillingEntitlement> {
        let mut sql = Sql::insert_into("billingEntitlements", |columns| {
            columns.set_defined("userId", entitlement.user_id.defined());
            columns.set_defined("domain", entitlement.domain.defined());
            columns.set_defined("freeGigabytes", entitlement.free_gigabytes.defined());
            columns.set_defined("requiresSubscription", entitlement.requires_subscription.defined());
            columns.set_defined("keepMinimum", entitlement.keep_minimum.defined());
            columns.set_defined("endsAt", entitlement.ends_at.defined());
            columns.set("reason", entitlement.reason);
            columns.set("createdBy", entitlement.created_by);
            columns.set("createdAt", entitlement.created_at);
        });
        sql.push(" returning *");
        BillingEntitlement::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn revoke(&self, id: &str, revoked_by: &str) -> Result<Option<BillingEntitlement>> {
        let sql = "update \"billingEntitlements\" set \"revokedAt\" = $1, \"revokedBy\" = $2 \
             where \"id\" = $3 and \"revokedAt\" is null returning *";
        let revoked = self.db.query(sql, &params![self.ctx.now(), revoked_by, id]).await?;
        revoked.first().map(BillingEntitlement::from_row).transpose()
    }

    pub async fn get(&self, id: &str) -> Result<Option<BillingEntitlementWithEmail>> {
        let sql = "select \"billingEntitlements\".*, \"users\".\"email\" from \"billingEntitlements\" \
             left join \"users\" on \"users\".\"id\" = \"billingEntitlements\".\"userId\" \
             where \"billingEntitlements\".\"id\" = $1";
        self.db.query(sql, &[id.into()]).await?.first().map(BillingEntitlementWithEmail::from_row).transpose()
    }

    pub async fn list(&self) -> Result<Vec<BillingEntitlementWithEmail>> {
        const LIST: &str = "select \"billingEntitlements\".*, \"users\".\"email\" from \"billingEntitlements\" \
             left join \"users\" on \"users\".\"id\" = \"billingEntitlements\".\"userId\" \
             left join \"storageOfferGrantHistory\" as \"previous\" \
             on \"previous\".\"entitlementId\" = \"billingEntitlements\".\"id\" \
             left join \"storageOfferClaims\" as \"claim\" on \"claim\".\"entitlementId\" = \"billingEntitlements\".\"id\" \
             where \"previous\".\"entitlementId\" is null and \"claim\".\"entitlementId\" is null \
             order by \"billingEntitlements\".\"createdAt\" desc";
        self.db.query(LIST, &[]).await?.collect()
    }

    pub async fn get_for_user(&self, user_id: &str) -> Result<Vec<BillingEntitlementWithEmail>> {
        const FOR_USER: &str = "select \"billingEntitlements\".*, \
             case when \"billingEntitlements\".\"userId\" is null then null else \"users\".\"email\" end as \"email\" \
             from \"users\" inner join \"billingEntitlements\" on (\"billingEntitlements\".\"userId\" = \"users\".\"id\" \
             or \"billingEntitlements\".\"domain\" = lower(split_part(\"users\".\"email\", '@', 2))) \
             left join \"storageOfferGrantHistory\" as \"previous\" \
             on \"previous\".\"entitlementId\" = \"billingEntitlements\".\"id\" \
             where \"users\".\"id\" in ($1) and \"previous\".\"entitlementId\" is null \
             order by \"billingEntitlements\".\"createdAt\" desc";
        self.db.query(FOR_USER, &[user_id.into()]).await?.collect()
    }

    pub async fn get_grants(&self, user_ids: &[String]) -> Result<JsMap<String, Vec<EntitlementGrant>>> {
        let mut grants = JsMap(user_ids.iter().map(|user_id| (user_id.clone(), Vec::new())).collect());
        if user_ids.is_empty() {
            return Ok(grants);
        }
        let mut sql = Sql::new(
            "select \"users\".\"id\" as \"userId\", \"billingEntitlements\".\"freeGigabytes\", \
             \"billingEntitlements\".\"requiresSubscription\", \"billingEntitlements\".\"keepMinimum\", \
             \"billingEntitlements\".\"endsAt\", \"billingEntitlements\".\"revokedAt\", \
             \"billingEntitlements\".\"createdAt\" from \"users\" \
             inner join \"billingEntitlements\" on (\"billingEntitlements\".\"userId\" = \"users\".\"id\" \
             or \"billingEntitlements\".\"domain\" = lower(split_part(\"users\".\"email\", '@', 2)))",
        );
        sql.filter_in("users.id", user_ids.iter().collect::<IndexSet<_>>());
        for row in self.db.run(&sql).await?.collect::<GrantRow>()? {
            if let Some(granted) = grants.get_mut(&row.user_id) {
                granted.push(EntitlementGrant {
                    ends_at: row.ends_at,
                    revoked_at: row.revoked_at,
                    created_at: row.created_at,
                    free_gigabytes: row.free_gigabytes,
                    requires_subscription: row.requires_subscription,
                    keep_minimum: row.keep_minimum,
                });
            }
        }
        Ok(grants)
    }
}
