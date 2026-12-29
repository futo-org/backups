use std::fmt;

use brotli_decompressor::{BrotliDecompressStream, BrotliResult, BrotliState, StandardAlloc};
use flate2::{Decompress, DecompressError, FlushDecompress, Status};
use zstd_safe::{DCtx, DParameter, InBuffer, OutBuffer};

const WINDOW_BITS: u8 = 15;
const CHUNK: usize = 16 * 1024;
const ZSTD_MAGIC_SIZE: usize = 4;
const TRUNCATED: &str = "unexpected end of file";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Zlib,
    RawDeflate,
    Gzip,
    Brotli,
    /// Windows above two to this power are refused.
    Zstd {
        max_window: u32,
    },
}

/// What a stream of `node:zlib` emits as its error.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Corrupt {
    pub message: String,
    pub code: String,
    pub errno: i32,
}

impl Corrupt {
    fn new(message: &str, code: impl Into<String>, errno: i32) -> Self {
        Self { message: message.to_owned(), code: code.into(), errno }
    }

    fn truncated() -> Self {
        Self::new(TRUNCATED, "Z_BUF_ERROR", -5)
    }
}

impl From<&DecompressError> for Corrupt {
    fn from(error: &DecompressError) -> Self {
        if error.needs_dictionary().is_some() {
            return Self::new("Missing dictionary", "Z_NEED_DICT", 2);
        }
        error.message().map_or_else(Self::truncated, |message| Self::new(message, "Z_DATA_ERROR", -3))
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum InflateError {
    /// How much had been inflated when it became too much.
    TooLarge(usize),
    Corrupt(Corrupt),
}

impl fmt::Display for InflateError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooLarge(_) => formatter.write_str("too large"),
            Self::Corrupt(corrupt) => formatter.write_str(&corrupt.message),
        }
    }
}

impl std::error::Error for InflateError {}

type BrotliStream = BrotliState<StandardAlloc, StandardAlloc, StandardAlloc>;

enum Codec {
    Deflate(Decompress),
    Gzip(Decompress),
    Brotli(Box<BrotliStream>),
    Zstd(DCtx<'static>),
}

struct Step {
    read: usize,
    written: usize,
    needs_input: bool,
}

pub struct Inflater {
    codec: Codec,
    is_done: bool,
    is_ended: bool,
    /// What may be the start of another zstd frame.
    held: Vec<u8>,
    output: Vec<u8>,
    limit: usize,
}

impl Inflater {
    pub fn new(format: Format, limit: usize) -> Self {
        let codec = match format {
            Format::Zlib => Codec::Deflate(Decompress::new_with_window_bits(true, WINDOW_BITS)),
            Format::RawDeflate => Codec::Deflate(Decompress::new_with_window_bits(false, WINDOW_BITS)),
            Format::Gzip => Codec::Gzip(Decompress::new_gzip(WINDOW_BITS)),
            Format::Brotli => {
                let allocator = StandardAlloc::default;
                Codec::Brotli(Box::new(BrotliState::new_strict(allocator(), allocator(), allocator())))
            }
            Format::Zstd { max_window } => {
                let mut context = DCtx::create();
                let _ = context.set_parameter(DParameter::WindowLogMax(max_window));
                Codec::Zstd(context)
            }
        };
        Self { codec, is_done: false, is_ended: false, held: Vec::new(), output: Vec::new(), limit }
    }

    pub fn push(&mut self, input: &[u8]) -> Result<(), InflateError> {
        if self.held.is_empty() {
            return self.push_all(input);
        }
        let mut joined = std::mem::take(&mut self.held);
        joined.extend_from_slice(input);
        self.push_all(&joined)
    }

    fn push_all(&mut self, mut input: &[u8]) -> Result<(), InflateError> {
        let mut chunk = [0; CHUNK];
        loop {
            if self.is_done && !self.restart(input) {
                return Ok(());
            }
            let Step { read, written, needs_input } = self.step(input, &mut chunk).map_err(InflateError::Corrupt)?;
            input = &input[read..];
            self.output.extend_from_slice(&chunk[..written]);
            if self.output.len() > self.limit {
                return Err(InflateError::TooLarge(self.output.len()));
            }
            if needs_input && input.is_empty() {
                return Ok(());
            }
        }
    }

    /// `node:zlib` reads what follows a gzip member or a zstd frame as another one if it looks like one, and ends the
    /// stream if not.
    fn restart(&mut self, input: &[u8]) -> bool {
        if input.is_empty() || self.is_ended {
            return false;
        }
        match &mut self.codec {
            Codec::Gzip(stream) if input[0] != 0 => *stream = Decompress::new_gzip(WINDOW_BITS),
            Codec::Zstd(_) if input.len() < ZSTD_MAGIC_SIZE => {
                input.clone_into(&mut self.held);
                return false;
            }
            Codec::Zstd(_) if starts_zstd_frame(input) => {}
            _ => self.is_ended = true,
        }
        self.is_done = self.is_ended;
        !self.is_ended
    }

    fn step(&mut self, input: &[u8], chunk: &mut [u8]) -> Result<Step, Corrupt> {
        let (step, is_done) = match &mut self.codec {
            Codec::Deflate(stream) | Codec::Gzip(stream) => inflate(stream, input, chunk)?,
            Codec::Brotli(state) => decompress_brotli(state, input, chunk)?,
            Codec::Zstd(context) => decompress_zstd(context, input, chunk)?,
        };
        self.is_done = is_done;
        Ok(step)
    }

    pub fn finish(self) -> Result<Vec<u8>, InflateError> {
        if self.is_done { Ok(self.output) } else { Err(InflateError::Corrupt(Corrupt::truncated())) }
    }

    /// The end of a stream that flushes with `Z_SYNC_FLUSH`, for which input that stops early is not an error.
    pub fn finish_early(self) -> Result<Vec<u8>, InflateError> {
        match self.codec {
            Codec::Zstd(_) => self.finish(),
            _ => Ok(self.output),
        }
    }
}

fn inflate(stream: &mut Decompress, input: &[u8], chunk: &mut [u8]) -> Result<(Step, bool), Corrupt> {
    let (total_in, total_out) = (stream.total_in(), stream.total_out());
    let status = stream.decompress(input, chunk, FlushDecompress::None).map_err(|error| Corrupt::from(&error))?;
    let written = (stream.total_out() - total_out) as usize;
    let read = (stream.total_in() - total_in) as usize;
    Ok((Step { read, written, needs_input: written < chunk.len() }, status == Status::StreamEnd))
}

fn decompress_brotli(state: &mut BrotliStream, input: &[u8], chunk: &mut [u8]) -> Result<(Step, bool), Corrupt> {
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
    if let BrotliResult::ResultFailure = result {
        let code = format!("{:?}", state.error_code).replacen("BROTLI_DECODER", "ERR_", 1);
        return Err(Corrupt::new("Decompression failed", code, state.error_code as i32));
    }
    let needs_input = matches!(result, BrotliResult::NeedsMoreInput);
    Ok((Step { read, written, needs_input }, matches!(result, BrotliResult::ResultSuccess)))
}

fn decompress_zstd(context: &mut DCtx<'static>, input: &[u8], chunk: &mut [u8]) -> Result<(Step, bool), Corrupt> {
    let mut source = InBuffer::around(input);
    let mut target = OutBuffer::around(&mut *chunk);
    let remaining = context.decompress_stream(&mut target, &mut source).map_err(zstd_error)?;
    let (read, written) = (source.pos(), target.pos());
    Ok((Step { read, written, needs_input: written < chunk.len() }, remaining == 0))
}

fn starts_zstd_frame(input: &[u8]) -> bool {
    matches!(input, [0x28, 0xb5, 0x2f, 0xfd, ..] | [0x50..=0x5f, 0x2a, 0x4d, 0x18, ..])
}

fn zstd_error(code: usize) -> Corrupt {
    let errno = code.wrapping_neg() as i32;
    let known = ZSTD_ERRORS.iter().find(|(number, _)| *number == errno);
    let name = known.map_or_else(|| "ZSTD_error_GENERIC".to_owned(), |(_, name)| format!("ZSTD_error_{name}"));
    Corrupt::new(zstd_safe::get_error_name(code), name, errno)
}

const ZSTD_ERRORS: [(i32, &str); 17] = [
    (10, "prefix_unknown"),
    (12, "version_unsupported"),
    (14, "frameParameter_unsupported"),
    (16, "frameParameter_windowTooLarge"),
    (20, "corruption_detected"),
    (22, "checksum_wrong"),
    (24, "literals_headerWrong"),
    (30, "dictionary_corrupted"),
    (32, "dictionary_wrong"),
    (34, "dictionaryCreation_failed"),
    (40, "parameter_unsupported"),
    (42, "parameter_outOfBound"),
    (60, "stage_wrong"),
    (62, "init_missing"),
    (64, "memory_allocation"),
    (70, "dstSize_tooSmall"),
    (72, "srcSize_wrong"),
];
