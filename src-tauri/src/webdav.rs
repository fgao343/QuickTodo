use crate::markdown::{export_markdown, merge_external_markdown, sha256_hex};
use crate::merge::{strip_deleted, three_way_merge};
use crate::models::{now_utc_iso, SyncResult, TodoStoreData, WebDavConfig};
use reqwest::{Client, Method, StatusCode};
use std::time::Duration;

fn build_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("QuickTodo/1.8.2")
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
        _ => format!("{}失败 (HTTP {})", action, status.as_u16()),
    }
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
    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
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
    cfg: &WebDavConfig,
) -> Result<(TodoStoreData, SyncResult), String> {
    if !cfg.enabled {
        return Err("WebDAV 同步尚未启用".to_string());
    }

    let client = build_client()?;
    let dir_url = ensure_remote_dir(&client, cfg).await?;
    let json_url = format!("{}/todos.json", dir_url);
    let md_url = format!("{}/todos.md", dir_url);

    let remote_json_raw = get_remote_text(&client, cfg, &json_url).await?;
    let remote_md_raw = get_remote_text(&client, cfg, &md_url).await?;

    let remote_store: Option<TodoStoreData> = match remote_json_raw {
        Some(raw) if !raw.trim().is_empty() => Some(
            serde_json::from_str::<TodoStoreData>(&raw)
                .map_err(|e| format!("远程 todos.json 格式异常: {}", e))?,
        ),
        _ => None,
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
    merged.last_md_hash = Some(fresh_hash);
    merged.last_modified = now_utc_iso();

    let fresh_json = serde_json::to_string_pretty(&merged)
        .map_err(|e| format!("序列化同步数据失败: {}", e))?;

    put_remote_text(&client, cfg, &json_url, "application/json; charset=utf-8", fresh_json).await?;
    put_remote_text(&client, cfg, &md_url, "text/markdown; charset=utf-8", fresh_md).await?;

    let active_count = merged.items.len();
    let med_count = merged.medications.len();
    let suffix = if med_count > 0 {
        format!("{} 条任务、{} 种药品", active_count, med_count)
    } else {
        format!("{} 条任务", active_count)
    };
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

    Ok((merged, result))
}
