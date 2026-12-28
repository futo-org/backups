/// Keeps `IN (...)` lists well under PostgreSQL's 65,535 bind-parameter limit for audiences of any size.
pub const CHUNK_SIZE: usize = 5000;

pub fn chunked<T>(items: &[T], size: Option<usize>) -> std::slice::Chunks<'_, T> {
    items.chunks(size.unwrap_or(CHUNK_SIZE))
}
