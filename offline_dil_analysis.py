#!/usr/bin/env python3
"""Offline DIL PAM analysis for a captured waveform file.

The capture file is expected to have one sample per line as:
    timestamp amplitude

This script:
  1) plots the raw file contents,
  2) reconstructs the symbol amplitude lookup table from the V90 mu-law formula,
  3) estimates a global scaling factor,
  4) maps each sample to the nearest DIL PAM symbol amplitude,
  5) reports samples that do not map cleanly.
"""

from __future__ import annotations

import argparse
import math
import statistics
from pathlib import Path

MAX_LINEAR_AMPLITUDE = 8031
NUM_PAM_SYMBOLS = 256


def construct_amplitude_lookup_table() -> list[float]:
    """Reimplement V90PAMEncoder.constructAmplitudeLookupTable()."""
    table: list[float] = []
    for symbol in range(NUM_PAM_SYMBOLS):
        segment = (symbol >> 4) & 0x0F
        step = symbol & 0x0F
        linear14 = ((2 * step + 33) << segment) - 33
        table.append(linear14 / MAX_LINEAR_AMPLITUDE)
    return table


def parse_capture(path: Path) -> tuple[list[float], list[float]]:
    timestamps: list[float] = []
    amplitudes: list[float] = []

    with path.open("r", encoding="utf-8") as fh:
        for line_number, raw_line in enumerate(fh, start=1):
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.replace("\t", " ").split()
            if len(parts) < 2:
                # Skip header metadata and other non-sample rows.
                continue
            try:
                float(parts[0])
                float(parts[1])
            except ValueError:
                # Skip leading metadata lines such as file names and "Sample Rate:" headers.
                continue
            try:
                timestamps.append(float(parts[0]))
                amplitudes.append(float(parts[1]))
            except ValueError as exc:
                raise ValueError(f"Bad numeric data on line {line_number}: {raw_line!r}") from exc

    if not timestamps:
        raise ValueError(f"No sample data found in {path}")

    return timestamps, amplitudes


def nearest_symbol_for_value(value: float, lookup: list[float]) -> tuple[int, float]:
    """Return the lookup-table symbol and amplitude nearest to a given absolute amplitude."""
    if value < 0:
        value = abs(value)
    best_index = 0
    best_diff = abs(value - lookup[0])
    for index, candidate in enumerate(lookup[1:], start=1):
        diff = abs(value - candidate)
        if diff < best_diff:
            best_diff = diff
            best_index = index
    return best_index, lookup[best_index]


def estimate_scale(samples: list[float], lookup: list[float]) -> float:
    """Estimate a global scaling factor so the capture aligns to the lookup amplitudes."""
    if not samples:
        return 1.0
    max_sample = max(abs(v) for v in samples)
    max_lookup = max(lookup)
    scale = max_sample / max_lookup if max_lookup > 0 else 1.0

    for _ in range(10):
        adjusted = [abs(v) / scale for v in samples]
        ratios = []
        for value in adjusted:
            _, nearest = nearest_symbol_for_value(value, lookup)
            if nearest > 0:
                ratios.append(abs(value) / nearest)
        if not ratios:
            break
        scale = statistics.median(ratios)
    return scale


def detect_reference_period(samples: list[float], min_lag: int = 32, max_lag: int = 128) -> int:
    """Find the dominant repeating DIL reference burst in the clean early capture window."""
    if len(samples) < min_lag * 2:
        return 1

    abs_samples = [abs(v) for v in samples]
    med = statistics.median(abs_samples)
    low = max(0.01, med * 0.15)
    high = med * 1.75
    band = [v for v in samples if low <= abs(v) <= high]
    if len(band) < min_lag * 2:
        return 1

    centered = [v - statistics.mean(band) for v in band]
    best_lag = min_lag
    best_score = float("-inf")
    for lag in range(min_lag, min(max_lag, len(centered) // 2) + 1):
        score = 0.0
        for i in range(len(centered) - lag):
            score += centered[i] * centered[i + lag]
        score /= max(1, len(centered) - lag)
        if score > best_score:
            best_score = score
            best_lag = lag
    return best_lag


def build_reference_template(samples: list[float], period: int) -> list[float]:
    """Compound repeated segments by median alignment to suppress noise and extract a clean reference template."""
    if period <= 0 or len(samples) < period:
        return samples[:]

    windows: list[list[float]] = []
    for start in range(0, len(samples) - period + 1, period):
        windows.append(samples[start : start + period])
    if not windows:
        return samples[:]

    length = len(windows[0])
    template = [0.0] * length
    for i in range(length):
        values = [window[i] for window in windows if len(window) == length]
        template[i] = statistics.median(values) if values else 0.0
    return template


def print_reference_template(title: str, template: list[float]) -> None:
    """Print a compact extracted reference template for manual inspection."""
    print(f"{title}")
    print("index   sample")
    for idx, value in enumerate(template):
        if idx >= 120:
            break
        print(f"{idx:>4d}  {value: .6f}")
    if len(template) > 120:
        print("... truncated to first 120 samples ...")


def clean_segment_positions(samples: list[float], period: int, max_outliers: int = 2, mad_multiplier: float = 6.0) -> tuple[list[float], list[dict[str, float | int]]]:
    """Use the median of valid values per position and then trim values more than one stddev from that median, requiring >50% retained."""
    if period <= 0 or len(samples) < period:
        return samples[:], []

    windows: list[list[float]] = []
    for start in range(0, len(samples) - period + 1, period):
        windows.append(samples[start : start + period])
    if not windows:
        return samples[:], []

    stats: list[dict[str, float | int]] = []
    cleaned: list[float] = []
    for idx in range(period):
        values = [window[idx] for window in windows if idx < len(window)]
        if not values:
            cleaned.append(0.0)
            stats.append({"position": idx, "median": 0.0, "variance": 0.0, "kept": 0, "discarded": 0, "retained_pct": 0.0})
            continue

        med = statistics.median(values)
        deviations = [abs(v - med) for v in values]
        mad = statistics.median(deviations)
        cutoff = mad_multiplier * mad if mad > 0 else max(1e-6, 0.05 * max(abs(med), 1.0e-6))
        kept = [v for v in values if abs(v - med) <= cutoff]
        if len(kept) < max(1, len(values) - max_outliers):
            kept = values

        for _ in range(max_outliers):
            if len(kept) <= 1:
                break
            median_kept = statistics.median(kept)
            devs = [abs(v - median_kept) for v in kept]
            med_dev = statistics.median(devs)
            if med_dev <= 0:
                break
            trimmed = [v for v in kept if abs(v - median_kept) <= max(3.0 * med_dev, cutoff)]
            if len(trimmed) >= len(kept) - 1:
                break
            kept = trimmed

        if kept:
            sigma = statistics.pstdev(kept)
            if sigma > 0:
                sigma_trimmed = [v for v in kept if abs(v - statistics.median(kept)) <= sigma]
                if len(sigma_trimmed) >= max(1, math.ceil(len(kept) * 0.5)):
                    kept = sigma_trimmed

        final_median = statistics.median(kept)
        variance = sum((v - final_median) ** 2 for v in kept) / len(kept) if kept else 0.0
        retained_pct = (len(kept) / len(values)) * 100.0 if values else 0.0
        cleaned.append(final_median)
        stats.append({
            "position": idx,
            "median": final_median,
            "variance": variance,
            "kept": len(kept),
            "discarded": len(values) - len(kept),
            "retained_pct": retained_pct,
        })
    return cleaned, stats


def symbolise_reference(reference: list[float], lookup: list[float], scale: float) -> tuple[list[str], list[dict[str, float | int | str]]]:
    """Map each cleaned reference amplitude to a signed 8-bit symbol representation for inspection."""
    encoded: list[str] = []
    details: list[dict[str, float | int | str]] = []
    for value in reference:
        magnitude = abs(value)
        regressed = magnitude / scale
        symbol_index, nearest_amp = nearest_symbol_for_value(regressed, lookup)
        sign = "+" if value >= 0 else "-"
        encoded.append(f"{sign}{symbol_index:03d}")
        details.append({"value": value, "symbol_index": symbol_index, "nearest_amp": nearest_amp, "sign": sign})
    return encoded, details


def print_variance_summary(stats: list[dict[str, float | int]], max_rows: int = 20) -> None:
    """Print the per-position variance after one-sigma trimming to validate the single-symbol-plus-noise assumption."""
    retained = [entry for entry in stats if isinstance(entry.get("retained_pct"), (int, float))]
    min_retained = min((float(entry["retained_pct"]) for entry in retained), default=0.0)
    avg_retained = statistics.fmean(float(entry["retained_pct"]) for entry in retained) if retained else 0.0
    print("Per-position variance across the reference period after one-sigma trimming:")
    print("pos  median        variance     kept   discarded   retained%")
    for entry in stats[:max_rows]:
        print(f"{int(entry['position']):>3d}  {float(entry['median']):> .6f}  {float(entry['variance']):> .6e}  {int(entry['kept']):>4d}  {int(entry['discarded']):>9d}  {float(entry['retained_pct']):>8.2f}%")
    if len(stats) > max_rows:
        print("... rest omitted ...")
    print(f"Min retained samples after sigma trim: {min_retained:.2f}%")
    print(f"Average retained samples after sigma trim: {avg_retained:.2f}%")


def fit_reference_scale(reference: list[float], lookup: list[float]) -> float:
    """Fit a scale factor against the repeating reference template instead of the full noisy waveform."""
    if not reference:
        return 1.0
    ref_mags = [abs(v) for v in reference if abs(v) > 1e-9]
    if not ref_mags:
        return 1.0

    scale = statistics.median(ref_mags) / max(statistics.median(v for v in lookup if v > 0), 1e-6)
    for _ in range(10):
        ratios: list[float] = []
        for value in ref_mags:
            _, nearest = nearest_symbol_for_value(value / scale, lookup)
            if nearest > 0:
                ratios.append(value / nearest)
        if not ratios:
            break
        scale = statistics.median(ratios)
    return scale


def plot_svg_lines(path: Path, xs: list[float], ys: list[float], title: str, y_label: str, color: str = "#2563eb") -> None:
    """Render a basic SVG line chart with no external dependencies."""
    if not xs:
        raise ValueError("Need at least one sample to plot")

    width = 1000
    height = 360
    pad_left = 60
    pad_right = 20
    pad_top = 20
    pad_bottom = 40
    plot_width = width - pad_left - pad_right
    plot_height = height - pad_top - pad_bottom

    min_x = min(xs)
    max_x = max(xs)
    min_y = min(ys)
    max_y = max(ys)
    if math.isclose(min_x, max_x):
        min_x -= 1.0
        max_x += 1.0
    if math.isclose(min_y, max_y):
        min_y -= 1.0
        max_y += 1.0

    def px_x(x: float) -> float:
        return pad_left + (x - min_x) / (max_x - min_x) * plot_width

    def px_y(y: float) -> float:
        return height - pad_bottom - (y - min_y) / (max_y - min_y) * plot_height

    points = " ".join(f"{px_x(x):.2f},{px_y(y):.2f}" for x, y in zip(xs, ys, strict=True))
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">
  <rect width="100%" height="100%" fill="white"/>
  <text x="{width/2}" y="18" text-anchor="middle" font-size="18" font-family="sans-serif">{title}</text>
  <line x1="{pad_left}" y1="{height-pad_bottom}" x2="{width-pad_right}" y2="{height-pad_bottom}" stroke="black" stroke-width="1"/>
  <line x1="{pad_left}" y1="{pad_top}" x2="{pad_left}" y2="{height-pad_bottom}" stroke="black" stroke-width="1"/>
  <polyline fill="none" stroke="{color}" stroke-width="1.5" points="{points}"/>
  <text x="{width/2}" y="{height-10}" text-anchor="middle" font-size="12" font-family="sans-serif">Time (s)</text>
  <text x="15" y="{height/2}" text-anchor="middle" transform="rotate(-90 15 {height/2})" font-size="12" font-family="sans-serif">{y_label}</text>
</svg>
'''
    path.write_text(svg, encoding="utf-8")


def plot_capture_and_mapping(
    output_dir: Path,
    timestamps: list[float],
    amplitudes: list[float],
    mapped: list[float],
    residual: list[float],
) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    raw_plot = output_dir / "dil_waveform.svg"
    map_plot = output_dir / "dil_mapping.svg"
    plot_svg_lines(raw_plot, timestamps, amplitudes, "Captured waveform", "Amplitude")
    plot_svg_lines(map_plot, timestamps, mapped, "Nearest PAM mapping", "Amplitude", color="#dc2626")

    residual_path = output_dir / "dil_residual.svg"
    plot_svg_lines(residual_path, timestamps, residual, "Residual after mapping", "Error", color="#7c2d12")


def main() -> None:
    parser = argparse.ArgumentParser(description="Offline DIL PAM analysis")
    parser.add_argument("capture", nargs="?", default="sample-data.txt", type=Path, help="Capture file containing 'timestamp amplitude' pairs")
    parser.add_argument("--output-dir", type=Path, default=Path("analysis"), help="Directory to save plots and summary output")
    parser.add_argument(
        "--percent-threshold",
        type=float,
        default=8.0,
        help="Percent difference threshold for rejecting a sample as poorly mapped (default: 8%%)",
    )
    parser.add_argument(
        "--trim-fraction",
        type=float,
        default=0.25,
        help="Use only the first N fraction of the capture for reference acquisition (default: 0.25)",
    )
    parser.add_argument(
        "--period-min",
        type=int,
        default=32,
        help="Minimum candidate reference burst length in samples (default: 32)",
    )
    parser.add_argument(
        "--period-max",
        type=int,
        default=128,
        help="Maximum candidate reference burst length in samples (default: 128)",
    )
    args = parser.parse_args()

    timestamps, amplitudes = parse_capture(args.capture)
    trim_count = max(1, int(len(amplitudes) * args.trim_fraction))
    ref_samples = amplitudes[:trim_count]
    lookup = construct_amplitude_lookup_table()

    # Detect the repeating mid-amplitude reference pattern from the clean early capture window.
    ref_period = detect_reference_period(ref_samples, min_lag=args.period_min, max_lag=args.period_max)
    ref_template = build_reference_template(ref_samples, ref_period)
    cleaned_ref, ref_stats = clean_segment_positions(ref_samples, ref_period)
    ref_scale = fit_reference_scale(cleaned_ref, lookup)
    ref_mapped: list[float] = []
    ref_symbols: list[int] = []
    ref_residual: list[float] = []
    ref_pct: list[float] = []

    for sample in amplitudes:
        magnitude = abs(sample)
        regressed = magnitude / ref_scale
        symbol_index, nearest_amp = nearest_symbol_for_value(regressed, lookup)
        sign = 1.0 if sample >= 0 else -1.0
        mapped_value = sign * nearest_amp * ref_scale
        ref_mapped.append(mapped_value)
        ref_symbols.append(symbol_index)

        err = sample - mapped_value
        ref_residual.append(err)

        denom = max(abs(mapped_value), 1e-6)
        pct = abs(err) / denom * 100.0
        ref_pct.append(pct)

    bad_mask = [pct > args.percent_threshold for pct in ref_pct]
    bad_indices = [idx for idx, is_bad in enumerate(bad_mask) if is_bad]

    print(f"Capture file: {args.capture}")
    print(f"Samples: {len(amplitudes)}")
    if len(timestamps) > 1:
        diffs = [b - a for a, b in zip(timestamps[:-1], timestamps[1:])]
        if diffs:
            sample_rate = 1.0 / statistics.median(diffs)
            print(f"Sample rate: {sample_rate:.2f} Hz")
    print(f"Detected reference period: {ref_period} samples")
    print(f"Reference scale factor: {ref_scale:.6f}")
    print_reference_template("Extracted reference template (median-compounded across repeated segments):", ref_template)
    print_variance_summary(ref_stats)
    encoded_ref, _ = symbolise_reference(cleaned_ref, lookup, ref_scale)
    print("Signed 8-bit representation of the cleaned reference segment:")
    print(" ".join(encoded_ref))
    print(f"Mean absolute residual vs reference mapping: {statistics.fmean(abs(v) for v in ref_residual):.6f}")
    print(f"Median absolute residual vs reference mapping: {statistics.median(abs(v) for v in ref_residual):.6f}")
    print(f"Mean percent error vs reference mapping: {statistics.fmean(ref_pct):.2f}%")
    print(f"Cleanly mapped samples: {len(amplitudes) - len(bad_indices)} / {len(amplitudes)} ({100.0 * (len(amplitudes) - len(bad_indices)) / len(amplitudes):.2f}%)")
    print(f"Samples failing clean mapping: {len(bad_indices)} at > {args.percent_threshold:.2f}% relative error")

    if bad_indices:
        worst = sorted(range(len(ref_pct)), key=lambda idx: ref_pct[idx], reverse=True)[:10]
        print("Worst outliers relative to the reference sequence:")
        for idx in worst:
            print(
                f"  index={idx:5d} time={timestamps[idx]:.5f}s "
                f"sample={amplitudes[idx]: .6f} mapped={ref_mapped[idx]: .6f} "
                f"error={ref_residual[idx]: .6f} pct_err={ref_pct[idx]:.2f}% nearest_symbol={ref_symbols[idx]}"
            )
    else:
        print("No samples exceeded the relative mapping tolerance against the reference sequence.")

    plot_capture_and_mapping(args.output_dir, timestamps, amplitudes, ref_mapped, ref_residual)
    print(f"Plots written to: {args.output_dir.resolve()}")


if __name__ == "__main__":
    main()
