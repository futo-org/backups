use std::io::ErrorKind;

use component::Error;
use host::stream_error;
use js_compat::JsValue;
use tokio_postgres::error::{DbError, ErrorPosition, Severity};

const CONNECTION_CLOSED: &str = "CONNECTION_CLOSED";

pub fn from_server(error: &DbError) -> Error {
    let owned = |value: Option<&str>| value.map(str::to_owned);
    let (position, internal_position, internal_query) = match error.position() {
        Some(ErrorPosition::Original(position)) => (Some(position.to_string()), None, None),
        Some(ErrorPosition::Internal { position, query }) => (None, Some(position.to_string()), Some(query.clone())),
        None => (None, None, None),
    };

    [
        ("severity_local", Some(error.severity().to_owned())),
        ("severity", error.parsed_severity().map(|severity| severity.to_string())),
        ("code", Some(error.code().code().to_owned())),
        ("detail", owned(error.detail())),
        ("hint", owned(error.hint())),
        ("position", position),
        ("internal_position", internal_position),
        ("internal_query", internal_query),
        ("where", owned(error.where_())),
        ("schema_name", owned(error.schema())),
        ("table_name", owned(error.table())),
        ("column_name", owned(error.column())),
        ("data type_name", owned(error.datatype())),
        ("constraint_name", owned(error.constraint())),
        ("file", owned(error.file())),
        ("line", error.line().map(|line| line.to_string())),
        ("routine", owned(error.routine())),
    ]
    .into_iter()
    .filter_map(|(name, value)| Some((name, value?)))
    .fold(Error::new("PostgresError", error.message()).with_code(error.code().code()), |error, (name, value)| {
        error.with_field(name, value)
    })
}

pub fn from_query(error: &tokio_postgres::Error, address: &Address) -> Error {
    match error.as_db_error() {
        Some(server) if !is_fatal(server) => from_server(server),
        Some(_) => address.closed(),
        None if error.is_closed() => address.closed(),
        None => io_error(error)
            .map(|cause| address.interrupted(cause))
            .or_else(|| refused_parameter(error))
            .unwrap_or_else(|| Error::plain(describe(error))),
    }
}

pub fn from_connect(error: &tokio_postgres::Error, address: &Address) -> Error {
    match error.as_db_error() {
        Some(server) => from_server(server),
        None => from_query(error, address),
    }
}

pub fn ends_connection(error: &tokio_postgres::Error) -> bool {
    error.is_closed() || io_error(error).is_some() || error.as_db_error().is_some_and(is_fatal)
}

fn is_fatal(error: &DbError) -> bool {
    matches!(error.parsed_severity(), Some(Severity::Fatal | Severity::Panic))
}

pub struct Address {
    pub host: String,
    pub port: u16,
}

impl Address {
    /// Once the socket is gone postgres.js reads the address from its options, where the host and the port are lists.
    pub fn closed(&self) -> Error {
        let listed = |value: JsValue| vec![value];
        self.failure(CONNECTION_CLOSED, listed(self.host.as_str().into()), listed(self.port.into()))
    }

    pub fn timed_out(&self) -> Error {
        self.failure("CONNECT_TIMEOUT", self.host.as_str(), self.port)
    }

    fn failure(&self, code: &str, address: impl Into<JsValue>, port: impl Into<JsValue>) -> Error {
        Error::plain(format!("write {code} {}:{}", self.host, self.port))
            .with_code(code)
            .with_field("code", code)
            .with_field("errno", code)
            .with_field("address", address)
            .with_field("port", port)
    }

    pub fn interrupted(&self, cause: &std::io::Error) -> Error {
        if cause.raw_os_error().is_none() {
            return self.closed();
        }
        stream_error(cause, if cause.kind() == ErrorKind::BrokenPipe { "write" } else { "read" })
    }
}

fn refused_parameter(error: &tokio_postgres::Error) -> Option<Error> {
    std::error::Error::source(error)?.downcast_ref().cloned()
}

pub fn io_error(error: &tokio_postgres::Error) -> Option<&std::io::Error> {
    std::error::Error::source(error)?.downcast_ref()
}

fn describe(error: &tokio_postgres::Error) -> String {
    match std::error::Error::source(error) {
        Some(cause) => format!("{error}: {cause}"),
        None => error.to_string(),
    }
}
