use serde::Deserialize;

use crate::constants::{LVM_NAME_MAX, LVM_SUFFIX, LVM_TAG};
use crate::tool;

#[derive(Clone, Debug, PartialEq)]
pub struct LogicalVolume {
    pub vg: String,
    pub name: String,
    pub segtype: String,
    pub pool: String,
    pub data_percent: Option<f64>,
    pub metadata_percent: Option<f64>,
    pub major: Option<u32>,
    pub minor: Option<u32>,
    pub tags: Vec<String>,
}

impl LogicalVolume {
    pub fn is_thin(&self) -> bool {
        self.segtype == "thin"
    }
}

#[derive(Deserialize)]
struct Report {
    report: Vec<ReportSection>,
}

#[derive(Deserialize)]
struct ReportSection {
    #[serde(default)]
    lv: Vec<RawVolume>,
}

#[derive(Deserialize)]
struct RawVolume {
    vg_name: String,
    lv_name: String,
    #[serde(default)]
    segtype: String,
    #[serde(default)]
    pool_lv: String,
    #[serde(default)]
    data_percent: String,
    #[serde(default)]
    metadata_percent: String,
    #[serde(default)]
    lv_kernel_major: String,
    #[serde(default)]
    lv_kernel_minor: String,
    #[serde(default)]
    lv_tags: String,
}

const FIELDS: &str =
    "vg_name,lv_name,segtype,pool_lv,data_percent,metadata_percent,lv_kernel_major,lv_kernel_minor,lv_tags";

pub fn parse_report(json: &str) -> Result<Vec<LogicalVolume>, String> {
    let report: Report = serde_json::from_str(json).map_err(|error| format!("unreadable lvs report: {error}"))?;
    Ok(report
        .report
        .into_iter()
        .flat_map(|section| section.lv)
        .map(|raw| LogicalVolume {
            pool: raw.pool_lv.trim_matches(|c| c == '[' || c == ']').to_owned(),
            data_percent: raw.data_percent.parse().ok(),
            metadata_percent: raw.metadata_percent.parse().ok(),
            major: raw.lv_kernel_major.parse().ok(),
            minor: raw.lv_kernel_minor.parse().ok(),
            tags: raw.lv_tags.split(',').filter(|tag| !tag.is_empty()).map(str::to_owned).collect(),
            vg: raw.vg_name,
            name: raw.lv_name,
            segtype: raw.segtype,
        })
        .collect())
}

#[derive(Clone, Debug, PartialEq)]
pub enum ThinCheck {
    Ready { vg: String, lv: String },
    Thick,
    PoolFull { pool: String, percent: f64 },
}

pub fn check_thin(volumes: &[LogicalVolume], major: u32, minor: u32, threshold: f64) -> Result<ThinCheck, String> {
    let volume = volumes
        .iter()
        .find(|volume| volume.major == Some(major) && volume.minor == Some(minor))
        .ok_or_else(|| format!("no logical volume for device {major}:{minor}"))?;
    if !volume.is_thin() {
        return Ok(ThinCheck::Thick);
    }

    let pool = volumes
        .iter()
        .find(|pool| pool.vg == volume.vg && pool.name == volume.pool)
        .ok_or_else(|| format!("thin pool {}/{} not found", volume.vg, volume.pool))?;
    let usage = |percent: Option<f64>, metric| {
        percent
            .filter(|percent| percent.is_finite())
            .ok_or_else(|| format!("thin pool {}/{} has no {metric} usage reading", pool.vg, pool.name))
    };
    let fullest = usage(pool.data_percent, "data")?.max(usage(pool.metadata_percent, "metadata")?);
    if fullest >= threshold {
        return Ok(ThinCheck::PoolFull { pool: format!("{}/{}", pool.vg, pool.name), percent: fullest });
    }
    Ok(ThinCheck::Ready { vg: volume.vg.clone(), lv: volume.name.clone() })
}

pub fn snapshot_name(lv: &str, job: &str) -> String {
    let keep = LVM_NAME_MAX - LVM_SUFFIX.len() - job.len();
    if lv.len() <= keep {
        return format!("{lv}{LVM_SUFFIX}{job}");
    }
    let digest =
        lv.bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3));
    let digest = format!("{digest:016x}");
    let origin: String = lv.chars().take(keep - digest.len() - 1).collect();
    format!("{origin}-{digest}{LVM_SUFFIX}{job}")
}

pub fn is_job_snapshot(name: &str, job: &str) -> bool {
    name.ends_with(&format!("{LVM_SUFFIX}{job}"))
}

pub fn list() -> Result<Vec<LogicalVolume>, String> {
    parse_report(&tool::run("lvs", &["--reportformat", "json", "-o", FIELDS])?)
}

pub fn get(vg: &str, lv: &str) -> Result<Option<LogicalVolume>, String> {
    let volumes = parse_report(&tool::run("lvs", &["--reportformat", "json", "-o", FIELDS, vg])?)?;
    Ok(volumes.into_iter().find(|volume| volume.vg == vg && volume.name == lv))
}

pub fn create_snapshot(vg: &str, lv: &str, name: &str) -> Result<(), String> {
    let origin = format!("{vg}/{lv}");
    tool::run("lvcreate", &["--type", "thin", "-s", "-n", name, "--addtag", LVM_TAG, "-K", &origin]).map(drop)
}

pub fn remove(vg: &str, name: &str) -> Result<(), String> {
    tool::run("lvremove", &["-y", &format!("{vg}/{name}")]).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPORT: &str = r#"{
      "report": [{
        "lv": [
          {"vg_name":"vg0", "lv_name":"pool", "segtype":"thin-pool", "pool_lv":"", "data_percent":"41.20", "metadata_percent":"12.01", "lv_kernel_major":"253", "lv_kernel_minor":"2", "lv_tags":""},
          {"vg_name":"vg0", "lv_name":"home", "segtype":"thin", "pool_lv":"pool", "data_percent":"30.00", "metadata_percent":"", "lv_kernel_major":"253", "lv_kernel_minor":"3", "lv_tags":""},
          {"vg_name":"vg0", "lv_name":"full", "segtype":"thin", "pool_lv":"[fullpool]", "data_percent":"5.00", "metadata_percent":"", "lv_kernel_major":"253", "lv_kernel_minor":"5", "lv_tags":""},
          {"vg_name":"vg0", "lv_name":"fullpool", "segtype":"thin-pool", "pool_lv":"", "data_percent":"10.00", "metadata_percent":"71.50", "lv_kernel_major":"253", "lv_kernel_minor":"6", "lv_tags":""},
          {"vg_name":"vg0", "lv_name":"root", "segtype":"linear", "pool_lv":"", "data_percent":"", "metadata_percent":"", "lv_kernel_major":"253", "lv_kernel_minor":"1", "lv_tags":""},
          {"vg_name":"vg0", "lv_name":"home_futo_0123456789abcdef", "segtype":"thin", "pool_lv":"pool", "data_percent":"30.00", "metadata_percent":"", "lv_kernel_major":"-1", "lv_kernel_minor":"-1", "lv_tags":"futo-backups,other"}
        ]
      }],
      "log": []
    }"#;

    #[test]
    fn parses_the_json_report() {
        let volumes = parse_report(REPORT).unwrap();
        assert_eq!(volumes.len(), 6);
        assert_eq!(volumes[1].pool, "pool");
        assert_eq!(volumes[2].pool, "fullpool");
        assert_eq!(volumes[0].data_percent, Some(41.2));
        assert_eq!(volumes[1].metadata_percent, None);
        assert_eq!(volumes[5].major, None);
        assert_eq!(volumes[5].tags, vec!["futo-backups", "other"]);
    }

    #[test]
    fn checks_thin_volumes_and_pool_usage() {
        let volumes = parse_report(REPORT).unwrap();
        let cases = [
            ((253, 3), Ok(ThinCheck::Ready { vg: "vg0".into(), lv: "home".into() })),
            ((253, 1), Ok(ThinCheck::Thick)),
            ((253, 5), Ok(ThinCheck::PoolFull { pool: "vg0/fullpool".into(), percent: 71.5 })),
            ((253, 9), Err("no logical volume for device 253:9".to_owned())),
        ];
        for ((major, minor), expected) in cases {
            assert_eq!(check_thin(&volumes, major, minor, 70.0), expected, "{major}:{minor}");
        }
    }

    #[test]
    fn rejects_unavailable_thin_pool_usage() {
        for (original, missing) in [("41.20", ""), ("12.01", "unavailable"), ("41.20", "NaN")] {
            let volumes = parse_report(&REPORT.replace(original, missing)).unwrap();
            assert!(check_thin(&volumes, 253, 3, 70.0).is_err(), "accepted {missing:?} in place of {original}");
        }
    }

    #[test]
    fn names_snapshots_after_the_origin_and_job() {
        assert_eq!(snapshot_name("home", "0123456789abcdef"), "home_futo_0123456789abcdef");
        let long = snapshot_name(&"x".repeat(127), "0123456789abcdef");
        let sibling = snapshot_name(&format!("{}y", "x".repeat(126)), "0123456789abcdef");
        assert_eq!(long.len(), LVM_NAME_MAX);
        assert_eq!(sibling.len(), LVM_NAME_MAX);
        assert_ne!(long, sibling);
        assert!(is_job_snapshot(&long, "0123456789abcdef"));
        assert!(!is_job_snapshot("home_futo_fedcba9876543210", "0123456789abcdef"));
        assert!(!is_job_snapshot("home", "0123456789abcdef"));
    }
}
