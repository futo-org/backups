use component::bridge::{ClassInfo, Member, Registered};

macro_rules! components {
    ($($class:path,)*) => {
        const CLASSES: &[ClassInfo] = &[$(<$class as Registered>::INFO,)*];
    };
}

macro_rules! modules {
    ($($name:literal => $path:path => [$($function:ident),* $(,)?],)*) => {
        const MODULES: &[(&str, &[Member])] = &[$(($name, {
            use $path as module;
            &[$(module::$function::MEMBER,)*]
        }),)*];
    };
}

components! {
    yucca_api::repositories::connection::ConnectionRepository,
    yucca_api::repositories::repository::RepositoryRepository,
    yucca_api::repositories::session::SessionRepository,
    yucca_api::services::api::connection::ConnectionService,
    yucca_api::services::api::session::SessionService,
}

modules! {}

#[cfg(feature = "probe")]
use crate::probe::{CLASSES as PROBE_CLASSES, MODULES as PROBE_MODULES};
#[cfg(not(feature = "probe"))]
const PROBE_CLASSES: &[ClassInfo] = &[];
#[cfg(not(feature = "probe"))]
const PROBE_MODULES: &[(&str, &[Member])] = &[];

pub fn classes() -> impl Iterator<Item = &'static ClassInfo> {
    CLASSES.iter().chain(PROBE_CLASSES)
}

pub fn modules() -> impl Iterator<Item = &'static (&'static str, &'static [Member])> {
    MODULES.iter().chain(PROBE_MODULES)
}

pub fn class(name: &str) -> &'static ClassInfo {
    classes().find(|class| class.name == name).unwrap_or_else(|| panic!("{name} is not in registry.rs"))
}

pub fn members(owner: &str) -> &'static [Member] {
    classes()
        .find(|class| class.name == owner)
        .map(|class| class.members)
        .or_else(|| modules().find(|(name, _)| *name == owner).map(|(_, members)| *members))
        .unwrap_or_else(|| panic!("{owner} is not in registry.rs"))
}
