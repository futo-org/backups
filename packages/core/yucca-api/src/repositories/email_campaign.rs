use component::{Ctx, Maybe, Model, Rest, Result, Row, ToJs, component};
use db::{Columns, Db, FromRow, Sql, SqlParam, params};
use js_compat::{JsDate, JsObject};

use crate::repositories::email_audience::Recipient;
use crate::schema::tables::email_campaign::{EmailCampaignAudience, EmailCampaignCategory, EmailCampaignStage};
use crate::schema::tables::email_campaign_recipient::EmailCampaignRecipientStatus;
use crate::schema::tables::email_suppression::EmailSuppressionReason;
use crate::utils::pagination::{CursorPage, to_cursor_page};
use crate::utils::rows::RowsExt;

const INSERT_CHUNK: usize = 1000;

const NOT_LEASED: &str = "(\"leaseExpiresAt\" is null or \"leaseExpiresAt\" < now())";

#[derive(Clone, Debug, Model)]
pub struct NewEmailCampaign {
    pub stage: EmailCampaignStage,
    pub scheduled_at: Maybe<JsDate>,
    pub started_at: Maybe<JsDate>,
    pub category: Option<EmailCampaignCategory>,
    pub subject: String,
    pub markdown: String,
    pub preview: Option<String>,
    pub audience: EmailCampaignAudience,
    pub created_by: String,
    pub recipient_count: f64,
}

#[derive(Clone, Debug, Default, Model)]
pub struct EmailCampaignDraft {
    pub subject: Maybe<String>,
    pub markdown: Maybe<String>,
    pub preview: Maybe<String>,
    pub category: Maybe<EmailCampaignCategory>,
    pub audience: Maybe<EmailCampaignAudience>,
}

#[derive(Clone, Debug, Model)]
pub struct FinalizedDraft {
    pub stage: EmailCampaignStage,
    pub scheduled_at: Option<JsDate>,
    pub revision: f64,
}

#[derive(Clone, Debug, Model, Row)]
pub struct EmailCampaignWithCounts {
    pub id: String,
    pub stage: EmailCampaignStage,
    pub category: Option<EmailCampaignCategory>,
    pub subject: String,
    pub markdown: String,
    pub preview: Option<String>,
    pub audience: JsObject,
    pub created_by: String,
    pub recipient_count: f64,
    pub created_at: JsDate,
    pub scheduled_at: Option<JsDate>,
    pub started_at: Option<JsDate>,
    pub updated_at: JsDate,
    pub revision: f64,
    pub completed_at: Option<JsDate>,
    pub lease_owner: Option<String>,
    pub lease_expires_at: Option<JsDate>,
    pub leased: bool,
    pub pending_count: f64,
    pub sent_count: f64,
    pub failed_count: f64,
    pub suppressed_count: f64,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct EmailCampaignQuery {
    #[model(optional)]
    pub cursor: Option<String>,
    pub limit: f64,
    #[model(optional)]
    pub stage: Option<EmailCampaignStage>,
}

#[derive(Clone, Debug, Model)]
pub struct EmailCampaignRecipientQuery {
    #[model(optional)]
    pub cursor: Option<String>,
    pub limit: f64,
    #[model(optional)]
    pub status: Option<EmailCampaignRecipientStatus>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct ListedRecipient {
    pub id: String,
    pub email: String,
    pub name: String,
    pub user_id: Option<String>,
    pub status: EmailCampaignRecipientStatus,
    pub error: Option<String>,
    pub sent_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct PendingRecipient {
    pub id: String,
    pub email: String,
    pub name: String,
    pub invite_code: Option<String>,
    pub batch_key: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct RecipientBatch {
    pub key: String,
    pub recipients: Vec<PendingRecipient>,
}

#[derive(Clone, Debug, Model)]
pub struct SentRecipient {
    pub id: String,
    pub provider_message_id: String,
}

#[derive(Clone, Debug, Model)]
pub struct FailedRecipient {
    pub id: String,
    pub error: String,
    pub keep_batch: bool,
}

/// The TypeScript callers name the columns of a draft in another order than those of a sent campaign.
fn insert_campaign(campaign: NewEmailCampaign) -> Result<Sql> {
    let audience = SqlParam::json(&campaign.audience.into_js())?;
    let (stage, category) = (campaign.stage, campaign.category);
    let (scheduled_at, started_at) = (campaign.scheduled_at.defined(), campaign.started_at.defined());
    let mut sql = Sql::insert_into("emailCampaigns", |columns| {
        if stage != EmailCampaignStage::Draft {
            columns.set("stage", stage.as_str());
            columns.set_defined("scheduledAt", scheduled_at);
            columns.set_defined("startedAt", started_at);
            columns.set("category", category.map(|category| category.as_str()));
        }
        columns.set("subject", campaign.subject);
        columns.set("markdown", campaign.markdown);
        columns.set("preview", campaign.preview);
        columns.set("category", category.map(|category| category.as_str()));
        columns.set("audience", audience);
        columns.set("stage", stage.as_str());
        columns.set("createdBy", campaign.created_by);
        columns.set("recipientCount", campaign.recipient_count);
        columns.set_defined("scheduledAt", scheduled_at);
        columns.set_defined("startedAt", started_at);
    });
    sql.push(" returning \"id\"");
    Ok(sql)
}

async fn insert_recipients(trx: &Db, campaign_id: &str, recipients: &[Recipient]) -> Result<()> {
    for chunk in recipients.chunks(INSERT_CHUNK) {
        let rows = chunk.iter().map(|recipient| {
            let mut columns = Columns::default();
            columns.set("campaignId", campaign_id);
            columns.set("email", &recipient.email);
            columns.set("name", &recipient.name);
            columns.set("userId", recipient.user_id.as_deref());
            columns.set("inviteCode", recipient.invite_code.as_deref());
            columns
        });
        trx.run(&Sql::insert_rows("emailCampaignRecipients", rows.collect())).await?;
    }
    Ok(())
}

fn select_with_counts() -> Sql {
    const COUNTED: [(EmailCampaignRecipientStatus, &str); 4] = [
        (EmailCampaignRecipientStatus::Pending, "pendingCount"),
        (EmailCampaignRecipientStatus::Sent, "sentCount"),
        (EmailCampaignRecipientStatus::Failed, "failedCount"),
        (EmailCampaignRecipientStatus::Suppressed, "suppressedCount"),
    ];
    let mut sql = Sql::new(
        "select \"emailCampaigns\".*, coalesce(\"emailCampaigns\".\"leaseExpiresAt\" > now(), false) as \"leased\"",
    );
    for (status, name) in COUNTED {
        sql.push(", count(\"emailCampaignRecipients\".\"id\") filter (where \"emailCampaignRecipients\".\"status\" = ");
        sql.bind(status.as_str()).push(")::int as ").ident(name);
    }
    sql.push(
        " from \"emailCampaigns\" left join \"emailCampaignRecipients\" \
         on \"emailCampaignRecipients\".\"campaignId\" = \"emailCampaigns\".\"id\"",
    );
    sql
}

fn select_pending(campaign_id: &str) -> Sql {
    let mut sql =
        Sql::new("select \"id\", \"email\", \"name\", \"inviteCode\", \"batchKey\" from \"emailCampaignRecipients\"");
    sql.filter_eq("campaignId", campaign_id).filter_eq("status", "pending");
    sql
}

async fn suppress(trx: &Db, campaign_id: &str, reasons: &[EmailSuppressionReason]) -> Result<()> {
    let mut sql = Sql::update("emailCampaignRecipients", |columns| {
        columns.set("status", "suppressed");
    });
    sql.filter_eq("campaignId", campaign_id).filter_eq("status", "pending");
    sql.filter().push("\"batchKey\" is null");
    sql.filter()
        .push(
            "exists (select \"emailSuppressions\".\"id\" from \"emailSuppressions\" \
             where \"emailSuppressions\".\"email\" = lower(\"emailCampaignRecipients\".\"email\") \
             and \"emailSuppressions\".\"reason\" in ",
        )
        .bind_list(reasons.iter().map(EmailSuppressionReason::as_str))
        .push(")");
    trx.run(&sql).await.map(|_| ())
}

#[component]
pub struct EmailCampaignRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl EmailCampaignRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create(&self, campaign: NewEmailCampaign, recipients: &[Recipient]) -> Result<String> {
        let sql = insert_campaign(campaign)?;
        self.db
            .transaction(async |trx| {
                let mut created = trx.run(&sql).await?.first_or_throw()?;
                let id: String = component::model::column(created.take("id"), "id", "EmailCampaign")?;
                insert_recipients(&trx, &id, recipients).await?;
                Ok(id)
            })
            .await
    }

    async fn is_changed(&self, sql: &Sql) -> Result<bool> {
        Ok(self.db.run(sql).await?.first().is_some())
    }

    pub async fn update_draft(&self, id: &str, draft: EmailCampaignDraft) -> Result<bool> {
        let now = self.ctx.now();
        let audience = match draft.audience.defined() {
            Some(Some(audience)) => Some(SqlParam::json(&audience.into_js())?),
            Some(None) => Some(SqlParam::Null),
            None => None,
        };
        let mut sql = Sql::update("emailCampaigns", |columns| {
            columns.set_defined("subject", draft.subject.defined());
            columns.set_defined("markdown", draft.markdown.defined());
            columns.set_defined("preview", draft.preview.defined());
            columns.set_defined("category", draft.category.map(|category| category.as_str()).defined());
            columns.set_defined("audience", audience);
            columns.set("updatedAt", now);
        });
        sql.push(", \"revision\" = \"revision\" + ").bind(1);
        sql.filter_eq("id", id).filter_eq("stage", "draft").push(" returning \"id\"");
        self.is_changed(&sql).await
    }

    pub async fn finalize_draft(&self, id: &str, recipients: &[Recipient], next: FinalizedDraft) -> Result<bool> {
        self.db
            .transaction(async |trx| {
                let is_dispatched = next.stage == EmailCampaignStage::Dispatched;
                let mut sql = Sql::update("emailCampaigns", |columns| {
                    columns.set("stage", next.stage.as_str());
                    columns.set("scheduledAt", next.scheduled_at);
                    columns.set("startedAt", is_dispatched.then(|| self.ctx.now()));
                    columns.set("recipientCount", recipients.len() as f64);
                    columns.set("updatedAt", self.ctx.now());
                });
                sql.filter_eq("id", id).filter_eq("stage", "draft").filter_eq("revision", next.revision);
                sql.push(" returning \"id\"");
                if trx.run(&sql).await?.first().is_none() {
                    return Ok(false);
                }
                insert_recipients(&trx, id, recipients).await?;
                Ok(true)
            })
            .await
    }

    pub async fn unschedule(&self, id: &str) -> Result<bool> {
        self.db
            .transaction(async |trx| {
                let mut sql = Sql::update("emailCampaigns", |columns| {
                    columns.set("stage", "draft");
                    columns.set("scheduledAt", SqlParam::Null);
                    columns.set("recipientCount", 0);
                    columns.set("updatedAt", self.ctx.now());
                });
                sql.filter_eq("id", id).filter_eq("stage", "scheduled");
                sql.filter().push(NOT_LEASED).push(" returning \"id\"");
                if trx.run(&sql).await?.first().is_none() {
                    return Ok(false);
                }
                let delete = "delete from \"emailCampaignRecipients\" where \"campaignId\" = $1";
                trx.query(delete, &[id.into()]).await?;
                Ok(true)
            })
            .await
    }

    pub async fn delete_unsent(&self, id: &str) -> Result<bool> {
        let mut sql = Sql::new("delete from \"emailCampaigns\"");
        sql.filter_eq("id", id).filter_in("stage", ["draft", "scheduled"]).filter().push(NOT_LEASED);
        Ok(self.db.run(&sql).await?.affected() > 0)
    }

    pub async fn due_scheduled(&self, limit: f64) -> Result<Vec<String>> {
        let sql = "select \"id\" from \"emailCampaigns\" where \"stage\" = $1 and \"scheduledAt\" <= now() \
             order by \"scheduledAt\" asc limit $2";
        self.db.query(sql, &params!["scheduled", limit]).await?.values("id")
    }

    pub async fn mark_dispatched(&self, id: &str) -> Result<bool> {
        let mut sql = Sql::update("emailCampaigns", |columns| {
            columns.set("stage", "dispatched");
            columns.set("startedAt", self.ctx.now());
            columns.set("updatedAt", self.ctx.now());
        });
        sql.filter_eq("id", id).filter_eq("stage", "scheduled");
        sql.filter().push("\"scheduledAt\" <= now() returning \"id\"");
        self.is_changed(&sql).await
    }

    pub async fn get(&self, id: &str) -> Result<Option<EmailCampaignWithCounts>> {
        let mut sql = select_with_counts();
        sql.filter_eq("emailCampaigns.id", id).push(" group by \"emailCampaigns\".\"id\"");
        self.db.run(&sql).await?.first().map(EmailCampaignWithCounts::from_row).transpose()
    }

    pub async fn list(&self, query: EmailCampaignQuery) -> Result<CursorPage<EmailCampaignWithCounts>> {
        let mut sql = select_with_counts();
        if let Some(stage) = query.stage {
            sql.filter_eq("emailCampaigns.stage", stage.as_str());
        }
        if let Some(cursor) = query.cursor {
            sql.filter()
                .push(
                    "(\"emailCampaigns\".\"createdAt\", \"emailCampaigns\".\"id\") < \
                     (select \"createdAt\", \"id\" from \"emailCampaigns\" where \"id\" = ",
                )
                .bind(cursor)
                .push(")");
        }
        sql.push(
            " group by \"emailCampaigns\".\"id\" \
             order by \"emailCampaigns\".\"createdAt\" desc, \"emailCampaigns\".\"id\" desc",
        );
        sql.limit(query.limit + 1.0);
        let rows = self.db.run(&sql).await?.collect()?;
        to_cursor_page(rows, query.limit, "id", |row: &EmailCampaignWithCounts| row.id.clone())
    }

    pub async fn list_recipients(
        &self,
        campaign_id: &str,
        query: EmailCampaignRecipientQuery,
    ) -> Result<CursorPage<ListedRecipient>> {
        let mut sql = Sql::new(
            "select \"id\", \"email\", \"name\", \"userId\", \"status\", \"error\", \"sentAt\" \
             from \"emailCampaignRecipients\"",
        );
        sql.filter_eq("campaignId", campaign_id);
        if let Some(status) = query.status {
            sql.filter_eq("status", status.as_str());
        }
        if let Some(cursor) = query.cursor {
            sql.filter().push("\"email\" > (select \"email\" from \"emailCampaignRecipients\" where \"id\" = ");
            sql.bind(cursor).push(")");
        }
        sql.push(" order by \"email\" asc").limit(query.limit + 1.0);
        let rows = self.db.run(&sql).await?.collect()?;
        to_cursor_page(rows, query.limit, "id", |row: &ListedRecipient| row.id.clone())
    }

    #[js(null)]
    pub async fn claim(&self, campaign_id: &str, lease_seconds: f64) -> Result<Option<String>> {
        let token = self.ctx.random_uuid();
        let mut sql = Sql::update("emailCampaigns", |columns| {
            columns.set("leaseOwner", &token);
        });
        sql.push(", \"leaseExpiresAt\" = now() + make_interval(secs => ").bind(lease_seconds).push(")");
        sql.filter_eq("id", campaign_id).filter().push(NOT_LEASED).push(" returning \"id\"");
        Ok(self.is_changed(&sql).await?.then_some(token))
    }

    pub async fn renew(&self, campaign_id: &str, owner: &str, lease_seconds: f64) -> Result<bool> {
        let sql = "update \"emailCampaigns\" set \"leaseExpiresAt\" = now() + make_interval(secs => $1) \
             where \"id\" = $2 and \"leaseOwner\" = $3 returning \"id\"";
        Ok(self.db.query(sql, &params![lease_seconds, campaign_id, owner]).await?.first().is_some())
    }

    pub async fn release(&self, campaign_id: &str, owner: &str) -> Result<()> {
        let sql = "update \"emailCampaigns\" set \"leaseOwner\" = $1, \"leaseExpiresAt\" = $2 \
             where \"id\" = $3 and \"leaseOwner\" = $4";
        let params = [SqlParam::Null, SqlParam::Null, campaign_id.into(), owner.into()];
        self.db.query(sql, &params).await.map(|_| ())
    }

    #[js(null)]
    pub async fn next_batch(
        &self,
        campaign_id: &str,
        limit: f64,
        suppress_for: &[EmailSuppressionReason],
    ) -> Result<Option<RecipientBatch>> {
        self.db
            .transaction(async |trx| match self.unfinished_batch(&trx, campaign_id).await? {
                Some(batch) => Ok(Some(batch)),
                None => self.start_batch(&trx, campaign_id, limit, suppress_for).await,
            })
            .await
    }

    async fn unfinished_batch(&self, trx: &Db, campaign_id: &str) -> Result<Option<RecipientBatch>> {
        let mut sql = select_pending(campaign_id);
        sql.filter().push("\"batchKey\" is not null order by \"email\" asc").limit(1);
        let unfinished = trx.run(&sql).await?.first().map(PendingRecipient::from_row).transpose()?;
        let Some(key) = unfinished.and_then(|recipient| recipient.batch_key).filter(|key| !key.is_empty()) else {
            return Ok(None);
        };
        let mut sql = select_pending(campaign_id);
        sql.filter_eq("batchKey", &key).push(" order by \"email\" asc");
        Ok(Some(RecipientBatch { key, recipients: trx.run(&sql).await?.collect()? }))
    }

    async fn start_batch(
        &self,
        trx: &Db,
        campaign_id: &str,
        limit: f64,
        suppress_for: &[EmailSuppressionReason],
    ) -> Result<Option<RecipientBatch>> {
        if !suppress_for.is_empty() {
            suppress(trx, campaign_id, suppress_for).await?;
        }
        let mut sql = select_pending(campaign_id);
        sql.filter().push("\"batchKey\" is null order by \"email\" asc").limit(limit);
        let recipients: Vec<PendingRecipient> = trx.run(&sql).await?.collect()?;
        if recipients.is_empty() {
            return Ok(None);
        }
        let key = self.ctx.random_uuid();
        let mut sql = Sql::update("emailCampaignRecipients", |columns| {
            columns.set("batchKey", &key);
        });
        sql.filter_in("id", recipients.iter().map(|recipient| &recipient.id));
        trx.run(&sql).await?;
        Ok(Some(RecipientBatch { key, recipients }))
    }

    pub async fn record_outcomes(
        &self,
        sent: &[SentRecipient],
        failed: &[FailedRecipient],
        #[js(optional)] delivered_invite_codes: Option<&[String]>,
    ) -> Result<()> {
        self.db
            .transaction(async |trx| {
                if let Some(codes) = delivered_invite_codes.filter(|codes| !codes.is_empty()) {
                    trx.run(&mark_invited(codes)).await?;
                }
                for recipient in sent {
                    trx.run(&self.mark_sent(recipient)).await?;
                }
                for recipient in failed {
                    trx.run(&mark_failed(recipient)).await?;
                }
                Ok(())
            })
            .await
    }

    fn mark_sent(&self, recipient: &SentRecipient) -> Sql {
        let mut sql = Sql::update("emailCampaignRecipients", |columns| {
            columns.set("status", "sent");
            columns.set("providerMessageId", &recipient.provider_message_id);
            columns.set("error", SqlParam::Null);
            columns.set("sentAt", self.ctx.now());
        });
        sql.filter_eq("id", &recipient.id);
        sql
    }

    pub async fn requeue_failed(&self, campaign_id: &str) -> Result<()> {
        const REQUEUE: &str = "update \"emailCampaignRecipients\" set \"status\" = $1 \
             where \"campaignId\" = $2 and \"status\" = $3";
        const REOPEN: &str = "update \"emailCampaigns\" set \"completedAt\" = $1 where \"id\" = $2";
        self.db
            .transaction(async |trx| {
                trx.query(REQUEUE, &params!["pending", campaign_id, "failed"]).await?;
                trx.query(REOPEN, &[SqlParam::Null, campaign_id.into()]).await?;
                Ok(())
            })
            .await
    }

    pub async fn complete(&self, campaign_id: &str) -> Result<()> {
        let sql = "update \"emailCampaigns\" set \"completedAt\" = $1 where \"id\" = $2";
        self.db.query(sql, &params![self.ctx.now(), campaign_id]).await.map(|_| ())
    }
}

fn mark_invited(codes: &[String]) -> Sql {
    let mut sql = Sql::update("userAllowlist", |columns| {
        columns.set("invited", true);
        columns.set_expression("inviteEmailSentAt", "coalesce(\"inviteEmailSentAt\", now())");
    });
    sql.filter_in("inviteCode", codes).filter_eq("inviteUsed", false);
    sql
}

fn mark_failed(recipient: &FailedRecipient) -> Sql {
    let mut sql = Sql::update("emailCampaignRecipients", |columns| {
        columns.set("status", "failed");
        columns.set("error", &recipient.error);
        if !recipient.keep_batch {
            columns.set("batchKey", SqlParam::Null);
        }
    });
    sql.filter_eq("id", &recipient.id);
    sql
}
