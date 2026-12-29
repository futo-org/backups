mod js;
pub mod openapi;
pub mod schema;
#[allow(clippy::disallowed_methods, reason = "the server owns its sockets and their timers, as node:http does")]
pub mod server;
