use std::collections::VecDeque;
use std::io::{self, ErrorKind};
use std::time::Duration;

use bytes::Bytes;
use component::{BoxFuture, Error};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadHalf, WriteHalf, split};
use tokio::time::timeout;

use super::errors::{SocketInfo, body_timeout, headers_timeout, response, socket};
use super::parser::{Event, Head, Parser, Reuse};
use super::request::Wire;
use crate::system_error::stream_error;

const READ_SIZE: usize = 64 * 1024;
pub const PATIENCE: Duration = Duration::from_secs(300);

pub trait Io: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Io for T {}

type Writer = WriteHalf<Box<dyn Io>>;

pub struct Connection {
    reader: ReadHalf<Box<dyn Io>>,
    writer: Writer,
    info: SocketInfo,
}

impl Connection {
    pub fn new(stream: Box<dyn Io>, info: SocketInfo) -> Self {
        let (reader, writer) = split(stream);
        Self { reader, writer, info }
    }

    /// Whether the server neither closed the connection nor sent something nobody asked for.
    pub fn is_usable(&mut self) -> bool {
        let mut unexpected = [0; 64];
        loop {
            let read = std::pin::pin!(self.reader.read(&mut unexpected));
            match futures::FutureExt::now_or_never(read) {
                None => return true,
                Some(Ok(count @ 1..)) if unexpected[..count].iter().all(|byte| matches!(byte, b'\r' | b'\n')) => {
                    self.info.read += count as u64;
                }
                Some(_) => return false,
            }
        }
    }
}

async fn write(mut writer: Writer, head: Vec<u8>, body: Bytes) -> io::Result<Writer> {
    writer.write_all(&head).await?;
    writer.write_all(&body).await?;
    writer.flush().await?;
    Ok(writer)
}

enum Writing {
    Busy(BoxFuture<'static, io::Result<Writer>>),
    Done(Writer),
}

pub struct Exchange {
    reader: ReadHalf<Box<dyn Io>>,
    writing: Writing,
    info: SocketInfo,
    parser: Parser,
    events: VecDeque<Event>,
    failure: Option<Error>,
    is_last: bool,
}

pub struct Broken {
    pub received: Vec<u8>,
    pub cause: Error,
}

impl Exchange {
    pub async fn start(connection: Connection, wire: Wire) -> Result<(Head, Self), Error> {
        let Connection { reader, writer, mut info } = connection;
        let (head, is_head, is_last) = (wire.head(), wire.is_head(), wire.is_last());
        info.written += (head.len() + wire.body.len()) as u64;
        let mut exchange = Self {
            reader,
            writing: Writing::Busy(Box::pin(write(writer, head, wire.body))),
            info,
            parser: Parser::new(is_head),
            events: VecDeque::new(),
            failure: None,
            is_last,
        };
        loop {
            if let Event::Head(head) = exchange.next(headers_timeout).await? {
                return Ok((head, exchange));
            }
        }
    }

    async fn next(&mut self, too_late: fn() -> Error) -> Result<Event, Error> {
        loop {
            if let Some(event) = self.events.pop_front() {
                return Ok(event);
            }
            if let Some(error) = self.failure.take() {
                return Err(error);
            }
            timeout(PATIENCE, self.advance()).await.map_err(|_| too_late())?;
        }
    }

    async fn advance(&mut self) {
        let mut chunk = Vec::with_capacity(READ_SIZE);
        let read = self.reader.read_buf(&mut chunk);
        let read = match &mut self.writing {
            Writing::Done(_) => read.await,
            Writing::Busy(write) => tokio::select! {
                biased;
                read = read => read,
                written = write => {
                    match written {
                        Ok(writer) => self.writing = Writing::Done(writer),
                        Err(error) => self.failure = Some(stream_error(&error, "write")),
                    }
                    return;
                }
            },
        };
        let mut events = Vec::new();
        let outcome = match read {
            Ok(0) if self.parser.closes() => self.parser.finish(&mut events),
            Err(error) if error.kind() == ErrorKind::ConnectionReset && self.parser.closes() => {
                self.parser.finish(&mut events)
            }
            Ok(0) => {
                self.failure = Some(socket("other side closed", &self.info));
                Ok(())
            }
            Err(error) => {
                self.failure = Some(stream_error(&error, "read"));
                Ok(())
            }
            Ok(count) => {
                self.info.read += count as u64;
                self.parser.feed(&chunk, &mut events)
            }
        };
        self.events.extend(events);
        if let Err(failure) = outcome {
            self.failure = Some(response(failure, &self.info));
        }
    }

    pub async fn body(mut self) -> Result<(Vec<u8>, Option<Kept>), Broken> {
        let mut received = Vec::new();
        loop {
            match self.next(body_timeout).await {
                Ok(Event::Data(data)) if received.is_empty() => received = data,
                Ok(Event::Data(data)) => received.extend_from_slice(&data),
                Ok(Event::End(reuse)) => return Ok((received, self.kept(reuse))),
                Ok(Event::Head(_)) => {}
                Err(cause) => return Err(Broken { received, cause }),
            }
        }
    }

    pub fn arrived(mut self) -> Option<(Vec<u8>, Option<Kept>)> {
        let Some(Event::End(reuse)) = self.events.pop_back() else { return None };
        let data = self.events.iter().filter_map(|event| match event {
            Event::Data(data) => Some(data.as_slice()),
            Event::Head(_) | Event::End(_) => None,
        });
        Some((data.collect::<Vec<_>>().concat(), self.kept(reuse)))
    }

    fn kept(self, reuse: Reuse) -> Option<Kept> {
        let Writing::Done(writer) = self.writing else { return None };
        let lifetime = match reuse {
            _ if self.is_last => return None,
            Reuse::No => return None,
            Reuse::Default => DEFAULT_LIFETIME,
            Reuse::ForMillis(millis) => Duration::from_millis(millis),
        };
        Some(Kept { connection: Connection { reader: self.reader, writer, info: self.info }, lifetime })
    }
}

pub const DEFAULT_LIFETIME: Duration = Duration::from_secs(4);

pub struct Kept {
    pub connection: Connection,
    pub lifetime: Duration,
}
