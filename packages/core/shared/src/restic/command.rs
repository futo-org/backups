use component::{Error, Result};
use js_compat::{JsObject, JsValue};

use super::args::{self, ArgValue, is_blank};
use super::messages;
use crate::js;
use crate::zod::{Fields, Schema};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SearchKind {
    Blob,
    Tree,
    #[default]
    Object,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StatsMode {
    #[default]
    RestoreSize,
    FilesByContents,
    BlobsPerFile,
    RawData,
}

impl StatsMode {
    const fn as_str(self) -> &'static str {
        match self {
            Self::RestoreSize => "restore-size",
            Self::FilesByContents => "files-by-contents",
            Self::BlobsPerFile => "blobs-per-file",
            Self::RawData => "raw-data",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RepairTarget {
    Index,
    Packs(Vec<String>),
    Snapshots,
}

pub type DiffPair = (String, String);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Operation {
    Backup { files: Vec<String> },
    Cat { target: Option<String>, id: Option<String> },
    Check { snapshots: Vec<String> },
    Copy { snapshots: Vec<String> },
    Diff { compare: Option<DiffPair> },
    Dump { snapshot: Option<String>, file: Option<String>, target: Option<String> },
    Find { search: SearchKind, matches: Vec<String> },
    Forget { snapshots: Vec<String> },
    Init,
    KeyAdd { new_password_file: Option<String> },
    KeyAddWithoutPassword,
    KeyList,
    KeyRemove { key_id: Option<String> },
    List { kind: Option<String> },
    Ls { snapshot: Option<String>, directories: Vec<String> },
    Migrate { migration: Option<String> },
    Mount { mountpoint: Option<String> },
    Prune,
    Recover,
    Repair { target: Option<RepairTarget> },
    Restore { snapshot: Option<String> },
    Rewrite { snapshots: Vec<String> },
    Snapshots { snapshots: Vec<String> },
    Stats { mode: StatsMode, snapshots: Vec<String> },
    Tag { snapshots: Vec<String> },
    Unlock,
    Version,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutputFormat {
    None,
    String,
    Binary,
    Json,
    JsonLines,
    JsonLinesNoLog,
}

fn missing(class: &'static str, message: &'static str) -> Error {
    Error::new(class, message).with_name("Error")
}

impl Operation {
    fn shape(&self) -> &'static [Fields] {
        use args::{
            BACKUP, BASE, CHECK, DIFF, DUMP, FILTER, FIND, FORGET, FORGET_BASE, FROM_REPOSITORY, GROUPING, INIT,
            KEY_ADD, LS, MIGRATE, MOUNT, PRUNE, REPACK, RESTORE, REWRITE, SNAPSHOTS, TAG, UNLOCK,
        };
        match self {
            Self::Backup { .. } => &[BASE, GROUPING, BACKUP],
            Self::Check { .. } => &[BASE, FILTER, CHECK],
            Self::Copy { .. } => &[BASE, FROM_REPOSITORY],
            Self::Diff { .. } => &[BASE, DIFF],
            Self::Dump { .. } => &[BASE, FILTER, DUMP],
            Self::Find { .. } => &[BASE, FILTER, FIND],
            Self::Forget { .. } => &[BASE, REPACK, FORGET_BASE, FILTER, GROUPING, FORGET],
            Self::Init => &[BASE, FROM_REPOSITORY, INIT],
            Self::KeyAdd { .. } | Self::KeyAddWithoutPassword => &[BASE, KEY_ADD],
            Self::Ls { .. } => &[BASE, FILTER, LS],
            Self::Migrate { .. } => &[BASE, MIGRATE],
            Self::Mount { .. } => &[BASE, FILTER, MOUNT],
            Self::Prune => &[BASE, REPACK, PRUNE],
            Self::Restore { .. } => &[BASE, FILTER, RESTORE],
            Self::Rewrite { .. } => &[BASE, FILTER, REWRITE],
            Self::Snapshots { .. } => &[BASE, FILTER, GROUPING, SNAPSHOTS],
            Self::Stats { .. } => &[BASE, FILTER],
            Self::Tag { .. } => &[BASE, FILTER, TAG],
            Self::Unlock => &[BASE, UNLOCK],
            Self::Cat { .. }
            | Self::KeyList
            | Self::KeyRemove { .. }
            | Self::List { .. }
            | Self::Recover
            | Self::Repair { .. }
            | Self::Version => &[BASE],
        }
    }

    pub fn command(&self) -> &'static [&'static str] {
        match self {
            Self::Backup { .. } => &["backup"],
            Self::Cat { .. } => &["cat"],
            Self::Check { .. } => &["check"],
            Self::Copy { .. } => &["copy"],
            Self::Diff { .. } => &["diff"],
            Self::Dump { .. } => &["dump"],
            Self::Find { .. } => &["find"],
            Self::Forget { .. } => &["forget"],
            Self::Init => &["init"],
            Self::KeyAdd { .. } | Self::KeyAddWithoutPassword => &["key", "add"],
            Self::KeyList => &["key", "list"],
            Self::KeyRemove { .. } => &["key", "remove"],
            Self::List { .. } => &["list"],
            Self::Ls { .. } => &["ls"],
            Self::Migrate { .. } => &["migrate"],
            Self::Mount { .. } => &["mount"],
            Self::Prune => &["prune"],
            Self::Recover => &["recover"],
            Self::Repair { .. } => &["repair"],
            Self::Restore { .. } => &["restore"],
            Self::Rewrite { .. } => &["rewrite"],
            Self::Snapshots { .. } => &["snapshots"],
            Self::Stats { .. } => &["stats"],
            Self::Tag { .. } => &["tag"],
            Self::Unlock => &["unlock"],
            Self::Version => &["version"],
        }
    }

    pub fn format(&self) -> OutputFormat {
        match self {
            Self::Backup { .. } | Self::Restore { .. } | Self::Stats { .. } => OutputFormat::JsonLinesNoLog,
            Self::Forget { snapshots } if snapshots.is_empty() => OutputFormat::JsonLinesNoLog,
            Self::Dump { target, .. } if is_blank(target.as_deref()) => OutputFormat::Binary,
            Self::Cat { .. }
            | Self::Find { .. }
            | Self::Init
            | Self::KeyList
            | Self::Snapshots { .. }
            | Self::Version => OutputFormat::Json,
            Self::List { .. }
            | Self::Migrate { .. }
            | Self::Prune
            | Self::Recover
            | Self::Repair { .. }
            | Self::Rewrite { .. } => OutputFormat::String,
            Self::Copy { .. }
            | Self::Dump { .. }
            | Self::Forget { .. }
            | Self::KeyAdd { .. }
            | Self::KeyAddWithoutPassword
            | Self::KeyRemove { .. }
            | Self::Mount { .. }
            | Self::Unlock => OutputFormat::None,
            Self::Check { .. } | Self::Diff { .. } | Self::Ls { .. } | Self::Tag { .. } => OutputFormat::JsonLines,
        }
    }

    fn push_tail(&self, arguments: &mut Vec<String>) {
        match self {
            Self::Backup { files: values }
            | Self::Check { snapshots: values }
            | Self::Copy { snapshots: values }
            | Self::Forget { snapshots: values }
            | Self::Rewrite { snapshots: values }
            | Self::Snapshots { snapshots: values }
            | Self::Tag { snapshots: values } => arguments.extend_from_slice(values),
            Self::Cat { target, id } => {
                arguments.extend(target.clone());
                arguments.extend(id.clone().filter(|id| !id.is_empty()));
            }
            Self::Diff { compare } => arguments.extend(compare.clone().into_iter().flat_map(|(a, b)| [a, b])),
            Self::Dump { snapshot, file, target } => {
                arguments.extend(snapshot.clone());
                arguments.extend(file.clone());
                if let Some(target) = target.clone().filter(|target| !target.is_empty()) {
                    arguments.extend(["--target".into(), target]);
                }
            }
            Self::Find { search, matches } => {
                match search {
                    SearchKind::Blob => arguments.push("--blob".into()),
                    SearchKind::Tree => arguments.push("--tree".into()),
                    SearchKind::Object => {}
                }
                arguments.extend_from_slice(matches);
            }
            Self::KeyAdd { new_password_file } => {
                if let Some(path) = new_password_file.clone().filter(|path| !path.is_empty()) {
                    arguments.extend(["--new-password-file".into(), path]);
                }
            }
            Self::KeyAddWithoutPassword => arguments.push("--new-insecure-no-password".into()),
            Self::KeyRemove { key_id: value }
            | Self::List { kind: value }
            | Self::Migrate { migration: value }
            | Self::Mount { mountpoint: value }
            | Self::Restore { snapshot: value } => arguments.extend(value.clone()),
            Self::Ls { snapshot, directories } => {
                arguments.extend(snapshot.clone());
                arguments.extend_from_slice(directories);
            }
            Self::Repair { target } => match target {
                Some(RepairTarget::Index) => arguments.push("index".into()),
                Some(RepairTarget::Snapshots) => arguments.push("snapshots".into()),
                Some(RepairTarget::Packs(packs)) => {
                    arguments.push("packs".into());
                    arguments.extend_from_slice(packs);
                }
                None => {}
            },
            Self::Stats { mode, snapshots } => {
                arguments.extend(["--mode".into(), mode.as_str().into()]);
                arguments.extend_from_slice(snapshots);
            }
            Self::Init | Self::KeyList | Self::Prune | Self::Recover | Self::Unlock | Self::Version => {}
        }
    }

    fn missing_part(&self) -> Option<Error> {
        let blank = |value: &Option<String>| is_blank(value.as_deref());
        match self {
            Self::Backup { files } if files.is_empty() => {
                Some(missing("MissingFilesError", "Specify files to create snapshot from with .addFile(..)"))
            }
            Self::Cat { target, .. } if blank(target) => {
                Some(missing("MissingTargetError", "Specify a target with .target(..)"))
            }
            Self::Diff { compare: None } => {
                Some(missing("MissingCompareError", "Specify what to compare with .compare(..)"))
            }
            Self::Dump { snapshot, .. } | Self::Ls { snapshot, .. } | Self::Restore { snapshot } if blank(snapshot) => {
                Some(missing("MissingSnapshotError", "Specify a snapshot with .snapshot(..)"))
            }
            Self::Dump { file, .. } if blank(file) => {
                Some(missing("MissingFileError", "Specify file to dump with .file(..)"))
            }
            Self::Find { matches, .. } if matches.is_empty() => {
                Some(missing("MissingMatchError", "Specify what to match with .match(..)"))
            }
            Self::KeyAdd { new_password_file: None } => Some(missing_password()),
            Self::KeyRemove { key_id: None } => Some(missing("MissingKeyIdError", "Specify key ID with .keyId(..)")),
            Self::List { kind } if blank(kind) => Some(missing("MissingTypeError", "Specify a type with .type(..)")),
            Self::Mount { mountpoint } if blank(mountpoint) => {
                Some(missing("MissingMountpointError", "Specify a mount point with .mountpoint(..)"))
            }
            Self::Repair { target: None } => Some(missing(
                "MissingRepairTypeError",
                "Specify something to repair with .index(), .pack(..) or .snapshots()",
            )),
            _ => None,
        }
    }

    pub(super) fn message_schema(&self) -> Option<&'static Schema> {
        Some(match self {
            Self::Backup { .. } => &messages::BACKUP,
            Self::Check { .. } => &messages::CHECK,
            Self::Diff { .. } => &messages::DIFF,
            Self::Find { search: SearchKind::Blob, .. } => &messages::FOUND_BLOBS,
            Self::Find { search: SearchKind::Tree, .. } => &messages::FOUND_TREES,
            Self::Find { search: SearchKind::Object, .. } => &messages::FOUND_OBJECTS,
            Self::Forget { .. } => &messages::FORGET,
            Self::Init => &messages::INIT,
            Self::KeyList => &messages::KEY_LIST,
            Self::Ls { .. } => &messages::LS,
            Self::Restore { .. } => &messages::RESTORE,
            Self::Snapshots { .. } => &messages::SNAPSHOTS,
            Self::Stats { mode: StatsMode::RestoreSize | StatsMode::FilesByContents, .. } => &messages::STATS_SIZE,
            Self::Stats { mode: StatsMode::BlobsPerFile, .. } => &messages::STATS_BLOBS_PER_FILE,
            Self::Stats { mode: StatsMode::RawData, .. } => &messages::STATS_RAW_DATA,
            Self::Tag { .. } => &messages::TAG,
            Self::Version => &messages::VERSION,
            _ => return None,
        })
    }
}

fn missing_password() -> Error {
    missing(
        "MissingPasswordError",
        "Specify a repository password with .password(..), .passwordFile(..), .passwordCommand(..) or .insecureNoPassword()",
    )
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Password {
    None,
    Variable(&'static str, String),
}

#[derive(Clone, Debug)]
pub struct ResticCommand {
    operation: Operation,
    values: JsObject,
    password: Option<Password>,
    repository: Option<(&'static str, String)>,
    rejected: Option<Error>,
}

macro_rules! single_arguments {
    ($($method:ident => $key:literal),* $(,)?) => {$(
        pub fn $method(self, value: impl ArgValue) -> Self {
            self.set($key, value)
        }
    )*};
}

macro_rules! flags {
    ($($method:ident => $key:literal),* $(,)?) => {$(
        pub fn $method(self) -> Self {
            self.set($key, true)
        }
    )*};
}

macro_rules! repeated_arguments {
    ($($method:ident => $key:literal),* $(,)?) => {$(
        pub fn $method<T: ArgValue>(self, values: impl IntoIterator<Item = T>) -> Self {
            self.append($key, values)
        }
    )*};
}

impl ResticCommand {
    pub fn new(operation: Operation) -> Self {
        Self { operation, values: JsObject::new(), password: None, repository: None, rejected: None }
    }

    pub fn operation(&self) -> &Operation {
        &self.operation
    }

    pub fn password(mut self, password: impl Into<String>) -> Self {
        self.password = Some(Password::Variable("RESTIC_PASSWORD", password.into()));
        self
    }

    pub fn password_command(mut self, command: impl Into<String>) -> Self {
        self.password = Some(Password::Variable("RESTIC_PASSWORD_COMMAND", command.into()));
        self
    }

    pub fn password_file(mut self, path: impl Into<String>) -> Self {
        self.password = Some(Password::Variable("RESTIC_PASSWORD_FILE", path.into()));
        self
    }

    pub fn insecure_no_password(mut self) -> Self {
        self.password = Some(Password::None);
        self
    }

    pub fn repository(mut self, repository: impl Into<String>) -> Self {
        self.repository = Some(("RESTIC_REPOSITORY", repository.into()));
        self
    }

    pub fn repository_file(mut self, path: impl Into<String>) -> Self {
        self.repository = Some(("RESTIC_REPOSITORY_FILE", path.into()));
        self
    }

    single_arguments! {
        cache_dir => "cacheDir",
        group_by => "groupBy",
        host => "host",
        http_user_agent => "httpUserAgent",
        keep_last => "keepLast",
        keep_within => "keepWithin",
        keep_within_daily => "keepWithinDaily",
        keep_within_hourly => "keepWithinHourly",
        keep_within_monthly => "keepWithinMonthly",
        keep_within_weekly => "keepWithinWeekly",
        keep_within_yearly => "keepWithinYearly",
        no_scan => "noScan",
        option => "option",
        overwrite => "overwrite",
        pack_size => "packSize",
        parent => "parent",
        prune => "prune",
        read_concurrency => "readConcurrency",
        verbose => "verbose",
        walk_concurrency => "walkConcurrency",
    }

    flags! {
        exclude_caches => "excludeCaches",
        exclude_cloud_files => "excludeCloudFiles",
        no_lock => "noLock",
        remove_all => "removeAll",
    }

    repeated_arguments! {
        exclude => "exclude",
        iexclude => "iexclude",
        iexclude_scoped_glob => "iexcludeScopedGlob",
        include => "include",
        tag => "tag",
        target => "target",
    }

    fn schema(&self, key: &str) -> Option<(&'static str, &'static Schema)> {
        let shape = self.operation.shape();
        shape.iter().copied().flatten().find(|(name, _)| *name == key).map(|(name, schema)| (*name, schema))
    }

    fn change(mut self, change: impl FnOnce(&mut Self) -> Result<()>) -> Self {
        if self.rejected.is_none() {
            self.rejected = change(&mut self).err();
        }
        self
    }

    pub fn set(self, key: &str, value: impl ArgValue) -> Self {
        let value = value.into_arg();
        self.change(|command| {
            let (name, schema) = command.schema(key).ok_or_else(|| unknown_method(key))?;
            if schema.is_list() {
                return command.extend(name, schema, vec![value]);
            }
            let parsed =
                if value.is_undefined() && schema.accepts_boolean() { true.into() } else { schema.parse(&value)? };
            command.values.insert(name, parsed);
            Ok(())
        })
    }

    pub fn append<T: ArgValue>(self, key: &str, values: impl IntoIterator<Item = T>) -> Self {
        let values = values.into_iter().map(ArgValue::into_arg).collect();
        self.change(|command| {
            let (name, schema) = command.schema(key).ok_or_else(|| unknown_method(key))?;
            command.extend(name, schema, values)
        })
    }

    fn extend(&mut self, name: &'static str, schema: &Schema, values: Vec<JsValue>) -> Result<()> {
        if !self.values.contains_key(name) {
            self.values.insert(name, JsValue::Array(Vec::new()));
        }
        let parsed = schema.parse(&JsValue::Array(values))?;
        if let (Some(JsValue::Array(existing)), JsValue::Array(added)) = (self.values.get_mut(name), parsed) {
            existing.extend(added);
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<()> {
        if let Some(error) = &self.rejected {
            return Err(error.clone());
        }
        if !matches!(self.operation, Operation::Mount { .. }) {
            Schema::Object(self.operation.shape()).parse(&self.values.clone().into())?;
            if self.operation != Operation::Version {
                self.validate_repository()?;
            }
        }
        self.operation.missing_part().map_or(Ok(()), Err)
    }

    fn validate_repository(&self) -> Result<()> {
        if self.repository.is_none() {
            return Err(missing(
                "MissingRepositoryError",
                "Specify a repository with .repository(..) or .repositoryFile(..)",
            ));
        }
        if self.password.is_none() { Err(missing_password()) } else { Ok(()) }
    }

    pub fn arguments(&self) -> Vec<String> {
        let mut arguments: Vec<String> = self.operation.command().iter().map(|part| (*part).to_owned()).collect();
        arguments.push("--json".into());
        if self.password == Some(Password::None) {
            arguments.push("--insecure-no-password".into());
        }
        args::push_arguments(&mut arguments, &self.values);
        self.operation.push_tail(&mut arguments);
        arguments
    }

    pub fn environment(&self, path: &str, home: &str) -> Vec<(&'static str, String)> {
        let mut environment = vec![("PATH", path.to_owned()), ("HOME", home.to_owned())];
        environment.extend(self.repository.clone());
        if let Some(Password::Variable(name, value)) = &self.password {
            environment.push((name, value.clone()));
        }
        environment
    }

    pub fn accepts_line(&self, line: &str) -> bool {
        match self.operation {
            Operation::Forget { .. } => line.starts_with("[{"),
            Operation::Stats { .. } => !is_progress_line(line),
            _ => true,
        }
    }

    pub fn parse(&self, message: JsValue) -> Result<JsValue> {
        match self.operation.message_schema() {
            Some(schema) => schema.parse(&message),
            None => Ok(message),
        }
    }

    pub fn parse_line(&self, line: &str) -> Result<Option<JsValue>> {
        if self.accepts_line(line) { self.parse(js::json_parse(line)?).map(Some) } else { Ok(None) }
    }

    pub fn parse_output(&self, stdout: &str) -> Result<JsValue> {
        match self.operation.format() {
            OutputFormat::Json => self.parse(js::json_parse(stdout)?),
            OutputFormat::String if matches!(self.operation, Operation::List { .. }) => {
                Ok(stdout.split('\n').filter(|line| !line.is_empty()).collect::<Vec<_>>().into())
            }
            OutputFormat::String => Ok(stdout.into()),
            _ => Ok(JsValue::Undefined),
        }
    }
}

fn unknown_method(key: &str) -> Error {
    Error::new("TypeError", format!("builder.{key} is not a function"))
}

fn is_progress_line(line: &str) -> bool {
    line.strip_prefix('[')
        .and_then(|rest| rest.split_once(']'))
        .is_some_and(|(clock, _)| !clock.is_empty() && clock.bytes().all(|byte| byte.is_ascii_digit() || byte == b':'))
}
