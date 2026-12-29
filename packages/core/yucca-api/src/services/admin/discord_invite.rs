use component::{Error, Result, component};
use telemetry::LoggerRepository;

use crate::dto::admin::discord_invite::{
    DiscordInviteBatchCancelResponseDto, DiscordInviteBatchDto, DiscordInviteBatchListResponseDto,
    DiscordInviteClaimDto, DiscordInviteClaimListResponseDto,
};
use crate::repositories::discord_invite::{ClaimDeletion, DiscordInviteBatchCounts, DiscordInviteRepository};
use crate::repositories::futo_backups_bot::FutoBackupsBotRepository;
use crate::schema::tables::user_allowlist::UserAllowlist;
use crate::utils::js::to_number;

impl From<UserAllowlist> for DiscordInviteClaimDto {
    fn from(claim: UserAllowlist) -> Self {
        Self {
            id: claim.id,
            discord_user_id: claim.discord_user_id,
            discord_username: claim.discord_username,
            batch_id: claim.batch_id,
            invite_used: claim.invite_used,
            invite_used_at: claim.invite_used_at,
            created_at: claim.created_at,
        }
    }
}

impl From<DiscordInviteBatchCounts> for DiscordInviteBatchDto {
    fn from(batch: DiscordInviteBatchCounts) -> Self {
        Self {
            id: batch.id,
            guild_id: batch.guild_id,
            channel_id: batch.channel_id,
            message_id: batch.message_id,
            max_claims: batch.max_claims,
            claimed: to_number(&batch.claimed),
            used: to_number(&batch.used),
            created_by_discord_user_id: batch.created_by_discord_user_id,
            cancelled_at: batch.cancelled_at,
            created_at: batch.created_at,
        }
    }
}

#[component]
pub struct DiscordInviteService {
    invites: DiscordInviteRepository,
    bot: FutoBackupsBotRepository,
    logger: LoggerRepository,
}

#[component]
impl DiscordInviteService {
    pub fn new(invites: DiscordInviteRepository, bot: FutoBackupsBotRepository, logger: LoggerRepository) -> Self {
        Self { invites, bot, logger }
    }

    pub async fn list_claims(&self) -> Result<DiscordInviteClaimListResponseDto> {
        let claims = self.invites.list_claims().await?;
        Ok(DiscordInviteClaimListResponseDto { items: claims.into_iter().map(Into::into).collect() })
    }

    pub async fn revoke_claim(&self, discord_user_id: &str) -> Result<()> {
        let Some(claim) = self.invites.get_claim(discord_user_id).await? else {
            return Err(Error::not_found(format!("No invite claim for Discord user {discord_user_id}")));
        };
        let result = match claim.invite_used {
            true => ClaimDeletion::Used,
            false => self.invites.delete_claim(&claim.id, discord_user_id).await?,
        };
        match result {
            ClaimDeletion::Used => {
                Err(Error::conflict("Invite already redeemed — manage the account (disable / unlink-discord) instead"))
            }
            ClaimDeletion::Linked => Err(Error::conflict(
                "Discord account is already linked — manage the account (disable / unlink-discord) instead",
            )),
            ClaimDeletion::Deleted => Ok(()),
        }
    }

    pub async fn list_batches(&self) -> Result<DiscordInviteBatchListResponseDto> {
        let batches = self.invites.list_batches().await?;
        Ok(DiscordInviteBatchListResponseDto { items: batches.into_iter().map(Into::into).collect() })
    }

    pub async fn cancel_batch(&self, id: &str, revoke_unused: bool) -> Result<DiscordInviteBatchCancelResponseDto> {
        let Some(batch) = self.invites.get_batch(id).await? else {
            return Err(Error::not_found(format!("No invite batch with id {id}")));
        };
        let revoked_claims = self.invites.cancel_batch(id, revoke_unused).await?;

        if self.bot.enabled() {
            self.close_drop(&batch).await;
        }

        let deleted = || Error::type_error("Cannot read properties of undefined (reading 'id')");
        let updated = self.invites.get_batch(id).await?.ok_or_else(deleted)?;
        Ok(DiscordInviteBatchCancelResponseDto { batch: updated.into(), revoked_claims })
    }

    async fn close_drop(&self, batch: &DiscordInviteBatchCounts) {
        const WARNING: &str = "could not close the drop message — the bot disables it on the next click";
        let Some(message_id) = batch.message_id.as_deref().filter(|id| !id.is_empty()) else {
            return;
        };
        if let Err(error) = self.bot.close_drop(&batch.id, &batch.channel_id, message_id).await {
            self.logger.warn(error.into(), Some(WARNING.into()));
        }
    }
}
