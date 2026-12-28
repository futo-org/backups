use std::fmt;
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};

use tokio_util::sync::CancellationToken;

use crate::{Error, Result};

#[derive(Clone, Default)]
pub struct AbortSignal(Arc<State>);

#[derive(Default)]
struct State {
    token: CancellationToken,
    reason: OnceLock<Error>,
    dependents: Mutex<Vec<Weak<State>>>,
    #[cfg(feature = "bridge")]
    origin: OnceLock<u32>,
}

impl AbortSignal {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn any<'a>(sources: impl IntoIterator<Item = &'a AbortSignal>) -> Self {
        let composite = Self::new();
        for source in sources {
            source.add_dependent(&composite);
            if let Some(reason) = source.reason() {
                composite.abort(reason);
                break;
            }
        }
        composite
    }

    fn add_dependent(&self, dependent: &AbortSignal) {
        let mut dependents = self.0.dependents.lock().unwrap_or_else(PoisonError::into_inner);
        dependents.retain(|known| known.strong_count() > 0);
        dependents.push(Arc::downgrade(&dependent.0));
    }

    pub fn abort(&self, reason: Error) {
        if self.0.reason.set(reason.clone()).is_err() {
            return;
        }
        self.0.token.cancel();
        #[cfg(feature = "bridge")]
        if let Some(origin) = self.0.origin.get() {
            crate::bridge::notify_abort(*origin, &reason);
        }
        let dependents = std::mem::take(&mut *self.0.dependents.lock().unwrap_or_else(PoisonError::into_inner));
        for dependent in dependents.iter().filter_map(Weak::upgrade) {
            AbortSignal(dependent).abort(reason.clone());
        }
    }

    pub fn aborted(&self) -> bool {
        self.0.token.is_cancelled()
    }

    pub fn reason(&self) -> Option<Error> {
        self.0.reason.get().cloned()
    }

    pub fn throw_if_aborted(&self) -> Result<()> {
        self.reason().map_or(Ok(()), Err)
    }

    pub async fn cancelled(&self) {
        self.0.token.cancelled().await;
    }

    pub async fn race<T>(&self, work: impl Future<Output = Result<T>>) -> Result<T> {
        tokio::select! {
            biased;
            () = self.cancelled() => Err(self.reason().unwrap_or_else(Error::aborted)),
            outcome = work => outcome,
        }
    }

    #[cfg(feature = "bridge")]
    pub fn origin(&self) -> Option<u32> {
        self.0.origin.get().copied()
    }

    #[cfg(feature = "bridge")]
    pub fn set_origin(&self, origin: u32) {
        let _ = self.0.origin.set(origin);
    }
}

impl fmt::Debug for AbortSignal {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("AbortSignal").field("aborted", &self.aborted()).finish()
    }
}

#[cfg(test)]
mod tests {
    use super::AbortSignal;
    use crate::Error;

    #[test]
    fn composites_do_not_miss_an_abort_on_another_thread() {
        for _ in 0..5000 {
            let source = AbortSignal::new();
            let composite = std::thread::scope(|scope| {
                scope.spawn(|| source.abort(Error::plain("stop")));
                AbortSignal::any([&source])
            });
            assert!(composite.aborted());
        }
    }

    #[test]
    fn composite_signals_abort_with_the_first_reason() {
        let (first, second) = (AbortSignal::new(), AbortSignal::new());
        let composite = AbortSignal::any([&first, &second]);
        assert!(!composite.aborted());
        second.abort(Error::plain("second"));
        first.abort(Error::plain("first"));
        assert_eq!(composite.reason().unwrap().message(), "second");
        assert_eq!(AbortSignal::any([&first, &second]).reason().unwrap().message(), "first");
    }
}
