use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockKind {
    LogicalVolume,
    EncryptedLogicalVolume,
    Plain,
}

pub fn classify(sys: &Path, major: u32, minor: u32) -> BlockKind {
    let device = sys.join("dev/block").join(format!("{major}:{minor}"));
    let uuid = dm_uuid(&device);
    if uuid.starts_with("LVM-") {
        return BlockKind::LogicalVolume;
    }
    if uuid.starts_with("CRYPT-") && slaves_are_logical_volumes(sys, &device) {
        return BlockKind::EncryptedLogicalVolume;
    }
    BlockKind::Plain
}

fn dm_uuid(device: &Path) -> String {
    std::fs::read_to_string(device.join("dm/uuid")).map(|uuid| uuid.trim().to_owned()).unwrap_or_default()
}

fn slaves_are_logical_volumes(sys: &Path, device: &Path) -> bool {
    let Ok(slaves) = std::fs::read_dir(device.join("slaves")) else {
        return false;
    };
    slaves.flatten().any(|slave| dm_uuid(&sys.join("class/block").join(slave.file_name())).starts_with("LVM-"))
}

pub fn devname(sys: &Path, major: u32, minor: u32) -> Option<String> {
    let uevent = std::fs::read_to_string(sys.join("dev/block").join(format!("{major}:{minor}/uevent"))).ok()?;
    uevent.lines().find_map(|line| line.strip_prefix("DEVNAME=")).map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    struct FakeSys(PathBuf);

    impl FakeSys {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("futo-helper-sys-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).unwrap();
            Self(root)
        }

        fn device(&self, number: &str, name: &str, uuid: Option<&str>, slaves: &[&str]) {
            let device = self.0.join("dev/block").join(number);
            fs::create_dir_all(device.join("slaves")).unwrap();
            fs::write(device.join("uevent"), format!("MAJOR=253\nDEVNAME={name}\n")).unwrap();
            if let Some(uuid) = uuid {
                fs::create_dir_all(device.join("dm")).unwrap();
                fs::write(device.join("dm/uuid"), format!("{uuid}\n")).unwrap();
            }
            for slave in slaves {
                fs::create_dir_all(device.join("slaves").join(slave)).unwrap();
            }
            let class = self.0.join("class/block").join(name);
            fs::create_dir_all(&class).unwrap();
            if let Some(uuid) = uuid {
                fs::create_dir_all(class.join("dm")).unwrap();
                fs::write(class.join("dm/uuid"), uuid).unwrap();
            }
        }
    }

    impl Drop for FakeSys {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn classifies_device_mapper_devices() {
        let sys = FakeSys::new("classify");
        sys.device("253:0", "dm-0", Some("LVM-abcdef"), &[]);
        sys.device("253:1", "dm-1", Some("CRYPT-LUKS2-1234-luks"), &["dm-0"]);
        sys.device("253:2", "dm-2", Some("CRYPT-LUKS2-5678-luks"), &["nvme0n1p3"]);
        sys.device("259:3", "nvme0n1p3", None, &[]);

        let cases = [
            ((253, 0), BlockKind::LogicalVolume),
            ((253, 1), BlockKind::EncryptedLogicalVolume),
            ((253, 2), BlockKind::Plain),
            ((259, 3), BlockKind::Plain),
            ((8, 1), BlockKind::Plain),
        ];
        for ((major, minor), expected) in cases {
            assert_eq!(classify(&sys.0, major, minor), expected, "{major}:{minor}");
        }
    }

    #[test]
    fn reads_the_device_name() {
        let sys = FakeSys::new("devname");
        sys.device("253:4", "dm-4", Some("LVM-x"), &[]);
        assert_eq!(devname(&sys.0, 253, 4).as_deref(), Some("dm-4"));
        assert_eq!(devname(&sys.0, 253, 9), None);
    }
}
