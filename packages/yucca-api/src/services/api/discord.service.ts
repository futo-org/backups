import { FeatureFlags } from '@common/server';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Duration } from 'luxon';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  DiscordInviteBatchCreateDto,
  DiscordInviteBatchDto,
  DiscordInviteBatchListDto,
  DiscordInviteBatchMessageDto,
  DiscordInviteBatchStatusDto,
  DiscordInviteCreateDto,
  DiscordInviteCreatedDto,
  DiscordInviteResponseDto,
  DiscordLinkDto,
  DiscordLinkRequestCreateDto,
  DiscordLinkRequestCreatedDto,
  DiscordLinkRequestResponseDto,
  DiscordLinkUsernameUpdateDto,
  DiscordPendingTestersDto,
  DiscordSupportModeDto,
  DiscordSupportModeEnableDto,
  DiscordSupportModeTicketListDto,
  DiscordTesterGrantDto,
  DiscordTicketCreateDto,
  DiscordTicketDto,
  DiscordTicketListDto,
  DiscordTicketUpdateDto,
  DiscordUserSummaryDto,
} from 'src/dto/api/discord.dto.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DiscordRepository } from 'src/repositories/discord.repository.js';

const LINK_REQUEST_TTL = Duration.fromObject({ minutes: 10 });

@Injectable()
export class DiscordService {
  constructor(
    private readonly discord: DiscordRepository,
    private readonly crypto: CryptoRepository,
  ) {}

  async createLinkRequest(dto: DiscordLinkRequestCreateDto): Promise<DiscordLinkRequestCreatedDto> {
    await this.discord.deleteExpiredRequests();
    const request = await this.discord.createRequest({
      code: this.crypto.randomHex(32),
      discordUserId: dto.discordUserId,
      discordUsername: dto.discordUsername,
      expiresAt: new Date(Date.now() + LINK_REQUEST_TTL.toMillis()),
    });
    return { code: request.code, expiresAt: request.expiresAt };
  }

  private async getValidRequest(code: string) {
    const request = await this.discord.getRequestByCode(code);
    if (!request || request.expiresAt.getTime() < Date.now()) {
      throw new NotFoundException('Unknown or expired link code');
    }
    return request;
  }

  async getLinkRequest(code: string): Promise<DiscordLinkRequestResponseDto> {
    const request = await this.getValidRequest(code);
    if (request.allowlistId) {
      throw new NotFoundException('Unknown or expired link code');
    }
    return { discordUsername: request.discordUsername };
  }

  async confirmLinkRequest(auth: AuthDto, code: string): Promise<void> {
    const request = await this.getValidRequest(code);
    if (request.allowlistId) {
      throw new NotFoundException('Unknown or expired link code');
    }
    const link = await this.discord.link(request.id, auth.id, request.discordUserId, request.discordUsername);
    if (!link) {
      throw new NotFoundException('Unknown or expired link code');
    }
  }

  async getLink(discordUserId: string): Promise<DiscordLinkDto> {
    const link = await this.discord.getLinkByDiscordUserId(discordUserId);
    if (!link) {
      throw new NotFoundException(`No link for Discord user ${discordUserId}`);
    }
    return link;
  }

  async updateLinkUsername(discordUserId: string, dto: DiscordLinkUsernameUpdateDto): Promise<void> {
    if (!(await this.discord.updateUsername(discordUserId, dto.discordUsername))) {
      throw new NotFoundException(`No link for Discord user ${discordUserId}`);
    }
  }

  async createInviteBatch(dto: DiscordInviteBatchCreateDto): Promise<DiscordInviteBatchDto> {
    const batch = await this.discord.createBatch({
      guildId: dto.guildId,
      channelId: dto.channelId,
      maxClaims: dto.maxClaims,
      createdByDiscordUserId: dto.createdByDiscordUserId,
    });
    return { id: batch.id, maxClaims: batch.maxClaims, claimed: 0 };
  }

  async setInviteBatchMessage(batchId: string, dto: DiscordInviteBatchMessageDto): Promise<void> {
    if (!(await this.discord.setBatchMessage(batchId, dto.messageId))) {
      throw new NotFoundException(`No invite batch with id ${batchId}`);
    }
  }

  async createInvite(dto: DiscordInviteCreateDto): Promise<DiscordInviteCreatedDto> {
    const claim = await this.discord.claimInvite(
      dto.discordUserId,
      dto.discordUsername,
      dto.batchId ?? null,
      this.crypto.randomHex(16),
      { code: this.crypto.randomHex(32), expiresAt: new Date(Date.now() + LINK_REQUEST_TTL.toMillis()) },
    );
    switch (claim.status) {
      case 'linked': {
        throw new ConflictException('ALREADY_LINKED');
      }
      case 'used': {
        throw new ConflictException('INVITE_USED');
      }
      case 'exhausted': {
        throw new ConflictException('BATCH_EXHAUSTED');
      }
      case 'cancelled': {
        throw new ConflictException('BATCH_CANCELLED');
      }
      case 'unknownBatch': {
        throw new NotFoundException(`No invite batch with id ${dto.batchId}`);
      }
    }
    const request = claim.request;
    return { code: request.code, expiresAt: request.expiresAt, remaining: claim.remaining };
  }

  async listInviteBatches(): Promise<DiscordInviteBatchListDto> {
    return { items: await this.discord.listInviteBatches() };
  }

  async getInviteBatch(batchId: string): Promise<DiscordInviteBatchStatusDto> {
    const batch = await this.discord.getInviteBatch(batchId);
    if (!batch) {
      throw new NotFoundException(`No invite batch with id ${batchId}`);
    }
    return batch;
  }

  async getInvite(code: string): Promise<DiscordInviteResponseDto> {
    const request = await this.getValidRequest(code);
    if (!request.allowlistId) {
      throw new NotFoundException('Unknown or expired link code');
    }
    return { discordUsername: request.discordUsername };
  }

  createTicket(dto: DiscordTicketCreateDto): Promise<DiscordTicketDto> {
    return this.discord.createTicket({
      threadId: dto.threadId,
      staffThreadId: dto.staffThreadId ?? null,
      freshdeskTicketId: dto.freshdeskTicketId,
      discordUserId: dto.discordUserId,
      userId: dto.userId ?? null,
      lastMirroredMessageId: dto.lastMirroredMessageId ?? null,
      lastStaffMirroredMessageId: dto.lastStaffMirroredMessageId ?? null,
    });
  }

  async getTicketByThread(threadId: string): Promise<DiscordTicketDto> {
    const ticket = await this.discord.getTicketByThread(threadId);
    if (!ticket) {
      throw new NotFoundException(`No ticket for thread ${threadId}`);
    }
    return ticket;
  }

  async getTicketByFreshdeskId(freshdeskTicketId: string): Promise<DiscordTicketDto> {
    const ticket = await this.discord.getTicketByFreshdeskId(freshdeskTicketId);
    if (!ticket) {
      throw new NotFoundException(`No ticket for Freshdesk ticket ${freshdeskTicketId}`);
    }
    return ticket;
  }

  async listOpenTickets(): Promise<DiscordTicketListDto> {
    return { items: await this.discord.listOpenTickets() };
  }

  async updateTicket(id: string, dto: DiscordTicketUpdateDto): Promise<void> {
    const { closed, ...updates } = dto;
    const updated = await this.discord.updateTicket(id, {
      ...updates,
      ...(closed === undefined ? {} : { closedAt: closed ? new Date() : null }),
    });
    if (!updated) {
      throw new NotFoundException(`No ticket with id ${id}`);
    }
  }

  async enableSupportMode(threadId: string, dto: DiscordSupportModeEnableDto): Promise<DiscordSupportModeDto> {
    const link = await this.getLink(dto.discordUserId);
    const granted = await this.discord.grantTicketFeature(threadId, link.userId, FeatureFlags.supportLogStreaming.key);
    return { status: granted ? 'enabled' : 'already-enabled' };
  }

  async listSupportModeTickets(): Promise<DiscordSupportModeTicketListDto> {
    const threadIds = await this.discord.listTicketFeatureGrants(FeatureFlags.supportLogStreaming.key);
    return { items: threadIds.map((threadId) => ({ threadId })) };
  }

  disableSupportMode(threadId: string): Promise<void> {
    return this.discord.revokeTicketFeature(threadId, FeatureFlags.supportLogStreaming.key);
  }

  async listPendingTesters(): Promise<DiscordPendingTestersDto> {
    const [grants, welcomes] = await Promise.all([
      this.discord.listUngrantedTesters(),
      this.discord.listUnwelcomedTesters(),
    ]);
    return {
      grants: grants.map((discordUserId) => ({ discordUserId })),
      welcomes: welcomes.map((discordUserId) => ({ discordUserId })),
    };
  }

  markTesterRoleGranted(discordUserId: string, dto: DiscordTesterGrantDto): Promise<void> {
    return this.discord.markTesterRoleGranted(discordUserId, dto.needsWelcome);
  }

  markTesterWelcomed(discordUserId: string): Promise<void> {
    return this.discord.markTesterWelcomed(discordUserId);
  }

  async getUserSummary(userId: string): Promise<DiscordUserSummaryDto> {
    const summary = await this.discord.getUserSummary(userId);
    if (!summary) {
      throw new NotFoundException(`No user with id ${userId}`);
    }
    return {
      ...summary,
      connectionCount: Number(summary.connectionCount ?? 0),
      repositoryCount: Number(summary.repositoryCount ?? 0),
    };
  }
}
