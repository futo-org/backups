use component::{Ctx, Error, Maybe, Model, Result, component};
use js_compat::to_number;

use crate::dto::admin::invite_code::{
    InviteCodeCreateRequestDto, InviteCodeDto, InviteCodeListResponseDto, InviteCodeResponseDto,
};
use crate::repositories::invite_code::{
    InviteCodeIdentity, InviteCodeRedeemer, InviteCodeRepository, InviteCodeWithUses, NewInviteCode,
};
use crate::utils::invite_code::{generate_invite_code, invite_url};

#[derive(Clone, Debug, Model)]
pub struct InviteCodeGetResponse {
    pub invite_code: InviteCodeDto,
    pub redemptions: Vec<InviteCodeRedeemer>,
}

#[component]
pub struct InviteCodeService {
    ctx: Ctx,
    invite_codes: InviteCodeRepository,
}

#[component]
impl InviteCodeService {
    pub fn new(ctx: Ctx, invite_codes: InviteCodeRepository) -> Self {
        Self { ctx, invite_codes }
    }

    pub async fn list(&self) -> Result<InviteCodeListResponseDto> {
        let invite_codes = self.invite_codes.list().await?;
        let items = invite_codes.into_iter().map(|invite_code| self.describe(invite_code)).collect::<Result<_>>()?;
        Ok(InviteCodeListResponseDto { items })
    }

    pub async fn get(&self, id: &str) -> Result<InviteCodeGetResponse> {
        let invite_code = self.get_or_throw(id).await?;
        let redemptions = self.invite_codes.list_redemptions(id).await?;
        Ok(InviteCodeGetResponse { invite_code: self.describe(invite_code)?, redemptions })
    }

    pub async fn create(&self, dto: &InviteCodeCreateRequestDto) -> Result<InviteCodeResponseDto> {
        let name = &dto.name;
        let code = dto.code.clone().unwrap_or_else(|| generate_invite_code(&self.ctx));
        if self.invite_codes.is_taken(InviteCodeIdentity { name: name.clone(), code: code.clone() }).await? {
            return Err(Error::conflict("An invite code with this name or code already exists"));
        }

        let new = NewInviteCode {
            name: name.clone(),
            code,
            max_uses: Maybe::or_null(dto.max_uses),
            expires_at: Maybe::or_null(dto.expires_at),
            ..NewInviteCode::default()
        };
        let missing = || Error::type_error("Cannot read properties of undefined (reading 'code')");
        let invite_code = self.invite_codes.create(new).await?.ok_or_else(missing)?;
        Ok(InviteCodeResponseDto { invite_code: self.describe(invite_code)? })
    }

    pub async fn revoke(&self, id: &str) -> Result<InviteCodeResponseDto> {
        self.get_or_throw(id).await?;
        self.invite_codes.revoke(id).await?;
        let invite_code = self.get_or_throw(id).await?;
        Ok(InviteCodeResponseDto { invite_code: self.describe(invite_code)? })
    }

    async fn get_or_throw(&self, id: &str) -> Result<InviteCodeWithUses> {
        let invite_code = self.invite_codes.get(id).await?;
        invite_code.ok_or_else(|| Error::not_found(format!("No invite code with id {id}")))
    }

    fn describe(&self, invite_code: InviteCodeWithUses) -> Result<InviteCodeDto> {
        Ok(InviteCodeDto {
            invite_url: invite_url(&self.ctx, &invite_code.code)?,
            id: invite_code.id,
            name: invite_code.name,
            code: invite_code.code,
            max_uses: invite_code.max_uses,
            uses: to_number(&invite_code.uses),
            expires_at: invite_code.expires_at,
            revoked_at: invite_code.revoked_at,
            created_at: invite_code.created_at,
        })
    }
}
