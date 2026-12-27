//! Reading and editing Perforce forms. Only unindented lines can introduce fields.

const EMPTY_DESCRIPTION: &str = "<enter description here>";

fn is_field(line: &str, field: &str) -> bool {
    field_value(line, field).is_some()
}

fn field_value<'a>(line: &'a str, field: &str) -> Option<&'a str> {
    let (name, value) = split_field(line)?;
    name.eq_ignore_ascii_case(field).then_some(value)
}

fn split_field(line: &str) -> Option<(&str, &str)> {
    // Continuation lines are data, even when they start with a field name.
    if is_indented(line) {
        return None;
    }
    let (name, value) = line.split_once(':')?;
    Some((name.trim_end(), value))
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
    if text == EMPTY_DESCRIPTION {
        String::new()
    } else {
        text.to_owned()
    }
}

pub fn spec_field(spec: &str, field: &str) -> String {
    spec_field_text(spec, field).to_owned()
}

pub fn spec_field_text<'a>(spec: &'a str, field: &str) -> &'a str {
    spec.lines()
        .find_map(|line| field_value(line, field))
        .unwrap_or_default()
        .trim()
}

pub enum FormEdit<'a> {
    Value(&'a str, &'a str),
    Block(&'a str, &'a [String]),
    Description(&'a str),
}

impl FormEdit<'_> {
    fn name(&self) -> &str {
        match self {
            Self::Value(field, _) | Self::Block(field, _) => field,
            Self::Description(_) => "Description",
        }
    }

    fn write(&self, out: &mut String) {
        out.push_str(self.name());
        out.push(':');
        match self {
            Self::Value(_, value) => push_line(out, value),
            Self::Block(_, lines) => {
                out.push('\n');
                for line in *lines {
                    push_line(out, line);
                }
            }
            Self::Description(text) => {
                out.push('\n');
                for line in text.trim().lines() {
                    push_line(out, line.trim_end());
                }
            }
        }
    }
}

fn push_line(out: &mut String, line: &str) {
    out.push('\t');
    out.push_str(line);
    out.push('\n');
}

// Replace fields in place, including any old continuation lines. Append only
// missing fields so custom server sections retain their relative positions.
pub fn update_form(spec: &str, edits: &[FormEdit<'_>]) -> String {
    let mut out = String::with_capacity(spec.len());
    let mut written = vec![false; edits.len()];
    let mut replacing = false;
    for line in spec.lines() {
        if replacing && is_indented(line) {
            continue;
        }
        let index = split_field(line).and_then(|(name, _)| {
            edits
                .iter()
                .position(|edit| edit.name().eq_ignore_ascii_case(name))
        });
        if let Some(index) = index {
            if !written[index] {
                edits[index].write(&mut out);
                written[index] = true;
            }
            replacing = true;
            continue;
        }
        if !line.is_empty() {
            replacing = false;
        }
        out.push_str(line);
        out.push('\n');
    }
    for (edit, written) in edits.iter().zip(written) {
        if !written {
            edit.write(&mut out);
        }
    }
    out
}

pub fn set_description(spec: &str, description: &str) -> String {
    let text = if description.trim().is_empty() {
        EMPTY_DESCRIPTION
    } else {
        description
    };
    update_form(spec, &[FormEdit::Description(text)])
}

pub fn set_spec_field(spec: &str, field: &str, value: &str) -> String {
    update_form(spec, &[FormEdit::Value(field, value)])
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
    fn a_block_edit_replaces_repeated_headers_once_and_keeps_unknown_sections() {
        let spec = "View:\n\told\nExtra:\n\tView: sample\n\nVIEW:\n\tobsolete\n";
        let view = ["new".to_string()];
        let edits = [
            FormEdit::Block("View", &view),
            FormEdit::Value("Owner", "editor"),
        ];
        let saved = update_form(spec, &edits);
        assert_eq!(
            saved,
            "View:\n\tnew\nExtra:\n\tView: sample\n\nOwner:\teditor\n"
        );
        assert_eq!(update_form(&saved, &edits), saved);
    }

    #[test]
    fn empty_changelist_descriptions_keep_the_native_prompt() {
        let saved = set_description("Change: new", "  ");
        assert_eq!(
            saved,
            "Change: new\nDescription:\n\t<enter description here>\n"
        );
        assert_eq!(read_description(&saved), "");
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
