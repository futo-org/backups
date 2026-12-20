import { Injectable } from '@nestjs/common';
import { env } from 'src/env.js';
import { z } from 'zod';

const INVITE_BATCH_LOOKUP_TIMEOUT_MS = 10_000;
const SUPPORT_MODE_TIMEOUT_MS = 10_000;
const TESTER_LIST_TIMEOUT_MS = 10_000;

const storageTerms = z.object({
  allowance: z.string(),
  terms: z.string(),
  expires: z.string(),
  familyNotice: z.string().nullable(),
  note: z.string(),
  thankYou: z.boolean(),
  keepMinimum: z.boolean(),
});
const unavailable = z.object({
  status: z.enum([
    'closed',
    'link_required',
    'link_changed',
    'already_claimed',
    'already_granted',
    'disabled',
    'ineligible',
  ]),
});
const storageAnnouncement = z.union([
  z.object({ status: z.enum(['closed', 'not_found']) }),
  storageTerms.extend({ status: z.literal('open') }),
]);
const storagePreview = z.union([
  unavailable,
  storageTerms.extend({
    status: z.literal('available'),
    revision: z.int().positive(),
    userId: z.uuid(),
    account: z.string(),
  }),
]);
const storageClaim = z.union([unavailable, z.object({ status: z.enum(['claimed', 'offer_changed']) })]);

const linkRequestCreatedSchema = z.object({
  code: z.string(),
  expiresAt: z.coerce.date(),
});

const linkSchema = z.object({
  userId: z.string(),
  discordUserId: z.string(),
  discordUsername: z.string(),
});

const inviteBatchCreatedSchema = z.object({
  id: z.string(),
});

const inviteBatchSchema = z.object({
  id: z.string(),
  guildId: z.string(),
  channelId: z.string(),
  messageId: z.string().nullable(),
  maxClaims: z.number().int().positive(),
  remaining: z.number().int().nonnegative(),
  cancelledAt: z.coerce.date().nullable(),
  createdByDiscordUserId: z.string(),
});

const inviteBatchListSchema = z.object({ items: z.array(inviteBatchSchema) });

const inviteCreatedSchema = z.object({
  code: z.string(),
  expiresAt: z.coerce.date(),
  remaining: z.number().nullable(),
});

const conflictSchema = z.object({
  message: z.string(),
});

const userSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  createdAt: z.coerce.date(),
  connectionCount: z.number(),
  repositoryCount: z.number(),
  lastSeenAt: z.coerce.date().nullable(),
});

const ticketMappingSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  staffThreadId: z.string().nullable(),
  freshdeskTicketId: z.string(),
  discordUserId: z.string(),
  userId: z.string().nullable(),
  emailSubscribed: z.boolean(),
  lastMirroredMessageId: z.string().nullable(),
  lastStaffMirroredMessageId: z.string().nullable(),
  lastFreshdeskConversationId: z.string().nullable(),
  closedAt: z.coerce.date().nullable(),
});

const supportModeSchema = z.object({
  status: z.enum(['enabled', 'already-enabled']),
});

const supportModeTicketListSchema = z.object({
  items: z.array(z.object({ threadId: z.string() })),
});

const testerIdsSchema = z
  .array(z.object({ discordUserId: z.string() }))
  .transform((items) => items.map(({ discordUserId }) => discordUserId));

const pendingTestersSchema = z.object({
  grants: testerIdsSchema,
  welcomes: testerIdsSchema,
});

const ticketMappingListSchema = z.object({
  items: z.array(ticketMappingSchema),
});

export type DiscordLink = z.infer<typeof linkSchema>;
export type UserSummary = z.infer<typeof userSummarySchema>;
export type LinkRequestCreated = z.infer<typeof linkRequestCreatedSchema>;
export type TicketMapping = z.infer<typeof ticketMappingSchema>;
export type TicketMappingUpdate = Partial<
  Pick<
    TicketMapping,
    'emailSubscribed' | 'lastMirroredMessageId' | 'lastStaffMirroredMessageId' | 'lastFreshdeskConversationId'
  > & { closed: boolean }
>;
export type InviteResult =
  | ({ status: 'ok' } & z.infer<typeof inviteCreatedSchema>)
  | { status: 'already-linked' | 'invite-used' | 'exhausted' | 'cancelled' };
export type InviteBatch = z.infer<typeof inviteBatchSchema>;
export type PendingTesters = z.infer<typeof pendingTestersSchema>;
export type SupportModeResult = z.infer<typeof supportModeSchema>['status'] | 'no-account';

@Injectable()
export class YuccaApiRepository {
  async getStorageOffer(id: string) {
    const response = await this.request(
      'GET',
      `/api/internal/discord/storage-offers/${encodeURIComponent(id)}`,
      undefined,
      [],
      AbortSignal.timeout(10_000),
    );
    return storageAnnouncement.parse(await response.json());
  }

  async previewStorageOffer(id: string, discordUserId: string, roleIds: string[]) {
    const response = await this.request(
      'POST',
      `/api/internal/discord/storage-offers/${encodeURIComponent(id)}/preview`,
      { discordUserId, roleIds },
      [],
      AbortSignal.timeout(10_000),
    );
    return storagePreview.parse(await response.json());
  }

  async claimStorageOffer(
    id: string,
    discordUserId: string,
    roleIds: string[],
    expectedUserId: string,
    expectedRevision: number,
  ) {
    const response = await this.request(
      'POST',
      `/api/internal/discord/storage-offers/${encodeURIComponent(id)}/claim`,
      { discordUserId, roleIds, expectedUserId, expectedRevision },
      [],
      AbortSignal.timeout(10_000),
    );
    return storageClaim.parse(await response.json());
  }

  async createLinkRequest(discordUserId: string, discordUsername: string): Promise<LinkRequestCreated> {
    const response = await this.request('POST', '/api/internal/discord/link-requests', {
      discordUserId,
      discordUsername,
    });
    return linkRequestCreatedSchema.parse(await response.json());
  }

  async getLink(discordUserId: string): Promise<DiscordLink | null> {
    const response = await this.request(
      'GET',
      `/api/internal/discord/links/${encodeURIComponent(discordUserId)}`,
      undefined,
      [404],
    );
    if (response.status === 404) {
      return null;
    }
    return linkSchema.parse(await response.json());
  }

  async updateLinkUsername(discordUserId: string, discordUsername: string): Promise<void> {
    await this.request(
      'PATCH',
      `/api/internal/discord/links/${encodeURIComponent(discordUserId)}`,
      { discordUsername },
      [404],
    );
  }

  async createInviteBatch(
    guildId: string,
    channelId: string,
    maxClaims: number,
    createdByDiscordUserId: string,
  ): Promise<string> {
    const response = await this.request('POST', '/api/internal/discord/invite-batches', {
      guildId,
      channelId,
      maxClaims,
      createdByDiscordUserId,
    });
    return inviteBatchCreatedSchema.parse(await response.json()).id;
  }

  async setInviteBatchMessage(batchId: string, messageId: string): Promise<void> {
    await this.request(
      'PATCH',
      `/api/internal/discord/invite-batches/${encodeURIComponent(batchId)}/message`,
      { messageId },
      [],
      AbortSignal.timeout(INVITE_BATCH_LOOKUP_TIMEOUT_MS),
    );
  }

  async getInviteBatch(batchId: string): Promise<InviteBatch | null> {
    const response = await this.request(
      'GET',
      `/api/internal/discord/invite-batches/${encodeURIComponent(batchId)}`,
      undefined,
      [404],
      AbortSignal.timeout(INVITE_BATCH_LOOKUP_TIMEOUT_MS),
    );
    if (response.status === 404) {
      return null;
    }
    return inviteBatchSchema.parse(await response.json());
  }

  async listInviteBatches(): Promise<InviteBatch[]> {
    const response = await this.request(
      'GET',
      '/api/internal/discord/invite-batches',
      undefined,
      [],
      AbortSignal.timeout(INVITE_BATCH_LOOKUP_TIMEOUT_MS),
    );
    return inviteBatchListSchema.parse(await response.json()).items;
  }

  async createInvite(discordUserId: string, discordUsername: string, batchId?: string): Promise<InviteResult> {
    const response = await this.request(
      'POST',
      '/api/internal/discord/invites',
      { discordUserId, discordUsername, ...(batchId ? { batchId } : {}) },
      [409],
    );
    if (response.status === 409) {
      const { message } = conflictSchema.parse(await response.json());
      switch (message) {
        case 'ALREADY_LINKED': {
          return { status: 'already-linked' };
        }
        case 'INVITE_USED': {
          return { status: 'invite-used' };
        }
        case 'BATCH_EXHAUSTED': {
          return { status: 'exhausted' };
        }
        case 'BATCH_CANCELLED': {
          return { status: 'cancelled' };
        }
      }
      throw new Error(`Unexpected invite conflict: ${message}`);
    }
    return { status: 'ok', ...inviteCreatedSchema.parse(await response.json()) };
  }

  async listPendingTesters(): Promise<PendingTesters> {
    const response = await this.request(
      'GET',
      '/api/internal/discord/testers/pending',
      undefined,
      [],
      AbortSignal.timeout(TESTER_LIST_TIMEOUT_MS),
    );
    return pendingTestersSchema.parse(await response.json());
  }

  async markTesterRoleGranted(discordUserId: string, needsWelcome: boolean): Promise<void> {
    await this.request(
      'PUT',
      `/api/internal/discord/testers/${encodeURIComponent(discordUserId)}/granted`,
      { needsWelcome },
      [],
      AbortSignal.timeout(TESTER_LIST_TIMEOUT_MS),
    );
  }

  async markTesterWelcomed(discordUserId: string): Promise<void> {
    await this.request(
      'PUT',
      `/api/internal/discord/testers/${encodeURIComponent(discordUserId)}/welcomed`,
      undefined,
      [],
      AbortSignal.timeout(TESTER_LIST_TIMEOUT_MS),
    );
  }

  async getUserSummary(userId: string): Promise<UserSummary> {
    const response = await this.request('GET', `/api/internal/discord/users/${encodeURIComponent(userId)}/summary`);
    return userSummarySchema.parse(await response.json());
  }

  async createTicketMapping(mapping: {
    threadId: string;
    staffThreadId?: string;
    freshdeskTicketId: string;
    discordUserId: string;
    userId?: string;
    lastMirroredMessageId?: string;
    lastStaffMirroredMessageId?: string;
  }): Promise<TicketMapping> {
    const response = await this.request('POST', '/api/internal/discord/tickets', mapping);
    return ticketMappingSchema.parse(await response.json());
  }

  async getTicketByThread(threadId: string): Promise<TicketMapping | null> {
    const response = await this.request(
      'GET',
      `/api/internal/discord/tickets/by-thread/${encodeURIComponent(threadId)}`,
      undefined,
      [404],
    );
    if (response.status === 404) {
      return null;
    }
    return ticketMappingSchema.parse(await response.json());
  }

  async getTicketByFreshdeskId(freshdeskTicketId: string): Promise<TicketMapping | null> {
    const response = await this.request(
      'GET',
      `/api/internal/discord/tickets/by-freshdesk/${encodeURIComponent(freshdeskTicketId)}`,
      undefined,
      [404],
    );
    if (response.status === 404) {
      return null;
    }
    return ticketMappingSchema.parse(await response.json());
  }

  async listOpenTickets(): Promise<TicketMapping[]> {
    const response = await this.request('GET', '/api/internal/discord/tickets/open');
    return ticketMappingListSchema.parse(await response.json()).items;
  }

  async updateTicket(id: string, updates: TicketMappingUpdate): Promise<void> {
    await this.request('PATCH', `/api/internal/discord/tickets/${encodeURIComponent(id)}`, updates);
  }

  async enableSupportMode(threadId: string, discordUserId: string): Promise<SupportModeResult> {
    const response = await this.request(
      'PUT',
      `/api/internal/discord/support-mode/${encodeURIComponent(threadId)}`,
      { discordUserId },
      [404],
      AbortSignal.timeout(SUPPORT_MODE_TIMEOUT_MS),
    );
    if (response.status === 404) {
      return 'no-account';
    }
    return supportModeSchema.parse(await response.json()).status;
  }

  async listSupportModeTickets(): Promise<string[]> {
    const response = await this.request(
      'GET',
      '/api/internal/discord/support-mode',
      undefined,
      [],
      AbortSignal.timeout(SUPPORT_MODE_TIMEOUT_MS),
    );
    return supportModeTicketListSchema.parse(await response.json()).items.map(({ threadId }) => threadId);
  }

  async disableSupportMode(threadId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/api/internal/discord/support-mode/${encodeURIComponent(threadId)}`,
      undefined,
      [],
      AbortSignal.timeout(SUPPORT_MODE_TIMEOUT_MS),
    );
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    allowedStatuses: number[] = [],
    signal?: AbortSignal,
  ): Promise<Response> {
    const response = await fetch(new URL(path, env.YUCCA_API_URL), {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret': env.INTERNAL_SECRET,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok && !allowedStatuses.includes(response.status)) {
      throw new Error(
        `yucca-api ${method} ${path} failed: ${response.status} ${response.statusText} — ${await response.text()}`,
      );
    }
    return response;
  }
}
