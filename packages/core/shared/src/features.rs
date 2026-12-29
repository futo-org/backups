use component::Model;
use js_compat::JsObject;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FeatureFlagStage {
    Experimental,
    Beta,
    Ga,
    Retired,
}

impl FeatureFlagStage {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Experimental => "experimental",
            Self::Beta => "beta",
            Self::Ga => "ga",
            Self::Retired => "retired",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeatureFlagDefinition {
    pub key: &'static str,
    pub default: bool,
    pub stage: FeatureFlagStage,
    pub description: &'static str,
    pub since: &'static str,
}

pub const TESTING_GROUP_STAGES: [&str; 3] = ["experimental", "beta", "ga"];

pub const CONNECTION_RESTIC: FeatureFlagDefinition = FeatureFlagDefinition {
    key: "connection-restic",
    default: false,
    stage: FeatureFlagStage::Experimental,
    description: "Use raw restic (create restic connections / self-service tokens)",
    since: "0.22.0",
};

pub const SUPPORT_LOG_STREAMING: FeatureFlagDefinition = FeatureFlagDefinition {
    key: "support-log-streaming",
    default: false,
    stage: FeatureFlagStage::Experimental,
    description: "Stream restic support-mode (-vv) logs from the client to FUTO",
    since: "1.9.0",
};

pub const IMMICH_DATABASE_DUMP_ALERT: FeatureFlagDefinition = FeatureFlagDefinition {
    key: "immich-database-dump-alert",
    default: false,
    stage: FeatureFlagStage::Experimental,
    description: "Suggest turning off Immich nightly database backups when FUTO Backups is backing up Immich",
    since: "1.18.0",
};

pub const FAMILIES: FeatureFlagDefinition = FeatureFlagDefinition {
    key: "families",
    default: true,
    stage: FeatureFlagStage::Ga,
    description: "Invite family members whose storage this account pays for",
    since: "1.28.0",
};

pub const BILLING: FeatureFlagDefinition = FeatureFlagDefinition {
    key: "billing",
    default: true,
    stage: FeatureFlagStage::Ga,
    description: "Subscribe and pay for storage on the billing page",
    since: "1.35.0",
};

pub const BIT_UNITS: FeatureFlagDefinition = FeatureFlagDefinition {
    key: "bit-units",
    default: false,
    stage: FeatureFlagStage::Experimental,
    description: "Show storage sizes in bits instead of bytes",
    since: "1.36.0",
};

pub const FEATURE_FLAGS: [FeatureFlagDefinition; 6] =
    [CONNECTION_RESTIC, SUPPORT_LOG_STREAMING, IMMICH_DATABASE_DUMP_ALERT, FAMILIES, BILLING, BIT_UNITS];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeatureOverride<'a> {
    pub flag: &'a str,
    pub value: bool,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Eq)]
pub struct TestingGroupScope {
    pub stage: Option<String>,
    pub flags: Vec<String>,
}

pub fn feature_flag_by_key(key: &str) -> Option<&'static FeatureFlagDefinition> {
    FEATURE_FLAGS.iter().find(|flag| flag.key == key)
}

pub fn stages_granting(flag_stage: &str) -> &'static [&'static str] {
    let granting = TESTING_GROUP_STAGES.iter().position(|stage| *stage == flag_stage).map_or(0, |rank| rank + 1);
    &TESTING_GROUP_STAGES[..granting]
}

pub fn testing_group_grants(group: &TestingGroupScope, flag: &FeatureFlagDefinition) -> bool {
    group.flags.iter().any(|key| key == flag.key)
        || group.stage.as_deref().is_some_and(|stage| stages_granting(flag.stage.as_str()).contains(&stage))
}

// `flag in features` also finds what every JavaScript object inherits; assigning `__proto__` a boolean does nothing.
const INHERITED_KEYS: [&str; 11] = [
    "constructor",
    "__defineGetter__",
    "__defineSetter__",
    "hasOwnProperty",
    "__lookupGetter__",
    "__lookupSetter__",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toString",
    "valueOf",
    "toLocaleString",
];

pub fn resolve_features(overrides: &[FeatureOverride<'_>], testing_groups: &[TestingGroupScope]) -> JsObject {
    let granted = |flag: &FeatureFlagDefinition| {
        flag.default || testing_groups.iter().any(|group| testing_group_grants(group, flag))
    };
    let mut features: JsObject = FEATURE_FLAGS.iter().map(|flag| (flag.key, granted(flag))).collect();
    for FeatureOverride { flag, value } in overrides {
        if features.contains_key(flag) || INHERITED_KEYS.contains(flag) {
            features.insert(*flag, *value);
        }
    }
    features
}
