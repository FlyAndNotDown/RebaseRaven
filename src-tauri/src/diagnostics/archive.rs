//! Write a bounded, uncompressed ZIP one validated log file at a time.

use std::io::{self, Seek, SeekFrom, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

use super::{FILE_BYTES, LOG_NAMES, MAX_LOG_BYTES};

pub(super) const MAX_ARCHIVE_BYTES: usize = MAX_LOG_BYTES + 16 * 1024;

pub(super) struct Archive<W: Write + Seek>(ZipWriter<W>);

impl<W: Write + Seek> Archive<W> {
    pub(super) fn new(writer: W) -> Self {
        Self(ZipWriter::new(writer))
    }

    pub(super) fn add(&mut self, name: &str, contents: &[u8]) -> io::Result<()> {
        let limit = match name {
            "manifest.json" | "README.txt" => 4096,
            _ if LOG_NAMES.contains(&name) => FILE_BYTES,
            _ => return Err(invalid_archive()),
        };
        if contents.len() > limit {
            return Err(invalid_archive());
        }
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        self.0.start_file(name, options)?;
        self.0.write_all(contents)
    }

    pub(super) fn finish(self) -> io::Result<W> {
        let mut writer = self.0.finish()?;
        if writer.seek(SeekFrom::End(0))? > MAX_ARCHIVE_BYTES as u64 {
            return Err(invalid_archive());
        }
        Ok(writer)
    }
}

fn invalid_archive() -> io::Error {
    io::Error::other("Invalid diagnostic archive.")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stored_zip(entries: &[(&str, Vec<u8>)]) -> io::Result<Vec<u8>> {
        let mut archive = Archive::new(io::Cursor::new(Vec::new()));
        for (name, contents) in entries {
            archive.add(name, contents)?;
        }
        Ok(archive.finish()?.into_inner())
    }

    #[test]
    fn crc_matches_the_standard_check_value() {
        let zip = stored_zip(&[("events.log", b"123456789".to_vec())]).unwrap();
        assert_eq!(
            u32::from_le_bytes(zip[14..18].try_into().unwrap()),
            0xcbf4_3926
        );
    }

    #[test]
    fn rejects_paths_unknown_entries_and_oversized_payloads() {
        for name in [
            "../events.log",
            "/events.log",
            "prefs.json",
            "folder/events.log",
            "events.32.log",
        ] {
            assert!(stored_zip(&[(name, Vec::new())]).is_err());
        }
        assert!(stored_zip(&[("events.log", vec![0; FILE_BYTES + 1])]).is_err());
        assert!(stored_zip(&[("events.log", vec![0; FILE_BYTES])]).is_ok());
    }

    #[test]
    fn accepts_every_full_log_segment_with_room_for_metadata() {
        let mut zip = Archive::new(io::Cursor::new(Vec::new()));
        let segment = vec![0; FILE_BYTES];
        for name in LOG_NAMES {
            zip.add(name, &segment).unwrap();
        }
        zip.add("manifest.json", b"{}").unwrap();
        zip.add("README.txt", b"Local diagnostics").unwrap();
        let archive = zip.finish().unwrap().into_inner();
        assert!(archive.len() > MAX_LOG_BYTES);
        assert!(archive.len() <= MAX_ARCHIVE_BYTES);
    }

    #[test]
    fn exports_plain_zip_entries_without_encryption_flags() {
        let zip = stored_zip(&[("events.log", b"command output\n".to_vec())]).unwrap();
        assert_eq!(u16::from_le_bytes(zip[6..8].try_into().unwrap()) & 1, 0);
        let end = zip.len() - 22;
        let central = u32::from_le_bytes(zip[end + 16..end + 20].try_into().unwrap()) as usize;
        assert_eq!(
            u16::from_le_bytes(zip[central + 8..central + 10].try_into().unwrap()) & 1,
            0
        );
        assert!(zip
            .windows(b"command output".len())
            .any(|bytes| bytes == b"command output"));
    }

    #[test]
    fn central_directory_points_to_the_real_local_entries() {
        let output = stored_zip(&[
            ("events.log", b"hello\n".to_vec()),
            ("README.txt", Vec::new()),
        ])
        .unwrap();
        let end = output.len() - 22;
        assert_eq!(&output[end..end + 4], &0x0605_4b50_u32.to_le_bytes());
        let central = u32::from_le_bytes(output[end + 16..end + 20].try_into().unwrap()) as usize;
        assert_eq!(
            &output[central..central + 4],
            &0x0201_4b50_u32.to_le_bytes()
        );
        assert_eq!(
            u32::from_le_bytes(output[central + 42..central + 46].try_into().unwrap()),
            0
        );
        assert_eq!(u32::from_le_bytes(output[18..22].try_into().unwrap()), 6);
        assert_eq!(&output[30..40], b"events.log");
    }
}
