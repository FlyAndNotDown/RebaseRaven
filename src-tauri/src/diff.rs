use crate::error::{AppError, AppResult};
use crate::git::LineEndingChange;
use base64::Engine;
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: String,
    pub content: String,
    pub old_lineno: Option<u32>,
    pub new_lineno: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub binary: bool,
    pub truncated: bool,
    pub lines: Vec<DiffLine>,
    /// Set when the changes are mostly a line-ending conversion.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_endings: Option<LineEndingChange>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSide {
    pub data_url: Option<String>,
    pub size: u64,
    /// The stored content is a Git LFS pointer, not the image.
    pub lfs: bool,
    pub too_large: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePair {
    pub before: Option<ImageSide>,
    pub after: Option<ImageSide>,
}

/// Larger images are described but not sent to the webview.
pub(crate) const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const LFS_POINTER: &[u8] = b"version https://git-lfs.github.com/spec/";

fn mime_for(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    }
}

pub(crate) fn image_side(path: &str, bytes: &[u8]) -> ImageSide {
    let size = bytes.len() as u64;
    if bytes.starts_with(LFS_POINTER) {
        return ImageSide {
            data_url: None,
            size,
            lfs: true,
            too_large: false,
        };
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return ImageSide {
            data_url: None,
            size,
            lfs: false,
            too_large: true,
        };
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    ImageSide {
        data_url: Some(format!("data:{};base64,{encoded}", mime_for(path))),
        size,
        lfs: false,
        too_large: false,
    }
}

/// Validated bounded previews shared with other version-control providers.
pub(crate) fn image_preview(
    path: &str,
    bytes: &[u8],
    size: u64,
    truncated: bool,
) -> AppResult<ImageSide> {
    if truncated || size > MAX_IMAGE_BYTES as u64 {
        return Ok(ImageSide {
            data_url: None,
            size,
            lfs: false,
            too_large: true,
        });
    }
    if !image_magic_matches(path, bytes) {
        return Err(AppError::msg("The file is not a supported image."));
    }
    Ok(image_side(path, bytes))
}

pub(crate) fn image_magic_matches(path: &str, bytes: &[u8]) -> bool {
    match mime_for(path) {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "image/bmp" => bytes.len() >= 14 && bytes.starts_with(b"BM"),
        "image/x-icon" => bytes.len() >= 6 && bytes.starts_with(b"\0\0\x01\0"),
        "image/avif" => {
            bytes.get(4..8) == Some(b"ftyp") && matches!(bytes.get(8..12), Some(b"avif" | b"avis"))
        }
        "image/svg+xml" => {
            let prefix = &bytes[..bytes.len().min(4096)];
            let Ok(text) = std::str::from_utf8(prefix) else {
                return false;
            };
            let text = text.trim_start_matches('\u{feff}').trim_start();
            text.starts_with("<svg") || text.starts_with("<?xml") && text.contains("<svg")
        }
        _ => false,
    }
}
