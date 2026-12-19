import { storageGrantMessage } from '@common/server';
import { LoggerRepository } from '@common/server/otel';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { StorageOfferClaimDto, StorageOfferCreateDto, StorageOfferMemberDto } from 'src/dto/storageOffer.dto.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { isOpen, StorageOfferRepository } from 'src/repositories/storageOffer.repository.js';
import { BillingService } from 'src/services/billing.service.js';
import { StorageGrantEmailService } from 'src/services/storageGrantEmail.service.js';

const describe = (offer: StorageOfferCreateDto, member = false) => {
  const { allowance, terms, expires, familyNotice, note } = storageGrantMessage(
    offer.emailTemplate ?? 'generic',
    offer,
    member,
  );
  return {
    allowance,
    terms,
    expires,
    familyNotice,
    note,
    thankYou: offer.emailTemplate === 'thank_you',
    keepMinimum: offer.keepMinimum,
  };
};

@Injectable()
export class StorageOfferService {
  constructor(
    private readonly offers: StorageOfferRepository,
    private readonly accounts: BillingAccountRepository,
    private readonly billing: BillingService,
    private readonly notifications: StorageGrantEmailService,
    private readonly logger: LoggerRepository,
  ) {}

  async create(createdBy: string, dto: StorageOfferCreateDto) {
    if (dto.endsAt && dto.endsAt <= new Date()) {
      throw new BadRequestException('Choose an end date in the future');
    }
    const offer = await this.offers.create(createdBy, dto);
    this.logger.info(`Storage offer ${offer.id} created by ${createdBy}`);
    return { ...offer, claimCount: 0 };
  }

  async list() {
    const offers = await this.offers.list();
    return { offers: offers.map((offer) => ({ ...offer, claimCount: Number(offer.claimCount) })) };
  }

  async claims(id: string) {
    if (!(await this.offers.get(id))) {
      throw new NotFoundException('Storage offer not found');
    }
    const rows = await this.offers.claims(id);
    const usage = await this.accounts.sumStoredBytesByOwner(rows.flatMap(({ userId }) => (userId ? [userId] : [])));
    return { claims: rows.map((row) => ({ ...row, storedBytes: row.userId ? (usage.get(row.userId) ?? 0) : null })) };
  }

  async close(closedBy: string, id: string) {
    if (!(await this.offers.close(closedBy, id))) {
      throw new ConflictException('This offer is no longer open');
    }
    this.logger.info(`Storage offer ${id} closed by ${closedBy}`);
  }

  async announcement(id: string) {
    const offer = await this.offers.get(id);
    return isOpen(offer, new Date()) ? { status: 'open', ...describe(offer) } : { status: 'closed' };
  }

  async preview(id: string, member: StorageOfferMemberDto) {
    const result = await this.offers.preview(id, member);
    if (result.status !== 'available') {
      return result;
    }
    const { offer, user } = result;
    const familyMember = (await this.billing.getPayerId(user.id)) !== user.id;
    const [local, domain] = user.email.split('@');
    return {
      status: 'available',
      userId: user.id,
      account: `${local.slice(0, 2)}•••@${domain}`,
      ...describe(offer, familyMember),
    };
  }

  async claim(id: string, member: StorageOfferClaimDto) {
    const result = await this.offers.claim(id, member, member.expectedUserId);
    if (result.status !== 'claimed') {
      return result;
    }
    const { entitlement, user, emailTemplate } = result;
    this.logger.info(`Storage offer ${id} claimed as entitlement ${entitlement.id}`);
    await this.notifications.send(user, entitlement, emailTemplate);
    return { status: 'claimed' };
  }
}
