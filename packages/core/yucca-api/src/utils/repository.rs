use component::Result;

use crate::repositories::repository::RepositoryDetails;
use crate::schema::tables::repository::Repository;
use crate::utils::exceptions::repository_not_found;

pub trait Owned {
    fn user_id(&self) -> &str;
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

/// An unknown id and another user's id are the same 404, so the API does not reveal which repository ids exist.
pub fn ensure_owned<T: Owned>(repository: Option<T>, user_id: &str, id: &str) -> Result<T> {
    repository.filter(|repository| repository.user_id() == user_id).ok_or_else(|| repository_not_found(id))
}
