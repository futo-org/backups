use component::Error;
use js_compat::zlib::{Format, InflateError, Inflater};

const MAX_CODINGS: usize = 5;
/// The `ZSTD_d_windowLogMax` that RFC 9659 allows for the web.
const ZSTD_WINDOW: u32 = 23;

#[derive(Clone, Copy)]
enum Coding {
    Gzip,
    Deflate,
    Brotli,
    Zstd,
}

/// The codings to undo, the last applied first. With one that is not known the body stays as it is.
#[derive(Default)]
pub struct Decoders(Vec<Coding>);

impl Decoders {
    pub fn of(content_encoding: Option<&str>) -> Result<Self, Error> {
        let Some(codings) = content_encoding.filter(|codings| !codings.is_empty()) else { return Ok(Self::default()) };
        let codings: Vec<&str> = codings.split(',').collect();
        if codings.len() > MAX_CODINGS {
            return Err(Error::plain(format!(
                "too many content-encodings in response: {}, maximum allowed is {MAX_CODINGS}",
                codings.len()
            )));
        }
        let known = |name: &&str| match &*js_compat::trim(name).to_lowercase() {
            "gzip" | "x-gzip" => Some(Coding::Gzip),
            "deflate" => Some(Coding::Deflate),
            "br" => Some(Coding::Brotli),
            "zstd" => Some(Coding::Zstd),
            _ => None,
        };
        Ok(Self(codings.iter().rev().map(known).collect::<Option<_>>().unwrap_or_default()))
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn decode(&self, body: Vec<u8>, is_whole: bool) -> Result<Vec<u8>, Error> {
        self.0.iter().try_fold(body, |body, coding| undo(*coding, &body, is_whole)).map_err(|error| match error {
            InflateError::TooLarge(_) => Error::plain(error.to_string()),
            InflateError::Corrupt(corrupt) => Error::plain(corrupt.message)
                .with_code(corrupt.code.as_str())
                .with_field("errno", corrupt.errno)
                .with_field("code", corrupt.code),
        })
    }
}

fn undo(coding: Coding, body: &[u8], is_whole: bool) -> Result<Vec<u8>, InflateError> {
    let format = match coding {
        Coding::Gzip => Format::Gzip,
        Coding::Deflate if body.first().is_none_or(|first| first & 0x0f == 0x08) => Format::Zlib,
        Coding::Deflate => Format::RawDeflate,
        Coding::Brotli => Format::Brotli,
        Coding::Zstd => Format::Zstd { max_window: ZSTD_WINDOW },
    };
    let mut inflater = Inflater::new(format, usize::MAX);
    inflater.push(body)?;
    if is_whole { inflater.finish_early() } else { Ok(Vec::new()) }
}
