use component::{Ctx, Error, HttpRequest, Result, component};
use js_compat::{JsObject, stringify};

use crate::env::AdminEnv;
use crate::utils::js::{fetch, is_success, join_url};

const CLOSE_DROP: &str = "/internal/drops/close";

#[component]
pub struct FutoBackupsBotRepository {
    ctx: Ctx,
}

#[component]
impl FutoBackupsBotRepository {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx }
    }

    #[js(get)]
    pub fn enabled(&self) -> bool {
        !AdminEnv::new(&self.ctx).futo_backups_bot_url().is_empty()
    }

    pub async fn close_drop(&self, batch_id: &str, channel_id: &str, message_id: &str) -> Result<()> {
        let env = AdminEnv::new(&self.ctx);
        let url = join_url(&env.futo_backups_bot_url(), CLOSE_DROP)?;
        let drop =
            JsObject::new().with("batchId", batch_id).with("channelId", channel_id).with("messageId", message_id);
        let request = HttpRequest {
            method: "POST",
            url: url.href().to_owned(),
            headers: vec![
                ("Content-Type".to_owned(), "application/json".to_owned()),
                ("X-Internal-Secret".to_owned(), env.internal_secret()),
            ],
            body: stringify(&drop.into()).map(Into::into),
            signal: None,
            follow_redirects: true,
        };
        let response = fetch(&self.ctx, request).await?.head;
        if !is_success(&response) {
            let (status, reason) = (response.status, response.status_text);
            return Err(Error::plain(format!("futo-backups-bot POST {CLOSE_DROP} failed: {status} {reason}")));
        }
        Ok(())
    }
}
