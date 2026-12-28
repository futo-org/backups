use std::fmt;
use std::path::Path;
use std::sync::Arc;

use component::Error;
use js_compat::JsValue;
use rustls::client::WebPkiServerVerifier;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{
    CertificateError, ClientConfig, DigitallySignedStruct, OtherError, RootCertStore, SignatureScheme, crypto,
};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use x509_parser::extensions::GeneralName;
use x509_parser::parse_x509_certificate;

use crate::system_error::stream_error;

/// Trusts the roots of Mozilla, which Node bundles too, and those of a file if there is one.
pub fn connector(extra: Option<&Path>) -> TlsConnector {
    let mut roots = RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    if let Some(certificates) = extra.and_then(|path| CertificateDer::pem_file_iter(path).ok()) {
        roots.add_parsable_certificates(certificates.flatten());
    }
    let provider = Arc::new(crypto::aws_lc_rs::default_provider());
    let verifier = WebPkiServerVerifier::builder_with_provider(roots.into(), provider.clone());
    let verifier = verifier.build().expect("the bundled roots are not empty");
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("the provider supports the default versions");
    let mut config =
        config.dangerous().with_custom_certificate_verifier(Arc::new(NamedReasons(verifier))).with_no_client_auth();
    config.alpn_protocols = vec![b"http/1.1".to_vec(), b"h2".to_vec()];
    Arc::new(config).into()
}

const SELF_SIGNED: &str =
    "self-signed certificate; if the root CA is installed locally, try running Node.js with --use-system-ca";
const NOT_VERIFIED: &str = "unable to verify the first certificate; if the root CA is installed locally, try running \
                            Node.js with --use-system-ca";

pub fn speaks_http2(stream: &TlsStream<TcpStream>) -> bool {
    stream.get_ref().1.alpn_protocol() == Some(b"h2")
}

pub async fn secure(
    connector: &TlsConnector,
    stream: TcpStream,
    host: &str,
    port: u16,
) -> Result<TlsStream<TcpStream>, Error> {
    let bare = host.trim_start_matches('[').trim_end_matches(']').to_owned();
    let name = ServerName::try_from(bare).map_err(|error| Error::plain(error.to_string()))?;
    connector.connect(name, stream).await.map_err(|error| handshake_error(&error, host, port))
}

fn handshake_error(error: &std::io::Error, host: &str, port: u16) -> Error {
    let reason = error.get_ref().and_then(|inner| inner.downcast_ref::<rustls::Error>());
    match reason {
        Some(rustls::Error::InvalidCertificate(CertificateError::Other(OtherError(rejected)))) => {
            match rejected.downcast_ref::<Rejected>() {
                Some(rejected) => rejected.describe(host),
                None => Error::plain(rejected.to_string()),
            }
        }
        Some(reason) => Error::plain(reason.to_string()).with_code("EPROTO").with_field("code", "EPROTO"),
        None if matches!(error.kind(), std::io::ErrorKind::UnexpectedEof) => {
            Error::plain("Client network socket disconnected before secure TLS connection was established")
                .with_code("ECONNRESET")
                .with_field("code", "ECONNRESET")
                .with_field("path", JsValue::Undefined)
                .with_field("host", host)
                .with_field("port", port.to_string())
                .with_field("localAddress", JsValue::Undefined)
        }
        None => stream_error(error, "read"),
    }
}

/// Why Node would refuse a certificate.
#[derive(Debug)]
enum Rejected {
    Chain { message: &'static str, code: &'static str },
    Name { alternatives: Option<String> },
}

impl fmt::Display for Rejected {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{self:?}")
    }
}

impl std::error::Error for Rejected {}

impl Rejected {
    fn describe(&self, host: &str) -> Error {
        match self {
            Self::Chain { message, code } => Error::plain(*message).with_code(*code).with_field("code", *code),
            Self::Name { alternatives } => {
                let reason = match alternatives {
                    Some(names) if host.parse::<std::net::IpAddr>().is_ok() => {
                        format!("IP: {host} is not in the cert's list: {names}")
                    }
                    Some(names) => format!("Host: {host}. is not in the cert's altnames: {names}"),
                    None => "Cert does not contain a DNS name".to_owned(),
                };
                Error::plain(format!("Hostname/IP does not match certificate's altnames: {reason}"))
                    .with_code("ERR_TLS_CERT_ALTNAME_INVALID")
                    .with_field("code", "ERR_TLS_CERT_ALTNAME_INVALID")
                    .with_field("reason", reason)
                    .with_field("host", host)
            }
        }
    }
}

/// Checks certificates as rustls does and tells what is wrong as OpenSSL does.
#[derive(Debug)]
struct NamedReasons(Arc<WebPkiServerVerifier>);

fn alternatives(certificate: &CertificateDer<'_>, is_ip: bool) -> Option<String> {
    let (_, certificate) = parse_x509_certificate(certificate).ok()?;
    let names = &certificate.subject_alternative_name().ok()??.value.general_names;
    let described = names.iter().filter_map(|name| match name {
        GeneralName::DNSName(name) if !is_ip => Some(format!("DNS:{name}")),
        GeneralName::IPAddress(bytes) => {
            let ip = match bytes.len() {
                4 => <[u8; 4]>::try_from(*bytes).ok()?.into(),
                _ => std::net::IpAddr::from(<[u8; 16]>::try_from(*bytes).ok()?),
            };
            Some(if is_ip { ip.to_string() } else { format!("IP Address:{ip}") })
        }
        _ => None,
    });
    Some(described.collect::<Vec<_>>().join(", "))
}

fn is_self_signed(certificate: &CertificateDer<'_>) -> bool {
    parse_x509_certificate(certificate).is_ok_and(|(_, certificate)| certificate.issuer() == certificate.subject())
}

fn untrusted(leaf: &CertificateDer<'_>, others: &[CertificateDer<'_>]) -> Rejected {
    let (message, code) = if is_self_signed(leaf) {
        (SELF_SIGNED, "DEPTH_ZERO_SELF_SIGNED_CERT")
    } else if others.iter().any(is_self_signed) {
        ("self-signed certificate in certificate chain", "SELF_SIGNED_CERT_IN_CHAIN")
    } else if others.is_empty() {
        (NOT_VERIFIED, "UNABLE_TO_VERIFY_LEAF_SIGNATURE")
    } else {
        ("unable to get local issuer certificate", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY")
    };
    Rejected::Chain { message, code }
}

impl ServerCertVerifier for NamedReasons {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let checked = self.0.verify_server_cert(end_entity, intermediates, server_name, ocsp_response, now);
        checked.map_err(|error| {
            let rejected = match &error {
                rustls::Error::InvalidCertificate(reason) => match reason {
                    CertificateError::Expired | CertificateError::ExpiredContext { .. } => {
                        Rejected::Chain { message: "certificate has expired", code: "CERT_HAS_EXPIRED" }
                    }
                    CertificateError::NotValidYet | CertificateError::NotValidYetContext { .. } => {
                        Rejected::Chain { message: "certificate is not yet valid", code: "CERT_NOT_YET_VALID" }
                    }
                    CertificateError::UnknownIssuer => untrusted(end_entity, intermediates),
                    CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. } => {
                        let is_ip = matches!(server_name, ServerName::IpAddress(_));
                        Rejected::Name { alternatives: alternatives(end_entity, is_ip) }
                    }
                    _ => return error,
                },
                _ => return error,
            };
            CertificateError::Other(OtherError(Arc::new(rejected))).into()
        })
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.0.verify_tls12_signature(message, certificate, signature)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.0.verify_tls13_signature(message, certificate, signature)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.supported_verify_schemes()
    }
}
