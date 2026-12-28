use crate::js;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MeteringTier {
    Storage,
    Transfer,
    Activity,
}

impl MeteringTier {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Storage => "storage",
            Self::Transfer => "transfer",
            Self::Activity => "activity",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ConnectionTypeInfo {
    pub meters: &'static [MeteringTier],
    pub reports_activity: bool,
    pub min_object_size_bytes: f64,
}

const MB: f64 = 1_000_000.0;

const fn reporting(min_object_size_bytes: f64) -> ConnectionTypeInfo {
    ConnectionTypeInfo {
        meters: &[MeteringTier::Storage, MeteringTier::Transfer, MeteringTier::Activity],
        reports_activity: true,
        min_object_size_bytes,
    }
}

const RESTIC: ConnectionTypeInfo = ConnectionTypeInfo {
    meters: &[MeteringTier::Storage, MeteringTier::Transfer],
    reports_activity: false,
    min_object_size_bytes: MB,
};

pub const CONNECTION_TYPE_INFOS: [(&str, ConnectionTypeInfo); 6] = [
    ("immich", reporting(0.0)),
    ("standalone", reporting(MB)),
    ("restic", RESTIC),
    ("macos", reporting(MB)),
    ("windows", reporting(MB)),
    ("linux", reporting(MB)),
];

pub const CONNECTION_TYPES: [&str; 6] = ["immich", "standalone", "restic", "macos", "windows", "linux"];

pub fn is_connection_type(value: &str) -> bool {
    CONNECTION_TYPES.contains(&value)
}

pub fn connection_type_flag(connection_type: &str) -> Option<&'static str> {
    (connection_type == "restic").then_some("connection-restic")
}

pub fn connection_type_info(connection_type: &str) -> Option<&'static ConnectionTypeInfo> {
    CONNECTION_TYPE_INFOS.iter().find(|(key, _)| *key == connection_type).map(|(_, info)| info)
}

pub fn billable_bytes(connection_type: &str, size_bytes: f64, object_count: f64) -> f64 {
    match connection_type_info(connection_type).map_or(0.0, |info| info.min_object_size_bytes) {
        min if min <= 0.0 => size_bytes,
        min => js::max(size_bytes, object_count * min),
    }
}
