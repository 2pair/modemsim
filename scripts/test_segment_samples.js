// Quick test script to print segment sample sizes across symbols.
// Usage: node scripts/test_segment_samples.js [k]

const MAX_LINEAR_AMPLITUDE = 8031;
const NUM_PAM_SYMBOLS = 256;
const SEGMENT_SAMPLES = 72;
const STEP = 6;
const DECADES_PER_STEP = 1; // match V90PAMEncoder
const EXTRA_STEP_POWER_2 = 25000; // mid clamp threshold (raw units)
const EXTRA_STEP_POWER = 50000; // final clamp threshold (raw units)
const STEP_THRESHOLDS = [50000, 39062, 15625, 6250, 2500, 1000, 0];

const kArg = parseFloat(process.argv[2]);
const K = Number.isFinite(kArg) ? kArg : 6;
const repeatArg = parseInt(process.argv[3] || "0", 10);
const REPEAT_INDEX = Number.isFinite(repeatArg) ? repeatArg : 0;

function constructAmplitude(symbol) {
  const segment = (symbol >> 4) & 0x0f;
  const step = symbol & 0x0f;
  const linear14 = ((2 * step + 33) << segment) - 33;
  return linear14 / MAX_LINEAR_AMPLITUDE;
}

function getPower(symbol) {
  const a = constructAmplitude(symbol);
  return a * a;
}

function getSegmentSamples(symbol, k, repeatIndex = 0) {
  const rawPower = getPower(symbol);
  const maxSamples = SEGMENT_SAMPLES;
  const minSamples = Math.round(SEGMENT_SAMPLES / 2);
  const maxPower = (() => {
    let m = 0;
    for (let s = 0; s < NUM_PAM_SYMBOLS; s++) m = Math.max(m, getPower(s));
    return m || 1;
  })();

  // Use raw power decades: one STEP per decade of rawPower (1, 10, 100...)
  // Threshold-driven mapping matching encoder: first threshold <= rawPower
  let steps = 0;
  const maxSteps = Math.floor((maxSamples - minSamples) / STEP);
  for (let i = 0; i < STEP_THRESHOLDS.length; i++) {
    if (rawPower >= STEP_THRESHOLDS[i]) {
      steps = Math.max(0, maxSteps - i);
      break;
    }
  }
  if (steps < 0) steps = 0;
  if (steps > maxSteps) steps = maxSteps;
  // Apply per-repeat scaling (same defaults as encoder)
  const scale = Math.pow(2.0, Math.max(0, repeatIndex));
  const thresholdsScaled = STEP_THRESHOLDS.map((t) => t * scale);
  // recompute steps from scaled thresholds
  let stepsFromThresh = 0;
  for (let i = 0; i < thresholdsScaled.length; i++) {
    if (rawPower >= thresholdsScaled[i]) {
      stepsFromThresh = Math.max(0, maxSteps - i);
      break;
    }
  }
  const extra = Math.floor(1 * Math.max(0, repeatIndex));
  if (stepsFromThresh > 0) steps = Math.min(maxSteps, stepsFromThresh + extra);
  else steps = 0;
  let samples = maxSamples - steps * STEP;
  // Keep explicit extra clamps for final two thresholds
  if (rawPower >= EXTRA_STEP_POWER) samples = minSamples;
  else if (rawPower >= EXTRA_STEP_POWER_2) samples = Math.round((minSamples + STEP) / STEP) * STEP; // 42 quantized
  samples = Math.round(samples / STEP) * STEP;
  samples = Math.max(minSamples, Math.min(maxSamples, samples));
  return samples;
}

console.log(`k=${K}  (STEP=${STEP})`);
console.log("symbol, power, samples");
for (let s = 0; s < NUM_PAM_SYMBOLS; s++) {
  const p = getPower(s);
  const samples = getSegmentSamples(s, K, REPEAT_INDEX);
  console.log(`${s}, ${p.toFixed(6)}, ${samples}`);
}
