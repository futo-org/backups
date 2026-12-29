use indexmap::IndexMap;

use crate::uri::decode_uri_component;

const BLANKS: [char; 2] = [' ', '\t'];

/// `parse` of the `cookie` package. The first of two cookies with one name counts.
pub fn parse(header: &str) -> IndexMap<String, String> {
    let mut cookies = IndexMap::new();
    if header.len() < 2 {
        return cookies;
    }
    for (name, value) in header.split(';').filter_map(|pair| pair.split_once('=')) {
        let decode = || {
            let value = value.trim_matches(BLANKS);
            decode_uri_component(value).map_or_else(|_| value.to_owned(), Into::into)
        };
        cookies.entry(name.trim_matches(BLANKS).to_owned()).or_insert_with(decode);
    }
    cookies
}
