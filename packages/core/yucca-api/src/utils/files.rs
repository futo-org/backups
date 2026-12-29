use std::borrow::Cow;
use std::io;
use std::path::{Component, Path, PathBuf};

use component::{Error, Result};

pub async fn read_text(path: &str) -> Result<String> {
    let contents = tokio::fs::read(path).await.map_err(|error| file_error(&error, path))?;
    Ok(String::from_utf8_lossy(&contents).into_owned())
}

pub fn write_text(path: &str, text: &str) -> Result<()> {
    std::fs::write(path, text).map_err(|error| file_error(&error, path))
}

/// `path.resolve(directory, path)`
pub fn resolve(directory: &Path, path: &str) -> PathBuf {
    directory.join(path).components().fold(PathBuf::new(), |mut resolved, component| {
        match component {
            Component::ParentDir => drop(resolved.pop()),
            Component::CurDir => {}
            component => resolved.push(component),
        }
        resolved
    })
}

/// `uv_err_name` and `uv_strerror`
fn describe(errno: i32) -> (Cow<'static, str>, Cow<'static, str>) {
    let (code, reason) = match errno {
        libc::EACCES => ("EACCES", "permission denied"),
        libc::EIO => ("EIO", "i/o error"),
        libc::EISDIR => ("EISDIR", "illegal operation on a directory"),
        libc::ELOOP => ("ELOOP", "too many symbolic links encountered"),
        libc::EMFILE => ("EMFILE", "too many open files"),
        libc::ENAMETOOLONG => ("ENAMETOOLONG", "name too long"),
        libc::ENFILE => ("ENFILE", "file table overflow"),
        libc::ENODEV => ("ENODEV", "no such device"),
        libc::ENOENT => ("ENOENT", "no such file or directory"),
        libc::ENOMEM => ("ENOMEM", "not enough memory"),
        libc::ENOTDIR => ("ENOTDIR", "not a directory"),
        libc::ENXIO => ("ENXIO", "no such device or address"),
        libc::EPERM => ("EPERM", "operation not permitted"),
        libc::ETIMEDOUT => ("ETIMEDOUT", "connection timed out"),
        _ => {
            let unknown = format!("Unknown system error -{errno}");
            return (unknown.clone().into(), unknown.into());
        }
    };
    (code.into(), reason.into())
}

fn file_error(error: &io::Error, path: &str) -> Error {
    let errno = error.raw_os_error().unwrap_or(libc::EIO);
    let (code, reason) = describe(errno);
    let is_open = errno != libc::EISDIR;
    let (operation, syscall) = if is_open { (format!("open '{path}'"), "open") } else { ("read".to_owned(), "read") };
    let failure = Error::plain(format!("{code}: {reason}, {operation}"))
        .with_code(&*code)
        .with_field("errno", -errno)
        .with_field("code", &*code)
        .with_field("syscall", syscall);
    if is_open { failure.with_field("path", path) } else { failure }
}
