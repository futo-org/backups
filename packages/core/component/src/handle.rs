use std::ops::Deref;
use std::sync::Arc;

#[cfg(feature = "bridge")]
use crate::bridge::Link;

pub struct Handle<T> {
    #[cfg(not(feature = "bridge"))]
    state: Arc<T>,
    #[cfg(feature = "bridge")]
    state: Option<Arc<T>>,
    #[cfg(feature = "bridge")]
    link: Link,
}

impl<T> Clone for Handle<T> {
    fn clone(&self) -> Self {
        Self {
            state: self.state.clone(),
            #[cfg(feature = "bridge")]
            link: self.link.clone(),
        }
    }
}

#[cfg(not(feature = "bridge"))]
impl<T> Handle<T> {
    pub fn new(state: T) -> Self {
        Self { state: Arc::new(state) }
    }
}

#[cfg(not(feature = "bridge"))]
impl<T> Deref for Handle<T> {
    type Target = T;

    fn deref(&self) -> &T {
        &self.state
    }
}

#[cfg(feature = "bridge")]
impl<T> Handle<T> {
    pub fn new(state: T) -> Self {
        Self { state: Some(Arc::new(state)), link: Link::default() }
    }

    pub fn linked(link: Link) -> Self {
        Self { state: None, link }
    }

    pub fn link(&self) -> &Link {
        &self.link
    }

    pub fn is_native(&self) -> bool {
        self.state.is_some()
    }
}

#[cfg(feature = "bridge")]
impl<T> Deref for Handle<T> {
    type Target = T;

    fn deref(&self) -> &T {
        self.state.as_deref().expect("the state of a component supplied by JavaScript is not reachable from Rust")
    }
}
