//! An HTTP server that answers like Nest on Express: same routing, body parsing, headers and error bodies.

mod accept;
mod app;
mod body;
mod connection;
mod content_type;
mod cookie;
mod events;
mod file;
mod head;
mod reply;
mod request;
mod route;
mod router;
mod swagger;
mod text;
mod uuid;

use std::io;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

pub use app::App;
pub use body::FOREIGN_HTTP_ERROR;
pub use cookie::{CookieOptions, SameSite, find_cookie};
pub use events::{EventStream, ServerEvent};
pub use file::FileDownload;
pub use head::ResponseHead;
pub use reply::{Reply, error_response};
pub use request::Request;
pub use route::{Failure, Next, Pipeline, Route, Stage, Unguarded};
pub use router::PathPattern;
use socket2::{Domain, Protocol, Socket, Type};
pub use text::joined as joined_header;
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
pub use uuid::parse_uuid;

const BACKLOG: i32 = 511;
const ACCEPT_RETRY: Duration = Duration::from_millis(100);

/// A listening server. Dropping it leaves it running.
pub struct Server {
    address: SocketAddr,
    stopping: CancellationToken,
    connections: TaskTracker,
    acceptor: JoinHandle<()>,
}

impl Server {
    pub fn local_addr(&self) -> SocketAddr {
        self.address
    }

    /// Stops accepting, closes idle connections and waits for the others to finish.
    pub async fn stop(self) {
        self.stopping.cancel();
        drop(self.acceptor.await);
        self.connections.close();
        self.connections.wait().await;
    }
}

fn listener(address: SocketAddr) -> io::Result<TcpListener> {
    let socket = Socket::new(Domain::for_address(address), Type::STREAM, Some(Protocol::TCP))?;
    if address.is_ipv6() {
        socket.set_only_v6(false)?;
    }
    socket.set_reuse_address(true)?;
    socket.set_nonblocking(true)?;
    socket.bind(&address.into())?;
    socket.listen(BACKLOG)?;
    TcpListener::from_std(socket.into())
}

/// Listens on every address, over IPv4 alone when the host has no IPv6.
fn listen_everywhere(port: u16) -> io::Result<TcpListener> {
    match listener((Ipv6Addr::UNSPECIFIED, port).into()) {
        Err(error) if error.kind() != io::ErrorKind::AddrInUse && error.kind() != io::ErrorKind::PermissionDenied => {
            listener((Ipv4Addr::UNSPECIFIED, port).into())
        }
        listener => listener,
    }
}

impl<T: Send + Sync + 'static> App<T> {
    /// Port 0 picks a free one.
    pub fn listen(self, port: u16) -> io::Result<Server> {
        self.serve(listen_everywhere(port)?)
    }

    pub fn serve(self, listener: TcpListener) -> io::Result<Server> {
        let address = listener.local_addr()?;
        let (stopping, connections) = (CancellationToken::new(), TaskTracker::new());
        let accepting = accept(Arc::new(self), listener, stopping.clone(), connections.clone());
        let acceptor = tokio::spawn(accepting);
        Ok(Server { address, stopping, connections, acceptor })
    }
}

async fn accept<T: Send + Sync + 'static>(
    app: Arc<App<T>>,
    listener: TcpListener,
    stopping: CancellationToken,
    connections: TaskTracker,
) {
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            () = stopping.cancelled() => return,
        };
        match accepted {
            Ok((stream, peer)) => {
                drop(stream.set_nodelay(true));
                connections.spawn(connection::run(app.clone(), stream, peer, stopping.clone()));
            }
            Err(_) => tokio::time::sleep(ACCEPT_RETRY).await,
        }
    }
}
