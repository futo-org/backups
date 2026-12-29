use crate::zod::{DefaultValue, Fields, NumberCheck, Schema, StringCheck};

const TEXT: Schema = Schema::String(&[]);
const TEXTS: Schema = Schema::Array { items: &TEXT, min: 0 };
const OPTIONAL_TEXT: Schema = Schema::Optional(&TEXT);
const OPTIONAL_TEXTS: Schema = Schema::Optional(&TEXTS);
const NULLABLE_TEXTS: Schema = Schema::Nullable(&TEXTS);
const NUMBER: Schema = Schema::Number(&[]);
const INTEGER: Schema = Schema::Number(&[NumberCheck::Int]);
const COUNT: Schema = Schema::Number(&[NumberCheck::Int, NumberCheck::Min(0.0)]);
const OPTIONAL_COUNT: Schema = Schema::Optional(&COUNT);
const OPTIONAL_INODE: Schema = Schema::Optional(&Schema::Number(&[NumberCheck::Min(0.0), NumberCheck::RefineInteger]));
const DATE: Schema = Schema::CoercedDate;
const OPTIONAL_DATE: Schema = Schema::Optional(&DATE);
const FLAG: Schema = Schema::Default(&Schema::CoercedBoolean, DefaultValue::False);

pub(super) const BACKUP: Schema = Schema::Union(&[
    Schema::Object(&[&[
        ("message_type", Schema::Enum(&["status"])),
        ("seconds_elapsed", OPTIONAL_COUNT),
        ("seconds_remaining", OPTIONAL_COUNT),
        ("percent_done", NUMBER),
        ("total_files", OPTIONAL_COUNT),
        ("total_bytes", OPTIONAL_COUNT),
        ("files_done", OPTIONAL_COUNT),
        ("bytes_done", OPTIONAL_COUNT),
        ("error_count", OPTIONAL_COUNT),
        ("current_files", OPTIONAL_TEXTS),
    ]]),
    Schema::Object(&[&[
        ("message_type", Schema::Enum(&["verbose_status"])),
        ("action", Schema::Enum(&["new", "unchanged", "modified", "scan_finished"])),
        ("item", TEXT),
        ("duration", NUMBER),
        ("data_size", COUNT),
        ("data_size_in_repo", COUNT),
        ("metadata_size", COUNT),
        ("metadata_size_in_repo", COUNT),
        ("total_files", COUNT),
    ]]),
    Schema::Object(&[
        &[("message_type", Schema::Enum(&["summary"])), ("dry_run", FLAG)],
        CHANGES,
        &[("backup_start", DATE), ("backup_end", DATE), ("total_duration", NUMBER), ("snapshot_id", OPTIONAL_TEXT)],
    ]),
]);

const CHANGES: Fields = &[
    ("files_new", COUNT),
    ("files_changed", COUNT),
    ("files_unmodified", COUNT),
    ("dirs_new", COUNT),
    ("dirs_changed", COUNT),
    ("dirs_unmodified", COUNT),
    ("data_blobs", INTEGER),
    ("tree_blobs", INTEGER),
    ("data_added", COUNT),
    ("data_added_packed", COUNT),
    ("total_files_processed", COUNT),
    ("total_bytes_processed", COUNT),
];

pub(super) const CHECK: Schema = Schema::Object(&[&[
    ("message_type", Schema::Enum(&["summary"])),
    ("num_errors", COUNT),
    ("broken_packs", NULLABLE_TEXTS),
    ("suggest_repair_index", FLAG),
    ("suggest_prune", FLAG),
]]);

const DIFF_STATISTICS: Schema = Schema::Object(&[&[
    ("files", INTEGER),
    ("dirs", INTEGER),
    ("others", INTEGER),
    ("data_blobs", INTEGER),
    ("tree_blobs", INTEGER),
    ("bytes", COUNT),
]]);

fn has_modifier(text: &str) -> bool {
    text.contains(|character| ('+'..='U').contains(&character))
}

pub(super) const DIFF: Schema = Schema::Union(&[
    Schema::Object(&[&[
        ("message_type", Schema::Enum(&["change"])),
        ("path", TEXT),
        ("modifier", Schema::String(&[StringCheck::Regex("[+-TMU?]+", has_modifier)])),
    ]]),
    Schema::Object(&[&[
        ("message_type", Schema::Enum(&["statistics"])),
        ("source_snapshot", TEXT),
        ("target_snapshot", TEXT),
        ("changes_files", Schema::Optional(&INTEGER)),
        ("added", DIFF_STATISTICS),
        ("removed", DIFF_STATISTICS),
    ]]),
]);

const MATCH: Schema = Schema::Object(&[&[
    ("path", OPTIONAL_TEXT),
    ("permissions", OPTIONAL_TEXT),
    ("name", OPTIONAL_TEXT),
    ("type", TEXT),
    ("atime", OPTIONAL_DATE),
    ("mtime", OPTIONAL_DATE),
    ("ctime", OPTIONAL_DATE),
    ("user", OPTIONAL_TEXT),
    ("group", OPTIONAL_TEXT),
    ("inode", OPTIONAL_INODE),
    ("mode", OPTIONAL_COUNT),
    ("device_id", OPTIONAL_COUNT),
    ("links", OPTIONAL_COUNT),
    ("link_target", OPTIONAL_TEXT),
    ("uid", COUNT),
    ("gid", COUNT),
    ("size", OPTIONAL_COUNT),
]]);

pub(super) const FOUND_OBJECTS: Schema = Schema::Array {
    items: &Schema::Object(&[&[
        ("hits", COUNT),
        ("snapshot", TEXT),
        ("matches", Schema::Array { items: &MATCH, min: 0 }),
    ]]),
    min: 0,
};

const FOUND_ID: Fields = &[("id", TEXT), ("path", TEXT), ("parent_tree", TEXT), ("snapshot", TEXT), ("time", TEXT)];

pub(super) const FOUND_BLOBS: Schema =
    Schema::Array { items: &Schema::Object(&[&[("object_type", Schema::Enum(&["blob"]))], FOUND_ID]), min: 0 };

pub(super) const FOUND_TREES: Schema =
    Schema::Array { items: &Schema::Object(&[&[("object_type", Schema::Enum(&["tree"]))], FOUND_ID]), min: 0 };

const SNAPSHOT: Fields = &[
    ("time", DATE),
    ("parent", OPTIONAL_TEXT),
    ("tree", TEXT),
    ("paths", TEXTS),
    ("hostname", OPTIONAL_TEXT),
    ("username", OPTIONAL_TEXT),
    ("uid", OPTIONAL_COUNT),
    ("gid", OPTIONAL_COUNT),
    ("excludes", OPTIONAL_TEXTS),
    ("tags", OPTIONAL_TEXTS),
    ("program_version", OPTIONAL_TEXT),
    ("summary", Schema::Optional(&Schema::Object(&[&[("backup_start", DATE), ("backup_end", DATE)], CHANGES]))),
    ("id", TEXT),
    ("short_id", TEXT),
];

pub(super) const SNAPSHOTS: Schema = Schema::Array { items: &Schema::Object(&[SNAPSHOT]), min: 0 };

const NULLABLE_SNAPSHOTS: Schema = Schema::Nullable(&SNAPSHOTS);

pub(super) const FORGET: Schema = Schema::Array {
    items: &Schema::Object(&[&[
        ("tags", NULLABLE_TEXTS),
        ("host", TEXT),
        ("paths", NULLABLE_TEXTS),
        ("keep", NULLABLE_SNAPSHOTS),
        ("remove", NULLABLE_SNAPSHOTS),
        (
            "reasons",
            Schema::Nullable(&Schema::Array {
                items: &Schema::Object(&[&[("snapshot", Schema::Object(&[SNAPSHOT])), ("matches", NULLABLE_TEXTS)]]),
                min: 0,
            }),
        ),
    ]]),
    min: 0,
};

pub(super) const INIT: Schema =
    Schema::Object(&[&[("message_type", Schema::Enum(&["initialized"])), ("id", TEXT), ("repository", TEXT)]]);

pub(super) const KEY_LIST: Schema = Schema::Array {
    items: &Schema::Object(&[&[
        ("current", Schema::Boolean),
        ("id", TEXT),
        ("userName", TEXT),
        ("hostName", TEXT),
        ("created", DATE),
    ]]),
    min: 0,
};

pub(super) const LS: Schema = Schema::Union(&[
    Schema::Object(&[
        &[("message_type", Schema::Enum(&["snapshot"])), ("struct_type", Schema::Enum(&["snapshot"]))],
        SNAPSHOT,
    ]),
    Schema::Object(&[&[
        ("message_type", Schema::Enum(&["node"])),
        ("struct_type", Schema::Enum(&["node"])),
        ("name", TEXT),
        ("type", TEXT),
        ("path", TEXT),
        ("uid", COUNT),
        ("gid", COUNT),
        ("size", OPTIONAL_COUNT),
        ("mode", OPTIONAL_COUNT),
        ("permissions", OPTIONAL_TEXT),
        ("atime", OPTIONAL_DATE),
        ("mtime", OPTIONAL_DATE),
        ("ctime", OPTIONAL_DATE),
        ("inode", OPTIONAL_INODE),
    ]]),
]);

const RESTORED: Fields = &[
    ("total_files", OPTIONAL_COUNT),
    ("files_restored", OPTIONAL_COUNT),
    ("files_skipped", OPTIONAL_COUNT),
    ("files_deleted", OPTIONAL_COUNT),
    ("total_bytes", OPTIONAL_COUNT),
    ("bytes_restored", OPTIONAL_COUNT),
    ("bytes_skipped", OPTIONAL_COUNT),
];

pub(super) const RESTORE: Schema = Schema::Union(&[
    Schema::Object(&[
        &[("message_type", Schema::Enum(&["status"])), ("seconds_elapsed", OPTIONAL_COUNT), ("percent_done", NUMBER)],
        RESTORED,
    ]),
    Schema::Object(&[&[
        ("message_type", Schema::Enum(&["verbose_status"])),
        ("action", Schema::Enum(&["restored", "updated", "unchanged", "deleted"])),
        ("item", TEXT),
        ("size", COUNT),
    ]]),
    Schema::Object(&[&[("message_type", Schema::Enum(&["summary"])), ("seconds_elapsed", OPTIONAL_COUNT)], RESTORED]),
]);

pub(super) const STATS_SIZE: Schema =
    Schema::Object(&[&[("snapshots_count", COUNT), ("total_file_count", OPTIONAL_COUNT), ("total_size", COUNT)]]);

pub(super) const STATS_BLOBS_PER_FILE: Schema = Schema::Object(&[&[
    ("snapshots_count", COUNT),
    ("total_blob_count", OPTIONAL_COUNT),
    ("total_file_count", OPTIONAL_COUNT),
    ("total_size", COUNT),
]]);

pub(super) const STATS_RAW_DATA: Schema = Schema::Object(&[&[
    ("compression_progress", Schema::Optional(&NUMBER)),
    ("compression_ratio", Schema::Optional(&NUMBER)),
    ("compression_space_saving", Schema::Optional(&NUMBER)),
    ("snapshots_count", COUNT),
    ("total_blob_count", OPTIONAL_COUNT),
    ("total_size", COUNT),
    ("total_uncompressed_size", OPTIONAL_COUNT),
]]);

pub(super) const TAG: Schema = Schema::Union(&[
    Schema::Object(&[&[
        ("message_type", Schema::Enum(&["changed"])),
        ("old_snapshot_id", TEXT),
        ("new_snapshot_id", TEXT),
    ]]),
    Schema::Object(&[&[("message_type", Schema::Enum(&["summary"])), ("changed_snapshots", INTEGER)]]),
]);

pub(super) const VERSION: Schema = Schema::Object(&[&[
    ("message_type", Schema::Enum(&["version"])),
    ("version", TEXT),
    ("go_version", TEXT),
    ("go_os", TEXT),
    ("go_arch", TEXT),
]]);

pub(super) const ERROR: Schema = Schema::Union(&[
    Schema::Object(&[&[("message_type", Schema::Enum(&["exit_error"])), ("code", INTEGER), ("message", TEXT)]]),
    Schema::Object(&[&[
        ("message_type", Schema::Enum(&["error"])),
        ("message", OPTIONAL_TEXT),
        ("error", Schema::Optional(&Schema::Object(&[&[("message", TEXT)]]))),
        ("during", OPTIONAL_TEXT),
        ("item", OPTIONAL_TEXT),
    ]]),
    Schema::Object(&[&[("message_type", Schema::Enum(&["raw"])), ("message", TEXT)]]),
]);
