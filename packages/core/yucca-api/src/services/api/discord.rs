use backups_shared::features::SUPPORT_LOG_STREAMING;
use component::{Ctx, Error, Maybe, Model, Result, component};
use futures::try_join;
use js_compat::{JsDate, to_number};

use crate::dto::api::auth::AuthDto;
use crate::dto::api::discord::{
    DiscordInviteBatchCreateDto, DiscordInviteBatchDto, DiscordInviteBatchMessageDto, DiscordInviteCreateDto,
    DiscordInviteCreatedDto, DiscordInviteResponseDto, DiscordLinkRequestCreateDto, DiscordLinkRequestCreatedDto,
    DiscordLinkRequestResponseDto, DiscordLinkUsernameUpdateDto, DiscordPendingTestersDto, DiscordSupportModeDto,
    DiscordSupportModeEnableDto, DiscordSupportModeStatus, DiscordSupportModeTicket, DiscordSupportModeTicketListDto,
    DiscordTester, DiscordTesterGrantDto, DiscordTicketCreateDto, DiscordTicketUpdateDto, DiscordUserSummaryDto,
};
use crate::repositories::crypto::CryptoRepository;
use crate::repositories::discord::{
    DiscordInviteBatchStatus, DiscordRepository, DiscordTicketUpdate, InviteClaimResult, InviteRequest,
    NewDiscordInviteBatch, NewDiscordLinkRequest, NewDiscordTicket,
};
use crate::schema::tables::discord_link::DiscordLink;
use crate::schema::tables::discord_link_request::DiscordLinkRequest;
use crate::schema::tables::discord_ticket::DiscordTicket;
use crate::utils::js::date;

const LINK_REQUEST_TTL_MS: i64 = 10 * 60_000;

#[derive(Clone, Debug, Model)]
pub struct DiscordInviteBatchList {
    pub items: Vec<DiscordInviteBatchStatus>,
}

#[derive(Clone, Debug, Model)]
pub struct DiscordTicketList {
    pub items: Vec<DiscordTicket>,
}

fn unknown_code() -> Error {
    Error::not_found("Unknown or expired link code")
}

fn no_link(discord_user_id: &str) -> Error {
    Error::not_found(format!("No link for Discord user {discord_user_id}"))
}

fn no_batch(batch_id: &str) -> Error {
    Error::not_found(format!("No invite batch with id {batch_id}"))
}

fn allowlist_id(request: &DiscordLinkRequest) -> Option<&str> {
    request.allowlist_id.as_deref().filter(|id| !id.is_empty())
}

fn testers(discord_user_ids: Vec<String>) -> Vec<DiscordTester> {
    discord_user_ids.into_iter().map(|discord_user_id| DiscordTester { discord_user_id }).collect()
}

fn count(value: Option<String>) -> f64 {
    value.map_or(0.0, |count| to_number(&count))
}

#[component]
pub struct DiscordService {
    ctx: Ctx,
    discord: DiscordRepository,
    crypto: CryptoRepository,
}

#[component]
impl DiscordService {
    pub fn new(ctx: Ctx, discord: DiscordRepository, crypto: CryptoRepository) -> Self {
        Self { ctx, discord, crypto }
    }

    pub async fn create_link_request(&self, dto: DiscordLinkRequestCreateDto) -> Result<DiscordLinkRequestCreatedDto> {
        self.discord.delete_expired_requests().await?;
        let request = NewDiscordLinkRequest {
            code: self.crypto.random_hex(32),
            discord_user_id: dto.discord_user_id,
            discord_username: dto.discord_username,
            expires_at: self.link_expiry()?,
        };
        let request = self.discord.create_request(request).await?;
        Ok(DiscordLinkRequestCreatedDto { code: request.code, expires_at: request.expires_at })
    }

    fn link_expiry(&self) -> Result<JsDate> {
        date((self.ctx.now().millis() + LINK_REQUEST_TTL_MS) as f64)
    }

    async fn get_valid_request(&self, code: &str) -> Result<DiscordLinkRequest> {
        let request = self.discord.get_request_by_code(code).await?;
        request.filter(|request| request.expires_at >= self.ctx.now()).ok_or_else(unknown_code)
    }

    pub async fn get_link_request(&self, code: &str) -> Result<DiscordLinkRequestResponseDto> {
        let request = self.get_valid_request(code).await?;
        if allowlist_id(&request).is_some() {
            return Err(unknown_code());
        }
        Ok(DiscordLinkRequestResponseDto { discord_username: request.discord_username })
    }

    pub async fn confirm_link_request(&self, auth: &AuthDto, code: &str) -> Result<()> {
        let request = self.get_valid_request(code).await?;
        if allowlist_id(&request).is_some() {
            return Err(unknown_code());
        }
        let DiscordLinkRequest { id, discord_user_id, discord_username, .. } = &request;
        let link = self.discord.link(id, &auth.id, discord_user_id, discord_username).await?;
        link.map(|_| ()).ok_or_else(unknown_code)
    }

    pub async fn get_link(&self, discord_user_id: &str) -> Result<DiscordLink> {
        let link = self.discord.get_link_by_discord_user_id(discord_user_id).await?;
        link.ok_or_else(|| no_link(discord_user_id))
    }

    pub async fn update_link_username(&self, discord_user_id: &str, dto: &DiscordLinkUsernameUpdateDto) -> Result<()> {
        if !self.discord.update_username(discord_user_id, &dto.discord_username).await? {
            return Err(no_link(discord_user_id));
        }
        Ok(())
    }

    pub async fn create_invite_batch(&self, dto: DiscordInviteBatchCreateDto) -> Result<DiscordInviteBatchDto> {
        let batch = NewDiscordInviteBatch {
            guild_id: dto.guild_id,
            channel_id: dto.channel_id,
            message_id: Maybe::Absent,
            max_claims: dto.max_claims,
            created_by_discord_user_id: dto.created_by_discord_user_id,
        };
        let batch = self.discord.create_batch(batch).await?;
        Ok(DiscordInviteBatchDto { id: batch.id, max_claims: batch.max_claims, claimed: 0.0 })
    }

    pub async fn set_invite_batch_message(&self, batch_id: &str, dto: &DiscordInviteBatchMessageDto) -> Result<()> {
        if !self.discord.set_batch_message(batch_id, &dto.message_id).await? {
            return Err(no_batch(batch_id));
        }
        Ok(())
    }

    pub async fn create_invite(&self, dto: DiscordInviteCreateDto) -> Result<DiscordInviteCreatedDto> {
        let DiscordInviteCreateDto { discord_user_id, discord_username, batch_id } = dto;
        let batch_id = batch_id.as_deref();
        let invite_code = self.crypto.random_hex(16);
        let request = InviteRequest { code: self.crypto.random_hex(32), expires_at: self.link_expiry()? };
        let claim =
            self.discord.claim_invite(&discord_user_id, &discord_username, batch_id, &invite_code, request).await?;
        match claim {
            InviteClaimResult::Linked => Err(Error::conflict("ALREADY_LINKED")),
            InviteClaimResult::Used => Err(Error::conflict("INVITE_USED")),
            InviteClaimResult::Exhausted => Err(Error::conflict("BATCH_EXHAUSTED")),
            InviteClaimResult::Cancelled => Err(Error::conflict("BATCH_CANCELLED")),
            InviteClaimResult::UnknownBatch => Err(no_batch(batch_id.unwrap_or("undefined"))),
            InviteClaimResult::Ok { request, remaining } => {
                Ok(DiscordInviteCreatedDto { code: request.code, expires_at: request.expires_at, remaining })
            }
        }
    }

    pub async fn list_invite_batches(&self) -> Result<DiscordInviteBatchList> {
        Ok(DiscordInviteBatchList { items: self.discord.list_invite_batches().await? })
    }

    pub async fn get_invite_batch(&self, batch_id: &str) -> Result<DiscordInviteBatchStatus> {
        self.discord.get_invite_batch(batch_id).await?.ok_or_else(|| no_batch(batch_id))
    }

    pub async fn get_invite(&self, code: &str) -> Result<DiscordInviteResponseDto> {
        let request = self.get_valid_request(code).await?;
        if allowlist_id(&request).is_none() {
            return Err(unknown_code());
        }
        Ok(DiscordInviteResponseDto { discord_username: request.discord_username })
    }

    pub async fn create_ticket(&self, dto: DiscordTicketCreateDto) -> Result<DiscordTicket> {
        let ticket = NewDiscordTicket {
            thread_id: dto.thread_id,
            staff_thread_id: Maybe::or_null(dto.staff_thread_id),
            freshdesk_ticket_id: dto.freshdesk_ticket_id,
            discord_user_id: dto.discord_user_id,
            user_id: Maybe::or_null(dto.user_id),
            last_mirrored_message_id: Maybe::or_null(dto.last_mirrored_message_id),
            last_staff_mirrored_message_id: Maybe::or_null(dto.last_staff_mirrored_message_id),
        };
        self.discord.create_ticket(ticket).await
    }

    pub async fn get_ticket_by_thread(&self, thread_id: &str) -> Result<DiscordTicket> {
        let ticket = self.discord.get_ticket_by_thread(thread_id).await?;
        ticket.ok_or_else(|| Error::not_found(format!("No ticket for thread {thread_id}")))
    }

    pub async fn get_ticket_by_freshdesk_id(&self, freshdesk_ticket_id: &str) -> Result<DiscordTicket> {
        let ticket = self.discord.get_ticket_by_freshdesk_id(freshdesk_ticket_id).await?;
        ticket.ok_or_else(|| Error::not_found(format!("No ticket for Freshdesk ticket {freshdesk_ticket_id}")))
    }

    pub async fn list_open_tickets(&self) -> Result<DiscordTicketList> {
        Ok(DiscordTicketList { items: self.discord.list_open_tickets().await? })
    }

    pub async fn update_ticket(&self, id: &str, dto: DiscordTicketUpdateDto) -> Result<()> {
        let updates = DiscordTicketUpdate {
            email_subscribed: Maybe::or_absent(dto.email_subscribed),
            last_mirrored_message_id: Maybe::or_absent(dto.last_mirrored_message_id),
            last_staff_mirrored_message_id: Maybe::or_absent(dto.last_staff_mirrored_message_id),
            last_freshdesk_conversation_id: Maybe::or_absent(dto.last_freshdesk_conversation_id),
            closed_at: match dto.closed {
                None => Maybe::Absent,
                Some(true) => self.ctx.now().into(),
                Some(false) => Maybe::Null,
            },
        };
        if !self.discord.update_ticket(id, updates).await? {
            return Err(Error::not_found(format!("No ticket with id {id}")));
        }
        Ok(())
    }

    pub async fn enable_support_mode(
        &self,
        thread_id: &str,
        dto: &DiscordSupportModeEnableDto,
    ) -> Result<DiscordSupportModeDto> {
        let link = self.get_link(&dto.discord_user_id).await?;
        let granted = self.discord.grant_ticket_feature(thread_id, &link.user_id, SUPPORT_LOG_STREAMING.key).await?;
        let status = if granted { DiscordSupportModeStatus::Enabled } else { DiscordSupportModeStatus::AlreadyEnabled };
        Ok(DiscordSupportModeDto { status })
    }

    pub async fn list_support_mode_tickets(&self) -> Result<DiscordSupportModeTicketListDto> {
        let thread_ids = self.discord.list_ticket_feature_grants(SUPPORT_LOG_STREAMING.key).await?;
        let items = thread_ids.into_iter().map(|thread_id| DiscordSupportModeTicket { thread_id }).collect();
        Ok(DiscordSupportModeTicketListDto { items })
    }

    pub async fn disable_support_mode(&self, thread_id: &str) -> Result<()> {
        self.discord.revoke_ticket_feature(thread_id, SUPPORT_LOG_STREAMING.key).await
    }

    pub async fn list_pending_testers(&self) -> Result<DiscordPendingTestersDto> {
        let (grants, welcomes) =
            try_join!(self.discord.list_ungranted_testers(), self.discord.list_unwelcomed_testers())?;
        Ok(DiscordPendingTestersDto { grants: testers(grants), welcomes: testers(welcomes) })
    }

    pub async fn mark_tester_role_granted(&self, discord_user_id: &str, dto: &DiscordTesterGrantDto) -> Result<()> {
        self.discord.mark_tester_role_granted(discord_user_id, dto.needs_welcome).await
    }

    pub async fn mark_tester_welcomed(&self, discord_user_id: &str) -> Result<()> {
        self.discord.mark_tester_welcomed(discord_user_id).await
    }

    pub async fn get_user_summary(&self, user_id: &str) -> Result<DiscordUserSummaryDto> {
        let summary = self.discord.get_user_summary(user_id).await?;
        let summary = summary.ok_or_else(|| Error::not_found(format!("No user with id {user_id}")))?;
        Ok(DiscordUserSummaryDto {
            id: summary.id,
            name: summary.name,
            email: summary.email,
            created_at: summary.created_at,
            connection_count: count(summary.connection_count),
            repository_count: count(summary.repository_count),
            last_seen_at: summary.last_seen_at,
        })
    }
}
