use std::sync::Arc;

use backups_shared::features::{FeatureOverride, resolve_features};
use component::{Ctx, Error, Foreign, Maybe, Result, component, js_function};
use js_compat::{JsDate, utf16};
use telemetry::WideContextRepository;

use crate::dto::api::api_token::{
    ApiTokenCreateRequestDto, ApiTokenCreateResponseDto, ApiTokenDto, ApiTokenListResponseDto,
    ApiTokenRotateRequestDto, ApiTokenUpdateRequestDto,
};
use crate::dto::api::auth::AuthDto;
use crate::repositories::api_token::{ApiTokenRepository, ApiTokenSecret, ApiTokenSummary, ApiTokenUser, NewApiToken};
use crate::repositories::api_token_cache::{ApiTokenCacheRepository, CachedApiToken, Shared};
use crate::repositories::crypto::CryptoRepository;
use crate::repositories::user::UserFeatureOverride;
use crate::utils::api_token::normalize_scopes;

pub const API_TOKEN_PREFIX: &str = "fbt_";
pub const MAX_API_TOKENS_PER_USER: f64 = 50.0;

const DISPLAYED_PREFIX_LENGTH: usize = API_TOKEN_PREFIX.len() + 8;
const LAST_USED_INTERVAL_MS: i64 = 300_000;

struct GeneratedSecret {
    secret: String,
    token_hash: String,
    prefix: String,
}

impl From<ApiTokenSummary> for ApiTokenDto {
    fn from(row: ApiTokenSummary) -> Self {
        Self {
            id: row.id,
            name: row.name,
            prefix: row.prefix,
            expires_at: row.expires_at,
            created_at: row.created_at,
            last_used_at: row.last_used_at,
            last_used_ip: row.last_used_ip,
            scopes: row.scopes,
            rest: row.rest,
        }
    }
}

impl From<ApiTokenUser> for CachedApiToken {
    fn from(row: ApiTokenUser) -> Self {
        let overrides: Vec<_> = row
            .feature_overrides
            .iter()
            .map(|UserFeatureOverride { flag, value }| FeatureOverride { flag, value: *value })
            .collect();
        let auth = AuthDto {
            id: row.id,
            name: row.name,
            email: row.email,
            session_id: None,
            api_token_id: Some(row.api_token_id.clone()),
            scopes: Some(row.scopes),
            connection_id: None,
            features: resolve_features(&overrides, &row.testing_groups),
            rest: row.rest,
        };
        Self {
            id: row.api_token_id,
            auth: Arc::new(auth).into(),
            expires_at: row.expires_at,
            last_used_at: Shared::new(row.last_used_at),
            last_used_ip: Shared::new(row.last_used_ip),
        }
    }
}

fn unknown_token(id: &str) -> Error {
    Error::not_found(format!("No API token with id {id}"))
}

#[js_function]
pub fn is_api_token(value: &str) -> bool {
    value.starts_with(API_TOKEN_PREFIX)
}

#[component]
pub struct ApiTokenService {
    ctx: Ctx,
    api_tokens: ApiTokenRepository,
    cache: ApiTokenCacheRepository,
    crypto: CryptoRepository,
    wide_context: WideContextRepository,
}

#[component]
impl ApiTokenService {
    pub fn new(
        ctx: Ctx,
        api_tokens: ApiTokenRepository,
        cache: ApiTokenCacheRepository,
        crypto: CryptoRepository,
        wide_context: WideContextRepository,
    ) -> Self {
        Self { ctx, api_tokens, cache, crypto, wide_context }
    }

    pub async fn list(&self, auth: &AuthDto) -> Result<ApiTokenListResponseDto> {
        let tokens = self.api_tokens.get_by_user(&auth.id).await?;
        Ok(ApiTokenListResponseDto { tokens: tokens.into_iter().map(ApiTokenDto::from).collect() })
    }

    pub async fn create(&self, auth: &AuthDto, dto: ApiTokenCreateRequestDto) -> Result<ApiTokenCreateResponseDto> {
        self.assert_future_expiry(dto.expires_at)?;

        let GeneratedSecret { secret, token_hash, prefix } = self.generate_secret();
        let token = NewApiToken {
            user_id: auth.id.clone(),
            name: dto.name,
            token_hash,
            prefix,
            scopes: normalize_scopes(&dto.scopes).into_iter().map(|scope| scope.as_str().into()).collect(),
            expires_at: Maybe::or_null(dto.expires_at),
            ..NewApiToken::default()
        };
        match self.api_tokens.create_within_limit(token, MAX_API_TOKENS_PER_USER).await? {
            Some(token) => Ok(ApiTokenCreateResponseDto { token: token.into(), secret }),
            None => {
                Err(Error::bad_request(format!("An account can have at most {MAX_API_TOKENS_PER_USER} API tokens")))
            }
        }
    }

    pub async fn update(&self, auth: &AuthDto, id: &str, dto: &ApiTokenUpdateRequestDto) -> Result<ApiTokenDto> {
        let token = self.api_tokens.rename_owned(&auth.id, id, &dto.name).await?;
        token.map(ApiTokenDto::from).ok_or_else(|| unknown_token(id))
    }

    pub async fn rotate(
        &self,
        auth: &AuthDto,
        id: &str,
        dto: &ApiTokenRotateRequestDto,
    ) -> Result<ApiTokenCreateResponseDto> {
        self.assert_future_expiry(dto.expires_at)?;

        let GeneratedSecret { secret, token_hash, prefix } = self.generate_secret();
        let renewed = ApiTokenSecret { token_hash, prefix, expires_at: Maybe::or_null(dto.expires_at) };
        let rotated = self.api_tokens.rotate_owned(&auth.id, id, renewed).await?;
        let rotated = rotated.ok_or_else(|| unknown_token(id))?;
        self.cache.delete(&rotated.previous_token_hash);

        Ok(ApiTokenCreateResponseDto { token: rotated.token.into(), secret })
    }

    pub async fn revoke(&self, auth: &AuthDto, id: &str) -> Result<()> {
        let token_hash = self.api_tokens.delete_owned(&auth.id, id).await?;
        let token_hash = token_hash.filter(|hash| !hash.is_empty()).ok_or_else(|| unknown_token(id))?;
        self.cache.delete(&token_hash);
        Ok(())
    }

    pub async fn authenticate(&self, secret: &str, #[js(null)] ip: Option<&str>) -> Result<Foreign<Arc<AuthDto>>> {
        let token_hash = self.crypto.sha256_hex(secret);
        let token = match self.cache.get(&token_hash) {
            Some(token) => Some(token),
            None => self.load(&token_hash).await?,
        };
        let token = token.ok_or_else(|| Error::unauthorized_with("Invalid API token"))?;

        if self.is_expired(token.expires_at) {
            self.cache.delete(&token_hash);
            return Err(Error::unauthorized_with("API token has expired"));
        }

        self.wide_context.add_context("customerId", token.auth.id.as_str().into());
        self.wide_context.add_context("apiTokenId", token.id.as_str().into());

        self.record_use(&token, ip).await?;

        Ok(token.auth.clone())
    }

    fn generate_secret(&self) -> GeneratedSecret {
        let secret = format!("{API_TOKEN_PREFIX}{}", self.crypto.random_hex(32));
        let token_hash = self.crypto.sha256_hex(&secret);
        let prefix = utf16::truncate(&secret, DISPLAYED_PREFIX_LENGTH).into_owned();
        GeneratedSecret { secret, token_hash, prefix }
    }

    async fn load(&self, token_hash: &str) -> Result<Option<Foreign<CachedApiToken>>> {
        let Some(row) = self.api_tokens.get_by_hash(token_hash).await? else {
            return Ok(None);
        };
        let token = Foreign::from(CachedApiToken::from(row));
        self.cache.set(token_hash.to_owned(), token.clone());
        Ok(Some(token))
    }

    async fn record_use(&self, token: &CachedApiToken, ip: Option<&str>) -> Result<()> {
        let is_recent = |used: JsDate| self.ctx.now().millis() - used.millis() <= LAST_USED_INTERVAL_MS;
        let recent = token.last_used_at.get().is_some_and(is_recent);
        if recent && (ip.is_none() || ip == token.last_used_ip.get().as_deref()) {
            return Ok(());
        }

        self.api_tokens.touch(&token.id, ip).await?;
        token.last_used_at.set(Some(self.ctx.now()));
        token.last_used_ip.set(ip.map(str::to_owned));
        Ok(())
    }

    fn is_expired(&self, expires_at: Option<JsDate>) -> bool {
        expires_at.is_some_and(|expires_at| expires_at <= self.ctx.now())
    }

    fn assert_future_expiry(&self, expires_at: Option<JsDate>) -> Result<()> {
        if self.is_expired(expires_at) {
            return Err(Error::bad_request("The expiration date must be in the future"));
        }
        Ok(())
    }
}
