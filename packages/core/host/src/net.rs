use std::io;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use component::{Error, Result};
use dns_lookup::{AddrInfoHints, LookupError, LookupErrorKind, SockType, getaddrinfo};
use socket2::{Domain, Protocol, SockRef, Socket, TcpKeepalive, Type};
use tokio::net::TcpStream;
use tokio::time::timeout;

use crate::system_error::{Code, connect_error, system_error};

const ATTEMPT_TIMEOUT: Duration = Duration::from_millis(500);
const KEEP_ALIVE: Duration = Duration::from_secs(60);

/// Connects as `net.connect` does: every address of the name in turn, alternating between the families.
pub async fn connect(host: &str, port: u16) -> Result<TcpStream> {
    connect_recording(host, port, &mut Vec::new()).await
}

pub(crate) async fn connect_recording(host: &str, port: u16, attempted: &mut Vec<String>) -> Result<TcpStream> {
    let addresses = alternating(resolve(host).await?);
    if let [only] = addresses[..] {
        return attempt(SocketAddr::new(only, port)).await;
    }
    let mut errors = Vec::with_capacity(addresses.len());
    for (index, ip) in addresses.iter().enumerate() {
        let address = SocketAddr::new(*ip, port);
        attempted.push(format!("{ip}:{port}"));
        let outcome = if index + 1 == addresses.len() {
            attempt(address).await
        } else {
            timeout(ATTEMPT_TIMEOUT, attempt(address)).await.unwrap_or_else(|_| Err(timed_out(address)))
        };
        match outcome {
            Ok(stream) => return Ok(stream),
            Err(error) => errors.push(error),
        }
    }
    Err(Error::aggregate(errors))
}

fn timed_out(address: SocketAddr) -> Error {
    connect_error(&timed_out_io(), address, None)
}

#[cfg(unix)]
fn timed_out_io() -> io::Error {
    io::Error::from_raw_os_error(libc::ETIMEDOUT)
}

#[cfg(not(unix))]
fn timed_out_io() -> io::Error {
    io::ErrorKind::TimedOut.into()
}

async fn resolve(host: &str) -> Result<Vec<IpAddr>> {
    if let Ok(ip) = host.parse() {
        return Ok(vec![ip]);
    }
    let name = host.to_owned();
    let addresses = tokio::task::spawn_blocking(move || look_up(&name)).await;
    addresses.map_err(|error| Error::plain(error.to_string()))?.map_err(|error| lookup_error(&error, host))
}

fn look_up(name: &str) -> Result<Vec<IpAddr>, LookupError> {
    let hints =
        AddrInfoHints { socktype: SockType::Stream.into(), flags: ADDRESS_CONFIGURED, ..AddrInfoHints::default() };
    let answers = getaddrinfo(Some(name), None, Some(hints))?;
    Ok(answers.filter_map(|answer| Some(answer.ok()?.sockaddr.ip())).collect())
}

#[cfg(unix)]
const ADDRESS_CONFIGURED: i32 = libc::AI_ADDRCONFIG;
#[cfg(not(unix))]
const ADDRESS_CONFIGURED: i32 = 0;

fn lookup_error(error: &LookupError, host: &str) -> Error {
    let (name, number) = match error.kind() {
        LookupErrorKind::NoName => ("ENOTFOUND", -3008),
        LookupErrorKind::NoData => ("ENOTFOUND", -3007),
        LookupErrorKind::Again => ("EAI_AGAIN", -3001),
        LookupErrorKind::Badflags => ("EAI_BADFLAGS", -3002),
        LookupErrorKind::Fail => ("EAI_FAIL", -3004),
        LookupErrorKind::Family => ("EAI_FAMILY", -3005),
        LookupErrorKind::Memory => ("EAI_MEMORY", -3006),
        LookupErrorKind::Service => ("EAI_SERVICE", -3010),
        LookupErrorKind::Socktype => ("EAI_SOCKTYPE", -3011),
        _ => ("ENOTFOUND", -3008),
    };
    system_error(format!("getaddrinfo {name} {host}"), &Code { name, number }, "getaddrinfo")
        .with_field("hostname", host)
}

fn alternating(addresses: Vec<IpAddr>) -> Vec<IpAddr> {
    let first_is_v4 = addresses.first().is_some_and(IpAddr::is_ipv4);
    let mut unique = Vec::with_capacity(addresses.len());
    for address in addresses {
        if !unique.contains(&address) {
            unique.push(address);
        }
    }
    let (preferred, other): (Vec<_>, Vec<_>) = unique.into_iter().partition(|address| address.is_ipv4() == first_is_v4);
    let mut other = other.into_iter();
    let mut ordered = Vec::with_capacity(preferred.len() + other.len());
    for address in preferred {
        ordered.push(address);
        ordered.extend(other.next());
    }
    ordered.extend(other);
    ordered
}

async fn attempt(address: SocketAddr) -> Result<TcpStream> {
    let failed = |error: &io::Error| connect_error(error, address, None);
    let socket =
        Socket::new(Domain::for_address(address), Type::STREAM, Some(Protocol::TCP)).map_err(|e| failed(&e))?;
    socket.set_nonblocking(true).map_err(|error| failed(&error))?;
    if let Err(error) = socket.connect(&address.into()).or_else(pending) {
        let local = socket.local_addr().ok().and_then(|local| local.as_socket());
        return Err(connect_error(&error, address, local.filter(|_| !is_delayed(&error))));
    }
    let stream = TcpStream::from_std(socket.into()).map_err(|error| failed(&error))?;
    stream.writable().await.map_err(|error| failed(&error))?;
    if let Some(error) = stream.take_error().unwrap_or_else(Some) {
        return Err(failed(&error));
    }
    let _ = stream.set_nodelay(true);
    let _ = SockRef::from(&stream).set_tcp_keepalive(&TcpKeepalive::new().with_time(KEEP_ALIVE));
    Ok(stream)
}

/// libuv reports a refusal like an asynchronous failure even when the system answered at once.
fn is_delayed(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::ConnectionRefused
}

fn pending(error: io::Error) -> io::Result<()> {
    #[cfg(unix)]
    let is_pending = error.raw_os_error() == Some(libc::EINPROGRESS);
    #[cfg(not(unix))]
    let is_pending = error.kind() == io::ErrorKind::WouldBlock;
    if is_pending { Ok(()) } else { Err(error) }
}
