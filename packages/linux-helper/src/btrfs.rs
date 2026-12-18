use std::ffi::OsString;
use std::io;
use std::os::fd::{AsRawFd, BorrowedFd};
use std::os::unix::ffi::OsStringExt;
use std::path::PathBuf;

use crate::constants::{BTRFS_FIRST_FREE_OBJECTID, BTRFS_FS_TREE_OBJECTID};

const IOC_TREE_SEARCH: libc::Ioctl = 0xd000_9411;
const IOC_INO_LOOKUP: libc::Ioctl = 0xd000_9412;
const IOC_SNAP_CREATE_V2: libc::Ioctl = 0x5000_9417;
const IOC_SUBVOL_CREATE_V2: libc::Ioctl = 0x5000_9418;
const IOC_FS_INFO: libc::Ioctl = 0x8400_941f;
const IOC_GET_SUBVOL_INFO: libc::Ioctl = 0x81f8_943c;
const IOC_SNAP_DESTROY_V2: libc::Ioctl = 0x5000_943f;

const SUBVOL_RDONLY: u64 = 1 << 1;
const ROOT_SUBVOL_RDONLY: u64 = 1;
const ROOT_TREE_OBJECTID: u64 = 1;
const QUOTA_TREE_OBJECTID: u64 = 8;
const ROOT_BACKREF_KEY: u32 = 144;
const ROOT_REF_KEY: u32 = 156;
const QGROUP_STATUS_KEY: u32 = 240;
const QGROUP_STATUS_FLAG_ON: u64 = 1;
const SUBVOL_NAME_MAX: usize = 4039;
const SEARCH_BUFFER: usize = 4096 - std::mem::size_of::<SearchKey>();
const SEARCH_HEADER: usize = 32;
const ROOT_REF_HEADER: usize = 18;

#[repr(C)]
struct VolArgsV2 {
    fd: i64,
    transid: u64,
    flags: u64,
    unused: [u64; 4],
    name: [u8; SUBVOL_NAME_MAX + 1],
}

#[repr(C)]
struct Timespec {
    sec: u64,
    nsec: u32,
}

#[repr(C)]
struct GetSubvolInfoArgs {
    treeid: u64,
    name: [u8; 256],
    parent_id: u64,
    dirid: u64,
    generation: u64,
    flags: u64,
    uuid: [u8; 16],
    parent_uuid: [u8; 16],
    received_uuid: [u8; 16],
    transids: [u64; 4],
    times: [Timespec; 4],
    reserved: [u64; 8],
}

#[repr(C)]
struct InoLookupArgs {
    treeid: u64,
    objectid: u64,
    name: [u8; 4080],
}

#[repr(C)]
struct SearchKey {
    tree_id: u64,
    min_objectid: u64,
    max_objectid: u64,
    min_offset: u64,
    max_offset: u64,
    min_transid: u64,
    max_transid: u64,
    min_type: u32,
    max_type: u32,
    nr_items: u32,
    unused: u32,
    unused_tail: [u64; 4],
}

#[repr(C)]
struct SearchArgs {
    key: SearchKey,
    buf: [u8; SEARCH_BUFFER],
}

#[repr(C)]
struct FsInfoArgs {
    max_id: u64,
    num_devices: u64,
    fsid: [u8; 16],
    nodesize: u32,
    sectorsize: u32,
    clone_alignment: u32,
    csum_type: u16,
    csum_size: u16,
    flags: u64,
    generation: u64,
    metadata_uuid: [u8; 16],
    reserved: [u8; 944],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubvolInfo {
    pub id: u64,
    pub readonly: bool,
    pub uuid: [u8; 16],
    pub parent_uuid: [u8; 16],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubvolRef {
    pub id: u64,
    pub parent: u64,
    pub dirid: u64,
    pub name: OsString,
}

fn zeroed<T>() -> Box<T> {
    unsafe { Box::new(std::mem::MaybeUninit::<T>::zeroed().assume_init()) }
}

fn ioctl<T>(fd: BorrowedFd, request: libc::Ioctl, args: &mut T) -> io::Result<()> {
    let result = unsafe { libc::ioctl(fd.as_raw_fd(), request, args as *mut T) };
    if result < 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

fn until_nul(bytes: &[u8]) -> &[u8] {
    bytes.iter().position(|&byte| byte == 0).map_or(bytes, |end| &bytes[..end])
}

fn vol_args(name: &str) -> io::Result<Box<VolArgsV2>> {
    if name.is_empty() || name.len() > SUBVOL_NAME_MAX || name.contains('/') || name == "." || name == ".." {
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    }
    let mut args = zeroed::<VolArgsV2>();
    args.name[..name.len()].copy_from_slice(name.as_bytes());
    Ok(args)
}

pub fn fsid(fd: BorrowedFd) -> io::Result<[u8; 16]> {
    let mut args = zeroed::<FsInfoArgs>();
    ioctl(fd, IOC_FS_INFO, args.as_mut())?;
    Ok(args.fsid)
}

pub fn subvol_info(fd: BorrowedFd) -> io::Result<SubvolInfo> {
    let mut args = zeroed::<GetSubvolInfoArgs>();
    ioctl(fd, IOC_GET_SUBVOL_INFO, args.as_mut())?;
    Ok(SubvolInfo {
        id: args.treeid,
        readonly: args.flags & ROOT_SUBVOL_RDONLY != 0,
        uuid: args.uuid,
        parent_uuid: args.parent_uuid,
    })
}

pub fn ino_lookup(fd: BorrowedFd, tree: u64, objectid: u64) -> io::Result<PathBuf> {
    let mut args = zeroed::<InoLookupArgs>();
    args.treeid = tree;
    args.objectid = objectid;
    ioctl(fd, IOC_INO_LOOKUP, args.as_mut())?;
    let mut name = until_nul(&args.name).to_vec();
    if name.last() == Some(&b'/') {
        name.pop();
    }
    Ok(PathBuf::from(OsString::from_vec(name)))
}

pub fn path_in_subvolume(fd: BorrowedFd, ino: u64) -> io::Result<PathBuf> {
    if ino == BTRFS_FIRST_FREE_OBJECTID {
        return Ok(PathBuf::new());
    }
    ino_lookup(fd, 0, ino)
}

struct SearchRange {
    tree: u64,
    objectid: u64,
    item_type: u32,
}

fn search(fd: BorrowedFd, range: SearchRange, visit: impl FnMut(u64, &[u8]) -> io::Result<()>) -> io::Result<()> {
    let mut args = zeroed::<SearchArgs>();
    args.key.tree_id = range.tree;
    args.key.min_objectid = range.objectid;
    args.key.max_objectid = range.objectid;
    args.key.min_type = range.item_type;
    args.key.max_type = range.item_type;
    args.key.max_offset = u64::MAX;
    args.key.max_transid = u64::MAX;
    paginate(&mut args, range.item_type, |args| ioctl(fd, IOC_TREE_SEARCH, args), visit)
}

fn paginate(
    args: &mut SearchArgs,
    item_type: u32,
    mut fetch: impl FnMut(&mut SearchArgs) -> io::Result<()>,
    mut visit: impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<()> {
    loop {
        args.key.nr_items = 4096;
        fetch(args)?;
        let count = args.key.nr_items as usize;
        if count == 0 {
            return Ok(());
        }
        let mut position = 0;
        let mut last_offset = 0;
        for _ in 0..count {
            let header = args.buf.get(position..position + SEARCH_HEADER).ok_or_else(truncated)?;
            let field = |at: usize| u64::from_ne_bytes(header[at..at + 8].try_into().unwrap());
            let offset = field(16);
            let found_type = u32::from_ne_bytes(header[24..28].try_into().unwrap());
            let length = u32::from_ne_bytes(header[28..32].try_into().unwrap()) as usize;
            let start = position + SEARCH_HEADER;
            let item = args.buf.get(start..start + length).ok_or_else(truncated)?;
            if found_type == item_type {
                visit(offset, item)?;
            }
            last_offset = offset;
            position = start + length;
        }
        if last_offset == u64::MAX {
            return Ok(());
        }
        args.key.min_offset = last_offset + 1;
    }
}

fn truncated() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "truncated btrfs search result")
}

fn parse_root_ref(item: &[u8]) -> Option<(u64, OsString)> {
    let header = item.get(..ROOT_REF_HEADER)?;
    let dirid = u64::from_le_bytes(header[0..8].try_into().ok()?);
    let name_length = u16::from_le_bytes(header[16..18].try_into().ok()?) as usize;
    let name = item.get(ROOT_REF_HEADER..ROOT_REF_HEADER + name_length)?;
    Some((dirid, OsString::from_vec(name.to_vec())))
}

pub fn child_subvolumes(
    fd: BorrowedFd,
    parent: u64,
    mut visit: impl FnMut(SubvolRef) -> io::Result<()>,
) -> io::Result<()> {
    search(fd, SearchRange { tree: ROOT_TREE_OBJECTID, objectid: parent, item_type: ROOT_REF_KEY }, |child, item| {
        let (dirid, name) = parse_root_ref(item).ok_or_else(truncated)?;
        visit(SubvolRef { id: child, parent, dirid, name })
    })
}

fn backref(fd: BorrowedFd, id: u64) -> io::Result<SubvolRef> {
    let mut found = None;
    search(fd, SearchRange { tree: ROOT_TREE_OBJECTID, objectid: id, item_type: ROOT_BACKREF_KEY }, |parent, item| {
        if found.is_none() {
            found = parse_root_ref(item).map(|(dirid, name)| SubvolRef { id, parent, dirid, name });
        }
        Ok(())
    })?;
    found.ok_or_else(|| io::Error::from_raw_os_error(libc::ENOENT))
}

pub fn subvolume_path(fd: BorrowedFd, id: u64) -> io::Result<PathBuf> {
    let mut parts = Vec::new();
    let mut current = id;
    while current != BTRFS_FS_TREE_OBJECTID {
        let link = backref(fd, current)?;
        parts.push(ino_lookup(fd, link.parent, link.dirid)?.join(link.name));
        current = link.parent;
    }
    Ok(parts.into_iter().rev().collect())
}

pub fn quotas_enabled(fd: BorrowedFd) -> io::Result<bool> {
    let mut enabled = false;
    let range = SearchRange { tree: QUOTA_TREE_OBJECTID, objectid: 0, item_type: QGROUP_STATUS_KEY };
    match search(fd, range, |_, item| {
        if let Some(flags) = item.get(16..24) {
            enabled |= u64::from_le_bytes(flags.try_into().unwrap()) & QGROUP_STATUS_FLAG_ON != 0;
        }
        Ok(())
    }) {
        Err(error) if error.raw_os_error() == Some(libc::ENOENT) => Ok(false),
        result => result.map(|()| enabled),
    }
}

pub fn create_snapshot(dir: BorrowedFd, name: &str, source: BorrowedFd) -> io::Result<()> {
    let mut args = vol_args(name)?;
    args.fd = source.as_raw_fd() as i64;
    args.flags = SUBVOL_RDONLY;
    ioctl(dir, IOC_SNAP_CREATE_V2, args.as_mut())
}

pub fn create_subvolume(dir: BorrowedFd, name: &str) -> io::Result<()> {
    let mut args = vol_args(name)?;
    ioctl(dir, IOC_SUBVOL_CREATE_V2, args.as_mut())
}

pub fn destroy_subvolume(dir: BorrowedFd, name: &str) -> io::Result<()> {
    let mut args = vol_args(name)?;
    ioctl(dir, IOC_SNAP_DESTROY_V2, args.as_mut())
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::size_of;

    #[test]
    fn ioctl_structs_match_the_kernel_layout() {
        assert_eq!(size_of::<VolArgsV2>(), 4096);
        assert_eq!(size_of::<GetSubvolInfoArgs>(), 504);
        assert_eq!(size_of::<InoLookupArgs>(), 4096);
        assert_eq!(size_of::<SearchKey>(), 104);
        assert_eq!(size_of::<SearchArgs>(), 4096);
        assert_eq!(size_of::<FsInfoArgs>(), 1024);
    }

    #[test]
    fn ioctl_numbers_encode_the_struct_sizes() {
        let size = |request: libc::Ioctl| ((request >> 16) & 0x3fff) as usize;
        assert_eq!(size(IOC_SNAP_CREATE_V2), size_of::<VolArgsV2>() & 0x3fff);
        assert_eq!(size(IOC_GET_SUBVOL_INFO), size_of::<GetSubvolInfoArgs>());
        assert_eq!(size(IOC_FS_INFO), size_of::<FsInfoArgs>());
    }

    #[test]
    fn parses_root_refs() {
        let mut item = Vec::new();
        item.extend_from_slice(&261u64.to_le_bytes());
        item.extend_from_slice(&7u64.to_le_bytes());
        item.extend_from_slice(&6u16.to_le_bytes());
        item.extend_from_slice(b"nested");
        assert_eq!(parse_root_ref(&item), Some((261, OsString::from("nested"))));
        assert_eq!(parse_root_ref(&item[..20]), None);
    }

    const PAGE_ITEMS: u64 = 10;

    fn fill_page(args: &mut SearchArgs) {
        let mut position = 0;
        for index in 0..PAGE_ITEMS {
            let mut item = Vec::new();
            item.extend_from_slice(&256u64.to_le_bytes());
            item.extend_from_slice(&0u64.to_le_bytes());
            item.extend_from_slice(&5u16.to_le_bytes());
            item.extend_from_slice(b"child");
            let header = &mut args.buf[position..position + SEARCH_HEADER];
            header[16..24].copy_from_slice(&(args.key.min_offset + index).to_ne_bytes());
            header[24..28].copy_from_slice(&ROOT_REF_KEY.to_ne_bytes());
            header[28..32].copy_from_slice(&(item.len() as u32).to_ne_bytes());
            position += SEARCH_HEADER;
            args.buf[position..position + item.len()].copy_from_slice(&item);
            position += item.len();
        }
        args.key.nr_items = PAGE_ITEMS as u32;
    }

    fn page_through(stop_after: Option<usize>) -> (io::Result<()>, u32, Vec<u64>) {
        let mut args = zeroed::<SearchArgs>();
        let mut fetches = 0;
        let mut offsets = Vec::new();
        let fetch = |args: &mut SearchArgs| {
            fetches += 1;
            if fetches < 4 {
                fill_page(args);
            } else {
                args.key.nr_items = 0;
            }
            Ok(())
        };
        let visit = |offset, item: &[u8]| {
            assert_eq!(parse_root_ref(item), Some((256, OsString::from("child"))));
            offsets.push(offset);
            if Some(offsets.len()) == stop_after { Err(io::Error::other("visitor stopped")) } else { Ok(()) }
        };
        let result = paginate(&mut args, ROOT_REF_KEY, fetch, visit);
        (result, fetches, offsets)
    }

    #[test]
    fn search_stops_paging_when_the_visitor_fails() {
        let (result, fetches, offsets) = page_through(Some(15));
        assert_eq!(result.unwrap_err().to_string(), "visitor stopped");
        assert_eq!(offsets.len(), 15);
        assert_eq!(fetches, 2);

        let (result, fetches, offsets) = page_through(None);
        assert!(result.is_ok());
        assert_eq!(offsets, (0..3 * PAGE_ITEMS).collect::<Vec<_>>());
        assert_eq!(fetches, 4);
    }

    #[test]
    fn rejects_unsafe_subvolume_names() {
        for name in ["", ".", "..", "a/b"] {
            assert!(vol_args(name).is_err(), "{name:?}");
        }
        assert!(vol_args(&"x".repeat(SUBVOL_NAME_MAX + 1)).is_err());
        assert!(vol_args("12").is_ok());
    }
}
