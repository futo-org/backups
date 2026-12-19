use std::io;
use std::mem::{size_of, size_of_val, zeroed};
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, OwnedFd};
use std::os::unix::net::UnixStream;
use std::time::{Duration, Instant};

use crate::constants::MAX_BACKUP_PATHS;
use crate::validate;

const HEADER_BYTES: usize = 2 * size_of::<u16>();
const SCM_MAX_FD: usize = 253;
const SCM_PIDFD: libc::c_int = 4;
pub(crate) const READ_LIMIT: Duration = Duration::from_secs(2);

pub(crate) type Directories = (Vec<OwnedFd>, Vec<OwnedFd>);

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

pub fn send(folders: &[OwnedFd], writable: &[OwnedFd]) -> io::Result<UnixStream> {
    if folders.len().saturating_add(writable.len()) > MAX_BACKUP_PATHS {
        return Err(invalid("too many directory descriptors"));
    }
    let (sender, receiver) = UnixStream::pair()?;
    let [folders_count, writable_count] = [folders.len(), writable.len()].map(|count| (count as u16).to_le_bytes());
    let header = [folders_count, writable_count].concat();
    let descriptors: Vec<_> = folders.iter().chain(writable).map(AsRawFd::as_raw_fd).collect();
    send_frame(sender.as_fd(), &header, &descriptors)?;
    Ok(receiver)
}

pub(crate) fn send_frame(socket: BorrowedFd<'_>, bytes: &[u8], descriptors: &[libc::c_int]) -> io::Result<()> {
    if descriptors.len() > SCM_MAX_FD {
        return Err(invalid("too many descriptors for sendmsg"));
    }
    let mut control = [0usize; control_words(SCM_MAX_FD)];
    let mut data = libc::iovec { iov_base: bytes.as_ptr().cast_mut().cast(), iov_len: bytes.len() };
    let mut message: libc::msghdr = unsafe { zeroed() };
    message.msg_iov = &mut data;
    message.msg_iovlen = 1;
    if !descriptors.is_empty() {
        let length = size_of_val(descriptors) as libc::c_uint;
        message.msg_control = control.as_mut_ptr().cast();
        message.msg_controllen = unsafe { libc::CMSG_SPACE(length) } as _;
        unsafe {
            let rights = libc::CMSG_FIRSTHDR(&message);
            (*rights).cmsg_level = libc::SOL_SOCKET;
            (*rights).cmsg_type = libc::SCM_RIGHTS;
            (*rights).cmsg_len = libc::CMSG_LEN(length) as _;
            libc::CMSG_DATA(rights)
                .cast::<libc::c_int>()
                .copy_from_nonoverlapping(descriptors.as_ptr(), descriptors.len());
        }
    }
    loop {
        let sent = unsafe { libc::sendmsg(socket.as_raw_fd(), &message, libc::MSG_DONTWAIT | libc::MSG_NOSIGNAL) };
        if sent == bytes.len() as isize {
            return Ok(());
        }
        if sent >= 0 {
            return Err(io::ErrorKind::WriteZero.into());
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

pub(crate) fn receive(socket: OwnedFd, probe: bool, deadline: Instant) -> io::Result<Directories> {
    if socket_option(socket.as_fd(), libc::SO_DOMAIN)? != libc::AF_UNIX
        || socket_option(socket.as_fd(), libc::SO_TYPE)? != libc::SOCK_STREAM
    {
        return Err(invalid("the folder channel must be a Unix stream socket"));
    }
    read_frame(socket.as_fd(), probe, deadline)
}

pub(crate) fn timed_out() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "the folder channel did not close with a complete frame in time")
}

fn socket_option(socket: BorrowedFd<'_>, option: libc::c_int) -> io::Result<libc::c_int> {
    let mut value: libc::c_int = 0;
    let mut size = size_of_val(&value) as libc::socklen_t;
    let result =
        unsafe { libc::getsockopt(socket.as_raw_fd(), libc::SOL_SOCKET, option, (&raw mut value).cast(), &mut size) };
    if result == 0 { Ok(value) } else { Err(io::Error::last_os_error()) }
}

fn wait_readable(socket: BorrowedFd<'_>, deadline: Instant) -> io::Result<()> {
    let mut poll_fd = libc::pollfd { fd: socket.as_raw_fd(), events: libc::POLLIN, revents: 0 };
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(timed_out());
        }
        let millis = remaining.as_nanos().div_ceil(1_000_000).min(libc::c_int::MAX as u128) as libc::c_int;
        let ready = unsafe { libc::poll(&mut poll_fd, 1, millis) };
        if ready > 0 {
            return Ok(());
        }
        if ready < 0 {
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }
}

fn read_frame(socket: BorrowedFd<'_>, probe: bool, deadline: Instant) -> io::Result<Directories> {
    let mut header = [0; HEADER_BYTES + 1];
    let mut length = 0;
    let mut descriptors = Vec::new();
    loop {
        wait_readable(socket, deadline)?;
        let count = match recv(socket, &mut header[length..], &mut descriptors) {
            Err(error) if matches!(error.kind(), io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock) => continue,
            result => result?,
        };
        length += count;
        if length > HEADER_BYTES || descriptors.len() > MAX_BACKUP_PATHS {
            return Err(invalid("too much data in the folder channel"));
        }
        if count == 0 {
            break;
        }
    }
    if length != HEADER_BYTES {
        return Err(invalid("incomplete folder channel header"));
    }
    let folders = usize::from(u16::from_le_bytes([header[0], header[1]]));
    let writable = usize::from(u16::from_le_bytes([header[2], header[3]]));
    if probe {
        if writable != 0 {
            return Err(invalid("a probe takes no writable paths"));
        }
        validate::probe_count(folders).map_err(|message| invalid(&message))?;
    } else {
        validate::counts(folders, writable).map_err(|message| invalid(&message))?;
    }
    if descriptors.len() != folders + writable {
        return Err(invalid("folder channel descriptor count does not match its header"));
    }
    for fd in &descriptors {
        let flags = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GETFL) };
        if flags < 0 || flags & libc::O_PATH == 0 {
            return Err(invalid("folder channel descriptors must be opened with O_PATH"));
        }
    }
    let writable = descriptors.split_off(folders);
    Ok((descriptors, writable))
}

const fn control_words(descriptors: usize) -> usize {
    (unsafe { libc::CMSG_SPACE((descriptors * size_of::<libc::c_int>()) as libc::c_uint) } as usize)
        .div_ceil(size_of::<usize>())
}

pub(crate) fn recv(socket: BorrowedFd<'_>, bytes: &mut [u8], descriptors: &mut Vec<OwnedFd>) -> io::Result<usize> {
    let mut control = [0usize; control_words(SCM_MAX_FD)];
    let mut data = libc::iovec { iov_base: bytes.as_mut_ptr().cast(), iov_len: bytes.len() };
    let mut message: libc::msghdr = unsafe { zeroed() };
    message.msg_iov = &mut data;
    message.msg_iovlen = 1;
    message.msg_control = control.as_mut_ptr().cast();
    message.msg_controllen = size_of_val(&control) as _;
    let count = unsafe { libc::recvmsg(socket.as_raw_fd(), &mut message, libc::MSG_DONTWAIT | libc::MSG_CMSG_CLOEXEC) };
    if count < 0 {
        return Err(io::Error::last_os_error());
    }
    let mut unexpected = false;
    unsafe {
        let mut cmsg = libc::CMSG_FIRSTHDR(&message);
        while !cmsg.is_null() {
            let data = libc::CMSG_DATA(cmsg).cast::<libc::c_int>();
            let length = ((*cmsg).cmsg_len as usize) - libc::CMSG_LEN(0) as usize;
            match ((*cmsg).cmsg_level, (*cmsg).cmsg_type) {
                (libc::SOL_SOCKET, libc::SCM_RIGHTS) => {
                    for &fd in std::slice::from_raw_parts(data, length / size_of::<libc::c_int>()) {
                        descriptors.push(OwnedFd::from_raw_fd(fd));
                    }
                }
                (libc::SOL_SOCKET, SCM_PIDFD) => {
                    if length == size_of::<libc::c_int>() && *data >= 0 {
                        drop(OwnedFd::from_raw_fd(*data));
                    }
                    unexpected = true;
                }
                _ => unexpected = true,
            }
            cmsg = libc::CMSG_NXTHDR(&message, cmsg);
        }
    }
    if unexpected || message.msg_flags & (libc::MSG_CTRUNC | libc::MSG_TRUNC) != 0 {
        return Err(invalid("invalid control data in the folder channel"));
    }
    Ok(count as usize)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sys;
    use std::io::{Read, Write};
    use std::path::Path;
    use std::sync::mpsc;

    #[test]
    fn receives_fragmented_counts_and_close_on_exec_descriptors_in_order() {
        let paths = [Path::new("/"), Path::new("/proc"), Path::new("/dev")];
        let directories = paths.map(|path| sys::open_dir_path(None, path, 0).unwrap());
        let (mut sender, receiver) = UnixStream::pair().unwrap();
        send_frame(sender.as_fd(), &[2, 0], &directories[..2].iter().map(AsRawFd::as_raw_fd).collect::<Vec<_>>())
            .unwrap();
        send_frame(sender.as_fd(), &[1], &[directories[2].as_raw_fd()]).unwrap();
        sender.write_all(&[0]).unwrap();
        drop(sender);

        let (folders, writable) = receive(receiver.into(), false, Instant::now() + READ_LIMIT).unwrap();
        assert_eq!((folders.len(), writable.len()), (2, 1));
        for (fd, path) in folders.iter().chain(&writable).zip(paths) {
            assert_eq!(sys::fd_path(fd.as_fd()).unwrap(), path);
            assert_eq!(unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GETFD) }, libc::FD_CLOEXEC);
        }
    }

    #[test]
    fn a_receive_after_another_reader_drains_the_frame_does_not_block() {
        let (mut sender, receiver) = UnixStream::pair().unwrap();
        let mut duplicate = receiver.try_clone().unwrap();
        let header = [0u8; HEADER_BYTES];
        sender.write_all(&header).unwrap();
        wait_readable(receiver.as_fd(), Instant::now() + READ_LIMIT).unwrap();
        let mut drained = [1u8; HEADER_BYTES];
        duplicate.read_exact(&mut drained).unwrap();
        assert_eq!(drained, header);

        let (observed, result) = mpsc::channel();
        let (finished, frame) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            observed.send(recv(receiver.as_fd(), &mut [0; HEADER_BYTES], &mut Vec::new())).unwrap();
            let deadline = Instant::now() + Duration::from_millis(50);
            let result = read_frame(receiver.as_fd(), true, deadline);
            finished.send((result, Instant::now() >= deadline)).unwrap();
        });
        assert_eq!(result.recv_timeout(Duration::from_secs(1)).unwrap().unwrap_err().kind(), io::ErrorKind::WouldBlock);
        let (result, reached_deadline) = frame.recv_timeout(Duration::from_secs(1)).unwrap();
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
        assert!(reached_deadline);
        worker.join().unwrap();
        drop(sender);
    }
}
