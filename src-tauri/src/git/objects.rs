//! Read the immutable blobs for one preview with a single native Git process.
use super::*;
use crate::diagnostics::{LoggedChild, LoggedReader};
use std::io::Write;
use std::process::ChildStdout;

pub(super) enum Blob {
    Bytes(Vec<u8>),
    Oversized(u64),
}

struct Batch {
    child: LoggedChild,
    output: BufReader<LoggedReader<ChildStdout>>,
}

pub(super) struct BlobReader<'a> {
    root: &'a Path,
    batch: Option<Batch>,
}

fn unavailable() -> AppError {
    AppError::msg("The selected file revision is unavailable.")
}

fn blob_size(header: &str, spec: &str) -> AppResult<Option<u64>> {
    let line = header.strip_suffix('\n').ok_or_else(unavailable)?;
    if line.strip_suffix(" missing") == Some(spec) {
        return Ok(None);
    }
    let (oid, size) = line.split_once(" blob ").ok_or_else(unavailable)?;
    if !is_full_oid(oid) {
        return Err(unavailable());
    }
    size.parse().map(Some).map_err(|_| unavailable())
}

impl<'a> BlobReader<'a> {
    pub(super) fn new(root: &'a Path) -> Self {
        Self { root, batch: None }
    }

    pub(super) fn read(&mut self, spec: &str, limit: usize) -> Option<Blob> {
        self.read_checked(spec, limit).ok().flatten()
    }

    // A caller looking through several revisions can try the next one when
    // this path is missing. A failed read must not silently select older data.
    pub(super) fn read_checked(&mut self, spec: &str, limit: usize) -> AppResult<Option<Blob>> {
        // Batch input is line-delimited. Resolve uncommon multiline names with
        // a native argv before sending their immutable object ID over the pipe.
        if spec.contains(['\r', '\n']) {
            let output = run_git(
                self.root,
                &["rev-parse", "--verify", "--quiet", "--end-of-options", spec],
            )?;
            if output.status.code() == Some(1) {
                return Ok(None);
            }
            if !output.status.success() {
                return Err(git_output_error(output));
            }
            let id = std::str::from_utf8(&output.stdout)
                .map_err(|_| unavailable())?
                .trim_end();
            if !is_full_oid(id) {
                return Err(unavailable());
            }
            return self.read_one(id, limit);
        }
        self.read_one(spec, limit)
    }

    fn read_one(&mut self, spec: &str, limit: usize) -> AppResult<Option<Blob>> {
        let mut batch = match self.batch.take() {
            Some(batch) => batch,
            None => {
                let mut child =
                    spawn_git_stream(self.root, &["cat-file", "--batch"], &[], Stdio::piped())?;
                let output = BufReader::new(child.stdout.take().ok_or_else(unavailable)?);
                Batch { child, output }
            }
        };
        let input = batch.child.stdin().ok_or_else(unavailable)?;
        let mut request = Vec::with_capacity(spec.len() + 1);
        request.extend_from_slice(spec.as_bytes());
        request.push(b'\n');
        input.write_all(&request)?;
        let mut header = String::new();
        // A successful header contains an object ID, type and byte count.
        // A missing response includes the entire request.
        batch
            .output
            .by_ref()
            .take(spec.len() as u64 + 128)
            .read_line(&mut header)?;
        let Some(size) = blob_size(&header, spec)? else {
            self.batch = Some(batch);
            return Ok(None);
        };
        if size > limit as u64 {
            batch.child.finish_preview();
            return Ok(Some(Blob::Oversized(size)));
        }
        let mut bytes = vec![0; size as usize];
        batch.output.read_exact(&mut bytes)?;
        let mut delimiter = [0];
        batch.output.read_exact(&mut delimiter)?;
        if delimiter[0] != b'\n' {
            return Err(unavailable());
        }
        self.batch = Some(batch);
        Ok(Some(Blob::Bytes(bytes)))
    }
}

impl Drop for BlobReader<'_> {
    fn drop(&mut self) {
        if let Some(mut batch) = self.batch.take() {
            let _ = batch.child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_exact_missing_response_allows_a_revision_fallback() {
        let spec = "HEAD:old file missing";
        assert_eq!(
            blob_size("HEAD:old file missing missing\n", spec).unwrap(),
            None
        );
        for length in [40, 64] {
            let id = "a".repeat(length);
            assert_eq!(blob_size(&format!("{id} blob 0\n"), spec).unwrap(), Some(0));
            assert!(blob_size(&format!("{id} tree 10\n"), spec).is_err());
            assert!(blob_size(&format!("{id} blob -1\n"), spec).is_err());
            assert!(blob_size(&format!("{id} blob 42"), spec).is_err());
        }
        for line in ["", "missing\n", "other missing\n", "invalid blob 123\n"] {
            assert!(blob_size(line, spec).is_err());
        }
    }

    #[test]
    fn a_missing_or_oversized_side_preserves_the_following_binary_blob() {
        let (root, repo) = super::super::tests::temp_repo();
        let bytes = b"line\n\0tail";
        fs::write(root.join("binary asset"), bytes).unwrap();
        run_git_stdout(repo.workdir(), &["add", "--", "binary asset"]).unwrap();
        let mut blobs = BlobReader::new(repo.workdir());
        assert!(blobs.read(":missing", 100).is_none());
        assert!(matches!(
            blobs.read(":binary asset", 3),
            Some(Blob::Oversized(10))
        ));
        assert!(
            matches!(blobs.read(":binary asset", 10), Some(Blob::Bytes(found)) if found == bytes)
        );
        #[cfg(unix)]
        {
            let name = "line\nbreak";
            fs::write(root.join(name), bytes).unwrap();
            run_git_stdout(repo.workdir(), &["add", "--", name]).unwrap();
            assert!(
                matches!(blobs.read(&format!(":{name}"), 10), Some(Blob::Bytes(found)) if found == bytes)
            );
        }
        drop(blobs);
        fs::remove_dir_all(root).unwrap();
    }
}
