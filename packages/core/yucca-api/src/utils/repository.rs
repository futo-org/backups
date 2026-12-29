use component::{Error, Result};

use crate::repositories::repository::RepositoryDetails;
use crate::schema::tables::connection::Connection;
use crate::schema::tables::repository::Repository;
use crate::utils::exceptions::{connection_not_found, repository_not_found};

pub trait Owned {
    fn user_id(&self) -> &str;

    fn not_found(id: &str) -> Error {
        repository_not_found(id)
    }
}

impl Owned for Repository {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

impl Owned for RepositoryDetails {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

impl Owned for Connection {
    fn user_id(&self) -> &str {
        &self.user_id
    }

    fn not_found(id: &str) -> Error {
        connection_not_found(id)
    }
}

/// An unknown id and another user's id are the same 404, so the API does not reveal which ids exist.
pub fn ensure_owned<T: Owned>(found: Option<T>, user_id: &str, id: &str) -> Result<T> {
    found.filter(|found| found.user_id() == user_id).ok_or_else(|| T::not_found(id))
}
