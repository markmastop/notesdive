use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    #[serde(default)] pub timestamps: bool,
    #[serde(default)] pub speakers: bool,
    pub speaker_count: Option<u32>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub speaker: Option<u32>,
    pub overlap: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn { pub start_ms: u64, pub end_ms: u64, pub speaker: u32 }
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    pub text: String,
    pub segments: Vec<Segment>,
    pub speaker_count: usize,
    pub warnings: Vec<String>,
}
fn offsets(value: &Value) -> Option<(u64, u64)> {
    let start = value["offsets"]["from"].as_u64()?;
    let end = value["offsets"]["to"].as_u64()?;
    (end >= start).then_some((start, end))
}
fn speaker_at(start: u64, end: u64, turns: &[Turn]) -> (Option<u32>, bool) {
    let mut coverage = BTreeMap::<u32, u64>::new();
    for turn in turns {
        let overlap = end.min(turn.end_ms).saturating_sub(start.max(turn.start_ms));
        if overlap > 0 { *coverage.entry(turn.speaker).or_default() += overlap; }
    }
    let mut ranked: Vec<_> = coverage.into_iter().collect();
    ranked.sort_by_key(|&(_, duration)| std::cmp::Reverse(duration));
    if let Some(&(speaker, _)) = ranked.first() {
        let mixed = ranked.get(1).is_some_and(|&(_, duration)| duration * 3 > end.saturating_sub(start).max(1));
        return (if mixed { None } else { Some(speaker) }, mixed);
    }
    let middle = start + end.saturating_sub(start) / 2;
    turns.iter().map(|turn| {
        let distance = if middle < turn.start_ms { turn.start_ms - middle } else { middle.saturating_sub(turn.end_ms) };
        (distance, turn.speaker)
    }).min().filter(|&(distance, _)| distance <= 250).map(|(_, speaker)| (Some(speaker), false)).unwrap_or((None, false))
}
fn words(value: &Value, start: u64, end: u64) -> Option<Vec<(u64, u64, String)>> {
    let tokens = value["tokens"].as_array()?;
    let mut result: Vec<(u64, u64, String)> = vec![];
    let mut original = String::new();
    for token in tokens {
        if token["id"].as_u64().is_some_and(|id| id >= 50257) { continue; }
        let text = token["text"].as_str()?;
        original.push_str(text);
        let (from, to) = offsets(token)?;
        // Reject compressed/unmapped VAD times instead of inventing word timing.
        if from.saturating_add(1000) < start || to > end.saturating_add(1000) { return None; }
        let begins_word = text.starts_with(char::is_whitespace);
        if begins_word || result.is_empty() {
            result.push((from, to, text.to_owned()));
        } else if let Some(word) = result.last_mut() { word.1 = to; word.2.push_str(text); }
    }
    if original.trim() != value["text"].as_str()?.trim() || result.is_empty() { return None; }
    Some(result)
}

pub fn parse(json: &str, turns: &[Turn], diarize: bool) -> Result<Vec<Segment>, String> {
    let data: Value = serde_json::from_str(json).map_err(|e| format!("Could not read timed transcript: {e}"))?;
    let entries = data["transcription"].as_array().ok_or("Whisper did not return timestamped segments.")?;
    let mut result: Vec<Segment> = vec![];
    for entry in entries {
        let (start, end) = offsets(entry).ok_or("Whisper returned invalid timestamps.")?;
        let text = entry["text"].as_str().ok_or("Whisper returned invalid text.")?.trim();
        if text.is_empty() { continue; }
        let units = if diarize { words(entry, start, end).unwrap_or_else(|| vec![(start, end, text.into())]) }
            else { vec![(start, end, text.into())] };
        for (from, to, text) in units {
            let (speaker, overlap) = if diarize { speaker_at(from, to, turns) } else { (None, false) };
            if diarize {
                if let Some(previous) = result.last_mut() {
                    if previous.speaker == speaker && previous.overlap == overlap && from.saturating_sub(previous.end_ms) <= 1800 && to.saturating_sub(previous.start_ms) <= 15000 {
                        previous.text.push(' '); previous.text.push_str(text.trim()); previous.end_ms = previous.end_ms.max(to); continue;
                    }
                }
            }
            result.push(Segment { start_ms: from, end_ms: to, text: text.trim().into(), speaker, overlap });
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_original_timestamps_and_splits_on_word_speaker_changes() {
        let json = r#"{"transcription":[{"offsets":{"from":4000,"to":6500},"text":" Hello world.","tokens":[{"id":1,"text":" Hello","offsets":{"from":4000,"to":4500}},{"id":2,"text":" world.","offsets":{"from":6000,"to":6500}}]}]}"#;
        let turns = vec![Turn { start_ms: 3900, end_ms: 4600, speaker: 1 }, Turn { start_ms: 5900, end_ms: 6600, speaker: 2 }];
        let output = parse(json, &turns, true).unwrap();
        assert_eq!(output.len(), 2); assert_eq!(output[0].start_ms, 4000);
        assert_eq!(output[0].speaker, Some(1)); assert_eq!(output[1].speaker, Some(2));
        assert_eq!(output.iter().map(|part| part.text.as_str()).collect::<Vec<_>>().join(" "), "Hello world.");
    }
    #[test]
    fn marks_mixed_speech_and_leaves_unmatched_segments_unassigned() {
        let turns = vec![Turn { start_ms: 0, end_ms: 1000, speaker: 1 }, Turn { start_ms: 0, end_ms: 1000, speaker: 2 }];
        assert_eq!(speaker_at(100, 800, &turns), (None, true));
        assert_eq!(speaker_at(3000, 4000, &turns), (None, false));
        assert!(parse(r#"{"transcription":[{"offsets":{"from":-1,"to":2},"text":"x"}]}"#, &[], false).is_err());
    }
    #[test]
    fn invalid_word_timing_falls_back_to_the_original_segment() {
        let json = r#"{"transcription":[{"offsets":{"from":8000,"to":9000},"text":"Original text","tokens":[{"id":1,"text":"Original text","offsets":{"from":0,"to":1000}}]}]}"#;
        let output = parse(json, &[], true).unwrap();
        assert_eq!(output[0].start_ms, 8000); assert_eq!(output[0].text, "Original text");
    }
}
