//! The EXP gauge as a second witness for the percentage.
//!
//! Under the EXP readout the HUD draws the EXP bar: a yellow-green fill from
//! the left over a grey track. In the game's 1x picture (`native.rs`) it sits at
//! a fixed offset from the readout, so its fill length measures the percentage
//! to within a pixel of the bar (under 1% of a level), independently of the
//! digits. A read whose percentage disagrees with the bar is refused
//! (maple-route uses the same check).
//!
//! The check only speaks when the bar is plainly visible: its painted run must
//! have the bar's length, with fill followed only by track. A cursor, tooltip
//! or window over the bar breaks that, and then the bar says nothing.

use crate::capture::Frame;
use crate::settings::Region;

/// The bar's row below the EXP box's bottom edge and its left end relative to
/// the box's left edge, in 1x pixels: measured on every 1x HUD in
/// `testdata/frames`. The bottom edge is the same for every EXP box MScout has
/// shipped, whatever its top.
const BELOW: i32 = 6;
const LEFT: i32 = -24;
/// The bar's painted length, border to border.
const LENGTH: i32 = 117;
/// How far the run found may differ from [`LENGTH`].
const LENGTH_SLACK: i32 = 3;
/// How far the readout's percentage may be from the bar's fill: three pixels.
pub const TOLERANCE: f64 = 2.6;

fn pixel(frame: &Frame, x: i32, y: i32) -> Option<(i32, i32, i32)> {
    if x < 0 || y < 0 || x >= frame.width as i32 || y >= frame.height as i32 {
        return None;
    }
    let i = ((y as u32 * frame.width + x as u32) * 4) as usize;
    Some((
        i32::from(frame.rgba[i]),
        i32::from(frame.rgba[i + 1]),
        i32::from(frame.rgba[i + 2]),
    ))
}

/// The fill: bright and clearly coloured (yellow-green, with lighter highlights).
fn is_fill((r, g, b): (i32, i32, i32)) -> bool {
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    max >= 120 && max - min >= 60 && g >= b
}

/// The empty track: bright grey.
fn is_track((r, g, b): (i32, i32, i32)) -> bool {
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    max >= 120 && max - min < 40
}

/// The bar's fill as a percentage, or `None` when the bar is not plainly
/// visible at its place under `exp_box`.
pub fn fill_percent(frame: &Frame, exp_box: Region) -> Option<f64> {
    let y = exp_box.y + exp_box.h + BELOW;
    let start = exp_box.x + LEFT;
    // The run: from the bar's left border, every pixel that is fill or track.
    let mut x = start - 2;
    while x < start + 3 && !pixel(frame, x, y).is_some_and(|p| is_fill(p) || is_track(p)) {
        x += 1;
    }
    let first = x;
    // The bar's white border, left and right, reads as track; the inside
    // starts one pixel in.
    x += 1;
    let mut last_fill: Option<i32> = None;
    let mut seen_track = false;
    while let Some(p) = pixel(frame, x, y) {
        if is_fill(p) {
            if seen_track {
                // Fill after track: something is drawn over the bar.
                return None;
            }
            last_fill = Some(x);
        } else if is_track(p) {
            seen_track = true;
        } else {
            break;
        }
        x += 1;
    }
    let length = x - first;
    if (length - LENGTH).abs() > LENGTH_SLACK {
        return None;
    }
    // Fill counts from the first pixel inside the border; the inside is the
    // run less its two border pixels.
    let filled = last_fill.map_or(0, |end| end - first);
    Some((filled as f64 / (length - 2) as f64 * 100.0).clamp(0.0, 100.0))
}

/// Why a read's percentage is refused, when the bar disagrees with it.
pub fn disagreement(frame: &Frame, exp_box: Region, pct: f64) -> Option<String> {
    let fill = fill_percent(frame, exp_box)?;
    ((fill - pct).abs() > TOLERANCE)
        .then(|| format!("the EXP bar is {fill:.1}% full but the readout says {pct:.2}%"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::corpus;

    /// Every scene's bar agrees with its true percentage, read where the reader
    /// would read it: the 1x picture with the derived EXP box.
    #[test]
    fn the_bar_agrees_with_every_scene() {
        let mut checked = 0;
        for case in corpus::load_cases() {
            let prepared = crate::native::prepare(corpus::compose_frame(&case), case.mode());
            let frame = prepared.frame;
            let preset = crate::preset::for_size(frame.width, frame.height, prepared.mode)
                .expect("a preset");
            let exp_box = preset.calibration.exp.expect("an EXP box");
            let fill = fill_percent(&frame, exp_box)
                .unwrap_or_else(|| panic!("{}: no bar found", case.key));
            assert!(
                (fill - case.truth.pct).abs() <= TOLERANCE,
                "{}: bar {fill:.2}% vs {}%",
                case.key,
                case.truth.pct
            );
            checked += 1;
        }
        assert!(checked >= 40);
    }

    #[test]
    fn a_covered_bar_says_nothing() {
        let case = corpus::load_cases().into_iter().next().expect("a case");
        let prepared = crate::native::prepare(corpus::compose_frame(&case), case.mode());
        let mut frame = prepared.frame;
        let exp_box = crate::preset::for_size(frame.width, frame.height, prepared.mode)
            .expect("a preset")
            .calibration
            .exp
            .expect("an EXP box");
        // Paint a dark cursor-sized blot in the middle of the bar.
        let y = exp_box.y + exp_box.h + BELOW;
        for x in exp_box.x + 10..exp_box.x + 22 {
            let i = ((y as u32 * frame.width + x as u32) * 4) as usize;
            frame.rgba[i..i + 3].copy_from_slice(&[10, 10, 10]);
        }
        assert_eq!(fill_percent(&frame, exp_box), None);
    }
}
