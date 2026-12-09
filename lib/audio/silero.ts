/**
 * Silero VAD v5 in the browser via onnxruntime-web (single-threaded WASM).
 *
 * Same model and frame logic as @ricky0123/vad-web: 512-sample frames at
 * 16 kHz, with the last 64 samples of the previous frame prepended as context
 * (matching silero-vad's own OnnxWrapper). We run it ourselves rather than
 * through vad-web's MicVAD because MicVAD's callbacks carry no timestamps; our
 * frames come from the analyzer worklet stamped with exact audio-clock times.
 */

type Ort = typeof import("onnxruntime-web/wasm");

const CONTEXT = 64;
let ortPromise: Promise<Ort> | null = null;

function loadOrt(): Promise<Ort> {
  if (!ortPromise) {
    ortPromise = import("onnxruntime-web/wasm").then((ort) => {
      ort.env.wasm.wasmPaths = "/ort/";
      ort.env.wasm.numThreads = 1;
      ort.env.logLevel = "error";
      return ort;
    });
  }
  return ortPromise;
}

/** Start downloading the VAD runtime early (e.g. while the user reads the home screen). */
export function preloadVad(): void {
  void loadOrt().catch(() => undefined);
  void fetch("/models/silero_vad_v5.onnx").catch(() => undefined);
}

export class SileroVad {
  private context = new Float32Array(CONTEXT);

  private constructor(
    private readonly ort: Ort,
    private readonly session: import("onnxruntime-web/wasm").InferenceSession,
    private state: import("onnxruntime-web/wasm").Tensor,
    private readonly sr: import("onnxruntime-web/wasm").Tensor,
  ) {}

  static async create(modelUrl = "/models/silero_vad_v5.onnx"): Promise<SileroVad> {
    const ort = await loadOrt();
    const model = await (await fetch(modelUrl)).arrayBuffer();
    const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
    const state = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
    const sr = new ort.Tensor("int64", BigInt64Array.from([16000n]), []);
    return new SileroVad(ort, session, state, sr);
  }

  reset(): void {
    this.state = new this.ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
    this.context = new Float32Array(CONTEXT);
  }

  /** Probability (0–1) that the 512-sample frame contains speech. */
  async process(frame: Float32Array): Promise<number> {
    const input = new Float32Array(CONTEXT + frame.length);
    input.set(this.context, 0);
    input.set(frame, CONTEXT);
    this.context = frame.slice(-CONTEXT);
    const out = await this.session.run({
      input: new this.ort.Tensor("float32", input, [1, input.length]),
      state: this.state,
      sr: this.sr,
    });
    this.state = out["stateN"] as import("onnxruntime-web/wasm").Tensor;
    return (out["output"].data as Float32Array)[0];
  }

  async release(): Promise<void> {
    await this.session.release();
  }
}
