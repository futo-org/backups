const RED_ZONE: usize = 128 * 1024;
const SEGMENT: usize = 2 * 1024 * 1024;

/// Runs one level of a recursion over a value, on a new stack segment when the current one is almost used up.
/// `JSON.parse` has no depth limit, so a recursion over its result needs this at every level.
pub fn deeper<T>(level: impl FnOnce() -> T) -> T {
    stacker::maybe_grow(RED_ZONE, SEGMENT, level)
}
