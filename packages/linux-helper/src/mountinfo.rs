use std::collections::HashSet;
use std::ffi::OsString;
use std::os::unix::ffi::OsStringExt;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mount {
    pub id: u32,
    pub parent: u32,
    pub major: u32,
    pub minor: u32,
    pub root: PathBuf,
    pub mount_point: PathBuf,
    pub options: String,
    pub fstype: String,
    pub source: String,
    pub super_options: String,
}

impl Mount {
    pub fn is_idmapped(&self) -> bool {
        self.options.split(',').any(|option| option == "idmapped")
    }

    pub fn is_noexec(&self) -> bool {
        self.options.split(',').any(|option| option == "noexec")
    }

    pub fn is_read_only_filesystem(&self) -> bool {
        self.super_options.split(',').any(|option| option == "ro")
    }

    pub fn path_in_filesystem(&self, path: &Path) -> Option<PathBuf> {
        let below = path.strip_prefix(&self.mount_point).ok()?;
        let root = self.root.strip_prefix("/").unwrap_or(&self.root);
        Some(root.join(below))
    }
}

#[derive(Clone, Debug, Default)]
pub struct MountTable {
    mounts: Vec<Mount>,
}

impl MountTable {
    pub fn read() -> std::io::Result<Self> {
        let text = std::fs::read("/proc/self/mountinfo")?;
        Self::parse(&text).map_err(std::io::Error::other)
    }

    pub fn parse(text: &[u8]) -> Result<Self, String> {
        let mounts = text
            .split(|&byte| byte == b'\n')
            .filter(|line| !line.is_empty())
            .map(parse_line)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self { mounts })
    }

    pub fn get(&self, id: u32) -> Option<&Mount> {
        self.mounts.iter().find(|mount| mount.id == id)
    }

    pub fn iter(&self) -> impl Iterator<Item = &Mount> {
        self.mounts.iter()
    }

    pub fn visible_submounts(&self, mount_id: u32, under: &Path) -> Vec<&Mount> {
        let mut found = Vec::new();
        let mut pending: Vec<&Mount> = self
            .uncovered_children(mount_id)
            .into_iter()
            .filter(|child| child.mount_point != under && child.mount_point.starts_with(under))
            .collect();
        while let Some(child) = pending.pop() {
            let top = self.top_of_stack(child);
            found.push(top);
            pending.extend(self.uncovered_children(top.id));
        }
        found.sort_by(|a, b| {
            depth(&a.mount_point).cmp(&depth(&b.mount_point)).then_with(|| a.mount_point.cmp(&b.mount_point))
        });
        found.dedup_by_key(|mount| mount.id);
        found
    }

    fn children(&self, id: u32) -> impl Iterator<Item = &Mount> {
        self.mounts.iter().filter(move |mount| mount.parent == id && mount.id != id)
    }

    fn uncovered_children(&self, id: u32) -> Vec<&Mount> {
        let children: Vec<&Mount> = self.children(id).collect();
        let mount_points: HashSet<&Path> = children.iter().map(|child| child.mount_point.as_path()).collect();
        children
            .into_iter()
            .filter(|child| !child.mount_point.ancestors().skip(1).any(|ancestor| mount_points.contains(ancestor)))
            .collect()
    }

    fn top_of_stack<'a>(&'a self, mount: &'a Mount) -> &'a Mount {
        let mut top = mount;
        while let Some(stacked) = self.children(top.id).find(|child| child.mount_point == top.mount_point) {
            top = stacked;
        }
        top
    }
}

pub fn depth(path: &Path) -> usize {
    path.components().count()
}

fn parse_line(line: &[u8]) -> Result<Mount, String> {
    let invalid = || format!("invalid mountinfo line: {}", String::from_utf8_lossy(line));
    let fields: Vec<&[u8]> = line.split(|&byte| byte == b' ').collect();
    let separator = fields.iter().position(|field| *field == b"-").ok_or_else(invalid)?;
    if separator < 6 || fields.len() < separator + 4 {
        return Err(invalid());
    }

    let number = |field: &[u8]| -> Result<u32, String> {
        std::str::from_utf8(field).ok().and_then(|text| text.parse().ok()).ok_or_else(invalid)
    };
    let (major, minor) = {
        let text = std::str::from_utf8(fields[2]).map_err(|_| invalid())?;
        let (major, minor) = text.split_once(':').ok_or_else(invalid)?;
        (number(major.as_bytes())?, number(minor.as_bytes())?)
    };
    let text = |field: &[u8]| String::from_utf8_lossy(&unescape(field)).into_owned();

    Ok(Mount {
        id: number(fields[0])?,
        parent: number(fields[1])?,
        major,
        minor,
        root: PathBuf::from(OsString::from_vec(unescape(fields[3]))),
        mount_point: PathBuf::from(OsString::from_vec(unescape(fields[4]))),
        options: text(fields[5]),
        fstype: text(fields[separator + 1]),
        source: text(fields[separator + 2]),
        super_options: text(fields[separator + 3]),
    })
}

pub fn unescape(field: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(field.len());
    let mut index = 0;
    while index < field.len() {
        let octal = field
            .get(index + 1..index + 4)
            .filter(|digits| field[index] == b'\\' && digits.iter().all(|digit| (b'0'..=b'7').contains(digit)));
        match octal {
            Some(digits) => {
                out.push(digits.iter().fold(0u8, |value, digit| value.wrapping_mul(8) + (digit - b'0')));
                index += 4;
            }
            None => {
                out.push(field[index]);
                index += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const DESKTOP: &str = "\
22 1 0:21 / / rw,relatime shared:1 - btrfs /dev/nvme0n1p2 rw,ssd,space_cache=v2,subvolid=256,subvol=/@
23 22 0:5 / /proc rw,nosuid,nodev,noexec,relatime shared:12 - proc proc rw
24 22 0:21 /@home /home rw,relatime shared:2 - btrfs /dev/nvme0n1p2 rw,ssd,space_cache=v2,subvolid=257,subvol=/@home
25 24 0:45 / /home/alice/nas rw,relatime shared:40 - nfs4 nas:/export rw,vers=4.2
26 24 0:46 / /home/alice/My\\040Drive rw,nosuid,nodev,relatime shared:41 - fuse.rclone gdrive: rw,user_id=1000
27 24 259:3 / /home/alice/data rw,relatime shared:42 - ext4 /dev/nvme1n1p1 rw
28 27 0:47 / /home/alice/data/tmp rw,relatime shared:43 - tmpfs tmpfs rw
29 27 0:48 / /home/alice/data rw,relatime shared:44 - xfs /dev/mapper/vg-data rw,attr2
30 22 0:49 / /mnt/elsewhere rw,relatime shared:45 - ext4 /dev/sda1 rw
";

    fn table() -> MountTable {
        MountTable::parse(DESKTOP.as_bytes()).unwrap()
    }

    #[test]
    fn parses_every_field() {
        let table = table();
        let home = table.get(24).unwrap();
        assert_eq!(
            home,
            &Mount {
                id: 24,
                parent: 22,
                major: 0,
                minor: 21,
                root: PathBuf::from("/@home"),
                mount_point: PathBuf::from("/home"),
                options: "rw,relatime".into(),
                fstype: "btrfs".into(),
                source: "/dev/nvme0n1p2".into(),
                super_options: "rw,ssd,space_cache=v2,subvolid=257,subvol=/@home".into(),
            }
        );
    }

    #[test]
    fn unescapes_octal_sequences() {
        assert_eq!(table().get(26).unwrap().mount_point, PathBuf::from("/home/alice/My Drive"));
        assert_eq!(unescape(br"a\134b\011c\012"), b"a\\b\tc\n");
        assert_eq!(unescape(br"trailing\04"), br"trailing\04");
    }

    #[test]
    fn rejects_lines_without_separator() {
        assert!(MountTable::parse(b"22 1 0:21 / / rw shared:1 btrfs /dev/sda rw\n").is_err());
    }

    #[test]
    fn finds_visible_submounts_shallowest_first() {
        let table = table();
        let paths: Vec<_> = table
            .visible_submounts(24, Path::new("/home/alice"))
            .iter()
            .map(|mount| (mount.id, mount.mount_point.clone()))
            .collect();
        assert_eq!(
            paths,
            vec![
                (26, PathBuf::from("/home/alice/My Drive")),
                (29, PathBuf::from("/home/alice/data")),
                (25, PathBuf::from("/home/alice/nas")),
            ]
        );
    }

    #[test]
    fn hides_mounts_under_a_stacked_mount() {
        let table = table();
        assert!(
            table.visible_submounts(24, Path::new("/home/alice")).iter().all(|mount| mount.id != 28 && mount.id != 27)
        );
    }

    const COVERED: &str = "\
22 1 0:21 / / rw - btrfs /dev/nvme0n1p2 rw,subvolid=256,subvol=/@
40 22 0:40 / /home/alice/a/b rw - tmpfs tmpfs rw
41 40 0:41 / /home/alice/a/b/c rw - tmpfs tmpfs rw
42 22 259:3 / /home/alice/a rw - ext4 /dev/nvme1n1p1 rw
43 42 0:43 / /home/alice/a/d rw - tmpfs tmpfs rw
44 22 0:44 / /home/alice/ab rw - tmpfs tmpfs rw
";

    #[test]
    fn hides_mounts_covered_by_a_later_mount_above_them() {
        let table = MountTable::parse(COVERED.as_bytes()).unwrap();
        let ids = |mount_id: u32, under: &str| -> Vec<u32> {
            table.visible_submounts(mount_id, Path::new(under)).iter().map(|mount| mount.id).collect()
        };
        assert_eq!(ids(22, "/home/alice"), [42, 44, 43]);
        assert_eq!(ids(42, "/home/alice/a"), [43]);
    }

    #[test]
    fn ignores_mounts_outside_the_folder() {
        let table = table();
        assert!(table.visible_submounts(22, Path::new("/home/alice")).is_empty());
        assert!(table.visible_submounts(24, Path::new("/home/alice/nas")).is_empty());
    }

    #[test]
    fn maps_paths_into_the_filesystem() {
        let table = table();
        let home = table.get(24).unwrap();
        assert_eq!(
            home.path_in_filesystem(Path::new("/home/alice/Documents")),
            Some(PathBuf::from("@home/alice/Documents"))
        );
        assert_eq!(table.get(27).unwrap().path_in_filesystem(Path::new("/home/alice/data")), Some(PathBuf::from("")));
        assert_eq!(home.path_in_filesystem(Path::new("/srv")), None);
    }

    #[test]
    fn detects_idmapped_mounts() {
        let table =
            MountTable::parse(b"41 22 0:51 / /home/alice rw,relatime,idmapped - btrfs /dev/loop0 rw\n").unwrap();
        assert!(table.get(41).unwrap().is_idmapped());
        assert!(!self::table().get(24).unwrap().is_idmapped());
    }

    #[test]
    fn reads_the_read_only_super_option() {
        let table = MountTable::parse(b"40 22 0:50 / /media/usb ro,relatime - btrfs /dev/sdb1 ro,ssd\n").unwrap();
        assert!(table.get(40).unwrap().is_read_only_filesystem());
        assert!(!self::table().get(24).unwrap().is_read_only_filesystem());
    }
}
