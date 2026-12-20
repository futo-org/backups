import { Database } from '@immich/sql-tools';
import { audit_action_enum, ticket_action_enum } from './enums.js';
import { connections_default_client_name } from './functions.js';
import { AnnouncementTable } from './tables/announcement.table.js';
import { ApiTokenTable } from './tables/apiToken.table.js';
import { AuditLogTable } from './tables/auditLog.table.js';
import { BackupNotificationPreferencesTable } from './tables/backupNotificationPreferences.table.js';
import { BillingAccountTable } from './tables/billingAccount.table.js';
import { BillingAccountInviteTable } from './tables/billingAccountInvite.table.js';
import { BillingAccountMemberTable } from './tables/billingAccountMember.table.js';
import { BillingAccountMemberHistoryTable } from './tables/billingAccountMemberHistory.table.js';
import { BillingCheckoutTable } from './tables/billingCheckout.table.js';
import { BillingCustomerTable } from './tables/billingCustomer.table.js';
import { BillingEntitlementTable } from './tables/billingEntitlement.table.js';
import { BillingNoticeTable } from './tables/billingNotice.table.js';
import { BillingProviderEventTable } from './tables/billingProviderEvent.table.js';
import { BillingStatementTable } from './tables/billingStatement.table.js';
import { BillingStatusChangeTable } from './tables/billingStatusChange.table.js';
import { BillingSubscriptionTable } from './tables/billingSubscription.table.js';
import { BillingTaxEvidenceTable } from './tables/billingTaxEvidence.table.js';
import { BillingUsageRecordTable } from './tables/billingUsageRecord.table.js';
import { ConnectionTable } from './tables/connection.table.js';
import { ConnectionBackupNotificationPreferencesTable } from './tables/connectionBackupNotificationPreferences.table.js';
import { ConnectionMetricsTable } from './tables/connectionMetrics.table.js';
import { DiscordInviteBatchTable } from './tables/discordInviteBatch.table.js';
import { DiscordLinkTable } from './tables/discordLink.table.js';
import { DiscordLinkRequestTable } from './tables/discordLinkRequest.table.js';
import { DiscordTicketTable } from './tables/discordTicket.table.js';
import { DiscordTicketFeatureGrantTable } from './tables/discordTicketFeatureGrant.table.js';
import { EmailCampaignTable } from './tables/emailCampaign.table.js';
import { EmailCampaignRecipientTable } from './tables/emailCampaignRecipient.table.js';
import { EmailSuppressionTable } from './tables/emailSuppression.table.js';
import { InviteCodeTable } from './tables/inviteCode.table.js';
import { InviteCodeRedemptionTable } from './tables/inviteCodeRedemption.table.js';
import { RepositoryTable } from './tables/repository.table.js';
import { RepositoryMeterTable } from './tables/repositoryMeter.table.js';
import { RepositoryMeterHistoryTable } from './tables/repositoryMeterHistory.table.js';
import { RepositoryMetricsTable } from './tables/repositoryMetrics.table.js';
import { RepositoryMetricsHistoryTable } from './tables/repositoryMetricsHistory.table.js';
import { RepositoryScheduleTable } from './tables/repositorySchedule.table.js';
import { SessionTable } from './tables/session.table.js';
import { SettingsTable } from './tables/settings.table.js';
import { StorageCreditDayTable, StorageCreditDebitTable, StorageCreditTable } from './tables/storageCredit.table.js';
import { StorageOfferTable } from './tables/storageOffer.table.js';
import { StorageOfferClaimTable } from './tables/storageOfferClaim.table.js';
import { StorageOfferGrantHistoryTable } from './tables/storageOfferGrantHistory.table.js';
import { SupportLogSessionTable } from './tables/supportLogSession.table.js';
import { SupportLogSessionReportTable } from './tables/supportLogSessionReport.table.js';
import { TestingGroupTable } from './tables/testingGroup.table.js';
import { TestingGroupInviteLinkTable } from './tables/testingGroupInviteLink.table.js';
import { TestingGroupMemberTable } from './tables/testingGroupMember.table.js';
import { TicketTable } from './tables/ticket.table.js';
import { UserTable } from './tables/user.table.js';
import { UserAllowlistTable } from './tables/userAllowlist.table.js';
import { UserFeatureFlagOverrideTable } from './tables/userFeatureFlagOverride.table.js';
import { WebhookDeliveryTable } from './tables/webhookDelivery.table.js';
import { WebhookEndpointTable } from './tables/webhookEndpoint.table.js';

@Database({ name: 'yucca' })
export class ImmichDatabase {
  tables = [
    SessionTable,
    ApiTokenTable,
    WebhookEndpointTable,
    WebhookDeliveryTable,
    UserTable,
    BillingAccountTable,
    BillingAccountMemberTable,
    BillingAccountInviteTable,
    ConnectionTable,
    ConnectionMetricsTable,
    RepositoryTable,
    RepositoryMetricsTable,
    RepositoryMetricsHistoryTable,
    RepositoryScheduleTable,
    RepositoryMeterTable,
    RepositoryMeterHistoryTable,
    UserAllowlistTable,
    InviteCodeTable,
    InviteCodeRedemptionTable,
    SettingsTable,
    UserFeatureFlagOverrideTable,
    TestingGroupTable,
    TestingGroupInviteLinkTable,
    TestingGroupMemberTable,
    AnnouncementTable,
    TicketTable,
    AuditLogTable,
    DiscordLinkTable,
    DiscordLinkRequestTable,
    DiscordInviteBatchTable,
    DiscordTicketTable,
    DiscordTicketFeatureGrantTable,
    SupportLogSessionTable,
    SupportLogSessionReportTable,
    EmailCampaignTable,
    EmailCampaignRecipientTable,
    EmailSuppressionTable,
    BackupNotificationPreferencesTable,
    ConnectionBackupNotificationPreferencesTable,
    BillingAccountMemberHistoryTable,
    BillingCustomerTable,
    BillingCheckoutTable,
    BillingSubscriptionTable,
    BillingStatusChangeTable,
    BillingUsageRecordTable,
    BillingStatementTable,
    BillingTaxEvidenceTable,
    BillingProviderEventTable,
    BillingEntitlementTable,
    StorageCreditTable,
    StorageCreditDayTable,
    StorageCreditDebitTable,
    StorageOfferTable,
    StorageOfferClaimTable,
    StorageOfferGrantHistoryTable,
    BillingNoticeTable,
  ];

  functions = [connections_default_client_name];

  enum = [ticket_action_enum, audit_action_enum];
}

export interface DB {
  users: UserTable;
  billingAccounts: BillingAccountTable;
  billingAccountMembers: BillingAccountMemberTable;
  billingAccountInvites: BillingAccountInviteTable;
  sessions: SessionTable;
  apiTokens: ApiTokenTable;
  webhookEndpoints: WebhookEndpointTable;
  webhookDeliveries: WebhookDeliveryTable;
  connections: ConnectionTable;
  connectionMetrics: ConnectionMetricsTable;
  repositories: RepositoryTable;
  repositoryMetrics: RepositoryMetricsTable;
  repositoryMetricsHistory: RepositoryMetricsHistoryTable;
  repositorySchedules: RepositoryScheduleTable;
  repositoryMeter: RepositoryMeterTable;
  repositoryMeterHistory: RepositoryMeterHistoryTable;
  userAllowlist: UserAllowlistTable;
  inviteCodes: InviteCodeTable;
  inviteCodeRedemptions: InviteCodeRedemptionTable;
  settings: SettingsTable;
  userFeatureFlagOverride: UserFeatureFlagOverrideTable;
  testingGroups: TestingGroupTable;
  testingGroupInviteLinks: TestingGroupInviteLinkTable;
  testingGroupMembers: TestingGroupMemberTable;
  announcements: AnnouncementTable;
  tickets: TicketTable;
  auditLog: AuditLogTable;
  discordLinks: DiscordLinkTable;
  discordLinkRequests: DiscordLinkRequestTable;
  discordInviteBatches: DiscordInviteBatchTable;
  discordTickets: DiscordTicketTable;
  discordTicketFeatureGrants: DiscordTicketFeatureGrantTable;
  supportLogSessions: SupportLogSessionTable;
  supportLogSessionReports: SupportLogSessionReportTable;
  emailCampaigns: EmailCampaignTable;
  emailCampaignRecipients: EmailCampaignRecipientTable;
  emailSuppressions: EmailSuppressionTable;
  backupNotificationPreferences: BackupNotificationPreferencesTable;
  connectionBackupNotificationPreferences: ConnectionBackupNotificationPreferencesTable;
  billingAccountMemberHistory: BillingAccountMemberHistoryTable;
  billingCustomers: BillingCustomerTable;
  billingCheckouts: BillingCheckoutTable;
  billingSubscriptions: BillingSubscriptionTable;
  billingStatusChanges: BillingStatusChangeTable;
  billingUsageRecords: BillingUsageRecordTable;
  billingStatements: BillingStatementTable;
  billingTaxEvidence: BillingTaxEvidenceTable;
  billingProviderEvents: BillingProviderEventTable;
  billingEntitlements: BillingEntitlementTable;
  storageCredits: StorageCreditTable;
  storageCreditDays: StorageCreditDayTable;
  storageCreditDebits: StorageCreditDebitTable;
  storageOffers: StorageOfferTable;
  storageOfferClaims: StorageOfferClaimTable;
  storageOfferGrantHistory: StorageOfferGrantHistoryTable;
  billingNotices: BillingNoticeTable;
}
