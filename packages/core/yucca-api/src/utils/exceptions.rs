use component::{Error, js_function};

use crate::repositories::billing_provider::{FOREIGN_CHECKOUT_ERROR, PAYMENT_DECLINED_ERROR};
use crate::schema::enums::TicketAction;

pub fn unprocessable_entity(message: impl Into<String>) -> Error {
    Error::http("UnprocessableEntityException", 422, "Unprocessable Entity", message)
}

#[js_function]
pub fn feature_not_enabled(feature: &str) -> Error {
    Error::forbidden(format!("Feature '{feature}' is not enabled for this account"))
        .with_class("FeatureNotEnabledException")
}

#[js_function]
pub fn unsupported_connection_type(connection_type: &str) -> Error {
    Error::bad_request(format!("Unknown connection type '{connection_type}'"))
        .with_class("UnsupportedConnectionTypeException")
}

#[js_function]
pub fn connection_owns_repositories() -> Error {
    Error::bad_request("Connection still owns repositories; adopt or delete them first")
        .with_class("ConnectionOwnsRepositoriesException")
}

#[js_function]
pub fn connection_has_write_once_repositories() -> Error {
    Error::bad_request("Connection holds write-only repositories; disable write-only on them first")
        .with_class("ConnectionHasWriteOnceRepositoriesException")
}

#[js_function]
pub fn ticket_required(action: TicketAction) -> Error {
    Error::forbidden(format!("Action '{}' has not been confirmed", action.as_str()))
        .with_class("TicketRequiredException")
}

#[js_function]
pub fn repository_not_found(id: &str) -> Error {
    Error::not_found(format!("No repository with id {id}")).with_class("RepositoryNotFoundException")
}

pub fn connection_not_found(id: &str) -> Error {
    Error::not_found(format!("No connection with id {id}"))
}

#[js_function]
pub fn to_http_error(error: Error) -> Error {
    if error.is_instance_of(PAYMENT_DECLINED_ERROR) {
        unprocessable_entity(error.message())
    } else if error.is_instance_of(FOREIGN_CHECKOUT_ERROR) {
        Error::not_found("This checkout does not belong to your account")
    } else {
        error
    }
}
