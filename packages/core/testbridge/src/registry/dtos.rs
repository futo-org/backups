//! The request and response classes of yucca-api by the file and name they have in TypeScript.

use component::{Error, Result, js_function};
use http::Method;
use http_server::openapi::{Argument, DocumentInfo, Dto, Operation, ZodDto};
use js_compat::{JsObject, JsValue};
use yucca_api::dto;

type Convert = fn(JsValue) -> Result<JsValue>;

struct Class {
    name: &'static str,
    dto: &'static Dto,
    validate: Convert,
    serialize: Convert,
}

fn class<T: ZodDto>(name: &'static str) -> Class {
    Class {
        name,
        dto: T::dto(),
        validate: |value| Ok(T::validate(value)?.to_js()),
        serialize: |value| T::from_js(value)?.serialize(),
    }
}

macro_rules! dtos {
    ($($file:literal => $module:path => [$($name:ident),* $(,)?],)*) => {
        fn classes() -> Vec<Class> {
            let mut classes = Vec::new();
            $({
                use $module as module;
                classes.extend([$(class::<module::$name>(concat!($file, "/", stringify!($name)))),*]);
            })*
            classes
        }
    };
}

dtos! {
    "admin/allowlist" => dto::admin::allowlist => [AllowlistEntryDto, AllowlistListQueryDto, AllowlistListResponseDto, AllowlistAddRequestDto, AllowlistInviteRequestDto, AllowlistInviteBatchRequestDto, AllowlistEntryResponseDto, AllowlistEntriesResponseDto],
    "admin/announcement" => dto::admin::announcement => [AdminAnnouncementDto, AnnouncementListResponseDto, AnnouncementResponseDto, AnnouncementCreateRequestDto, AnnouncementUpdateRequestDto],
    "admin/billing" => dto::admin::billing => [UserBillingResponseDto, UserBillingReasonDto, UserBillingCancelDto, UserBillingProviderUrlDto, BillingEntitlementDto, UserBillingEntitlementCreatedDto, UserBillingEntitlementCreateDto, BillingDomainEntitlementCreateDto, BillingEntitlementListDto, UserBillingEntitlementsDto, BillingOverviewDto, BillingPaymentFailureDetailsDto, StorageCreditIssueDto, StorageCreditResultDto],
    "admin/columbo" => dto::admin::columbo => [ColumboInvestigateRequestDto, ColumboInvestigationDto],
    "admin/connection" => dto::admin::connection => [ConnectionAdminDto, ConnectionListResponseDto],
    "admin/discordInvite" => dto::admin::discord_invite => [DiscordInviteClaimDto, DiscordInviteClaimListResponseDto, DiscordInviteBatchDto, DiscordInviteBatchListResponseDto, DiscordInviteBatchCancelQueryDto, DiscordInviteBatchCancelResponseDto],
    "admin/family" => dto::admin::family => [FamilyAdminDto, UserFamilyLiftWaitRequestDto, UserFamilyResponseDto],
    "admin/features" => dto::admin::features => [FeatureFlagDefDto, FeatureFlagListResponseDto, FeatureOverrideDto, UserTestingGroupDto, UserFeaturesResponseDto, FeatureOverrideSetRequestDto, FeatureEnableBatchRequestDto, FeatureUserDto, FeatureUsersResponseDto, FeatureEnableBatchResponseDto],
    "admin/inviteCode" => dto::admin::invite_code => [InviteCodeDto, InviteCodeListResponseDto, InviteCodeCreateRequestDto, InviteCodeResponseDto, InviteCodeGetResponseDto],
    "admin/repository" => dto::admin::repository => [RepositoryOwnerDto, RepositoryMetricsDto, RepositoryAdminDto, RepositoryListQueryDto, RepositoryListResponseDto, RepositoryGetResponseDto, RepositoryCreateRequestDto, RepositoryCreateResponseDto, RepositoryUrlResponseDto, RepositoryUpdateRequestDto, RepositoryUpdateResponseDto],
    "admin/session" => dto::admin::session => [SessionDto, SessionListResponseDto],
    "admin/settings" => dto::admin::settings => [SettingsValueDto, SettingsEntryDto, SettingsEntryResponseDto, SettingsListResponseDto],
    "admin/stats" => dto::admin::stats => [StatsResponseDto],
    "admin/supportLog" => dto::admin::support_log => [SupportLogSessionAdminDto, SupportLogSessionListResponseDto],
    "admin/testingGroup" => dto::admin::testing_group => [TestingGroupDto, TestingGroupMemberDto, TestingGroupInviteLinkDto, TestingGroupListResponseDto, TestingGroupResponseDto, TestingGroupGetResponseDto, TestingGroupCreateRequestDto, TestingGroupUpdateRequestDto, TestingGroupMembersAddRequestDto, TestingGroupMembersAddResponseDto, TestingGroupInviteLinkCreateRequestDto, TestingGroupInviteLinkResponseDto],
    "admin/user" => dto::admin::user => [UserDto, UserListQueryDto, UserListResponseDto, UserDiscordLinkDto, UserGetResponseDto, UserDiscordLinkRequestDto, UserUpdateRequestDto, UserAccountDeletionRequestDto, UserUpdateResponseDto],
    "api/announcement" => dto::api::announcement => [AnnouncementDto, AnnouncementListQueryDto, AnnouncementListDto],
    "api/apiToken" => dto::api::api_token => [ApiTokenDto, ApiTokenListResponseDto, ApiTokenCreateRequestDto, ApiTokenUpdateRequestDto, ApiTokenRotateRequestDto, ApiTokenCreateResponseDto],
    "api/auth" => dto::api::auth => [AuthDto, DeviceFlowEventDto, DeviceFlowStartDto, DeviceFlowIdentityPollRequestDto, DeviceFlowPollRequestDto, DeviceFlowPollDto],
    "api/backupNotification" => dto::api::backup_notification => [BackupNotificationPreferencesUpdateDto, BackupNotificationSettingsDto],
    "api/connection" => dto::api::connection => [ConnectionDto, ConnectionListResponseDto, ConnectionCreateRequestDto, ConnectionUpdateRequestDto, ConnectionResponseDto, ConnectionAdoptRequestDto, ConnectionDeleteQueryDto],
    "api/discord" => dto::api::discord => [DiscordLinkRequestResponseDto, DiscordLinkRequestCreateDto, DiscordLinkUsernameUpdateDto, DiscordLinkRequestCreatedDto, DiscordLinkDto, DiscordInviteBatchCreateDto, DiscordInviteBatchMessageDto, DiscordInviteBatchDto, DiscordInviteBatchStatusDto, DiscordInviteBatchListDto, DiscordInviteCreateDto, DiscordInviteCreatedDto, DiscordInviteResponseDto, DiscordTicketCreateDto, DiscordTicketUpdateDto, DiscordTicketDto, DiscordTicketListDto, DiscordSupportModeEnableDto, DiscordSupportModeDto, DiscordSupportModeTicketListDto, DiscordPendingTestersDto, DiscordTesterGrantDto, DiscordUserSummaryDto],
    "api/email" => dto::api::email => [EmailTokenQueryDto, EmailSubscriptionDto],
    "api/family" => dto::api::family => [FamilyMemberDto, FamilyInviteDto, FamilyResponseDto, FamilyInviteCreateRequestDto, FamilyInviteCreateResponseDto, FamilyInvitePreviewDto, FamilyJoinRequestDto],
    "api/meta" => dto::api::meta => [MetaConfigDto, MetaConfigOverridesDto, MetaClusterDto, MetaSiteDto, MetaResponseDto],
    "api/metrics" => dto::api::metrics => [SubmitBackupEndRequestDto, SubmitUpdateSizeRequestDto, RepositoryMetricsHistoryDto, RepositoryMetricsHistoryListResponseDto, SubmitStructuredLogRequestDto],
    "api/pagination" => dto::api::pagination => [CursorPaginationDto],
    "api/repository" => dto::api::repository => [RepositoryDto, RepositoryMetricsDto, RepositoryMeterDto, RepositoryWithMetricsDto, RepositoryCreateRequestDto, RepositoryCreateResponseDto, RepositoryGetResponseDto, RepositoryListResponseDto, RepositoryUpdateRequestDto, RepositoryUpdateResponseDto, RepositoryCreateResticUrlDto],
    "api/repositorySchedule" => dto::api::repository_schedule => [RepositoryScheduleRequestDto],
    "api/session" => dto::api::session => [UserSessionDto, UserSessionListResponseDto, UserSessionRevokeOthersResponseDto],
    "api/supportLog" => dto::api::support_log => [SupportLogSessionCreateRequestDto, SupportLogSessionTokenDto, SupportLogSessionStatsRequestDto],
    "api/testingGroup" => dto::api::testing_group => [TestingGroupInvitePreviewDto, TestingGroupJoinRequestDto, TestingGroupJoinResponseDto],
    "api/ticket" => dto::api::ticket => [TicketCreateRequestDto, TicketCreateResponseDto, TicketDto],
    "auth" => dto::auth => [AuthDto, CliTokenRequestDto, CliTokenResponseDto],
    "billing" => dto::billing => [BillingCheckoutRequestDto, BillingRedirectDto, BillingCheckoutDto, BillingPaymentMethodDto, BillingIpConfirmationQueryDto, BillingPaymentMethodReplaceRequestDto, BillingPaymentMethodFinishRequestDto, BillingPaymentMethodResultDto, BillingPaymentRequestDto, BillingPaymentFinishRequestDto, BillingPaymentDto, BillingCountriesDto, BillingDto, BillingPricingDto, BillingUsageDto],
    "email" => dto::email => [EmailAudienceRequestDto, EmailAudienceResponseDto, EmailPreviewRequestDto, EmailPreviewResponseDto, EmailTestRequestDto, EmailCampaignCreateRequestDto, EmailDraftRequestDto, EmailCampaignSendRequestDto, EmailCampaignDto, EmailCampaignResponseDto, EmailCampaignListQueryDto, EmailCampaignListResponseDto, EmailCampaignRecipientListQueryDto, EmailCampaignRecipientListResponseDto, EmailSuppressionListQueryDto, EmailSuppressionListResponseDto, EmailSuppressionCreateRequestDto, EmailSuppressionResponseDto],
    "pagination" => dto::pagination => [CursorPaginationDto],
    "storageOffer" => dto::storage_offer => [StorageOfferCreateDto, StorageOfferUpdateDto, StorageOfferDto, StorageOfferListDto, StorageOfferClaimsDto, StorageOfferMemberDto, StorageOfferClaimDto],
}

fn find(name: &str) -> Result<Class> {
    let class = classes().into_iter().find(|class| class.name == name);
    class.ok_or_else(|| Error::plain(format!("There is no DTO {name}")))
}

#[js_function]
pub fn dto_names() -> Vec<String> {
    classes().iter().map(|class| class.name.to_owned()).collect()
}

#[js_function]
pub fn validate_dto(name: &str, value: JsValue) -> Result<JsValue> {
    find(name)?.dto.validate(value)
}

#[js_function]
pub fn serialize_dto(name: &str, value: JsValue) -> Result<JsValue> {
    find(name)?.dto.serialize(value)
}

/// `validate_dto` by way of the Rust type, which must hold every valid value without a change.
#[js_function]
pub fn validate_typed_dto(name: &str, value: JsValue) -> Result<JsValue> {
    (find(name)?.validate)(value)
}

#[js_function]
pub fn serialize_typed_dto(name: &str, value: JsValue) -> Result<JsValue> {
    (find(name)?.serialize)(value)
}

#[js_function]
pub fn dto_document(name: &str, is_query: bool, has_output: bool) -> Result<JsObject> {
    let dto = find(name)?.dto;
    let body = Operation::new(Method::POST, "/body", "body", "Dto")
        .argument(Argument::Body(dto.clone()))
        .respond(200, dto.clone());
    let body = if has_output { body.respond(202, dto.output()) } else { body };
    let query = Operation::new(Method::GET, "/query", "query", "Dto").argument(Argument::QueryDto(dto.clone()));
    let operations = if is_query { vec![body, query] } else { vec![body] };
    let info = DocumentInfo { title: "", description: "", servers: &["/"] };
    info.document(&operations).map_err(|error| Error::plain(error.to_string()))
}
