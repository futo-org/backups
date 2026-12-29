use http::Method;
use http_server::openapi::{Argument, ArgumentType, DeclaredParameter, Operation, ResponseDoc};
use js_compat::{JsObject, JsValue};

use super::orchestration_dtos::dto;

pub fn operations() -> Vec<Operation> {
    vec![
        Operation::new(Method::GET, "/api/futo-backups/api-key", "getApiKeys", "ApiKey")
            .about(JsObject::new().with("summary", "List API keys").with("operationId", "futoBackupsGetApiKeys").with(
                "description",
                "List the API keys that can call this API. Requires a signed-in \
session, not an API key.",
            ))
            .respond(200, dto("apiKey/ApiKeyListResponseDto")),
        Operation::new(Method::POST, "/api/futo-backups/api-key", "createApiKey", "ApiKey")
            .about(
                JsObject::new()
                    .with("summary", "Create an API key")
                    .with("operationId", "futoBackupsCreateApiKey")
                    .with(
                        "description",
                        "Create a key with full access to this API. Requires a signed-in \
session, not an API key.",
                    ),
            )
            .argument(Argument::Body(dto("apiKey/ApiKeyCreateRequestDto")))
            .respond(201, dto("apiKey/ApiKeyCreateResponseDto")),
        Operation::new(Method::DELETE, "/api/futo-backups/api-key/:id", "removeApiKey", "ApiKey")
            .about(
                JsObject::new()
                    .with("summary", "Revoke an API key")
                    .with("operationId", "futoBackupsRemoveApiKey")
                    .with(
                        "description",
                        "Revoke an API key; it stops working immediately. Requires a signed-in \
session, not an API key.",
                    ),
            )
            .argument(Argument::PathDto(dto("param/UUIDParamDto")))
            .declare(DeclaredParameter::path("id"))
            .respond_with(200, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::POST, "/api/futo-backups/auth/oidc/device/authorize", "connectDeviceAuthorize", "Auth")
            .about(
                JsObject::new()
                    .with("summary", "Start connecting a FUTO Backups account")
                    .with("operationId", "futoBackupsConnectDeviceAuthorize")
                    .with(
                        "description",
                        "Start a device login to connect a FUTO Backups account to this \
server.",
                    ),
            )
            .respond(201, dto("auth/DeviceFlowStartDto")),
        Operation::new(Method::POST, "/api/futo-backups/auth/oidc/device/token", "connectDeviceToken", "Auth")
            .status(200)
            .about(
                JsObject::new()
                    .with("summary", "Poll a FUTO Backups account connection")
                    .with("operationId", "futoBackupsConnectDeviceToken")
                    .with(
                        "description",
                        "Poll a device login and connect the FUTO Backups account once \
it is approved.",
                    ),
            )
            .argument(Argument::Body(dto("auth/DeviceFlowIdentityPollRequestDto")))
            .respond(200, dto("auth/DeviceFlowPollDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/auth/session/device/authorize",
            "sessionDeviceAuthorize",
            "Auth",
        )
        .about(
            JsObject::new()
                .with("summary", "Start signing in with FUTO Backups account")
                .with("operationId", "futoBackupsSessionDeviceAuthorize")
                .with("description", "Start a device login to sign in to the standalone backups app."),
        )
        .respond(201, dto("auth/DeviceFlowStartDto")),
        Operation::new(Method::POST, "/api/futo-backups/auth/session/device/token", "sessionDeviceToken", "Auth")
            .status(200)
            .about(
                JsObject::new()
                    .with("summary", "Poll a FUTO Backups account sign in")
                    .with("operationId", "futoBackupsSessionDeviceToken")
                    .with("description", "Poll a device login and issue a session token once it is approved."),
            )
            .argument(Argument::Body(dto("auth/DeviceFlowIdentityPollRequestDto")))
            .respond(200, dto("auth/DeviceFlowPollDto")),
        Operation::new(Method::POST, "/api/futo-backups/auth/session", "createSession", "Auth")
            .about(
                JsObject::new()
                    .with("summary", "Create session")
                    .with("operationId", "futoBackupsCreateSession")
                    .with("description", "Use existing session token to create a session on your device."),
            )
            .argument(Argument::Body(dto("auth/CreateSessionRequestDto")))
            .declare_body(dto("auth/CreateSessionRequestDto"))
            .respond_with(201, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::POST, "/api/futo-backups/auth/ticket", "createTicket", "Auth")
            .about(
                JsObject::new()
                    .with("summary", "Create a ticket")
                    .with("operationId", "futoBackupsCreateTicket")
                    .with("description", "Create a ticket to perform a protected repository action."),
            )
            .argument(Argument::Body(dto("ticket/TicketCreateRequestDto")))
            .respond(201, dto("ticket/TicketCreateResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/backend", "getBackends", "Backend")
            .about(
                JsObject::new()
                    .with("summary", "List backends")
                    .with("operationId", "futoBackupsGetBackends")
                    .with("description", "List the storage backends configured on this server."),
            )
            .respond(200, dto("backend/BackendsResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/backend/usage", "getUsage", "Backend")
            .about(
                JsObject::new()
                    .with("summary", "Get billable usage")
                    .with("operationId", "futoBackupsGetUsage")
                    .with("description", "Get the storage billed across the connected FUTO Backups account."),
            )
            .respond(200, dto("backend/BackendUsageResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/backend/features", "getFeatures", "Backend")
            .about(
                JsObject::new()
                    .with("summary", "Get feature flags")
                    .with("operationId", "futoBackupsGetFeatures")
                    .with("description", "Get the feature flags of the connected FUTO Backups account."),
            )
            .respond(200, dto("backend/BackendFeaturesResponseDto")),
        Operation::new(Method::POST, "/api/futo-backups/backend/local", "createLocalBackend", "Backend")
            .about(
                JsObject::new()
                    .with("summary", "Create a local backend")
                    .with("operationId", "futoBackupsCreateLocalBackend")
                    .with("description", "Add a storage backend that writes to a local path on this server."),
            )
            .argument(Argument::Body(dto("backend/CreateLocalBackendRequestDto")))
            .respond(201, dto("backend/BackendResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/backend/:id/references", "getBackendReferences", "Backend")
            .about(
                JsObject::new()
                    .with("summary", "List what uses a backend")
                    .with("operationId", "futoBackupsGetBackendReferences")
                    .with(
                        "description",
                        "List the repositories and backup schedules that would be affected \
by removing a backend.",
                    ),
            )
            .argument(Argument::PathDto(dto("param/UUIDParamDto")))
            .declare(DeclaredParameter::path("id"))
            .respond(200, dto("backend/BackendReferencesResponseDto")),
        Operation::new(Method::DELETE, "/api/futo-backups/backend/:id", "deleteBackend", "Backend")
            .status(204)
            .about(
                JsObject::new()
                    .with("summary", "Remove a backend")
                    .with("operationId", "futoBackupsDeleteBackend")
                    .with(
                        "description",
                        "Remove a storage backend and the repositories this server stores \
on it. Repository data on the backend is kept unless deleteData \
is set. Fails with 409 while a backup schedule still includes \
one of its repositories, unless detachSchedules is set.",
                    ),
            )
            .argument(Argument::PathDto(dto("param/UUIDParamDto")))
            .argument(Argument::Body(dto("backend/BackendDeleteRequestDto")))
            .declare(DeclaredParameter::path("id"))
            .respond_with(204, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::GET, "/api/futo-backups/backend/billing", "getBilling", "Billing")
            .about(JsObject::new().with("summary", "Get billing").with("operationId", "futoBackupsGetBilling").with(
                "description",
                "Get the subscription, current estimate and statements of the \
connected FUTO Backups account. Fails with 404 when no account \
is connected.",
            ))
            .respond(200, dto("billing/BillingDto")),
        Operation::new(Method::GET, "/api/futo-backups/backend/billing/pricing", "getBillingPricing", "Billing")
            .about(
                JsObject::new()
                    .with("summary", "Get pricing")
                    .with("operationId", "futoBackupsGetBillingPricing")
                    .with(
                        "description",
                        "Get the public FUTO Backups price, whether or not an account \
is connected.",
                    ),
            )
            .respond(200, dto("billing/BillingPricingDto")),
        Operation::new(Method::GET, "/api/futo-backups/backend/billing/countries", "getBillingCountries", "Billing")
            .about(
                JsObject::new()
                    .with("summary", "List billing countries")
                    .with("operationId", "futoBackupsGetBillingCountries")
                    .with(
                        "description",
                        "List the countries the connected FUTO Backups account can pay \
from, and how each pays.",
                    ),
            )
            .respond(200, dto("billing/BillingCountriesDto")),
        Operation::new(Method::POST, "/api/futo-backups/backend/billing/checkout", "startCheckout", "Billing")
            .about(
                JsObject::new()
                    .with("summary", "Start a checkout")
                    .with("operationId", "futoBackupsStartCheckout")
                    .with(
                        "description",
                        "Start paying from a country: either a card form for this page \
or a link to Stripe's page.",
                    ),
            )
            .argument(Argument::Body(dto("billing/BillingCheckoutRequestDto")))
            .respond(201, dto("billing/BillingCheckoutDto")),
        Operation::new(Method::POST, "/api/futo-backups/backend/billing/subscription", "createSubscription", "Billing")
            .status(200)
            .about(
                JsObject::new()
                    .with("summary", "Subscribe")
                    .with("operationId", "futoBackupsCreateSubscription")
                    .with("description", "Subscribe with the card the card form confirmed."),
            )
            .argument(Argument::Body(dto("billing/BillingPaymentRequestDto")))
            .respond(200, dto("billing/BillingPaymentDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/backend/billing/subscription/confirm",
            "confirmSubscription",
            "Billing",
        )
        .status(200)
        .about(
            JsObject::new()
                .with("summary", "Confirm a subscription")
                .with("operationId", "futoBackupsConfirmSubscription")
                .with("description", "Finish subscribing once the bank check has passed."),
        )
        .argument(Argument::Body(dto("billing/BillingPaymentFinishRequestDto")))
        .respond(200, dto("billing/BillingPaymentDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/backend/billing/payment-method/start",
            "startPaymentMethod",
            "Billing",
        )
        .about(
            JsObject::new()
                .with("summary", "Start changing the card")
                .with("operationId", "futoBackupsStartPaymentMethod")
                .with(
                    "description",
                    "Start replacing the card: either a card form for this page or \
a link to Stripe's page.",
                ),
        )
        .respond(201, dto("billing/BillingPaymentMethodDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/backend/billing/payment-method/replace",
            "replacePaymentMethod",
            "Billing",
        )
        .status(200)
        .about(
            JsObject::new()
                .with("summary", "Replace the card")
                .with("operationId", "futoBackupsReplacePaymentMethod")
                .with(
                    "description",
                    "Replace the card with the one the card form confirmed, and charge \
any overdue payment to it.",
                ),
        )
        .argument(Argument::Body(dto("billing/BillingPaymentMethodReplaceRequestDto")))
        .respond(200, dto("billing/BillingPaymentMethodResultDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/backend/billing/payment-method/finish",
            "finishPaymentMethod",
            "Billing",
        )
        .status(200)
        .about(
            JsObject::new()
                .with("summary", "Finish changing the card")
                .with("operationId", "futoBackupsFinishPaymentMethod")
                .with("description", "Finish replacing the card once the bank check has passed."),
        )
        .argument(Argument::Body(dto("billing/BillingPaymentMethodFinishRequestDto")))
        .respond(200, dto("billing/BillingPaymentMethodResultDto")),
        Operation::new(Method::GET, "/api/futo-backups/config", "getConfig", "Config")
            .about(
                JsObject::new()
                    .with("summary", "Get backups orchestrator configuration")
                    .with("operationId", "futoBackupsGetConfig")
                    .with("description", "Retrieve the current backups orchestrator configuration."),
            )
            .respond(200, dto("config/ConfigResponseDto")),
        Operation::new(Method::PUT, "/api/futo-backups/config", "updateConfig", "Config")
            .about(
                JsObject::new()
                    .with("summary", "Update backups orchestrator configuration")
                    .with("operationId", "futoBackupsUpdateConfig")
                    .with("description", "Update the backups orchestrator configuration."),
            )
            .argument(Argument::Body(dto("config/ConfigUpdateRequestDto")))
            .respond(200, dto("config/ConfigResponseDto")),
        Operation::new(Method::POST, "/api/futo-backups/debug/reset", "resetOrchestrator", "Development")
            .about(
                JsObject::new()
                    .with("summary", "Reset the backups orchestrator")
                    .with("operationId", "futoBackupsResetOrchestrator")
                    .with(
                        "description",
                        "Delete all orchestrator state. Only available in development \
mode.",
                    ),
            )
            .respond_with(201, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::GET, "/api/futo-backups/fs", "getFileListing", "Filesystem")
            .about(
                JsObject::new()
                    .with("summary", "List files")
                    .with("operationId", "futoBackupsGetFileListing")
                    .with("description", "List the files and folders at a path on this server."),
            )
            .argument(Argument::QueryDto(dto("filesystem/FilesystemListingRequestDto")))
            .declare(DeclaredParameter::query("path", false))
            .respond(200, dto("filesystem/FilesystemListingResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/integrations", "getIntegrations", "Integrations")
            .about(
                JsObject::new()
                    .with("summary", "Get backup integrations")
                    .with("operationId", "futoBackupsGetIntegrations")
                    .with("description", "Retrieve the configuration and state of each integration."),
            )
            .respond(200, dto("integrations/IntegrationsResponseDto")),
        Operation::new(
            Method::GET,
            "/api/futo-backups/integrations/immich/status",
            "getImmichBackupStatus",
            "Integrations",
        )
        .about(
            JsObject::new()
                .with("summary", "Get Immich backup status")
                .with("operationId", "futoBackupsGetImmichBackupStatus")
                .with("description", "Retrieve the backup status of the Immich integration."),
        )
        .respond(200, dto("integrations/ImmichBackupStatusDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/integrations/immich",
            "configureImmichIntegration",
            "Integrations",
        )
        .about(
            JsObject::new()
                .with("summary", "Configure the Immich backup integration")
                .with("operationId", "futoBackupsConfigureImmichIntegration")
                .with("description", "Set up backups for the Immich backup integration."),
        )
        .argument(Argument::Body(dto("integrations/ConfigureImmichIntegrationRequestDto")))
        .respond(201, dto("integrations/ConfigureImmichIntegrationResponseDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/integrations/immich/database-dump/ignore-warning",
            "ignoreImmichDatabaseDumpWarning",
            "Integrations",
        )
        .about(
            JsObject::new()
                .with("summary", "Ignore the Immich database dump warning")
                .with("operationId", "futoBackupsIgnoreImmichDatabaseDumpWarning")
                .with("description", "Stop warning that Immich database dumps are not configured."),
        )
        .respond_with(201, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(
            Method::POST,
            "/api/futo-backups/integrations/immich/database-dump",
            "configureImmichDatabaseDump",
            "Integrations",
        )
        .about(
            JsObject::new()
                .with("summary", "Configure Immich database dumps")
                .with("operationId", "futoBackupsConfigureImmichDatabaseDump")
                .with("description", "Configure the Immich database dumps included in backups."),
        )
        .argument(Argument::Body(dto("integrations/ConfigureImmichDatabaseDumpRequestDto")))
        .respond_with(201, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(
            Method::POST,
            "/api/futo-backups/integrations/immich/rollback",
            "startImmichRollback",
            "Integrations",
        )
        .about(
            JsObject::new()
                .with("summary", "Roll Immich back to a snapshot")
                .with("operationId", "futoBackupsStartImmichRollback")
                .with("description", "Put Immich into maintenance mode and restore it from a snapshot."),
        )
        .argument(Argument::Body(dto("integrations/ImmichRollbackRequestDto")))
        .respond_with(201, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::GET, "/api/futo-backups/jobs", "getJobs", "Job")
            .about(
                JsObject::new()
                    .with("summary", "List jobs")
                    .with("operationId", "futoBackupsGetJobs")
                    .with("description", "List the jobs for a repository, newest first."),
            )
            .argument(Argument::QueryDto(dto("job/JobListRequestDto")))
            .respond(200, dto("job/JobListResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/jobs/:id", "getJob", "Job")
            .about(
                JsObject::new()
                    .with("summary", "Get a job")
                    .with("operationId", "futoBackupsGetJob")
                    .with("description", "Get the status of a job."),
            )
            .argument(Argument::PathDto(dto("param/UUIDParamDto")))
            .declare(DeclaredParameter::path("id"))
            .respond(200, dto("job/JobDto")),
        Operation::new(Method::DELETE, "/api/futo-backups/jobs/:id", "cancelJob", "Job")
            .status(204)
            .about(
                JsObject::new()
                    .with("summary", "Cancel a job")
                    .with("operationId", "futoBackupsCancelJob")
                    .with("description", "Cancel a queued job, or stop it if it is already running."),
            )
            .argument(Argument::PathDto(dto("param/UUIDParamDto")))
            .declare(DeclaredParameter::path("id"))
            .respond_with(204, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::GET, "/api/futo-backups/jobs/:id/download", "downloadJobLog", "Job")
            .about(
                JsObject::new()
                    .with("summary", "Download a job log")
                    .with("operationId", "futoBackupsDownloadJobLog")
                    .with("description", "Download the full log of a job as JSON lines."),
            )
            .argument(Argument::PathDto(dto("param/UUIDParamDto")))
            .declare(DeclaredParameter::path("id"))
            .respond_with(
                200,
                ResponseDoc::Raw(
                    JsObject::new()
                        .with(
                            "content",
                            JsValue::from(JsObject::new().with(
                                "application/jsonl",
                                JsValue::from(JsObject::new().with(
                                    "schema",
                                    JsValue::from(JsObject::new().with("type", "string").with("format", "binary")),
                                )),
                            )),
                        )
                        .with("description", ""),
                ),
            ),
        Operation::new(Method::GET, "/api/futo-backups/jobs/:id/support-log/download", "downloadJobSupportLog", "Job")
            .about(
                JsObject::new()
                    .with("summary", "Download a job support log")
                    .with("operationId", "futoBackupsDownloadJobSupportLog")
                    .with(
                        "description",
                        "Download the verbose restic output recorded while the job ran \
in support mode, as JSON lines.",
                    ),
            )
            .argument(Argument::PathDto(dto("param/UUIDParamDto")))
            .declare(DeclaredParameter::path("id"))
            .respond_with(
                200,
                ResponseDoc::Raw(
                    JsObject::new()
                        .with(
                            "content",
                            JsValue::from(JsObject::new().with(
                                "application/jsonl",
                                JsValue::from(JsObject::new().with(
                                    "schema",
                                    JsValue::from(JsObject::new().with("type", "string").with("format", "binary")),
                                )),
                            )),
                        )
                        .with("description", ""),
                ),
            ),
        Operation::new(Method::GET, "/api/futo-backups/onboarding", "onboardingStatus", "Onboarding")
            .about(
                JsObject::new()
                    .with("summary", "Get backup onboarding status")
                    .with("operationId", "futoBackupsOnboardingStatus")
                    .with("description", "Retrieve which onboarding steps this server has completed."),
            )
            .respond(200, dto("onboarding/OnboardingStatusResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/onboarding/recovery-key", "currentRecoveryKey", "Onboarding")
            .about(
                JsObject::new()
                    .with("summary", "Get the backup recovery key")
                    .with("operationId", "futoBackupsCurrentRecoveryKey")
                    .with("description", "Retrieve the recovery key that encrypts the backups of this server."),
            )
            .respond(200, dto("onboarding/CurrentRecoveryKeyResponse")),
        Operation::new(Method::PUT, "/api/futo-backups/onboarding/recovery-key", "importRecoveryKey", "Onboarding")
            .about(
                JsObject::new()
                    .with("summary", "Import a backup recovery key")
                    .with("operationId", "futoBackupsImportRecoveryKey")
                    .with("description", "Replace the recovery key with one from an earlier installation."),
            )
            .argument(Argument::Body(dto("onboarding/ImportRecoveryKeyRequest")))
            .declare_body(dto("onboarding/ImportRecoveryKeyRequest"))
            .respond_with(200, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::POST, "/api/futo-backups/onboarding/recovery-key", "confirmRecoveryKey", "Onboarding")
            .about(
                JsObject::new()
                    .with("summary", "Confirm the backup recovery key")
                    .with("operationId", "futoBackupsConfirmRecoveryKey")
                    .with("description", "Record that the user has saved the recovery key."),
            )
            .respond_with(201, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::POST, "/api/futo-backups/onboarding/skip", "skipOnboardingExtraConfig", "Onboarding")
            .about(
                JsObject::new()
                    .with("summary", "Skip optional backup onboarding")
                    .with("operationId", "futoBackupsSkipOnboardingExtraConfig")
                    .with("description", "Skip the optional configuration steps of onboarding."),
            )
            .respond_with(201, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::POST, "/api/futo-backups/onboarding/telemetry", "enableTelemetry", "Onboarding")
            .about(
                JsObject::new()
                    .with("summary", "Enable FUTO Backups telemetry")
                    .with("operationId", "futoBackupsEnableTelemetry")
                    .with("description", "Record that the user consents to sending telemetry."),
            )
            .respond_with(201, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(
            Method::POST,
            "/api/futo-backups/onboarding/restore/continue",
            "continueAfterRestore",
            "Onboarding",
        )
        .about(
            JsObject::new()
                .with("summary", "Continue after a restore")
                .with("operationId", "futoBackupsContinueAfterRestore")
                .with(
                    "description",
                    "Record that the user has moved on from a finished restore, so \
it is no longer offered on reload.",
                ),
        )
        .respond(201, dto("onboarding/ContinueAfterRestoreResponse")),
        Operation::new(Method::POST, "/api/futo-backups/onboarding/report-error", "reportError", "Onboarding")
            .about(
                JsObject::new()
                    .with("summary", "Report a startup error")
                    .with("operationId", "futoBackupsReportError")
                    .with("description", "Send the current startup error to telemetry."),
            )
            .respond_with(201, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::POST, "/api/futo-backups/repository", "createRepository", "Repository")
            .about(
                JsObject::new()
                    .with("summary", "Create a new backup")
                    .with("operationId", "futoBackupsCreateRepository")
                    .with("description", "Create a backup repository on a backend."),
            )
            .argument(Argument::Body(dto("repository/RepositoryCreateRequestDto")))
            .argument(Argument::Query("backend", ArgumentType::String))
            .declare(DeclaredParameter::query("backend", false))
            .respond(201, dto("repository/RepositoryCreateResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/repository", "getRepositories", "Repository")
            .about(
                JsObject::new()
                    .with("summary", "List backups")
                    .with("operationId", "futoBackupsGetRepositories")
                    .with("description", "List the backup repositories known to this server."),
            )
            .respond(200, dto("repository/RepositoryListResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/repository/inspect", "inspectRepositories", "Repository")
            .about(
                JsObject::new()
                    .with("summary", "List remote backups")
                    .with("operationId", "futoBackupsInspectRepositories")
                    .with(
                        "description",
                        "List repositories on a backend that are not configured on this \
server.",
                    ),
            )
            .argument(Argument::Query("backend", ArgumentType::String))
            .declare(DeclaredParameter::query("backend", false))
            .respond(200, dto("repository/RepositoryInspectResponseDto")),
        Operation::new(Method::PATCH, "/api/futo-backups/repository/:id", "updateRepository", "Repository")
            .about(
                JsObject::new()
                    .with("summary", "Update a backup")
                    .with("operationId", "futoBackupsUpdateRepository")
                    .with("description", "Update the settings of a repository."),
            )
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Body(dto("repository/RepositoryUpdateRequestDto")))
            .argument(Argument::Query("backend", ArgumentType::String))
            .declare(DeclaredParameter::query("backend", false))
            .respond(200, dto("repository/RepositoryUpdateResponseDto")),
        Operation::new(Method::DELETE, "/api/futo-backups/repository/:id", "deleteRepository", "Repository")
            .about(
                JsObject::new()
                    .with("summary", "Remove a backup")
                    .with("operationId", "futoBackupsDeleteRepository")
                    .with("description", "Remove a repository from this server."),
            )
            .argument(Argument::Path("id", ArgumentType::String))
            .respond_with(200, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(
            Method::POST,
            "/api/futo-backups/repository/:id/sync-deletion",
            "syncRepositoryDeletion",
            "Repository",
        )
        .about(
            JsObject::new()
                .with("summary", "Sync a remote deletion")
                .with("operationId", "futoBackupsSyncRepositoryDeletion")
                .with(
                    "description",
                    "Remove a repository from this server once it has been deleted \
from its backend.",
                ),
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .respond(201, dto("repository/RepositorySyncDeletionResponseDto")),
        Operation::new(Method::POST, "/api/futo-backups/repository/:id", "createBackup", "Repository")
            .about(
                JsObject::new()
                    .with("summary", "Start a backup")
                    .with("operationId", "futoBackupsCreateBackup")
                    .with("description", "Queue a backup to a repository and return the ID of its job."),
            )
            .argument(Argument::Path("id", ArgumentType::String))
            .declare(DeclaredParameter::path("id"))
            .respond(201, dto("repository/JobResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/repository/:id/import", "checkImportRepository", "Repository")
            .about(
                JsObject::new()
                    .with("summary", "Check a repository import")
                    .with("operationId", "futoBackupsCheckImportRepository")
                    .with(
                        "description",
                        "Check that an existing repository on a backend can be opened \
with the recovery key.",
                    ),
            )
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Query("backend", ArgumentType::String))
            .declare(DeclaredParameter::query("backend", true))
            .respond(200, dto("repository/RepositoryCheckImportResponseDto")),
        Operation::new(Method::POST, "/api/futo-backups/repository/:id/import", "importRepository", "Repository")
            .about(
                JsObject::new()
                    .with("summary", "Import a repository")
                    .with("operationId", "futoBackupsImportRepository")
                    .with(
                        "description",
                        "Add an existing repository on a backend to this server. Pass \
the key of a repository created elsewhere, such as by another \
instance, Immich or a restic endpoint.",
                    ),
            )
            .argument(Argument::Path("id", ArgumentType::String))
            .argument(Argument::Query("backend", ArgumentType::String))
            .argument(Argument::Body(dto("repository/RepositoryImportRequestDto")))
            .declare(DeclaredParameter::query("backend", true))
            .respond(201, dto("repository/RepositoryCreateResponseDto")),
        Operation::new(
            Method::PUT,
            "/api/futo-backups/repository/:id/backend",
            "reconfigureRepositoryPrimaryBackend",
            "Repository",
        )
        .about(
            JsObject::new()
                .with("summary", "Change the primary backend")
                .with("operationId", "futoBackupsReconfigureRepositoryPrimaryBackend")
                .with(
                    "description",
                    "Create a new empty repository on the selected backend and redirect \
future backups to it. Existing snapshots are not migrated.",
                ),
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Body(dto("repository/RepositoryPrimaryBackendReconfigureRequestDto")))
        .respond(200, dto("repository/RepositoryCreateResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/repository/:id/snapshots", "getSnapshots", "Repository")
            .about(
                JsObject::new()
                    .with("summary", "List snapshots")
                    .with("operationId", "futoBackupsGetSnapshots")
                    .with("description", "List the snapshots in a repository."),
            )
            .argument(Argument::Path("id", ArgumentType::String))
            .declare(DeclaredParameter::path("id"))
            .respond(200, dto("repository/ListSnapshotsResponseDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/repository/:id/snapshots/prune",
            "pruneRepository",
            "Repository",
        )
        .about(
            JsObject::new()
                .with("summary", "Prune a repository")
                .with("operationId", "futoBackupsPruneRepository")
                .with(
                    "description",
                    "Queue the removal of snapshots outside the retention policy and \
return the ID of its job.",
                ),
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .declare(DeclaredParameter::path("id"))
        .respond(201, dto("repository/JobResponseDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/repository/:id/snapshots/:snapshot",
            "restoreSnapshot",
            "Repository",
        )
        .about(
            JsObject::new()
                .with("summary", "Restore a snapshot")
                .with("operationId", "futoBackupsRestoreSnapshot")
                .with(
                    "description",
                    "Queue a restore of files from a snapshot and return the ID of \
its job.",
                ),
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Path("snapshot", ArgumentType::String))
        .argument(Argument::Body(dto("repository/RepositorySnapshotRestoreRequestDto")))
        .declare(DeclaredParameter::path("snapshot"))
        .declare(DeclaredParameter::path("id"))
        .respond(201, dto("repository/JobResponseDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/repository/:id/snapshots/:snapshot/restore-from-point",
            "restoreFromPoint",
            "Repository",
        )
        .about(
            JsObject::new()
                .with("summary", "Restore from snapshot")
                .with("operationId", "futoBackupsRestoreFromPoint")
                .with(
                    "description",
                    "Restore the orchestrator to a previous state, wiping the current \
state.",
                ),
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Path("snapshot", ArgumentType::String))
        .argument(Argument::Query("backend", ArgumentType::String))
        .argument(Argument::Body(dto("repository/RepositorySnapshotRestoreFromPointRequestDto")))
        .declare(DeclaredParameter::query("backend", true))
        .declare(DeclaredParameter::path("snapshot"))
        .declare(DeclaredParameter::path("id"))
        .respond(201, dto("repository/JobResponseDto")),
        Operation::new(
            Method::DELETE,
            "/api/futo-backups/repository/:id/snapshots/:snapshot",
            "forgetSnapshot",
            "Repository",
        )
        .about(
            JsObject::new()
                .with("summary", "Delete a snapshot")
                .with("operationId", "futoBackupsForgetSnapshot")
                .with("description", "Remove a snapshot from a repository."),
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Path("snapshot", ArgumentType::String))
        .declare(DeclaredParameter::path("snapshot"))
        .declare(DeclaredParameter::path("id"))
        .respond(200, dto("repository/ListSnapshotsResponseDto")),
        Operation::new(
            Method::GET,
            "/api/futo-backups/repository/:id/snapshots/:snapshot/listing",
            "getSnapshotListing",
            "Repository",
        )
        .about(
            JsObject::new()
                .with("summary", "List snapshot files")
                .with("operationId", "futoBackupsGetSnapshotListing")
                .with("description", "List the files and folders at a path in a snapshot."),
        )
        .argument(Argument::Path("id", ArgumentType::String))
        .argument(Argument::Path("snapshot", ArgumentType::String))
        .argument(Argument::QueryDto(dto("filesystem/FilesystemListingRequestDto")))
        .declare(DeclaredParameter::query("path", false))
        .declare(DeclaredParameter::path("snapshot"))
        .declare(DeclaredParameter::path("id"))
        .respond(200, dto("filesystem/FilesystemListingResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/restic-endpoint", "getResticEndpoints", "ResticEndpoint")
            .about(
                JsObject::new()
                    .with("summary", "List restic endpoints")
                    .with("operationId", "futoBackupsGetResticEndpoints")
                    .with(
                        "description",
                        "List the restic endpoints external restic clients can back up \
to through this instance.",
                    ),
            )
            .respond(200, dto("resticEndpoint/ResticEndpointListResponseDto")),
        Operation::new(
            Method::GET,
            "/api/futo-backups/restic-endpoint/repositories",
            "getResticEndpointRepositories",
            "ResticEndpoint",
        )
        .about(
            JsObject::new()
                .with("summary", "List repositories a restic endpoint can serve")
                .with("operationId", "futoBackupsGetResticEndpointRepositories")
                .with(
                    "description",
                    "List the existing repositories in the FUTO Backups account a \
new restic endpoint can serve, for example to restore from one. \
Repositories used by the backups of this instance and repositories \
already served by an endpoint are left out.",
                ),
        )
        .respond(200, dto("resticEndpoint/ResticEndpointRepositoryListResponseDto")),
        Operation::new(Method::POST, "/api/futo-backups/restic-endpoint", "createResticEndpoint", "ResticEndpoint")
            .about(
                JsObject::new()
                    .with("summary", "Create a restic endpoint")
                    .with("operationId", "futoBackupsCreateResticEndpoint")
                    .with(
                        "description",
                        "Create a credential external restic clients use to reach a FUTO \
Backups repository: a new one, or an existing one given as repositoryId.",
                    ),
            )
            .argument(Argument::Body(dto("resticEndpoint/ResticEndpointCreateRequestDto")))
            .respond(201, dto("resticEndpoint/ResticEndpointSecretResponseDto")),
        Operation::new(
            Method::POST,
            "/api/futo-backups/restic-endpoint/:id/secret",
            "rotateResticEndpointSecret",
            "ResticEndpoint",
        )
        .about(
            JsObject::new()
                .with("summary", "Rotate a restic endpoint secret")
                .with("operationId", "futoBackupsRotateResticEndpointSecret")
                .with(
                    "description",
                    "Replace the secret of a restic endpoint; the previous secret \
stops working immediately.",
                ),
        )
        .argument(Argument::PathDto(dto("param/UUIDParamDto")))
        .declare(DeclaredParameter::path("id"))
        .respond(201, dto("resticEndpoint/ResticEndpointSecretResponseDto")),
        Operation::new(
            Method::DELETE,
            "/api/futo-backups/restic-endpoint/:id",
            "removeResticEndpoint",
            "ResticEndpoint",
        )
        .about(
            JsObject::new()
                .with("summary", "Delete a restic endpoint")
                .with("operationId", "futoBackupsRemoveResticEndpoint")
                .with(
                    "description",
                    "Revoke a restic endpoint. Its repository and data are kept on \
FUTO Backups.",
                ),
        )
        .argument(Argument::PathDto(dto("param/UUIDParamDto")))
        .declare(DeclaredParameter::path("id"))
        .respond_with(200, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::POST, "/api/futo-backups/schedule", "createSchedule", "Schedule")
            .about(
                JsObject::new()
                    .with("summary", "Create a schedule")
                    .with("operationId", "futoBackupsCreateSchedule")
                    .with("description", "Create a backup schedule for one or more repositories."),
            )
            .argument(Argument::Body(dto("schedule/ScheduleCreateRequestDto")))
            .respond(201, dto("schedule/ScheduleCreateResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/schedule", "getSchedules", "Schedule")
            .about(
                JsObject::new()
                    .with("summary", "List schedules")
                    .with("operationId", "futoBackupsGetSchedules")
                    .with("description", "List the backup schedules."),
            )
            .respond(200, dto("schedule/ScheduleListResponseDto")),
        Operation::new(Method::PATCH, "/api/futo-backups/schedule/:id", "updateSchedule", "Schedule")
            .about(
                JsObject::new()
                    .with("summary", "Update a schedule")
                    .with("operationId", "futoBackupsUpdateSchedule")
                    .with("description", "Update a backup schedule."),
            )
            .argument(Argument::PathDto(dto("param/UUIDParamDto")))
            .argument(Argument::Body(dto("schedule/ScheduleUpdateRequestDto")))
            .declare(DeclaredParameter::path("id"))
            .respond(200, dto("schedule/ScheduleUpdateResponseDto")),
        Operation::new(Method::DELETE, "/api/futo-backups/schedule/:id", "removeSchedule", "Schedule")
            .about(
                JsObject::new()
                    .with("summary", "Delete a schedule")
                    .with("operationId", "futoBackupsRemoveSchedule")
                    .with("description", "Delete a backup schedule."),
            )
            .argument(Argument::PathDto(dto("param/UUIDParamDto")))
            .declare(DeclaredParameter::path("id"))
            .respond_with(200, ResponseDoc::Raw(JsObject::new().with("description", ""))),
        Operation::new(Method::GET, "/api/futo-backups/support-mode", "getSupportMode", "SupportMode")
            .about(
                JsObject::new()
                    .with("summary", "Get support mode")
                    .with("operationId", "futoBackupsGetSupportMode")
                    .with(
                        "description",
                        "Retrieve how many upcoming runs use verbose restic logging, and \
whether they stream to FUTO.",
                    ),
            )
            .respond(200, dto("supportMode/SupportModeResponseDto")),
        Operation::new(Method::PUT, "/api/futo-backups/support-mode", "updateSupportMode", "SupportMode")
            .about(
                JsObject::new()
                    .with("summary", "Update support mode")
                    .with("operationId", "futoBackupsUpdateSupportMode")
                    .with(
                        "description",
                        "Set how many upcoming runs use verbose restic logging, and whether \
they stream to FUTO.",
                    ),
            )
            .argument(Argument::Body(dto("supportMode/SupportModeUpdateRequestDto")))
            .respond(200, dto("supportMode/SupportModeResponseDto")),
        Operation::new(Method::GET, "/api/futo-backups/announcements", "getAnnouncements", "Announcement")
            .about(
                JsObject::new()
                    .with("summary", "Get announcements")
                    .with("operationId", "futoBackupsGetAnnouncements")
                    .with(
                        "description",
                        "Retrieve the FUTO Backups staff announcements for this host; \
signed-out visitors only get the ones meant for them.",
                    ),
            )
            .argument(Argument::QueryDto(dto("announcement/AnnouncementListQueryDto")))
            .respond(200, dto("announcement/AnnouncementListResponseDto")),
    ]
}
