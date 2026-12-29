use std::collections::HashSet;
use std::time::Duration;

use component::{AsyncIter, Ctx, Error, HttpRequest, JsUrl, Model, OpenResponse, Result, component};
use hmac::{Hmac, KeyInit, Mac};
use js_compat::uri::encode_uri_component;
use js_compat::urls::{JsUrl as Url, UrlSearchParams};
use js_compat::{JsDate, JsValue, json_parse, number_to_string};
use sha2::{Digest, Sha256};

use crate::utils::js::{at, from_js_error, to_number};

const BUCKET_PATH: &str = "/admin/bucket";
const REGION: &str = "rgw";
const SERVICE: &str = "s3";
const UNSIGNED_PAYLOAD: &str = "UNSIGNED-PAYLOAD";
const SIGNED_HEADERS: &str = "host;x-amz-content-sha256;x-amz-date";
const DEFAULT_PAGE_SIZE: f64 = 1000.0;
const MAX_RETRIES: i32 = 10;
const INITIAL_RETRY_MS: f64 = 50.0;

#[derive(Clone, Debug, Model, PartialEq)]
pub struct BucketStats {
    pub bucket: String,
    pub objects: f64,
    pub bytes: f64,
}

#[derive(Clone, Debug, Model)]
pub struct RgwRepositoryOptions {
    pub cluster_code: String,
    pub endpoint: JsUrl,
    pub access_key_id: String,
    pub secret_access_key: String,
}

struct BucketEntry {
    bucket: Option<String>,
    objects: f64,
    bytes: f64,
}

impl BucketEntry {
    fn read(entry: &JsValue) -> Result<Self> {
        if entry.is_nullish() {
            return Err(Error::type_error("Cannot read properties of null (reading 'bucket')"));
        }
        let usage =
            |name| at(entry, &["usage", "rgw.main", name]).filter(|value| !value.is_nullish()).map_or(0.0, to_number);
        Ok(Self {
            bucket: entry.get("bucket").and_then(JsValue::as_str).map(str::to_owned),
            objects: usage("num_objects"),
            bytes: usage("size_actual"),
        })
    }

    fn stats(self) -> BucketStats {
        let bucket = self.bucket.unwrap_or_else(|| "undefined".to_owned());
        BucketStats { bucket, objects: self.objects, bytes: self.bytes }
    }
}

#[component]
pub struct RgwRepository {
    ctx: Ctx,
    cluster_code: String,
    endpoint: Url,
    access_key_id: String,
    secret_access_key: String,
}

#[component]
impl RgwRepository {
    pub fn new(ctx: Ctx, options: RgwRepositoryOptions) -> Result<Self> {
        let RgwRepositoryOptions { cluster_code, endpoint, access_key_id, secret_access_key } = options;
        let endpoint = Url::parse(&endpoint.0).map_err(from_js_error)?;
        Ok(Self { ctx, cluster_code, endpoint, access_key_id, secret_access_key })
    }

    #[js(get)]
    pub fn cluster_code(&self) -> String {
        self.cluster_code.clone()
    }

    pub fn get_bucket_stats(&self) -> AsyncIter<BucketStats> {
        let rgw = self.clone();
        AsyncIter::generate(|yielder| async move {
            for entry in rgw.list_buckets(&[("format", "json"), ("stats", "true")]).await? {
                yielder.emit(BucketEntry::read(&entry)?.stats()).await;
            }
            Ok(())
        })
    }

    /// Some RGW versions ignore `max-entries` and `marker` and return the full listing on every page.
    pub fn get_bucket_stats_stream(&self, page_size: Option<f64>) -> AsyncIter<BucketStats> {
        let rgw = self.clone();
        let page_size = page_size.unwrap_or(DEFAULT_PAGE_SIZE);
        AsyncIter::generate(|yielder| async move {
            let max_entries = number_to_string(page_size);
            let mut seen = HashSet::new();
            let mut marker = None;
            loop {
                let mut query = vec![("format", "json"), ("stats", "true"), ("max-entries", &max_entries)];
                query.extend(marker.as_deref().map(|marker| ("marker", marker)));
                let entries = rgw.list_buckets(&query).await?;
                let is_last_page = entries.is_empty() || (entries.len() as f64) < page_size;
                let mut progressed = false;
                let mut last = None;
                for entry in &entries {
                    let entry = BucketEntry::read(entry)?;
                    last.clone_from(&entry.bucket);
                    if seen.insert(entry.bucket.clone()) {
                        progressed = true;
                        yielder.emit(entry.stats()).await;
                    }
                }
                if is_last_page || !progressed {
                    return Ok(());
                }
                marker = last.filter(|bucket| !bucket.is_empty());
            }
        })
    }

    pub async fn purge_bucket(&self, bucket: &str) -> Result<()> {
        let response = self.send("DELETE", BUCKET_PATH, &[("bucket", bucket), ("purge-objects", "true")]).await?;
        if response.status == 404 {
            return Ok(());
        }
        ensure_ok(response, BUCKET_PATH).await.map(|_| ())
    }

    async fn list_buckets(&self, query: &[(&str, &str)]) -> Result<Vec<JsValue>> {
        match self.admin_request(BUCKET_PATH, query).await? {
            JsValue::Array(entries) => Ok(entries.into_iter().collect()),
            JsValue::String(text) => Ok(text.chars().map(|character| character.to_string().into()).collect()),
            _ => Err(Error::type_error("entries is not iterable")),
        }
    }

    async fn admin_request(&self, path: &str, query: &[(&str, &str)]) -> Result<JsValue> {
        let response = self.send("GET", path, query).await?;
        let response = ensure_ok(response, path).await?;
        json_parse(&text(&response.body.await?)).map_err(from_js_error)
    }

    async fn send(&self, method: &'static str, path: &str, query: &[(&str, &str)]) -> Result<OpenResponse> {
        let mut url = self.endpoint.clone();
        url.set_pathname(path);
        url.set_search(&UrlSearchParams::from_iter(query.iter().copied()).to_string());
        for attempt in 0..MAX_RETRIES {
            let response = self.ctx.http.open(self.sign(method, &url)).await?;
            if response.status < 500 && response.status != 429 {
                return Ok(response);
            }
            self.ctx.clock.sleep(self.retry_delay(attempt)).await;
        }
        self.ctx.http.open(self.sign(method, &url)).await
    }

    fn retry_delay(&self, attempt: i32) -> Duration {
        let mut bytes = [0; 8];
        self.ctx.random.fill(&mut bytes);
        let random = (u64::from_le_bytes(bytes) >> 11) as f64 / (1_u64 << 53) as f64;
        Duration::from_millis(((random * INITIAL_RETRY_MS * 2_f64.powi(attempt)) as u64).max(1))
    }

    fn sign(&self, method: &'static str, url: &Url) -> HttpRequest {
        let at = compact_iso(self.ctx.now());
        let scope = format!("{}/{REGION}/{SERVICE}/aws4_request", &at[..8]);
        let canonical_request = [
            method,
            url.pathname(),
            &canonical_query(url),
            &format!("host:{}\nx-amz-content-sha256:{UNSIGNED_PAYLOAD}\nx-amz-date:{at}\n", url.host()),
            SIGNED_HEADERS,
            UNSIGNED_PAYLOAD,
        ]
        .join("\n");
        let digest = hex::encode(Sha256::digest(canonical_request));
        let signature =
            hex::encode(hmac(&self.signing_key(&at[..8]), &format!("AWS4-HMAC-SHA256\n{at}\n{scope}\n{digest}")));
        let authorization = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={SIGNED_HEADERS}, Signature={signature}",
            self.access_key_id
        );
        HttpRequest {
            method,
            url: url.href().to_owned(),
            headers: vec![
                ("X-Amz-Content-Sha256".to_owned(), UNSIGNED_PAYLOAD.to_owned()),
                ("X-Amz-Date".to_owned(), at),
                ("Authorization".to_owned(), authorization),
            ],
            body: None,
            signal: None,
            follow_redirects: true,
        }
    }

    fn signing_key(&self, date: &str) -> [u8; 32] {
        let secret = format!("AWS4{}", self.secret_access_key);
        [REGION, SERVICE, "aws4_request"].into_iter().fold(hmac(secret.as_bytes(), date), |key, part| hmac(&key, part))
    }
}

fn hmac(key: &[u8], text: &str) -> [u8; 32] {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes keys of any length");
    mac.update(text.as_bytes());
    mac.finalize().into_bytes().into()
}

fn compact_iso(at: JsDate) -> String {
    let iso = at.to_iso_string();
    let seconds = iso.split_once('.').map_or(iso.as_str(), |(seconds, _)| seconds);
    seconds.chars().filter(|character| !matches!(character, '-' | ':')).chain(['Z']).collect()
}

fn encode_rfc3986(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for character in encode_uri_component(text).chars() {
        match character {
            '!' | '\'' | '(' | ')' | '*' => encoded.push_str(&format!("%{:X}", character as u32)),
            _ => encoded.push(character),
        }
    }
    encoded
}

fn canonical_query(url: &Url) -> String {
    let mut pairs: Vec<(String, String)> =
        url.search_params().iter().map(|(key, value)| (encode_rfc3986(key), encode_rfc3986(value))).collect();
    pairs.sort_unstable();
    pairs.iter().map(|(key, value)| format!("{key}={value}")).collect::<Vec<_>>().join("&")
}

fn text(body: &[u8]) -> String {
    const BYTE_ORDER_MARK: &[u8] = b"\xef\xbb\xbf";
    String::from_utf8_lossy(body.strip_prefix(BYTE_ORDER_MARK).unwrap_or(body)).into_owned()
}

async fn ensure_ok(response: OpenResponse, path: &str) -> Result<OpenResponse> {
    if (200..300).contains(&response.status) {
        return Ok(response);
    }
    let OpenResponse { status, status_text: reason, body, .. } = response;
    Err(Error::plain(format!("RGW admin {path} failed: {status} {reason} — {}", text(&body.await?))))
}
