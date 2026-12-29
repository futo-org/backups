use std::collections::HashSet;

use backups_shared::email::{EmailMessage, EmailRepository, EmailSendOptions, EmailSendResult, sign_unsubscribe_token};
use backups_shared::features::{FeatureFlagDefinition, feature_flag_by_key, stages_granting};
use component::{Ctx, Error, FromJs, Maybe, Model, Result, component};
use emails::{
    EmailMarketing, EmailVariables, MarkdownEmailInput, MarkdownEmailTemplate, compile_markdown_email,
    uses_invite_variables,
};
use futures::future::try_join_all;
use indexmap::map::Entry;
use indexmap::{IndexMap, IndexSet};
use js_compat::utf16::to_lower_case;
use js_compat::{JsDate, JsObject, locale_compare, number_to_string, trim};
use telemetry::LoggerRepository;

use crate::dto::auth::AuthDto;
use crate::dto::email::{
    EmailAudience, EmailAudienceResponseDto, EmailCampaignCreateRequestDto, EmailCampaignListQueryDto,
    EmailCampaignRecipientListQueryDto, EmailCampaignSendRequestDto, EmailCampaignStage, EmailCampaignStatus,
    EmailCategory, EmailDraftRequestDto, EmailPreviewRequestDto, EmailPreviewResponseDto, EmailRecipient,
    EmailSuppressionCreateRequestDto, EmailSuppressionListQueryDto, EmailSuppressionReason, EmailTestRequestDto,
};
use crate::env::Env;
use crate::repositories::email_audience::{AudienceMember, EmailAudienceRepository, Recipient};
use crate::repositories::email_campaign::{
    EmailCampaignDraft, EmailCampaignQuery, EmailCampaignRecipientQuery, EmailCampaignRepository,
    EmailCampaignWithCounts, FailedRecipient, FinalizedDraft, ListedRecipient, NewEmailCampaign, PendingRecipient,
    RecipientBatch, SentRecipient,
};
use crate::repositories::email_suppression::{EmailSuppressionQuery, EmailSuppressionRepository};
use crate::schema::tables::email_suppression::EmailSuppression;
use crate::utils::invite_code::invite_url;
use crate::utils::js::join_url;
use crate::utils::pagination::{CursorPage, resolve_limit};

const SEND_BATCH_SIZE: f64 = 100.0;
const AUDIENCE_SAMPLE_SIZE: usize = 100;
const SAMPLE_INVITE_CODE: &str = "SAMPLE0000";
const LEASE_SECONDS: f64 = 120.0;
const SCHEDULER_BATCH: f64 = 10.0;
const MAX_SCHEDULE_AHEAD_MS: i64 = 366 * 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, Model)]
pub struct CampaignWithStatus {
    #[model(flatten)]
    pub row: EmailCampaignWithCounts,
    pub status: EmailCampaignStatus,
}

#[derive(Clone, Debug, Model)]
pub struct EmailCampaignResponse {
    pub campaign: CampaignWithStatus,
}

#[derive(Clone, Debug, Model)]
pub struct EmailSuppressionResponse {
    pub suppression: EmailSuppression,
}

impl From<EmailCampaignWithCounts> for CampaignWithStatus {
    fn from(row: EmailCampaignWithCounts) -> Self {
        Self { status: status_of(&row), row }
    }
}

struct Addressee<'a> {
    email: &'a str,
    name: &'a str,
    invite_code: Option<&'a str>,
}

impl<'a> From<&'a PendingRecipient> for Addressee<'a> {
    fn from(recipient: &'a PendingRecipient) -> Self {
        Self { email: &recipient.email, name: &recipient.name, invite_code: recipient.invite_code.as_deref() }
    }
}

struct EmailContent<'a> {
    subject: &'a str,
    markdown: &'a str,
    preview: Option<&'a str>,
}

impl EmailContent<'_> {
    fn input(&self, marketing: Option<EmailMarketing>) -> MarkdownEmailInput {
        MarkdownEmailInput {
            subject: self.subject.to_owned(),
            markdown: self.markdown.to_owned(),
            preview: non_empty(self.preview).map(str::to_owned),
            marketing,
        }
    }

    fn uses_invite_variables(&self) -> bool {
        uses_invite_variables(&self.input(None))
    }
}

impl<'a> From<&'a EmailCampaignWithCounts> for EmailContent<'a> {
    fn from(row: &'a EmailCampaignWithCounts) -> Self {
        Self { subject: &row.subject, markdown: &row.markdown, preview: row.preview.as_deref() }
    }
}

struct ResolvedRecipients {
    recipients: Vec<Recipient>,
    suppressed_count: usize,
}

fn non_empty(text: Option<&str>) -> Option<&str> {
    text.filter(|text| !text.is_empty())
}

fn has_invite(recipient: &Recipient) -> bool {
    non_empty(recipient.invite_code.as_deref()).is_some()
}

fn sender(auth: &AuthDto) -> &str {
    auth.email.as_deref().unwrap_or(&auth.sub)
}

const fn suppressed_for(category: EmailCategory) -> &'static [EmailSuppressionReason] {
    use EmailSuppressionReason::{Bounced, Complained, Unsubscribed};
    match category {
        EmailCategory::Marketing => &[Unsubscribed, Complained, Bounced],
        EmailCategory::Transactional => &[Bounced],
    }
}

/// Anything else (network errors, 5xx, 409 idempotency conflicts, unparseable replies) may have been
/// accepted by Resend, so the batch keeps its idempotency key and a retry cannot deliver it twice.
fn is_definitive_rejection(error_code: f64) -> bool {
    (400.0..500.0).contains(&error_code) && error_code != 409.0 && error_code != 429.0
}

fn status_of(row: &EmailCampaignWithCounts) -> EmailCampaignStatus {
    match row.stage {
        EmailCampaignStage::Draft => EmailCampaignStatus::Draft,
        _ if row.leased => EmailCampaignStatus::Sending,
        EmailCampaignStage::Scheduled => EmailCampaignStatus::Scheduled,
        EmailCampaignStage::Dispatched if row.completed_at.is_none() => EmailCampaignStatus::Interrupted,
        EmailCampaignStage::Dispatched if row.failed_count > 0.0 => EmailCampaignStatus::Partial,
        EmailCampaignStage::Dispatched => EmailCampaignStatus::Sent,
    }
}

fn unknown_campaign(id: &str) -> Error {
    Error::not_found(format!("Email campaign {id} not found"))
}

fn requested_flags(audience: &EmailAudience) -> Result<Vec<&'static FeatureFlagDefinition>> {
    let find = |key: &String| {
        feature_flag_by_key(key).ok_or_else(|| Error::bad_request(format!("Unknown feature flag: {key}")))
    };
    audience.feature_flags.iter().map(find).collect()
}

fn merge_members(members: impl Iterator<Item = AudienceMember>) -> IndexMap<String, AudienceMember> {
    let mut merged = IndexMap::new();
    for member in members {
        match merged.entry(to_lower_case(&member.email)) {
            Entry::Vacant(entry) => drop(entry.insert(member)),
            Entry::Occupied(mut entry) if entry.get().user_id.is_none() && member.user_id.is_some() => {
                entry.insert(member);
            }
            Entry::Occupied(_) => {}
        }
    }
    merged
}

fn outcomes(
    recipients: &[PendingRecipient],
    results: Vec<EmailSendResult>,
) -> (Vec<SentRecipient>, Vec<FailedRecipient>) {
    let (mut sent, mut failed) = (Vec::new(), Vec::new());
    for (recipient, EmailSendResult { error_code, message, .. }) in recipients.iter().zip(results) {
        let id = recipient.id.clone();
        if error_code == 0.0 {
            sent.push(SentRecipient { id, provider_message_id: message });
        } else {
            let error = format!("{}: {message}", number_to_string(error_code));
            failed.push(FailedRecipient { id, error, keep_batch: !is_definitive_rejection(error_code) });
        }
    }
    (sent, failed)
}

fn delivered_invite_codes(recipients: &[PendingRecipient], sent: &[SentRecipient]) -> Vec<String> {
    let sent: HashSet<&str> = sent.iter().map(|recipient| recipient.id.as_str()).collect();
    let delivered = recipients.iter().filter(|recipient| sent.contains(recipient.id.as_str()));
    delivered.filter_map(|recipient| non_empty(recipient.invite_code.as_deref())).map(str::to_owned).collect()
}

#[component]
pub struct EmailService {
    ctx: Ctx,
    campaigns: EmailCampaignRepository,
    audience: EmailAudienceRepository,
    suppressions: EmailSuppressionRepository,
    email: EmailRepository,
    logger: LoggerRepository,
}

#[component]
impl EmailService {
    pub fn new(
        ctx: Ctx,
        campaigns: EmailCampaignRepository,
        audience: EmailAudienceRepository,
        suppressions: EmailSuppressionRepository,
        email: EmailRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, campaigns, audience, suppressions, email, logger }
    }

    pub async fn preview(&self, dto: &EmailPreviewRequestDto) -> Result<EmailPreviewResponseDto> {
        let content = EmailContent { subject: &dto.subject, markdown: &dto.markdown, preview: dto.preview.as_deref() };
        let template = self.compile(&content, dto.category)?;
        let (email, name) = match &dto.recipient {
            Some(recipient) => (recipient.email.as_str(), recipient.name.as_str()),
            None => ("ada@example.com", "Ada Lovelace"),
        };
        let addressee = Addressee { email, name, invite_code: Some(SAMPLE_INVITE_CODE) };
        let rendered = template.render(&self.variables(dto.category, &addressee)?);
        Ok(EmailPreviewResponseDto { subject: rendered.subject, html: rendered.html_body, text: rendered.text_body })
    }

    pub async fn send_test(&self, dto: &EmailTestRequestDto) -> Result<()> {
        self.require_unsubscribe_secret(dto.category)?;
        let content = EmailContent { subject: &dto.subject, markdown: &dto.markdown, preview: dto.preview.as_deref() };
        let template = self.compile(&content, dto.category)?;
        let addressee = Addressee {
            email: &dto.to,
            name: dto.name.as_deref().unwrap_or_default(),
            invite_code: Some(SAMPLE_INVITE_CODE),
        };
        self.email.send(self.message(dto.category, &template, &addressee)?, EmailSendOptions::default()).await
    }

    pub async fn resolve_audience(
        &self,
        audience: &EmailAudience,
        category: EmailCategory,
    ) -> Result<EmailAudienceResponseDto> {
        let ResolvedRecipients { mut recipients, suppressed_count } =
            self.resolve_recipients(audience, category).await?;
        let count = recipients.len() as f64;
        let without_invite_count = recipients.iter().filter(|recipient| !has_invite(recipient)).count() as f64;
        recipients.truncate(AUDIENCE_SAMPLE_SIZE);
        let describe =
            |Recipient { email, name, user_id, invite_code }| EmailRecipient { email, name, user_id, invite_code };
        Ok(EmailAudienceResponseDto {
            count,
            suppressed_count: suppressed_count as f64,
            without_invite_count,
            sample: recipients.into_iter().map(describe).collect(),
        })
    }

    pub async fn create_campaign(
        &self,
        auth: &AuthDto,
        dto: EmailCampaignCreateRequestDto,
    ) -> Result<EmailCampaignResponse> {
        self.require_unsubscribe_secret(dto.category)?;
        let scheduled_at = self.valid_scheduled_at(dto.scheduled_at)?;
        let content = EmailContent { subject: &dto.subject, markdown: &dto.markdown, preview: dto.preview.as_deref() };
        let recipients =
            self.confirmed_recipients(&content, &dto.audience, dto.category, dto.expected_recipient_count).await?;

        let campaign = NewEmailCampaign {
            stage: stage_for(scheduled_at),
            scheduled_at: Maybe::or_null(scheduled_at),
            started_at: Maybe::or_null(scheduled_at.is_none().then(|| self.ctx.now())),
            category: Some(dto.category),
            subject: dto.subject,
            markdown: dto.markdown,
            preview: dto.preview.filter(|preview| !preview.is_empty()),
            audience: dto.audience,
            created_by: sender(auth).to_owned(),
            recipient_count: recipients.len() as f64,
        };
        let id = self.campaigns.create(campaign, &recipients).await?;
        if scheduled_at.is_none() {
            self.start_now(&id).await?;
        }
        self.campaign_response(&id).await
    }

    pub async fn save_draft(
        &self,
        auth: &AuthDto,
        dto: EmailDraftRequestDto,
        #[js(optional)] id: Option<&str>,
    ) -> Result<EmailCampaignResponse> {
        let EmailDraftRequestDto { subject, markdown, preview, category, audience } = dto;
        let preview = preview.filter(|preview| !preview.is_empty());
        let Some(id) = id else {
            let campaign = NewEmailCampaign {
                stage: EmailCampaignStage::Draft,
                scheduled_at: Maybe::Absent,
                started_at: Maybe::Absent,
                category,
                subject,
                markdown,
                preview,
                audience,
                created_by: sender(auth).to_owned(),
                recipient_count: 0.0,
            };
            let created = self.campaigns.create(campaign, &[]).await?;
            return self.campaign_response(&created).await;
        };
        let draft = EmailCampaignDraft {
            subject: subject.into(),
            markdown: markdown.into(),
            preview: Maybe::or_null(preview),
            category: Maybe::or_null(category),
            audience: audience.into(),
        };
        if !self.campaigns.update_draft(id, draft).await? {
            self.campaign(id).await?;
            return Err(Error::conflict("Only drafts can be edited"));
        }
        self.campaign_response(id).await
    }

    pub async fn send_draft(&self, id: &str, dto: &EmailCampaignSendRequestDto) -> Result<EmailCampaignResponse> {
        let draft = self.campaigns.get(id).await?.ok_or_else(|| unknown_campaign(id))?;
        if draft.stage != EmailCampaignStage::Draft {
            return Err(Error::conflict("Only drafts can be sent"));
        }
        let Some(category) = draft.category else {
            return Err(Error::bad_request("Choose whether this email is transactional or marketing"));
        };
        if trim(&draft.subject).is_empty() || trim(&draft.markdown).is_empty() {
            return Err(Error::bad_request("Add a subject and a message before sending"));
        }
        self.require_unsubscribe_secret(category)?;
        let scheduled_at = self.valid_scheduled_at(dto.scheduled_at)?;
        let audience = EmailAudience::from_js(draft.audience.clone().into())?;
        let recipients =
            self.confirmed_recipients(&(&draft).into(), &audience, category, dto.expected_recipient_count).await?;

        let next = FinalizedDraft { stage: stage_for(scheduled_at), scheduled_at, revision: draft.revision };
        if !self.campaigns.finalize_draft(id, &recipients, next).await? {
            return Err(Error::conflict("The draft changed while it was being sent"));
        }
        if scheduled_at.is_none() {
            self.start_now(id).await?;
        }
        self.campaign_response(id).await
    }

    pub async fn unschedule_campaign(&self, id: &str) -> Result<EmailCampaignResponse> {
        if !self.campaigns.unschedule(id).await? {
            self.campaign(id).await?;
            return Err(Error::conflict("Only scheduled campaigns that have not started sending can be unscheduled"));
        }
        self.campaign_response(id).await
    }

    pub async fn delete_campaign(&self, id: &str) -> Result<()> {
        if !self.campaigns.delete_unsent(id).await? {
            self.campaign(id).await?;
            return Err(Error::conflict("Only drafts and scheduled campaigns that have not started can be deleted"));
        }
        Ok(())
    }

    pub async fn run_due_campaigns(&self) -> Result<()> {
        for id in self.campaigns.due_scheduled(SCHEDULER_BATCH).await? {
            let Some(lease) = self.claim(&id).await? else {
                continue;
            };
            if self.campaigns.mark_dispatched(&id).await? {
                self.run_in_background(&id, lease);
            } else {
                self.campaigns.release(&id, &lease).await?;
            }
        }
        Ok(())
    }

    pub async fn list_campaigns(&self, query: &EmailCampaignListQueryDto) -> Result<CursorPage<CampaignWithStatus>> {
        let limit = resolve_limit(query.limit.as_deref());
        let query = EmailCampaignQuery { cursor: query.cursor.clone(), limit, stage: query.stage };
        let CursorPage { items, next_cursor } = self.campaigns.list(query).await?;
        Ok(CursorPage { items: items.into_iter().map(Into::into).collect(), next_cursor })
    }

    pub async fn get_campaign(&self, id: &str) -> Result<EmailCampaignResponse> {
        self.campaign_response(id).await
    }

    pub async fn list_recipients(
        &self,
        id: &str,
        query: &EmailCampaignRecipientListQueryDto,
    ) -> Result<CursorPage<ListedRecipient>> {
        self.campaign(id).await?;
        let limit = resolve_limit(query.limit.as_deref());
        let query = EmailCampaignRecipientQuery { cursor: query.cursor.clone(), limit, status: query.status };
        self.campaigns.list_recipients(id, query).await
    }

    pub async fn retry_campaign(&self, id: &str) -> Result<EmailCampaignResponse> {
        let CampaignWithStatus { row, status } = self.campaign(id).await?;
        if matches!(status, EmailCampaignStatus::Draft | EmailCampaignStatus::Scheduled) {
            return Err(Error::conflict("Only campaigns that have started sending can be retried"));
        }
        if row.pending_count == 0.0 && row.failed_count == 0.0 {
            return Err(Error::conflict("Every recipient already received the campaign"));
        }
        if let Some(category) = row.category {
            self.require_unsubscribe_secret(category)?;
        }
        let lease = match status {
            EmailCampaignStatus::Sending => None,
            _ => self.claim(id).await?,
        };
        let lease = lease.ok_or_else(|| Error::conflict("The campaign is still sending"))?;

        if let Err(error) = self.campaigns.requeue_failed(id).await {
            self.campaigns.release(id, &lease).await?;
            return Err(error);
        }
        self.run_in_background(id, lease);
        self.campaign_response(id).await
    }

    pub async fn list_suppressions(
        &self,
        query: &EmailSuppressionListQueryDto,
    ) -> Result<CursorPage<EmailSuppression>> {
        let limit = resolve_limit(query.limit.as_deref());
        let q = non_empty(query.q.as_deref()).map(str::to_owned);
        self.suppressions.list(EmailSuppressionQuery { cursor: query.cursor.clone(), limit, q }).await
    }

    pub async fn add_suppression(
        &self,
        auth: &AuthDto,
        dto: &EmailSuppressionCreateRequestDto,
    ) -> Result<EmailSuppressionResponse> {
        let source = format!("admin:{}", sender(auth));
        let detail = Maybe::or_null(dto.detail.clone());
        let suppression = self.suppressions.add(&dto.email, dto.reason, &source, detail).await?;
        Ok(EmailSuppressionResponse { suppression })
    }

    pub async fn remove_suppression(&self, id: &str) -> Result<()> {
        if !self.suppressions.delete(id).await? {
            return Err(Error::not_found(format!("Email suppression {id} not found")));
        }
        Ok(())
    }

    pub async fn dispatch(&self, id: &str) -> Result<()> {
        match self.claim(id).await? {
            Some(lease) => self.run(id, &lease).await,
            None => Ok(()),
        }
    }

    async fn claim(&self, id: &str) -> Result<Option<String>> {
        self.campaigns.claim(id, LEASE_SECONDS).await
    }

    async fn run(&self, id: &str, lease: &str) -> Result<()> {
        let sent = self.send_pending(id, lease).await;
        self.campaigns.release(id, lease).await?;
        sent
    }

    async fn start_now(&self, id: &str) -> Result<()> {
        if let Some(lease) = self.claim(id).await? {
            self.run_in_background(id, lease);
        }
        Ok(())
    }

    async fn confirmed_recipients(
        &self,
        content: &EmailContent<'_>,
        audience: &EmailAudience,
        category: EmailCategory,
        expected: f64,
    ) -> Result<Vec<Recipient>> {
        let ResolvedRecipients { recipients, .. } = self.resolve_recipients(audience, category).await?;
        if recipients.is_empty() {
            return Err(Error::bad_request("The audience has no recipients"));
        }
        let without_invite = recipients.iter().filter(|recipient| !has_invite(recipient)).count();
        if content.uses_invite_variables() && without_invite > 0 {
            return Err(Error::bad_request(format!(
                "{without_invite} recipient(s) have no unused allowlist invite, so their invite code or button \
                 would be empty"
            )));
        }
        if recipients.len() as f64 != expected {
            return Err(Error::conflict(format!(
                "The audience now resolves to {} recipients, not the {} confirmed",
                recipients.len(),
                number_to_string(expected)
            )));
        }
        Ok(recipients)
    }

    async fn send_pending(&self, id: &str, lease: &str) -> Result<()> {
        const NO_SECRET: &str =
            "EMAIL_UNSUBSCRIBE_SECRET is unset; not sending a marketing campaign without unsubscribe links";
        const LEASE_LOST: &str = "Lost the email campaign lease; another dispatcher took over";
        let Some(campaign) = self.campaigns.get(id).await? else {
            return Ok(());
        };
        let Some(category) = campaign.category.filter(|_| campaign.stage == EmailCampaignStage::Dispatched) else {
            return Ok(());
        };
        let subject = || JsObject::new().with("campaignId", id);
        if category == EmailCategory::Marketing && self.unsubscribe_secret().is_none() {
            self.logger.error(subject().into(), Some(NO_SECRET.into()));
            return Ok(());
        }
        let content = EmailContent::from(&campaign);
        let template = self.compile(&content, category)?;
        let delivers_invites = content.uses_invite_variables();

        loop {
            if !self.campaigns.renew(id, lease, LEASE_SECONDS).await? {
                self.logger.warn(subject().into(), Some(LEASE_LOST.into()));
                return Ok(());
            }
            let batch = self.campaigns.next_batch(id, SEND_BATCH_SIZE, suppressed_for(category)).await?;
            let Some(RecipientBatch { key, recipients }) = batch else {
                break;
            };

            let messages = recipients
                .iter()
                .map(|recipient| self.message(category, &template, &recipient.into()))
                .collect::<Result<_>>()?;
            let options =
                EmailSendOptions { idempotency_key: Some(format!("campaign-{id}/{key}")), ..Default::default() };
            let (sent, failed) = outcomes(&recipients, self.email.send_batch(messages, options).await?);
            let delivered = match delivers_invites {
                true => delivered_invite_codes(&recipients, &sent),
                false => Vec::new(),
            };
            self.campaigns.record_outcomes(&sent, &failed, Some(&delivered)).await?;
        }

        self.campaigns.complete(id).await
    }

    fn run_in_background(&self, id: &str, lease: String) {
        let (service, id) = (self.clone(), id.to_owned());
        self.ctx.spawn(async move {
            if let Err(error) = service.run(&id, &lease).await {
                service.logger.error(error.into(), Some(format!("Email campaign {id} stopped sending").into()));
            }
        });
    }

    async fn campaign(&self, id: &str) -> Result<CampaignWithStatus> {
        self.campaigns.get(id).await?.map(Into::into).ok_or_else(|| unknown_campaign(id))
    }

    async fn campaign_response(&self, id: &str) -> Result<EmailCampaignResponse> {
        Ok(EmailCampaignResponse { campaign: self.campaign(id).await? })
    }

    fn valid_scheduled_at(&self, scheduled_at: Option<JsDate>) -> Result<Option<JsDate>> {
        let Some(at) = scheduled_at else {
            return Ok(None);
        };
        let ahead = at.millis() - self.ctx.now().millis();
        if ahead <= 0 {
            return Err(Error::bad_request("Pick a send time in the future"));
        }
        if ahead > MAX_SCHEDULE_AHEAD_MS {
            return Err(Error::bad_request("Campaigns can be scheduled at most a year ahead"));
        }
        Ok(scheduled_at)
    }

    fn compile(&self, content: &EmailContent, category: EmailCategory) -> Result<MarkdownEmailTemplate> {
        let marketing = (category == EmailCategory::Marketing).then(|| EmailMarketing {
            postal_address: Some(Env::new(&self.ctx).email_postal_address()).filter(|address| !address.is_empty()),
        });
        compile_markdown_email(&content.input(marketing))
    }

    fn unsubscribe_secret(&self) -> Option<String> {
        Some(Env::new(&self.ctx).email_unsubscribe_secret()).filter(|secret| !secret.is_empty())
    }

    fn require_unsubscribe_secret(&self, category: EmailCategory) -> Result<()> {
        if category == EmailCategory::Marketing && self.unsubscribe_secret().is_none() {
            return Err(Error::not_implemented(
                "Marketing email needs EMAIL_UNSUBSCRIBE_SECRET to sign unsubscribe links",
            ));
        }
        Ok(())
    }

    fn unsubscribe_url(&self, email: &str, secret: &str) -> Result<String> {
        let mut url = join_url(&Env::new(&self.ctx).web_base_url(), "/api/email/unsubscribe")?;
        url.set_search_param("token", &sign_unsubscribe_token(email, secret));
        Ok(url.href().to_owned())
    }

    fn variables(&self, category: EmailCategory, addressee: &Addressee) -> Result<EmailVariables> {
        let invite_code = non_empty(addressee.invite_code);
        let secret = self.unsubscribe_secret().filter(|_| category == EmailCategory::Marketing);
        Ok(EmailVariables {
            name: addressee.name.to_owned(),
            email: addressee.email.to_owned(),
            invite_code: invite_code.map(str::to_owned),
            invite_url: invite_code.map(|code| invite_url(&self.ctx, code)).transpose()?,
            unsubscribe_url: secret.map(|secret| self.unsubscribe_url(addressee.email, &secret)).transpose()?,
        })
    }

    fn message(
        &self,
        category: EmailCategory,
        template: &MarkdownEmailTemplate,
        addressee: &Addressee,
    ) -> Result<EmailMessage> {
        let variables = self.variables(category, addressee)?;
        let rendered = template.render(&variables);
        let headers = variables.unsubscribe_url.map(|url| {
            JsObject::new()
                .with("List-Unsubscribe", format!("<{url}>"))
                .with("List-Unsubscribe-Post", "List-Unsubscribe=One-Click")
        });
        Ok(EmailMessage {
            to: addressee.email.to_owned(),
            subject: rendered.subject,
            html_body: rendered.html_body,
            text_body: rendered.text_body,
            tag: Some(format!("broadcast-{}", category.as_str())),
            headers,
        })
    }

    async fn resolve_recipients(
        &self,
        audience: &EmailAudience,
        category: EmailCategory,
    ) -> Result<ResolvedRecipients> {
        let flags = requested_flags(audience)?;
        let emails: Vec<String> =
            audience.emails.iter().map(|email| to_lower_case(email)).collect::<IndexSet<_>>().into_iter().collect();

        let members = self.selected_members(audience, &flags, &emails).await?;
        let unmatched = emails.into_iter().map(|email| AudienceMember {
            email,
            name: String::new(),
            user_id: None,
            rest: Default::default(),
        });
        let members = merge_members(members.into_iter().chain(unmatched));

        let addresses: Vec<String> = members.keys().cloned().collect();
        let (suppressed, mut invite_codes) = futures::try_join!(
            self.suppressions.suppressed_among(&addresses, suppressed_for(category)),
            self.audience.pending_invite_codes(&addresses),
        )?;
        let suppressed_count = suppressed.len();
        let mut recipients: Vec<Recipient> = members
            .into_iter()
            .filter(|(email, _)| !suppressed.contains(email))
            .map(|(email, member)| Recipient {
                invite_code: invite_codes.swap_remove(&email),
                email,
                name: member.name,
                user_id: member.user_id,
            })
            .collect();
        recipients.sort_by(|left, right| locale_compare(&left.email, &right.email));
        Ok(ResolvedRecipients { recipients, suppressed_count })
    }

    async fn selected_members(
        &self,
        audience: &EmailAudience,
        flags: &[&FeatureFlagDefinition],
        emails: &[String],
    ) -> Result<Vec<AudienceMember>> {
        let include_disabled = audience.include_disabled;
        let all_users = async {
            match audience.all_users {
                true => self.audience.all_users(include_disabled).await,
                false => Ok(Vec::new()),
            }
        };
        let with_flag = |flag: &&FeatureFlagDefinition| {
            let stages: Vec<String> = stages_granting(flag.stage.as_str()).iter().copied().map(String::from).collect();
            let (key, default) = (flag.key, flag.default);
            async move { self.audience.users_with_flag(key, default, &stages, include_disabled).await }
        };
        let with_connection_types = async {
            match audience.connection_types.is_empty() {
                true => Ok(Vec::new()),
                false => self.audience.users_with_connection_types(&audience.connection_types, include_disabled).await,
            }
        };
        let allowlist_pending = async {
            match audience.allowlist_pending {
                true => self.audience.allowlist_pending().await,
                false => Ok(Vec::new()),
            }
        };

        let (all, by_id, by_email, flagged, connected, allowlisted) = futures::try_join!(
            all_users,
            self.audience.users_by_ids(&audience.user_ids),
            self.audience.users_by_emails(emails),
            try_join_all(flags.iter().map(with_flag)),
            with_connection_types,
            allowlist_pending,
        )?;
        let groups = [all, by_id, by_email].into_iter().chain(flagged).chain([connected, allowlisted]);
        Ok(groups.flatten().collect())
    }
}

fn stage_for(scheduled_at: Option<JsDate>) -> EmailCampaignStage {
    match scheduled_at {
        Some(_) => EmailCampaignStage::Scheduled,
        None => EmailCampaignStage::Dispatched,
    }
}
