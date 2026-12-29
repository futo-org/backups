#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ResticFeatures {
    pub walk_concurrency: bool,
    pub iexclude_scoped_glob: bool,
}

impl ResticFeatures {
    pub fn from_version(version: &str) -> Self {
        const BUILD: &str = "+futo.";
        let is_futo = version.contains(BUILD);
        let counter = version.match_indices(BUILD).find_map(|(start, _)| revision(&version[start + BUILD.len()..]));
        let revision = counter.unwrap_or(u32::from(is_futo));
        Self { walk_concurrency: revision >= 1, iexclude_scoped_glob: revision >= 2 }
    }
}

fn revision(suffix: &str) -> Option<u32> {
    let counter = suffix.split('.').next()?;
    let is_counter = (1..=6).contains(&counter.len()) && counter.bytes().all(|byte| byte.is_ascii_digit());
    if is_counter { counter.parse().ok() } else { None }
}
