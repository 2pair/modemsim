/*
 *   It's a real life modem, Michael!
 */

import { TelephoneLineFilter, SpeakerFilter } from "./filters";
import {
  type TimeSec,
  type Bit,
  Tone,
  encodeFSK,
  encodeDPSK,
  encodeQAM1024,
  encodeQAMPoint,
} from "./encodings";
import { V90PAMEncoder } from "./v90";

type LoggerLike = {
  log(message: string, time?: TimeSec): void;
};

/** DTMF map for touch-tone dialing */
const dtmfMap: Record<string, readonly [Tone, Tone]> = {
  "0": [Tone(941), Tone(1336)],
  "1": [Tone(697), Tone(1209)],
  "2": [Tone(697), Tone(1336)],
  "3": [Tone(697), Tone(1477)],
  "4": [Tone(770), Tone(1209)],
  "5": [Tone(770), Tone(1336)],
  "6": [Tone(770), Tone(1477)],
  "7": [Tone(852), Tone(1209)],
  "8": [Tone(852), Tone(1336)],
  "9": [Tone(852), Tone(1477)],
  "*": [Tone(941), Tone(1209)],
  "#": [Tone(941), Tone(1477)],
};

/**
 * Converts degrees to radians.
 *
 * @param degrees - The angle in degrees
 * @returns The angle in radians
 */
function degToRad(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Creates a sine oscillator with custom tone parameters.
 *
 * @param ctx - The AudioContext to use
 * @param tone - The tone to generate
 * @returns The created oscillator
 */
function createOscillator(ctx: BaseAudioContext, tone: Tone): OscillatorNode {
  const osc = ctx.createOscillator();
  osc.frequency.value = tone.frequency;

  const real = new Float32Array([0, Math.sin(tone.phase)]);
  const imaginary = new Float32Array([0, Math.cos(tone.phase)]);
  osc.setPeriodicWave(
    ctx.createPeriodicWave(real, imaginary, { disableNormalization: true }),
  );
  return osc;
}

/** Converts a string into an array of bits (LSB first). */
function stringToBits(str: string): Bit[] {
  const encoder = new TextEncoder();
  const view = encoder.encode(str);
  const bits: Bit[] = [];

  for (const byte of view) {
    for (let b = 0; b < 8; b++) {
      bits.push(((byte >> b) & 1) as Bit);
    }
  }
  return bits;
}

/**
 * Implements the V.34 LFSR scrambler to generate a pseudo-random bit sequence.
 *
 * @param length The number of bits to generate
 * @returns An array of bits representing the scrambler output
 */
function v34LfsrScrambler(length: number): Bit[] {
  const bits: Bit[] = [];
  const bitmask = Math.pow(2, 23) - 1;
  // This is a bit of a joke
  let state = Math.random() * bitmask;
  for (let i = 0; i < length; i++) {
    // output bit is xor of 1, bit 18, and bit 23 of the current state
    const newBit = ((1 ^ (state >> 17) ^ (state >> 22)) & 1) as Bit;
    bits.push(newBit);
    state = ((state << 1) | newBit) & bitmask;
  }
  return bits;
}

/**
 * Plays n sine wave tones simultaneously (DTMF-style tones, etc).
 *
 * @param ctx - The AudioContext to use
 * @param outputNode - The audio node to connect to
 * @param tones - Tones to play simultaneously
 * @param startTime - Start time in seconds
 * @param duration - Duration in seconds
 * @param amplitude - Amplitude of combined signal (0.0 to 1.0)
 */
function playTones(
  ctx: BaseAudioContext,
  outputNode: AudioNode,
  tones: readonly Tone[],
  startTime: TimeSec,
  duration: TimeSec,
  amplitude: number = 0.3,
): void {
  const gain = ctx.createGain();

  // Maintain perceptual loudness by normalizing gain based on number of tones.
  const normalizedAmplitude = amplitude / Math.sqrt(tones.length);
  gain.gain.setValueAtTime(normalizedAmplitude, startTime);

  tones.forEach((tone) => {
    const osc = createOscillator(ctx, tone);
    osc.start(startTime);
    osc.stop(startTime + duration);
    osc.connect(gain);
  });

  gain.connect(outputNode);
}

/**
 * Plays the 2100Hz ANSam tone with phase flips every ~450ms to signal the modem to switch to data mode.
 *
 * @param ctx - The AudioContext to use
 * @param outputNode - The audio node to connect to
 * @param startTime - Start time in seconds
 * @param duration - Duration in seconds
 * @returns The end time of the played tone
 */
function playAnsam(
  ctx: BaseAudioContext,
  outputNode: AudioNode,
  startTime: TimeSec,
  duration: TimeSec = 2.975,
): TimeSec {
  const carrierOsc = createOscillator(ctx, { frequency: 2100, phase: 0 });
  const carrierGain = ctx.createGain();
  carrierGain.gain.value = 0.45;

  const amOsc = createOscillator(ctx, { frequency: 15, phase: 0 });
  const amModGain = ctx.createGain();
  amModGain.gain.value = 0.2 * carrierGain.gain.value;

  amOsc.connect(amModGain);
  amModGain.connect(carrierGain);
  carrierOsc.connect(carrierGain);
  const phaseInvert = ctx.createGain();
  let polarity = 1;
  const ansamShiftRate = 0.425;
  for (let offset = 0; offset < duration; offset += ansamShiftRate) {
    phaseInvert.gain.setValueAtTime(polarity, startTime + offset);
    polarity *= -1;
  }
  carrierGain.connect(phaseInvert).connect(outputNode);
  carrierOsc.start(startTime);
  amOsc.start(startTime);
  carrierOsc.stop(startTime + duration);
  amOsc.stop(startTime + duration);

  return startTime + duration;
}

/**
 * Builds the complete modem dialup handshake.
 *
 * @param ctx - The AudioContext to use for tone generation
 * @param outputNode - The audio node to connect the modem output to
 * @param logger - Logger for connection progress updates
 * @returns The total duration of the dialup sequence in seconds
 */
function buildModemHandhsake(
  ctx: BaseAudioContext,
  outputNode: GainNode,
  logger: LoggerLike,
): TimeSec {
  let t = ctx.currentTime + 0.1;

  // Dial tone
  playTones(ctx, outputNode, [Tone(350), Tone(440)], t, 1.73);
  t += 1.5;
  // Dialing
  logger.log("Dialing...", t);
  "18005551234".split("").forEach((d) => {
    const tones = dtmfMap[d];
    if (!tones) return;

    playTones(ctx, outputNode, tones, t, 0.12);
    t += 0.19;
  });
  t += 0.5;
  //Ringing
  playTones(ctx, outputNode, [Tone(440), Tone(480)], t, 1.5);
  t += 2.0;

  // Request V.8 bis negotiation
  logger.log("Initiating V.8 bis transaction...", t);
  // (V8bISeg) Caller initializes request
  playTones(ctx, outputNode, [Tone(1375), Tone(2002)], t, 0.4, 0.2);
  t += 0.395;
  // (CReSeg) Caller sends capabilities request
  playTones(ctx, outputNode, [Tone(400)], t, 0.1, 0.4);
  t += 0.25; // signal len + propagation delay
  // (V8bRSeg) Answerer responds to capabilities request
  playTones(ctx, outputNode, [Tone(1529), Tone(2225)], t, 0.4, 0.4);
  t += 0.395;
  // (CRdSeg) Answerer lists capabilities
  playTones(ctx, outputNode, [Tone(1900)], t, 0.1, 0.12);
  t += 0.15; // signal len + propagation delay
  // (ESrSeg) Caller sends escape signal
  playTones(ctx, outputNode, [Tone(1650)], t, 0.1, 0.03);
  t += 0.175; // signal len + propagation delay

  logger.log("Capabilities advertisement...", t);
  // (CL) Capabilities list
  t = encodeFSK(
    ctx,
    outputNode,
    stringToBits("HEY I WANNA GET ONLINE"),
    1180,
    980,
    t,
    1,
  );
  t += 0.15;
  // (MS) Mode selection
  logger.log("Selecting V.90 mode", t);
  t = encodeFSK(
    ctx,
    outputNode,
    stringToBits("YEA SURE LETS GET ONLINE"),
    1850,
    1650,
    t,
    1,
  );
  // (ACK) ends V.8 bis transaction
  t = encodeFSK(ctx, outputNode, stringToBits("LETS GO"), 1180, 980, t, 1);
  t += 0.88; // Guard time before echo cancellation starts

  // ANSam
  logger.log("DETECTING ANSam...", t);
  t = playAnsam(ctx, outputNode, t, 3.14159);

  logger.log("V.8 MENU NEGOTIATION...", t);
  // (CM) Client sends menu
  // 9 bytes == 72 bits, @300 baud == 0.24s signal length + preamble ~0.25 s
  // Ansam should stop after min 2  CM + 100ms
  const tCmStart = t - 0.6;
  const tCmEnd = encodeFSK(
    ctx,
    outputNode,
    stringToBits("COMPUTER!"),
    1180,
    980,
    tCmStart,
    6,
    0.025,
  );
  // (JM) Server responds with joint menu 0.075s after Ansam ends
  const tJmStart = t + 0.075;
  const tJmEnd = encodeFSK(
    ctx,
    outputNode,
    stringToBits("UGH DATA!"),
    1850,
    1650,
    tJmStart,
    3,
    0.025,
  );
  const tAckStart = tJmEnd - 0.25;
  const tAckEnd = encodeFSK(
    ctx,
    outputNode,
    stringToBits("SRV_ACK"),
    1190,
    980,
    tAckStart,
    2,
    0.025,
  );
  // add quiet time before next stage
  t = Math.max(tCmEnd, tJmEnd, tAckEnd) + 0.75;

  logger.log("BEGIN LINE PROBE AND RANGING...", t);
  const phaseStart = t;
  const rangingTime = 0.35;
  const rangingEnd = phaseStart + rangingTime;

  const callerTone = [Tone(1200)];
  const guardTone = [Tone(1800)];
  const answererTone = [Tone(2400)];

  playTones(ctx, outputNode, guardTone, phaseStart, rangingTime);
  const callProbeEnd = encodeDPSK(
    ctx,
    outputNode,
    stringToBits("PROBING!"),
    1200,
    phaseStart,
  );
  playTones(
    ctx,
    outputNode,
    callerTone,
    callProbeEnd,
    rangingEnd - callProbeEnd,
  );
  const answerProbeEnd = encodeDPSK(
    ctx,
    outputNode,
    stringToBits("PROBED!!"),
    2400,
    phaseStart + 0.05,
  );
  playTones(
    ctx,
    outputNode,
    answererTone,
    answerProbeEnd,
    rangingEnd - answerProbeEnd,
  );
  t = rangingEnd;

  // Spec for v.34 line probe
  const broadProbeTones: Tone[] = [
    Tone(150, 0),
    Tone(300, degToRad(180)),
    Tone(450, 0),
    Tone(600, 0),
    Tone(750, 0),
    Tone(1050, 0),
    Tone(1350, 0),
    Tone(1500, 0),
    Tone(1650, degToRad(180)),
    Tone(1950, 0),
    Tone(2100, 0),
    Tone(2250, degToRad(180)),
    Tone(2550, 0),
    Tone(2700, degToRad(180)),
    Tone(2850, 0),
    Tone(3000, degToRad(180)),
    Tone(3150, degToRad(180)),
    Tone(3300, degToRad(180)),
    Tone(3450, degToRad(180)),
    Tone(3600, degToRad(180)),
    Tone(3750, 0),
  ];
  // flip phases
  callerTone[0]!.phase = degToRad(180);
  guardTone[0]!.phase = degToRad(180);
  answererTone[0]!.phase = degToRad(180);

  // L1 probe
  playTones(ctx, outputNode, broadProbeTones, t, 0.35, 0.75);
  t += 0.3;
  playTones(ctx, outputNode, callerTone, t, 0.1, 0.3);
  playTones(ctx, outputNode, guardTone, t, 0.15);
  playTones(ctx, outputNode, answererTone, t, 0.15);
  t += 0.13;
  // L2 probe
  playTones(ctx, outputNode, broadProbeTones, t, 0.35, 0.65);
  t += 0.25;
  playTones(ctx, outputNode, guardTone, t, 0.45);
  playTones(ctx, outputNode, answererTone, t, 0.3);
  t += 0.1;

  t = encodeDPSK(ctx, outputNode, stringToBits("WOW NICE PROBES"), 1200, t);
  t = encodeDPSK(ctx, outputNode, stringToBits("GOOD PROBES"), 2400, t);
  t += 0.05;

  // --- SEQUENTIAL QAM TRAINING ---
  logger.log("V.90 TRAINING: CLIENT...", t);
  let duration = 0.16;
  let symbolRate = 2400;
  t = encodeQAM1024(
    ctx,
    outputNode,
    v34LfsrScrambler(symbolRate * duration * 10), // 10 bits per symbol for QAM1024
    1600,
    t,
    5,
    1,
    3,
    600,
  );
  t += 0.1;
  logger.log("V.90 TRAINING: SERVER...", t);
  duration = 0.16;
  t = encodeQAM1024(
    ctx,
    outputNode,
    v34LfsrScrambler(symbolRate * duration * 10),
    1800,
    t,
    5,
    1,
    3,
    2400,
  );
  t += 0.1;
  t = encodeQAM1024(
    ctx,
    outputNode,
    v34LfsrScrambler(symbolRate * duration * 10),
    1800,
    t,
    5,
    1,
    3,
    3000,
  );
  t += 0.1;
  logger.log("TRAINING COMPLETE", t);
  const jaBits = stringToBits("JA!!!");
  t = encodeQAM1024(ctx, outputNode, jaBits, 1180, t);
  logger.log("JA SENT", t);

  // --- PAM repeating pattern for safe power mix ---
  const pamBaud = 8000;
  const pamEncoder = new V90PAMEncoder(ctx, outputNode, pamBaud, 255);
  const dilStart = t;
  logger.log("SENDING DIL SEQUENCE...", dilStart);
  const dilEnd = pamEncoder.encodeDILSequence(dilStart, 1);

  const overlapPct = 0.25; // start this much before PAM end
  const sStart = dilStart + (dilEnd - dilStart) * (1 - overlapPct);
  const sSymbolRate = 2400;
  const sSymbols = 128;
  const sbarSymbols = 16;
  const sCarrierFreq = 2100;

  const sSequence: Bit[] = [];
  // S uses two QAM points alternating between first and second quadrants
  const sPointA = { I: 1, Q: 1 };
  const sPointB = { I: -1, Q: 1 };
  for (let i = 0; i < sSymbols; i++) {
    const point = i % 2 === 0 ? sPointA : sPointB;
    sSequence.push(...encodeQAMPoint(point.I, point.Q));
  }

  // Sbar is the same alternating pattern rotated 180 degrees
  const sbarPointA = { I: -1, Q: -1 };
  const sbarPointB = { I: 1, Q: -1 };
  for (let i = 0; i < sbarSymbols; i++) {
    const point = i % 2 === 0 ? sbarPointA : sbarPointB;
    sSequence.push(...encodeQAMPoint(point.I, point.Q));
  }

  logger.log("SENDING S SEQUENCE...", sStart);
  const sEnd = encodeQAM1024(
    ctx,
    outputNode,
    sSequence,
    sCarrierFreq,
    sStart,
    1,
    0,
    0,
    sSymbolRate,
    0.016,
  );

  logger.log("DIL SEQUENCE COMPLETE", dilEnd);
  t = Math.max(dilEnd, sEnd) + 0.01;
  const pamDataDurationSeconds = 3;
  const pamDataBits = v34LfsrScrambler(pamBaud * pamDataDurationSeconds * 7);
  logger.log("BEGINNING PAM DATASTREAM...", t);
  const pamDataEnd = pamEncoder.encodePAM(pamDataBits, t);

  t = pamDataEnd + 0.1;
  return t;
}

export type DialupPipeline = {
  input: GainNode;
  output: GainNode;
  completion: Promise<void>;
};

const DEFAULT_MASTER_GAIN = 0.3;
const OFFLINE_RENDER_DURATION_SECONDS = 60;

/**
 * Creates the speaker output graph with speaker emulation and master gain.
 *
 * @param ctx - The audio context used to create the audio nodes
 * @param destination - The destination node for the speaker output
 * @param gainValue - Master output gain
 * @returns The input, output, and master gain nodes for the stage
 */
function createSpeakerOutputStage(
  ctx: BaseAudioContext,
  destination: AudioNode = ctx.destination,
  gainValue: number = DEFAULT_MASTER_GAIN,
): {
  input: GainNode;
  output: GainNode;
  masterGain: GainNode;
} {
  const inputNode = ctx.createGain();
  const speakerFilter = new SpeakerFilter(ctx);
  const masterGain = ctx.createGain();
  masterGain.gain.value = gainValue;

  inputNode.connect(speakerFilter.input);
  speakerFilter.output.connect(masterGain);
  masterGain.connect(destination);

  return { input: inputNode, output: masterGain, masterGain };
}

/**
 * Creates the telephone-line audio graph for offline rendering.
 *
 * @param ctx - The offline audio context used to create the audio nodes
 * @returns The input and output nodes of the phone pipeline
 */
function createPhoneAudioPipeline(ctx: OfflineAudioContext): {
  input: GainNode;
  output: GainNode;
} {
  const inputNode = ctx.createGain();
  const outputNode = ctx.createGain();
  const phoneFilter = new TelephoneLineFilter(ctx);

  inputNode.connect(phoneFilter.input);
  phoneFilter.output.connect(outputNode);
  outputNode.connect(ctx.destination);

  return { input: inputNode, output: outputNode };
}

/**
 * Copies an audio buffer up to the requested duration.
 *
 * @param ctx - The audio context used to create the trimmed buffer
 * @param buffer - The source audio buffer
 * @param duration - Maximum duration to retain, in seconds
 * @returns A copy of the source buffer trimmed to the requested duration
 */
function trimAudioBuffer(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  duration: TimeSec,
): AudioBuffer {
  const length = Math.min(
    buffer.length,
    Math.floor(duration * buffer.sampleRate),
  );
  const trimmedBuffer = ctx.createBuffer(
    buffer.numberOfChannels,
    length,
    buffer.sampleRate,
  );

  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    trimmedBuffer.copyToChannel(
      buffer.getChannelData(channel).subarray(0, length),
      channel,
    );
  }

  return trimmedBuffer;
}

/**
 * Initiates a complete V.90 modem handshake sequence.
 * Re-enables the connect button when complete.
 *
 * @param ctx - The AudioContext to use for tone generation
 * @param logger - Optional logger for connection progress
 */
export function initiateDialup(
  ctx: AudioContext,
  logger: LoggerLike = { log: () => {} },
): DialupPipeline {
  const log = (msg: string, time?: TimeSec) => logger.log(msg, time);
  log("CONNECTION START", ctx.currentTime);

  const phoneSampleRate = 8000;
  const phoneCtx = new OfflineAudioContext(
    1,
    phoneSampleRate * OFFLINE_RENDER_DURATION_SECONDS,
    phoneSampleRate,
  );
  const phonePipeline = createPhoneAudioPipeline(phoneCtx);

  const completion = (async () => {
    const completionTime = buildModemHandhsake(
      phoneCtx,
      phonePipeline.input,
      logger,
    );

    const renderedBuffer = await phoneCtx.startRendering();
    const playbackBuffer = trimAudioBuffer(ctx, renderedBuffer, completionTime);

    const playbackSource = ctx.createBufferSource();
    playbackSource.buffer = playbackBuffer;

    const speakerStage = createSpeakerOutputStage(
      ctx,
      ctx.destination,
      DEFAULT_MASTER_GAIN,
    );
    playbackSource.connect(speakerStage.input);

    const playbackEnded = new Promise<void>((resolve) => {
      playbackSource.onended = () => resolve();
    });
    playbackSource.start(ctx.currentTime);
    await playbackEnded;

    log("<b>CONNECT V.90</b>", completionTime);
  })();

  return {
    input: phonePipeline.input,
    output: phonePipeline.output,
    completion,
  };
}

/**
 * Render the modem dialup pipeline to an AudioBuffer using an OfflineAudioContext.
 * Returns a mono AudioBuffer trimmed to the actual rendered length.
 */
export async function renderDialupBuffer(
  sampleRate: number = 8000,
): Promise<AudioBuffer> {
  const phoneCtx = new OfflineAudioContext(
    1,
    sampleRate * OFFLINE_RENDER_DURATION_SECONDS,
    sampleRate,
  );
  const phonePipeline = createPhoneAudioPipeline(phoneCtx);

  const completionTime = buildModemHandhsake(phoneCtx, phonePipeline.input, {
    log: () => {},
  });

  const rendered = await phoneCtx.startRendering();

  const finalCtx = new OfflineAudioContext(
    1,
    rendered.length,
    rendered.sampleRate,
  );
  const source = finalCtx.createBufferSource();
  source.buffer = rendered;

  const speakerStage = createSpeakerOutputStage(
    finalCtx,
    finalCtx.destination,
    DEFAULT_MASTER_GAIN,
  );
  source.connect(speakerStage.input);
  source.start(0);

  const finalRendered = await finalCtx.startRendering();

  return trimAudioBuffer(finalCtx, finalRendered, completionTime);
}
