use component::Error;
use tokio_postgres::error::{DbError, ErrorPosition, Severity};

pub const CONNECTION_CLOSED: &str = "CONNECTION_CLOSED";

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
        Some(server) if !matches!(server.parsed_severity(), Some(Severity::Fatal | Severity::Panic)) => {
            from_server(server)
        }
        Some(_) => address.closed(CONNECTION_CLOSED),
        None if error.is_closed() || io_error(error).is_some() => address.closed(CONNECTION_CLOSED),
        None => refused_parameter(error).unwrap_or_else(|| Error::plain(describe(error))),
    }
}

pub fn from_connect(error: &tokio_postgres::Error, address: &Address) -> Error {
    if let Some(server) = error.as_db_error() {
        return from_server(server);
    }
    match io_error(error) {
        Some(cause) => address.unreachable(cause),
        None if error.is_closed() => address.closed(CONNECTION_CLOSED),
        None => Error::plain(describe(error)),
    }
}

pub struct Address {
    pub host: String,
    pub port: u16,
}

impl Address {
    pub fn closed(&self, code: &str) -> Error {
        Error::plain(format!("write {code} {}:{}", self.host, self.port)).with_code(code)
    }

    fn unreachable(&self, cause: &std::io::Error) -> Error {
        use std::io::ErrorKind;

        let code = match cause.kind() {
            ErrorKind::TimedOut => return self.closed("CONNECT_TIMEOUT"),
            ErrorKind::ConnectionRefused => "ECONNREFUSED",
            ErrorKind::ConnectionReset => "ECONNRESET",
            ErrorKind::HostUnreachable => "EHOSTUNREACH",
            ErrorKind::NetworkUnreachable => "ENETUNREACH",
            _ if cause.raw_os_error().is_none() => {
                return Error::plain(format!("getaddrinfo ENOTFOUND {}", self.host)).with_code("ENOTFOUND");
            }
            _ => return Error::plain(cause.to_string()),
        };
        Error::plain(format!("connect {code} {}:{}", self.host, self.port)).with_code(code)
    }
}

fn refused_parameter(error: &tokio_postgres::Error) -> Option<Error> {
    std::error::Error::source(error)?.downcast_ref().cloned()
}

fn io_error(error: &tokio_postgres::Error) -> Option<&std::io::Error> {
    std::error::Error::source(error)?.downcast_ref()
}

fn describe(error: &tokio_postgres::Error) -> String {
    match std::error::Error::source(error) {
        Some(cause) => format!("{error}: {cause}"),
        None => error.to_string(),
    }
}
