use std::collections::HashMap;

use backups_shared::email::{EmailMessage, EmailRepository, EmailSendOptions};
use component::{Ctx, Error, Maybe, Model, Result, component};
use emails::{InviteEmailProps, render_invite_email};
use js_compat::JsObject;
use js_compat::utf16::to_lower_case;
use telemetry::LoggerRepository;

use crate::dto::admin::allowlist::{
    AllowlistAddRequestDto, AllowlistInviteBatchRequestDto, AllowlistInviteRequestDto, AllowlistListQueryDto,
};
use crate::repositories::user_allowlist::{
    AllowlistEntryUpdate, AllowlistListOptions, NewAllowlistEntry, UserAllowlistRepository,
};
use crate::schema::tables::user_allowlist::UserAllowlist;
use crate::utils::database::is_unique_violation;
use crate::utils::invite_code::{generate_invite_code, invite_page};
use crate::utils::pagination::{CursorPage, resolve_limit};

#[derive(Clone, Debug, Model)]
pub struct AllowlistEntryResponse {
    pub entry: UserAllowlist,
}

#[derive(Clone, Debug, Model)]
pub struct AllowlistEntriesResponse {
    pub items: Vec<UserAllowlist>,
}

fn invited() -> AllowlistEntryUpdate {
    AllowlistEntryUpdate { invited: true.into(), ..AllowlistEntryUpdate::default() }
}

fn address_awaiting_invite(entry: &UserAllowlist) -> Option<&str> {
    entry.email.as_deref().filter(|email| !email.is_empty() && entry.invite_email_sent_at.is_none())
}

#[component]
pub struct AllowlistService {
    ctx: Ctx,
    allowlist: UserAllowlistRepository,
    email: EmailRepository,
    logger: LoggerRepository,
}

#[component]
impl AllowlistService {
    pub fn new(ctx: Ctx, allowlist: UserAllowlistRepository, email: EmailRepository, logger: LoggerRepository) -> Self {
        Self { ctx, allowlist, email, logger }
    }

    pub async fn list(&self, query: &AllowlistListQueryDto) -> Result<CursorPage<UserAllowlist>> {
        let limit = resolve_limit(query.limit.as_deref());
        self.allowlist.list(AllowlistListOptions { cursor: query.cursor.clone(), limit }).await
    }

    pub async fn add(&self, dto: &AllowlistAddRequestDto) -> Result<AllowlistEntryResponse> {
        let email = to_lower_case(&dto.email);
        if self.allowlist.get_by_email(&email).await?.is_some() {
            return Err(Error::conflict("Email is already on the allowlist"));
        }
        let entry = self.create_entry(&email, !dto.staged.unwrap_or_default()).await?;
        Ok(AllowlistEntryResponse { entry })
    }

    pub async fn remove(&self, email: &str) -> Result<()> {
        match self.allowlist.delete_by_email(&to_lower_case(email)).await? {
            Some(_) => Ok(()),
            None => Err(Error::not_found("Email is not on the allowlist")),
        }
    }

    pub async fn invite(&self, dto: &AllowlistInviteRequestDto) -> Result<AllowlistEntriesResponse> {
        let mut items = Vec::with_capacity(dto.emails.len());
        for email in &dto.emails {
            let email = to_lower_case(email);
            items.push(match self.allowlist.get_by_email(&email).await? {
                None => self.create_entry(&email, true).await?,
                Some(existing) if existing.invited => existing,
                Some(existing) => self.allowlist.update(&existing.id, invited()).await?,
            });
        }
        Ok(AllowlistEntriesResponse { items: self.send_invite_emails(items).await? })
    }

    pub async fn invite_batch(&self, dto: &AllowlistInviteBatchRequestDto) -> Result<AllowlistEntriesResponse> {
        let staged = self.allowlist.oldest_staged(dto.count).await?;
        let mut items = Vec::with_capacity(staged.len());
        for entry in staged {
            items.push(self.allowlist.update(&entry.id, invited()).await?);
        }
        Ok(AllowlistEntriesResponse { items: self.send_invite_emails(items).await? })
    }

    async fn send_invite_emails(&self, items: Vec<UserAllowlist>) -> Result<Vec<UserAllowlist>> {
        let pending: Vec<&UserAllowlist> =
            items.iter().filter(|entry| address_awaiting_invite(entry).is_some()).collect();
        if pending.is_empty() {
            return Ok(items);
        }

        let messages = pending.iter().map(|entry| self.invite_message(entry)).collect::<Result<_>>()?;
        let results = match self.email.send_batch(messages, EmailSendOptions::default()).await {
            Ok(results) => results,
            Err(error) => {
                self.logger.error(error.into(), Some("Failed to send invite emails".into()));
                return Ok(items);
            }
        };

        let mut updated = HashMap::new();
        for (entry, result) in pending.into_iter().zip(results) {
            if result.error_code == 0.0 {
                let sent = AllowlistEntryUpdate { invite_email_sent_at: self.ctx.now().into(), ..Default::default() };
                updated.insert(entry.id.clone(), self.allowlist.update(&entry.id, sent).await?);
            } else {
                let fields = JsObject::new().with("email", entry.email.as_deref()).with("errorCode", result.error_code);
                self.logger.warn(fields.into(), Some(format!("Invite email rejected: {}", result.message).into()));
            }
        }
        Ok(items.into_iter().map(|entry| updated.get(&entry.id).cloned().unwrap_or(entry)).collect())
    }

    fn invite_message(&self, entry: &UserAllowlist) -> Result<EmailMessage> {
        let invite_url = invite_page(&self.ctx)?.href().to_owned();
        let email = render_invite_email(&InviteEmailProps { invite_code: entry.invite_code.clone(), invite_url });
        Ok(EmailMessage {
            to: entry.email.clone().unwrap_or_default(),
            subject: email.subject,
            html_body: email.html_body,
            text_body: email.text_body,
            tag: Some("invite".into()),
            headers: None,
        })
    }

    // Two of the ~50 bit codes colliding is so unlikely that one retry is enough.
    async fn create_entry(&self, email: &str, invited: bool) -> Result<UserAllowlist> {
        match self.allowlist.create(self.new_entry(email, invited)).await {
            Err(error) if is_unique_violation(&error) => self.allowlist.create(self.new_entry(email, invited)).await,
            created => created,
        }
    }

    fn new_entry(&self, email: &str, invited: bool) -> NewAllowlistEntry {
        NewAllowlistEntry {
            email: Maybe::Value(email.to_owned()),
            invite_code: generate_invite_code(&self.ctx),
            invited: invited.into(),
            ..NewAllowlistEntry::default()
        }
    }
}
