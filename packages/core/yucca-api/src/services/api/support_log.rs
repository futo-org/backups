use backups_shared::jwt::{JwtDuration, JwtRepository, JwtSignOptions};
use component::{Ctx, Error, Maybe, Result, component};
use js_compat::{JsObject, Zone, parse_date};
use telemetry::WideContextRepository;

use crate::dto::api::auth::AuthDto;
use crate::dto::api::support_log::{
    SupportLogSessionCreateRequestDto, SupportLogSessionStatsRequestDto, SupportLogSessionTokenDto,
};
use crate::env::ApiEnv;
use crate::repositories::support_log_session::{
    NewSupportLogSession, SupportLogSessionRepository, SupportLogSessionStats, SupportLogStatsOutcome,
};
use crate::schema::tables::support_log_session::SupportLogSession;
use crate::utils::js::date;

pub const SUPPORT_LOGS_AUDIENCE: &str = "support-logs";
const TOKEN_TTL_SECONDS: f64 = 6.0 * 60.0 * 60.0;

#[component]
pub struct SupportLogService {
    ctx: Ctx,
    sessions: SupportLogSessionRepository,
    jwt: JwtRepository,
    wide_context: WideContextRepository,
}

#[component]
impl SupportLogService {
    pub fn new(
        ctx: Ctx,
        sessions: SupportLogSessionRepository,
        jwt: JwtRepository,
        wide_context: WideContextRepository,
    ) -> Self {
        Self { ctx, sessions, jwt, wide_context }
    }

    pub async fn create_session(
        &self,
        auth: &AuthDto,
        dto: SupportLogSessionCreateRequestDto,
    ) -> Result<SupportLogSessionTokenDto> {
        let url = self.batches_url()?;
        let session = NewSupportLogSession {
            user_id: auth.id.clone(),
            connection_id: Maybe::or_null(auth.connection_id.clone()),
            job_id: dto.job_id,
            job_name: dto.job_name,
            includes_paths: dto.includes_paths,
            client_version: Maybe::or_null(dto.client_version),
            ..NewSupportLogSession::default()
        };
        self.issue_token(self.sessions.create(session).await?, url)
    }

    pub async fn refresh_token(&self, auth: &AuthDto, id: &str) -> Result<SupportLogSessionTokenDto> {
        let url = self.batches_url()?;
        let session = self.sessions.get_by_id(id).await?;
        let open = session.filter(|session| session.user_id == auth.id && session.finished_at.is_none());
        let session = open.ok_or_else(|| Error::not_found(format!("No open support log session with id {id}")))?;
        self.issue_token(session, url)
    }

    pub async fn record_stats(&self, id: &str, dto: SupportLogSessionStatsRequestDto) -> Result<()> {
        let stats = SupportLogSessionStats {
            lines: dto.lines,
            bytes: dto.bytes,
            batches: dto.batches,
            dropped_lines: dto.dropped_lines,
            last_batch_at: dto.last_batch_at.as_deref().and_then(|text| parse_date(text, &Zone::utc())),
            finished: dto.finished,
        };
        match self.sessions.add_stats(id, &dto.report_id, stats).await? {
            SupportLogStatsOutcome::Missing => Err(Error::not_found(format!("No support log session with id {id}"))),
            SupportLogStatsOutcome::Applied | SupportLogStatsOutcome::Duplicate => Ok(()),
        }
    }

    fn issue_token(&self, session: SupportLogSession, url: String) -> Result<SupportLogSessionTokenDto> {
        self.wide_context.add_context("supportLogSessionId", session.id.as_str().into());

        let mut claims = JsObject::new()
            .with("sid", session.id.as_str())
            .with("job", session.job_id)
            .with("jobName", session.job_name);
        if let Some(connection) = session.connection_id.filter(|id| !id.is_empty()) {
            claims.insert("connection", connection);
        }
        let options = JwtSignOptions {
            subject: Some(session.user_id),
            audience: Some(SUPPORT_LOGS_AUDIENCE.into()),
            expires_in: Some(JwtDuration::Seconds(TOKEN_TTL_SECONDS)),
        };
        let token = self.jwt.sign(claims, options)?;
        let expires_at = date(self.ctx.now().millis() as f64 + TOKEN_TTL_SECONDS * 1000.0)?;
        Ok(SupportLogSessionTokenDto { id: session.id, token, url, expires_at })
    }

    fn batches_url(&self) -> Result<String> {
        let url = ApiEnv::new(&self.ctx).support_logs_url();
        if url.is_empty() {
            return Err(Error::service_unavailable("Support log streaming is not configured"));
        }
        Ok(format!("{}/v1/batches", url.strip_suffix('/').unwrap_or(&url)))
    }
}
