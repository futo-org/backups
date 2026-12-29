use std::cmp::Ordering;
use std::sync::LazyLock;

use icu_collator::Collator;
use icu_collator::options::CollatorOptions;
use icu_provider_blob::BlobDataProvider;

/// The root collation of Node's ICU, which orders Han characters by radical and stroke. The data compiled into
/// `icu_collator` orders them by code point. `tests/generate/collation-data` writes this file.
static DATA: &[u8] = include_bytes!("collation.postcard");

static ROOT: LazyLock<Collator> = LazyLock::new(|| {
    BlobDataProvider::try_new_from_static_blob(DATA)
        .and_then(|data| Collator::try_new_with_buffer_provider(&data, Default::default(), CollatorOptions::default()))
        .expect("the embedded collation data is valid")
});

pub fn locale_compare(left: &str, right: &str) -> Ordering {
    ROOT.as_borrowed().compare(left, right)
}
