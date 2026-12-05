import "./styles.css";
// `initiateDialup` is lazy-loaded when the user presses Connect
// visualization code (analyzePipeline, MelScale, ModemResponseCanvas, WaveformCanvas)
// will be lazy-loaded when the user expands the corresponding UI sections.
import { V90PAMEncoder } from "./v90";
import { ModemTimer, Logger } from "./ui";
import { SpeakerFilter, TelephoneLineFilter } from "./filters";

// Main app entry point
const app = document.getElementById("app");

if (app) {
  app.innerHTML = `
    <header>
      <h1>56kbps Modem</h1>
      <p>Lets go online today</p>
    </header>
    <main>
      <p>After you've connected your modem to a phone line, use the button below to dial into the ISP:</p>
      <div class="controls">
        <button id="connectBtn" class="btn">Connect</button>
        <button id="showSpectrogramBtn" class="btn">Show Spectrogram</button>
        <button id="exportAudioBtn" class="btn">Export Audio</button>
      </div>
      <div id="timer" style="font-family: monospace; font-size: 2rem; color: #0f0; margin-bottom: 10px;">00:00.00</div>
      <div class="visualizers">
        <details id="analysisDetails">
          <summary>Pipeline analyses</summary>
          <div class="visualizer-grid">
            <div class="visualizer-panel">
              <h3>Phone line response</h3>
              <canvas id="phoneResponseCanvas" width="600" height="200" style="width: 100%; display: block;"></canvas>
            </div>
            <div class="visualizer-panel">
              <h3>Speaker response</h3>
              <canvas id="speakerResponseCanvas" width="600" height="200" style="width: 100%; display: block;"></canvas>
            </div>
          </div>
        </details>

        <details id="waveformsDetails">
          <summary>DIL Waveforms</summary>
          <div class="visualizer-waveforms">
            <div class="visualizer-panel">
              <h4>Rockwell-style DIL</h4>
              <canvas id="dilRockwellCanvas" width="600" height="150" style="width:100%; display:block;"></canvas>
            </div>
            <div class="visualizer-panel">
              <h4>US Robotics-style DIL</h4>
              <canvas id="dilUSRoboticsCanvas" width="600" height="150" style="width:100%; display:block;"></canvas>
            </div>
          </div>
        </details>
      </div>
      <div id="log" style="white-space: pre-wrap; font-family: monospace; background: #000; color: #0f0; padding: 10px; height: 200px; overflow-y: auto; margin-top: 15px;"></div>
    </main>
  `;

  const connectBtn = document.getElementById(
    "connectBtn",
  ) as HTMLButtonElement | null;
  const showSpectrogramBtn = document.getElementById(
    "showSpectrogramBtn",
  ) as HTMLButtonElement | null;
  const exportAudioBtn = document.getElementById(
    "exportAudioBtn",
  ) as HTMLButtonElement | null;
  const logEl = document.getElementById("log") as HTMLElement;
  const timerEl = document.getElementById("timer") as HTMLElement;

  const audioCtx = new window.AudioContext({ sampleRate: 48000 });
  const logger = new Logger(logEl);
  const timer = new ModemTimer(timerEl);
  // Visualization instances will be created when the user expands the sections.
  let phoneVisualizer: any = null;
  let speakerVisualizer: any = null;

  // DIL waveform settings (rendered when the waveforms section is expanded)
  const dilRockCanvasEl = document.getElementById("dilRockwellCanvas");
  const dilUsCanvasEl = document.getElementById("dilUSRoboticsCanvas");
  const v90Encoder = new V90PAMEncoder(
    audioCtx,
    audioCtx.destination,
    8000,
    255,
  );
  const repeats = 1;
  const samplesPerSymbol = 6; // visual smoothing factor for canvas

  // Lazy-init handlers for collapsible visualization sections
  const analysisDetails = document.getElementById(
    "analysisDetails",
  ) as HTMLDetailsElement | null;
  let analysisInitialized = false;

  const initAnalysis = async () => {
    if (analysisInitialized) return;
    analysisInitialized = true;
    try {
      const mod = await import("./frequencyVisualizer");
      const { analyzePipeline, MelScale, ModemResponseCanvas } = mod;

      const phoneCanvas = document.getElementById(
        "phoneResponseCanvas",
      ) as HTMLCanvasElement | null;
      const speakerCanvas = document.getElementById(
        "speakerResponseCanvas",
      ) as HTMLCanvasElement | null;

      if (
        !(phoneCanvas instanceof HTMLCanvasElement) ||
        !(speakerCanvas instanceof HTMLCanvasElement)
      ) {
        logger.log("Analysis canvases not found.");
        return;
      }

      phoneVisualizer = new ModemResponseCanvas(
        phoneCanvas,
        phoneCanvas.width,
        phoneCanvas.height,
        new MelScale(10, 4000),
        undefined,
        "Phone line (8 kHz)",
      );
      speakerVisualizer = new ModemResponseCanvas(
        speakerCanvas,
        speakerCanvas.width,
        speakerCanvas.height,
        new MelScale(10, audioCtx.sampleRate / 2),
        undefined,
        "Speaker output (48 kHz)",
      );

      const renderAnalysis = async () => {
        try {
          const [phoneAnalysis, speakerAnalysis] = await Promise.all([
            analyzePipeline((ctx: BaseAudioContext) => {
              const phoneFilter = new TelephoneLineFilter(ctx);
              return { input: phoneFilter.input, output: phoneFilter.output };
            }, 8000),
            analyzePipeline((ctx: BaseAudioContext) => {
              const speakerFilter = new SpeakerFilter(ctx);
              return {
                input: speakerFilter.input,
                output: speakerFilter.output,
              };
            }, audioCtx.sampleRate),
          ]);

          phoneVisualizer.draw(phoneAnalysis);
          speakerVisualizer.draw(speakerAnalysis);
          logger.log("Pipeline analyses plotted.");
        } catch (err) {
          logger.log(`Analysis failed: ${err}`);
        }
      };

      // initial render
      renderAnalysis();
    } catch (err) {
      logger.log(`Failed to initialize analysis: ${String(err)}`);
    }
  };

  if (analysisDetails) {
    analysisDetails.addEventListener("toggle", () => {
      if (analysisDetails.open) initAnalysis();
    });
  }

  const waveformsDetails = document.getElementById(
    "waveformsDetails",
  ) as HTMLDetailsElement | null;
  let waveformsInitialized = false;

  const initWaveforms = async () => {
    if (waveformsInitialized) return;
    waveformsInitialized = true;
    try {
      const mod = await import("./frequencyVisualizer");
      const { WaveformCanvas } = mod;

      if (dilRockCanvasEl instanceof HTMLCanvasElement) {
        try {
          const rockWave = new WaveformCanvas(
            dilRockCanvasEl,
            dilRockCanvasEl.width,
            dilRockCanvasEl.height,
            "Rockwell DIL",
            false,
          );
          const rockAmps = v90Encoder.rockwellDILSequence(repeats);
          rockWave.drawFromSymbolAmplitudes(rockAmps, samplesPerSymbol);
        } catch (err) {
          logger.log(`Rockwell DIL waveform render failed: ${String(err)}`);
        }
      }

      if (dilUsCanvasEl instanceof HTMLCanvasElement) {
        try {
          const usWave = new WaveformCanvas(
            dilUsCanvasEl,
            dilUsCanvasEl.width,
            dilUsCanvasEl.height,
            "USRobotics DIL",
            false,
          );
          const usAmps = v90Encoder.USRoboticsDILSequence(repeats);
          usWave.drawFromSymbolAmplitudes(usAmps, samplesPerSymbol);
        } catch (err) {
          logger.log(`USRobotics DIL waveform render failed: ${String(err)}`);
        }
      }
    } catch (err) {
      logger.log(`Failed to initialize waveforms: ${String(err)}`);
    }
  };

  if (waveformsDetails) {
    waveformsDetails.addEventListener("toggle", () => {
      if (waveformsDetails.open) initWaveforms();
    });
  }

  if (connectBtn) {
    connectBtn.addEventListener("click", async () => {
      connectBtn.disabled = true;

      // Start the visual timer
      timer.reset();
      timer.start();

      try {
        const mod = await import("./modem");
        const dialup = mod.initiateDialup(audioCtx, logger);
        dialup.completion.finally(() => {
          timer.stop();
          connectBtn.disabled = false;
        });
      } catch (err) {
        logger.log(`Failed to start dialup: ${String(err)}`);
        timer.stop();
        connectBtn.disabled = false;
      }
    });
  }

  if (showSpectrogramBtn) {
    showSpectrogramBtn.addEventListener("click", async () => {
      logger.log("Show Spectrogram clicked");
      try {
        const mod = await import("./modem");
        const buffer = await mod.renderDialupBuffer(8000);
        const specMod = await import("./spectrogram");
        specMod.openSpectrogramPopup(buffer, {
          windowSize: 1024,
          windowType: "hann",
          dynamicRange: 80,
          minFreq: 0,
          maxFreq: 4000,
        });
      } catch (err) {
        logger.log(`Spectrogram failed: ${String(err)}`);
      }
    });
  }

  if (exportAudioBtn) {
    exportAudioBtn.addEventListener("click", async () => {
      logger.log("Export Audio clicked");
      try {
        const mod = await import("./modem");
        const wav = await mod.renderDialupBuffer(8000);
        const wavMod = await import("./wav");
        const blob = wavMod.audioBufferToWav(wav);
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "modem_dialup.wav";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        logger.log("Export ready: modem_dialup.wav");
      } catch (err) {
        logger.log(`Export failed: ${String(err)}`);
      }
    });
  }
}

console.log("App initialized");
