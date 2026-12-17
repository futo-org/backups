use std::collections::HashMap;

use zbus::names::UniqueName;
use zbus::{Connection, Variant, proxy};

const ALLOW_USER_INTERACTION: u32 = 1;
const CANCELLED: &str = "org.freedesktop.PolicyKit1.Error.Cancelled";

#[proxy(
    interface = "org.freedesktop.PolicyKit1.Authority",
    default_service = "org.freedesktop.PolicyKit1",
    default_path = "/org/freedesktop/PolicyKit1/Authority"
)]
trait Authority {
    fn check_authorization(
        &self,
        subject: &(&str, HashMap<&str, Variant<'_>>),
        action_id: &str,
        details: HashMap<&str, &str>,
        flags: u32,
        cancellation_id: &str,
    ) -> zbus::Result<(bool, bool, HashMap<String, String>)>;
}

pub async fn authorized(
    connection: &Connection,
    caller: &UniqueName<'_>,
    action: &str,
    interactive: bool,
    details: HashMap<&str, &str>,
) -> zbus::Result<bool> {
    let authority = AuthorityProxy::new(connection).await?;
    let subject = ("system-bus-name", HashMap::from([("name", Variant::from(caller.as_str()))]));
    let flags = if interactive { ALLOW_USER_INTERACTION } else { 0 };
    match authority.check_authorization(&subject, action, details, flags, "").await {
        Ok((authorized, _challenge, _details)) => Ok(authorized),
        Err(zbus::Error::MethodError(name, _, _)) if name.as_str() == CANCELLED => Ok(false),
        Err(error) => Err(error),
    }
}
