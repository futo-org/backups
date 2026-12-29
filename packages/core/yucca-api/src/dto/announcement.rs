use component::Model;
use http_server::schema::Zod;

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[zod(id = "AnnouncementSeverity")]
pub enum AnnouncementSeverity {
    Info,
    Success,
    Warning,
    Danger,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[zod(id = "AnnouncementApp")]
pub enum AnnouncementApp {
    Web,
    Immich,
    Standalone,
    Macos,
    Windows,
}
