use std::sync::Arc;

use backups_shared::connections::{connection_type_flag, is_connection_type};
use backups_shared::features::{FeatureOverride, resolve_features};
use component::{
    AsyncIter, Callback, Ctx, Error, Foreign, JsUrl, Maybe, Model, Result, SyncCallback, component, js_function,
};
use futures::channel::mpsc;
use futures::{StreamExt, try_join};
use http_server::server::find_cookie;
use js_compat::urls::UrlSearchParams;
use js_compat::utf16::{is_js_space, to_lower_case, to_upper_case, truncate};
use js_compat::{JsDate, JsObject, JsValue, trim};
use telemetry::{LoggerRepository, WideContextRepository, error_value};

use crate::dto::api::auth::{
    AuthDto, DeviceFlowEventDto, DeviceFlowIdentityPollRequestDto, DeviceFlowPollDto, DeviceFlowPollRequestDto,
    DeviceFlowStartDto,
};
use crate::dto::api::ticket::{TicketConnection, TicketCreateRequestDto, TicketCreateResponseDto};
use crate::enums::{CookieName, DeviceFlowEventType, DeviceFlowFailureReason, DeviceFlowPollStatus};
use crate::env::ApiEnv;
use crate::openid::random_token;
use crate::repositories::billing_account::LockOptions;
use crate::repositories::connection::{ConnectionRepository, NewConnection};
use crate::repositories::crypto::CryptoRepository;
use crate::repositories::invite_code::InviteCodeRepository;
use crate::repositories::oidc::{DeviceCodePollResult, OidcRepository};
use crate::repositories::repository::RepositoryRepository;
use crate::repositories::session::{NewSession, SessionClient, SessionRepository};
use crate::repositories::ticket::{NewTicket, TicketRepository, TicketTarget};
use crate::repositories::user::{
    NewUser, RegisteredUser, RegistrationRepositories, RegistrationUser, TestingGroupScope, UserFeatureOverride,
    UserRepository, UserUpdate,
};
use crate::repositories::user_allowlist::UserAllowlistRepository;
use crate::schema::enums::TicketAction;
use crate::schema::tables::ticket::Ticket;
use crate::services::api::api_token::{ApiTokenService, is_api_token};
use crate::types::request::{CallbackRequest, IncomingHeaders};
use crate::types::ticket::TicketDetails;
use crate::utils::api_token::require_session;
use crate::utils::exceptions::{
    connection_has_write_once_repositories, feature_not_enabled, ticket_required, unsupported_connection_type,
};
use crate::utils::js::{date, is_truthy, parse_url, to_number};
use crate::utils::redirect::is_in_app_path;
use crate::utils::repository::ensure_owned;

const ACTIVITY_INTERVAL_MS: i64 = 300_000;
const USER_AGENT_LENGTH: usize = 512;

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ClientInfo {
    pub ip: Option<String>,
    pub user_agent: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct LoginRedirect {
    pub redirect_to: String,
    pub state: String,
    #[model(undefined)]
    pub code_verifier: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct Login {
    pub redirect_to: String,
    pub access_token: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ConfirmedTicket {
    pub token: String,
    pub redirect_to: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct DevicePrompt {
    pub user_code: String,
    pub verification_uri: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct DeviceIdentity {
    pub user_id: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct DeviceLogin {
    pub access_token: String,
    pub user_id: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct DeviceFlowMessage {
    pub data: DeviceFlowEventDto,
}

pub type OnDevicePrompt = SyncCallback<(DevicePrompt,), ()>;

#[derive(Clone)]
struct Registrant {
    sub: String,
    name: String,
    email: String,
    invite_code: Option<String>,
    discord_invite: Option<String>,
    family_invite: Option<String>,
}

fn device_event(kind: DeviceFlowEventType) -> DeviceFlowEventDto {
    DeviceFlowEventDto {
        kind,
        user_code: None,
        verification_uri: None,
        access_token: None,
        user_id: None,
        reason: None,
    }
}

impl From<DevicePrompt> for DeviceFlowEventDto {
    fn from(DevicePrompt { user_code, verification_uri }: DevicePrompt) -> Self {
        Self {
            user_code: Some(user_code),
            verification_uri: Some(verification_uri),
            ..device_event(DeviceFlowEventType::Start)
        }
    }
}

impl From<DeviceIdentity> for DeviceFlowEventDto {
    fn from(DeviceIdentity { user_id }: DeviceIdentity) -> Self {
        Self { user_id: Some(user_id), ..device_event(DeviceFlowEventType::Success) }
    }
}

impl From<DeviceLogin> for DeviceFlowEventDto {
    fn from(DeviceLogin { access_token, user_id }: DeviceLogin) -> Self {
        Self { access_token: Some(access_token), user_id: Some(user_id), ..device_event(DeviceFlowEventType::Success) }
    }
}

fn poll_status(status: DeviceFlowPollStatus) -> DeviceFlowPollDto {
    DeviceFlowPollDto { status, user_id: None, access_token: None, reason: None }
}

fn poll_failure(reason: DeviceFlowFailureReason) -> DeviceFlowPollDto {
    DeviceFlowPollDto { reason: Some(reason), ..poll_status(DeviceFlowPollStatus::Failure) }
}

fn text(value: Option<&JsValue>) -> Option<&str> {
    value.and_then(JsValue::as_str).filter(|text| !trim(text).is_empty())
}

fn display_name(claims: &JsObject, email: &str) -> String {
    let parts: Vec<_> = ["given_name", "family_name"].iter().filter_map(|part| text(claims.get(part))).collect();
    let full_name = parts.join(" ");
    let candidates = [text(claims.get("name")), (!full_name.is_empty()).then_some(full_name.as_str())];
    candidates.into_iter().flatten().next().unwrap_or(email).to_owned()
}

fn bearer(authorization: &str) -> Option<&str> {
    let (scheme, rest) = authorization.split_at_checked("Bearer".len())?;
    let token = rest.trim_start_matches(is_js_space);
    let matches = scheme.eq_ignore_ascii_case("Bearer")
        && token.len() < rest.len()
        && !token.is_empty()
        && !token.contains(is_js_space);
    matches.then_some(token)
}

fn cookie(headers: &IncomingHeaders, name: CookieName) -> Option<String> {
    find_cookie(headers.cookie.as_deref().unwrap_or_default(), name.as_str())
}

fn filled_cookie(headers: &IncomingHeaders, name: CookieName) -> Option<String> {
    cookie(headers, name).filter(|value| !value.is_empty())
}

fn callback_url(redirect_uri: &str, request: &CallbackRequest) -> Result<(JsUrl, UrlSearchParams)> {
    let url = parse_url(&format!("{}{}", parse_url(redirect_uri)?.origin(), request.original_url))?;
    Ok((JsUrl(url.href().to_owned()), url.search_params()))
}

fn flow_expired() -> Error {
    Error::bad_request("Confirmation flow has expired")
}

fn features_of(overrides: &[UserFeatureOverride], groups: &[TestingGroupScope]) -> JsObject {
    let overrides: Vec<_> =
        overrides.iter().map(|UserFeatureOverride { flag, value }| FeatureOverride { flag, value: *value }).collect();
    resolve_features(&overrides, groups)
}

fn count(value: &JsValue) -> f64 {
    match value {
        JsValue::Undefined | JsValue::Null => 0.0,
        value => to_number(value),
    }
}

#[js_function]
pub fn client_info(headers: &IncomingHeaders, ip: Option<&str>) -> ClientInfo {
    let user_agent = headers.user_agent.as_deref().filter(|agent| !agent.is_empty());
    ClientInfo {
        ip: ip.map(str::to_owned),
        user_agent: user_agent.map(|agent| truncate(agent, USER_AGENT_LENGTH).into_owned()),
    }
}

#[component]
pub struct AuthService {
    ctx: Ctx,
    logger: LoggerRepository,
    oidc: OidcRepository,
    user: UserRepository,
    crypto: CryptoRepository,
    session: SessionRepository,
    wide_context: WideContextRepository,
    connection: ConnectionRepository,
    ticket: TicketRepository,
    repository: RepositoryRepository,
    api_tokens: ApiTokenService,
}

#[component]
impl AuthService {
    #[expect(clippy::too_many_arguments)]
    pub fn new(
        ctx: Ctx,
        logger: LoggerRepository,
        oidc: OidcRepository,
        user: UserRepository,
        crypto: CryptoRepository,
        session: SessionRepository,
        wide_context: WideContextRepository,
        connection: ConnectionRepository,
        ticket: TicketRepository,
        repository: RepositoryRepository,
        api_tokens: ApiTokenService,
    ) -> Self {
        Self { ctx, logger, oidc, user, crypto, session, wide_context, connection, ticket, repository, api_tokens }
    }

    pub async fn authenticate(
        &self,
        headers: &IncomingHeaders,
        #[js(optional)] ip: Option<&str>,
    ) -> Result<Foreign<Arc<AuthDto>>> {
        if let Some(token) = headers.authorization.as_deref().and_then(bearer).filter(|token| is_api_token(token)) {
            return self.api_tokens.authenticate(token, ip).await;
        }

        let name = CookieName::AccessToken.as_str();
        let access_token = filled_cookie(headers, CookieName::AccessToken)
            .ok_or_else(|| Error::unauthorized_with(format!("Missing {name} cookie")))?;
        let row = self.user.get_by_access_token(&access_token).await?;
        let row = row.ok_or_else(|| Error::unauthorized_with("Invalid access token"))?;

        self.wide_context.add_context("customerId", row.id.as_str().into());

        if let Some(connection_id) = row.connection_id.as_deref().filter(|id| !id.is_empty())
            && self.is_stale(row.connection_last_seen_at)
        {
            self.connection.touch_last_seen(connection_id).await?;
        }

        if self.is_stale(row.session_last_seen_at) || (ip.is_some() && ip != row.session_last_seen_ip.as_deref()) {
            let client = client_info(headers, ip);
            let activity = SessionClient {
                last_seen_ip: Maybe::or_null(client.ip),
                user_agent: Maybe::or_null(client.user_agent),
            };
            self.session.touch(&row.session_id, activity).await?;
        }

        let auth = AuthDto {
            features: features_of(&row.feature_overrides, &row.testing_groups),
            id: row.id,
            name: row.name,
            email: row.email,
            session_id: Some(row.session_id),
            api_token_id: None,
            scopes: None,
            connection_id: row.connection_id,
            rest: row.rest.with("sub", &row.sub),
        };
        Ok(Arc::new(auth).into())
    }

    pub async fn logout(&self, auth: &AuthDto) -> Result<Option<JsUrl>> {
        let url = self.oidc.logout()?;
        self.session.delete(require_session(auth)?).await?;
        Ok(url)
    }

    pub async fn oidc_authorize(
        &self,
        #[js(optional)] code_challenge: Option<&str>,
        #[js(optional)] state: Option<&str>,
    ) -> Result<LoginRedirect> {
        let redirect = self.oidc.authorize(code_challenge, state).await?;
        Ok(LoginRedirect {
            redirect_to: redirect.redirect_to.0,
            state: redirect.state,
            code_verifier: redirect.code_verifier,
        })
    }

    pub async fn oidc_callback(
        &self,
        request: &CallbackRequest,
        #[js(optional)] client: Option<ClientInfo>,
    ) -> Result<Login> {
        let (url, query) = callback_url(&ApiEnv::new(&self.ctx).oidc_redirect_uri(), request)?;
        if let Some(error) = query.get("error") {
            let reason = query.get("error_description").unwrap_or(error);
            return Err(Error::bad_request(format!("OIDC error: {reason}")));
        }

        let headers = &request.headers;
        let expected_state =
            filled_cookie(headers, CookieName::OidcState).ok_or_else(|| Error::bad_request("missing expectedState"))?;
        let code_verifier = filled_cookie(headers, CookieName::OidcCodeVerifier)
            .ok_or_else(|| Error::bad_request("missing codeVerifier"))?;
        if query.get("state") != Some(&expected_state) {
            return Err(Error::bad_request("state mismatch"));
        }
        if query.get("code").is_none_or(str::is_empty) {
            return Err(Error::bad_request("missing code"));
        }

        let claims = self.oidc.callback(url, &expected_state, &code_verifier).await?;
        let invites = (
            cookie(headers, CookieName::InviteCode),
            cookie(headers, CookieName::DiscordInvite),
            cookie(headers, CookieName::FamilyInvite),
        );
        let user = self.identify(claims, invites).await?;

        let access_token = self.crypto.random_hex(32);
        let session = NewSession {
            user_id: user.id().into(),
            access_token: access_token.clone(),
            kind: "web".to_owned().into(),
            ..self.session_activity(client)
        };
        self.session.create(session).await?;

        if user.joined_family == Some(true) {
            return Ok(Login { redirect_to: "/dashboard/family".into(), access_token });
        }
        let redirect_path = cookie(headers, CookieName::RedirectPath).filter(|path| is_in_app_path(path));
        Ok(Login { redirect_to: redirect_path.unwrap_or_else(|| "/".into()), access_token })
    }

    pub async fn create_ticket(&self, auth: &AuthDto, dto: &TicketCreateRequestDto) -> Result<TicketCreateResponseDto> {
        if let Some(id) = &dto.repository_id {
            ensure_owned(self.repository.find(id).await?, &auth.id, id)?;
        }
        if let Some(id) = &dto.connection_id {
            self.ensure_deletable_connection(auth, id).await?;
        }

        let oidc_state = self.crypto.random_hex(32);
        let oidc_code_verifier = random_token(&self.ctx);
        let lifetime = ApiEnv::new(&self.ctx).ticket_ttl_ms();
        let ticket = NewTicket {
            token: self.crypto.random_hex(32),
            oidc_state: oidc_state.clone(),
            oidc_code_verifier: oidc_code_verifier.clone(),
            user_id: auth.id.clone(),
            repository_id: Maybe::or_undefined(dto.repository_id.clone()),
            connection_id: Maybe::or_undefined(dto.connection_id.clone()),
            action: dto.action,
            expires_at: date(self.ctx.now().millis() as f64 + lifetime)?,
        };
        self.ticket.create(ticket).await?;

        let redirect = self.oidc.authorize_ticket(&oidc_state, &oidc_code_verifier, &auth.email).await?;
        Ok(TicketCreateResponseDto { redirect_to: redirect.redirect_to.0 })
    }

    pub async fn ticket_callback(&self, request: &CallbackRequest) -> Result<ConfirmedTicket> {
        let (url, query) = callback_url(&ApiEnv::new(&self.ctx).oidc_ticket_redirect_uri(), request)?;
        if query.has("error") {
            let reason = query.get("error_description").unwrap_or("access denied");
            return Err(Error::bad_request(format!("OIDC error: {reason}")));
        }

        let oidc_state = query.get("state").filter(|state| !state.is_empty());
        let oidc_state = oidc_state.ok_or_else(|| Error::bad_request("missing state"))?;
        let ticket = self.ticket.get_pending(oidc_state).await?.ok_or_else(flow_expired)?;
        let authorization = self.oidc.callback_ticket(url, oidc_state, &ticket.oidc_code_verifier).await?;
        let claims = authorization.claims.filter(|claims| is_truthy(claims.get("auth_time")));
        let claims = claims.ok_or_else(|| Error::internal_server_error("no id token with auth_time received"))?;

        let created_at = ticket.created_at.millis().div_euclid(1000) as f64;
        if claims.get("auth_time").is_some_and(|signed_in_at| to_number(signed_in_at) < created_at) {
            return Err(Error::unauthorized_with("Session is older than ticket"));
        }

        let sub = claims.get("sub").and_then(JsValue::as_str).unwrap_or_default();
        let user = self.user.get_by_sub(sub).await?;
        if user.is_none_or(|user| user.id != ticket.user_id) {
            return Err(Error::unauthorized_with("Signed in as a different account"));
        }

        if let Err(error) = self.oidc.revoke(&authorization.access_token).await {
            let fields = JsObject::new().with("error", error_value(&error));
            self.logger.warn(fields.into(), Some("failed to revoke the ticket access token".into()));
        }

        self.ticket.activate(&ticket.id).await?;

        Ok(ConfirmedTicket { token: ticket.token, redirect_to: format!("/tickets/{}", ticket.id) })
    }

    pub async fn get_ticket(&self, ticket_id: &str, headers: &IncomingHeaders) -> Result<TicketDetails> {
        let token = cookie(headers, CookieName::TicketToken).unwrap_or_default();
        let ticket = self.ticket.get_active(ticket_id, &token).await?.ok_or_else(flow_expired)?;
        let is_repository_ticket = ticket.connection_id.is_none();
        let connection = ticket.connection_id.map(|id| TicketConnection {
            id,
            name: ticket.connection_name.unwrap_or_default(),
            repository_count: count(&ticket.connection_repository_count),
            size_bytes: count(&ticket.connection_size_bytes),
        });
        Ok(TicketDetails {
            id: ticket.id,
            action: ticket.action,
            repository_id: ticket.repository_id,
            repository_name: ticket.repository_name,
            metrics: is_repository_ticket.then_some(ticket.metrics),
            meter: is_repository_ticket.then_some(ticket.meter),
            connection,
            rest: ticket.rest,
        })
    }

    pub async fn spend_ticket(
        &self,
        action: TicketAction,
        target: TicketTarget,
        ticket_id: &str,
        headers: &IncomingHeaders,
    ) -> Result<Foreign<Ticket>> {
        let token = cookie(headers, CookieName::TicketToken).unwrap_or_default();
        let ticket = self.ticket.spend(ticket_id, &token, action, target).await?;
        ticket.ok_or_else(|| ticket_required(action))
    }

    pub async fn get_or_create_user(
        &self,
        claims: &JsObject,
        #[js(optional)] invite_code: Option<String>,
        #[js(optional)] discord_invite: Option<String>,
        #[js(optional)] family_invite: Option<String>,
    ) -> Result<Foreign<RegistrationUser>> {
        let email = claims.get("email").and_then(JsValue::as_str);
        let email = email.ok_or_else(|| Error::internal_server_error("email is missing from claims"))?;
        let sub = claims.get("sub").and_then(JsValue::as_str).unwrap_or_default();
        let registrant = Registrant {
            sub: sub.to_owned(),
            name: display_name(claims, email),
            email: email.to_owned(),
            invite_code,
            discord_invite: discord_invite.filter(|invite| !invite.is_empty()),
            family_invite,
        };
        let service = self.clone();
        let register = Callback::new(move |(repositories,)| {
            let (service, registrant) = (service.clone(), registrant.clone());
            async move { service.register_user(registrant, repositories).await }
        });
        self.user.with_registration(sub, register).await
    }

    pub async fn oidc_device_authorize(&self) -> Result<DeviceFlowStartDto> {
        let authorization = self.oidc.initiate_device_code().await?;
        Ok(DeviceFlowStartDto {
            device_code: authorization.device_code,
            user_code: authorization.user_code,
            verification_uri: authorization.verification_uri,
            verification_uri_complete: authorization.verification_uri_complete,
            expires_in: authorization.expires_in,
            interval: authorization.interval,
        })
    }

    pub async fn oidc_device_token(
        &self,
        dto: &DeviceFlowPollRequestDto,
        #[js(optional)] client: Option<ClientInfo>,
    ) -> Result<DeviceFlowPollDto> {
        let result = self.poll_device_code(&dto.device_code).await;
        let user_id = match (result.status, result.user_id.as_deref()) {
            (DeviceFlowPollStatus::Success, Some(user_id)) if !user_id.is_empty() => user_id,
            _ => return Ok(result),
        };
        let (kind, name) = (dto.connection_type.as_deref(), dto.connection_name.as_deref());
        Ok(match self.create_device_session(user_id, kind, name, client).await {
            Ok(access_token) => DeviceFlowPollDto { access_token: Some(access_token), ..result },
            Err(error) => poll_failure(self.device_flow_failure_reason(&error)),
        })
    }

    pub async fn oidc_device_identity(&self, dto: &DeviceFlowIdentityPollRequestDto) -> Result<DeviceFlowPollDto> {
        Ok(self.poll_device_code(&dto.device_code).await)
    }

    pub async fn oidc_device_flow_identity(&self, callback: OnDevicePrompt) -> Result<DeviceIdentity> {
        let user = self.run_device_flow(&callback).await?;
        Ok(DeviceIdentity { user_id: user.id().into() })
    }

    pub async fn oidc_device_flow(
        &self,
        callback: OnDevicePrompt,
        #[js(optional)] connection_type: Option<&str>,
        #[js(optional)] connection_name: Option<&str>,
    ) -> Result<DeviceLogin> {
        let user = self.run_device_flow(&callback).await?;
        let access_token = self.create_device_session(user.id(), connection_type, connection_name, None).await?;
        Ok(DeviceLogin { access_token, user_id: user.id().into() })
    }

    #[js(observable)]
    pub fn oidc_device_flow_identity_observable(&self) -> AsyncIter<DeviceFlowMessage> {
        let service = self.clone();
        self.observe(async move |prompt| service.oidc_device_flow_identity(prompt).await.map(Into::into))
    }

    #[js(observable)]
    pub fn oidc_device_flow_observable(
        &self,
        #[js(optional)] connection_type: Option<String>,
        #[js(optional)] connection_name: Option<String>,
    ) -> AsyncIter<DeviceFlowMessage> {
        let service = self.clone();
        self.observe(async move |prompt| {
            let login =
                service.oidc_device_flow(prompt, connection_type.as_deref(), connection_name.as_deref()).await?;
            Ok(login.into())
        })
    }

    fn observe<F>(&self, flow: impl FnOnce(OnDevicePrompt) -> F) -> AsyncIter<DeviceFlowMessage>
    where
        F: Future<Output = Result<DeviceFlowEventDto>> + Send + 'static,
    {
        let (events, received) = mpsc::unbounded();
        let prompts = events.clone();
        let flow = flow(SyncCallback::new(move |(prompt,): (DevicePrompt,)| {
            drop(prompts.unbounded_send(prompt.into()));
            Ok(())
        }));
        let service = self.clone();
        self.ctx.spawn(async move {
            let event = flow.await.unwrap_or_else(|error| DeviceFlowEventDto {
                reason: Some(service.device_flow_failure_reason(&error)),
                ..device_event(DeviceFlowEventType::Failure)
            });
            drop(events.unbounded_send(event));
            events.close_channel();
        });
        AsyncIter::new(received.map(|data| Ok(DeviceFlowMessage { data })))
    }

    fn is_stale(&self, seen_at: Option<JsDate>) -> bool {
        seen_at.is_none_or(|seen_at| self.ctx.now().millis() - seen_at.millis() > ACTIVITY_INTERVAL_MS)
    }

    fn session_activity(&self, client: Option<ClientInfo>) -> NewSession {
        let Some(client) = client else {
            return NewSession::default();
        };
        NewSession {
            last_seen_at: self.ctx.now().into(),
            last_seen_ip: Maybe::or_null(client.ip),
            user_agent: Maybe::or_null(client.user_agent),
            ..NewSession::default()
        }
    }

    async fn ensure_deletable_connection(&self, auth: &AuthDto, connection_id: &str) -> Result<()> {
        let connection = self.connection.get_by_id(connection_id).await?;
        if connection.is_none_or(|connection| connection.user_id != auth.id) {
            return Err(Error::not_found(format!("No connection with id {connection_id}")));
        }
        if self.connection.has_write_once_repositories(connection_id).await? {
            return Err(connection_has_write_once_repositories());
        }
        Ok(())
    }

    async fn identify(
        &self,
        claims: Option<JsObject>,
        (invite_code, discord_invite, family_invite): (Option<String>, Option<String>, Option<String>),
    ) -> Result<Foreign<RegistrationUser>> {
        let claims = claims.ok_or_else(|| Error::internal_server_error("no id token received"))?;
        self.wide_context.assign_context(JsObject::new().with("claims", claims.clone()));
        let user = self.get_or_create_user(&claims, invite_code, discord_invite, family_invite).await?;
        self.wide_context.add_context("customerId", user.id().into());
        Ok(user)
    }

    async fn register_user(
        &self,
        registrant: Registrant,
        repositories: RegistrationRepositories,
    ) -> Result<Foreign<RegistrationUser>> {
        let RegistrationRepositories { user: users, allowlist, invite_code: invite_codes, discord, billing_account } =
            repositories;
        let Registrant { sub, name, email, invite_code, discord_invite, family_invite } = registrant;

        let known = users.get_by_sub(&sub).await?;
        if let Some(user) = &known {
            if user.disabled {
                return Err(Error::unauthorized_with("Account is disabled"));
            }
            let update = UserUpdate { name: name.clone().into(), email: email.clone().into(), ..UserUpdate::default() };
            users.update(&user.id, update).await?;
        }

        let invite = match &discord_invite {
            Some(code) => discord.consume_invite_request(code).await?,
            None => None,
        };

        let mut joined_family = false;
        let user: Foreign<RegistrationUser> = match known {
            Some(user) => user.map(|user| RegisteredUser::Known(user).into()),
            None => {
                let family = match &family_invite {
                    Some(token) => {
                        let token_hash = self.crypto.sha256_hex(token);
                        let lock = Some(LockOptions::FOR_UPDATE);
                        billing_account.get_pending_invite_by_token_hash(&token_hash, lock).await?
                    }
                    None => None,
                };
                let reusable_code = match invite.is_some() || family.is_some() {
                    true => None,
                    false => redeem_invite(&to_lower_case(&email), &allowlist, &invite_codes, invite_code).await?,
                };

                let user = users.create(NewUser { sub, name, email, ..NewUser::default() }).await?;
                if let Some(code_id) = reusable_code.filter(|id| !id.is_empty()) {
                    invite_codes.record_redemption(&code_id, &user.id).await?;
                }
                if let Some(family) = family {
                    billing_account.mark_invite_accepted(&family.id, &user.id).await?;
                    billing_account.move_member(&user.id, &family.billing_account_id).await?;
                    joined_family = true;
                }
                user.map(|user| RegisteredUser::Created(user).into())
            }
        };

        billing_account.get_or_create_membership(user.id(), None).await?;

        if let Some(invite) = invite
            && invite.allowlist_id.is_some_and(|id| !id.is_empty())
        {
            discord.link_direct(user.id(), &invite.discord_user_id, &invite.discord_username).await?;
        }

        Ok(match joined_family {
            true => RegistrationUser { joined_family: Some(true), ..user.into_inner() }.into(),
            false => user,
        })
    }

    async fn resolve_device_connection(
        &self,
        user_id: &str,
        features: &JsObject,
        connection_type: Option<&str>,
        connection_name: Option<&str>,
    ) -> Result<String> {
        let Some(kind) = connection_type.filter(|kind| !kind.is_empty()) else {
            return Ok(self.connection.get_or_create_default(user_id).await?.id);
        };
        if !is_connection_type(kind) {
            return Err(unsupported_connection_type(kind));
        }
        if let Some(flag) = connection_type_flag(kind)
            && !is_truthy(features.get(flag))
        {
            return Err(feature_not_enabled(flag));
        }

        let name = connection_name.map(trim).filter(|name| !name.is_empty()).unwrap_or(kind);
        if let Some(existing) = self.connection.get_by_user_type_client_name(user_id, kind, name).await? {
            return Ok(existing.id);
        }
        let connection = NewConnection { user_id: user_id.into(), kind: kind.into(), name: name.into() };
        Ok(self.connection.create(connection).await?.id)
    }

    async fn create_device_session(
        &self,
        user_id: &str,
        connection_type: Option<&str>,
        connection_name: Option<&str>,
        client: Option<ClientInfo>,
    ) -> Result<String> {
        let (overrides, groups) =
            try_join!(self.user.get_feature_overrides(user_id), self.user.get_testing_group_scopes(user_id))?;
        let features = features_of(&overrides, &groups);
        let connection_id =
            self.resolve_device_connection(user_id, &features, connection_type, connection_name).await?;
        self.connection.touch_last_seen(&connection_id).await?;

        let access_token = self.crypto.random_hex(32);
        let session = NewSession {
            user_id: user_id.into(),
            access_token: access_token.clone(),
            connection_id: connection_id.into(),
            kind: "device".to_owned().into(),
            ..self.session_activity(client)
        };
        self.session.create(session).await?;
        Ok(access_token)
    }

    async fn poll_device_code(&self, device_code: &str) -> DeviceFlowPollDto {
        let polled = async {
            Ok(match self.oidc.poll_device_code(device_code).await? {
                DeviceCodePollResult::Pending => poll_status(DeviceFlowPollStatus::Pending),
                DeviceCodePollResult::SlowDown => poll_status(DeviceFlowPollStatus::SlowDown),
                DeviceCodePollResult::Expired => poll_failure(DeviceFlowFailureReason::Expired),
                DeviceCodePollResult::Denied => poll_failure(DeviceFlowFailureReason::AccessDenied),
                DeviceCodePollResult::Complete { claims } => {
                    let user = self.identify(claims, (None, None, None)).await?;
                    DeviceFlowPollDto { user_id: Some(user.id().into()), ..poll_status(DeviceFlowPollStatus::Success) }
                }
            })
        };
        polled.await.unwrap_or_else(|error: Error| poll_failure(self.device_flow_failure_reason(&error)))
    }

    async fn run_device_flow(&self, callback: &OnDevicePrompt) -> Result<Foreign<RegistrationUser>> {
        let flow = self.oidc.device_flow().await?;
        callback.call((DevicePrompt { user_code: flow.user_code, verification_uri: flow.verification_uri },))?;
        let claims = flow.claims.await?;
        self.identify(claims.value(), (None, None, None)).await
    }

    fn device_flow_failure_reason(&self, error: &Error) -> DeviceFlowFailureReason {
        self.wide_context.set_error_cause(error.into());
        self.logger.error("oidcDeviceFlow error:".into(), Some(error.into()));

        if error.is_instance_of("FeatureNotEnabledException") {
            DeviceFlowFailureReason::FeatureNotEnabled
        } else if error.is_instance_of("UnsupportedConnectionTypeException") {
            DeviceFlowFailureReason::UnsupportedConnectionType
        } else {
            DeviceFlowFailureReason::Unknown
        }
    }
}

async fn redeem_invite(
    email: &str,
    allowlist: &UserAllowlistRepository,
    invite_codes: &InviteCodeRepository,
    invite_code: Option<String>,
) -> Result<Option<String>> {
    if let Some(entry) = allowlist.get_by_email(email).await?
        && entry.invited
        && (entry.invite_used || allowlist.mark_used(&entry.id).await?.is_some())
    {
        return Ok(None);
    }

    let code = invite_code.map(|code| to_upper_case(trim(&code))).filter(|code| !code.is_empty());
    match code {
        Some(code) if allowlist.consume_invite_code(&code).await?.is_none() => invite_codes.claim(&code).await,
        _ => Ok(None),
    }
}
