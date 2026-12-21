import { FAMILY_REJOIN_WAIT_MS } from '@common/server';
import { ConflictException, Injectable, NotFoundException, NotImplementedException } from '@nestjs/common';
import { UserFamilyLiftWaitRequestDto, UserFamilyResponseDto } from 'src/dto/admin/family.dto.js';
import {
  UserAccountDeletionRequestDto,
  UserDiscordLinkDto,
  UserDiscordLinkRequestDto,
  UserGetResponseDto,
  UserListQueryDto,
  UserListResponseDto,
  UserUpdateRequestDto,
  UserUpdateResponseDto,
} from 'src/dto/admin/user.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { ClerkRepository } from 'src/repositories/clerk.repository.js';
import { DiscordLinkRepository } from 'src/repositories/discordLink.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { AuditAction } from 'src/schema/enum.js';
import { BillingAdminService } from 'src/services/admin/billingAdmin.service.js';
import { resolveLimit } from 'src/utils/pagination.js';

@Injectable()
export class UserService {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly discordLinks: DiscordLinkRepository,
    private readonly billingAccounts: BillingAccountRepository,
    private readonly billingAdmin: BillingAdminService,
    private readonly clerk: ClerkRepository,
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
    const leftSince = new Date(Date.now() - FAMILY_REJOIN_WAIT_MS);
    const [membership, departure] = await Promise.all([
      this.billingAccounts.getMembership(id),
      this.billingAccounts.getLatestWaitingDeparture(id, leftSince),
    ]);

    const rejoinAvailableAt = departure?.leftAt ? new Date(departure.leftAt.getTime() + FAMILY_REJOIN_WAIT_MS) : null;

    if (!membership) {
      return { family: null, rejoinAvailableAt };
    }
    const [members, invites] = await Promise.all([
      this.billingAccounts.getMembers(membership.billingAccountId),
      this.billingAccounts.getPendingInvites(membership.billingAccountId),
    ]);
    return {
      rejoinAvailableAt,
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

  async liftFamilyWait(auth: AuthDto, id: string, dto: UserFamilyLiftWaitRequestDto): Promise<void> {
    const leftSince = new Date(Date.now() - FAMILY_REJOIN_WAIT_MS);
    const isLifted = await this.billingAccounts.liftRejoinWait(id, leftSince, {
      action: AuditAction.LiftFamilyWait,
      userId: id,
      detail: { staffSub: auth.sub, reason: dto.reason },
    });

    if (!isLifted) {
      throw new ConflictException('This user is not waiting to join a family');
    }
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
    if (dto.disabled === false) {
      const { deletionRequestedAt } = await this.users.get(id);
      if (deletionRequestedAt) {
        throw new ConflictException('This account is being deleted');
      }
    }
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

    if (await this.users.hasOpenBilling(id)) {
      throw new ConflictException('Cannot delete a user with an open subscription or checkout');
    }

    await this.users.delete(id);
  }

  async deleteAccount(auth: AuthDto, id: string, { reason, deleteFromAuthProvider }: UserAccountDeletionRequestDto) {
    if (deleteFromAuthProvider && !this.clerk.isConfigured()) {
      throw new NotImplementedException('CLERK_SECRET_KEY is not configured');
    }

    const user = await this.users.get(id);
    await this.billingAdmin.closeForAccountDeletion({ userId: id, staffSub: auth.sub, reason });

    if (deleteFromAuthProvider) {
      await this.clerk.deleteUser(user.sub);
    }

    await this.users.requestDeletion(id, {
      action: AuditAction.DeleteAccount,
      userId: id,
      detail: {
        staffSub: auth.sub,
        reason,
        user: { id, sub: user.sub, email: user.email },
        deleteFromAuthProvider,
      },
    });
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
