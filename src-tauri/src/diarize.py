"""NotesDive's optional local speaker analysis. No network calls or voice identities."""
import argparse
import json
import sys
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", required=True)
    parser.add_argument("--segmentation", required=True)
    parser.add_argument("--embedding", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--speakers", type=int, default=0)
    args = parser.parse_args()
    import sherpa_onnx
    import soundfile as sf

    audio, rate = sf.read(args.audio, dtype="float32", always_2d=True)
    if rate != 16000 or audio.shape[1] != 1:
        raise ValueError("Speaker analysis expects the prepared mono 16 kHz WAV")
    config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                model=args.segmentation, window_shift_ratio=0.5,
            ),
            num_threads=2,
        ),
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=args.embedding, num_threads=2,
        ),
        clustering=sherpa_onnx.FastClusteringConfig(
            num_clusters=args.speakers if args.speakers > 0 else -1,
            threshold=0.5,
        ),
        min_duration_on=0.3,
        min_duration_off=0.5,
    )
    if not config.validate():
        raise ValueError("Speaker analysis models could not be loaded")
    engine = sherpa_onnx.OfflineSpeakerDiarization(config)

    def progress(done, total):
        if total:
            print(f"NOTESDIVE_PROGRESS={min(99, int(done * 100 / total))}", file=sys.stderr, flush=True)
        return 0

    turns = engine.process(audio[:, 0], callback=progress).sort_by_start_time()
    identities = {}
    result = []
    for turn in turns:
        if turn.end <= turn.start:
            continue
        speaker = identities.setdefault(turn.speaker, len(identities) + 1)
        result.append({"startMs": round(turn.start * 1000), "endMs": round(turn.end * 1000), "speaker": speaker})
    Path(args.output).write_text(json.dumps(result), encoding="utf-8")


if __name__ == "__main__":
    main()
