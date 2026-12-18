use std::os::fd::{AsFd, OwnedFd};
use std::path::PathBuf;

use crate::model::Identity;
use crate::plan::FolderInput;
use crate::sys;

#[derive(Debug)]
pub struct Resolved {
    pub path: PathBuf,
    pub identity: Identity,
    pub mount_id: u32,
    pub fd: OwnedFd,
}

#[derive(Debug)]
pub struct Unresolved {
    pub path: PathBuf,
    pub detail: String,
}

pub fn resolve(client: &OwnedFd) -> Result<Resolved, Unresolved> {
    let path =
        sys::fd_path(client.as_fd()).map_err(|error| Unresolved { path: PathBuf::new(), detail: error.to_string() })?;
    let unresolved = |detail: &str| Unresolved { path: path.clone(), detail: detail.to_owned() };
    let client_stat = sys::fstat(client.as_fd()).map_err(|error| unresolved(&error.to_string()))?;
    if !sys::is_dir(&client_stat) {
        return Err(unresolved("not a directory"));
    }
    if !path.is_absolute() {
        return Err(unresolved("path is not visible to the helper"));
    }

    let fd = sys::open_dir_path(None, &path, sys::RESOLVE_NO_SYMLINKS | sys::RESOLVE_NO_MAGICLINKS)
        .map_err(|_| unresolved("path is not visible to the helper"))?;
    let identity = sys::identity(fd.as_fd()).map_err(|error| unresolved(&error.to_string()))?;
    if identity != (Identity { dev: client_stat.st_dev, ino: client_stat.st_ino }) {
        return Err(unresolved("path is not visible to the helper"));
    }
    let mount_id = sys::mount_id(fd.as_fd()).map_err(|error| unresolved(&error.to_string()))?;
    Ok(Resolved { path, identity, mount_id, fd })
}

pub fn folder_inputs(resolved: &[Result<Resolved, Unresolved>]) -> Vec<FolderInput> {
    resolved
        .iter()
        .map(|result| match result {
            Ok(folder) => FolderInput::Resolved {
                path: folder.path.clone(),
                identity: folder.identity,
                mount_id: folder.mount_id,
            },
            Err(problem) => FolderInput::Unresolved { path: problem.path.clone(), detail: problem.detail.clone() },
        })
        .collect()
}
