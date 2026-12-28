use brotli_decompressor::{BrotliDecompressStream, BrotliResult, BrotliState, StandardAlloc};
use flate2::{Decompress, DecompressError, FlushDecompress, Status};

const WINDOW_BITS: u8 = 15;
const CHUNK: usize = 16 * 1024;
const TRUNCATED: &str = "unexpected end of file";

#[derive(Debug)]
pub enum InflateError {
    TooLarge,
    Corrupt(String),
}

fn describe(error: &DecompressError) -> &str {
    if error.needs_dictionary().is_some() { "Missing dictionary" } else { error.message().unwrap_or(TRUNCATED) }
}

type BrotliStream = BrotliState<StandardAlloc, StandardAlloc, StandardAlloc>;

enum Codec {
    Zlib(Decompress),
    Gzip(Decompress),
    Brotli(Box<BrotliStream>),
}

pub struct Inflater {
    codec: Codec,
    is_done: bool,
    is_padded: bool,
    output: Vec<u8>,
    limit: usize,
}

impl Inflater {
    pub fn new(encoding: &str, limit: usize) -> Option<Self> {
        let codec = match encoding {
            "deflate" => Codec::Zlib(Decompress::new_with_window_bits(true, WINDOW_BITS)),
            "gzip" => Codec::Gzip(Decompress::new_gzip(WINDOW_BITS)),
            "br" => {
                let allocator = StandardAlloc::default;
                Codec::Brotli(Box::new(BrotliState::new_strict(allocator(), allocator(), allocator())))
            }
            _ => return None,
        };
        Some(Self { codec, is_done: false, is_padded: false, output: Vec::new(), limit })
    }

    pub fn push(&mut self, mut input: &[u8]) -> Result<(), InflateError> {
        let mut chunk = [0; CHUNK];
        loop {
            if self.is_done && !self.restart(input) {
                return Ok(());
            }
            let (read, written, needs_input) = self.step(input, &mut chunk)?;
            input = &input[read..];
            self.output.extend_from_slice(&chunk[..written]);
            if self.output.len() > self.limit {
                return Err(InflateError::TooLarge);
            }
            if needs_input && input.is_empty() {
                return Ok(());
            }
        }
    }

    /// `node:zlib` reads what follows a gzip member as another member, unless it is zero padding.
    fn restart(&mut self, input: &[u8]) -> bool {
        let Codec::Gzip(stream) = &mut self.codec else { return false };
        if input.is_empty() || self.is_padded || input[0] == 0 {
            self.is_padded |= !input.is_empty();
            return false;
        }
        *stream = Decompress::new_gzip(WINDOW_BITS);
        self.is_done = false;
        true
    }

    fn step(&mut self, input: &[u8], chunk: &mut [u8]) -> Result<(usize, usize, bool), InflateError> {
        match &mut self.codec {
            Codec::Zlib(stream) | Codec::Gzip(stream) => {
                let (read, written) = (stream.total_in(), stream.total_out());
                let status = stream
                    .decompress(input, chunk, FlushDecompress::None)
                    .map_err(|error| InflateError::Corrupt(describe(&error).to_owned()))?;
                self.is_done = status == Status::StreamEnd;
                let written = (stream.total_out() - written) as usize;
                Ok(((stream.total_in() - read) as usize, written, written < chunk.len()))
            }
            Codec::Brotli(state) => {
                let (mut available_in, mut read) = (input.len(), 0);
                let (mut available_out, mut written, mut total) = (chunk.len(), 0, 0);
                let result = BrotliDecompressStream(
                    &mut available_in,
                    &mut read,
                    input,
                    &mut available_out,
                    &mut written,
                    chunk,
                    &mut total,
                    state,
                );
                match result {
                    BrotliResult::ResultFailure => {
                        return Err(InflateError::Corrupt("Decompression failed".to_owned()));
                    }
                    BrotliResult::ResultSuccess => self.is_done = true,
                    BrotliResult::NeedsMoreInput | BrotliResult::NeedsMoreOutput => {}
                }
                Ok((read, written, matches!(result, BrotliResult::NeedsMoreInput)))
            }
        }
    }

    pub fn finish(self) -> Result<Vec<u8>, InflateError> {
        if self.is_done { Ok(self.output) } else { Err(InflateError::Corrupt(TRUNCATED.to_owned())) }
    }
}

#[cfg(test)]
mod tests {
    use std::fs::File;
    use std::io::{BufRead, BufReader};
    use std::path::PathBuf;

    use flate2::read::GzDecoder;
    use js_compat::{JsValue, base64, json_parse};

    use super::*;

    fn inflate(encoding: &str, input: &[u8], chunk: usize) -> Result<Vec<u8>, InflateError> {
        let mut inflater = Inflater::new(encoding, usize::MAX).unwrap();
        input.chunks(chunk).try_for_each(|chunk| inflater.push(chunk))?;
        inflater.finish()
    }

    /// `INFLATE_CASES` replaces the fixture with a larger one.
    #[test]
    fn damaged_input_fails_like_node_zlib() {
        let fixture = PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/inflate.jsonl.gz"));
        let path = std::env::var_os("INFLATE_CASES").map_or(fixture, PathBuf::from);
        for line in BufReader::new(GzDecoder::new(File::open(path).unwrap())).lines().map(Result::unwrap) {
            let case = json_parse(&line).unwrap();
            let text = |key| case.get(key).and_then(JsValue::as_str);
            let input = base64::decode(text("input").unwrap());
            for chunk in [usize::MAX, 7] {
                match inflate(text("encoding").unwrap(), &input, chunk) {
                    Ok(output) => assert_eq!(Some(&*base64::encode(output)), text("output"), "{line}"),
                    Err(InflateError::Corrupt(message)) => assert_eq!(Some(&*message), text("error"), "{line}"),
                    Err(InflateError::TooLarge) => panic!("{line}"),
                }
            }
        }
    }
}
