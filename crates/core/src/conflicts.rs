//! Conflicts settled by hand: a conflicted file read as its conflicts, and the lines that take one's place put back in
//! it. On bytes, not text: what is outside a conflict, its line endings and its encoding come out as they went in.

use std::hash::{Hash, Hasher};
use std::ops::Range;

/// One conflict of a file, as ranges of its [`lines`]: all of it, markers included, and the lines of each side.
#[derive(Debug, Clone, PartialEq)]
pub struct Block {
    pub all: Range<usize>,
    /// The checkout's lines.
    pub current: Range<usize>,
    /// The lines of what is brought in.
    pub incoming: Range<usize>,
}

/// Lines kept in a conflict's place.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Keep {
    Current,
    Incoming,
    /// The current lines, then the incoming ones.
    Both,
}

/// `text`'s lines, each with its line ending.
pub fn lines(text: &[u8]) -> Vec<&[u8]> {
    text.split_inclusive(|&b| b == b'\n').collect()
}

/// `line` without its line ending.
fn bare(line: &[u8]) -> &[u8] {
    let line = line.strip_suffix(b"\n").unwrap_or(line);
    line.strip_suffix(b"\r").unwrap_or(line)
}

/// A line's text to show, whatever its encoding.
pub fn shown(line: &[u8]) -> String {
    String::from_utf8_lossy(bare(line)).into_owned()
}

/// Names `text` for a caller that shows it and sends it back with its choice: the choice is refused once it changed.
pub fn hash(text: &[u8]) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    format!("{:016x}", h.finish())
}

/// How many `c` a marker line starts with: git writes 7, or the file's `conflict-marker-size`, alone or before a space
/// and a name. None on any other line.
/// shortcut: a file whose `conflict-marker-size` is under 7 shows no conflict; read the attribute if someone sets one.
fn marker(line: &[u8], c: u8) -> Option<usize> {
    let line = bare(line);
    let n = line.iter().take_while(|&&b| b == c).count();
    (n >= 7 && matches!(line.get(n), None | Some(b' '))).then_some(n)
}

/// The lines of a conflicted file as each side has it and as it was before both, none where it was not.
#[derive(Debug, Default)]
pub struct Sides<'a> {
    pub current: Vec<&'a [u8]>,
    pub incoming: Vec<&'a [u8]>,
    pub base: Vec<&'a [u8]>,
}

impl Sides<'_> {
    /// Whether one of the two sides has these lines, word for word.
    fn have(&self, part: &[&[u8]]) -> bool {
        holds(&self.current, part) || holds(&self.incoming, part)
    }
}

/// Whether `lines` hold `part` in a row, line endings aside (git ends a side's last line when the side does not).
/// shortcut: read again from the top for each conflict, a second for 500 of them in 90,000 lines; index the lines if that shows.
fn holds(lines: &[&[u8]], part: &[&[u8]]) -> bool {
    part.is_empty() || lines.windows(part.len()).any(|w| w.iter().zip(part).all(|(a, b)| bare(a) == bare(b)))
}

/// The conflicts of a file's `lines`. What a side has word for word is text that shows markers (a page about conflicts),
/// not a conflict.
pub fn blocks(lines: &[&[u8]], sides: &Sides) -> Vec<Block> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < lines.len() {
        match block_at(lines, at, sides) {
            Some(b) => {
                at = b.all.end;
                if !sides.have(&lines[b.all.clone()]) {
                    out.push(b);
                }
            }
            None => at += 1,
        }
    }
    out
}

/// The conflict opened by line `at`, if one is.
fn block_at(lines: &[&[u8]], at: usize, sides: &Sides) -> Option<Block> {
    let size = marker(lines[at], b'<')?;
    let is = |i: usize, c: u8| marker(lines[i], c) == Some(size);
    // Each marker `c` down to which `side` has every line from `from`: that part of the conflict may end there.
    let ends = |from: usize, side: &[&[u8]], c: u8| (from..lines.len()).filter(|&i| is(i, c)).take_while(|&i| holds(side, &lines[from..i])).collect::<Vec<_>>();
    let block = |current: usize, mid: usize, end: usize| Block { all: at..end + 1, current: at + 1..current, incoming: mid + 1..end };
    // Where the current lines end, and the line between the sides: git's diff3 style puts the lines both started from
    // between the two.
    let plain = ends(at + 1, &sides.current, b'=').into_iter().map(|mid| (mid, mid));
    let diff3 = ends(at + 1, &sides.current, b'|').into_iter().flat_map(|from| ends(from + 1, &sides.base, b'=').into_iter().map(move |mid| (from, mid)));
    // A side can have marker lines of its own: a title underlined with `=======`, a page about conflicts. No side has the
    // ones git wrote, so of the places that fit, the furthest down is the end of the conflict.
    let written = plain.chain(diff3).filter_map(|(current, mid)| Some(block(current, mid, *ends(mid + 1, &sides.incoming, b'>').last()?))).max_by_key(|b| b.all.end);
    // Edited by hand between its markers: up to its end, unless another conflict starts before (this one was cut short).
    written.or_else(|| {
        let end = (at + 1..lines.len()).find(|&i| is(i, b'>') || is(i, b'<')).filter(|&i| is(i, b'>'))?;
        let mid = (at + 1..end).find(|&i| is(i, b'='))?;
        Some(block((at + 1..mid).find(|&i| is(i, b'|')).unwrap_or(mid), mid, end))
    })
}

/// Whether conflict markers no side has are left in a file's `lines`, whole conflicts or not (one half deleted by hand).
pub fn marked(lines: &[&[u8]], sides: &Sides) -> bool {
    lines.iter().any(|l| (marker(l, b'<').is_some() || marker(l, b'>').is_some()) && !sides.have(&[l]))
}

/// The bytes that take conflict `b`'s place when `keep` is kept.
pub fn kept(lines: &[&[u8]], b: &Block, keep: Keep, sides: &Sides) -> Vec<u8> {
    let (parts, last): (&[&Range<usize>], _) = match keep {
        Keep::Current => (&[&b.current], &sides.current),
        Keep::Incoming => (&[&b.incoming], &sides.incoming),
        Keep::Both => (&[&b.current, &b.incoming], &sides.incoming),
    };
    let mut out: Vec<u8> = parts.iter().flat_map(|r| lines[(*r).clone()].concat()).collect();
    // At the end of the file, git ended a last line its side left without a line ending.
    let ended = last.last().is_none_or(|l| l.ends_with(b"\n"));
    if b.all.end == lines.len() && !ended && !parts[parts.len() - 1].is_empty() {
        out.truncate(bare(&out).len());
    }
    out
}

/// `text` as typed, with the line endings of the file's `lines`, its last line ended unless it is empty.
pub fn typed(lines: &[&[u8]], text: &str) -> Vec<u8> {
    let crlf = lines.first().is_some_and(|l| l.ends_with(b"\r\n"));
    let text = text.replace("\r\n", "\n");
    let text = if text.is_empty() || text.ends_with('\n') { text } else { text + "\n" };
    if crlf { text.replace('\n', "\r\n").into_bytes() } else { text.into_bytes() }
}

/// The file with each of `new`'s blocks swapped for its bytes. In order, and none over another.
pub fn swap(lines: &[&[u8]], new: &[(Block, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut at = 0;
    for (b, bytes) in new {
        out.extend(lines[at..b.all.start].concat());
        out.extend(bytes);
        at = b.all.end;
    }
    out.extend(lines[at..].concat());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sides<'a>(current: &'a str, incoming: &'a str) -> Sides<'a> {
        Sides { current: lines(current.as_bytes()), incoming: lines(incoming.as_bytes()), base: Vec::new() }
    }

    /// `work` with every conflict settled by `keep`.
    fn settle(work: &str, sides: &Sides, keep: Keep) -> String {
        let w = lines(work.as_bytes());
        let new: Vec<(Block, Vec<u8>)> = blocks(&w, sides).into_iter().map(|b| (b.clone(), kept(&w, &b, keep, sides))).collect();
        String::from_utf8(swap(&w, &new)).unwrap()
    }

    /// Settled on each side in turn, `work` is what that side has.
    fn gives_back(work: &str, current: &str, incoming: &str, base: &str) {
        let s = Sides { base: lines(base.as_bytes()), ..sides(current, incoming) };
        assert_eq!(settle(work, &s, Keep::Current), current);
        assert_eq!(settle(work, &s, Keep::Incoming), incoming);
    }

    const WORK: &str = "a\n<<<<<<< HEAD\nB2\n=======\nB1\n>>>>>>> feat\nc\n<<<<<<< HEAD\nD2\n=======\n>>>>>>> feat\n";

    #[test]
    fn each_side_takes_the_place_of_its_conflicts() {
        let (ours, theirs) = ("a\nB2\nc\nD2\n", "a\nB1\nc\n");
        gives_back(WORK, ours, theirs, "");
        assert_eq!(settle(WORK, &sides(ours, theirs), Keep::Both), "a\nB2\nB1\nc\nD2\n");
        // One conflict at a time: the other keeps its markers.
        let w = lines(WORK.as_bytes());
        let b = blocks(&w, &sides(ours, theirs));
        assert_eq!(String::from_utf8(swap(&w, &[(b[1].clone(), typed(&w, "mine"))])).unwrap(), "a\n<<<<<<< HEAD\nB2\n=======\nB1\n>>>>>>> feat\nc\nmine\n");
    }

    #[test]
    fn diff3_leaves_out_the_lines_both_started_from() {
        let work = "<<<<<<< HEAD\nB2\n||||||| 1a2b3c4\nb\n=======\nB1\n>>>>>>> feat\nc\n<<<<<<< HEAD\nD2\n||||||| 1a2b3c4\nTitle d\n=======\nd\n=======\nD1\n>>>>>>> feat\n";
        gives_back(work, "B2\nc\nD2\n", "B1\nc\nD1\n", "b\nc\nTitle d\n=======\nd\n");
        // The base of a criss-cross merge holds conflicts of its own, their markers longer.
        let base = "<<<<<<<<< Temporary merge branch 1\nx\n=========\ny\n>>>>>>>>> Temporary merge branch 2\n";
        gives_back(&format!("<<<<<<< HEAD\nB2\n||||||| merged common ancestors\n{base}=======\nB1\n>>>>>>> feat\n"), "B2\n", "B1\n", base);
    }

    #[test]
    fn a_title_underlined_like_a_marker_stays_in_its_side() {
        let work = "<<<<<<< HEAD\nInstalling\n=======\nmain\n=======\nSet up\n=======\nfeat\n>>>>>>> feat\n";
        gives_back(work, "Installing\n=======\nmain\n", "Set up\n=======\nfeat\n", "");
    }

    #[test]
    fn markers_shown_as_text_are_no_conflict() {
        let page = "Git writes:\n<<<<<<< HEAD\nyours\n=======\ntheirs\n>>>>>>> feat\nthen stops.\n";
        let count = |work: &str, s: &Sides| blocks(&lines(work.as_bytes()), s).len();
        let both = sides(page, page);
        assert_eq!(count(page, &both), 0);
        assert!(!marked(&lines(page.as_bytes()), &both));
        // A real one after it still counts, and so does half of one left by an edit.
        let work = format!("{page}<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> 1a2b3c4\n");
        assert_eq!(count(&work, &sides(&format!("{page}x\n"), &format!("{page}y\n"))), 1);
        let half = format!("{page}x\n>>>>>>> 1a2b3c4 (other)\n");
        assert_eq!(count(&half, &both), 0);
        assert!(marked(&lines(half.as_bytes()), &both));
        // The page itself in conflict, on either side.
        gives_back(&format!("<<<<<<< main\nx\n=======\n{page}>>>>>>> 1a2b3c4\n"), "x\n", page, "");
        gives_back(&format!("<<<<<<< main\n{page}=======\nx\n>>>>>>> 1a2b3c4\n"), page, "x\n", "");
        gives_back(&format!("<<<<<<< main\n{page}1\n=======\n{page}{page}2\n>>>>>>> 1a2b3c4\n{page}"), &format!("{page}1\n{page}"), &format!("{page}{page}2\n{page}"), "");
    }

    #[test]
    fn a_conflict_edited_between_its_markers_is_still_one() {
        // No longer what a side has, and the first cut short.
        let work = "<<<<<<< HEAD\nx\n=======\n<<<<<<< HEAD\nB2 edited\n||||||| 1a2b3c4\nb\n=======\nB1\n>>>>>>> feat\n";
        assert_eq!(blocks(&lines(work.as_bytes()), &sides("x\nB2\n", "B1\n")), [Block { all: 3..10, current: 4..5, incoming: 8..9 }]);
        for none in ["<<<<<<< HEAD\nx\n>>>>>>> feat\n", "<<<<<<<HEAD\n<<<<<< six\n<<<<<<< HEAD", ""] {
            assert_eq!(blocks(&lines(none.as_bytes()), &Sides::default()), [], "{none}");
        }
    }

    #[test]
    fn line_endings_and_encodings_come_out_as_they_went_in() {
        // Latin-1 with CRLF, markers too, as git writes them then.
        let work = b"\xe9t\xe9\r\n<<<<<<< HEAD\r\nm\xe2le\r\n=======\r\nfeat\r\n>>>>>>> feat\r\nfin".to_vec();
        let (w, s) = (lines(&work), Sides { current: lines(b"\xe9t\xe9\r\nm\xe2le\r\nfin"), incoming: lines(b"\xe9t\xe9\r\nfeat\r\nfin"), base: Vec::new() });
        let b = blocks(&w, &s).remove(0);
        assert_eq!(swap(&w, &[(b.clone(), kept(&w, &b, Keep::Current, &s))]), b"\xe9t\xe9\r\nm\xe2le\r\nfin");
        assert_eq!(swap(&w, &[(b, typed(&w, "one\ntwo"))]), b"\xe9t\xe9\r\none\r\ntwo\r\nfin");
        assert_eq!(shown(w[2]), "m\u{fffd}le");
    }

    #[test]
    fn a_side_without_a_final_newline_keeps_none() {
        let work = "one\n<<<<<<< HEAD\nmain\n=======\nfeat\n>>>>>>> feat\n";
        gives_back(work, "one\nmain", "one\nfeat\n", "");
        assert_eq!(settle(work, &sides("one\nmain", "one\nfeat"), Keep::Both), "one\nmain\nfeat");
        // The side has no line there: the line before the conflict keeps its ending.
        assert_eq!(settle("one\n<<<<<<< HEAD\n=======\nfeat\n>>>>>>> feat\n", &sides("one", "one\nfeat\n"), Keep::Current), "one\n");
    }

    #[test]
    fn typed_text_can_be_empty() {
        let w = lines(b"a\n");
        assert_eq!(typed(&w, ""), b"");
        assert_eq!(typed(&w, "x\r\ny\n"), b"x\ny\n");
        assert_ne!(hash(b"a"), hash(b"b"));
    }
}
