use component::{Ctx, Maybe, Model, Result, component};
use db::{Columns, Db, FromRow, Sql, SqlParam, UpdateResult, params};
use js_compat::JsDate;

use crate::constants::IP_CONFIRMATION_MS;
use crate::schema::enums::{BillingEvidenceSource, BillingProviderName, BillingRoute};
use crate::schema::tables::billing_checkout::BillingCheckout;
use crate::schema::tables::billing_customer::BillingCustomer;

#[derive(Clone, Debug, Model)]
pub struct NewBillingCustomer {
    pub user_id: String,
    pub provider: BillingProviderName,
    pub provider_customer_id: String,
}

#[derive(Clone, Debug, Model)]
pub struct NewBillingCheckout {
    pub billing_customer_id: String,
    pub provider: BillingProviderName,
    pub provider_checkout_id: String,
    pub route: BillingRoute,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Model)]
pub struct NewBillingTaxEvidence {
    pub billing_customer_id: String,
    pub source: BillingEvidenceSource,
    pub billing_country: String,
    pub billing_postcode: Maybe<String>,
    pub ip_address: Maybe<String>,
}

#[component]
pub struct BillingCustomerRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl BillingCustomerRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create_customer(&self, customer: NewBillingCustomer) -> Result<BillingCustomer> {
        let user_id = SqlParam::from(customer.user_id);
        let provider = SqlParam::from(customer.provider.as_str());
        let identity = [user_id.clone(), provider, customer.provider_customer_id.into()];
        self.db
            .query(
                "insert into \"billingCustomers\" (\"userId\", \"provider\", \"providerCustomerId\") \
                 values ($1, $2, $3) on conflict do nothing",
                &identity,
            )
            .await?;
        self.db
            .query(
                "update \"billingCustomers\" set \"userId\" = $1 \
                 where \"provider\" = $2 and \"providerCustomerId\" = $3 and \"userId\" is null",
                &identity,
            )
            .await?;
        let created = self.db.query("select * from \"billingCustomers\" where \"userId\" = $1", &[user_id]).await?;
        BillingCustomer::from_row(created.first_or_throw()?)
    }

    pub async fn create_checkout(&self, checkout: NewBillingCheckout) -> Result<()> {
        let sql = "insert into \"billingCheckouts\" \
             (\"billingCustomerId\", \"provider\", \"providerCheckoutId\", \"route\", \"expiresAt\") \
             values ($1, $2, $3, $4, $5)";
        let NewBillingCheckout { billing_customer_id, provider, provider_checkout_id, route, expires_at } = checkout;
        let params = params![billing_customer_id, provider.as_str(), provider_checkout_id, route.as_str(), expires_at];
        self.db.query(sql, &params).await.map(|_| ())
    }

    pub async fn create_tax_evidence(&self, evidence: Vec<NewBillingTaxEvidence>) -> Result<()> {
        let rows = evidence.into_iter().map(|evidence| {
            let mut columns = Columns::default();
            columns.set("billingCustomerId", evidence.billing_customer_id);
            columns.set("source", evidence.source.as_str());
            columns.set("billingCountry", evidence.billing_country);
            columns.set_defined("billingPostcode", evidence.billing_postcode.defined());
            columns.set_defined("ipAddress", evidence.ip_address.defined());
            columns
        });
        self.db.run(&Sql::insert_rows("billingTaxEvidence", rows.collect())).await.map(|_| ())
    }

    pub async fn get_customer(&self, id: &str) -> Result<BillingCustomer> {
        let found = self.db.query("select * from \"billingCustomers\" where \"id\" = $1", &[id.into()]).await?;
        BillingCustomer::from_row(found.first_or_throw()?)
    }

    pub async fn get_customer_by_user(&self, user_id: &str) -> Result<Option<BillingCustomer>> {
        self.find("select * from \"billingCustomers\" where \"userId\" = $1", &[user_id.into()]).await
    }

    async fn find(&self, sql: &str, params: &[SqlParam]) -> Result<Option<BillingCustomer>> {
        self.db.query(sql, params).await?.first().map(BillingCustomer::from_row).transpose()
    }

    pub async fn get_open_checkouts(&self, billing_customer_id: &str) -> Result<Vec<BillingCheckout>> {
        let sql = "select * from \"billingCheckouts\" where \"billingCustomerId\" = $1 and \"expiresAt\" > $2";
        self.db.query(sql, &params![billing_customer_id, self.ctx.now()]).await?.collect()
    }

    pub async fn get_customer_by_provider_id(
        &self,
        provider: BillingProviderName,
        provider_customer_id: &str,
    ) -> Result<Option<BillingCustomer>> {
        let sql = "select * from \"billingCustomers\" where \"provider\" = $1 and \"providerCustomerId\" = $2";
        self.find(sql, &params![provider.as_str(), provider_customer_id]).await
    }

    pub async fn clear_stale_confirmed_ips(&self) -> Result<()> {
        let sql = "update \"billingCustomers\" set \"confirmedIp\" = $1, \"confirmedIpAt\" = $2 \
             where \"confirmedIpAt\" <= $3";
        let stale = JsDate(self.ctx.now().millis() - IP_CONFIRMATION_MS);
        self.db.query(sql, &[SqlParam::Null, SqlParam::Null, stale.into()]).await.map(|_| ())
    }

    pub async fn mark_checkout_closed(&self, id: &str) -> Result<()> {
        let sql = "update \"billingCheckouts\" set \"expiresAt\" = $1 where \"id\" = $2";
        self.db.query(sql, &params![self.ctx.now(), id]).await.map(|_| ())
    }

    pub async fn update_confirmed_ip(
        &self,
        user_id: &str,
        #[js(null)] confirmed_ip: Option<&str>,
    ) -> Result<UpdateResult> {
        let sql = "update \"billingCustomers\" set \"confirmedIp\" = $1, \"confirmedIpAt\" = $2 where \"userId\" = $3";
        self.db.query(sql, &params![confirmed_ip, self.ctx.now(), user_id]).await.map(|updated| updated.into())
    }
}
