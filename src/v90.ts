import { type Bit, type TimeSec, type BaudRate } from "./encodings";

type Sign = 1 | -1;
type Symbol = {
  readonly symbol: number;
  readonly sign: Sign;
};

const rockwellRefFrame: Array<Symbol> = [
  { symbol: 128, sign: -1 },
  { symbol: 129, sign: -1 },
  { symbol: 116, sign: -1 },
  { symbol: 132, sign: 1 },
  { symbol: 135, sign: 1 },
  { symbol: 144, sign: -1 },
  { symbol: 146, sign: 1 },
  { symbol: 135, sign: 1 },
  { symbol: 136, sign: -1 },
  { symbol: 150, sign: -1 },
  { symbol: 122, sign: 1 },
  { symbol: 127, sign: 1 },
  { symbol: 136, sign: 1 },
  { symbol: 135, sign: -1 },
  { symbol: 112, sign: 1 },
  { symbol: 129, sign: 1 },
  { symbol: 132, sign: -1 },
  { symbol: 60, sign: -1 },
  { symbol: 86, sign: -1 },
  { symbol: 121, sign: 1 },
  { symbol: 136, sign: 1 },
  { symbol: 130, sign: -1 },
  { symbol: 94, sign: -1 },
  { symbol: 132, sign: 1 },
  { symbol: 128, sign: -1 },
  { symbol: 102, sign: 1 },
  { symbol: 79, sign: 1 },
  { symbol: 113, sign: 1 },
  { symbol: 138, sign: 1 },
  { symbol: 121, sign: -1 },
  { symbol: 134, sign: -1 },
  { symbol: 138, sign: 1 },
  { symbol: 126, sign: -1 },
  { symbol: 115, sign: -1 },
  { symbol: 122, sign: 1 },
  { symbol: 55, sign: 1 },
  { symbol: 143, sign: 1 },
  { symbol: 121, sign: -1 },
  { symbol: 134, sign: -1 },
  { symbol: 142, sign: 1 },
  { symbol: 115, sign: -1 },
  { symbol: 128, sign: -1 },
  { symbol: 115, sign: 1 },
  { symbol: 55, sign: -1 },
  { symbol: 132, sign: 1 },
  { symbol: 110, sign: -1 },
  { symbol: 121, sign: -1 },
  { symbol: 140, sign: 1 },
  { symbol: 126, sign: -1 },
  { symbol: 145, sign: -1 },
  { symbol: 115, sign: 1 },
  { symbol: 114, sign: -1 },
  { symbol: 127, sign: 1 },
  { symbol: 111, sign: 1 },
  { symbol: 128, sign: -1 },
  { symbol: 135, sign: 1 },
  { symbol: 119, sign: -1 },
  { symbol: 141, sign: -1 },
  { symbol: 113, sign: 1 },
  { symbol: 103, sign: -1 },
  { symbol: 131, sign: 1 },
  { symbol: 111, sign: -1 },
  { symbol: 137, sign: -1 },
  { symbol: 134, sign: 1 },
  { symbol: 107, sign: -1 },
  { symbol: 128, sign: -1 },
  { symbol: 108, sign: -1 },
  { symbol: 115, sign: 1 },
  { symbol: 136, sign: 1 },
  { symbol: 107, sign: -1 },
  { symbol: 147, sign: -1 },
  { symbol: 149, sign: 1 },
];

export class V90PAMEncoder {
  private static readonly MAX_LINEAR_AMPLITUDE = 8031; // Maximum linear amplitude for 14-bit mu law expansion
  private static readonly NUM_PAM_SYMBOLS = 256; // Number of unique 8-bit PAM symbols (half thrown away in practice)

  private static readonly symbolAmplitudeLut: Readonly<Float32Array> =
    V90PAMEncoder.constructAmplitudeLookupTable();
  private static readonly symbolPowerLut: Readonly<Float32Array> =
    V90PAMEncoder.constructPowerLookupTable();

  /**
   * Initializes a new instance of the V90PAMEncoder class.
   * @param ctx - The AudioContext to use for oscillator creation
   * @param outputNode - The audio node to connect the carrier branch to
   * @param baudRate - Symbol rate in Baud (symbols per second)
   * @param mu - μ-law compression constant used to expand 7-bit symbols into voltage amplitudes
   * @param flagOctet - Bit pattern to use for flag octets
   */
  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly outputNode: AudioNode,
    private readonly baudRate: BaudRate = 8000,
    private readonly mu: number = 255,
    private readonly flagOctet: Bit[] = [0, 1, 1, 1, 1, 1, 1, 0],
  ) {}

  /**
   * Pre-calculates ITU-T G.711 mu law 14-bit linear amplitude
   * levels, normalized to the range [0, 1].
   * @returns An array of normalized amplitude magnitudes for 7-bit symbols.
   */
  private static constructAmplitudeLookupTable(): Float32Array {
    const amplitudeTable = new Float32Array(V90PAMEncoder.NUM_PAM_SYMBOLS);

    for (let symbol = 0; symbol < V90PAMEncoder.NUM_PAM_SYMBOLS; symbol++) {
      const segment = (symbol >> 4) & 0x0f; // bits 4-6
      const step = symbol & 0x0f; // bits 0-3
      const linear14 = ((2 * step + 33) << segment) - 33;
      amplitudeTable[symbol] = linear14 / V90PAMEncoder.MAX_LINEAR_AMPLITUDE;
    }
    console.log(amplitudeTable);
    return amplitudeTable;
  }

  /**
   * Pre-calculates ITU-T G.711 mu law 14-bit linear power
   * levels, normalized to the range [0, 1].
   * @returns An array of normalized power magnitudes for 7-bit symbols.
   */
  private static constructPowerLookupTable(): Float32Array {
    const powerTable = new Float32Array(V90PAMEncoder.NUM_PAM_SYMBOLS);

    for (let symbol = 0; symbol < V90PAMEncoder.NUM_PAM_SYMBOLS; symbol++) {
      const amplitudeNorm = V90PAMEncoder.symbolAmplitudeLut[symbol]!;
      powerTable[symbol] = amplitudeNorm * amplitudeNorm;
    }
    return powerTable;
  }

  /**
   * Returns the normalized linear amplitude for a 7-bit symbol.
   * @param symbol - The 7-bit symbol (0-127)
   * @returns The normalized linear amplitude (0.0 to 1.0)
   */
  private getSymbolAmplitude(symbol: number): number {
    const amplitude = V90PAMEncoder.symbolAmplitudeLut[symbol];

    if (amplitude === undefined) {
      throw new RangeError(
        `Invalid symbol index: ${symbol}. Must be between 0 and ${V90PAMEncoder.NUM_PAM_SYMBOLS - 1}.`,
      );
    }
    return amplitude;
  }

  /**
   * Returns the normalized linear power magnitude for a 7-bit symbol.
   * @param symbol - The 7-bit symbol (0-127)
   * @returns The normalized power magnitude (0.0 to 1.0)
   */
  private getSymbolPower(symbol: number): number {
    const power = V90PAMEncoder.symbolPowerLut[symbol];

    if (power === undefined) {
      throw new RangeError(
        `Invalid symbol index: ${symbol}. Must be between 0 and ${V90PAMEncoder.NUM_PAM_SYMBOLS - 1}.`,
      );
    }
    return power;
  }

  /**
   * Converts a stream of bits into 7-bit PAM symbols.
   * Each group of 7 bits is treated as a single symbol, with the least significant bit first.
   * @param bits - The input array of bits (0s and 1s)
   * @returns An array of 7-bit symbols, each represented as a number from 0 to 127
   */
  private bitStreamToPAMSymbols(bits: Bit[]): number[] {
    const symbols: number[] = [];
    for (let i = 0; i < bits.length; i += 7) {
      let symbol = 0;
      for (let bitIndex = 0; bitIndex < 7; bitIndex++) {
        symbol |= (bits[i + bitIndex] ?? 0) << bitIndex;
      }
      symbols.push(symbol);
    }
    return symbols;
  }

  /**
   * Encodes data bits using 7-bit PAM with μ-law expansion.
   * This is intended for the 56 kb/s downstream segment of the model communication.
   *
   * @param dataBits - Array of bits to encode (LSB first)
   * @param startTime - Start time in seconds
   * @param repeats - Number of times to repeat the entire structured frame
   * @param preamble - Length of time in seconds to reserve before symbol transmission
   * @param preFlags - Number of flag octets to prepend to data
   * @param postFlags - Number of flag octets to append to data
   * @returns The stop time of the transmission
   */
  encodePAM(
    dataBits: Bit[],
    startTime: TimeSec,
    repeats: number = 1,
    preamble: TimeSec = 0,
    preFlags: number = 3,
    postFlags: number = 2,
  ): TimeSec {
    if (dataBits.length === 0 && preFlags === 0 && postFlags === 0) {
      return startTime + preamble;
    }

    const bitStream: Bit[] = [];
    for (let r = 0; r < repeats; r++) {
      for (let i = 0; i < preFlags; i++) {
        bitStream.push(...this.flagOctet);
      }
      bitStream.push(...dataBits);
      for (let i = 0; i < postFlags; i++) {
        bitStream.push(...this.flagOctet);
      }
    }

    if (bitStream.length === 0) {
      return startTime + preamble;
    }

    const symbols = this.bitStreamToPAMSymbols(bitStream);
    const amplitudes = symbols.map((symbol) => this.getSymbolAmplitude(symbol));
    const symbolDuration = 1 / this.baudRate;
    const symbolStartTime = startTime + preamble;
    const stopTime = symbolStartTime + amplitudes.length * symbolDuration;

    const carrier = this.ctx.createOscillator();
    carrier.type = "sine";
    carrier.frequency.value = 1800;

    const amplitudeGain = this.ctx.createGain();
    amplitudeGain.gain.setValueAtTime(0, startTime);
    amplitudeGain.gain.setValueAtTime(0, symbolStartTime);

    let currentTime = symbolStartTime;
    for (const amplitude of amplitudes) {
      amplitudeGain.gain.setValueAtTime(amplitude, currentTime);
      currentTime += symbolDuration;
    }

    carrier.connect(amplitudeGain);
    amplitudeGain.connect(this.outputNode);
    carrier.start(startTime);
    carrier.stop(stopTime);

    return stopTime;
  }

  /**
   * Creates a digital impairment learning sequence for line testing.
   * The DIL sequence consists of all symbols being sent in a specific pattern,
   * repeated multiple times, with optional preamble and flag octets.
   * The pattern is designed to keep the average power of the signal below a threshold.
   * The pattern is not defined in the spec and is arbitrary to the implementation but we
   * are going for the US Robotics style.
   *
   * @param startTime - Start time in seconds
   * @param repeats - Number of times to repeat the DIL sequence
   * @returns The stop time of the transmission
   */
  encodeDILSequence(startTime: TimeSec, repeats: number): TimeSec {
    //const dilAmplitudes: number[] = this.USRoboticsDILSequence(repeats);
    const dilAmplitudes: number[] = this.rockwellDILSequence(repeats);

    // Scale the DIL amplitudes so the peak won't clip when rendered.
    // Compute peak absolute amplitude and scale to a target peak (0.9).
    const peak = Math.max(...dilAmplitudes.map(Math.abs));
    console.log("peak value is ", peak);
    const TARGET_PEAK = 1.0;
    const gainScale = TARGET_PEAK / peak;

    const samplesPerSymbol = this.ctx.sampleRate / this.baudRate;
    console.assert(samplesPerSymbol === 1);
    const audioBuffer = this.ctx.createBuffer(
      1,
      Math.floor(dilAmplitudes.length * samplesPerSymbol),
      this.ctx.sampleRate,
    );

    const channelData = audioBuffer.getChannelData(0);
    let currentSampleIndex = 0;
    for (
      let symbolIndex = 0;
      symbolIndex < dilAmplitudes.length;
      symbolIndex++
    ) {
      const amplitude = dilAmplitudes[symbolIndex]! * gainScale;
      const targetSampleIndex = Math.round(samplesPerSymbol * symbolIndex);
      const samplesForSymbol = Math.max(
        1,
        targetSampleIndex - currentSampleIndex,
      );
      const endIndex = Math.min(
        currentSampleIndex + samplesForSymbol,
        channelData.length,
      );
      channelData.fill(amplitude, currentSampleIndex, endIndex);
      currentSampleIndex = endIndex;
    }

    const bufferSource = this.ctx.createBufferSource();
    bufferSource.buffer = audioBuffer;
    bufferSource.connect(this.outputNode);

    const stopTime = startTime + audioBuffer.duration;
    bufferSource.start(startTime);
    bufferSource.stop(stopTime);

    return stopTime;
  }

  public _rockwellDILSequence(repeats: number): number[] {
    const dilAmplitudes: number[] = [];

    // Reference Ucodes commonly used in Rockwell-style DIL sequences.
    const lowRefUcode = 62;
    const highRefUcode = 98;

    // Independent Training Pattern (TP) and Sign Pattern (SP).
    // Use explicit arrays for clarity and simple modulo indexing.
    // TP selects which reference (high or low) to interleave; SP selects sign polarity.
    const tpPattern: number[] = [
      1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0,
    ];
    const spPattern: number[] = [
      1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0,
    ];

    let tpIndex = 0;
    let spIndex = 0;

    // Build list of symbol indices sorted by increasing absolute amplitude (quiet -> loud)
    const symbolIndices = Array.from(
      { length: V90PAMEncoder.NUM_PAM_SYMBOLS },
      (_, i) => i,
    );
    symbolIndices.sort((a, b) => {
      return (
        Math.abs(this.getSymbolAmplitude(a)) -
        Math.abs(this.getSymbolAmplitude(b))
      );
    });

    // Start with the quietest symbol (often near zero) to smoothly ramp amplitudes.
    for (let r = 0; r < repeats; r++) {
      for (let i = 0; i < symbolIndices.length; i++) {
        const symbol = symbolIndices[i]!;

        // TP decides whether to use high or low reference for this segment
        const tpBit = tpPattern[tpIndex % tpPattern.length] === 1;
        const refUcode = tpBit ? highRefUcode : lowRefUcode;
        const refAmp = this.getSymbolAmplitude(refUcode);

        // SP decides base sign for the segment; we also alternate sign between steps
        const spBit = spPattern[spIndex % spPattern.length] === 1;
        let baseSign = spBit ? 1 : -1;

        // Sequence: reference (baseSign), target (baseSign), reference (inverted)
        // This interleaving plus independent TP/SP rolling prevents DC buildup.
        dilAmplitudes.push(refAmp * baseSign);

        // target symbol step
        dilAmplitudes.push(this.getSymbolAmplitude(symbol) * baseSign);

        // invert sign for trailing reference to quickly alternate polarity per voltage step
        baseSign = -baseSign;
        dilAmplitudes.push(refAmp * baseSign);

        tpIndex++;
        spIndex++;
      }
    }
    return dilAmplitudes;
  }

  // public USRoboticsDILSequence(repeats: number): number[] {
  //   let dilAmplitudes: number[] = [];

  //   // Reference Ucodes commonly used in Rockwell-style DIL sequences.
  //   const lowRefUcode = 62;
  //   const highRefUcode = 98;

  //   const tpMask = 0b1100;
  //   const spMask = 0b1010;

  //   const referenceSymbol = 36; //V90PAMEncoder.NUM_PAM_SYMBOLS / 2; // Midpoint symbol for reference
  //   const referenceSymbolAmplitude = this.getSymbolAmplitude(referenceSymbol);
  //   let sign = 1; // Will alternate between symbols
  //   for (let r = 0; r < repeats; r++) {
  //     dilAmplitudes.push(referenceSymbolAmplitude * sign);
  //     sign *= -1;
  //     for (let symbol = 0; symbol < V90PAMEncoder.NUM_PAM_SYMBOLS; symbol++) {
  //       dilAmplitudes.push(this.getSymbolAmplitude(symbol) * sign);
  //       //sign *= -1;
  //       dilAmplitudes.push(referenceSymbolAmplitude * sign);
  //       sign *= -1;
  //     }
  //   }
  //   return dilAmplitudes;
  // }

  /**
   * Pushes a sequence of symbols with their associated signs into the output array.
   * @param out - The output array to push the amplitudes into
   * @param sequence - The sequence of symbols and their signs
   */
  private pushSequence(out: number[], sequence: Array<Symbol>): void {
    for (const { symbol, sign } of sequence) {
      const amplitude = this.getSymbolAmplitude(symbol);
      out.push(amplitude * sign);
    }
  }

  /**
   * Fixed DIL sequence generator.
   *
   * Diagnosed issues in the original:
   *  1. Loop stride (i += 8) didn't match samples-per-iteration (segmentLength = 12),
   *     so "samplesPerSegment = 72" actually produced 108 samples (9 iters * 12).
   *  2. The baseline inner loop (divisions=4, segmentLength/divisions=3) produces a
   *     6-sample-period square wave -> 8000/6 = 1333 Hz, not the 1000 Hz the comment
   *     claims (which would need an 8-sample period).
   *  3. The target segment interleaves target/baseline as a 4-level staircase
   *     (target, baseline, -target, -baseline) instead of a hard 2-level square wave.
   *     A staircase has much weaker high harmonics than a true square edge -- this is
   *     very likely the source of the "rounder" quality vs Rockwell's "grittier,
   *     overdriven" sound, since a hard square edge keeps strong harmonic energy
   *     all the way to Nyquist (matches the uniformly bright harmonic comb in your
   *     spectrogram screenshot).
   *
   * Below: segment length (samples) and carrier period (samples) are now independent,
   * explicit parameters, and a toggle lets you compare a pure square-wave target burst
   * (probably closer to Rockwell) against your original staircase, so you can A/B against
   * the reference recording once timing/frequency are no longer confounded by bugs 1-2.
   */

  private pushSquareWave(
    out: number[],
    amp: number,
    numSamples: number,
    periodSamples: number,
  ): void {
    const half = periodSamples / 2;
    for (let i = 0; i < numSamples; i++) {
      out.push(i % periodSamples < half ? amp : -amp);
    }
  }

  /**
   * Build a 6-symbol T1 frame for a given target symbol and reference ucode.
   * Pattern matches the 6-sample frame used in USRobotics/ Rockwell recordings:
   *  +Target, +Ref, -Target, -Ref, +Target, -Ref (signed per baseSign)
   */
  private buildSixSymbolFrame(
    targetSymbol: number,
    refUcode: number,
    baseSign: Sign,
  ): Array<Symbol> {
    return [
      { symbol: targetSymbol, sign: baseSign },
      { symbol: refUcode, sign: baseSign },
      { symbol: targetSymbol, sign: -baseSign as Sign },
      { symbol: refUcode, sign: -baseSign as Sign },
      { symbol: targetSymbol, sign: baseSign },
      { symbol: refUcode, sign: -baseSign as Sign },
    ];
  }

  /**
   * Repeat the quantized T1 frame to fill a segment of approximately `segmentSamples`.
   */
  private buildRepeatedSequence(
    targetSymbol: number,
    refUcode: number,
    baseSign: Sign,
    segmentSamples: number,
  ): Array<Symbol> {
    const seq: Array<Symbol> = [];
    const frame = this.buildSixSymbolFrame(targetSymbol, refUcode, baseSign);
    const framesNeeded = Math.floor(segmentSamples / frame.length);
    console.log(
      framesNeeded,
      "frames needed for segmentSamples",
      segmentSamples,
    );
    for (let i = 0; i < framesNeeded; i++) {
      seq.push(...frame);
    }
    const remainder = segmentSamples - framesNeeded * frame.length;
    if (remainder !== 0) {
      console.log(
        `segment samples (${segmentSamples}) not a multiple of ${frame.length}`,
      );
    }
    return seq;
  }

  /**
   * Select the largest reference ucode that is <= the given symbol.
   * Assumes `refUCodes` is sorted in ascending order. If none are <= symbol,
   * returns the first entry.
   */
  private selectRefUcodeForSymbol(refUCodes: number[], symbol: number): number {
    let chosen = refUCodes[0]!;
    for (let i = 0; i < refUCodes.length; i++) {
      const rc = refUCodes[i]!;
      if (rc <= symbol) {
        chosen = rc;
      } else {
        break;
      }
    }
    return chosen;
  }

  // Measured from the reference waveform: ~19-20ms burst-to-burst spacing at 8kHz
  // implies ~76-80 samples per individual segment (baseline OR target). Re-measure
  // precisely against your own recording (zero-crossing to zero-crossing, x8 for
  // samples) and adjust these two constants -- everything else derives from them.
  private static readonly SEGMENT_SAMPLES_MAX = 66;
  private static readonly SEGMENT_SAMPLES_MIN = 6;
  private static readonly SEGMENT_QUANTIZATION = 6; // exponential steepness for segment reduction

  private getSegmentSamples(symbol: number): number {
    const rawSamples =
      //  V90PAMEncoder.SEGMENT_SAMPLES_MAX - 0.393 * Math.E ** (0.0175 * symbol);
      // V90PAMEncoder.SEGMENT_SAMPLES_MAX - 0.5095 * Math.E ** (0.019 * symbol);
      V90PAMEncoder.SEGMENT_SAMPLES_MAX -
      0.000655347 * Math.E ** (0.045 * symbol);
    const quantizedSamples =
      Math.round(rawSamples / V90PAMEncoder.SEGMENT_QUANTIZATION) *
      V90PAMEncoder.SEGMENT_QUANTIZATION;

    const boundSamples = Math.max(
      V90PAMEncoder.SEGMENT_SAMPLES_MIN,
      Math.min(V90PAMEncoder.SEGMENT_SAMPLES_MAX, quantizedSamples),
    );
    console.log(
      `symbol: ${symbol}, rawSamples: ${rawSamples.toFixed(
        2,
      )}, quantizedSamples: ${quantizedSamples}, boundSamples: ${boundSamples}`,
    );
    return boundSamples;
  }

  public rockwellDILSequence(repeats: number): number[] {
    const dilAmplitudes: number[] = [];

    const refUCodes: number[] = [
      V90PAMEncoder.NUM_PAM_SYMBOLS / 128,
      V90PAMEncoder.NUM_PAM_SYMBOLS / 64,
      V90PAMEncoder.NUM_PAM_SYMBOLS / 32,
      V90PAMEncoder.NUM_PAM_SYMBOLS / 16,
      V90PAMEncoder.NUM_PAM_SYMBOLS / 8,
      V90PAMEncoder.NUM_PAM_SYMBOLS / 4,
      V90PAMEncoder.NUM_PAM_SYMBOLS / 2,
      V90PAMEncoder.NUM_PAM_SYMBOLS - 1,
    ];

    // rolling SP pattern to select polarity
    const spPattern: number[] = [1, 0];
    for (let r = 0; r < repeats; r++) {
      for (let symbol = 0; symbol < V90PAMEncoder.NUM_PAM_SYMBOLS; symbol++) {
        // Select a reference ucode close to (<=) the current symbol.
        const refUcode = this.selectRefUcodeForSymbol(refUCodes, symbol);

        // Decide base sign via SP pattern
        const spBit = spPattern[symbol % spPattern.length] === 1;
        const baseSign: Sign = spBit ? 1 : -1;

        // Compute per-symbol dwell: quieter symbols get longer segments, loud symbols shorter.
        const segmentSamples = this.getSegmentSamples(symbol);

        const truncatedRef = rockwellRefFrame.slice(0, segmentSamples);
        this.pushSequence(dilAmplitudes, truncatedRef);

        // Build a T1 frame to fill the target segment
        const symbolSeq = this.buildRepeatedSequence(
          symbol,
          refUcode,
          baseSign,
          segmentSamples,
        );
        this.pushSequence(dilAmplitudes, symbolSeq);
      }
    }

    return dilAmplitudes;
  }

  public USRoboticsDILSequenceClaude1(repeats: number): number[] {
    const dilAmplitudes: number[] = [];

    // Create a set of reference ucodes (up to 8 levels) spaced across symbol range.
    const REF_LEVELS = 8;
    const refUcCodes: number[] = Array.from({ length: REF_LEVELS }, (_, i) =>
      Math.round((i / (REF_LEVELS - 1)) * (V90PAMEncoder.NUM_PAM_SYMBOLS - 1)),
    );

    // TP/SP patterns (explicit arrays) — TP now selects index into refUcCodes.
    const tpPattern: number[] = [0, 1, 2, 3, 4, 5, 6, 7];
    const spPattern: number[] = [1, 0, 1, 0, 1, 0, 1, 0];

    let tpIndex = 0;
    let spIndex = 0;

    // Build symbol sweep ordered by absolute amplitude (quiet -> loud) to produce a crescendo.
    const symbolIndices = Array.from(
      { length: V90PAMEncoder.NUM_PAM_SYMBOLS },
      (_, i) => i,
    );
    symbolIndices.sort(
      (a, b) =>
        Math.abs(this.getSymbolAmplitude(a)) -
        Math.abs(this.getSymbolAmplitude(b)),
    );

    for (let r = 0; r < repeats; r++) {
      for (let i = 0; i < symbolIndices.length; i++) {
        const symbol = symbolIndices[i]!;

        // Select a reference ucode from the rotating TP pattern (now indexes into refUcCodes)
        const tpSel = tpPattern[tpIndex % tpPattern.length] % refUcCodes.length;
        const refUcode = refUcCodes[tpSel];

        // SP determines base polarity
        const spBit = spPattern[spIndex % spPattern.length] === 1;
        const baseSign: Sign = spBit ? 1 : -1;

        // Emit the recorded reference frame (this remains the repeated high-energy reference)
        this.pushSequence(dilAmplitudes, rockwellRefFrame);

        // Compute per-symbol dwell: quieter symbols get longer segments, loud symbols shorter.
        const segmentSamples = this.getSegmentSamples(symbol);

        const symbolSeq = this.buildRepeatedSequence(
          symbol,
          refUcode,
          baseSign,
          segmentSamples,
        );
        this.pushSequence(dilAmplitudes, symbolSeq);

        tpIndex++;
        spIndex++;
      }
    }

    return dilAmplitudes;
  }

  public USRoboticsDILSequence2(repeats: number): number[] {
    const dilAmplitudes: number[] = [];

    const samplesPerSegment = 72;
    const segmentLength = 16;
    const baselineOffset = V90PAMEncoder.NUM_PAM_SYMBOLS / 2; // The distance trailing behind the target

    for (let r = 0; r < repeats; r++) {
      for (
        let symbol = baselineOffset;
        symbol < V90PAMEncoder.NUM_PAM_SYMBOLS;
        symbol++
      ) {
        const targetAmp = this.getSymbolAmplitude(symbol);

        // Calculate the moving baseline.
        const baselineSymbol = symbol - baselineOffset;
        const baselineAmp = this.getSymbolAmplitude(baselineSymbol);

        // 1. BASELINE SEGMENT (Quiet block)
        // Uses an 8-sample rotation (1000 Hz) of pure baseline amplitudes
        for (let i = 0; i < samplesPerSegment; i += segmentLength) {
          let sign = 1;
          let divisions = 2;
          for (let j = 0; j < divisions; j++) {
            for (let k = 0; k < segmentLength / divisions; k++) {
              dilAmplitudes.push(baselineAmp * sign); // +
            }
            sign *= -1;
          }
        }

        // 2. TARGET SEGMENT (Loud burst)
        // Interleaves the Target and Baseline in an 8-sample rotation (1000 Hz)
        for (let i = 0; i < samplesPerSegment; i += segmentLength) {
          for (let j = 0; j < segmentLength / 4; j++) {
            dilAmplitudes.push(targetAmp); // +
          }
          for (let j = 0; j < segmentLength / 4; j++) {
            dilAmplitudes.push(baselineAmp); // +
          }
          for (let j = 0; j < segmentLength / 4; j++) {
            dilAmplitudes.push(-targetAmp); // -
          }
          for (let j = 0; j < segmentLength / 4; j++) {
            dilAmplitudes.push(-baselineAmp); // +
          }
          // dilAmplitudes.push(targetAmp); // + Target
          // dilAmplitudes.push(targetAmp); // + Target
          // dilAmplitudes.push(baselineAmp); // + Baseline
          // dilAmplitudes.push(baselineAmp); // + Baseline

          // dilAmplitudes.push(-targetAmp); // - Target
          // dilAmplitudes.push(-targetAmp); // - Target
          // dilAmplitudes.push(-baselineAmp); // - Baseline
          // dilAmplitudes.push(-baselineAmp); // - Baseline
        }
      }
    }

    return dilAmplitudes;
  }
}
