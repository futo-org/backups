// napi-derive registers no exports under cfg(test), which would leave the whole crate dead code.
#![cfg(not(test))]

mod codec;
mod database;
mod exports;
mod host;
#[cfg(feature = "probe")]
mod probe;
mod processes;
mod registry;
mod seams;
mod server;
mod world;
