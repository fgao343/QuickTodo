use crate::markdown::{export_markdown, merge_external_markdown, sha256_hex};
use crate::merge::{stores_business_equal, strip_deleted, three_way_merge};
use crate::models::{now_utc_iso, SyncResult, TodoStoreData, WebDavConfig, WebDavSyncState};
use regex::Regex;
use reqwest::{Client, Method, StatusCode};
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
        json_fp: Option<String>,
        md_fp: Option<String>,
    },
    Unsupported,
}

fn build_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("QuickTodo/1.8.5")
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

    let mut json_fp: Option<String> = None;
    let mut md_fp: Option<String> = None;

    for cap in re.captures_iter(xml) {
        let Some(block) = cap.get(1).map(|m| m.as_str()) else {
            continue;
        };
        let Some(href) = extract_xml_tag(block, "href") else {
            continue;
        };
        let clean_href = href.trim_end_matches('/');
        let file_name = clean_href.rsplit('/').next().unwrap_or(clean_href);
        if file_name != "todos.json" && file_name != "todos.md" {
            continue;
        }

        let fp = build_fingerprint(
            extract_xml_tag(block, "getetag"),
            extract_xml_tag(block, "getlastmodified"),
            extract_xml_tag(block, "getcontentlength"),
        )
        .unwrap_or_else(|| "exists".to_string());

        if file_name == "todos.json" {
            json_fp = Some(fp);
        } else {
            md_fp = Some(fp);
        }
    }

    (json_fp, md_fp)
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
        let (json_fp, md_fp) = parse_propfind_listing(&xml);
        return Ok(RemoteDirProbe::Listed { json_fp, md_fp });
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

async fn get_remote_text(
    client: &Client,
    cfg: &WebDavConfig,
    url: &str,
) -> Result<Option<String>, String> {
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

    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取远程内容失败: {}", e))?;
    Ok(Some(text))
}

async fn put_remote_text(
    client: &Client,
    cfg: &WebDavConfig,
    url: &str,
    content_type: &str,
    body: String,
) -> Result<(), String> {
    let resp = client
        .put(url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Content-Type", content_type)
        .body(body)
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
    let json_url = format!("{}/todos.json", dir_url);
    let md_url = format!("{}/todos.md", dir_url);

    // 1. Lightweight PROPFIND Depth:1 (~1 KB) to check dir existence & file fingerprints
    let probe = probe_remote_dir(&client, cfg, &dir_url).await?;
    let (listing_known, mut remote_json_fp, mut remote_md_fp) = match probe {
        RemoteDirProbe::DirMissing => {
            ensure_remote_dir(&client, cfg).await?;
            (true, None, None)
        }
        RemoteDirProbe::Listed { json_fp, md_fp } => (true, json_fp, md_fp),
        RemoteDirProbe::Unsupported => {
            ensure_remote_dir(&client, cfg).await?;
            let j = head_file_fingerprint(&client, cfg, &json_url).await;
            let m = head_file_fingerprint(&client, cfg, &md_url).await;
            match (j, m) {
                (Some(jfp), Some(mfp)) => (true, jfp, mfp),
                _ => (false, None, None),
            }
        }
    };

    let prev_matches_dir = prev_sync_state
        .map(|s| s.dir_url == dir_url)
        .unwrap_or(false);
    let prev_json_fp = if prev_matches_dir {
        prev_sync_state.and_then(|s| s.json_fingerprint.as_deref())
    } else {
        None
    };
    let prev_md_fp = if prev_matches_dir {
        prev_sync_state.and_then(|s| s.md_fingerprint.as_deref())
    } else {
        None
    };

    let remote_json_unchanged = remote_json_fp
        .as_deref()
        .map(|fp| fp != "exists" && prev_json_fp == Some(fp))
        .unwrap_or(false);
    let remote_md_unchanged = remote_md_fp
        .as_deref()
        .map(|fp| fp != "exists" && prev_md_fp == Some(fp))
        .unwrap_or(false);

    let local_unchanged = base
        .map(|b| stores_business_equal(b, local))
        .unwrap_or(false);

    // 2. Fast-path: neither local nor remote changed since last sync -> 0 file GET, 0 PUT
    if local_unchanged && remote_json_unchanged && remote_md_unchanged {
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
            json_fingerprint: remote_json_fp,
            md_fingerprint: remote_md_fp,
        };
        return Ok(SyncOutcome {
            store: local.clone(),
            result,
            sync_state: next_state,
            skipped_no_change: true,
        });
    }

    // 3. Conditional GET: reuse local base if remote todos.json fingerprint is unchanged;
    //    skip downloading todos.md if remote todos.md fingerprint is unchanged.
    let remote_store: Option<TodoStoreData> = if listing_known && remote_json_fp.is_none() {
        None
    } else if remote_json_unchanged && base.is_some() {
        base.cloned()
    } else {
        match get_remote_text(&client, cfg, &json_url).await? {
            Some(raw) if !raw.trim().is_empty() => Some(
                serde_json::from_str::<TodoStoreData>(&raw)
                    .map_err(|e| format!("远程 todos.json 格式异常: {}", e))?,
            ),
            _ => None,
        }
    };

    let remote_md_raw: Option<String> = if listing_known && remote_md_fp.is_none() {
        None
    } else if remote_md_unchanged {
        None
    } else {
        get_remote_text(&client, cfg, &md_url).await?
    };

    let remote_last_md_hash = remote_store
        .as_ref()
        .and_then(|s| s.last_md_hash.clone());

    let mut merged = match &remote_store {
        Some(remote) => three_way_merge(base, local, remote),
        None => local.clone(),
    };

    // Detect if remote todos.md was edited by a third-party app
    let mut markdown_imported = false;
    if let Some(ref md_text) = remote_md_raw {
        let remote_md_hash = sha256_hex(md_text);
        let matches_local = local
            .last_md_hash
            .as_deref()
            .map(|h| h == remote_md_hash)
            .unwrap_or(false);
        let matches_remote = remote_last_md_hash
            .as_deref()
            .map(|h| h == remote_md_hash)
            .unwrap_or(false);

        if !matches_local && !matches_remote {
            if merge_external_markdown(&mut merged, md_text) {
                markdown_imported = true;
            }
        }
    }

    strip_deleted(&mut merged);
    let fresh_md = export_markdown(&merged.items, &merged.medications);
    let fresh_hash = sha256_hex(&fresh_md);

    // 4. Skip PUT if remote already has identical business content & matching Markdown
    let remote_has_clean_json = remote_store
        .as_ref()
        .map(|r| {
            !r.items.iter().any(|i| i.is_deleted)
                && stores_business_equal(&merged, r)
                && r.last_md_hash.as_deref() == Some(fresh_hash.as_str())
        })
        .unwrap_or(false);

    let remote_md_exists = remote_md_fp.is_some() || remote_md_raw.is_some();
    let remote_md_matches = remote_md_exists
        && !markdown_imported
        && match remote_md_raw.as_deref() {
            Some(md_text) => sha256_hex(md_text) == fresh_hash,
            None => remote_md_unchanged && remote_has_clean_json,
        };

    let active_count = merged.items.len();
    let suffix = format_counts_suffix(&merged);

    if remote_has_clean_json && remote_md_matches {
        // Keep remote metadata untouched so we don't trigger unnecessary churn
        if let Some(ref remote) = remote_store {
            merged.last_modified = remote.last_modified.clone();
            merged.last_md_hash = remote.last_md_hash.clone();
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
            json_fingerprint: remote_json_fp,
            md_fingerprint: remote_md_fp,
        };
        return Ok(SyncOutcome {
            store: merged,
            result,
            sync_state: next_state,
            skipped_no_change: !pulled_remote && base.is_some(),
        });
    }

    // 5. Upload only what actually changed
    merged.last_md_hash = Some(fresh_hash);
    merged.last_modified = now_utc_iso();

    let fresh_json = serde_json::to_string_pretty(&merged)
        .map_err(|e| format!("序列化同步数据失败: {}", e))?;

    put_remote_text(
        &client,
        cfg,
        &json_url,
        "application/json; charset=utf-8",
        fresh_json,
    )
    .await?;

    if !remote_md_matches {
        put_remote_text(
            &client,
            cfg,
            &md_url,
            "text/markdown; charset=utf-8",
            fresh_md,
        )
        .await?;
    }

    // 6. Refresh remote fingerprints (~1 KB PROPFIND) so the next poll can fast-skip
    if let Ok(RemoteDirProbe::Listed { json_fp, md_fp }) =
        probe_remote_dir(&client, cfg, &dir_url).await
    {
        remote_json_fp = json_fp;
        remote_md_fp = md_fp;
    } else {
        remote_json_fp = None;
        remote_md_fp = None;
    }

    let msg = if markdown_imported {
        format!("同步成功（已合并外部 Markdown 变更，共 {}）", suffix)
    } else {
        format!("同步成功（共 {}）", suffix)
    };

    let result = SyncResult {
        success: true,
        message: msg,
        synced_at: now_utc_iso(),
        merged_count: active_count,
        markdown_imported,
    };

    let next_state = WebDavSyncState {
        dir_url,
        json_fingerprint: remote_json_fp,
        md_fingerprint: remote_md_fp,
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

    #[test]
    fn parses_jianguoyun_propfind_xml() {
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
                <d:getcontentlength>66964</d:getcontentlength>
                <d:getlastmodified>Fri, 11 Dec 2026 21:50:54 GMT</d:getlastmodified>
              </d:prop>
            </d:propstat>
          </d:response>
          <d:response>
            <d:href>/dav/todo/todos.md</d:href>
            <d:propstat>
              <d:prop>
                <d:getetag>&quot;abc-md-etag&quot;</d:getetag>
                <d:getcontentlength>51663</d:getcontentlength>
                <d:getlastmodified>Wed, 09 Dec 2026 14:47:44 GMT</d:getlastmodified>
              </d:prop>
            </d:propstat>
          </d:response>
        </d:multistatus>"#;

        let (json_fp, md_fp) = parse_propfind_listing(sample);
        assert_eq!(
            json_fp.as_deref(),
            Some("e=UEQGZ3UjKk3nB8uvBmVIFw|lm=Fri, 11 Dec 2026 21:50:54 GMT|len=66964")
        );
        assert_eq!(
            md_fp.as_deref(),
            Some("e=abc-md-etag|lm=Wed, 09 Dec 2026 14:47:44 GMT|len=51663")
        );
    }
}
