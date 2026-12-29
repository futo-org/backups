use http::Method;
use http_server::openapi::{Argument, ArgumentType, DeclaredParameter, Operation};

use super::yucca_dtos::dto;

pub fn operations() -> Vec<Operation> {
    vec![
        Operation::new(Method::GET, "/api/auth", "getAuth", "Auth").respond(200, dto("auth/AuthDto")),
        Operation::new(Method::GET, "/api/auth/logout", "logout", "Auth"),
        Operation::new(Method::GET, "/api/auth/oidc/login", "oidcAuthorize", "Auth")
            .argument(Argument::Query("code_challenge", ArgumentType::String))
            .argument(Argument::Query("state", ArgumentType::String))
            .declare(DeclaredParameter::query("state", true))
            .declare(DeclaredParameter::query("code_challenge", true)),
        Operation::new(Method::GET, "/api/auth/cli/login", "cliLogin", "Auth")
            .argument(Argument::Query("port", ArgumentType::String))
            .argument(Argument::Query("state", ArgumentType::String))
            .argument(Argument::Query("code_challenge", ArgumentType::String))
            .declare(DeclaredParameter::query("code_challenge", true))
            .declare(DeclaredParameter::query("state", true))
            .declare(DeclaredParameter::query("port", true).kind(ArgumentType::Number)),
        Operation::new(Method::POST, "/api/auth/cli/token", "cliToken", "Auth")
            .argument(Argument::Body(dto("auth/CliTokenRequestDto")))
            .respond(201, dto("auth/CliTokenResponseDto")),
        Operation::new(Method::GET, "/api/auth/oidc/callback", "oidcCallback", "Auth"),
        Operation::new(Method::GET, "/api/billing/overview", "getBillingOverview", "Billing")
            .respond(200, dto("admin/billing/BillingOverviewDto")),
        Operation::new(Method::GET, "/api/billing/payment-failures", "getBillingPaymentFailureDetails", "Billing")
            .respond(200, dto("admin/billing/BillingPaymentFailureDetailsDto")),
        Operation::new(Method::GET, "/api/billing/entitlements", "listBillingEntitlements", "Billing")
            .respond(200, dto("admin/billing/BillingEntitlementListDto")),
        Operation::new(Method::POST, "/api/billing/entitlements/domains", "addBillingDomainEntitlement", "Billing")
            .argument(Argument::Body(dto("admin/billing/BillingDomainEntitlementCreateDto")))
            .respond(201, dto("admin/billing/BillingEntitlementDto")),
        Operation::new(Method::POST, "/api/billing/entitlements/:id/revoke", "revokeBillingEntitlement", "Billing")
            .status(200)
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/billing/BillingEntitlementDto")),
        Operation::new(Method::GET, "/api/billing/storage-offers", "listStorageOffers", "StorageOffer")
            .respond(200, dto("storageOffer/StorageOfferListDto")),
        Operation::new(Method::POST, "/api/billing/storage-offers", "createStorageOffer", "StorageOffer")
            .argument(Argument::Body(dto("storageOffer/StorageOfferCreateDto")))
            .respond(201, dto("storageOffer/StorageOfferDto")),
        Operation::new(Method::PUT, "/api/billing/storage-offers/:id", "updateStorageOffer", "StorageOffer")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("storageOffer/StorageOfferUpdateDto")))
            .respond(200, dto("storageOffer/StorageOfferDto")),
        Operation::new(Method::GET, "/api/billing/storage-offers/:id/claims", "getStorageOfferClaims", "StorageOffer")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("storageOffer/StorageOfferClaimsDto")),
        Operation::new(Method::POST, "/api/billing/storage-offers/:id/close", "closeStorageOffer", "StorageOffer")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::GET, "/api/user", "listUsers", "User")
            .argument(Argument::QueryDto(dto("admin/user/UserListQueryDto")))
            .respond(200, dto("admin/user/UserListResponseDto")),
        Operation::new(Method::GET, "/api/user/:id", "getUser", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/user/UserGetResponseDto")),
        Operation::new(Method::PATCH, "/api/user/:id", "updateUser", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/user/UserUpdateRequestDto")))
            .respond(200, dto("admin/user/UserUpdateResponseDto")),
        Operation::new(Method::DELETE, "/api/user/:id", "deleteUser", "User")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::POST, "/api/user/:id/account-deletion", "deleteUserAccount", "User")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/user/UserAccountDeletionRequestDto"))),
        Operation::new(Method::PUT, "/api/user/:id/discord", "linkUserDiscord", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/user/UserDiscordLinkRequestDto")))
            .respond(200, dto("admin/user/UserDiscordLinkDto")),
        Operation::new(Method::DELETE, "/api/user/:id/discord", "unlinkUserDiscord", "User")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::GET, "/api/user/:userId/session", "listUserSessions", "User")
            .argument(Argument::Path("userId", ArgumentType::String))
            .respond(200, dto("admin/session/SessionListResponseDto")),
        Operation::new(Method::DELETE, "/api/user/:userId/session", "deleteUserSessions", "User")
            .status(204)
            .argument(Argument::Path("userId", ArgumentType::String)),
        Operation::new(Method::GET, "/api/user/:id/features", "getUserFeatures", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/features/UserFeaturesResponseDto")),
        Operation::new(Method::PUT, "/api/user/:id/features/:flag", "setUserFeature", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Path("flag", ArgumentType::String))
            .argument(Argument::Body(dto("admin/features/FeatureOverrideSetRequestDto")))
            .respond(200, dto("admin/features/FeatureOverrideDto")),
        Operation::new(Method::DELETE, "/api/user/:id/features/:flag", "clearUserFeature", "User")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Path("flag", ArgumentType::String)),
        Operation::new(Method::GET, "/api/user/:id/connections", "listUserConnections", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/connection/ConnectionListResponseDto")),
        Operation::new(Method::GET, "/api/user/:id/billing", "getUserBilling", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/billing/UserBillingResponseDto")),
        Operation::new(Method::POST, "/api/user/:id/billing/provider-url", "createUserBillingProviderUrl", "User")
            .status(200)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/billing/UserBillingReasonDto")))
            .respond(200, dto("admin/billing/UserBillingProviderUrlDto")),
        Operation::new(Method::POST, "/api/user/:id/billing/resync", "resyncUserBilling", "User")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/billing/UserBillingReasonDto"))),
        Operation::new(Method::POST, "/api/user/:id/billing/cancel", "cancelUserBilling", "User")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/billing/UserBillingCancelDto"))),
        Operation::new(Method::POST, "/api/user/:id/billing/reactivate", "reactivateUserBilling", "User")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/billing/UserBillingReasonDto"))),
        Operation::new(
            Method::POST,
            "/api/user/:id/billing/statements/:invoiceId/resend",
            "resendUserBillingStatement",
            "User",
        )
        .status(204)
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Path("invoiceId", ArgumentType::String))
        .argument(Argument::Body(dto("admin/billing/UserBillingReasonDto"))),
        Operation::new(Method::POST, "/api/user/:id/billing/credits", "issueStorageCredits", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/billing/StorageCreditIssueDto")))
            .respond(201, dto("admin/billing/StorageCreditResultDto")),
        Operation::new(Method::POST, "/api/user/:id/billing/credits/:creditId/revoke", "revokeStorageCredits", "User")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Path("creditId", ArgumentType::String)),
        Operation::new(Method::GET, "/api/user/:id/billing/entitlements", "getUserBillingEntitlements", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/billing/UserBillingEntitlementsDto")),
        Operation::new(Method::POST, "/api/user/:id/billing/entitlements", "addUserBillingEntitlement", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/billing/UserBillingEntitlementCreateDto")))
            .respond(201, dto("admin/billing/UserBillingEntitlementCreatedDto")),
        Operation::new(Method::GET, "/api/user/:id/family", "getUserFamily", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/family/UserFamilyResponseDto")),
        Operation::new(Method::POST, "/api/user/:id/family/rejoin-wait/lift", "liftUserFamilyRejoinWait", "User")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/family/UserFamilyLiftWaitRequestDto"))),
        Operation::new(Method::GET, "/api/user/:id/support-log-sessions", "listUserSupportLogSessions", "User")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/supportLog/SupportLogSessionListResponseDto")),
        Operation::new(Method::DELETE, "/api/session/:id", "deleteSession", "Session")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::GET, "/api/repository", "listRepositories", "Repository")
            .argument(Argument::QueryDto(dto("admin/repository/RepositoryListQueryDto")))
            .respond(200, dto("admin/repository/RepositoryListResponseDto")),
        Operation::new(Method::POST, "/api/repository", "createRepository", "Repository")
            .argument(Argument::Body(dto("admin/repository/RepositoryCreateRequestDto")))
            .respond(201, dto("admin/repository/RepositoryCreateResponseDto")),
        Operation::new(Method::GET, "/api/repository/:id", "getRepository", "Repository")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/repository/RepositoryGetResponseDto")),
        Operation::new(Method::POST, "/api/repository/:id/url", "repositoryUrl", "Repository")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(201, dto("admin/repository/RepositoryUrlResponseDto")),
        Operation::new(Method::PATCH, "/api/repository/:id", "updateRepository", "Repository")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/repository/RepositoryUpdateRequestDto")))
            .respond(200, dto("admin/repository/RepositoryUpdateResponseDto")),
        Operation::new(Method::DELETE, "/api/repository/:id", "deleteRepository", "Repository")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::GET, "/api/allowlist", "listAllowlist", "Allowlist")
            .argument(Argument::QueryDto(dto("admin/allowlist/AllowlistListQueryDto")))
            .respond(200, dto("admin/allowlist/AllowlistListResponseDto")),
        Operation::new(Method::POST, "/api/allowlist", "addAllowlistEntry", "Allowlist")
            .argument(Argument::Body(dto("admin/allowlist/AllowlistAddRequestDto")))
            .respond(201, dto("admin/allowlist/AllowlistEntryResponseDto")),
        Operation::new(Method::DELETE, "/api/allowlist/:email", "removeAllowlistEntry", "Allowlist")
            .status(204)
            .argument(Argument::Path("email", ArgumentType::String)),
        Operation::new(Method::POST, "/api/allowlist/invite", "inviteEmails", "Allowlist")
            .argument(Argument::Body(dto("admin/allowlist/AllowlistInviteRequestDto")))
            .respond(201, dto("admin/allowlist/AllowlistEntriesResponseDto")),
        Operation::new(Method::POST, "/api/allowlist/invite-batch", "inviteBatch", "Allowlist")
            .argument(Argument::Body(dto("admin/allowlist/AllowlistInviteBatchRequestDto")))
            .respond(201, dto("admin/allowlist/AllowlistEntriesResponseDto")),
        Operation::new(Method::POST, "/api/columbo/investigations", "startInvestigation", "Columbo")
            .argument(Argument::Body(dto("admin/columbo/ColumboInvestigateRequestDto")))
            .respond(201, dto("admin/columbo/ColumboInvestigationDto")),
        Operation::new(Method::GET, "/api/columbo/investigations/:id", "getInvestigation", "Columbo")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/columbo/ColumboInvestigationDto")),
        Operation::new(Method::GET, "/api/discord-invites/batches", "listBatches", "DiscordInvite")
            .respond(200, dto("admin/discordInvite/DiscordInviteBatchListResponseDto")),
        Operation::new(Method::DELETE, "/api/discord-invites/batches/:id", "cancelBatch", "DiscordInvite")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::QueryDto(dto("admin/discordInvite/DiscordInviteBatchCancelQueryDto")))
            .respond(200, dto("admin/discordInvite/DiscordInviteBatchCancelResponseDto")),
        Operation::new(Method::GET, "/api/discord-invites", "listClaims", "DiscordInvite")
            .respond(200, dto("admin/discordInvite/DiscordInviteClaimListResponseDto")),
        Operation::new(Method::DELETE, "/api/discord-invites/:discordUserId", "revokeClaim", "DiscordInvite")
            .status(204)
            .argument(Argument::Path("discordUserId", ArgumentType::String)),
        Operation::new(Method::GET, "/api/invite-codes", "listInviteCodes", "InviteCode")
            .respond(200, dto("admin/inviteCode/InviteCodeListResponseDto")),
        Operation::new(Method::POST, "/api/invite-codes", "createInviteCode", "InviteCode")
            .argument(Argument::Body(dto("admin/inviteCode/InviteCodeCreateRequestDto")))
            .respond(201, dto("admin/inviteCode/InviteCodeResponseDto")),
        Operation::new(Method::GET, "/api/invite-codes/:id", "getInviteCode", "InviteCode")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/inviteCode/InviteCodeGetResponseDto")),
        Operation::new(Method::DELETE, "/api/invite-codes/:id", "revokeInviteCode", "InviteCode")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/inviteCode/InviteCodeResponseDto")),
        Operation::new(Method::GET, "/api/settings", "listSettings", "Settings")
            .respond(200, dto("admin/settings/SettingsListResponseDto")),
        Operation::new(Method::PUT, "/api/settings/:scope", "setSettings", "Settings")
            .argument(Argument::Path("scope", ArgumentType::String))
            .declare_body(dto("admin/settings/SettingsValueDto"))
            .respond(200, dto("admin/settings/SettingsEntryResponseDto")),
        Operation::new(Method::DELETE, "/api/settings/:scope", "deleteSettings", "Settings")
            .status(204)
            .argument(Argument::Path("scope", ArgumentType::String)),
        Operation::new(Method::GET, "/api/features", "listFeatures", "Features")
            .respond(200, dto("admin/features/FeatureFlagListResponseDto")),
        Operation::new(Method::GET, "/api/features/:flag/users", "listFeatureUsers", "Features")
            .argument(Argument::Path("flag", ArgumentType::String))
            .respond(200, dto("admin/features/FeatureUsersResponseDto")),
        Operation::new(Method::POST, "/api/features/:flag/enable-batch", "enableFeatureBatch", "Features")
            .argument(Argument::Path("flag", ArgumentType::String))
            .argument(Argument::Body(dto("admin/features/FeatureEnableBatchRequestDto")))
            .respond(201, dto("admin/features/FeatureEnableBatchResponseDto")),
        Operation::new(Method::GET, "/api/testing-groups", "listTestingGroups", "TestingGroup")
            .respond(200, dto("admin/testingGroup/TestingGroupListResponseDto")),
        Operation::new(Method::POST, "/api/testing-groups", "createTestingGroup", "TestingGroup")
            .argument(Argument::Body(dto("admin/testingGroup/TestingGroupCreateRequestDto")))
            .respond(201, dto("admin/testingGroup/TestingGroupResponseDto")),
        Operation::new(Method::GET, "/api/testing-groups/:id", "getTestingGroup", "TestingGroup")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/testingGroup/TestingGroupGetResponseDto")),
        Operation::new(Method::PATCH, "/api/testing-groups/:id", "updateTestingGroup", "TestingGroup")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/testingGroup/TestingGroupUpdateRequestDto")))
            .respond(200, dto("admin/testingGroup/TestingGroupResponseDto")),
        Operation::new(Method::DELETE, "/api/testing-groups/:id", "deleteTestingGroup", "TestingGroup")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::POST, "/api/testing-groups/:id/members", "addTestingGroupMembers", "TestingGroup")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/testingGroup/TestingGroupMembersAddRequestDto")))
            .respond(201, dto("admin/testingGroup/TestingGroupMembersAddResponseDto")),
        Operation::new(
            Method::DELETE,
            "/api/testing-groups/:id/members/:userId",
            "removeTestingGroupMember",
            "TestingGroup",
        )
        .status(204)
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Path("userId", ArgumentType::String)),
        Operation::new(
            Method::POST,
            "/api/testing-groups/:id/invite-links",
            "createTestingGroupInviteLink",
            "TestingGroup",
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Body(dto("admin/testingGroup/TestingGroupInviteLinkCreateRequestDto")))
        .respond(201, dto("admin/testingGroup/TestingGroupInviteLinkResponseDto")),
        Operation::new(
            Method::DELETE,
            "/api/testing-groups/:id/invite-links/:linkId",
            "revokeTestingGroupInviteLink",
            "TestingGroup",
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Path("linkId", ArgumentType::String))
        .respond(200, dto("admin/testingGroup/TestingGroupInviteLinkResponseDto")),
        Operation::new(Method::GET, "/api/announcements", "listAnnouncements", "Announcement")
            .respond(200, dto("admin/announcement/AnnouncementListResponseDto")),
        Operation::new(Method::POST, "/api/announcements", "createAnnouncement", "Announcement")
            .argument(Argument::Body(dto("admin/announcement/AnnouncementCreateRequestDto")))
            .respond(201, dto("admin/announcement/AnnouncementResponseDto")),
        Operation::new(Method::GET, "/api/announcements/:id", "getAnnouncement", "Announcement")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("admin/announcement/AnnouncementResponseDto")),
        Operation::new(Method::PATCH, "/api/announcements/:id", "updateAnnouncement", "Announcement")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("admin/announcement/AnnouncementUpdateRequestDto")))
            .respond(200, dto("admin/announcement/AnnouncementResponseDto")),
        Operation::new(Method::DELETE, "/api/announcements/:id", "deleteAnnouncement", "Announcement")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::POST, "/api/email/preview", "previewEmail", "Email")
            .status(200)
            .argument(Argument::Body(dto("email/EmailPreviewRequestDto")))
            .respond(200, dto("email/EmailPreviewResponseDto")),
        Operation::new(Method::POST, "/api/email/test", "sendTestEmail", "Email")
            .status(204)
            .argument(Argument::Body(dto("email/EmailTestRequestDto"))),
        Operation::new(Method::POST, "/api/email/audience", "resolveEmailAudience", "Email")
            .status(200)
            .argument(Argument::Body(dto("email/EmailAudienceRequestDto")))
            .respond(200, dto("email/EmailAudienceResponseDto")),
        Operation::new(Method::GET, "/api/email/campaigns", "listEmailCampaigns", "Email")
            .argument(Argument::QueryDto(dto("email/EmailCampaignListQueryDto")))
            .respond(200, dto("email/EmailCampaignListResponseDto")),
        Operation::new(Method::POST, "/api/email/campaigns", "createEmailCampaign", "Email")
            .argument(Argument::Body(dto("email/EmailCampaignCreateRequestDto")))
            .respond(201, dto("email/EmailCampaignResponseDto")),
        Operation::new(Method::POST, "/api/email/drafts", "createEmailDraft", "Email")
            .argument(Argument::Body(dto("email/EmailDraftRequestDto")))
            .respond(201, dto("email/EmailCampaignResponseDto")),
        Operation::new(Method::PUT, "/api/email/campaigns/:id", "updateEmailDraft", "Email")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("email/EmailDraftRequestDto")))
            .respond(200, dto("email/EmailCampaignResponseDto")),
        Operation::new(Method::POST, "/api/email/campaigns/:id/send", "sendEmailDraft", "Email")
            .status(200)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("email/EmailCampaignSendRequestDto")))
            .respond(200, dto("email/EmailCampaignResponseDto")),
        Operation::new(Method::POST, "/api/email/campaigns/:id/unschedule", "unscheduleEmailCampaign", "Email")
            .status(200)
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("email/EmailCampaignResponseDto")),
        Operation::new(Method::DELETE, "/api/email/campaigns/:id", "deleteEmailCampaign", "Email")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::GET, "/api/email/campaigns/:id", "getEmailCampaign", "Email")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("email/EmailCampaignResponseDto")),
        Operation::new(Method::GET, "/api/email/campaigns/:id/recipients", "listEmailCampaignRecipients", "Email")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::QueryDto(dto("email/EmailCampaignRecipientListQueryDto")))
            .respond(200, dto("email/EmailCampaignRecipientListResponseDto")),
        Operation::new(Method::POST, "/api/email/campaigns/:id/retry", "retryEmailCampaign", "Email")
            .status(200)
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("email/EmailCampaignResponseDto")),
        Operation::new(Method::GET, "/api/email/suppressions", "listEmailSuppressions", "Email")
            .argument(Argument::QueryDto(dto("email/EmailSuppressionListQueryDto")))
            .respond(200, dto("email/EmailSuppressionListResponseDto")),
        Operation::new(Method::POST, "/api/email/suppressions", "addEmailSuppression", "Email")
            .argument(Argument::Body(dto("email/EmailSuppressionCreateRequestDto")))
            .respond(201, dto("email/EmailSuppressionResponseDto")),
        Operation::new(Method::DELETE, "/api/email/suppressions/:id", "removeEmailSuppression", "Email")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::GET, "/api/stats", "getStats", "Stats")
            .respond(200, dto("admin/stats/StatsResponseDto")),
    ]
}
