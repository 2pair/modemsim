// Lightweight spectrogram popup. Exports `openSpectrogramPopup(buffer, options)`.

export type SpectrogramOptions = {
  windowSize?: number; // fft window size in samples
  hopSize?: number; // hop between windows
  windowType?: "hann" | "rect" | "hamming";
  dynamicRange?: number; // dB range for display
  minFreq?: number;
  maxFreq?: number;
};

function createWindow(winType: string, size: number) {
  const w = new Float32Array(size);
  if (winType === "hann") {
    for (let i = 0; i < size; i++)
      w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  } else if (winType === "hamming") {
    for (let i = 0; i < size; i++)
      w[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (size - 1));
  } else {
    for (let i = 0; i < size; i++) w[i] = 1;
  }
  return w;
}

function magnitudeToDb(m: number) {
  return 20 * Math.log10(Math.max(1e-12, m));
}

export async function openSpectrogramPopup(
  buffer: AudioBuffer,
  options: SpectrogramOptions = {},
) {
  const winSize = options.windowSize || 1024;
  const hop = options.hopSize || Math.floor(winSize / 4);
  const winType = options.windowType || "hann";
  const dynRange = options.dynamicRange ?? 80;
  const minFreq = options.minFreq ?? 0;
  const maxFreq = options.maxFreq ?? buffer.sampleRate / 2;

  const channelData = buffer.getChannelData(0);

  const popup = window.open("", "Spectrogram", "width=1000,height=600");
  if (!popup) return;

  const doc = popup.document;
  doc.title = "Spectrogram";
  doc.body.style.margin = "0";
  doc.body.style.background = "#111";

  const controls = doc.createElement("div");
  controls.style.padding = "8px";
  controls.style.background = "#222";
  controls.style.color = "#fff";
  controls.innerHTML = `Window: <input id=win size=6 value=${winSize}> Hop: <input id=hop size=4 value=${hop}> Dynamic Range(dB): <input id=dr size=4 value=${dynRange}> <button id=render>Render</button>`;
  doc.body.appendChild(controls);

  // layout: left fixed Y axis, right scrollable spectrogram + bottom X axis
  const wrapper = doc.createElement("div");
  wrapper.style.display = "flex";
  wrapper.style.height = "calc(100% - 60px)";
  wrapper.style.boxSizing = "border-box";
  doc.body.appendChild(wrapper);

  const yAxis = doc.createElement("canvas");
  const yWidth = 70;
  yAxis.width = yWidth;
  yAxis.height = 520;
  yAxis.style.background = "#111";
  wrapper.appendChild(yAxis);
  const yCtx = yAxis.getContext("2d")!;

  const rightCol = doc.createElement("div");
  rightCol.style.flex = "1 1 auto";
  rightCol.style.display = "flex";
  rightCol.style.flexDirection = "column";
  wrapper.appendChild(rightCol);

  const scrollWrap = doc.createElement("div");
  scrollWrap.style.overflow = "auto";
  scrollWrap.style.flex = "1 1 auto";
  scrollWrap.style.background = "#000";
  rightCol.appendChild(scrollWrap);

  const canvas = doc.createElement("canvas");
  canvas.height = 520;
  canvas.style.display = "block";
  canvas.style.background = "black";
  scrollWrap.appendChild(canvas);
  const ctx = canvas.getContext("2d")!;

  const xAxis = doc.createElement("canvas");
  xAxis.height = 40;
  xAxis.style.display = "block";
  xAxis.style.background = "#222";
  rightCol.appendChild(xAxis);
  const xCtx = xAxis.getContext("2d")!;

  function freqToMel(f: number) {
    return 2595 * Math.log10(1 + f / 700);
  }
  function melToFreq(m: number) {
    return 700 * (Math.pow(10, m / 2595) - 1);
  }

  function render(windowSize: number, hopSize: number, dyn: number) {
    const w = createWindow(winType, windowSize);
    const fftSize = windowSize;
    const numFrames = Math.max(
      1,
      Math.floor((channelData.length - windowSize) / hopSize) + 1,
    );

    const pxPerFrame = 2; // allow horizontal scrolling for long files
    const width = Math.max(800, numFrames * pxPerFrame);
    canvas.width = width;
    xAxis.width = width;
    // y size
    const height = 520;
    canvas.height = height;
    yAxis.height = height;

    const half = Math.floor(fftSize / 2);

    const spectrogram: Float32Array[] = [];
    for (let frame = 0; frame < numFrames; frame++) {
      const start = frame * hopSize;
      const frameData = new Float32Array(fftSize);
      for (let i = 0; i < fftSize; i++) {
        frameData[i] = (channelData[start + i] || 0) * w[i];
      }

      const mags = new Float32Array(half);
      for (let k = 0; k < half; k++) {
        let re = 0;
        let im = 0;
        for (let n = 0; n < fftSize; n++) {
          const angle = (2 * Math.PI * k * n) / fftSize;
          re += frameData[n] * Math.cos(angle);
          im -= frameData[n] * Math.sin(angle);
        }
        mags[k] = Math.sqrt(re * re + im * im) / fftSize;
      }
      spectrogram.push(mags);
    }

    // draw spectrogram into image buffer for speed
    const img = ctx.createImageData(canvas.width, canvas.height);
    for (let x = 0; x < canvas.width; x++) {
      const frameIndex = Math.floor(x / pxPerFrame);
      const mags = spectrogram[Math.min(frameIndex, spectrogram.length - 1)];
      for (let y = 0; y < canvas.height; y++) {
        // map y to frequency using mel scale mapping
        const melMin = freqToMel(minFreq);
        const melMax = freqToMel(maxFreq);
        const melFrac = 1 - y / canvas.height;
        const melVal = melMin + melFrac * (melMax - melMin);
        const freq = melToFreq(melVal);
        if (freq < minFreq || freq > maxFreq) {
          const off = (y * canvas.width + x) * 4;
          img.data[off] = img.data[off + 1] = img.data[off + 2] = 0;
          img.data[off + 3] = 255;
          continue;
        }
        const bin = Math.floor(
          (freq / (buffer.sampleRate / 2)) * (mags.length - 1),
        );
        const db = magnitudeToDb(
          mags[Math.max(0, Math.min(mags.length - 1, bin))],
        );
        const norm = Math.max(0, Math.min(1, (db + dyn) / dyn));
        const color = Math.floor(255 * norm);
        const off = (y * canvas.width + x) * 4;
        img.data[off] = color;
        img.data[off + 1] = color;
        img.data[off + 2] = color;
        img.data[off + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // draw Y axis labels (frequency) using mel spacing so axis visually matches spectrogram
    yCtx.clearRect(0, 0, yAxis.width, yAxis.height);
    yCtx.fillStyle = "#fff";
    yCtx.font = "12px monospace";
    yCtx.textAlign = "right";
    yCtx.textBaseline = "middle";
    const ticks = [
      minFreq,
      Math.floor(maxFreq / 8),
      Math.floor(maxFreq / 4),
      Math.floor(maxFreq / 2),
      Math.floor(maxFreq),
    ];
    const uniqueTicks = Array.from(new Set(ticks)).sort((a, b) => a - b);
    for (const f of uniqueTicks) {
      const m = freqToMel(f);
      const frac =
        (m - freqToMel(minFreq)) / (freqToMel(maxFreq) - freqToMel(minFreq));
      const y = Math.round((1 - frac) * height);
      yCtx.fillText(`${Math.round(f)} Hz`, yWidth - 8, y);
      // small tick
      yCtx.fillRect(yWidth - 10, y - 1, 6, 2);
    }

    // draw X axis time ticks
    xCtx.clearRect(0, 0, xAxis.width, xAxis.height);
    xCtx.fillStyle = "#fff";
    xCtx.font = "12px monospace";
    xCtx.textAlign = "center";
    xCtx.textBaseline = "top";
    const totalTime = buffer.length / buffer.sampleRate;
    const timePerFrame = hopSize / buffer.sampleRate;
    const totalFrames = numFrames;
    // compute tick every ~1s or so
    const approxTicks = Math.max(2, Math.floor(totalTime));
    const tickSec = Math.max(1, Math.round(totalTime / approxTicks));
    for (let s = 0; s <= totalTime; s += tickSec) {
      const frame = Math.floor(s / timePerFrame);
      const x = Math.floor(frame * pxPerFrame) + 0.5;
      xCtx.fillRect(x, 0, 1, 6);
      xCtx.fillText(`${s.toFixed(1)}s`, x, 8);
    }
  }

  // initial render
  render(winSize, hop, dynRange);

  doc.getElementById("render")!.addEventListener("click", () => {
    const wv =
      parseInt((doc.getElementById("win") as HTMLInputElement).value, 10) ||
      winSize;
    const hv =
      parseInt((doc.getElementById("hop") as HTMLInputElement).value, 10) ||
      hop;
    const dv =
      parseInt((doc.getElementById("dr") as HTMLInputElement).value, 10) ||
      dynRange;
    render(wv, hv, dv);
  });

  // sync scroll: when spectrogram scrolls, move xAxis accordingly
  scrollWrap.addEventListener("scroll", () => {
    xAxis.style.transform = `translateX(${-scrollWrap.scrollLeft}px)`;
    // yAxis stays fixed
  });
  // also allow wheel zoom on scrollWrap to zoom horizontally
  scrollWrap.addEventListener("wheel", (e) => {
    if (e.ctrlKey) {
      e.preventDefault();
      // ctrl+wheel to zoom
      const delta = e.deltaY > 0 ? 1.25 : 0.8;
      canvas.width = Math.max(
        200,
        Math.min(5000, Math.floor(canvas.width * delta)),
      );
      xAxis.width = canvas.width;
      render(winSize, hop, dynRange);
    }
  });
}
