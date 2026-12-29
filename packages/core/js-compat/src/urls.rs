use std::fmt;
use std::hash::{Hash, Hasher};
use std::ops::Range;

use url::form_urlencoded;

use crate::url_parser::{Record, without_line_breaks};
use crate::{JsError, querystring};

/// `new URL()` as Node parses it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JsUrl {
    record: Record,
    href: String,
    host: Range<usize>,
}

impl Hash for JsUrl {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.href.hash(state);
    }
}

impl From<Record> for JsUrl {
    fn from(record: Record) -> Self {
        let (href, host) = record.serialize();
        Self { record, href, host }
    }
}

impl JsUrl {
    pub fn parse(input: &str) -> Result<Self, JsError> {
        Self::resolve(input, None)
    }

    pub fn join(base: &str, input: &str) -> Result<Self, JsError> {
        Self::resolve(input, Some(&Self::parse(base)?.record))
    }

    fn resolve(input: &str, base: Option<&Record>) -> Result<Self, JsError> {
        Record::parse(input, base).map(Self::from).ok_or_else(|| JsError::new("TypeError", "Invalid URL"))
    }

    pub fn can_parse(input: &str) -> bool {
        Record::parse(input, None).is_some()
    }

    pub fn href(&self) -> &str {
        &self.href
    }

    pub fn origin(&self) -> String {
        self.record.origin()
    }

    pub fn protocol(&self) -> &str {
        &self.href[..=self.record.scheme.len()]
    }

    pub fn host(&self) -> &str {
        &self.href[self.host.clone()]
    }

    pub fn hostname(&self) -> &str {
        self.record.host.as_deref().unwrap_or_default()
    }

    pub fn port(&self) -> &str {
        self.host()[self.hostname().len()..].trim_start_matches(':')
    }

    pub fn username(&self) -> &str {
        &self.record.username
    }

    pub fn password(&self) -> &str {
        &self.record.password
    }

    pub fn pathname(&self) -> &str {
        &self.record.path
    }

    pub fn search(&self) -> &str {
        let end = self.href.len() - self.record.fragment.as_ref().map_or(0, |fragment| fragment.len() + 1);
        self.marked(self.record.query.as_deref(), end)
    }

    pub fn hash(&self) -> &str {
        self.marked(self.record.fragment.as_deref(), self.href.len())
    }

    fn marked(&self, part: Option<&str>, end: usize) -> &str {
        part.filter(|part| !part.is_empty()).map_or("", |part| &self.href[end - part.len() - 1..end])
    }

    pub fn set_username(&mut self, username: &str) {
        if self.record.accepts_credentials() {
            self.update(|record| record.set_username(username));
        }
    }

    pub fn set_password(&mut self, password: &str) {
        if self.record.accepts_credentials() {
            self.update(|record| record.set_password(password));
        }
    }

    pub fn set_pathname(&mut self, path: &str) {
        if !self.record.is_opaque {
            self.update(|record| record.set_path(&without_line_breaks(path)));
        }
    }

    pub fn set_search(&mut self, search: &str) {
        let query = without_line_breaks(search.strip_prefix('?').unwrap_or(search));
        self.update(|record| record.set_query((!search.is_empty()).then_some(&query)));
    }

    pub fn set_hash(&mut self, hash: &str) {
        let fragment = without_line_breaks(hash.strip_prefix('#').unwrap_or(hash));
        self.update(|record| record.set_fragment((!hash.is_empty()).then_some(&fragment)));
    }

    pub fn search_params(&self) -> UrlSearchParams {
        UrlSearchParams::parse(self.search())
    }

    pub fn set_search_param(&mut self, name: &str, value: &str) {
        self.update_search_params(|params| params.set(name, value));
    }

    pub fn append_search_param(&mut self, name: &str, value: &str) {
        self.update_search_params(|params| params.append(name, value));
    }

    fn update_search_params(&mut self, update: impl FnOnce(&mut UrlSearchParams)) {
        let mut params = self.search_params();
        update(&mut params);
        self.update(|record| record.set_query(Some(&params.to_string())));
    }

    fn update(&mut self, change: impl FnOnce(&mut Record)) {
        change(&mut self.record);
        (self.href, self.host) = self.record.serialize();
    }
}

impl fmt::Display for JsUrl {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.href())
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UrlSearchParams(Vec<(String, String)>);

impl UrlSearchParams {
    pub fn parse(query: &str) -> Self {
        let query = query.strip_prefix('?').unwrap_or(query);
        querystring::search_pairs(query).collect()
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.0.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }

    pub fn has(&self, name: &str) -> bool {
        self.get(name).is_some()
    }

    pub fn append(&mut self, name: &str, value: &str) {
        self.0.push((name.to_owned(), value.to_owned()));
    }

    pub fn set(&mut self, name: &str, value: &str) {
        let Some(first) = self.0.iter().position(|(key, _)| key == name) else {
            return self.append(name, value);
        };
        value.clone_into(&mut self.0[first].1);
        let mut index = 0;
        self.0.retain(|(key, _)| {
            index += 1;
            index <= first + 1 || key != name
        });
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0.iter().map(|(key, value)| (key.as_str(), value.as_str()))
    }
}

impl<K: Into<String>, V: Into<String>> FromIterator<(K, V)> for UrlSearchParams {
    fn from_iter<I: IntoIterator<Item = (K, V)>>(pairs: I) -> Self {
        Self(pairs.into_iter().map(|(key, value)| (key.into(), value.into())).collect())
    }
}

impl fmt::Display for UrlSearchParams {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut serializer = form_urlencoded::Serializer::new(String::new());
        serializer.extend_pairs(&self.0);
        formatter.write_str(&serializer.finish())
    }
}
