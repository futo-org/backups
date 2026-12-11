import { renderFamilyInviteEmail } from '@common/emails';
import { FAMILY_REJOIN_WAIT_DAYS, FAMILY_REJOIN_WAIT_MS, FeatureFlags } from '@common/server';
import { EmailRepository } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Selectable } from 'kysely';
import { INVITE_TTL } from 'src/constants.js';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  FamilyInviteCreateRequestDto,
  FamilyInviteCreateResponseDto,
  FamilyInviteDto,
  FamilyInvitePreviewDto,
  FamilyResponseDto,
} from 'src/dto/api/family.dto.js';
import { DatabaseLock } from 'src/enum.js';
import { apiEnv } from 'src/env.api.js';
import { BillingAccountRepository, Membership } from 'src/repositories/billingAccount.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { BillingAccountInviteTable } from 'src/schema/tables/billingAccountInvite.table.js';
import { BillingCheckoutService } from 'src/services/api/billingCheckout.service.js';
import { formatUtcDay } from 'src/utils/usageMath.js';

class FamilyInviteNotFoundException extends NotFoundException {
  constructor() {
    super('This family invite is invalid, expired or already used');
  }
}

@Injectable()
export class FamilyService {
  constructor(
    private readonly billingAccounts: BillingAccountRepository,
    private readonly checkouts: BillingCheckoutService,
    private readonly database: DatabaseRepository,
    private readonly crypto: CryptoRepository,
    private readonly email: EmailRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async get(auth: AuthDto): Promise<FamilyResponseDto> {
    const membership = await this.billingAccounts.getOrCreateMembership(auth.id);
    const isOwner = membership.ownerId === auth.id;
    const [members, invites] = await Promise.all([
      this.billingAccounts.getMembers(membership.billingAccountId),
      isOwner ? this.billingAccounts.getPendingInvites(membership.billingAccountId) : [],
    ]);
    const usage = members.map((member) => Number(member.billableBytes ?? 0));

    return {
      id: membership.billingAccountId,
      isOwner,
      canInvite: isOwner && auth.features[FeatureFlags.families.key] === true,
      members: members.map((member, index) => ({
        userId: member.id,
        name: member.name,
        email: member.email,
        joinedAt: member.joinedAt,
        isOwner: member.id === membership.ownerId,
        billableBytes: isOwner || member.id === auth.id ? usage[index] : null,
      })),
      invites: invites.map((invite) => toInviteDto(invite)),
      totalBillableBytes: isOwner ? usage.reduce((total, bytes) => total + bytes, 0) : null,
    };
  }

  async invite(auth: AuthDto, dto: FamilyInviteCreateRequestDto): Promise<FamilyInviteCreateResponseDto> {
    const email = dto.email.toLowerCase();
    const membership = await this.getOwnedMembership(auth);

    const members = await this.billingAccounts.getMembers(membership.billingAccountId);
    if (members.some((member) => member.email.toLowerCase() === email)) {
      throw new ConflictException(`${email} is already in your family`);
    }

    const token = this.crypto.randomHex(32);
    const invite = await this.billingAccounts.withTransaction(async (billingAccounts) => {
      await billingAccounts.lockAccounts([membership.billingAccountId]);
      await billingAccounts.revokePendingInvites(membership.billingAccountId, { email });
      return billingAccounts.createInvite({
        billingAccountId: membership.billingAccountId,
        email,
        tokenHash: this.crypto.sha256Hex(token),
        expiresAt: new Date(Date.now() + INVITE_TTL.toMillis()),
      });
    });

    const inviteUrl = familyInviteUrl(token);
    const emailSent = await this.sendInviteEmail(invite.id, email, auth.name, inviteUrl);

    return { invite: { ...toInviteDto(invite), emailSent }, inviteUrl };
  }

  async revokeInvite(auth: AuthDto, id: string): Promise<void> {
    const membership = await this.getOwnedMembership(auth);
    if (!(await this.billingAccounts.revokePendingInvites(membership.billingAccountId, { id }))) {
      throw new NotFoundException(`No pending invite with id ${id}`);
    }
  }

  async preview(token: string): Promise<FamilyInvitePreviewDto> {
    const invite = await this.billingAccounts.getPendingInviteByTokenHash(this.crypto.sha256Hex(token));
    if (!invite) {
      throw new FamilyInviteNotFoundException();
    }
    return { ownerName: invite.ownerName, expiresAt: invite.expiresAt };
  }

  async join(auth: AuthDto, token: string): Promise<void> {
    const cancelledPayments = await this.database.withLock(DatabaseLock.UserBilling, auth.id, async () => {
      await this.billingAccounts.withTransaction((billingAccounts) => this.getJoin(billingAccounts, auth, token));
      const cancelledPayments = await this.checkouts.closeCheckoutsToJoinFamily(auth.id);
      await this.billingAccounts.withTransaction(async (billingAccounts) => {
        const { membership, invite } = await this.getJoin(billingAccounts, auth, token);
        await billingAccounts.markInviteAccepted(invite.id, auth.id);
        await billingAccounts.moveMember(auth.id, invite.billingAccountId);
        await billingAccounts.deleteAccount(membership.billingAccountId);
      });

      return cancelledPayments;
    });

    await this.checkouts.syncCancelledPayments(cancelledPayments);
  }

  async removeMember(auth: AuthDto, userId: string): Promise<void> {
    if (userId === auth.id) {
      throw new BadRequestException('The family owner cannot be removed');
    }
    const membership = await this.getOwnedMembership(auth);
    await this.detach(userId, membership.billingAccountId);
  }

  async leave(auth: AuthDto): Promise<void> {
    const membership = await this.billingAccounts.getOrCreateMembership(auth.id);
    if (membership.ownerId === auth.id) {
      throw new BadRequestException('The family owner cannot leave; remove the other members instead');
    }
    await this.detach(auth.id, membership.billingAccountId);
  }

  private async detach(userId: string, billingAccountId: string) {
    await this.billingAccounts.withTransaction(async (billingAccounts) => {
      await billingAccounts.lockUser(userId);
      const membership = await billingAccounts.getMembership(userId, { forUpdate: true });
      if (membership?.billingAccountId !== billingAccountId) {
        throw new NotFoundException(`User ${userId} is not in this family`);
      }
      await billingAccounts.moveMember(userId, await billingAccounts.getOrCreateOwnedAccount(userId));
    });
  }

  private async getJoin(billingAccounts: BillingAccountRepository, auth: AuthDto, token: string) {
    const membership = await billingAccounts.getOrCreateMembership(auth.id, { forUpdate: true });
    const invite = await billingAccounts.getPendingInviteByTokenHash(this.crypto.sha256Hex(token), {
      forUpdate: true,
    });

    if (!invite) {
      throw new FamilyInviteNotFoundException();
    }

    await billingAccounts.lockAccounts([membership.billingAccountId, invite.billingAccountId]);

    if (invite.billingAccountId === membership.billingAccountId) {
      throw new ConflictException('You are already in this family');
    }

    if (membership.ownerId !== auth.id) {
      throw new ConflictException('Leave your current family before joining another');
    }

    const memberCount = await billingAccounts.countMembers(membership.billingAccountId);

    if (memberCount > 1) {
      throw new ConflictException('Remove the members of your own family before joining another');
    }

    const leftAt = await billingAccounts.getLastLeftFamilyAt(auth.id);
    const availableAt = leftAt && new Date(leftAt.getTime() + FAMILY_REJOIN_WAIT_MS);

    if (availableAt && availableAt > new Date()) {
      throw new ConflictException(
        `You left a family in the last ${FAMILY_REJOIN_WAIT_DAYS} days. You can join one again after ${formatUtcDay(availableAt)}.`,
      );
    }

    return { membership, invite };
  }

  private async getOwnedMembership(auth: AuthDto): Promise<Membership> {
    const membership = await this.billingAccounts.getOrCreateMembership(auth.id);
    if (membership.ownerId !== auth.id) {
      throw new ForbiddenException('Only the family owner can manage the family');
    }
    return membership;
  }

  private async sendInviteEmail(inviteId: string, to: string, ownerName: string, inviteUrl: string) {
    if (!this.email.isEnabled()) {
      return false;
    }
    try {
      await this.email.send({ to, tag: 'family-invite', ...(await renderFamilyInviteEmail({ ownerName, inviteUrl })) });
      await this.billingAccounts.markInviteEmailSent(inviteId);
      return true;
    } catch (error) {
      this.logger.error(error, 'Failed to send family invite email');
      return false;
    }
  }
}

const familyInviteUrl = (token: string) => {
  const url = new URL('/family/join', new URL(apiEnv.OIDC_REDIRECT_URI).origin);
  url.searchParams.set('token', token);
  return url.href;
};

const toInviteDto = (invite: Selectable<BillingAccountInviteTable>): FamilyInviteDto => ({
  id: invite.id,
  email: invite.email,
  createdAt: invite.createdAt,
  expiresAt: invite.expiresAt,
  emailSent: invite.emailSentAt !== null,
});
