use component::{Ctx, JsSet, Model, Result, component};
use db::{Db, FromRow, Sql};
use js_compat::utf16::to_lower_case;

use crate::schema::tables::email_suppression::{EmailSuppression, EmailSuppressionReason};
use crate::utils::chunked::chunked;
use crate::utils::pagination::{CursorPage, to_cursor_page};
use crate::utils::rows::RowsExt;

#[derive(Clone, Debug, Model)]
pub struct EmailSuppressionQuery {
    #[model(optional)]
    pub cursor: Option<String>,
    pub limit: f64,
    #[model(optional)]
    pub q: Option<String>,
}

fn containing(text: &str) -> String {
    let mut pattern = String::from("%");
    for character in to_lower_case(text).chars() {
        if matches!(character, '%' | '_' | '\\') {
            pattern.push('\\');
        }
        pattern.push(character);
    }
    pattern.push('%');
    pattern
}

fn names(reasons: &[EmailSuppressionReason]) -> impl Iterator<Item = &'static str> {
    reasons.iter().map(EmailSuppressionReason::as_str)
}

#[component]
pub struct EmailSuppressionRepository {
    db: Db,
}

#[component]
impl EmailSuppressionRepository {
    pub fn new(_ctx: Ctx, db: Db) -> Self {
        Self { db }
    }

    pub async fn list(&self, query: EmailSuppressionQuery) -> Result<CursorPage<EmailSuppression>> {
        let mut sql = Sql::new("select * from \"emailSuppressions\"");
        if let Some(q) = &query.q {
            sql.filter().push("\"email\" like ").bind(containing(q));
        }
        if let Some(cursor) = query.cursor {
            sql.filter()
                .push(
                    "(\"createdAt\", \"id\") < \
                     (select \"createdAt\", \"id\" from \"emailSuppressions\" where \"id\" = ",
                )
                .bind(cursor)
                .push(")");
        }
        sql.push(" order by \"createdAt\" desc, \"id\" desc").limit(query.limit + 1.0);
        let rows = self.db.run(&sql).await?.collect()?;
        to_cursor_page(rows, query.limit, "id", |row: &EmailSuppression| row.id.clone())
    }

    pub async fn add(
        &self,
        email: &str,
        reason: EmailSuppressionReason,
        source: &str,
        #[js(optional)] detail: Option<&str>,
    ) -> Result<EmailSuppression> {
        const INSERT: &str = "insert into \"emailSuppressions\" (\"email\", \"reason\", \"source\", \"detail\") \
             values ($1, $2, $3, $4) on conflict (\"email\", \"reason\") do nothing";
        const SELECT: &str = "select * from \"emailSuppressions\" where \"email\" = $1 and \"reason\" = $2";
        let email = to_lower_case(email);
        let reason = reason.as_str();
        self.db.query(INSERT, &[(&email).into(), reason.into(), source.into(), detail.into()]).await?;
        let suppression = self.db.query(SELECT, &[email.into(), reason.into()]).await?;
        EmailSuppression::from_row(suppression.first_or_throw()?)
    }

    pub async fn remove(&self, email: &str, reasons: &[EmailSuppressionReason]) -> Result<()> {
        let mut sql = Sql::new("delete from \"emailSuppressions\"");
        sql.filter_eq("email", to_lower_case(email)).filter_in("reason", names(reasons));
        self.db.run(&sql).await.map(|_| ())
    }

    pub async fn delete(&self, id: &str) -> Result<bool> {
        let sql = "delete from \"emailSuppressions\" where \"id\" = $1";
        Ok(self.db.query(sql, &[id.into()]).await?.affected() > 0)
    }

    pub async fn reasons(&self, email: &str) -> Result<Vec<EmailSuppressionReason>> {
        let sql = "select \"reason\" from \"emailSuppressions\" where \"email\" = $1";
        self.db.query(sql, &[to_lower_case(email).into()]).await?.values("reason")
    }

    pub async fn suppressed_among(
        &self,
        emails: &[String],
        reasons: &[EmailSuppressionReason],
    ) -> Result<JsSet<String>> {
        let mut suppressed = JsSet::default();
        if reasons.is_empty() {
            return Ok(suppressed);
        }
        for chunk in chunked(emails, None) {
            let mut sql = Sql::new("select distinct \"email\" from \"emailSuppressions\"");
            sql.filter_in("email", chunk).filter_in("reason", names(reasons));
            suppressed.extend(self.db.run(&sql).await?.values::<String>("email")?);
        }
        Ok(suppressed)
    }
}
