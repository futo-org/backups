import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { UserFamilyResponseDto } from 'src/dto/admin/family.dto.js';
import {
  UserDiscordLinkDto,
  UserDiscordLinkRequestDto,
  UserGetResponseDto,
  UserListQueryDto,
  UserListResponseDto,
  UserUpdateRequestDto,
  UserUpdateResponseDto,
} from 'src/dto/admin/user.dto.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { DiscordLinkRepository } from 'src/repositories/discordLink.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { resolveLimit } from 'src/utils/pagination.js';

@Injectable()
export class UserService {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly discordLinks: DiscordLinkRepository,
    private readonly billingAccounts: BillingAccountRepository,
  ) {}

  list(query: UserListQueryDto): Promise<UserListResponseDto> {
    return this.users.list({
      cursor: query.cursor,
      limit: resolveLimit(query.limit),
      q: query.q || undefined,
      sort: query.sort ?? 'createdAt',
      order: query.order ?? 'desc',
    });
  }

  async get(id: string): Promise<UserGetResponseDto> {
    const [user, link] = await Promise.all([this.users.get(id), this.discordLinks.getByUserId(id)]);
    return { user, discordLink: link ? toDiscordLinkDto(link) : null };
  }

  async getFamily(id: string): Promise<UserFamilyResponseDto> {
    const membership = await this.billingAccounts.getMembership(id);
    if (!membership) {
      return { family: null };
    }
    const [members, invites] = await Promise.all([
      this.billingAccounts.getMembers(membership.billingAccountId),
      this.billingAccounts.getPendingInvites(membership.billingAccountId),
    ]);
    return {
      family: {
        id: membership.billingAccountId,
        ownerId: membership.ownerId,
        members: members.map(({ id: userId, name, email, joinedAt }) => ({
          userId,
          name,
          email,
          joinedAt,
          isOwner: userId === membership.ownerId,
        })),
        invites: invites.map(({ id, email, createdAt, expiresAt }) => ({ id, email, createdAt, expiresAt })),
      },
    };
  }

  async linkDiscord(id: string, dto: UserDiscordLinkRequestDto): Promise<UserDiscordLinkDto> {
    await this.users.get(id);
    const link = await this.discordLinks.link(id, dto.discordUserId, dto.discordUsername ?? '');
    return toDiscordLinkDto(link);
  }

  async unlinkDiscord(id: string): Promise<void> {
    if (!(await this.discordLinks.unlink(id))) {
      throw new NotFoundException(`No discord link for user ${id}`);
    }
  }

  async update(id: string, dto: UserUpdateRequestDto): Promise<UserUpdateResponseDto> {
    if (dto.disabled === true) {
      await this.sessions.deleteByUser(id);
    }
    await this.users.update(id, dto);
    return { user: await this.users.get(id) };
  }

  async delete(id: string): Promise<void> {
    if (await this.users.hasRepositories(id)) {
      throw new ConflictException('Cannot delete a user that still owns repositories');
    }
    await this.users.delete(id);
  }
}

const toDiscordLinkDto = (link: {
  discordUserId: string;
  discordUsername: string;
  createdAt: Date;
}): UserDiscordLinkDto => ({
  discordUserId: link.discordUserId,
  discordUsername: link.discordUsername,
  createdAt: link.createdAt,
});
