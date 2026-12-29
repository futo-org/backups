use component::{EnvSource, Error, Result};
use js_compat::JsValue;

use crate::{Migration, Statement, Step, params};

macro_rules! script {
    ($set:literal, $name:literal) => {
        Migration {
            name: $name,
            up: Step::Script(include_str!(concat!("../migrations/", $set, "/", $name, ".up.sql"))),
            down: Step::Script(include_str!(concat!("../migrations/", $set, "/", $name, ".down.sql"))),
        }
    };
}

pub const YUCCA_API: &[Migration] = &[
    script!("yucca-api", "20260224105209-InitialMigration"),
    script!("yucca-api", "20260226164832-AddNameToRepositories"),
    script!("yucca-api", "20260421164349-RepositoryMetricsTable"),
    script!("yucca-api", "20260430114046-LastStarted"),
    script!("yucca-api", "20260521170000-AddDisabledToUsers"),
    script!("yucca-api", "20260528124833-RepositoryMetricsHistoryTable"),
    script!("yucca-api", "20260615120000-AddRepositoryMeterTables"),
    script!("yucca-api", "20260727120000-AddUserAllowlistTable"),
    Migration {
        name: "20260729120000-AddSettingsAndSiteColumns",
        up: Step::Code(add_settings_and_site_columns),
        down: Step::Script(include_str!("../migrations/yucca-api/20260729120000-AddSettingsAndSiteColumns.down.sql")),
    },
    script!("yucca-api", "20260820100000-AddUserFeatureFlags"),
    script!("yucca-api", "20260820100100-AddConnections"),
    script!("yucca-api", "20260820100200-AddConnectionMetrics"),
    script!("yucca-api", "20260824120000-AddInviteEmailSentAtToUserAllowlist"),
    script!("yucca-api", "20260825120000-AddDiscordLinks"),
    script!("yucca-api", "20260826120000-AddDiscordInvites"),
    script!("yucca-api", "20260827120000-AddInviteCancellation"),
    script!("yucca-api", "20260828120000-AddDiscordTickets"),
    script!("yucca-api", "20260901110000-AlignMigrationsToSchema"),
    script!("yucca-api", "20260901114700-CreateTickets"),
    script!("yucca-api", "20260903100000-CreateAuditLog"),
    script!("yucca-api", "20260916113500-BackupStatus"),
    script!("yucca-api", "20260917121000-AllowCancelledBackupStatus"),
    script!("yucca-api", "20261027120000-AddSupportLogSessions"),
    script!("yucca-api", "20261027130000-AddSupportLogSessionReports"),
    script!("yucca-api", "20261102180000-AddDiscordTicketFeatureGrants"),
    script!("yucca-api", "20261117160000-AllowSkippedBackupStatus"),
    script!("yucca-api", "20261126120000-AddInviteCodes"),
    script!("yucca-api", "20261201120000-AddEmailCampaigns"),
    script!("yucca-api", "20261201150000-AddBillingAccounts"),
    script!("yucca-api", "20261201160000-AddBackupNotificationPreferences"),
    script!("yucca-api", "20261201170000-AddRepositoryMetricsHistoryOutcomeIndex"),
    script!("yucca-api", "20261202120000-AddConnectionClientName"),
    script!("yucca-api", "20261203120000-AddConnectionTickets"),
    script!("yucca-api", "20261207120000-AddBilling"),
    script!("yucca-api", "20261215120000-AddTestingGroups"),
    script!("yucca-api", "20261216120000-AddTestingGroupDiscordTesterRole"),
    script!("yucca-api", "20261216130000-AddBackupSchedules"),
    script!("yucca-api", "20261216140000-AddAnnouncements"),
    script!("yucca-api", "20261217120000-AddBillingEntitlements"),
    script!("yucca-api", "20261217130000-AddBillingNotices"),
    script!("yucca-api", "20261217140000-AddBillingCustomerConfirmedIp"),
    script!("yucca-api", "20261218120000-AddSessionActivity"),
    script!("yucca-api", "20261219140000-AddBillingStatementPaidAt"),
    script!("yucca-api", "20261219150000-AddBillingEntitlementQuota"),
    script!("yucca-api", "20261219160000-AddEntitlementSubscriptionRequirement"),
    script!("yucca-api", "20261219233000-AddDiscordStorageOffers"),
    script!("yucca-api", "20261220120000-AddApiTokens"),
    script!("yucca-api", "20261220190000-EditStorageOffers"),
    script!("yucca-api", "20261220223000-StorageCredits"),
    script!("yucca-api", "20261221120000-AddAccountDeletion"),
];

pub const ORCHESTRATOR: &[Migration] = &[
    script!("orchestrator", "1793295581871-InitialMigration"),
    script!("orchestrator", "1794492929949-InstallationId"),
    script!("orchestrator", "1794502867591-MarkDefaultSchedules"),
    script!("orchestrator", "1794844179560-RepositoryName"),
    script!("orchestrator", "1796153668193-ResticEndpoints"),
    script!("orchestrator", "1796157911273-ApiKeys"),
    script!("orchestrator", "1796228579000-ResticEndpointRepositoryUnique"),
    script!("orchestrator", "1796244588000-RepositoryPassword"),
    script!("orchestrator", "1796330988000-RepositoryRestoreOnly"),
    script!("orchestrator", "1796331000000-RepositoryExcludes"),
];

const MAX_CODE_LENGTH: usize = 64;

fn add_settings_and_site_columns(env: &dyn EnvSource) -> Result<Vec<Statement>> {
    let (Some(site), Some(cluster)) = (code(env, "LEGACY_SITE_CODE"), code(env, "LEGACY_STORAGE_CLUSTER_CODE")) else {
        return Err(Error::plain(
            "LEGACY_SITE_CODE and LEGACY_STORAGE_CLUSTER_CODE must be stable lowercase internal codes before placement \
             migration",
        ));
    };
    if !cluster.strip_prefix(&site).is_some_and(|rest| rest.starts_with('-')) {
        return Err(Error::plain(format!("LEGACY_STORAGE_CLUSTER_CODE '{cluster}' must start with '{site}-'")));
    }

    let default_cluster = |table: &str| {
        Statement::from(format!(
            r#"ALTER TABLE "{table}"
    ALTER COLUMN "storageClusterCode" SET DEFAULT '{cluster}',
    ALTER COLUMN "storageClusterCode" SET NOT NULL;"#
        ))
    };
    let copy_cluster = |table: &str| {
        Statement::from(format!(
            r#"UPDATE "{table}" AS meter
    SET "storageClusterCode" = repository."storageClusterCode"
    FROM "repositories" AS repository
    WHERE meter."repositoryId" = repository.id AND meter."storageClusterCode" IS NULL;"#
        ))
    };

    Ok(vec![
        r#"CREATE TABLE "settings" (
  "scope" text NOT NULL,
  "value" jsonb NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "settings_pkey" PRIMARY KEY ("scope")
);"#
        .into(),
        r#"ALTER TABLE "repositories" ADD "siteCode" text;"#.into(),
        r#"ALTER TABLE "repositories" ADD "storageClusterCode" text;"#.into(),
        r#"ALTER TABLE "repositoryMeter" ADD "storageClusterCode" text;"#.into(),
        r#"ALTER TABLE "repositoryMeterHistory" ADD "storageClusterCode" text;"#.into(),
        Statement {
            sql: r#"UPDATE "repositories"
    SET "siteCode" = $1, "storageClusterCode" = $2
    WHERE "siteCode" IS NULL OR "storageClusterCode" IS NULL;"#
                .to_owned(),
            params: params![&site, &cluster].into(),
        },
        copy_cluster("repositoryMeter"),
        copy_cluster("repositoryMeterHistory"),
        format!(
            r#"ALTER TABLE "repositories"
    ALTER COLUMN "siteCode" SET DEFAULT '{site}',
    ALTER COLUMN "siteCode" SET NOT NULL,
    ALTER COLUMN "storageClusterCode" SET DEFAULT '{cluster}',
    ALTER COLUMN "storageClusterCode" SET NOT NULL;"#
        )
        .into(),
        default_cluster("repositoryMeter"),
        default_cluster("repositoryMeterHistory"),
    ])
}

fn code(env: &dyn EnvSource, name: &str) -> Option<String> {
    let JsValue::String(code) = env.get(name) else {
        return None;
    };
    let allowed = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-';
    (code.len() <= MAX_CODE_LENGTH && !code.starts_with('-') && !code.is_empty() && code.bytes().all(allowed))
        .then_some(code)
}
