//! Compares `fetch` over TLS and HTTP/2 with that of Node, against servers of Node.

mod support;

use std::error::Error;
use std::path::Path;
use std::process::Stdio;

use host::NativeHttp;
use js_compat::{JsValue, json_parse, stringify};
use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, Issuer, KeyPair};
use time::{Duration, OffsetDateTime};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::time::timeout;

use support::{list, perform, text, without_class};

type Outcome<T> = Result<T, Box<dyn Error>>;

struct Authority {
    issuer: Issuer<'static, KeyPair>,
    pem: String,
}

fn authority(name: &str, parent: Option<&Authority>) -> Outcome<Authority> {
    let mut params = CertificateParams::default();
    params.distinguished_name.push(DnType::CommonName, name);
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let key = KeyPair::generate()?;
    let certificate = match parent {
        Some(parent) => params.signed_by(&key, &parent.issuer)?,
        None => params.self_signed(&key)?,
    };
    Ok(Authority { pem: certificate.pem(), issuer: Issuer::new(params, key) })
}

fn leaf(directory: &Path, file: &str, names: &[&str], by: Option<&Authority>, sent: &[&Authority]) -> Outcome<()> {
    let names = names.iter().map(|name| (*name).to_owned()).collect::<Vec<_>>();
    let mut params = CertificateParams::new(names)?;
    params.distinguished_name.push(DnType::CommonName, "localhost");
    let now = OffsetDateTime::now_utc();
    let days = match file {
        "expired" => (-20, -10),
        "future" => (10, 20),
        _ => (-10, 10),
    };
    (params.not_before, params.not_after) = (now + Duration::days(days.0), now + Duration::days(days.1));
    let key = KeyPair::generate()?;
    let certificate = match by {
        Some(authority) => params.signed_by(&key, &authority.issuer)?,
        None => params.self_signed(&key)?,
    };
    let chain = sent.iter().fold(certificate.pem(), |chain, authority| chain + &authority.pem);
    std::fs::write(directory.join(format!("{file}.pem")), chain)?;
    std::fs::write(directory.join(format!("{file}.key")), key.serialize_pem())?;
    Ok(())
}

fn certificates(directory: &Path) -> Outcome<()> {
    let trusted = authority("trusted", None)?;
    let unknown = authority("unknown", None)?;
    let between = authority("between", Some(&unknown))?;
    std::fs::write(directory.join("root.pem"), &trusted.pem)?;
    for file in ["good", "expired", "future"] {
        leaf(directory, file, &["localhost"], Some(&trusted), &[])?;
    }
    leaf(directory, "name", &["other.test", "*.third.test", "10.0.0.1"], Some(&trusted), &[])?;
    leaf(directory, "address", &["127.0.0.1"], Some(&trusted), &[])?;
    leaf(directory, "self", &["localhost"], None, &[])?;
    leaf(directory, "leaf", &["localhost"], Some(&unknown), &[])?;
    leaf(directory, "partial", &["localhost"], Some(&between), &[&between])?;
    leaf(directory, "chain", &["localhost"], Some(&unknown), &[&unknown])
}

async fn node(directory: &Path) -> Outcome<(Child, JsValue)> {
    let mut child = Command::new("node")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/oracle/secure.mjs"))
        .arg(directory)
        .env("NODE_EXTRA_CA_CERTS", directory.join("root.pem"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().ok_or("no output")?).read_line(&mut line).await?;
    Ok((child, json_parse(&line)?))
}

fn renamed(text: String, ports: &JsValue, rename: impl Fn(&str, &str) -> (String, String)) -> String {
    let ports = ports.as_object().into_iter().flat_map(|ports| ports.iter());
    ports.fold(text, |text, (name, port)| {
        let (from, to) = rename(&format!("{{{name}}}"), &js_compat::number_to_string(port.as_f64().unwrap()));
        text.replace(&from, &to)
    })
}

/// Leaves out what is different every time, and how many bytes HTTP/2 needs, which depends on the library.
fn anonymous(outcome: &str, ports: &JsValue) -> String {
    let named = renamed(outcome.to_owned(), ports, |name, port| (format!(":{port}"), format!(":{name}")));
    let named = renamed(named, ports, |name, port| (format!("\"{port}\""), format!("\"{name}\"")));
    ["\"localPort\":", "\"bytesWritten\":", "\"bytesRead\":", "[\"date\",\""].iter().fold(named, |text, key| {
        let mut parts = text.split(key);
        let first = parts.next().unwrap_or_default().to_owned();
        parts.fold(first, |text, part| {
            text + key + part.trim_start_matches(|c: char| c.is_ascii_alphanumeric() || ", :".contains(c))
        })
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn secure_requests_end_as_those_of_node() -> Outcome<()> {
    let directory = tempfile::tempdir()?;
    certificates(directory.path())?;
    let (_servers, oracle) = node(directory.path()).await?;
    let client = NativeHttp::trusting(Some(&directory.path().join("root.pem")));
    let (own, ports) = (oracle.get("own").unwrap(), oracle.get("ports").unwrap());
    let mut different = Vec::new();
    for (case, expected) in list(oracle.get("cases")).iter().zip(list(oracle.get("outcomes"))) {
        let request = renamed(stringify(case).unwrap(), ports, |name, port| (name.to_owned(), port.to_owned()));
        let patience = std::time::Duration::from_secs(10);
        let actual = timeout(patience, perform(&client, json_parse(&request)?)).await.unwrap_or("hangs".into());
        let actual = anonymous(&stringify(&actual).unwrap(), ports);
        let expected = anonymous(&without_class(&expected), own);
        if expected != actual {
            let name = text(case, "name").unwrap();
            different.push(format!("{name}\n  expected {expected:.700}\n    actual {actual:.700}"));
        }
    }
    assert!(different.is_empty(), "{} differ\n{}", different.len(), different.join("\n"));
    Ok(())
}
