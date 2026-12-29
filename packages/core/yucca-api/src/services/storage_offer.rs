use backups_shared::logger::LoggerRepository;
use backups_shared::storage_grant::{StorageGrant, StorageGrantTemplate, storage_grant_message};
use component::{Ctx, Error, Result, ToJs, component};
use js_compat::{JsDate, JsObject, JsValue, number_to_string, utf16};

use crate::dto::storage_offer::{
    StorageOfferClaimDto, StorageOfferClaimed, StorageOfferClaimsDto, StorageOfferCreateDto, StorageOfferDto,
    StorageOfferListDto, StorageOfferMemberDto, StorageOfferUpdateDto,
};
use crate::repositories::billing_account::BillingAccountRepository;
use crate::repositories::storage_offer::{
    StorageOfferClaimResult, StorageOfferRepository, edits, is_open, revision, revision_after,
};
use crate::schema::tables::storage_offer::StorageOffer;
use crate::services::billing::BillingService;

fn status(name: &str) -> JsObject {
    JsObject::new().with("status", name)
}

fn describe(answer: JsObject, offer: &StorageOffer, family_member: bool) -> JsValue {
    let thank_you = offer.email_template.as_deref() == Some(StorageGrantTemplate::ThankYou.as_str());
    let template = if thank_you { StorageGrantTemplate::ThankYou } else { StorageGrantTemplate::Generic };
    let grant = StorageGrant {
        is_credit: offer.is_credit,
        free_gigabytes: Some(offer.free_gigabytes),
        requires_subscription: offer.requires_subscription,
        keep_minimum: offer.keep_minimum,
        ends_at: if offer.is_credit { offer.credit_expires_at } else { offer.ends_at },
    };
    let message = storage_grant_message(template, &grant, family_member);
    answer
        .with("allowance", message.allowance)
        .with("terms", message.terms)
        .with("expires", message.expires)
        .with("familyNotice", message.family_notice)
        .with("note", message.note)
        .with("thankYou", thank_you)
        .with("keepMinimum", offer.keep_minimum)
        .into()
}

fn mask(email: &str) -> String {
    let mut parts = email.split('@');
    let local = parts.next().unwrap_or_default();
    format!("{}•••@{}", utf16::slice(local, 0, Some(2)), parts.next().unwrap_or("undefined"))
}

#[component]
pub struct StorageOfferService {
    ctx: Ctx,
    offers: StorageOfferRepository,
    accounts: BillingAccountRepository,
    billing: BillingService,
    logger: LoggerRepository,
}

#[component]
impl StorageOfferService {
    pub fn new(
        ctx: Ctx,
        offers: StorageOfferRepository,
        accounts: BillingAccountRepository,
        billing: BillingService,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, offers, accounts, billing, logger }
    }

    pub async fn create(&self, created_by: &str, dto: StorageOfferCreateDto) -> Result<StorageOfferDto> {
        let is_past = |date: Option<JsDate>| date.is_some_and(|date| date <= self.ctx.now());
        if is_past(dto.ends_at) || is_past(dto.credit_expires_at.value()) {
            return Err(Error::bad_request("Choose an end date in the future"));
        }
        let offer = self.offers.create(created_by, dto).await?;
        self.logger.info(&format!("Storage offer {} created by {created_by}", offer.id));
        offer.try_into()
    }

    pub async fn update(&self, changed_by: &str, id: &str, dto: StorageOfferUpdateDto) -> Result<StorageOfferDto> {
        let upgraded = number_to_string(dto.upgrade_count);
        let offer = self.offers.update(id, changed_by, dto).await?;
        let revision = number_to_string(revision_after(offer.edit_history.as_ref())?);
        self.logger.info(&format!(
            "Storage offer {id} edited by {changed_by} at revision {revision}, upgraded {upgraded} grants"
        ));
        offer.try_into()
    }

    pub async fn list(&self) -> Result<StorageOfferListDto> {
        let offers = self.offers.list().await?;
        Ok(StorageOfferListDto { offers: offers.into_iter().map(StorageOfferDto::try_from).collect::<Result<_>>()? })
    }

    pub async fn claims(&self, id: &str) -> Result<StorageOfferClaimsDto> {
        let Some(offer) = self.offers.get(id).await? else {
            return Err(Error::not_found("Storage offer not found"));
        };
        let rows = self.offers.claims(id).await?;
        let user_ids: Vec<String> =
            rows.iter().filter_map(|row| row.user_id.clone()).filter(|user_id| !user_id.is_empty()).collect();
        let usage = self.accounts.sum_stored_bytes_by_owner(&user_ids).await?;
        let with_usage = |row| {
            let StorageOfferClaimed { user_id, .. } = &row;
            let owner = user_id.as_ref().filter(|user_id| !user_id.is_empty());
            let stored_bytes = owner.map(|user_id| usage.get(user_id).copied().unwrap_or(0.0));
            StorageOfferClaimed { stored_bytes, ..row }
        };
        Ok(StorageOfferClaimsDto {
            history: edits(offer.edit_history.as_ref()).to_vec(),
            claims: rows.into_iter().map(StorageOfferClaimed::from).map(with_usage).collect(),
        })
    }

    pub async fn close(&self, closed_by: &str, id: &str) -> Result<()> {
        if self.offers.close(closed_by, id).await?.is_none() {
            return Err(Error::conflict("This offer is no longer open"));
        }
        self.logger.info(&format!("Storage offer {id} closed by {closed_by}"));
        Ok(())
    }

    pub async fn announcement(&self, id: &str) -> Result<JsValue> {
        Ok(match self.offers.get(id).await? {
            None => status("not_found").into(),
            Some(offer) if is_open(Some(&offer), self.ctx.now()) => describe(status("open"), &offer, false),
            Some(_) => status("closed").into(),
        })
    }

    pub async fn preview(&self, id: &str, member: &StorageOfferMemberDto) -> Result<JsValue> {
        let (offer, user) = match self.offers.preview(id, member, None, None).await? {
            StorageOfferClaimResult::Available { offer, user } => (offer, user),
            refused => return Ok(refused.into_js()),
        };
        let family_member = self.billing.get_payer_id(&user.id).await? != user.id;
        let answer = status("available")
            .with("revision", revision(&offer)?)
            .with("userId", user.id)
            .with("account", mask(&user.email));
        Ok(describe(answer, &offer, family_member))
    }

    pub async fn claim(&self, id: &str, member: &StorageOfferClaimDto) -> Result<JsValue> {
        let expected_revision = member.expected_revision.value();
        let result = self.offers.claim(id, &member.member()?, &member.expected_user_id, expected_revision).await?;
        let StorageOfferClaimResult::Claimed { entitlement_id, credit_id } = result else {
            return Ok(result.into_js());
        };
        let reward = entitlement_id.or(credit_id).unwrap_or_else(|| "undefined".to_owned());
        self.logger.info(&format!("Storage offer {id} claimed as reward {reward}"));
        Ok(status("claimed").into())
    }
}
