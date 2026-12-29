use backups_shared::storage_grant::{StorageTerms, is_storage_upgrade};
use component::{Ctx, Error, FromJs, Model, Rest, Result, Row, ToJs, component, js_function};
use db::{Columns, Db, Sql, SqlParam, params};
use js_compat::{JsDate, JsObject, JsValue};

use crate::dto::storage_offer::{StorageOfferCreateDto, StorageOfferMemberDto, StorageOfferUpdateDto};
use crate::repositories::storage_credit::{IssuedCredit, NewStorageCredit, issue_credit};
use crate::schema::tables::storage_credit::StorageCreditSource;
use crate::schema::tables::storage_offer::{StorageOffer, StorageOfferEdit};
use crate::utils::js;
use crate::utils::rows::RowsExt;

const GRANTS_CHANGED: &str = "Eligible grants changed. Review the offer again.";

#[derive(Clone, Debug, Model, PartialEq, Row)]
pub struct LinkedUser {
    pub id: String,
    pub email: String,
    pub disabled: bool,
}

#[derive(Clone, Debug, Model)]
#[model(tag = "status", rename_all = "snake_case")]
pub enum StorageOfferClaimResult {
    Closed,
    LinkChanged,
    Ineligible,
    AlreadyClaimed,
    AlreadyGranted,
    LinkRequired,
    Disabled,
    OfferChanged,
    Available {
        offer: Box<StorageOffer>,
        user: LinkedUser,
    },
    Claimed {
        #[model(undefined)]
        entitlement_id: Option<String>,
        #[model(undefined)]
        credit_id: Option<String>,
    },
}

#[derive(Clone, Debug, Model, Row)]
pub struct StorageOfferWithClaimCount {
    pub id: String,
    pub name: String,
    pub role_ids: Vec<String>,
    pub discord_user_ids: Vec<String>,
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
    pub email_template: Option<String>,
    pub created_by: String,
    pub created_at: JsDate,
    pub closed_at: Option<JsDate>,
    pub closed_by: Option<String>,
    pub edit_history: Option<JsObject>,
    pub is_credit: bool,
    pub credit_expires_at: Option<JsDate>,
    pub claim_count: JsValue,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct ClosedStorageOffer {
    pub id: String,
}

#[derive(Clone, Debug, Model, Row)]
pub struct StorageOfferClaimDetail {
    pub entitlement_id: Option<String>,
    pub credit_id: Option<String>,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub discord_user_id: String,
    pub claimed_at: JsDate,
    pub revoked_at: Option<JsDate>,
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: Option<bool>,
    pub keep_minimum: Option<bool>,
    pub ends_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Row)]
pub struct DueStorageOfferEmail {
    pub id: String,
    pub email_attempts: f64,
}

#[derive(Clone, Debug)]
pub enum StorageOfferEmailRecipient {
    Credit(CreditEmailRecipient),
    Entitlement(EntitlementEmailRecipient),
}

impl ToJs for StorageOfferEmailRecipient {
    fn to_js(&self) -> JsValue {
        match self {
            Self::Credit(recipient) => recipient.to_js(),
            Self::Entitlement(recipient) => recipient.to_js(),
        }
    }
}

impl FromJs for StorageOfferEmailRecipient {
    fn from_js(value: JsValue) -> Result<Self> {
        match value.get("isCredit").and_then(JsValue::as_bool) {
            Some(true) => CreditEmailRecipient::from_js(value).map(Self::Credit),
            _ => EntitlementEmailRecipient::from_js(value).map(Self::Entitlement),
        }
    }
}

#[derive(Clone, Debug, Model)]
pub struct CreditEmailRecipient {
    #[model(flatten)]
    pub credit: CreditOfClaim,
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub is_credit: bool,
}

#[derive(Clone, Debug, Model, Row)]
pub struct CreditOfClaim {
    pub user_id: String,
    pub email: String,
    pub disabled: bool,
    pub id: String,
    pub megabyte_months: JsValue,
    pub ends_at: Option<JsDate>,
    pub email_template: Option<String>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct EntitlementEmailRecipient {
    pub user_id: String,
    pub email: String,
    pub disabled: bool,
    pub email_template: Option<String>,
    pub id: String,
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
}

#[derive(Row)]
struct GrantRow {
    id: String,
    free_gigabytes: Option<f64>,
    ends_at: Option<JsDate>,
    requires_subscription: bool,
    keep_minimum: bool,
}

#[derive(Row)]
struct ClaimRow {
    discord_user_id: String,
    user_id: Option<String>,
    revoked_at: Option<JsDate>,
    credit_revoked_at: Option<JsDate>,
}

#[js_function]
pub fn revision(offer: &StorageOffer) -> Result<f64> {
    revision_after(offer.edit_history.as_ref())
}

pub fn revision_after(history: Option<&JsObject>) -> Result<f64> {
    let Some(history) = history else {
        return Ok(1.0);
    };
    let entries = history.get("entries").unwrap_or(&JsValue::Undefined);
    js::property(entries, "length")?;
    Ok(entries.as_array().map_or(f64::NAN, |entries| entries.len() as f64 + 1.0))
}

#[js_function]
pub fn is_open(offer: Option<&StorageOffer>, now: JsDate) -> bool {
    offer.is_some_and(|offer| {
        offer.closed_at.is_none()
            && offer.credit_expires_at.is_none_or(|expires_at| expires_at > now)
            && offer.ends_at.is_none_or(|ends_at| ends_at > now)
    })
}

#[component]
pub struct StorageOfferRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl StorageOfferRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create(&self, created_by: &str, dto: StorageOfferCreateDto) -> Result<StorageOffer> {
        let mut sql = Sql::insert_into("storageOffers", |columns| {
            set_fields(columns, OfferTerms::from(dto));
            columns.set("createdBy", created_by);
        });
        sql.push(" returning *");
        self.db.run(&sql).await?.take_first_or_throw()
    }

    pub async fn update(
        &self,
        id: &str,
        changed_by: &str,
        dto: StorageOfferUpdateDto,
    ) -> Result<StorageOfferWithClaimCount> {
        let (next, expected) = split_update(dto);
        self.db.transaction(|db| self.update_within(db, id, changed_by, OfferTerms::from(next), expected)).await
    }

    async fn update_within(
        &self,
        db: Db,
        id: &str,
        changed_by: &str,
        next: OfferTerms,
        expected: Expected,
    ) -> Result<StorageOfferWithClaimCount> {
        let found = db.query("select * from \"storageOffers\" where \"id\" = $1 for update", &[id.into()]).await?;
        let current: Option<StorageOffer> = found.take_first()?;
        let current = current.ok_or_else(|| Error::not_found("Storage offer not found"))?;
        if revision(&current)? != expected.revision {
            return Err(Error::conflict("Offer changed. Reload and review the latest terms."));
        }
        let upgrades = expected.upgrade_count != 0.0;
        if next.is_credit != current.is_credit || (current.is_credit && upgrades) {
            return Err(Error::bad_request("Credit offers can only change the terms of future credits"));
        }
        if next.credit_expires_at.is_some_and(|expires_at| expires_at <= self.ctx.now()) {
            return Err(Error::bad_request("Choose a future credit expiry"));
        }
        let changed_fields = changed_fields(&current, &next);
        if changed_fields.is_empty() {
            return Err(Error::bad_request("No changes to save"));
        }
        let count = "select count(*) as \"count\" from \"storageOfferClaims\" where \"offerId\" = $1";
        let claim_count = db.query(count, &[id.into()]).await?.count()?;
        if claim_count != expected.claim_count {
            return Err(Error::conflict("Claim count changed. Review the offer again."));
        }
        let next_terms = terms(&next.offer);
        if upgrades && !is_storage_upgrade(&offer_terms(&current), &next_terms) {
            return Err(Error::bad_request(
                "Existing grants can only receive an increase or extension with the same subscription terms",
            ));
        }
        let grants = if upgrades { lock_grants(&db, id).await? } else { Vec::new() };
        let now = self.ctx.now();
        if !is_open(Some(&current), now) {
            return Err(Error::conflict("This offer is no longer open"));
        }
        if next.offer.ends_at.is_some_and(|ends_at| ends_at <= now) {
            return Err(Error::bad_request("Choose an end date in the future"));
        }
        let ids: Vec<String> = grants
            .into_iter()
            .filter(|grant| grant.ends_at.is_none_or(|ends_at| ends_at > now))
            .filter(|grant| is_storage_upgrade(&grant_terms(grant), &next_terms))
            .map(|grant| grant.id)
            .collect();
        if ids.len() as f64 != expected.upgrade_count {
            return Err(Error::conflict(GRANTS_CHANGED));
        }
        if !ids.is_empty() {
            upgrade_grants(&db, &ids, &next.offer, id, expected.revision, changed_by, now).await?;
        }
        keep_email_template(&db, id, &current, &next.offer).await?;
        let edit = StorageOfferEdit {
            changed_by: changed_by.to_owned(),
            changed_at: now.to_iso_string(),
            upgraded: ids.len() as f64,
            changed_fields,
            name: current.name.clone(),
            is_credit: current.is_credit,
            credit_expires_at: current.credit_expires_at.map(JsDate::to_iso_string),
            free_gigabytes: current.free_gigabytes,
            requires_subscription: current.requires_subscription,
            keep_minimum: current.keep_minimum,
            ends_at: current.ends_at.map(JsDate::to_iso_string),
        };
        let history = edits(current.edit_history.as_ref()).iter().cloned().chain([edit.into_js()]).collect::<Vec<_>>();
        let history = SqlParam::json(&JsObject::from_iter([("entries", JsValue::from(history))]).into())?;
        let mut sql = Sql::update("storageOffers", |columns| {
            set_fields(columns, next);
            columns.set("editHistory", history);
        });
        sql.filter_eq("id", id).push(" returning *");
        let mut saved = db.run(&sql).await?.first_or_throw()?.into_object();
        saved.insert("claimCount", claim_count);
        FromJs::from_js(saved.into())
    }

    pub async fn list(&self) -> Result<Vec<StorageOfferWithClaimCount>> {
        let sql = "select \"storageOffers\".*, count(\"storageOfferClaims\".\"id\") as \"claimCount\" \
             from \"storageOffers\" \
             left join \"storageOfferClaims\" on \"storageOfferClaims\".\"offerId\" = \"storageOffers\".\"id\" \
             group by \"storageOffers\".\"id\" order by \"storageOffers\".\"createdAt\" desc";
        self.db.query(sql, &[]).await?.collect()
    }

    pub async fn get(&self, id: &str) -> Result<Option<StorageOffer>> {
        find_offer(&self.db, "select * from \"storageOffers\" where \"id\" = $1", id).await
    }

    pub async fn close(&self, closed_by: &str, id: &str) -> Result<Option<ClosedStorageOffer>> {
        let sql = "update \"storageOffers\" set \"closedAt\" = $1, \"closedBy\" = $2 \
             where \"id\" = $3 and \"closedAt\" is null returning \"id\"";
        let closed = self.db.query(sql, &params![self.ctx.now(), closed_by, id]).await?;
        closed.take_first()
    }

    pub async fn claims(&self, id: &str) -> Result<Vec<StorageOfferClaimDetail>> {
        const CLAIMS: &str = "select \"storageOfferClaims\".\"entitlementId\", \"storageOfferClaims\".\"creditId\", \
             \"storageOfferClaims\".\"userId\", \"users\".\"email\", \"storageOfferClaims\".\"discordUserId\", \
             \"storageOfferClaims\".\"claimedAt\", \
             coalesce(credit.\"revokedAt\",\"billingEntitlements\".\"revokedAt\") as \"revokedAt\", \
             coalesce((credit.\"megabyteMonths\"/1000)::integer,\"billingEntitlements\".\"freeGigabytes\") \
             as \"freeGigabytes\", \"billingEntitlements\".\"requiresSubscription\", \
             \"billingEntitlements\".\"keepMinimum\", \
             coalesce(credit.\"endsAt\",\"billingEntitlements\".\"endsAt\") as \"endsAt\" \
             from \"storageOfferClaims\" left join \"billingEntitlements\" \
             on \"billingEntitlements\".\"id\" = \"storageOfferClaims\".\"entitlementId\" \
             left join \"users\" on \"users\".\"id\" = \"storageOfferClaims\".\"userId\" \
             left join \"storageCredits\" as \"credit\" on \"credit\".\"id\" = \"storageOfferClaims\".\"creditId\" \
             where \"storageOfferClaims\".\"offerId\" = $1 order by \"storageOfferClaims\".\"claimedAt\" desc";
        self.db.query(CLAIMS, &[id.into()]).await?.collect()
    }

    pub async fn due_emails(&self, now: JsDate) -> Result<Vec<DueStorageOfferEmail>> {
        let sql = "select \"id\", \"emailAttempts\" from \"storageOfferClaims\" \
             where \"emailDueAt\" <= $1 order by \"emailDueAt\" limit $2";
        self.db.query(sql, &params![now, 50]).await?.collect()
    }

    pub async fn email_recipient(&self, id: &str, now: JsDate) -> Result<Option<StorageOfferEmailRecipient>> {
        if let Some(credit) = find_credit_of_claim(&self.db, id, now).await? {
            let recipient = CreditEmailRecipient {
                free_gigabytes: js::to_number(&credit.megabyte_months) / 1000.0,
                credit,
                requires_subscription: false,
                keep_minimum: false,
                is_credit: true,
            };
            return Ok(Some(StorageOfferEmailRecipient::Credit(recipient)));
        }
        const RECIPIENT: &str = "select \"users\".\"id\" as \"userId\", \"users\".\"email\", \"users\".\"disabled\", \
             coalesce(\"claim\".\"emailTemplate\", \"offer\".\"emailTemplate\") as \"emailTemplate\", \
             coalesce((select \"previous\".\"entitlementId\" from \"storageOfferGrantHistory\" as \"previous\" \
             where \"previous\".\"claimId\" = \"claim\".\"id\" order by \"previous\".\"revision\" limit $1), \
             \"grant\".\"id\") as \"id\", \"grant\".\"freeGigabytes\", \"grant\".\"requiresSubscription\", \
             \"grant\".\"keepMinimum\", \"grant\".\"endsAt\" from \"storageOfferClaims\" as \"claim\" \
             inner join \"storageOffers\" as \"offer\" on \"offer\".\"id\" = \"claim\".\"offerId\" \
             inner join \"billingEntitlements\" as \"grant\" on \"grant\".\"id\" = \"claim\".\"entitlementId\" \
             inner join \"users\" on \"users\".\"id\" = \"grant\".\"userId\" where \"claim\".\"id\" = $2 \
             and \"grant\".\"revokedAt\" is null and (\"grant\".\"endsAt\" is null or \"grant\".\"endsAt\" > $3)";
        let found = self.db.query(RECIPIENT, &params![1, id, now]).await?;
        Ok(found.take_first()?.map(StorageOfferEmailRecipient::Entitlement))
    }

    pub async fn record_email_attempt(&self, id: &str, #[js(null)] next_attempt: Option<JsDate>) -> Result<()> {
        let sql = "update \"storageOfferClaims\" set \"emailDueAt\" = $1, \"emailAttempts\" = \"emailAttempts\" + $2 \
             where \"id\" = $3";
        self.db.query(sql, &params![next_attempt, 1, id]).await.map(|_| ())
    }

    pub async fn preview(
        &self,
        id: &str,
        member: &StorageOfferMemberDto,
        #[js(optional)] db: Option<&Db>,
        #[js(optional)] expected_user_id: Option<&str>,
    ) -> Result<StorageOfferClaimResult> {
        let db = db.unwrap_or(&self.db);
        let locking = db.is_transaction();
        let sql = if locking {
            "select * from \"storageOffers\" where \"id\" = $1 for update"
        } else {
            "select * from \"storageOffers\" where \"id\" = $1"
        };
        let offer = find_offer(db, sql, id).await?;
        let now = self.ctx.now();
        let Some(offer) = offer.filter(|offer| is_open(Some(offer), now)) else {
            return Ok(StorageOfferClaimResult::Closed);
        };
        if !is_eligible(&offer, member) {
            return Ok(StorageOfferClaimResult::Ineligible);
        }
        let user = find_linked_user(db, &member.discord_user_id, locking).await?;
        let expected_user_id = expected_user_id.filter(|expected| !expected.is_empty());
        if let (Some(user), Some(expected)) = (&user, expected_user_id)
            && user.id != expected
        {
            return Ok(StorageOfferClaimResult::LinkChanged);
        }
        if let Some(claimed) = find_claim(db, id, &member.discord_user_id, user.as_ref()).await? {
            let same_grant = user.is_some_and(|user| claimed.user_id == Some(user.id))
                && claimed.discord_user_id == member.discord_user_id
                && claimed.revoked_at.is_none()
                && claimed.credit_revoked_at.is_none();
            return Ok(match same_grant {
                true => StorageOfferClaimResult::AlreadyGranted,
                false => StorageOfferClaimResult::AlreadyClaimed,
            });
        }
        Ok(match user {
            None => StorageOfferClaimResult::LinkRequired,
            Some(user) if user.disabled => StorageOfferClaimResult::Disabled,
            Some(user) => StorageOfferClaimResult::Available { offer: Box::new(offer), user },
        })
    }

    pub async fn claim(
        &self,
        id: &str,
        member: &StorageOfferMemberDto,
        expected_user_id: &str,
        #[js(optional)] expected_revision: Option<f64>,
    ) -> Result<StorageOfferClaimResult> {
        let expected_revision = expected_revision.unwrap_or(1.0);
        self.db
            .transaction(|db| async move {
                let (offer, user) = match self.preview(id, member, Some(&db), Some(expected_user_id)).await? {
                    StorageOfferClaimResult::Available { offer, user } => (offer, user),
                    refused => return Ok(refused),
                };
                let created_at = self.ctx.now();
                if !is_open(Some(&offer), created_at) {
                    return Ok(StorageOfferClaimResult::Closed);
                }
                if revision(&offer)? != expected_revision {
                    return Ok(StorageOfferClaimResult::OfferChanged);
                }
                let (entitlement_id, credit_id) = match offer.is_credit {
                    true => (None, Some(credit_offer(&db, &offer, &user, created_at).await?)),
                    false => (Some(grant_offer(&db, &offer, &user, created_at).await?), None),
                };
                let sql = "insert into \"storageOfferClaims\" (\"offerId\", \"discordUserId\", \"userId\", \
                     \"entitlementId\", \"creditId\", \"claimedAt\", \"emailTemplate\", \"emailDueAt\") \
                     values ($1, $2, $3, $4, $5, $6, $7, $8)";
                let email_due_at = has_email(&offer).then_some(created_at);
                let params = params![
                    &offer.id,
                    &member.discord_user_id,
                    user.id,
                    entitlement_id.as_deref(),
                    credit_id.as_deref(),
                    created_at,
                    offer.email_template,
                    email_due_at,
                ];
                db.query(sql, &params).await?;
                Ok(StorageOfferClaimResult::Claimed { entitlement_id, credit_id })
            })
            .await
    }
}

struct Expected {
    revision: f64,
    claim_count: f64,
    upgrade_count: f64,
}

fn split_update(dto: StorageOfferUpdateDto) -> (StorageOfferCreateDto, Expected) {
    let expected = Expected {
        revision: dto.expected_revision,
        claim_count: dto.expected_claim_count,
        upgrade_count: dto.upgrade_count,
    };
    let fields = StorageOfferCreateDto {
        is_credit: dto.is_credit,
        credit_expires_at: dto.credit_expires_at,
        name: dto.name,
        free_gigabytes: dto.free_gigabytes,
        requires_subscription: dto.requires_subscription,
        keep_minimum: dto.keep_minimum,
        ends_at: dto.ends_at,
        role_ids: dto.role_ids,
        discord_user_ids: dto.discord_user_ids,
        email_template: dto.email_template,
    };
    (fields, expected)
}

struct OfferTerms {
    offer: StorageOfferCreateDto,
    is_credit: bool,
    credit_expires_at: Option<JsDate>,
}

impl From<StorageOfferCreateDto> for OfferTerms {
    fn from(dto: StorageOfferCreateDto) -> Self {
        Self {
            is_credit: dto.is_credit.value().unwrap_or(false),
            credit_expires_at: dto.credit_expires_at.value(),
            offer: StorageOfferCreateDto {
                role_ids: js::unique(dto.role_ids),
                discord_user_ids: js::unique(dto.discord_user_ids),
                ..dto
            },
        }
    }
}

fn set_fields(columns: &mut Columns, next: OfferTerms) {
    let OfferTerms { offer, is_credit, credit_expires_at } = next;
    if !offer.is_credit.is_absent() {
        columns.set("isCredit", is_credit);
    }
    if !offer.credit_expires_at.is_absent() {
        columns.set("creditExpiresAt", credit_expires_at);
    }
    columns.set("name", offer.name);
    columns.set("freeGigabytes", offer.free_gigabytes);
    columns.set("requiresSubscription", offer.requires_subscription);
    columns.set("keepMinimum", offer.keep_minimum);
    columns.set("endsAt", offer.ends_at);
    columns.set("roleIds", SqlParam::array(offer.role_ids));
    columns.set("discordUserIds", SqlParam::array(offer.discord_user_ids));
    columns.set("emailTemplate", offer.email_template);
    columns.set("isCredit", is_credit);
    columns.set("creditExpiresAt", credit_expires_at);
}

pub fn edits(history: Option<&JsObject>) -> &[JsValue] {
    let entries = history.and_then(|history| history.get("entries"));
    entries.and_then(JsValue::as_array).unwrap_or_default()
}

fn has_email(offer: &StorageOffer) -> bool {
    offer.email_template.as_ref().is_some_and(|template| !template.is_empty())
}

fn changed_fields(current: &StorageOffer, next: &OfferTerms) -> Vec<String> {
    let OfferTerms { offer: next, is_credit, credit_expires_at } = next;
    let credit_fields = [
        ("isCredit", current.is_credit != *is_credit, next.is_credit.is_absent()),
        ("creditExpiresAt", current.credit_expires_at != *credit_expires_at, next.credit_expires_at.is_absent()),
    ];
    let credit_fields = |absent: bool| {
        let fields = credit_fields.into_iter().filter(move |(.., is_absent)| *is_absent == absent);
        fields.map(|(name, changed, _)| (name, changed))
    };
    let fields = [
        ("name", current.name != next.name),
        ("freeGigabytes", current.free_gigabytes != next.free_gigabytes),
        ("requiresSubscription", current.requires_subscription != next.requires_subscription),
        ("keepMinimum", current.keep_minimum != next.keep_minimum),
        ("endsAt", current.ends_at != next.ends_at),
        ("roleIds", current.role_ids != next.role_ids),
        ("discordUserIds", current.discord_user_ids != next.discord_user_ids),
        ("emailTemplate", current.email_template != next.email_template),
    ];
    let fields = credit_fields(false).chain(fields).chain(credit_fields(true));
    fields.filter(|(_, changed)| *changed).map(|(name, _)| name.to_owned()).collect()
}

fn terms(offer: &StorageOfferCreateDto) -> StorageTerms {
    StorageTerms {
        free_gigabytes: Some(offer.free_gigabytes),
        requires_subscription: Some(offer.requires_subscription),
        keep_minimum: Some(offer.keep_minimum),
        ends_at: offer.ends_at,
    }
}

fn offer_terms(offer: &StorageOffer) -> StorageTerms {
    StorageTerms {
        free_gigabytes: Some(offer.free_gigabytes),
        requires_subscription: Some(offer.requires_subscription),
        keep_minimum: Some(offer.keep_minimum),
        ends_at: offer.ends_at,
    }
}

fn grant_terms(grant: &GrantRow) -> StorageTerms {
    StorageTerms {
        free_gigabytes: grant.free_gigabytes,
        requires_subscription: Some(grant.requires_subscription),
        keep_minimum: Some(grant.keep_minimum),
        ends_at: grant.ends_at,
    }
}

fn is_eligible(offer: &StorageOffer, member: &StorageOfferMemberDto) -> bool {
    offer.discord_user_ids.contains(&member.discord_user_id)
        || member.role_ids.iter().any(|role| offer.role_ids.contains(role))
}

async fn find_offer(db: &Db, sql: &str, id: &str) -> Result<Option<StorageOffer>> {
    db.query(sql, &[id.into()]).await?.take_first()
}

async fn find_linked_user(db: &Db, discord_user_id: &str, locking: bool) -> Result<Option<LinkedUser>> {
    let mut sql = Sql::new(
        "select \"users\".\"id\", \"users\".\"email\", \"users\".\"disabled\" from \"discordLinks\" \
         inner join \"users\" on \"users\".\"id\" = \"discordLinks\".\"userId\"",
    );
    sql.filter_eq("discordLinks.discordUserId", discord_user_id);
    if locking {
        sql.push(" for share");
    }
    db.run(&sql).await?.take_first()
}

async fn find_claim(
    db: &Db,
    offer_id: &str,
    discord_user_id: &str,
    user: Option<&LinkedUser>,
) -> Result<Option<ClaimRow>> {
    let mut sql = Sql::new(
        "select \"storageOfferClaims\".\"discordUserId\", \"storageOfferClaims\".\"userId\", \
         \"grant\".\"revokedAt\", \"credit\".\"revokedAt\" as \"creditRevokedAt\" \
         from \"storageOfferClaims\" left join \"billingEntitlements\" as \"grant\" \
         on \"grant\".\"id\" = \"storageOfferClaims\".\"entitlementId\" \
         left join \"storageCredits\" as \"credit\" on \"credit\".\"id\" = \"storageOfferClaims\".\"creditId\"",
    );
    sql.filter_eq("offerId", offer_id);
    match user {
        Some(user) => {
            sql.filter().push("(\"discordUserId\" = ").bind(discord_user_id);
            sql.push(" or \"storageOfferClaims\".\"userId\" = ").bind(&user.id).push(")");
        }
        None => {
            sql.filter_eq("discordUserId", discord_user_id);
        }
    }
    db.run(&sql).await?.take_first()
}

async fn find_credit_of_claim(db: &Db, claim_id: &str, now: JsDate) -> Result<Option<CreditOfClaim>> {
    const CREDIT: &str = "select \"users\".\"id\" as \"userId\", \"users\".\"email\", \"users\".\"disabled\", \
         \"credit\".\"id\", \"credit\".\"megabyteMonths\", \"credit\".\"endsAt\", \"claim\".\"emailTemplate\" \
         from \"storageOfferClaims\" as \"claim\" \
         inner join \"storageCredits\" as \"credit\" on \"credit\".\"id\" = \"claim\".\"creditId\" \
         inner join \"users\" on \"users\".\"id\" = \"credit\".\"userId\" where \"claim\".\"id\" = $1 \
         and \"credit\".\"revokedAt\" is null and (\"credit\".\"endsAt\" is null or \"credit\".\"endsAt\" > $2)";
    db.query(CREDIT, &params![claim_id, now]).await?.take_first()
}

async fn credit_offer(db: &Db, offer: &StorageOffer, user: &LinkedUser, created_at: JsDate) -> Result<String> {
    let credit = NewStorageCredit {
        user_id: user.id.clone(),
        source: StorageCreditSource::Offer,
        reference: format!("{}/{}", offer.id, user.id),
        megabyte_months: offer.free_gigabytes * 1000.0,
        reason: format!("Discord offer: {}", offer.name),
        created_by: offer.created_by.clone(),
        created_at,
        ends_at: offer.credit_expires_at,
    };
    let IssuedCredit { credit, .. } = issue_credit(db, credit).await?;
    Ok(credit.id)
}

async fn grant_offer(db: &Db, offer: &StorageOffer, user: &LinkedUser, created_at: JsDate) -> Result<String> {
    let sql = "insert into \"billingEntitlements\" (\"userId\", \"freeGigabytes\", \"requiresSubscription\", \
         \"keepMinimum\", \"endsAt\", \"reason\", \"createdBy\", \"createdAt\") \
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning \"id\"";
    let params = params![
        &user.id,
        offer.free_gigabytes,
        offer.requires_subscription,
        offer.keep_minimum,
        offer.ends_at,
        format!("Discord offer: {}", offer.name),
        &offer.created_by,
        created_at,
    ];
    let mut created = db.query(sql, &params).await?.first_or_throw()?;
    FromJs::from_js(created.take("id").unwrap_or_default())
}

async fn lock_grants(db: &Db, offer_id: &str) -> Result<Vec<GrantRow>> {
    let sql = "select \"grant\".\"id\", \"grant\".\"freeGigabytes\", \"grant\".\"endsAt\", \
         \"grant\".\"requiresSubscription\", \"grant\".\"keepMinimum\" from \"storageOfferClaims\" as \"claim\" \
         inner join \"billingEntitlements\" as \"grant\" on \"grant\".\"id\" = \"claim\".\"entitlementId\" \
         where \"claim\".\"offerId\" = $1 and \"grant\".\"userId\" = \"claim\".\"userId\" \
         and \"grant\".\"revokedAt\" is null order by \"grant\".\"id\" for update";
    db.query(sql, &[offer_id.into()]).await?.collect()
}

async fn keep_email_template(
    db: &Db,
    offer_id: &str,
    current: &StorageOffer,
    next: &StorageOfferCreateDto,
) -> Result<()> {
    if !has_email(current) || current.email_template == next.email_template {
        return Ok(());
    }
    let sql = "update \"storageOfferClaims\" set \"emailTemplate\" = $1 \
         where \"offerId\" = $2 and \"emailDueAt\" is not null and \"emailTemplate\" is null";
    db.query(sql, &params![current.email_template.as_deref(), offer_id]).await.map(|_| ())
}

async fn upgrade_grants(
    db: &Db,
    ids: &[String],
    next: &StorageOfferCreateDto,
    offer_id: &str,
    version: f64,
    changed_by: &str,
    now: JsDate,
) -> Result<()> {
    const RECORD_HISTORY: &str = r#"INSERT INTO "storageOfferGrantHistory" ("claimId", "entitlementId", "revision")
      SELECT id, "entitlementId", $1 FROM "storageOfferClaims"
      WHERE "offerId" = $2 AND "entitlementId" = ANY($3::uuid[])"#;
    const REPLACE_GRANTS: &str = r#"
      WITH ended AS (
        UPDATE "billingEntitlements"
        SET "revokedAt" = $1, "revokedBy" = $2
        WHERE id = ANY($3::uuid[]) AND "revokedAt" IS NULL
        RETURNING "userId", "requiresSubscription", "keepMinimum"
      ), grants AS (
        INSERT INTO "billingEntitlements"
          ("userId", "freeGigabytes", "requiresSubscription", "keepMinimum", "endsAt", reason, "createdAt", "createdBy")
        SELECT "userId", $4, "requiresSubscription", "keepMinimum", $5,
          $6, $7, $8
        FROM ended
        RETURNING id, "userId"
      )
      UPDATE "storageOfferClaims" AS claim SET "entitlementId" = grants.id
      FROM grants WHERE claim."userId" = grants."userId" AND claim."offerId" = $9
        AND claim."entitlementId" = ANY($10::uuid[])
      RETURNING claim.id
    "#;
    let grants = SqlParam::array(ids);
    db.query(RECORD_HISTORY, &params![version, offer_id, grants.clone()]).await?;
    let params = params![
        now,
        changed_by,
        grants.clone(),
        next.free_gigabytes,
        next.ends_at,
        format!("Discord offer: {}", next.name),
        now,
        changed_by,
        offer_id,
        grants,
    ];
    let replaced = db.query(REPLACE_GRANTS, &params).await?.rows.len();
    if replaced == ids.len() { Ok(()) } else { Err(Error::conflict(GRANTS_CHANGED)) }
}
