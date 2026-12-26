//! Reading and editing Perforce forms. Only unindented lines can introduce fields.

fn is_field(line: &str, field: &str) -> bool {
    field_value(line, field).is_some()
}

fn field_value<'a>(line: &'a str, field: &str) -> Option<&'a str> {
    // Continuation lines are data, even when they start with a field name.
    if is_indented(line) {
        return None;
    }
    let (name, value) = line.split_once(':')?;
    name.trim_end().eq_ignore_ascii_case(field).then_some(value)
}

fn is_indented(line: &str) -> bool {
    line.starts_with('\t') || line.starts_with(' ')
}

fn continuation_lines<'a>(spec: &'a str, field: &str) -> impl Iterator<Item = &'a str> {
    let mut lines = spec.lines();
    lines.find(|line| is_field(line, field));
    lines.take_while(|line| line.is_empty() || is_indented(line))
}

pub fn block_lines<'a>(spec: &'a str, field: &str) -> impl Iterator<Item = &'a str> {
    continuation_lines(spec, field)
        .map(str::trim_start)
        .filter(|line| !line.is_empty())
}

pub fn block(spec: &str, field: &str) -> Vec<String> {
    block_lines(spec, field)
        .filter(|line| !line.starts_with('#') || (field == "View" && line.starts_with("##")))
        .map(str::to_owned)
        .collect()
}

// Only the access timestamp may change without invalidating a preview.
pub fn stable_spec(spec: &str) -> String {
    remove_spec_field(spec, "Access")
}

pub fn remove_spec_field(spec: &str, field: &str) -> String {
    let mut text = String::with_capacity(spec.len());
    for line in spec.lines().filter(|line| !is_field(line, field)) {
        text.push_str(line);
        text.push('\n');
    }
    text.pop();
    text
}

pub fn read_description(spec: &str) -> String {
    // Indented blank lines represent paragraphs. Unindented ones separate fields.
    normalize_description(continuation_lines(spec, "Description").filter(|line| !line.is_empty()))
}

pub fn normalize_description<'a>(lines: impl Iterator<Item = &'a str>) -> String {
    let text = lines
        .map(|line| line.trim_start_matches(['\t', ' ']))
        .collect::<Vec<_>>()
        .join("\n");
    let text = text.trim();
    if text == "<enter description here>" {
        String::new()
    } else {
        text.to_owned()
    }
}

pub fn set_description(spec: &str, description: &str) -> String {
    let mut out = String::with_capacity(spec.len());
    let mut skipping = false;
    let mut wrote = false;
    for line in spec.lines() {
        if skipping {
            if is_indented(line) || line.is_empty() {
                continue;
            }
            skipping = false;
        }
        if is_field(line, "Description") {
            push_description(&mut out, description);
            wrote = true;
            skipping = true;
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    if !wrote {
        push_description(&mut out, description);
    }
    out
}

fn push_description(out: &mut String, description: &str) {
    out.push_str("Description:\n");
    let text = description.trim();
    if text.is_empty() {
        out.push_str("\t<enter description here>\n");
        return;
    }
    for line in text.split('\n') {
        out.push('\t');
        out.push_str(line.trim_end());
        out.push('\n');
    }
}

pub fn spec_field(spec: &str, field: &str) -> String {
    spec.lines()
        .find_map(|line| field_value(line, field))
        .unwrap_or_default()
        .trim()
        .to_owned()
}

pub fn set_spec_field(spec: &str, field: &str, value: &str) -> String {
    let mut out = String::with_capacity(spec.len());
    let mut wrote = false;
    let replacement = format!("{field}:\t{value}\n");
    for line in spec.lines() {
        if is_field(line, field) {
            out.push_str(&replacement);
            wrote = true;
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    if !wrote {
        out.push_str(&replacement);
    }
    out
}

pub fn set_block(spec: &str, field: &str, lines: &[String]) -> String {
    let mut result = String::with_capacity(spec.len());
    let mut active = false;
    for line in spec.lines() {
        if is_field(line, field) {
            active = true;
            continue;
        }
        if active && !line.is_empty() && !is_indented(line) {
            active = false;
        }
        if !active {
            result.push_str(line);
            result.push('\n');
        }
    }
    result.push_str(&format!("{field}:\n"));
    for line in lines {
        result.push('\t');
        result.push_str(line);
        result.push('\n');
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn description_round_trip_keeps_the_files_section() {
        let spec = "\
Change:\tnew
Description:
\t<enter description here>

Files:
\t//depot/foo\t# edit
";
        let next = set_description(spec, "Fix the build\nMore");
        assert_eq!(read_description(&next), "Fix the build\nMore");
        assert!(next.contains("Files:"));
        assert!(next.contains("//depot/foo"));
        assert!(read_description(spec).is_empty());
    }

    #[test]
    fn field_reads_and_updates_leave_indented_text_in_its_own_block() {
        let source = "Description:\r\n\tOwner: sample\r\n  Root: not a field\r\n\tStatus: submitted\r\n\r\nOWNER: original\r\nRoot: folder\r\n";
        assert_eq!(spec_field(source, "Owner"), "original");
        assert_eq!(spec_field(source, "Root"), "folder");
        assert!(spec_field(source, "Status").is_empty());
        let updated = set_spec_field(source, "Owner", "changed");
        assert_eq!(spec_field(&updated, "owner"), "changed");
        assert_eq!(read_description(&updated), read_description(source));
        assert_eq!(
            updated
                .lines()
                .filter(|line| line.starts_with("Owner:"))
                .count(),
            1
        );
        assert_eq!(
            read_description(&remove_spec_field(source, "Root")),
            read_description(source)
        );
    }

    #[test]
    fn scalar_updates_do_not_accumulate_blank_lines() {
        let spec = "Root:\tfirst\n\nView:\n\t//depot/... //example/...\n";
        let changed = set_spec_field(spec, "Root", "next");
        assert_eq!(changed, spec.replace("first", "next"));
        assert_eq!(set_spec_field(&changed, "Root", "next"), changed);
        assert_eq!(set_spec_field("", "User", "example"), "User:\texample\n");
    }

    #[test]
    fn descriptions_keep_indented_paragraph_breaks_and_ignore_separators() {
        let spec =
            "Description:\r\n\tone\r\n\t\r\n  two\r\n\r\n\tthree\r\nFiles:\r\n\t//depot/file\r\n";
        assert_eq!(read_description(spec), "one\n\ntwo\nthree");
    }
}
