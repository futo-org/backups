#[derive(Clone, Copy, Debug, Default)]
pub struct Origin(#[cfg(feature = "bridge")] Option<u32>);

impl PartialEq for Origin {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

#[cfg(feature = "bridge")]
impl Origin {
    pub fn new(reference: u32) -> Self {
        Self(Some(reference))
    }

    pub fn reference(self) -> Option<u32> {
        self.0
    }
}
