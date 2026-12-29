use std::collections::HashMap;

use backups_shared::features::{
    FEATURE_FLAGS, FeatureFlagDefinition, FeatureOverride, TestingGroupScope, feature_flag_by_key, resolve_features,
    testing_group_grants,
};
use component::{Error, Model, Result, component};
use js_compat::JsObject;
use telemetry::{LoggerRepository, WideContextRepository};

use crate::dto::admin::features::{
    FeatureEnableBatchRequestDto, FeatureEnableBatchResponseDto, FeatureFlagDefDto, FeatureFlagListResponseDto,
    FeatureOverrideSetRequestDto, FeatureUserDto, UserTestingGroupDto,
};
use crate::dto::auth::AuthDto;
use crate::repositories::feature_flag::{FeatureFlagRepository, FeatureFlagUser};
use crate::repositories::testing_group::{JoinedTestingGroup, TestingGroupRepository};
use crate::schema::tables::user_feature_flag_override::UserFeatureFlagOverride;
use crate::utils::js::to_number;

#[derive(Clone, Debug, Model)]
pub struct UserFeaturesResponse {
    pub features: JsObject,
    pub overrides: Vec<UserFeatureFlagOverride>,
    pub testing_groups: Vec<UserTestingGroupDto>,
}

#[derive(Clone, Debug, Model)]
pub struct FeatureUsersResponse {
    pub items: Vec<FeatureFlagUser>,
}

fn describe_flag(flag: &FeatureFlagDefinition, overrides: f64) -> FeatureFlagDefDto {
    FeatureFlagDefDto {
        key: flag.key.into(),
        default: flag.default,
        stage: flag.stage.as_str().into(),
        description: flag.description.into(),
        since: flag.since.into(),
        overrides,
    }
}

fn describe_group(group: JoinedTestingGroup, scope: &TestingGroupScope) -> UserTestingGroupDto {
    let granted = FEATURE_FLAGS.iter().filter(|flag| testing_group_grants(scope, flag));
    UserTestingGroupDto {
        id: group.id,
        name: group.name,
        granted_flags: granted.map(|flag| flag.key.to_owned()).collect(),
    }
}

fn assert_known_flag(flag: &str) -> Result<()> {
    match feature_flag_by_key(flag) {
        Some(_) => Ok(()),
        None => Err(Error::bad_request(format!("Unknown feature flag '{flag}'"))),
    }
}

#[component]
pub struct FeaturesService {
    logger: LoggerRepository,
    wide_context: WideContextRepository,
    feature_flags: FeatureFlagRepository,
    testing_groups: TestingGroupRepository,
}

#[component]
impl FeaturesService {
    pub fn new(
        logger: LoggerRepository,
        wide_context: WideContextRepository,
        feature_flags: FeatureFlagRepository,
        testing_groups: TestingGroupRepository,
    ) -> Self {
        Self { logger, wide_context, feature_flags, testing_groups }
    }

    pub async fn list(&self) -> Result<FeatureFlagListResponseDto> {
        let rows = self.feature_flags.counts_by_flag().await?;
        let counts: HashMap<&str, f64> = rows.iter().map(|row| (row.flag.as_str(), to_number(&row.count))).collect();
        let overrides = |flag: &FeatureFlagDefinition| counts.get(flag.key).copied().unwrap_or_default();
        let flags = FEATURE_FLAGS.iter().map(|flag| describe_flag(flag, overrides(flag))).collect();
        Ok(FeatureFlagListResponseDto { flags })
    }

    pub async fn get_for_user(&self, user_id: &str) -> Result<UserFeaturesResponse> {
        let (overrides, groups) =
            futures::try_join!(self.feature_flags.get_by_user(user_id), self.testing_groups.list_for_user(user_id))?;
        let scopes: Vec<TestingGroupScope> = groups
            .iter()
            .map(|group| TestingGroupScope { stage: group.stage.clone(), flags: group.flags.clone() })
            .collect();
        let values: Vec<FeatureOverride> =
            overrides.iter().map(|row| FeatureOverride { flag: &row.flag, value: row.value }).collect();
        Ok(UserFeaturesResponse {
            features: resolve_features(&values, &scopes),
            testing_groups: groups
                .into_iter()
                .zip(&scopes)
                .map(|(group, scope)| describe_group(group, scope))
                .collect(),
            overrides,
        })
    }

    pub async fn set(
        &self,
        auth: &AuthDto,
        user_id: &str,
        flag: &str,
        dto: &FeatureOverrideSetRequestDto,
    ) -> Result<UserFeatureFlagOverride> {
        assert_known_flag(flag)?;
        let (value, sub) = (dto.value, auth.sub.as_str());
        let row = self.feature_flags.upsert(user_id, flag, value, sub, dto.reason.as_deref()).await?;
        let change = JsObject::new().with("flag", flag).with("userId", user_id).with("value", value).with("setBy", sub);
        self.wide_context.assign_context(JsObject::new().with("featureFlag", change));
        self.logger.info(format!("Feature '{flag}' set to {value} for user {user_id} by {sub}").into(), None);
        Ok(row)
    }

    pub async fn clear(&self, auth: &AuthDto, user_id: &str, flag: &str) -> Result<()> {
        self.feature_flags.delete(user_id, flag).await?;
        let message = format!("Feature '{flag}' override cleared for user {user_id} by {}", auth.sub);
        self.logger.info(message.into(), None);
        Ok(())
    }

    pub async fn list_users(&self, flag: &str) -> Result<FeatureUsersResponse> {
        assert_known_flag(flag)?;
        Ok(FeatureUsersResponse { items: self.feature_flags.list_by_flag(flag).await? })
    }

    pub async fn enable_batch(
        &self,
        auth: &AuthDto,
        flag: &str,
        dto: &FeatureEnableBatchRequestDto,
    ) -> Result<FeatureEnableBatchResponseDto> {
        assert_known_flag(flag)?;
        let users = self.feature_flags.users_without_override(flag, dto.count).await?;

        let mut enabled = Vec::with_capacity(users.len());
        for user in users {
            let row = self.feature_flags.upsert(&user.id, flag, true, &auth.sub, Some("enable-batch")).await?;
            enabled.push(FeatureUserDto {
                user_id: user.id,
                email: user.email,
                value: row.value,
                set_by: row.set_by,
                reason: row.reason,
                updated_at: row.updated_at,
            });
        }

        let message = format!("Feature '{flag}' batch-enabled for {} users by {}", enabled.len(), auth.sub);
        self.logger.info(message.into(), None);
        Ok(FeatureEnableBatchResponseDto { enabled })
    }
}
