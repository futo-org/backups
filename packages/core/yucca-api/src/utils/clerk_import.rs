use std::collections::HashMap;

use async_trait::async_trait;
use component::{FromJs, JsMap, Maybe, Model, Result, js_function};
use http_server::schema::{Schema, array, boolean, object, string};
use indexmap::IndexMap;
use js_compat::{JsValue, trim};

use crate::utils::js::from_zod_error;
use crate::utils::sub_remap::SubMapping;

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ZitadelUser {
    pub id: String,
    pub org_id: String,
    pub state: String,
    #[model(undefined)]
    pub email: Option<String>,
    pub email_verified: bool,
    #[model(undefined)]
    pub first_name: Option<String>,
    #[model(undefined)]
    pub last_name: Option<String>,
    #[model(undefined)]
    pub password_hash: Option<String>,
    #[model(undefined)]
    pub otp_secret: Option<String>,
    pub idp_links: f64,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
#[model(rename_all = "lowercase")]
pub enum PasswordHasher {
    Bcrypt,
    Argon2id,
    Argon2i,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum IdentificationStatus {
    Verified,
    Reserved,
}

#[derive(Clone, Debug, Model, PartialEq)]
#[model(rename_all = "snake_case")]
pub struct ClerkUserInput {
    pub external_id: String,
    pub email_address: Vec<String>,
    pub email_address_identification_status: Vec<IdentificationStatus>,
    #[model(undefined)]
    pub first_name: Option<String>,
    #[model(undefined)]
    pub last_name: Option<String>,
    #[model(optional)]
    pub password_digest: Option<String>,
    #[model(optional)]
    pub password_hasher: Option<PasswordHasher>,
    #[model(optional)]
    pub skip_password_checks: Option<bool>,
    #[model(optional)]
    pub skip_password_requirement: Option<bool>,
    pub skip_legal_checks: bool,
    #[model(undefined)]
    pub totp_secret: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
#[model(rename_all = "snake_case")]
pub struct ClerkPasswordInput {
    pub password_digest: String,
    pub password_hasher: PasswordHasher,
    pub skip_password_checks: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Eq)]
pub struct CreatedClerkUser {
    pub id: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ClerkUserRef {
    pub id: String,
    pub external_id: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct PasswordSync {
    pub clerk_id: String,
    pub user: ZitadelUser,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct SkippedState {
    pub id: String,
    pub state: String,
}

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct ClerkImportPlan {
    pub create: Vec<ZitadelUser>,
    pub sync_password: Vec<PasswordSync>,
    pub existing: Vec<SubMapping>,
    pub skipped_states: Vec<SkippedState>,
    pub skipped_without_email: Vec<String>,
    pub hash_formats: IndexMap<String, f64>,
    pub unsupported_hashes: Vec<String>,
    pub without_password: f64,
    pub with_otp: f64,
    pub unverified_emails: f64,
    pub idp_linked: f64,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ClerkImportFailure {
    pub id: String,
    pub error: String,
}

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct ClerkImportResult {
    pub mappings: Vec<SubMapping>,
    pub created: f64,
    pub passwords_synced: f64,
    pub failures: Vec<ClerkImportFailure>,
}

#[derive(Clone, Debug, Default, Model)]
pub struct ClerkImportOptions {
    #[model(optional)]
    pub previous_password_hashes: Option<JsMap<String, Maybe<String>>>,
}

#[async_trait]
pub trait ClerkUserStore: Send + Sync {
    async fn create_user(&self, input: ClerkUserInput) -> Result<CreatedClerkUser>;
    async fn update_password(&self, clerk_id: &str, input: ClerkPasswordInput) -> Result<()>;
}

#[derive(Model)]
struct ExportedProfile {
    first_name: Option<String>,
    last_name: Option<String>,
}

#[derive(Model)]
struct ExportedEmail {
    email: Option<String>,
    is_email_verified: bool,
}

#[derive(Model)]
struct ExportedPassword {
    value: Option<String>,
}

#[derive(Model)]
struct ExportedAccount {
    profile: Option<ExportedProfile>,
    email: Option<ExportedEmail>,
    hashed_password: Option<ExportedPassword>,
    otp_code: Option<String>,
}

#[derive(Model)]
struct ExportedUser {
    user_id: String,
    state: String,
    user: ExportedAccount,
}

#[derive(Model)]
struct ExportedLink {
    user_id: String,
}

#[derive(Model)]
struct ExportedOrg {
    org_id: String,
    human_users: Vec<ExportedUser>,
    user_links: Vec<ExportedLink>,
}

#[derive(Model)]
struct Export {
    orgs: Vec<ExportedOrg>,
}

fn is_importable(state: &str) -> bool {
    matches!(state, "USER_STATE_ACTIVE" | "USER_STATE_INITIAL")
}

fn is_invisible(character: char) -> bool {
    matches!(character, '\u{200B}'..='\u{200D}' | '\u{2060}' | '\u{FEFF}')
}

fn is_visible_name(name: &str) -> bool {
    !trim(&name.replace(is_invisible, "")).is_empty()
}

fn text_or_undefined(text: &str) -> JsValue {
    if text.is_empty() { JsValue::Undefined } else { text.into() }
}

fn optional_text() -> Schema {
    string()
        .optional()
        .transform(|value| value.as_str().map_or(JsValue::Undefined, |text| text_or_undefined(trim(text))))
}

fn optional_name() -> Schema {
    optional_text().transform(|name| if name.as_str().is_some_and(is_visible_name) { name } else { JsValue::Undefined })
}

fn human_user_schema() -> Schema {
    let profile = object([("firstName", optional_name()), ("lastName", optional_name())]);
    let email = object([("email", optional_text()), ("isEmailVerified", boolean().default(false))]);
    object([
        ("userId", string().min(1)),
        ("state", string().default("USER_STATE_UNSPECIFIED")),
        (
            "user",
            object([
                ("profile", profile.optional()),
                ("email", email.optional()),
                ("hashedPassword", object([("value", optional_text())]).optional()),
                ("otpCode", optional_text()),
            ]),
        ),
    ])
}

fn export_schema() -> Schema {
    let none = || JsValue::from(Vec::<JsValue>::new());
    let org = object([
        ("orgId", string()),
        ("humanUsers", array(human_user_schema()).default(none())),
        ("userLinks", array(object([("userId", string())])).default(none())),
    ]);
    object([("orgs", array(org))])
}

fn users_of(org: ExportedOrg) -> impl Iterator<Item = ZitadelUser> {
    let ExportedOrg { org_id, human_users, user_links } = org;
    let mut links: HashMap<String, f64> = HashMap::new();
    for link in user_links {
        *links.entry(link.user_id).or_default() += 1.0;
    }
    human_users.into_iter().map(move |ExportedUser { user_id, state, user }| {
        let (first_name, last_name) =
            user.profile.map_or((None, None), |profile| (profile.first_name, profile.last_name));
        let (email, email_verified) = user.email.map_or((None, false), |email| (email.email, email.is_email_verified));
        ZitadelUser {
            idp_links: links.get(&user_id).copied().unwrap_or_default(),
            id: user_id,
            org_id: org_id.clone(),
            state,
            email,
            email_verified,
            first_name,
            last_name,
            password_hash: user.hashed_password.and_then(|password| password.value),
            otp_secret: user.otp_code,
        }
    })
}

#[js_function]
pub fn parse_zitadel_export(input: JsValue, org_ids: Option<Vec<String>>) -> Result<Vec<ZitadelUser>> {
    let Export { orgs } = Export::from_js(export_schema().parse(input).map_err(|error| from_zod_error(&error))?)?;
    let org_ids = org_ids.unwrap_or_default();
    let selected = orgs.into_iter().filter(|org| org_ids.is_empty() || org_ids.contains(&org.org_id));
    Ok(selected.flat_map(users_of).collect())
}

#[js_function]
pub fn get_password_hasher(hash: &str) -> Option<PasswordHasher> {
    if ["$2a$", "$2b$", "$2y$"].iter().any(|prefix| hash.starts_with(prefix)) {
        Some(PasswordHasher::Bcrypt)
    } else if hash.starts_with("$argon2id$") {
        Some(PasswordHasher::Argon2id)
    } else if hash.starts_with("$argon2i$") {
        Some(PasswordHasher::Argon2i)
    } else {
        None
    }
}

fn hash_format(hash: &str) -> &str {
    let name = hash.strip_prefix('$').and_then(|rest| rest.find('$')).filter(|length| *length > 0);
    name.map_or("unknown", |length| &hash[..length + 2])
}

fn password_hash(user: &ZitadelUser) -> Option<&str> {
    user.password_hash.as_deref().filter(|hash| !hash.is_empty())
}

fn to_password_input(user: &ZitadelUser) -> Option<ClerkPasswordInput> {
    let hash = password_hash(user)?;
    let password_hasher = get_password_hasher(hash)?;
    Some(ClerkPasswordInput { password_digest: hash.to_owned(), password_hasher, skip_password_checks: true })
}

#[js_function]
pub fn to_clerk_user_input(user: &ZitadelUser) -> ClerkUserInput {
    let password = to_password_input(user);
    let status = if user.email_verified { IdentificationStatus::Verified } else { IdentificationStatus::Reserved };
    ClerkUserInput {
        external_id: user.id.clone(),
        email_address: user.email.iter().cloned().collect(),
        email_address_identification_status: vec![status],
        first_name: user.first_name.clone(),
        last_name: user.last_name.clone(),
        password_hasher: password.as_ref().map(|password| password.password_hasher),
        skip_password_checks: password.as_ref().map(|password| password.skip_password_checks),
        skip_password_requirement: password.is_none().then_some(true),
        password_digest: password.map(|password| password.password_digest),
        skip_legal_checks: true,
        totp_secret: user.otp_secret.clone(),
    }
}

#[js_function]
pub fn get_password_hashes(users: &[ZitadelUser]) -> JsMap<String, Maybe<String>> {
    let hashes = users.iter().map(|user| (user.id.clone(), Maybe::or_undefined(user.password_hash.clone())));
    JsMap(hashes.collect())
}

fn has_new_password(previous: &JsMap<String, Maybe<String>>, user: &ZitadelUser) -> bool {
    previous.get(&user.id).is_none_or(|hash| hash.as_ref().value() != user.password_hash.as_ref())
}

impl ClerkImportPlan {
    fn count(&mut self, user: &ZitadelUser, has_supported_password: bool) {
        if let Some(hash) = password_hash(user) {
            *self.hash_formats.entry(hash_format(hash).to_owned()).or_default() += 1.0;
            if !has_supported_password {
                self.unsupported_hashes.push(user.id.clone());
            }
        }
        let has_otp = user.otp_secret.as_ref().is_some_and(|secret| !secret.is_empty());
        let tally = |counted: bool| f64::from(u8::from(counted));
        self.without_password += tally(!has_supported_password);
        self.with_otp += tally(has_otp);
        self.unverified_emails += tally(!user.email_verified);
        self.idp_linked += tally(user.idp_links > 0.0);
    }
}

#[js_function]
pub fn plan_clerk_import(
    users: Vec<ZitadelUser>,
    clerk_users: Vec<ClerkUserRef>,
    options: Option<ClerkImportOptions>,
) -> ClerkImportPlan {
    let previous = options.and_then(|options| options.previous_password_hashes);
    let by_external_id = clerk_users.into_iter().filter_map(|user| Some((user.external_id?, user.id)));
    let clerk_ids: HashMap<String, String> =
        by_external_id.filter(|(external_id, _)| !external_id.is_empty()).collect();
    let mut plan = ClerkImportPlan::default();

    for user in users {
        if !is_importable(&user.state) {
            plan.skipped_states.push(SkippedState { id: user.id, state: user.state });
            continue;
        }
        if user.email.as_ref().is_none_or(String::is_empty) {
            plan.skipped_without_email.push(user.id);
            continue;
        }
        let has_supported_password = to_password_input(&user).is_some();
        plan.count(&user, has_supported_password);

        let Some(clerk_id) = clerk_ids.get(&user.id).filter(|clerk_id| !clerk_id.is_empty()) else {
            plan.create.push(user);
            continue;
        };
        plan.existing.push(SubMapping { from: user.id.clone(), to: clerk_id.clone() });
        if has_supported_password && previous.as_ref().is_some_and(|previous| has_new_password(previous, &user)) {
            plan.sync_password.push(PasswordSync { clerk_id: clerk_id.clone(), user });
        }
    }
    plan
}

async fn sync_password(store: &impl ClerkUserStore, sync: &PasswordSync) -> Result<()> {
    match to_password_input(&sync.user) {
        Some(input) => store.update_password(&sync.clerk_id, input).await,
        None => Ok(()),
    }
}

pub async fn run_clerk_import(store: &impl ClerkUserStore, plan: ClerkImportPlan) -> ClerkImportResult {
    let mut result = ClerkImportResult { mappings: plan.existing, ..ClerkImportResult::default() };
    for user in &plan.create {
        match store.create_user(to_clerk_user_input(user)).await {
            Ok(CreatedClerkUser { id }) => {
                result.mappings.push(SubMapping { from: user.id.clone(), to: id });
                result.created += 1.0;
            }
            Err(error) => {
                result.failures.push(ClerkImportFailure { id: user.id.clone(), error: error.to_string() });
            }
        }
    }
    for sync in &plan.sync_password {
        match sync_password(store, sync).await {
            Ok(()) => result.passwords_synced += 1.0,
            Err(error) => {
                result.failures.push(ClerkImportFailure { id: sync.user.id.clone(), error: error.to_string() });
            }
        }
    }
    result
}
