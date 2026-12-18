use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const GITHUB_OWNER: &str = "fgao343";
pub const GITHUB_REPO: &str = "QuickTodo";
pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub download_url: String,
}

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    html_url: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

pub fn normalize_version(raw: &str) -> String {
    raw.trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .trim()
        .to_string()
}

fn parse_semver_core(raw: &str) -> Option<(u64, u64, u64, bool)> {
    let clean = normalize_version(raw);
    if clean.is_empty() {
        return None;
    }
    let (core, has_prerelease) = match clean.split_once('-') {
        Some((c, _)) => (c, true),
        None => (clean.as_str(), false),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch, has_prerelease))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver_core(current), parse_semver_core(latest)) {
        (Some((cmaj, cmin, cpat, cpre)), Some((lmaj, lmin, lpat, lpre))) => {
            if (lmaj, lmin, lpat) != (cmaj, cmin, cpat) {
                (lmaj, lmin, lpat) > (cmaj, cmin, cpat)
            } else {
                // Same numeric version: stable release is newer than pre-release
                cpre && !lpre
            }
        }
        _ => normalize_version(latest) != normalize_version(current),
    }
}

fn pick_platform_asset(assets: &[GithubAsset]) -> Option<&GithubAsset> {
    #[cfg(target_os = "android")]
    {
        assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with(".apk"))
    }
    #[cfg(target_os = "windows")]
    {
        assets
            .iter()
            .find(|a| a.name.eq_ignore_ascii_case("QuickTodo.exe"))
            .or_else(|| {
                assets
                    .iter()
                    .find(|a| a.name.to_lowercase().ends_with(".exe"))
            })
    }
    #[cfg(target_os = "macos")]
    {
        assets
            .iter()
            .find(|a| {
                let name = a.name.to_lowercase();
                name.ends_with(".dmg") && name.contains("universal")
            })
            .or_else(|| {
                assets
                    .iter()
                    .find(|a| a.name.to_lowercase().ends_with(".dmg"))
            })
    }
    #[cfg(not(any(target_os = "android", target_os = "windows", target_os = "macos")))]
    {
        let _ = assets;
        None
    }
}

pub async fn check_github_release() -> Result<UpdateCheckResult, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(format!("QuickTodo/{}", CURRENT_VERSION))
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {}", e))?;

    let api_url = format!(
        "https://api.github.com/repos/{}/{}/releases/latest",
        GITHUB_OWNER, GITHUB_REPO
    );

    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("连接 GitHub 检查更新失败: {}", e))?;

    let status = resp.status();
    if status == StatusCode::NOT_FOUND {
        return Err("GitHub 仓库暂未发布任何 Release 版本".to_string());
    }
    if status == StatusCode::FORBIDDEN {
        return Err("GitHub API 请求受限（稍后再试或直接访问 Releases 页面）".to_string());
    }
    if !status.is_success() {
        return Err(format!("检查更新失败 (HTTP {})", status.as_u16()));
    }

    let raw = resp
        .text()
        .await
        .map_err(|e| format!("读取 GitHub Release 响应失败: {}", e))?;
    let release: GithubRelease =
        serde_json::from_str(&raw).map_err(|e| format!("解析 Release 信息失败: {}", e))?;

    let current = normalize_version(CURRENT_VERSION);
    let latest = normalize_version(&release.tag_name);
    let has_update = is_newer_version(&current, &latest);

    let picked = pick_platform_asset(&release.assets);
    let asset_name = picked.map(|a| a.name.clone());
    let asset_url = picked.map(|a| a.browser_download_url.clone());
    let asset_size = picked.map(|a| a.size);
    let download_url = asset_url
        .clone()
        .unwrap_or_else(|| release.html_url.clone());

    let release_name = release
        .name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("v{}", latest));

    Ok(UpdateCheckResult {
        current_version: current,
        latest_version: latest,
        has_update,
        release_name,
        release_notes: release.body.unwrap_or_default().trim().to_string(),
        release_url: release.html_url,
        published_at: release.published_at.unwrap_or_default(),
        asset_name,
        asset_url,
        asset_size,
        download_url,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_works_correctly() {
        assert!(is_newer_version("1.8.2", "v1.8.3"));
        assert!(is_newer_version("1.8.2", "v1.9.0"));
        assert!(is_newer_version("1.8.2", "v1.10.0"));
        assert!(is_newer_version("1.8.2", "v2.0.0"));
        assert!(is_newer_version("1.8.2-beta.1", "v1.8.2"));
        assert!(!is_newer_version("1.8.2", "v1.8.2"));
        assert!(!is_newer_version("1.8.2", "v1.8.1"));
        assert!(!is_newer_version("1.8.2", "v1.8.2-rc.1"));
    }
}
