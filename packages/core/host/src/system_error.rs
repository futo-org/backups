use std::io::{self, ErrorKind};
use std::net::SocketAddr;

use component::Error;

/// Names and the numbers libuv uses on Windows. On Unix the number is the negated `errno`.
const NAMES: [(ErrorKind, &str, i32); 14] = [
    (ErrorKind::ConnectionRefused, "ECONNREFUSED", -4078),
    (ErrorKind::ConnectionReset, "ECONNRESET", -4077),
    (ErrorKind::ConnectionAborted, "ECONNABORTED", -4079),
    (ErrorKind::HostUnreachable, "EHOSTUNREACH", -4073),
    (ErrorKind::NetworkUnreachable, "ENETUNREACH", -4062),
    (ErrorKind::NetworkDown, "ENETDOWN", -4063),
    (ErrorKind::NotConnected, "ENOTCONN", -4053),
    (ErrorKind::AddrInUse, "EADDRINUSE", -4091),
    (ErrorKind::AddrNotAvailable, "EADDRNOTAVAIL", -4090),
    (ErrorKind::BrokenPipe, "EPIPE", -4047),
    (ErrorKind::PermissionDenied, "EACCES", -4092),
    (ErrorKind::InvalidInput, "EINVAL", -4071),
    (ErrorKind::TimedOut, "ETIMEDOUT", -4039),
    (ErrorKind::NotFound, "ENOENT", -4058),
];

#[cfg(unix)]
const UNNAMED: [(i32, &str); 7] = [
    (libc::EPERM, "EPERM"),
    (libc::EHOSTDOWN, "EHOSTDOWN"),
    (libc::EAFNOSUPPORT, "EAFNOSUPPORT"),
    (libc::EMFILE, "EMFILE"),
    (libc::ENOTDIR, "ENOTDIR"),
    (libc::E2BIG, "E2BIG"),
    (libc::EAGAIN, "EAGAIN"),
];

pub struct Code {
    pub name: &'static str,
    pub number: i32,
}

#[cfg(unix)]
pub fn code(error: &io::Error) -> Code {
    let raw = error.raw_os_error();
    let named = raw.and_then(|raw| UNNAMED.iter().find(|(number, _)| *number == raw)).map(|(_, name)| *name);
    let known = NAMES.iter().find(|(kind, ..)| *kind == error.kind());
    Code { name: named.or(known.map(|(_, name, _)| *name)).unwrap_or("UNKNOWN"), number: raw.map_or(-4094, |raw| -raw) }
}

#[cfg(not(unix))]
pub fn code(error: &io::Error) -> Code {
    let known = NAMES.iter().find(|(kind, ..)| *kind == error.kind());
    known.map_or(Code { name: "UNKNOWN", number: -4094 }, |(_, name, number)| Code { name, number: *number })
}

pub fn system_error(message: String, code: &Code, syscall: &str) -> Error {
    Error::plain(message)
        .with_code(code.name)
        .with_field("errno", code.number)
        .with_field("code", code.name)
        .with_field("syscall", syscall)
}

pub fn connect_error(error: &io::Error, address: SocketAddr, local: Option<SocketAddr>) -> Error {
    let code = code(error);
    let (ip, port) = (address.ip().to_string(), address.port());
    let peer = if port == 0 { ip.clone() } else { format!("{ip}:{port}") };
    let local = local.map(|local| format!(" - Local ({}:{})", local.ip(), local.port())).unwrap_or_default();
    let error =
        system_error(format!("connect {} {peer}{local}", code.name), &code, "connect").with_field("address", ip);
    if port == 0 { error } else { error.with_field("port", port) }
}

pub fn stream_error(error: &io::Error, syscall: &str) -> Error {
    let code = code(error);
    system_error(format!("{syscall} {}", code.name), &code, syscall)
}
