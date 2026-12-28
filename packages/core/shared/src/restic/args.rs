use js_compat::{JsDate, JsObject, JsValue, number_to_string, stringify};

use crate::zod::{DefaultValue, Fields, NumberCheck, Schema, StringCheck};

pub trait ArgValue {
    fn into_arg(self) -> JsValue;
}

macro_rules! arg_values {
    ($($kind:ty),*) => {$(
        impl ArgValue for $kind {
            fn into_arg(self) -> JsValue {
                self.into()
            }
        }
    )*};
}

arg_values!(&str, String, bool, f64, i32, u32, JsDate, JsObject, JsValue);

impl ArgValue for &String {
    fn into_arg(self) -> JsValue {
        self.as_str().into()
    }
}

impl<T: ArgValue> ArgValue for Option<T> {
    fn into_arg(self) -> JsValue {
        self.map_or(JsValue::Undefined, ArgValue::into_arg)
    }
}

const FLAG: Schema = Schema::Default(&Schema::CoercedBoolean, DefaultValue::False);
const TEXT: Schema = Schema::Optional(&Schema::String(&[]));
const NUMBER: Schema = Schema::Optional(&Schema::Number(&[]));
const TEXTS: Schema = Schema::Default(&Schema::Array { items: &Schema::String(&[]), min: 0 }, DefaultValue::EmptyArray);
const COERCED_TEXTS: Schema =
    Schema::Default(&Schema::Array { items: &Schema::CoercedString, min: 0 }, DefaultValue::EmptyArray);

const fn matching(check: &'static [StringCheck]) -> Schema {
    Schema::String(check)
}

const OPTION: Schema = Schema::Optional(&matching(&[StringCheck::Regex("^.+=.+$", is_assignment)]));
const SIZE: Schema =
    Schema::Optional(&matching(&[StringCheck::Regex(r"^\d+(?:\.\d+)?[kKmMgGtT]$", |text| is_size(text, "kKmMgGtT"))]));
const SMALL_SIZE: Schema =
    Schema::Optional(&matching(&[StringCheck::Regex(r"^\d+(?:\.\d+)?[kKmM]$", |text| is_size(text, "kKmM"))]));
const GROUP_BY: Schema = Schema::Optional(&matching(&[StringCheck::Regex(
    "^(?:host|paths|tags)(?:,(?:host|paths|tags))*$|^$",
    is_grouping,
)]));
const ABSOLUTE_PATHS: Schema = Schema::Default(
    &Schema::Array {
        items: &matching(&[StringCheck::Regex(r"^(\\|\/)", |text| text.starts_with(['\\', '/']))]),
        min: 0,
    },
    DefaultValue::EmptyArray,
);
const VERBOSE: Schema = Schema::Optional(&Schema::Union(&[
    Schema::Boolean,
    Schema::Number(&[NumberCheck::Int, NumberCheck::Min(0.0), NumberCheck::Max(2.0)]),
]));

fn is_assignment(text: &str) -> bool {
    let mut characters = text.chars();
    let bounded = characters.next().is_some() && characters.next_back().is_some();
    bounded && characters.any(|character| character == '=') && !text.contains(['\n', '\r', '\u{2028}', '\u{2029}'])
}

fn is_size(text: &str, suffixes: &str) -> bool {
    let is_digits = |digits: &str| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit());
    let Some(number) = text.strip_suffix(|suffix| suffixes.contains(suffix)) else {
        return false;
    };
    match number.split_once('.') {
        Some((whole, fraction)) => is_digits(whole) && is_digits(fraction),
        None => is_digits(number),
    }
}

fn is_grouping(text: &str) -> bool {
    text.is_empty() || text.split(',').all(|part| matches!(part, "host" | "paths" | "tags"))
}

pub(super) const BASE: Fields = &[
    ("cacert", TEXT),
    ("cacheDir", TEXT),
    ("cleanupCache", FLAG),
    ("compression", Schema::Optional(&Schema::Enum(&["auto", "off", "max"]))),
    ("httpUserAgent", TEXT),
    ("insecureTls", FLAG),
    ("keyHint", TEXT),
    ("limitDownload", NUMBER),
    ("limitUpload", NUMBER),
    ("noCache", FLAG),
    ("noExtraVerify", FLAG),
    ("noLock", FLAG),
    ("option", OPTION),
    ("packSize", NUMBER),
    ("retryLock", TEXT),
    ("stuckRequestTimeout", TEXT),
    ("tlsClientCert", TEXT),
    ("verbose", VERBOSE),
];

pub(super) const FROM_REPOSITORY: Fields = &[
    ("fromInsecureNoPassword", FLAG),
    ("fromKeyHint", TEXT),
    ("fromPasswordCommand", TEXT),
    ("fromPasswordFile", TEXT),
    ("fromRepo", TEXT),
    ("fromRepositoryFile", TEXT),
];

pub(super) const FILTER: Fields = &[("host", TEXTS), ("path", ABSOLUTE_PATHS), ("tag", TEXTS)];

pub(super) const GROUPING: Fields = &[("groupBy", GROUP_BY)];

pub(super) const REPACK: Fields = &[
    ("maxUnused", TEXT),
    ("maxRepackSize", SIZE),
    ("repackCacheableOnly", FLAG),
    ("repackSmall", FLAG),
    ("repackUncompressed", FLAG),
    ("repackSmallerThan", SMALL_SIZE),
];

const SCOPED_GLOB: Schema = Schema::Object(&[&[
    ("paths", Schema::Array { items: &Schema::String(&[]), min: 0 }),
    ("patterns", Schema::Array { items: &Schema::String(&[]), min: 0 }),
]]);

pub(super) const BACKUP: Fields = &[
    ("dryRun", FLAG),
    ("exclude", TEXTS),
    ("excludeCaches", FLAG),
    ("excludeCloudFiles", FLAG),
    ("excludeFile", TEXTS),
    ("excludeIfPresent", TEXTS),
    ("excludeLargerThan", SIZE),
    ("filesFrom", TEXTS),
    ("filesFromRaw", TEXTS),
    ("filesFromVerbatim", TEXTS),
    ("force", FLAG),
    ("host", TEXT),
    ("iexclude", COERCED_TEXTS),
    ("iexcludeFile", COERCED_TEXTS),
    ("iexcludeScopedGlob", Schema::Default(&Schema::Array { items: &SCOPED_GLOB, min: 0 }, DefaultValue::EmptyArray)),
    ("ignoreCtime", FLAG),
    ("ignoreInode", FLAG),
    ("noScan", FLAG),
    ("oneFileSystem", FLAG),
    ("parent", TEXT),
    ("readConcurrency", NUMBER),
    ("skipIfUnchanged", FLAG),
    ("tag", TEXTS),
    ("time", Schema::Optional(&Schema::Date)),
    ("walkConcurrency", NUMBER),
    ("withAtime", FLAG),
];

pub(super) const CHECK: Fields = &[("readData", FLAG), ("readDataSubset", TEXT), ("withCache", FLAG)];

pub(super) const DIFF: Fields = &[("metadata", FLAG)];

pub(super) const DUMP: Fields = &[("archive", Schema::Optional(&Schema::Enum(&["tar", "zip"])))];

pub(super) const FIND: Fields = &[
    ("ignoreCase", FLAG),
    ("newest", TEXT),
    ("oldest", TEXT),
    ("reverse", FLAG),
    ("showPackId", FLAG),
    ("snapshot", TEXTS),
];

pub(super) const SNAPSHOTS: Fields = &[("latest", NUMBER)];

pub(super) const FORGET_BASE: Fields = &[("dryRun", FLAG), ("prune", FLAG)];

pub(super) const FORGET: Fields = &[
    ("keepLast", NUMBER),
    ("keepHourly", TEXT),
    ("keepDaily", TEXT),
    ("keepWeekly", TEXT),
    ("keepMonthly", TEXT),
    ("keepYearly", TEXT),
    ("keepWithin", TEXT),
    ("keepWithinHourly", TEXT),
    ("keepWithinDaily", TEXT),
    ("keepWithinWeekly", TEXT),
    ("keepWithinMonthly", TEXT),
    ("keepWithinYearly", TEXT),
    ("keepTag", TEXTS),
    ("unsafeAllowRemoveAll", FLAG),
];

pub(super) const INIT: Fields =
    &[("copyChunkerParams", FLAG), ("repositoryVersion", Schema::Optional(&Schema::Enum(&["latest", "stable"])))];

pub(super) const KEY_ADD: Fields = &[("host", TEXT), ("user", TEXT)];

pub(super) const LS: Fields = &[
    ("recursive", FLAG),
    ("reverse", FLAG),
    ("sort", Schema::Optional(&Schema::Enum(&["name", "size", "time", "mtime", "atime", "ctime", "extension"]))),
];

pub(super) const MIGRATE: Fields = &[("force", Schema::Optional(&FLAG))];

pub(super) const MOUNT: Fields = &[
    ("allowOther", FLAG),
    ("noDefaultPermissions", FLAG),
    ("ownerRoot", FLAG),
    ("pathTemplate", TEXTS),
    ("timeTemplate", TEXT),
];

pub(super) const PRUNE: Fields = &[("dryRun", FLAG), ("unsafeRecoverNoFreeSpace", FLAG)];

pub(super) const RESTORE: Fields = &[
    ("delete", FLAG),
    ("dryRun", FLAG),
    ("exclude", TEXTS),
    ("excludeFile", TEXTS),
    ("excludeXattr", TEXTS),
    ("iexclude", COERCED_TEXTS),
    ("iexcludeFile", COERCED_TEXTS),
    ("iinclude", COERCED_TEXTS),
    ("iincludeFile", COERCED_TEXTS),
    ("include", TEXTS),
    ("includeFile", TEXTS),
    ("includeXattr", TEXTS),
    ("ownershipByName", FLAG),
    ("overwrite", Schema::Optional(&Schema::Enum(&["always", "if-changed", "if-newer", "never"]))),
    ("sparse", FLAG),
    ("target", Schema::Array { items: &Schema::String(&[]), min: 1 }),
    ("verify", FLAG),
];

pub(super) const REWRITE: Fields = &[
    ("exclude", TEXTS),
    ("excludeFile", TEXTS),
    ("forget", FLAG),
    ("iexclude", COERCED_TEXTS),
    ("iexcludeFile", COERCED_TEXTS),
    ("include", TEXTS),
    ("includeFile", TEXTS),
    ("iinclude", COERCED_TEXTS),
    ("iincludeFile", COERCED_TEXTS),
    ("newHost", TEXT),
    ("newTime", TEXT),
    ("snapshotSummary", FLAG),
];

pub(super) const TAG: Fields = &[("add", TEXTS), ("remove", TEXTS), ("set", TEXTS)];

pub(super) const UNLOCK: Fields = &[("removeAll", FLAG)];

fn flag_name(key: &str) -> String {
    let mut name = String::with_capacity(key.len() + 4);
    name.push_str("--");
    for character in key.chars() {
        if character.is_ascii_uppercase() {
            name.push('-');
        }
        name.push(character.to_ascii_lowercase());
    }
    name
}

fn push_argument(arguments: &mut Vec<String>, key: &str, value: &JsValue) {
    let text = match value {
        JsValue::Undefined | JsValue::Null | JsValue::Bool(false) => return,
        JsValue::Bool(true) => return arguments.push(flag_name(key)),
        JsValue::Number(number) if key == "verbose" => {
            return arguments.push(format!("--verbose={}", number_to_string(*number)));
        }
        JsValue::Number(number) => number_to_string(*number),
        JsValue::String(text) => text.clone(),
        JsValue::Date(date) => date.to_iso_string(),
        JsValue::Array(_) | JsValue::Object(_) => stringify(value).unwrap_or_default(),
    };
    arguments.extend([flag_name(key), text]);
}

pub(super) fn push_arguments(arguments: &mut Vec<String>, values: &JsObject) {
    for (key, value) in values.iter() {
        match value {
            JsValue::Array(items) => items.iter().for_each(|item| push_argument(arguments, key, item)),
            single => push_argument(arguments, key, single),
        }
    }
}

pub(super) fn is_blank(text: Option<&str>) -> bool {
    text.is_none_or(str::is_empty)
}
