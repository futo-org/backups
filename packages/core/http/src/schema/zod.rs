use std::sync::LazyLock;

use component::Maybe;
pub use component_macros::Zod;
use js_compat::JsDate;

use super::{Schema, array, boolean, iso_datetime_to_date, number, string};

/// The schema a type has when nothing else is asked for. `#[derive(Zod)]` writes it for models:
/// `#[zod(expression)]` replaces the schema of a field and `#[zod(.chain())]` adds to it.
pub trait Zod: Sized {
    fn schema() -> Schema;
}

impl Zod for String {
    fn schema() -> Schema {
        string()
    }
}

impl Zod for f64 {
    fn schema() -> Schema {
        number()
    }
}

impl Zod for bool {
    fn schema() -> Schema {
        boolean()
    }
}

impl Zod for JsDate {
    fn schema() -> Schema {
        static SCHEMA: LazyLock<Schema> = LazyLock::new(iso_datetime_to_date);
        SCHEMA.clone()
    }
}

impl<T: Zod> Zod for Option<T> {
    fn schema() -> Schema {
        T::schema().nullable()
    }
}

impl<T: Zod> Zod for Maybe<T> {
    fn schema() -> Schema {
        T::schema().nullable().optional()
    }
}

impl<T: Zod> Zod for Vec<T> {
    fn schema() -> Schema {
        array(T::schema())
    }
}
