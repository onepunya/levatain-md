#!/usr/bin/env python3
"""Lightweight JJ reference video analyzer (OpenCV + numpy).
Outputs JSON to stdout: scene cuts, brightness flashes, low-sat (bw), motion hints.
Falls back gracefully if opencv is missing.
"""
import json
import sys
import math

def fail(msg, code=1):
    print(json.dumps({"ok": False, "error": msg}))
    sys.exit(code)

def main():
    if len(sys.argv) < 2:
        fail("usage: analyze_jj.py <video_path> [max_seconds]")

    path = sys.argv[1]
    max_seconds = float(sys.argv[2]) if len(sys.argv) > 2 else 45.0

    try:
        import cv2
        import numpy as np
    except ImportError as e:
        fail(f"opencv/numpy not installed: {e}", 2)

    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        fail("cannot open video")

    fps = float(cap.get(cv2.CAP_PROP_FPS) or 25.0)
    if fps <= 1:
        fps = 25.0
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    duration = min(max_seconds, (total / fps) if total > 0 else max_seconds)

    sample_fps = min(8.0, fps)
    step = max(1, int(round(fps / sample_fps)))

    prev_hist = None
    prev_gray = None
    times = []
    hist_diffs = []
    brightness = []
    sats = []
    motions = []

    idx = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        t = idx / fps
        if t > duration:
            break
        if idx % step != 0:
            idx += 1
            continue

        small = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)
        hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

        hist = cv2.calcHist([hsv], [0, 1], None, [24, 24], [0, 180, 0, 256])
        cv2.normalize(hist, hist)

        if prev_hist is not None:
            diff = float(cv2.compareHist(prev_hist, hist, cv2.HISTCMP_BHATTACHARYYA))
        else:
            diff = 0.0

        mean_b = float(np.mean(gray))
        mean_s = float(np.mean(hsv[:, :, 1]))

        motion = 0.0
        if prev_gray is not None:
            flow = cv2.calcOpticalFlowFarneback(prev_gray, gray, None, 0.5, 2, 15, 2, 5, 1.1, 0)
            mag = np.sqrt(flow[..., 0] ** 2 + flow[..., 1] ** 2)
            motion = float(np.mean(mag))

        times.append(t)
        hist_diffs.append(diff)
        brightness.append(mean_b)
        sats.append(mean_s)
        motions.append(motion)

        prev_hist = hist
        prev_gray = gray
        idx += 1

    cap.release()

    if len(times) < 3:
        fail("video too short or unreadable")

    diffs = np.array(hist_diffs, dtype=np.float64)
    bright = np.array(brightness, dtype=np.float64)
    sat = np.array(sats, dtype=np.float64)
    mot = np.array(motions, dtype=np.float64)

    # Scene cuts: peaks in histogram distance
    med = float(np.median(diffs))
    mad = float(np.median(np.abs(diffs - med))) + 1e-6
    cut_thresh = max(0.35, med + 2.5 * mad)
    cuts = [0.0]
    for i in range(1, len(times)):
        if diffs[i] >= cut_thresh and (times[i] - cuts[-1]) >= 0.35:
            cuts.append(float(times[i]))
    if cuts[-1] < duration - 0.25:
        cuts.append(float(duration))
    else:
        cuts[-1] = float(duration)

    # Merge very short segments into neighbors
    merged = [cuts[0]]
    for c in cuts[1:]:
        if c - merged[-1] < 0.45 and len(merged) > 1:
            merged[-1] = c
        else:
            merged.append(c)
    if len(merged) < 2:
        merged = [0.0, float(duration)]
    cuts = merged

    segments = []
    for i in range(len(cuts) - 1):
        start, end = cuts[i], cuts[i + 1]
        if end - start < 0.2:
            continue
        # sample indices in this range
        mask = (np.array(times) >= start) & (np.array(times) < end)
        if not np.any(mask):
            mask = (np.array(times) >= start)
        local_b = bright[mask]
        local_s = sat[mask]
        local_m = mot[mask]
        local_t = np.array(times)[mask]

        flash = bool(np.any(local_b > (np.median(bright) + 45)) and np.max(local_b) > 200)
        bw = bool(np.mean(local_s) < 35)

        # motion classification
        if len(local_m) < 2:
            motion = "zoomIn"
        else:
            avg_m = float(np.mean(local_m))
            # crude pan via horizontal flow would need full flow; use magnitude + brightness trend
            b_slope = float(local_b[-1] - local_b[0]) if len(local_b) > 1 else 0.0
            if avg_m > 2.8:
                motion = "shake"
            elif avg_m > 1.4:
                # alternate pan based on index for variety
                motion = "panL" if (i % 2 == 0) else "panR"
            elif b_slope > 8:
                motion = "zoomIn"
            elif b_slope < -8:
                motion = "zoomOut"
            elif avg_m > 0.7:
                motion = "tilt"
            else:
                motion = "zoomIn"

        in_fx = "blurIn"
        if flash:
            in_fx = "popIn"
        elif motion == "tilt":
            in_fx = "tiltIn"
        elif i % 3 == 1:
            in_fx = "popIn"

        out_fx = None
        length = end - start
        if length < 1.2:
            out_fx = "punch"
        elif i == len(cuts) - 2:
            out_fx = "tvoff"
        elif i % 4 == 2:
            out_fx = "shrink"
        elif i % 5 == 3:
            out_fx = "bars"

        segments.append({
            "start": round(float(start), 3),
            "end": round(float(end), 3),
            "motion": motion,
            "inFx": in_fx,
            "outFx": out_fx,
            "flash": flash,
            "bw": bw,
            "soft": True
        })

    print(json.dumps({
        "ok": True,
        "duration": round(float(duration), 3),
        "fps": round(fps, 3),
        "segments": segments,
        "cutCount": max(0, len(segments))
    }))

if __name__ == "__main__":
    main()
