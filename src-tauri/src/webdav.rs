use crate::merge::{items_business_equal, stores_business_equal, strip_deleted, three_way_merge};
use crate::models::{
    now_utc_iso, parse_utc, CompletedArchiveData, SyncResult, TodoItem, TodoStoreData,
    WebDavConfig, WebDavSyncState,
};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use regex::Regex;
use reqwest::{Client, Method, StatusCode};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::OnceLock;
use std::time::Duration;

const PROPFIND_BODY: &str = r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>"#;

pub struct SyncOutcome {
    pub store: TodoStoreData,
    pub result: SyncResult,
    pub sync_state: WebDavSyncState,
    pub skipped_no_change: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum RemoteDirProbe {
    DirMissing,
    Listed {
        hot_fp: Option<String>,
        cold_fp: Option<String>,
    },
    Unsupported,
}

fn build_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("QuickTodo/1.8.7")
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {}", e))
}

fn normalize_base(server_url: &str) -> Result<String, String> {
    let trimmed = server_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("请先填写 WebDAV 服务器地址".to_string());
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("WebDAV 地址必须以 http:// 或 https:// 开头".to_string());
    }
    Ok(trimmed.to_string())
}

fn join_remote_dir(base: &str, remote_dir: &str) -> String {
    let clean_dir = remote_dir.trim().trim_matches('/');
    if clean_dir.is_empty() {
        base.to_string()
    } else {
        format!("{}/{}", base, clean_dir)
    }
}

fn format_http_error(status: StatusCode, action: &str) -> String {
    match status {
        StatusCode::UNAUTHORIZED => {
            format!("{}失败 (401)：用户名或密码错误（坚果云请使用“第三方应用密码”）", action)
        }
        StatusCode::FORBIDDEN => format!("{}失败 (403)：无权限访问该目录", action),
        StatusCode::NOT_FOUND => format!("{}失败 (404)：远程路径不存在，请检查服务器地址", action),
        StatusCode::TOO_MANY_REQUESTS => {
            format!("{}失败 (429)：请求过于频繁，请稍后再试", action)
        }
        StatusCode::SERVICE_UNAVAILABLE => {
            format!("{}失败 (503)：服务器限流或账户月流量已耗尽（坚果云免费版每月 1GB 上传 / 3GB 下载）", action)
        }
        _ => format!("{}失败 (HTTP {})", action, status.as_u16()),
    }
}

fn is_gzip_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == 0x1F && bytes[1] == 0x8B
}

fn decode_maybe_gzip(bytes: &[u8]) -> Result<(String, bool), String> {
    if is_gzip_bytes(bytes) {
        let mut decoder = GzDecoder::new(bytes);
        let mut out = String::new();
        decoder
            .read_to_string(&mut out)
            .map_err(|e| format!("解压远程 gzip 数据失败: {}", e))?;
        Ok((out, true))
    } else {
        let text = String::from_utf8(bytes.to_vec())
            .map_err(|e| format!("远程文件 UTF-8 编码异常: {}", e))?;
        Ok((text, false))
    }
}

fn encode_gzip(text: &str) -> Result<Vec<u8>, String> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(text.as_bytes())
        .map_err(|e| format!("压缩同步数据失败: {}", e))?;
    encoder
        .finish()
        .map_err(|e| format!("完成压缩同步数据失败: {}", e))
}

fn clean_xml_text(raw: &str) -> String {
    raw.replace("&quot;", "\"")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .trim()
        .trim_matches('"')
        .to_string()
}

fn extract_xml_tag(block: &str, tag: &str) -> Option<String> {
    let pattern = format!(
        r"(?is)<(?:[a-z0-9_-]+:)?{}\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?{}>",
        tag, tag
    );
    let re = Regex::new(&pattern).ok()?;
    let cap = re.captures(block)?;
    let val = clean_xml_text(cap.get(1)?.as_str());
    if val.is_empty() {
        None
    } else {
        Some(val)
    }
}

fn build_fingerprint(
    etag: Option<String>,
    last_modified: Option<String>,
    content_length: Option<String>,
) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    if let Some(e) = etag.filter(|s| !s.is_empty()) {
        parts.push(format!("e={}", e));
    }
    if let Some(lm) = last_modified.filter(|s| !s.is_empty()) {
        parts.push(format!("lm={}", lm));
    }
    if let Some(len) = content_length.filter(|s| !s.is_empty() && s != "0") {
        parts.push(format!("len={}", len));
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("|"))
    }
}

fn parse_propfind_listing(xml: &str) -> (Option<String>, Option<String>) {
    static RESPONSE_RE: OnceLock<Regex> = OnceLock::new();
    let re = RESPONSE_RE.get_or_init(|| {
        Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?response\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?response>")
            .expect("valid propfind response regex")
    });

    let mut hot_fp: Option<String> = None;
    let mut cold_fp: Option<String> = None;

    for cap in re.captures_iter(xml) {
        let Some(block) = cap.get(1).map(|m| m.as_str()) else {
            continue;
        };
        let Some(href) = extract_xml_tag(block, "href") else {
            continue;
        };
        let clean_href = href.trim_end_matches('/');
        let file_name = clean_href.rsplit('/').next().unwrap_or(clean_href);
        if file_name != "todos.json" && file_name != "completed.json" {
            continue;
        }

        let fp = build_fingerprint(
            extract_xml_tag(block, "getetag"),
            extract_xml_tag(block, "getlastmodified"),
            extract_xml_tag(block, "getcontentlength"),
        )
        .unwrap_or_else(|| "exists".to_string());

        if file_name == "todos.json" {
            hot_fp = Some(fp);
        } else {
            cold_fp = Some(fp);
        }
    }

    (hot_fp, cold_fp)
}

/// Splits a full store into:
/// - Hot payload: active (incomplete) todos + all medications (`todos.json`)
/// - Cold payload: completed todos (`completed.json`)
fn split_hot_cold(store: &TodoStoreData) -> (TodoStoreData, Vec<TodoItem>) {
    let mut active_items: Vec<TodoItem> = Vec::new();
    let mut completed_items: Vec<TodoItem> = Vec::new();
    for item in &store.items {
        if item.is_deleted {
            continue;
        }
        if item.is_completed {
            completed_items.push(item.clone());
        } else {
            active_items.push(item.clone());
        }
    }

    let hot = TodoStoreData {
        schema_version: store.schema_version,
        last_modified: store.last_modified.clone(),
        last_md_hash: store.last_md_hash.clone(),
        items: active_items,
        medications: store.medications.clone(),
    };
    (hot, completed_items)
}

fn ts_newer(a: &str, b: &str) -> bool {
    match (parse_utc(a), parse_utc(b)) {
        (Some(da), Some(db)) => da > db,
        _ => a > b,
    }
}

/// Recombines remote hot (`todos.json`) and cold (`completed.json`) into one unified store
/// for standard three-way merge. Deduplicates any ID present in both files by newer `updated_at`.
fn combine_hot_cold(
    hot: Option<TodoStoreData>,
    cold: Vec<TodoItem>,
) -> Option<TodoStoreData> {
    if hot.is_none() && cold.is_empty() {
        return None;
    }

    let mut base = hot.unwrap_or_default();
    if cold.is_empty() {
        return Some(base);
    }

    let mut by_id: HashMap<String, TodoItem> = HashMap::with_capacity(base.items.len() + cold.len());
    for item in base.items.drain(..) {
        by_id.insert(item.id.clone(), item);
    }
    for item in cold {
        match by_id.get(&item.id) {
            Some(existing) if !ts_newer(&item.updated_at, &existing.updated_at) => {}
            _ => {
                by_id.insert(item.id.clone(), item);
            }
        }
    }
    base.items = by_id.into_values().collect();
    Some(base)
}

async fn probe_remote_dir(
    client: &Client,
    cfg: &WebDavConfig,
    dir_url: &str,
) -> Result<RemoteDirProbe, String> {
    let propfind = Method::from_bytes(b"PROPFIND").map_err(|e| e.to_string())?;
    let resp = client
        .request(propfind, &format!("{}/", dir_url))
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Depth", "1")
        .header("Content-Type", "application/xml; charset=utf-8")
        .body(PROPFIND_BODY)
        .send()
        .await
        .map_err(|e| format!("连接 WebDAV 检查远程状态失败: {}", e))?;

    let status = resp.status();
    if status == StatusCode::NOT_FOUND {
        return Ok(RemoteDirProbe::DirMissing);
    }
    if status == StatusCode::UNAUTHORIZED
        || status == StatusCode::FORBIDDEN
        || status == StatusCode::TOO_MANY_REQUESTS
        || status == StatusCode::SERVICE_UNAVAILABLE
    {
        return Err(format_http_error(status, "检查远程目录"));
    }
    if status == StatusCode::MULTI_STATUS || status.is_success() {
        let xml = resp
            .text()
            .await
            .map_err(|e| format!("读取远程目录信息失败: {}", e))?;
        let (hot_fp, cold_fp) = parse_propfind_listing(&xml);
        return Ok(RemoteDirProbe::Listed { hot_fp, cold_fp });
    }

    Ok(RemoteDirProbe::Unsupported)
}

async fn head_file_fingerprint(
    client: &Client,
    cfg: &WebDavConfig,
    url: &str,
) -> Option<Option<String>> {
    let resp = client
        .head(url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .send()
        .await
        .ok()?;

    if resp.status() == StatusCode::NOT_FOUND {
        return Some(None);
    }
    if !resp.status().is_success() {
        return None;
    }

    let etag = resp
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .map(clean_xml_text);
    let last_modified = resp
        .headers()
        .get("last-modified")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string());
    let content_length = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string());

    build_fingerprint(etag, last_modified, content_length).map(Some)
}

async fn ensure_remote_dir(client: &Client, cfg: &WebDavConfig) -> Result<String, String> {
    let base = normalize_base(&cfg.server_url)?;
    let clean_dir = cfg.remote_dir.trim().trim_matches('/');
    if clean_dir.is_empty() {
        return Ok(base);
    }

    let mkcol = Method::from_bytes(b"MKCOL").map_err(|e| e.to_string())?;
    let mut current = base.clone();

    for segment in clean_dir.split('/').filter(|s| !s.is_empty()) {
        current = format!("{}/{}", current, segment);
        let resp = client
            .request(mkcol.clone(), &format!("{}/", current))
            .basic_auth(&cfg.username, Some(&cfg.password))
            .send()
            .await
            .map_err(|e| format!("连接 WebDAV 创建目录失败: {}", e))?;

        let status = resp.status();
        // 201 Created, 405 Method Not Allowed (already exists), 301/302/409 (exists on some servers)
        if status.is_success()
            || status == StatusCode::METHOD_NOT_ALLOWED
            || status == StatusCode::MOVED_PERMANENTLY
            || status == StatusCode::FOUND
            || status == StatusCode::CONFLICT
        {
            continue;
        }
        return Err(format_http_error(status, "创建远程目录"));
    }

    Ok(current)
}

async fn get_remote_payload(
    client: &Client,
    cfg: &WebDavConfig,
    url: &str,
) -> Result<Option<(String, bool)>, String> {
    let resp = client
        .get(url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .send()
        .await
        .map_err(|e| format!("下载远程文件失败: {}", e))?;

    if resp.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(format_http_error(resp.status(), "下载远程文件"));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取远程内容失败: {}", e))?;
    if bytes.is_empty() {
        return Ok(None);
    }
    let decoded = decode_maybe_gzip(&bytes)?;
    Ok(Some(decoded))
}

async fn put_remote_gzip(
    client: &Client,
    cfg: &WebDavConfig,
    url: &str,
    json_text: &str,
) -> Result<(), String> {
    let compressed = encode_gzip(json_text)?;
    let resp = client
        .put(url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Content-Type", "application/gzip")
        .body(compressed)
        .send()
        .await
        .map_err(|e| format!("上传远程文件失败: {}", e))?;

    if !resp.status().is_success() {
        return Err(format_http_error(resp.status(), "上传远程文件"));
    }
    Ok(())
}

fn format_counts_suffix(store: &TodoStoreData) -> String {
    let active_count = store.items.iter().filter(|i| !i.is_deleted).count();
    let med_count = store.medications.len();
    if med_count > 0 {
        format!("{} 条任务、{} 种药品", active_count, med_count)
    } else {
        format!("{} 条任务", active_count)
    }
}

pub async fn test_connection(cfg: &WebDavConfig) -> Result<String, String> {
    let client = build_client()?;
    let base = normalize_base(&cfg.server_url)?;
    let propfind = Method::from_bytes(b"PROPFIND").map_err(|e| e.to_string())?;

    let resp = client
        .request(propfind, &format!("{}/", base))
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Depth", "0")
        .send()
        .await
        .map_err(|e| format!("无法连接到服务器: {}", e))?;

    let status = resp.status();
    if status == StatusCode::UNAUTHORIZED
        || status == StatusCode::FORBIDDEN
        || status == StatusCode::TOO_MANY_REQUESTS
        || status == StatusCode::SERVICE_UNAVAILABLE
    {
        return Err(format_http_error(status, "鉴权"));
    }
    if !status.is_success() && status != StatusCode::MULTI_STATUS {
        // Fallback: try ensuring target directory directly
        let _ = ensure_remote_dir(&client, cfg).await?;
    } else {
        let _ = ensure_remote_dir(&client, cfg).await?;
    }

    let target = join_remote_dir(&base, &cfg.remote_dir);
    Ok(format!("连接成功！同步目录已就绪：{}", target))
}

/// Ignores the stale local merge base (`last_synced.json`) when the user switches
/// to a different WebDAV server URL or remote directory, preventing an existing
/// remote file at the new target from falsely deleting local items.
fn resolve_effective_base<'a>(
    base: Option<&'a TodoStoreData>,
    prev_sync_state: Option<&WebDavSyncState>,
    dir_url: &str,
) -> Option<&'a TodoStoreData> {
    if let Some(prev) = prev_sync_state {
        if !prev.dir_url.is_empty() && prev.dir_url != dir_url {
            return None;
        }
    }
    base
}

pub async fn sync_with_webdav(
    base: Option<&TodoStoreData>,
    local: &TodoStoreData,
    prev_sync_state: Option<&WebDavSyncState>,
    cfg: &WebDavConfig,
) -> Result<SyncOutcome, String> {
    if !cfg.enabled {
        return Err("WebDAV 同步尚未启用".to_string());
    }

    let client = build_client()?;
    let base_url = normalize_base(&cfg.server_url)?;
    let dir_url = join_remote_dir(&base_url, &cfg.remote_dir);
    let hot_url = format!("{}/todos.json", dir_url);
    let cold_url = format!("{}/completed.json", dir_url);

    // 1. Lightweight PROPFIND Depth:1 (~1 KB) to check dir existence & hot/cold fingerprints
    let probe = probe_remote_dir(&client, cfg, &dir_url).await?;
    let (listing_known, mut remote_hot_fp, mut remote_cold_fp) = match probe {
        RemoteDirProbe::DirMissing => {
            ensure_remote_dir(&client, cfg).await?;
            (true, None, None)
        }
        RemoteDirProbe::Listed { hot_fp, cold_fp } => (true, hot_fp, cold_fp),
        RemoteDirProbe::Unsupported => {
            ensure_remote_dir(&client, cfg).await?;
            let h = head_file_fingerprint(&client, cfg, &hot_url).await;
            let c = head_file_fingerprint(&client, cfg, &cold_url).await;
            match (h, c) {
                (Some(hfp), Some(cfp)) => (true, hfp, cfp),
                _ => (false, None, None),
            }
        }
    };

    let effective_base = resolve_effective_base(base, prev_sync_state, &dir_url);
    let base_split = effective_base.map(split_hot_cold);
    let (local_hot, local_cold) = split_hot_cold(local);

    let prev_matches_dir = prev_sync_state
        .map(|s| s.dir_url == dir_url)
        .unwrap_or(false);
    let prev_hot_fp = if prev_matches_dir {
        prev_sync_state.and_then(|s| s.json_fingerprint.as_deref())
    } else {
        None
    };
    let prev_cold_fp = if prev_matches_dir {
        prev_sync_state.and_then(|s| s.completed_fingerprint.as_deref())
    } else {
        None
    };

    let remote_hot_unchanged = remote_hot_fp
        .as_deref()
        .map(|fp| fp != "exists" && prev_hot_fp == Some(fp))
        .unwrap_or(false);

    let remote_cold_unchanged = match remote_cold_fp.as_deref() {
        Some(fp) => fp != "exists" && prev_cold_fp == Some(fp),
        None => {
            listing_known
                && prev_matches_dir
                && prev_cold_fp.is_none()
                && base_split
                    .as_ref()
                    .map(|(_, bc)| bc.is_empty())
                    .unwrap_or(false)
        }
    };

    let hot_local_unchanged = base_split
        .as_ref()
        .map(|(bh, _)| stores_business_equal(bh, &local_hot))
        .unwrap_or(false);
    let cold_local_unchanged = base_split
        .as_ref()
        .map(|(_, bc)| items_business_equal(bc, &local_cold))
        .unwrap_or(false);

    // 2. Fast-path: neither hot nor cold changed on either side -> 0 file GET, 0 PUT
    if hot_local_unchanged
        && cold_local_unchanged
        && remote_hot_unchanged
        && remote_cold_unchanged
    {
        let active_count = local.items.iter().filter(|i| !i.is_deleted).count();
        let suffix = format_counts_suffix(local);
        let result = SyncResult {
            success: true,
            message: format!("已是最新，无需同步（共 {}）", suffix),
            synced_at: now_utc_iso(),
            merged_count: active_count,
            markdown_imported: false,
        };
        let next_state = WebDavSyncState {
            dir_url,
            json_fingerprint: remote_hot_fp,
            completed_fingerprint: remote_cold_fp,
            md_fingerprint: None,
        };
        return Ok(SyncOutcome {
            store: local.clone(),
            result,
            sync_state: next_state,
            skipped_no_change: true,
        });
    }

    // 3. Independent Conditional GET for Hot (`todos.json`) and Cold (`completed.json`)
    let mut remote_hot_was_gzip = true;
    let mut remote_hot_had_completed = false;
    let remote_hot: Option<TodoStoreData> = if listing_known && remote_hot_fp.is_none() {
        remote_hot_was_gzip = false;
        None
    } else if remote_hot_unchanged && base_split.is_some() {
        base_split.as_ref().map(|(bh, _)| bh.clone())
    } else {
        match get_remote_payload(&client, cfg, &hot_url).await? {
            Some((raw, was_gz)) if !raw.trim().is_empty() => {
                remote_hot_was_gzip = was_gz;
                let parsed = serde_json::from_str::<TodoStoreData>(&raw)
                    .map_err(|e| format!("远程 todos.json 格式异常: {}", e))?;
                remote_hot_had_completed = parsed.items.iter().any(|i| i.is_completed);
                Some(parsed)
            }
            _ => {
                remote_hot_was_gzip = false;
                None
            }
        }
    };

    let mut remote_cold_was_gzip = true;
    let mut remote_cold_existed = remote_cold_fp.is_some();
    let remote_cold: Vec<TodoItem> = if listing_known && remote_cold_fp.is_none() {
        remote_cold_existed = false;
        remote_cold_was_gzip = false;
        Vec::new()
    } else if remote_cold_unchanged && base_split.is_some() {
        base_split
            .as_ref()
            .map(|(_, bc)| bc.clone())
            .unwrap_or_default()
    } else {
        match get_remote_payload(&client, cfg, &cold_url).await? {
            Some((raw, was_gz)) if !raw.trim().is_empty() => {
                remote_cold_existed = true;
                remote_cold_was_gzip = was_gz;
                let parsed = serde_json::from_str::<CompletedArchiveData>(&raw)
                    .map_err(|e| format!("远程 completed.json 格式异常: {}", e))?;
                parsed.items
            }
            _ => {
                remote_cold_existed = false;
                remote_cold_was_gzip = false;
                Vec::new()
            }
        }
    };

    let remote_store = combine_hot_cold(remote_hot.clone(), remote_cold.clone());

    let mut merged = match &remote_store {
        Some(remote) => three_way_merge(effective_base, local, remote),
        None => local.clone(),
    };
    strip_deleted(&mut merged);

    let (mut merged_hot, merged_cold) = split_hot_cold(&merged);

    // 4. Independent No-op PUT detection for Hot and Cold
    let remote_hot_clean_and_same = remote_hot
        .as_ref()
        .map(|rh| {
            remote_hot_was_gzip
                && !remote_hot_had_completed
                && !rh.items.iter().any(|i| i.is_deleted)
                && stores_business_equal(&merged_hot, rh)
        })
        .unwrap_or(false);

    let remote_cold_clean_and_same = if merged_cold.is_empty() {
        !remote_cold_existed || (remote_cold_was_gzip && remote_cold.is_empty())
    } else {
        remote_cold_existed
            && remote_cold_was_gzip
            && !remote_cold.iter().any(|i| i.is_deleted)
            && items_business_equal(&merged_cold, &remote_cold)
    };

    let active_count = merged.items.len();
    let suffix = format_counts_suffix(&merged);

    if remote_hot_clean_and_same && remote_cold_clean_and_same {
        if let Some(ref rh) = remote_hot {
            merged.last_modified = rh.last_modified.clone();
        }
        let pulled_remote = !stores_business_equal(local, &merged);
        let msg = if pulled_remote {
            format!("同步成功（已拉取云端更新，共 {}）", suffix)
        } else {
            format!("已是最新（共 {}）", suffix)
        };
        let result = SyncResult {
            success: true,
            message: msg,
            synced_at: now_utc_iso(),
            merged_count: active_count,
            markdown_imported: false,
        };
        let next_state = WebDavSyncState {
            dir_url,
            json_fingerprint: remote_hot_fp,
            completed_fingerprint: remote_cold_fp,
            md_fingerprint: None,
        };
        return Ok(SyncOutcome {
            store: merged,
            result,
            sync_state: next_state,
            skipped_no_change: !pulled_remote && effective_base.is_some(),
        });
    }

    // 5. Upload only the shard(s) that actually changed (compact JSON + GZip)
    let now_iso = now_utc_iso();
    merged.last_modified = now_iso.clone();
    merged_hot.last_modified = now_iso;

    if !remote_hot_clean_and_same {
        let compact_hot = serde_json::to_string(&merged_hot)
            .map_err(|e| format!("序列化热数据失败: {}", e))?;
        put_remote_gzip(&client, cfg, &hot_url, &compact_hot).await?;
    }

    if !remote_cold_clean_and_same {
        let archive = CompletedArchiveData {
            schema_version: merged.schema_version,
            items: merged_cold,
        };
        let compact_cold = serde_json::to_string(&archive)
            .map_err(|e| format!("序列化已完成归档失败: {}", e))?;
        put_remote_gzip(&client, cfg, &cold_url, &compact_cold).await?;
    }

    // 6. Refresh remote fingerprints (~1 KB PROPFIND) so the next poll can fast-skip
    if let Ok(RemoteDirProbe::Listed { hot_fp, cold_fp }) =
        probe_remote_dir(&client, cfg, &dir_url).await
    {
        remote_hot_fp = hot_fp;
        remote_cold_fp = cold_fp;
    } else {
        remote_hot_fp = None;
        remote_cold_fp = None;
    }

    let result = SyncResult {
        success: true,
        message: format!("同步成功（共 {}）", suffix),
        synced_at: now_utc_iso(),
        merged_count: active_count,
        markdown_imported: false,
    };

    let next_state = WebDavSyncState {
        dir_url,
        json_fingerprint: remote_hot_fp,
        completed_fingerprint: remote_cold_fp,
        md_fingerprint: None,
    };

    Ok(SyncOutcome {
        store: merged,
        result,
        sync_state: next_state,
        skipped_no_change: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn sample_todo(id: &str, completed: bool, updated: &str) -> TodoItem {
        TodoItem {
            id: id.to_string(),
            title: format!("task-{}", id),
            note: "hello world 你好世界".to_string(),
            is_completed: completed,
            is_pinned: false,
            sort_order: 0,
            tags: Vec::new(),
            reminder_at: None,
            repeat_rule: None,
            todo_type: None,
            dosage: String::new(),
            daily_times: Vec::new(),
            checkins: BTreeMap::new(),
            reminder_fired: false,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: updated.to_string(),
            completed_at: if completed {
                Some(updated.to_string())
            } else {
                None
            },
            is_deleted: false,
        }
    }

    #[test]
    fn parses_jianguoyun_propfind_xml_for_hot_and_cold() {
        let sample = r#"<?xml version="1.0" encoding="UTF-8" standalone="no"?>
        <d:multistatus xmlns:d="DAV:" xmlns:s="http://ns.jianguoyun.com">
          <d:response>
            <d:href>/dav/todo/</d:href>
            <d:propstat><d:prop><d:getcontentlength>0</d:getcontentlength></d:prop></d:propstat>
          </d:response>
          <d:response>
            <d:href>/dav/todo/todos.json</d:href>
            <d:propstat>
              <d:prop>
                <d:getetag>UEQGZ3UjKk3nB8uvBmVIFw</d:getetag>
                <d:getcontentlength>7280</d:getcontentlength>
                <d:getlastmodified>Fri, 11 Dec 2026 21:50:54 GMT</d:getlastmodified>
              </d:prop>
            </d:propstat>
          </d:response>
          <d:response>
            <d:href>/dav/todo/completed.json</d:href>
            <d:propstat>
              <d:prop>
                <d:getetag>&quot;cold-etag-1&quot;</d:getetag>
                <d:getcontentlength>13269</d:getcontentlength>
                <d:getlastmodified>Wed, 09 Dec 2026 14:47:44 GMT</d:getlastmodified>
              </d:prop>
            </d:propstat>
          </d:response>
        </d:multistatus>"#;

        let (hot_fp, cold_fp) = parse_propfind_listing(sample);
        assert_eq!(
            hot_fp.as_deref(),
            Some("e=UEQGZ3UjKk3nB8uvBmVIFw|lm=Fri, 11 Dec 2026 21:50:54 GMT|len=7280")
        );
        assert_eq!(
            cold_fp.as_deref(),
            Some("e=cold-etag-1|lm=Wed, 09 Dec 2026 14:47:44 GMT|len=13269")
        );
    }

    #[test]
    fn gzip_roundtrip_and_plain_json_compat() {
        let plain = r#"{"schemaVersion":1,"items":[{"title":"测试中文压缩"}]}"#;
        let gz = encode_gzip(plain).expect("encode gzip");
        assert!(is_gzip_bytes(&gz));

        let (decoded_gz, was_gz) = decode_maybe_gzip(&gz).expect("decode gzip");
        assert!(was_gz);
        assert_eq!(decoded_gz, plain);

        let (decoded_plain, was_gz_plain) =
            decode_maybe_gzip(plain.as_bytes()).expect("decode plain");
        assert!(!was_gz_plain);
        assert_eq!(decoded_plain, plain);
    }

    #[test]
    fn split_and_combine_hot_cold_preserves_all_items() {
        let mut store = TodoStoreData::default();
        store.items.push(sample_todo("a1", false, "2026-01-02T00:00:00Z"));
        store.items.push(sample_todo("c1", true, "2026-01-03T00:00:00Z"));

        let (hot, cold) = split_hot_cold(&store);
        assert_eq!(hot.items.len(), 1);
        assert_eq!(hot.items[0].id, "a1");
        assert_eq!(cold.len(), 1);
        assert_eq!(cold[0].id, "c1");

        let recombined = combine_hot_cold(Some(hot), cold).expect("combined");
        assert!(stores_business_equal(&store, &recombined));
    }

    #[test]
    fn ignores_stale_base_when_remote_dir_changes() {
        let base = TodoStoreData::default();
        let same = WebDavSyncState {
            dir_url: "https://dav.example.com/dav/todo".to_string(),
            json_fingerprint: None,
            completed_fingerprint: None,
            md_fingerprint: None,
        };
        assert!(resolve_effective_base(
            Some(&base),
            Some(&same),
            "https://dav.example.com/dav/todo"
        )
        .is_some());
        assert!(resolve_effective_base(
            Some(&base),
            Some(&same),
            "https://other.example.com/dav/todo"
        )
        .is_none());
        assert!(resolve_effective_base(
            Some(&base),
            None,
            "https://other.example.com/dav/todo"
        )
        .is_some());
    }
}
