import { LoggerRepository } from '@common/server/otel';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  BillingDomainEntitlementCreateDto,
  BillingEntitlementDto,
  BillingEntitlementListDto,
  StorageCreditIssueDto,
  UserBillingEntitlementCreatedDto,
  UserBillingEntitlementCreateDto,
  UserBillingEntitlementsDto,
} from 'src/dto/admin/billing.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { StorageCreditRepository } from 'src/repositories/storageCredit.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { BillingService } from 'src/services/billing.service.js';
import { StorageGrantEmailService } from 'src/services/storageGrantEmail.service.js';

@Injectable()
export class BillingEntitlementService {
  constructor(
    private readonly billing: BillingService,
    private readonly notifications: StorageGrantEmailService,
    private readonly entitlements: BillingEntitlementRepository,
    private readonly credits: StorageCreditRepository,
    private readonly users: UserRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async getUserEntitlements(userId: string): Promise<UserBillingEntitlementsDto> {
    await this.getUser(userId);
    const payerId = await this.billing.getPayerId(userId);
    const [current, entitlements, storageCredits] = await Promise.all([
      this.billing.getEntitlement(payerId),
      this.entitlements.getForUser(userId),
      this.credits.balances(userId, new Date()),
    ]);

    return { storageCredits, familyOwnerId: payerId === userId ? undefined : payerId, current, entitlements };
  }

  async listEntitlements(): Promise<BillingEntitlementListDto> {
    return { entitlements: await this.entitlements.list() };
  }

  async issueStorageCredits(auth: AuthDto, userId: string, dto: StorageCreditIssueDto) {
    const user = await this.getUser(userId);
    const { credit, created } = await this.credits.issue({
      userId,
      source: 'staff',
      reference: dto.requestId,
      megabyteMonths: dto.gigabyteMonths * 1000,
      reason: dto.reason,
      createdBy: auth.sub,
      createdAt: new Date(),
      endsAt: this.toEndsAt(dto.endsAt),
    });
    const emailStatus = created
      ? await this.notifications.send(
          user,
          {
            id: credit.id,
            freeGigabytes: dto.gigabyteMonths,
            requiresSubscription: false,
            keepMinimum: false,
            isCredit: true,
            endsAt: credit.endsAt,
          },
          dto.emailTemplate,
        )
      : undefined;
    this.logger.info({ creditId: credit.id, created, staff: auth.sub }, 'Storage credit request');
    return { id: credit.id, created, emailStatus };
  }

  async revokeStorageCredits(auth: AuthDto, userId: string, id: string) {
    if (!(await this.credits.revoke(userId, id, auth.sub))) {
      throw new ConflictException('These credits cannot be withdrawn. Refresh the balance.');
    }
    this.logger.info({ creditId: id, staff: auth.sub }, 'Unused storage credits withdrawn');
  }

  async addUserEntitlement(
    auth: AuthDto,
    userId: string,
    {
      endsAt,
      reason,
      freeGigabytes,
      requiresSubscription,
      keepMinimum,
      emailTemplate,
    }: UserBillingEntitlementCreateDto,
  ): Promise<UserBillingEntitlementCreatedDto> {
    const user = await this.getUser(userId);
    const entitlement = await this.entitlements.create({
      userId,
      freeGigabytes,
      requiresSubscription,
      keepMinimum,
      endsAt: this.toEndsAt(endsAt),
      reason,
      createdBy: auth.sub,
      createdAt: new Date(),
    });
    this.logger.info(`Entitlement ${entitlement.id} granted to user ${userId} by ${auth.sub}`);

    const emailStatus = await this.notifications.send(user, entitlement, emailTemplate);
    return { ...entitlement, email: user.email, emailStatus };
  }

  async addDomainEntitlement(
    auth: AuthDto,
    { domain, endsAt, reason, requiresSubscription, keepMinimum }: BillingDomainEntitlementCreateDto,
  ): Promise<BillingEntitlementDto> {
    const entitlement = await this.entitlements.create({
      domain,
      requiresSubscription,
      keepMinimum,
      endsAt: this.toEndsAt(endsAt),
      reason,
      createdBy: auth.sub,
      createdAt: new Date(),
    });
    this.logger.info(`Entitlement ${entitlement.id} granted to @${domain} by ${auth.sub}`);

    return { ...entitlement, email: null };
  }

  async revokeEntitlement(auth: AuthDto, id: string): Promise<BillingEntitlementDto> {
    const existing = await this.entitlements.get(id);

    if (!existing) {
      throw new NotFoundException('Entitlement not found');
    }

    const revoked = await this.entitlements.revoke(id, auth.sub);

    if (!revoked) {
      throw new ConflictException('This entitlement is already revoked');
    }

    this.logger.info(`Entitlement ${id} revoked by ${auth.sub}`);

    return { ...revoked, email: existing.email };
  }

  private toEndsAt(endsAt: Date | null) {
    if (endsAt !== null && endsAt <= new Date()) {
      throw new BadRequestException('Choose an end date in the future');
    }

    return endsAt;
  }

  private async getUser(userId: string) {
    const user = await this.users.getById(userId);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }
}
