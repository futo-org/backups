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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Authorized,
    NotAuthorized,
    NoAgent,
}

fn verdict(authorized: bool, challenge: bool, interactive: bool) -> Verdict {
    match (authorized, challenge && interactive) {
        (true, _) => Verdict::Authorized,
        (false, true) => Verdict::NoAgent,
        (false, false) => Verdict::NotAuthorized,
    }
}

pub async fn authorized(
    connection: &Connection,
    caller: &UniqueName<'_>,
    action: &str,
    interactive: bool,
    details: HashMap<&str, &str>,
) -> zbus::Result<Verdict> {
    let authority = AuthorityProxy::new(connection).await?;
    let subject = ("system-bus-name", HashMap::from([("name", Variant::from(caller.as_str()))]));
    let flags = if interactive { ALLOW_USER_INTERACTION } else { 0 };
    match authority.check_authorization(&subject, action, details, flags, "").await {
        Ok((authorized, challenge, _details)) => Ok(verdict(authorized, challenge, interactive)),
        Err(zbus::Error::MethodError(name, _, _)) if name.as_str() == CANCELLED => Ok(Verdict::NotAuthorized),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_authorized_caller_is_authorized_whatever_the_challenge_flag_says() {
        for (challenge, interactive) in [(false, false), (false, true), (true, false), (true, true)] {
            assert_eq!(verdict(true, challenge, interactive), Verdict::Authorized);
        }
    }

    #[test]
    fn a_challenge_after_an_interactive_check_means_no_agent_could_ask() {
        assert_eq!(verdict(false, true, true), Verdict::NoAgent);
    }

    #[test]
    fn a_challenge_after_a_check_that_could_not_prompt_is_a_refusal() {
        assert_eq!(verdict(false, true, false), Verdict::NotAuthorized);
    }

    #[test]
    fn a_refusal_without_a_challenge_is_a_refusal() {
        assert_eq!(verdict(false, false, true), Verdict::NotAuthorized);
        assert_eq!(verdict(false, false, false), Verdict::NotAuthorized);
    }
}
