use component::model::column;
use component::{FromJs, Result};
use db::{Row, Rows};
use js_compat::JsValue;

use crate::utils::js;

pub trait RowsExt: Sized {
    fn replace(self, name: &str, change: impl Fn(&JsValue) -> Result<JsValue>) -> Result<Self>;

    /// `Number(value)` for `bigint` and `numeric` columns, which the driver returns as text.
    fn numbers(self, names: &[&str]) -> Self;

    fn values<T: FromJs>(self, name: &'static str) -> Result<Vec<T>>;

    fn number(self, name: &str) -> Result<f64>;

    fn count(self) -> Result<f64> {
        self.number("count")
    }
}

pub fn number_in(row: &Row, name: &str) -> f64 {
    js::to_number(row.get(name).unwrap_or(&JsValue::Undefined))
}

fn cells<'a>(rows: &'a mut Rows, names: &'a [&str]) -> impl Iterator<Item = &'a mut JsValue> {
    rows.rows.iter_mut().flat_map(move |row| {
        let cells = row.columns.iter().zip(&mut row.values);
        cells.filter(move |(column, _)| names.contains(&column.as_str())).map(|(_, value)| value)
    })
}

impl RowsExt for Rows {
    fn replace(mut self, name: &str, change: impl Fn(&JsValue) -> Result<JsValue>) -> Result<Self> {
        for value in cells(&mut self, &[name]) {
            *value = change(value)?;
        }
        Ok(self)
    }

    fn numbers(mut self, names: &[&str]) -> Self {
        for value in cells(&mut self, names) {
            *value = js::to_number(value).into();
        }
        self
    }

    fn values<T: FromJs>(self, name: &'static str) -> Result<Vec<T>> {
        self.rows.into_iter().map(|mut row| column(row.take(name), name, "Rows")).collect()
    }

    fn number(self, name: &str) -> Result<f64> {
        self.first_or_throw().map(|row| number_in(&row, name))
    }
}
