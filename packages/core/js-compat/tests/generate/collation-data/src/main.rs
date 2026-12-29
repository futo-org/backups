use std::fs::File;

use icu_provider_export::blob_exporter::BlobExporter;
use icu_provider_export::prelude::*;
use icu_provider_source::{CollationRootHan, SourceDataProvider};

fn main() {
    let icu = std::env::args().nth(1).expect("the ICU version of Node, process.versions.icu");
    let out = std::env::args().nth(2).expect("output file");
    let source = SourceDataProvider::new_custom()
        .with_icuexport_for_tag(&format!("release-{icu}"))
        .with_collation_root_han(CollationRootHan::Unihan);
    let markers = icu_collator::provider::MARKERS.iter().copied().chain([
        icu_normalizer::provider::NormalizerNfdDataV1::INFO,
        icu_normalizer::provider::NormalizerNfdTablesV1::INFO,
    ]);
    ExportDriver::new(
        [DataLocaleFamily::single(Default::default())],
        DeduplicationStrategy::None.into(),
        LocaleFallbacker::new_without_data(),
    )
    .with_markers(markers)
    .export(&source, BlobExporter::new_with_sink(Box::new(File::create(out).expect("output file"))))
    .expect("export");
}
