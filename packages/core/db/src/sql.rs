use std::borrow::Cow;
use std::fmt::Write;

use crate::SqlParam;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Sql {
    text: String,
    params: Vec<SqlParam>,
    filtered: bool,
}

impl Sql {
    pub fn new(text: impl Into<String>) -> Self {
        Self { text: text.into(), ..Self::default() }
    }

    pub fn update(table: &str, assign: impl FnOnce(&mut Columns)) -> Self {
        let mut sql = Self::new("update ");
        sql.reference(table).push(" set ").assign(assign);
        sql
    }

    pub fn insert_into(table: &str, fill: impl FnOnce(&mut Columns)) -> Self {
        let mut row = Columns::default();
        fill(&mut row);
        Self::insert_rows(table, vec![row])
    }

    pub fn insert_rows(table: &str, rows: Vec<Columns>) -> Self {
        let mut names: Vec<Cow<'static, str>> = Vec::new();
        for (name, _) in rows.iter().flat_map(|row| &row.0) {
            if !names.contains(name) {
                names.push(name.clone());
            }
        }

        let mut sql = Self::new("insert into ");
        sql.reference(table).push(" (").separated(&names, |sql, name| sql.ident(name)).push(") values ");
        sql.separated(rows, |sql, mut row| {
            sql.push("(").separated(&names, |sql, name| sql.cell(row.take(name))).push(")")
        });
        sql
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn params(&self) -> &[SqlParam] {
        &self.params
    }

    pub fn push(&mut self, text: &str) -> &mut Self {
        self.text.push_str(text);
        self
    }

    pub fn bind(&mut self, value: impl Into<SqlParam>) -> &mut Self {
        self.params.push(value.into());
        let _ = write!(self.text, "${}", self.params.len());
        self
    }

    pub fn ident(&mut self, name: &str) -> &mut Self {
        self.text.push('"');
        for character in name.chars() {
            if character == '"' {
                self.text.push('"');
            }
            self.text.push(character);
        }
        self.text.push('"');
        self
    }

    /// Quotes each part of a dotted name, as Kysely does for tables and compared columns.
    fn reference(&mut self, name: &str) -> &mut Self {
        for (index, part) in name.split('.').enumerate() {
            if index > 0 {
                self.push(".");
            }
            self.ident(part);
        }
        self
    }

    pub fn bind_list<T: Into<SqlParam>>(&mut self, values: impl IntoIterator<Item = T>) -> &mut Self {
        self.push("(").separated(values, |sql, value| sql.bind(value)).push(")")
    }

    pub fn filter(&mut self) -> &mut Self {
        let keyword = if std::mem::replace(&mut self.filtered, true) { " and " } else { " where " };
        self.push(keyword)
    }

    pub fn filter_eq(&mut self, column: &str, value: impl Into<SqlParam>) -> &mut Self {
        self.filter().reference(column).push(" = ").bind(value)
    }

    pub fn filter_in<T: Into<SqlParam>>(&mut self, column: &str, values: impl IntoIterator<Item = T>) -> &mut Self {
        self.filter().reference(column).push(" in ").bind_list(values)
    }

    pub fn assign(&mut self, assign: impl FnOnce(&mut Columns)) -> &mut Self {
        let mut columns = Columns::default();
        assign(&mut columns);
        self.separated(columns.0, |sql, (name, cell)| sql.ident(&name).push(" = ").cell(Some(cell)))
    }

    pub fn limit(&mut self, limit: impl Into<SqlParam>) -> &mut Self {
        self.push(" limit ").bind(limit)
    }

    pub fn offset(&mut self, offset: impl Into<SqlParam>) -> &mut Self {
        self.push(" offset ").bind(offset)
    }

    fn separated<T>(
        &mut self,
        items: impl IntoIterator<Item = T>,
        mut write: impl FnMut(&mut Self, T) -> &mut Self,
    ) -> &mut Self {
        for (index, item) in items.into_iter().enumerate() {
            if index > 0 {
                self.push(", ");
            }
            write(self, item);
        }
        self
    }

    fn cell(&mut self, cell: Option<Cell>) -> &mut Self {
        match cell {
            Some(Cell::Bound(value)) => self.bind(value),
            Some(Cell::Expression(text)) => self.push(&text),
            None => self.push("default"),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Cell {
    Bound(SqlParam),
    Expression(Cow<'static, str>),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Columns(Vec<(Cow<'static, str>, Cell)>);

impl Columns {
    pub fn set(&mut self, column: impl Into<Cow<'static, str>>, value: impl Into<SqlParam>) -> &mut Self {
        self.put(column.into(), Cell::Bound(value.into()))
    }

    pub fn set_defined(
        &mut self,
        column: impl Into<Cow<'static, str>>,
        value: Option<impl Into<SqlParam>>,
    ) -> &mut Self {
        match value {
            Some(value) => self.set(column, value),
            None => self,
        }
    }

    pub fn set_expression(
        &mut self,
        column: impl Into<Cow<'static, str>>,
        expression: impl Into<Cow<'static, str>>,
    ) -> &mut Self {
        self.put(column.into(), Cell::Expression(expression.into()))
    }

    fn put(&mut self, column: Cow<'static, str>, cell: Cell) -> &mut Self {
        match self.0.iter_mut().find(|(name, _)| *name == column) {
            Some((_, existing)) => *existing = cell,
            None => self.0.push((column, cell)),
        }
        self
    }

    fn take(&mut self, column: &str) -> Option<Cell> {
        let index = self.0.iter().position(|(name, _)| name == column)?;
        Some(self.0.remove(index).1)
    }
}
