use http::Method;
use js_compat::JsObject;
use js_compat::uri::decode_uri_component;

enum Segment {
    Literal(Box<str>),
    Parameter(Box<str>),
}

/// A path of literal and `:parameter` segments, matched like Express matches it.
pub struct PathPattern {
    source: String,
    segments: Vec<Segment>,
}

/// A percent escape that does not decode; holds the segment as sent.
#[derive(Debug, PartialEq, Eq)]
pub struct UndecodableSegment(pub String);

fn segments(path: &str) -> impl Iterator<Item = &str> {
    path.strip_prefix('/').unwrap_or(path).split('/')
}

fn decode(segment: &str) -> Result<String, UndecodableSegment> {
    decode_uri_component(segment).map(|text| text.into_owned()).map_err(|_| UndecodableSegment(segment.to_owned()))
}

impl PathPattern {
    /// Panics on path-to-regexp syntax other than `:name` segments.
    pub fn new(source: &str) -> Self {
        let source = if source == "/" { source } else { source.trim_end_matches('/') };
        assert!(source.starts_with('/') && !source.contains(['*', '{', '(', '\\']), "unsupported path {source}");
        let segments = segments(source).map(|segment| match segment.strip_prefix(':') {
            Some(name) => Segment::Parameter(name.into()),
            None => Segment::Literal(segment.into()),
        });
        Self { segments: segments.collect(), source: source.to_owned() }
    }

    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn matches(&self, path: &str) -> Option<Result<JsObject, UndecodableSegment>> {
        let path = if self.source == "/" { path } else { path.strip_suffix('/').unwrap_or(path) };
        let mut actual = segments(path);
        for segment in &self.segments {
            let text = actual.next()?;
            let is_match = match segment {
                Segment::Literal(literal) => literal.eq_ignore_ascii_case(text),
                Segment::Parameter(_) => !text.is_empty(),
            };
            if !is_match {
                return None;
            }
        }
        actual.next().is_none().then(|| self.parameters(path))
    }

    fn parameters(&self, path: &str) -> Result<JsObject, UndecodableSegment> {
        let mut parameters = JsObject::bare();
        for (segment, text) in self.segments.iter().zip(segments(path)) {
            if let Segment::Parameter(name) = segment {
                parameters.insert(&**name, decode(text)?);
            }
        }
        Ok(parameters)
    }
}

/// Finds the first route in declaration order whose path and method match; HEAD runs a GET route.
pub fn find<'a, R>(
    routes: &'a [R],
    describe: impl Fn(&'a R) -> (&'a Method, &'a PathPattern),
    method: &Method,
    path: &str,
) -> Result<Option<(&'a R, JsObject)>, UndecodableSegment> {
    let method = if method == Method::HEAD { &Method::GET } else { method };
    for route in routes {
        let (route_method, pattern) = describe(route);
        if let Some(parameters) = pattern.matches(path) {
            let parameters = parameters?;
            if route_method == method {
                return Ok(Some((route, parameters)));
            }
        }
    }
    Ok(None)
}

pub fn below<'a>(path: &'a str, prefix: &str) -> Option<&'a str> {
    let (start, rest) = path.split_at_checked(prefix.len())?;
    (start.eq_ignore_ascii_case(prefix) && (rest.is_empty() || rest.starts_with('/'))).then_some(rest)
}

pub fn check_escapes(path: &str) -> Result<(), UndecodableSegment> {
    segments(path).try_for_each(|segment| decode(segment).map(drop))
}
