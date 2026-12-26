//! Git and Perforce manual resolutions share the editor's conflict markers.

#[derive(Clone, Copy)]
enum Section {
    Text,
    Current,
    Base,
    Incoming,
}

fn marker(line: &str) -> Option<(u8, usize)> {
    let bytes = line.as_bytes();
    let symbol = *bytes.first()?;
    if !matches!(symbol, b'<' | b'|' | b'=' | b'>') {
        return None;
    }
    let width = bytes.iter().take_while(|&&byte| byte == symbol).count();
    let suffix = &bytes[width..];
    if width < 7
        || suffix
            .first()
            .is_some_and(|byte| !byte.is_ascii_whitespace())
        || (symbol == b'=' && !suffix.iter().all(u8::is_ascii_whitespace))
    {
        return None;
    }
    Some((symbol, width))
}

pub(super) fn has_start(text: &str) -> bool {
    text.lines()
        .any(|line| matches!(marker(line), Some((b'<', _))))
}

pub(super) fn has_unresolved_markers(text: &str) -> bool {
    text.lines()
        .any(|line| matches!(marker(line), Some((b'<' | b'|' | b'>', _))))
}

pub(super) fn take_both_sides(text: &str) -> Option<String> {
    use Section::*;
    let mut out = String::with_capacity(text.len());
    let mut section = Text;
    let mut width = 0;
    let mut found = false;
    for line in text.split_inclusive('\n') {
        // A wider conflict-marker-size lets files contain examples of narrower markers.
        let tag = marker(line).filter(|&(_, size)| width == 0 || size == width);
        let Some((symbol, size)) = tag else {
            if !matches!(section, Base) {
                out.push_str(line);
            }
            continue;
        };
        match (section, symbol) {
            (Text, b'<') => {
                width = size;
                section = Current;
            }
            (Current, b'|') => section = Base,
            (Current | Base, b'=') => section = Incoming,
            (Incoming, b'>') => {
                section = Text;
                width = 0;
                found = true;
            }
            (Text, b'=') => out.push_str(line),
            _ => return None,
        }
    }
    (found && matches!(section, Text)).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeping_both_sides_drops_markers_and_the_diff3_base() {
        let plain = "a\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\nz\n";
        assert_eq!(
            take_both_sides(plain).as_deref(),
            Some("a\nours\ntheirs\nz\n")
        );
        let diff3 = "<<<<<<< HEAD\nours\n||||||| base\nbase\n=======\ntheirs\n>>>>>>> side\n";
        assert_eq!(take_both_sides(diff3).as_deref(), Some("ours\ntheirs\n"));
        assert_eq!(take_both_sides("no markers\n"), None);
    }

    #[test]
    fn empty_sides_do_not_remove_a_newline_or_introduce_one() {
        for (ours, theirs, expected) in [
            ("one\n", "", "one\n"),
            ("", "two\n", "two\n"),
            ("", "", ""),
            ("\n", "two\n", "\ntwo\n"),
            ("one\n", "\n", "one\n\n"),
        ] {
            let input = format!("start\n<<<<<<< HEAD\n{ours}=======\n{theirs}>>>>>>> next\nend\n");
            assert_eq!(
                take_both_sides(&input),
                Some(format!("start\n{expected}end\n"))
            );
        }
    }

    #[test]
    fn adjacent_three_way_conflicts_exclude_even_an_immediate_base_section() {
        let first = "<<<<<<< HEAD\r\n||||||| base\r\nold\r\n=======\r\nnew\r\n>>>>>>> next\r\n";
        let second = "<<<<<<< HEAD\r\nleft\r\n||||||| base\r\n=======\r\n>>>>>>> next";
        assert_eq!(
            take_both_sides(&format!("{first}{second}")).as_deref(),
            Some("new\r\nleft\r\n")
        );
    }

    #[test]
    fn marker_like_text_in_a_line_or_heading_is_preserved() {
        let prefix = "literal <<<<<<< note\n=======\n";
        let ours = "<<<<<<<literal\n======= heading\n========\n";
        let theirs = "value >>>>>>> label\n>>>>>>>literal\n";
        let input = format!("{prefix}<<<<<<< HEAD\n{ours}=======\n{theirs}>>>>>>> side\n");
        assert_eq!(
            take_both_sides(&input),
            Some(format!("{prefix}{ours}{theirs}"))
        );
    }

    #[test]
    fn wider_markers_keep_narrower_example_markers_as_content() {
        let sample = "<<<<<<< example\nleft\n=======\nright\n>>>>>>> example\n";
        let input = format!("<<<<<<<<< HEAD\n{sample}=========\nnext\n>>>>>>>>> incoming\n");
        assert_eq!(take_both_sides(&input), Some(format!("{sample}next\n")));
    }

    #[test]
    fn marker_detection_does_not_block_literal_examples_in_prose() {
        for text in [
            "Sample: <<<<<<< HEAD and >>>>>>> branch\n",
            "    <<<<<<< indented\n",
            "<<<<<<<literal\n>>>>>>>literal\n",
        ] {
            assert!(!has_start(text));
            assert!(!has_unresolved_markers(text));
        }
        assert!(has_start("a\n<<<<<<< HEAD\r\n"));
        assert!(has_unresolved_markers("a\n<<<<<<<"));
        assert!(has_unresolved_markers("||||||| Base\n"));
        assert!(!has_unresolved_markers("Heading\n=======\n"));
        assert!(has_unresolved_markers(">>>>>>>>>\ttopic"));
        assert!(!has_start(">>>>>>> side"));
    }

    #[test]
    fn malformed_conflicts_never_return_partial_output() {
        let valid = "<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> side\n";
        for malformed in [
            "<<<<<<< HEAD\nmissing separator\n>>>>>>> side\n",
            "<<<<<<< HEAD\n=======\nmissing end\n",
            "<<<<<<< HEAD\n=======\nright\n>>>>>>>> wrong width\n",
            "<<<<<<< HEAD\n=======\n=======\n>>>>>>> side\n",
            "<<<<<<< HEAD\n<<<<<<< nested\n=======\n>>>>>>> side\n",
            ">>>>>>> unmatched\n",
        ] {
            assert_eq!(
                take_both_sides(&format!("{valid}{malformed}")),
                None,
                "{malformed:?}"
            );
        }
    }
}
