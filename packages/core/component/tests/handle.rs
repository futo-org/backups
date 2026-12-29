use std::sync::atomic::{AtomicU32, Ordering};

use component::{Result, component};

#[component]
pub struct Counter {
    count: AtomicU32,
}

#[component]
impl Counter {
    pub fn new(start: u32) -> Self {
        Self { count: AtomicU32::new(start) }
    }

    pub fn increment(&self) -> u32 {
        self.count.fetch_add(1, Ordering::Relaxed) + 1
    }

    pub async fn increment_twice(&self) -> Result<u32> {
        self.increment();
        Ok(self.increment())
    }
}

#[tokio::test]
async fn clones_share_their_state() {
    let counter = Counter::new(5);
    let clone = counter.clone();
    assert_eq!(counter.increment_twice().await.unwrap(), 7);
    assert_eq!(clone.increment(), 8);
}

#[cfg(not(feature = "bridge"))]
#[test]
fn production_handles_carry_nothing_for_the_bridge() {
    assert_eq!(size_of::<Counter>(), size_of::<usize>());
    assert_eq!(size_of::<component::Rest>(), 0);
    assert_eq!(size_of::<component::Foreign<u64>>(), size_of::<u64>());
    assert_eq!(size_of::<component::js_compat::Origin>(), 0);
}
