use std::fmt;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};

use futures::future::Shared;
use futures::{FutureExt, Stream};

#[cfg(feature = "bridge")]
use crate::bridge::Link;
use crate::{Ctx, Error, Result};

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

type AsyncBody<A, R> = dyn Fn(A) -> BoxFuture<'static, Result<R>> + Send + Sync;
type SyncBody<A, R> = dyn Fn(A) -> Result<R> + Send + Sync;

macro_rules! callback {
    ($name:ident, $body:ident) => {
        pub struct $name<A, R> {
            body: Arc<$body<A, R>>,
            #[cfg(feature = "bridge")]
            link: Link,
        }

        impl<A, R> $name<A, R> {
            fn from_body(body: Arc<$body<A, R>>) -> Self {
                Self {
                    body,
                    #[cfg(feature = "bridge")]
                    link: Link::default(),
                }
            }

            #[cfg(feature = "bridge")]
            pub fn link(&self) -> &Link {
                &self.link
            }

            #[cfg(feature = "bridge")]
            pub fn linked(self, link: Link) -> Self {
                Self { link, ..self }
            }
        }

        impl<A, R> Clone for $name<A, R> {
            fn clone(&self) -> Self {
                Self {
                    body: self.body.clone(),
                    #[cfg(feature = "bridge")]
                    link: self.link.clone(),
                }
            }
        }

        impl<A, R> fmt::Debug for $name<A, R> {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(stringify!($name))
            }
        }
    };
}

callback!(Callback, AsyncBody);
callback!(SyncCallback, SyncBody);

impl<A, R> Callback<A, R> {
    pub fn new<F>(body: impl Fn(A) -> F + Send + Sync + 'static) -> Self
    where
        F: Future<Output = Result<R>> + Send + 'static,
    {
        Self::from_body(Arc::new(move |arguments| Box::pin(body(arguments))))
    }

    pub fn call(&self, arguments: A) -> BoxFuture<'static, Result<R>> {
        (self.body)(arguments)
    }
}

impl<R> Callback<(), R> {
    /// A callback without arguments that runs on its own clone of the component.
    pub fn on<C, F>(component: &C, run: impl Fn(C) -> F + Send + Sync + 'static) -> Self
    where
        C: Clone + Send + Sync + 'static,
        F: Future<Output = Result<R>> + Send + 'static,
    {
        let component = component.clone();
        Self::new(move |()| run(component.clone()))
    }
}

impl<A, R> SyncCallback<A, R> {
    pub fn new(body: impl Fn(A) -> Result<R> + Send + Sync + 'static) -> Self {
        Self::from_body(Arc::new(body))
    }

    pub fn call(&self, arguments: A) -> Result<R> {
        (self.body)(arguments)
    }
}

/// Work that goes on whether or not anything awaits it.
#[derive(Clone)]
pub struct Promise<T: Clone>(Shared<BoxFuture<'static, Result<T>>>);

impl<T: Clone + Send + Sync + 'static> Promise<T> {
    pub fn new(work: impl Future<Output = Result<T>> + Send + 'static) -> Self {
        Self((Box::pin(work) as BoxFuture<'static, _>).shared())
    }

    pub fn spawn(ctx: &Ctx, work: impl Future<Output = Result<T>> + Send + 'static) -> Self {
        let promise = Self::new(work);
        ctx.spawn(promise.clone().map(drop));
        promise
    }
}

impl<T: Clone> Future for Promise<T> {
    type Output = Result<T>;

    fn poll(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Self::Output> {
        self.0.poll_unpin(context)
    }
}

impl<T: Clone> fmt::Debug for Promise<T> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Promise")
    }
}

type BoxStream<T> = Pin<Box<dyn Stream<Item = Result<T>> + Send>>;

pub struct AsyncIter<T> {
    stream: Arc<Mutex<Option<BoxStream<T>>>>,
    #[cfg(feature = "bridge")]
    link: Link,
}

impl<T> AsyncIter<T> {
    pub fn new(stream: impl Stream<Item = Result<T>> + Send + 'static) -> Self {
        Self {
            stream: Arc::new(Mutex::new(Some(Box::pin(stream)))),
            #[cfg(feature = "bridge")]
            link: Link::default(),
        }
    }

    pub async fn next(&mut self) -> Option<Result<T>> {
        futures::StreamExt::next(self).await
    }

    pub fn close(&self) {
        let stream = self.stream.lock().unwrap_or_else(PoisonError::into_inner).take();
        drop(stream);
    }

    #[cfg(feature = "bridge")]
    pub fn link(&self) -> &Link {
        &self.link
    }

    #[cfg(feature = "bridge")]
    pub fn linked(self, link: Link) -> Self {
        Self { link, ..self }
    }
}

impl<T: Send + 'static> AsyncIter<T> {
    pub fn generate<F>(body: impl FnOnce(Yielder<T>) -> F) -> Self
    where
        F: Future<Output = Result<()>> + Send + 'static,
    {
        let slot = Slot::default();
        Self::new(Generator { body: Some(Box::pin(body(Yielder(slot.clone())))), slot })
    }
}

impl<T> Clone for AsyncIter<T> {
    fn clone(&self) -> Self {
        Self {
            stream: self.stream.clone(),
            #[cfg(feature = "bridge")]
            link: self.link.clone(),
        }
    }
}

impl<T> fmt::Debug for AsyncIter<T> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("AsyncIter")
    }
}

impl<T> Stream for AsyncIter<T> {
    type Item = Result<T>;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let mut stream = self.stream.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(active) = stream.as_mut() else {
            return Poll::Ready(None);
        };
        let item = active.as_mut().poll_next(context);
        if matches!(item, Poll::Ready(None | Some(Err(_)))) {
            *stream = None;
        }
        item
    }
}

type Slot<T> = Arc<Mutex<Option<T>>>;

pub struct Yielder<T>(Slot<T>);

impl<T> Yielder<T> {
    pub async fn emit(&self, value: T) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(value);
        let mut resumed = false;
        std::future::poll_fn(|_| if std::mem::replace(&mut resumed, true) { Poll::Ready(()) } else { Poll::Pending })
            .await;
    }
}

struct Generator<T> {
    body: Option<BoxFuture<'static, Result<()>>>,
    slot: Slot<T>,
}

impl<T> Stream for Generator<T> {
    type Item = Result<T>;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let generator = self.get_mut();
        let Some(body) = generator.body.as_mut() else {
            return Poll::Ready(None);
        };
        let progress = body.as_mut().poll(context);
        if let Some(value) = generator.slot.lock().unwrap_or_else(PoisonError::into_inner).take() {
            return Poll::Ready(Some(Ok(value)));
        }
        progress.map(|outcome: Result<(), Error>| {
            generator.body = None;
            outcome.err().map(Err)
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use super::*;

    #[tokio::test]
    async fn generators_run_only_as_far_as_they_are_read() {
        let steps = Arc::new(AtomicU32::new(0));
        let counter = steps.clone();
        let mut numbers = AsyncIter::generate(|yielder| async move {
            for number in 0..3 {
                counter.fetch_add(1, Ordering::Relaxed);
                yielder.emit(number).await;
            }
            Err(Error::plain("exhausted"))
        });
        assert_eq!(steps.load(Ordering::Relaxed), 0);
        assert_eq!(numbers.next().await.unwrap().unwrap(), 0);
        assert_eq!(steps.load(Ordering::Relaxed), 1);
        assert_eq!(numbers.next().await.unwrap().unwrap(), 1);
        assert_eq!(numbers.next().await.unwrap().unwrap(), 2);
        assert_eq!(numbers.next().await.unwrap().unwrap_err().message(), "exhausted");
        assert!(numbers.next().await.is_none());
    }
}
