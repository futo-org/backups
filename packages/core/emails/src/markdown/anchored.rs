use regress::{Match, Regex};

/// regress tries an anchored pattern that does not match again at every later position. An empty alternative, which no
/// rule can match by itself, ends the search at the first one.
pub struct Anchored(Regex);

impl Anchored {
    pub fn new(pattern: &str, flags: &str) -> Self {
        Self(Regex::with_flags(&format!("{pattern}|"), flags).expect("marked grammar compiles"))
    }

    pub fn find(&self, text: &str) -> Option<Match> {
        self.0.find(text).filter(|found| !found.range().is_empty())
    }
}
