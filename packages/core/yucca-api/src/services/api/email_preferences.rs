use backups_shared::email::verify_unsubscribe_token;
use backups_shared::logger::LoggerRepository;
use bytes::Bytes;
use component::{Ctx, Error, Maybe, Result, component};
use js_compat::{JsObject, json_parse};

use crate::dto::api::email::{EmailSubscriptionDto, ResendBounce, parse_resend_webhook_event};
use crate::env::{ApiEnv, Env};
use crate::repositories::email_suppression::EmailSuppressionRepository;
use crate::schema::tables::email_suppression::EmailSuppressionReason;
use crate::utils::js::from_js_error;
use crate::utils::svix::{SvixHeaders, verify_svix_signature};

const WEBHOOK: &str = "resend-webhook";

#[component]
pub struct EmailPreferencesService {
    ctx: Ctx,
    suppressions: EmailSuppressionRepository,
    logger: LoggerRepository,
}

#[component]
impl EmailPreferencesService {
    pub fn new(ctx: Ctx, suppressions: EmailSuppressionRepository, logger: LoggerRepository) -> Self {
        Self { ctx, suppressions, logger }
    }

    pub async fn get_subscription(&self, token: &str) -> Result<EmailSubscriptionDto> {
        let email = self.email_for(token)?;
        let reasons = self.suppressions.reasons(&email).await?;
        Ok(EmailSubscriptionDto {
            email,
            subscribed: reasons.is_empty(),
            bounced: reasons.contains(&EmailSuppressionReason::Bounced),
        })
    }

    pub async fn unsubscribe(&self, token: &str, source: &str) -> Result<()> {
        let email = self.email_for(token)?;
        self.suppressions.add(&email, EmailSuppressionReason::Unsubscribed, source, Maybe::Absent).await?;
        Ok(())
    }

    pub async fn resubscribe(&self, token: &str) -> Result<()> {
        let reasons = [EmailSuppressionReason::Unsubscribed, EmailSuppressionReason::Complained];
        self.suppressions.remove(&self.email_for(token)?, &reasons).await
    }

    pub async fn handle_resend_webhook(&self, headers: SvixHeaders, raw_body: Option<Bytes>) -> Result<()> {
        let secret = ApiEnv::new(&self.ctx).resend_webhook_secret();
        if secret.is_empty() {
            return Err(Error::http_without_message("NotFoundException", 404, "Not Found"));
        }
        let signed = raw_body.filter(|body| verify_svix_signature(&self.ctx, &headers, body, &secret, None));
        let raw_body = signed.ok_or_else(|| Error::unauthorized_with("Invalid webhook signature"))?;

        let body = json_parse(&String::from_utf8_lossy(&raw_body)).map_err(from_js_error)?;
        let event = parse_resend_webhook_event(body)?;
        let data = event.data.unwrap_or_default();
        let recipients = data.to.unwrap_or_default();
        match (event.kind.as_str(), data.bounce) {
            ("email.complained", _) => {
                self.suppress(&recipients, EmailSuppressionReason::Complained, &Maybe::Absent).await?;
            }
            ("email.bounced", Some(ResendBounce { kind: Some(kind), message })) if kind == "Permanent" => {
                self.suppress(&recipients, EmailSuppressionReason::Bounced, &Maybe::or_null(message)).await?;
            }
            _ => return Ok(()),
        }
        let fields = JsObject::new().with("type", event.kind).with("count", recipients.len() as f64);
        self.logger.info_fields(fields, Some("Recorded email suppressions from Resend"));
        Ok(())
    }

    async fn suppress(
        &self,
        recipients: &[String],
        reason: EmailSuppressionReason,
        detail: &Maybe<String>,
    ) -> Result<()> {
        for email in recipients {
            self.suppressions.add(email, reason, WEBHOOK, detail.clone()).await?;
        }
        Ok(())
    }

    fn email_for(&self, token: &str) -> Result<String> {
        let secret = Env::new(&self.ctx).email_unsubscribe_secret();
        if secret.is_empty() {
            return Err(Error::not_found("Email preferences are not configured"));
        }
        verify_unsubscribe_token(token, &secret)
            .filter(|email| !email.is_empty())
            .ok_or_else(|| Error::bad_request("This unsubscribe link is invalid"))
    }
}
