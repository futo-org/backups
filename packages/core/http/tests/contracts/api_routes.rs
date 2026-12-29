use http::Method;
use http_server::openapi::{Argument, ArgumentType, DeclaredParameter, Operation, ResponseDoc};
use js_compat::{JsObject, JsValue};

use super::yucca_dtos::dto;

pub fn operations() -> Vec<Operation> {
    vec![
        Operation::new(Method::GET, "/api/auth", "getAuth", "Auth").respond(200, dto("api/auth/AuthDto")),
        Operation::new(Method::GET, "/api/auth/logout", "logout", "Auth"),
        Operation::new(Method::GET, "/api/auth/oidc/login", "oidcAuthorize", "Auth")
            .argument(Argument::Query("code_challenge", ArgumentType::String))
            .argument(Argument::Query("state", ArgumentType::String))
            .argument(Argument::Query("invite_code", ArgumentType::Object))
            .argument(Argument::Query("discord_invite", ArgumentType::Object))
            .argument(Argument::Query("family_invite", ArgumentType::Object))
            .argument(Argument::Query("redirect", ArgumentType::Object))
            .declare(DeclaredParameter::query("redirect", false).describe("In-app path to land on after login"))
            .declare(DeclaredParameter::query("family_invite", false).describe("Family invite token"))
            .declare(DeclaredParameter::query("discord_invite", false).describe("Discord beta-invite token"))
            .declare(DeclaredParameter::query("invite_code", false))
            .declare(DeclaredParameter::query("state", true))
            .declare(DeclaredParameter::query("code_challenge", true)),
        Operation::new(Method::GET, "/api/auth/oidc/callback", "oidcCallback", "Auth"),
        Operation::new(Method::POST, "/api/auth/oidc/device/authorize", "oidcDeviceAuthorize", "Auth")
            .respond(201, dto("api/auth/DeviceFlowStartDto")),
        Operation::new(Method::POST, "/api/auth/oidc/device/token", "oidcDeviceToken", "Auth")
            .status(200)
            .argument(Argument::Body(dto("api/auth/DeviceFlowPollRequestDto")))
            .respond(200, dto("api/auth/DeviceFlowPollDto")),
        Operation::new(Method::POST, "/api/auth/oidc/device/identity/token", "oidcDeviceIdentity", "Auth")
            .status(200)
            .argument(Argument::Body(dto("api/auth/DeviceFlowIdentityPollRequestDto")))
            .respond(200, dto("api/auth/DeviceFlowPollDto")),
        Operation::new(Method::GET, "/api/auth/oidc/device/identity", "oidcDeviceFlowIdentity", "Auth")
            .about(
                JsObject::new()
                    .with("summary", "")
                    .with("deprecated", JsValue::from(true))
                    .with("description", "Use POST /auth/oidc/device/authorize and /auth/oidc/device/identity/token"),
            )
            .respond(200, dto("api/auth/DeviceFlowEventDto")),
        Operation::new(Method::GET, "/api/auth/oidc/device", "oidcDeviceFlow", "Auth")
            .about(
                JsObject::new()
                    .with("summary", "")
                    .with("deprecated", JsValue::from(true))
                    .with("description", "Use POST /auth/oidc/device/authorize and /auth/oidc/device/token"),
            )
            .argument(Argument::Query("connection_type", ArgumentType::String))
            .argument(Argument::Query("connection_name", ArgumentType::String))
            .declare(DeclaredParameter::query("connection_name", false).describe("Instance name, e.g. a hostname"))
            .declare(
                DeclaredParameter::query("connection_type", false)
                    .describe("immich | standalone | restic | macos | windows | linux"),
            )
            .respond(200, dto("api/auth/DeviceFlowEventDto")),
        Operation::new(Method::POST, "/api/auth/ticket", "createTicket", "Auth")
            .argument(Argument::Body(dto("api/ticket/TicketCreateRequestDto")))
            .respond(201, dto("api/ticket/TicketCreateResponseDto")),
        Operation::new(Method::GET, "/api/auth/ticket/callback", "ticketCallback", "Auth"),
        Operation::new(Method::GET, "/api/auth/ticket/:id", "getTicket", "Auth")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("api/ticket/TicketDto")),
        Operation::new(Method::GET, "/api/billing", "getBilling", "billing").respond(200, dto("billing/BillingDto")),
        Operation::new(Method::GET, "/api/billing/pricing", "getBillingPricing", "billing")
            .respond(200, dto("billing/BillingPricingDto")),
        Operation::new(Method::GET, "/api/billing/usage", "getBillingUsage", "billing")
            .respond(200, dto("billing/BillingUsageDto")),
        Operation::new(Method::GET, "/api/billing/countries", "getBillingCountries", "billing")
            .respond(200, dto("billing/BillingCountriesDto")),
        Operation::new(Method::POST, "/api/billing/checkout", "startBillingCheckout", "billing")
            .argument(Argument::Body(dto("billing/BillingCheckoutRequestDto")))
            .respond(201, dto("billing/BillingCheckoutDto")),
        Operation::new(Method::POST, "/api/billing/subscription", "createBillingSubscription", "billing")
            .status(200)
            .argument(Argument::Body(dto("billing/BillingPaymentRequestDto")))
            .respond(200, dto("billing/BillingPaymentDto")),
        Operation::new(Method::POST, "/api/billing/subscription/confirm", "confirmBillingSubscription", "billing")
            .status(200)
            .argument(Argument::Body(dto("billing/BillingPaymentFinishRequestDto")))
            .respond(200, dto("billing/BillingPaymentDto")),
        Operation::new(Method::POST, "/api/billing/portal", "openBillingPortal", "billing")
            .respond(201, dto("billing/BillingRedirectDto")),
        Operation::new(Method::POST, "/api/billing/payment-method/start", "startBillingPaymentMethod", "billing")
            .respond(201, dto("billing/BillingPaymentMethodDto")),
        Operation::new(Method::POST, "/api/billing/payment-method/replace", "replaceBillingPaymentMethod", "billing")
            .status(200)
            .argument(Argument::Body(dto("billing/BillingPaymentMethodReplaceRequestDto")))
            .respond(200, dto("billing/BillingPaymentMethodResultDto")),
        Operation::new(Method::POST, "/api/billing/payment-method/finish", "finishBillingPaymentMethod", "billing")
            .status(200)
            .argument(Argument::Body(dto("billing/BillingPaymentMethodFinishRequestDto")))
            .respond(200, dto("billing/BillingPaymentMethodResultDto")),
        Operation::new(Method::POST, "/api/billing/ip-confirmation", "confirmBillingIp", "billing")
            .status(204)
            .argument(Argument::QueryDto(dto("billing/BillingIpConfirmationQueryDto"))),
        Operation::new(Method::POST, "/api/billing/payment/retry", "retryBillingPayment", "billing")
            .status(200)
            .respond(200, dto("billing/BillingDto")),
        Operation::new(Method::POST, "/api/billing/subscription/cancel", "cancelBillingSubscription", "billing")
            .status(204),
        Operation::new(Method::POST, "/api/billing/subscription/resume", "resumeBillingSubscription", "billing")
            .status(204),
        Operation::new(Method::GET, "/api/meta", "getMeta", "Meta").respond(200, dto("api/meta/MetaResponseDto")),
        Operation::new(Method::GET, "/api/connections", "listConnections", "Connection")
            .respond(200, dto("api/connection/ConnectionListResponseDto")),
        Operation::new(Method::POST, "/api/connections", "createConnection", "Connection")
            .argument(Argument::Body(dto("api/connection/ConnectionCreateRequestDto")))
            .respond(201, dto("api/connection/ConnectionResponseDto")),
        Operation::new(Method::PATCH, "/api/connections/:id", "updateConnection", "Connection")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("api/connection/ConnectionUpdateRequestDto"))),
        Operation::new(Method::DELETE, "/api/connections/:id", "deleteConnection", "Connection")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::QueryDto(dto("api/connection/ConnectionDeleteQueryDto"))),
        Operation::new(
            Method::DELETE,
            "/api/connections/:id/with-backups",
            "deleteConnectionWithBackups",
            "Connection",
        )
        .status(204)
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Query("ticketId", ArgumentType::String))
        .declare(DeclaredParameter::query("ticketId", true)),
        Operation::new(Method::POST, "/api/connections/:id/adopt", "adoptRepositories", "Connection")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("api/connection/ConnectionAdoptRequestDto"))),
        Operation::new(Method::GET, "/api/family", "getFamily", "Family")
            .respond(200, dto("api/family/FamilyResponseDto")),
        Operation::new(Method::POST, "/api/family/invites", "createFamilyInvite", "Family")
            .argument(Argument::Body(dto("api/family/FamilyInviteCreateRequestDto")))
            .respond(201, dto("api/family/FamilyInviteCreateResponseDto")),
        Operation::new(Method::DELETE, "/api/family/invites/:id", "revokeFamilyInvite", "Family")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::GET, "/api/family/join", "getFamilyInvitePreview", "Family")
            .argument(Argument::Query("token", ArgumentType::String))
            .declare(DeclaredParameter::query("token", true))
            .respond(200, dto("api/family/FamilyInvitePreviewDto")),
        Operation::new(Method::POST, "/api/family/join", "joinFamily", "Family")
            .status(204)
            .argument(Argument::Body(dto("api/family/FamilyJoinRequestDto"))),
        Operation::new(Method::DELETE, "/api/family/members/:userId", "removeFamilyMember", "Family")
            .status(204)
            .argument(Argument::Path("userId", ArgumentType::String)),
        Operation::new(Method::POST, "/api/family/leave", "leaveFamily", "Family").status(204),
        Operation::new(Method::GET, "/api/discord/invites/:code", "getDiscordInvite", "Discord")
            .argument(Argument::Path("code", ArgumentType::String))
            .respond(200, dto("api/discord/DiscordInviteResponseDto")),
        Operation::new(Method::GET, "/api/discord/link-requests/:code", "getDiscordLinkRequest", "Discord")
            .argument(Argument::Path("code", ArgumentType::String))
            .respond(200, dto("api/discord/DiscordLinkRequestResponseDto")),
        Operation::new(
            Method::POST,
            "/api/discord/link-requests/:code/confirm",
            "confirmDiscordLinkRequest",
            "Discord",
        )
        .status(204)
        .argument(Argument::Path("code", ArgumentType::String)),
        Operation::new(
            Method::POST,
            "/api/metrics/submit/:repositoryId/backup/start",
            "submitMetricBackupStart",
            "metrics",
        )
        .status(204)
        .argument(Argument::Path("repositoryId", ArgumentType::String)),
        Operation::new(
            Method::POST,
            "/api/metrics/submit/:repositoryId/backup/end",
            "submitMetricBackupEnd",
            "metrics",
        )
        .status(204)
        .argument(Argument::Path("repositoryId", ArgumentType::String))
        .argument(Argument::Body(dto("api/metrics/SubmitBackupEndRequestDto"))),
        Operation::new(
            Method::PATCH,
            "/api/metrics/submit/:repositoryId/size",
            "submitMetricRepositorySize",
            "metrics",
        )
        .status(204)
        .argument(Argument::Path("repositoryId", ArgumentType::String))
        .argument(Argument::Body(dto("api/metrics/SubmitUpdateSizeRequestDto"))),
        Operation::new(Method::POST, "/api/metrics/submit/log", "submitStructuredLog", "metrics")
            .status(204)
            .argument(Argument::Body(dto("api/metrics/SubmitStructuredLogRequestDto"))),
        Operation::new(Method::GET, "/api/metrics/:repositoryId/history", "listMetricsHistory", "metrics")
            .argument(Argument::Path("repositoryId", ArgumentType::String))
            .argument(Argument::QueryDto(dto("api/pagination/CursorPaginationDto")))
            .respond(200, dto("api/metrics/RepositoryMetricsHistoryListResponseDto")),
        Operation::new(Method::GET, "/api/notifications/backups", "getBackupNotifications", "BackupNotification")
            .respond(200, dto("api/backupNotification/BackupNotificationSettingsDto")),
        Operation::new(
            Method::PUT,
            "/api/notifications/backups/defaults",
            "updateBackupNotificationDefaults",
            "BackupNotification",
        )
        .argument(Argument::Body(dto("api/backupNotification/BackupNotificationPreferencesUpdateDto")))
        .respond(200, dto("api/backupNotification/BackupNotificationSettingsDto")),
        Operation::new(
            Method::PUT,
            "/api/notifications/backups/connections/:connectionId",
            "updateConnectionBackupNotifications",
            "BackupNotification",
        )
        .argument(Argument::Path("connectionId", ArgumentType::String))
        .argument(Argument::Body(dto("api/backupNotification/BackupNotificationPreferencesUpdateDto")))
        .respond(200, dto("api/backupNotification/BackupNotificationSettingsDto")),
        Operation::new(
            Method::DELETE,
            "/api/notifications/backups/connections/:connectionId",
            "resetConnectionBackupNotifications",
            "BackupNotification",
        )
        .argument(Argument::Path("connectionId", ArgumentType::String))
        .respond(200, dto("api/backupNotification/BackupNotificationSettingsDto")),
        Operation::new(Method::POST, "/api/repository", "createRepository", "Repository")
            .argument(Argument::Body(dto("api/repository/RepositoryCreateRequestDto")))
            .respond(201, dto("api/repository/RepositoryCreateResponseDto")),
        Operation::new(Method::GET, "/api/repository/:id", "getRepository", "Repository")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(200, dto("api/repository/RepositoryGetResponseDto")),
        Operation::new(Method::GET, "/api/repository", "getRepositories", "Repository")
            .respond(200, dto("api/repository/RepositoryListResponseDto")),
        Operation::new(Method::PATCH, "/api/repository/:id", "updateRepository", "Repository")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("api/repository/RepositoryUpdateRequestDto")))
            .respond(200, dto("api/repository/RepositoryUpdateResponseDto")),
        Operation::new(Method::PUT, "/api/repository/:id/schedule", "updateRepositorySchedule", "Repository")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("api/repositorySchedule/RepositoryScheduleRequestDto"))),
        Operation::new(Method::POST, "/api/repository/:id/restic", "createResticUrl", "Repository")
            .argument(Argument::Path("id", ArgumentType::String))
            .respond(201, dto("api/repository/RepositoryCreateResticUrlDto")),
        Operation::new(Method::DELETE, "/api/repository/:id", "deleteRepository", "Repository")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Query("ticketId", ArgumentType::String))
            .declare(DeclaredParameter::query("ticketId", true)),
        Operation::new(Method::DELETE, "/api/repository/:id/worm", "disableWorm", "Repository")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Query("ticketId", ArgumentType::String))
            .declare(DeclaredParameter::query("ticketId", true)),
        Operation::new(Method::POST, "/api/support-logs/sessions", "createSupportLogSession", "support-logs")
            .argument(Argument::Body(dto("api/supportLog/SupportLogSessionCreateRequestDto")))
            .respond(201, dto("api/supportLog/SupportLogSessionTokenDto")),
        Operation::new(
            Method::POST,
            "/api/support-logs/sessions/:id/token",
            "refreshSupportLogSessionToken",
            "support-logs",
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .respond(201, dto("api/supportLog/SupportLogSessionTokenDto")),
        Operation::new(Method::GET, "/api/testing-groups/join", "getTestingGroupInvitePreview", "TestingGroup")
            .argument(Argument::Query("token", ArgumentType::String))
            .declare(DeclaredParameter::query("token", true))
            .respond(200, dto("api/testingGroup/TestingGroupInvitePreviewDto")),
        Operation::new(Method::POST, "/api/testing-groups/join", "joinTestingGroup", "TestingGroup")
            .argument(Argument::Body(dto("api/testingGroup/TestingGroupJoinRequestDto")))
            .respond(201, dto("api/testingGroup/TestingGroupJoinResponseDto")),
        Operation::new(Method::GET, "/api/announcements", "listAnnouncements", "Announcement")
            .argument(Argument::QueryDto(dto("api/announcement/AnnouncementListQueryDto")))
            .respond(200, dto("api/announcement/AnnouncementListDto")),
        Operation::new(Method::GET, "/api/email/unsubscribe", "openUnsubscribePage", "EmailPreferences")
            .argument(Argument::QueryDto(dto("api/email/EmailTokenQueryDto")))
            .respond_with(
                302,
                ResponseDoc::Raw(
                    JsObject::new()
                        .with(
                            "description",
                            "Redirects to the web confirmation page; unsubscribing needs the \
POST",
                        )
                        .with(
                            "headers",
                            JsValue::from(
                                JsObject::new().with(
                                    "Location",
                                    JsValue::from(
                                        JsObject::new()
                                            .with("description", "/unsubscribe?token=…")
                                            .with("schema", JsValue::from(JsObject::new().with("type", "string"))),
                                    ),
                                ),
                            ),
                        ),
                ),
            ),
        Operation::new(Method::POST, "/api/email/unsubscribe", "unsubscribeEmail", "EmailPreferences")
            .status(200)
            .argument(Argument::QueryDto(dto("api/email/EmailTokenQueryDto"))),
        Operation::new(Method::POST, "/api/email/resubscribe", "resubscribeEmail", "EmailPreferences")
            .status(204)
            .argument(Argument::QueryDto(dto("api/email/EmailTokenQueryDto"))),
        Operation::new(Method::GET, "/api/email/subscription", "getEmailSubscription", "EmailPreferences")
            .argument(Argument::QueryDto(dto("api/email/EmailTokenQueryDto")))
            .respond(200, dto("api/email/EmailSubscriptionDto")),
        Operation::new(Method::GET, "/api/sessions", "listSessions", "Session")
            .respond(200, dto("api/session/UserSessionListResponseDto")),
        Operation::new(Method::DELETE, "/api/sessions/others", "revokeOtherWebSessions", "Session")
            .respond(200, dto("api/session/UserSessionRevokeOthersResponseDto")),
        Operation::new(Method::DELETE, "/api/sessions/:id", "revokeSession", "Session")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
        Operation::new(Method::GET, "/api/api-tokens", "listApiTokens", "ApiToken")
            .respond(200, dto("api/apiToken/ApiTokenListResponseDto")),
        Operation::new(Method::POST, "/api/api-tokens", "createApiToken", "ApiToken")
            .argument(Argument::Body(dto("api/apiToken/ApiTokenCreateRequestDto")))
            .respond(201, dto("api/apiToken/ApiTokenCreateResponseDto")),
        Operation::new(Method::PATCH, "/api/api-tokens/:id", "updateApiToken", "ApiToken")
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("api/apiToken/ApiTokenUpdateRequestDto")))
            .respond(200, dto("api/apiToken/ApiTokenDto")),
        Operation::new(Method::POST, "/api/api-tokens/:id/rotate", "rotateApiToken", "ApiToken")
            .status(200)
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("api/apiToken/ApiTokenRotateRequestDto")))
            .respond(200, dto("api/apiToken/ApiTokenCreateResponseDto")),
        Operation::new(Method::DELETE, "/api/api-tokens/:id", "revokeApiToken", "ApiToken")
            .status(204)
            .argument(Argument::Path("id", ArgumentType::String)),
    ]
}
