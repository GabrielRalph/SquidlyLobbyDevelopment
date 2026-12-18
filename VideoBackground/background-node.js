import {
  DrawingUtils,
  FilesetResolver,
  ImageSegmenter,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/vision_bundle.mjs";
import { VideoNode } from "../SquidlyUtilities/StreamsAndDevices/video-nodes.js";
import { MutliPassBlur } from "./image-filters.js";

/**
 * Background effects (blur or a replacement image) as a VideoNode:
 *
 *   videoInput ──► BackgroundNode ──► videoOutput
 *
 *   const background = new BackgroundNode();
 *   graph.videoInput.connect(background).connect(graph.videoOutput);
 *   background.setMode("blur");
 *
 * The node only owns the segmentation model and its canvases. Camera switching,
 * the output track and frame pacing are handled by the input and output nodes.
 *
 * Frames pass through unchanged while the mode is "none" or the model is still
 * loading. Listen for "loading" / "ready" / "error" to show progress in the UI.
 */

const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/wasm";
const MODEL_ROOT = "https://storage.googleapis.com/mediapipe-models/image_segmenter/";

const MODELS = {
  // More accurate. Its first confidence mask is the background.
  standard: {
    path: "selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite",
    maskIsBackground: true,
  },
  // Faster. Its only confidence mask is the person.
  lightweight: {
    path: "selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite",
    maskIsBackground: false,
  },
};

const MODES = ["none", "blur", "image"];

/** The WASM fileset is the same for every model, so it is loaded once and shared. */
let filesetPromise = null;
function loadFileset() {
  filesetPromise ??= FilesetResolver.forVisionTasks(WASM_URL).catch(error => {
    filesetPromise = null; // allow a retry after a network failure
    throw error;
  });
  return filesetPromise;
}

/**
 * @param {CanvasImageSource} source
 * @returns {{width: number, height: number}}
 */
function sourceSize(source) {
  return {
    width: source.naturalWidth || source.videoWidth || source.displayWidth || source.width,
    height: source.naturalHeight || source.videoHeight || source.displayHeight || source.height,
  };
}

/** @param {string} url */
async function loadImage(url) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = url;
  await image.decode();
  return image;
}

/* -------------------------------------------------------------------------- */
/*                             Segmentation model                             */
/* -------------------------------------------------------------------------- */

/**
 * One MediaPipe segmenter with its own WebGL canvas, and the DrawingUtils that
 * composites its masks into the node's output canvas.
 */
class SegmentationModel {
  #segmenter;
  #drawing;
  #maskIsBackground;
  /** @type {WebGL2RenderingContext} the segmenter's context, shared with #drawing */
  #gl;
  #lastTimestamp = -1;

  constructor(segmenter, drawing, maskIsBackground, gl) {
    this.#segmenter = segmenter;
    this.#drawing = drawing;
    this.#maskIsBackground = maskIsBackground;
    this.#gl = gl;
  }

  /** The segmenter's WebGL context; its masks' textures can be read in it directly. */
  get gl() { return this.#gl }

  /**
   * Segment `image` and hand this frame's mask to `onMask`, returning what it returns.
   * The GPU mask is only valid during the call to `onMask`.
   * @template T
   * @param {CanvasImageSource} image what the model reads
   * @param {(mask: import("@mediapipe/tasks-vision").MPMask, maskIsBackground: boolean) => T} onMask
   * @returns {T}
   */
  segment(image, onMask) {
    // VIDEO mode needs strictly increasing timestamps, even across camera switches.
    const timestamp = Math.max(performance.now(), this.#lastTimestamp + 1);
    this.#lastTimestamp = timestamp;

    let found = false;
    let output;
    this.#segmenter.segmentForVideo(image, timestamp, result => {
      const mask = result.confidenceMasks?.[0];
      if (!mask) return;
      output = onMask(mask, this.#maskIsBackground);
      found = true;
    });

    // MediaPipe's mask readbacks (getAsFloat32Array etc.) leave a framebuffer bound
    // with the mask texture attached. A later draw in this context that samples the
    // mask (drawConfidenceMask) would then hit "Feedback loop formed between
    // Framebuffer and active Texture", so unbind it.
    this.#gl.bindFramebuffer(this.#gl.FRAMEBUFFER, null);

    if (!found) throw new Error("The model returned no confidence mask.");
    return output;
  }

  /**
   * Segment `image` and draw `foreground` over `background` into the output canvas.
   * @param {CanvasImageSource} image what the model reads
   * @param {CanvasImageSource} background
   * @param {CanvasImageSource} foreground
   */
  composite(image, background, foreground) {
    this.segment(image, mask => {
      // drawConfidenceMask draws its 2nd argument where the mask is low and its
      // 3rd where it is high.
      if (this.#maskIsBackground) this.#drawing.drawConfidenceMask(mask, foreground, background);
      else this.#drawing.drawConfidenceMask(mask, background, foreground);
    });
  }

  close() {
    this.#drawing.close?.();
    this.#segmenter.close();
  }

  /**
   * @param {keyof MODELS} name
   * @param {CanvasRenderingContext2D} outputContext where composited frames are drawn
   */
  static async create(name, outputContext) {
    const config = MODELS[name];
    const glCanvas = document.createElement("canvas");
    const gl = glCanvas.getContext("webgl2");
    if (!gl) throw new Error("Background effects need WebGL2.");

    const fileset = await loadFileset();
    const segmenter = await ImageSegmenter.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: MODEL_ROOT + config.path,
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      outputConfidenceMasks: true,
      outputCategoryMask: false,
      canvas: glCanvas,
    });

    return new SegmentationModel(segmenter, new DrawingUtils(outputContext, gl), config.maskIsBackground, gl);
  }

}

/* -------------------------------------------------------------------------- */
/*                               Background node                              */
/* -------------------------------------------------------------------------- */

class BackgroundNode extends VideoNode {
  #mode = "none";
  #modelName;

  /** @type {SegmentationModel|null} the model in use */
  #model = null;
  /** @type {Promise<void>|null} the newest model being loaded */
  #loading = null;
  /** Increased on every load, so a slower, older load cannot replace a newer one. */
  #loadId = 0;
  #imageRequest = 0;
  #closed = false;

  /** @type {CanvasImageSource|null} */
  #image = null;
  /** True while the background canvas holds #image at the current size. */
  #imagePrepared = false;

  #processingWidth;

  // Downscaled camera frame: the model's input and the foreground.
  #frame = document.createElement("canvas");
  #frameContext = this.#frame.getContext("2d");
  // The fitted background image.
  #background = document.createElement("canvas");
  #backgroundContext = this.#background.getContext("2d");
  // Composited result, turned into the outgoing VideoFrame.
  #output = document.createElement("canvas");
  #outputContext = this.#output.getContext("2d");

  /**
   * @type {MutliPassBlur|null} GPU blur in the model's WebGL context, made on first use
   * and remade when blurRadius or the model changes.
   */
  #blur = null;

  /**
   * Blur strength in pixels at the processing width, as a standard deviation
   * (the same meaning as CSS blur()).
   */
  blurRadius;

  threshold = 0.9;

  /**
   * Debug toggle for measuring the blur's GPU cost. When true, blur mode still runs
   * segmentation but skips the blur filter and sends the plain downscaled frame.
   */
  skipFilter = false;


  /**
   * @param {object} [options]
   * @param {"standard"|"lightweight"} [options.model="standard"]
   * @param {number} [options.processingWidth=480] width frames are processed and sent at.
   *   Lower is faster. Frames narrower than this are not upscaled.
   * @param {number} [options.blurRadius=8]
   */
  constructor({ model = "standard", processingWidth = 480, blurRadius = 8 } = {}) {
    super();
    if (!Object.hasOwn(MODELS, model)) throw new Error(`Unknown background model "${model}".`);
    this.#modelName = model;
    this.#processingWidth = processingWidth;
    this.blurRadius = blurRadius;
  }

  /** @returns {"none"|"blur"|"image"} */
  get mode() { return this.#mode }

  /** @returns {"standard"|"lightweight"} the model selected (it may still be loading) */
  get model() { return this.#modelName }

  /** @returns {boolean} true once a model is loaded and effects are being applied */
  get ready() { return this.#model !== null }

  /** @returns {boolean} */
  get loading() { return this.#loading !== null }

  /**
   * Switch effect. The model is loaded the first time an effect is turned on; until
   * then frames pass through unchanged. Load failures are reported as "error" events.
   * @param {"none"|"blur"|"image"} mode
   */
  setMode(mode) {
    this.#assertOpen();
    if (!MODES.includes(mode)) throw new Error(`Unknown background mode "${mode}".`);
    if (mode === "image" && !this.#image) throw new Error("Choose an image first (setImage).");
    this.#mode = mode;
    if (mode !== "none") this.#ensureModel();
  }

  /**
   * Use an image as the background and switch to "image" mode.
   * @param {string|CanvasImageSource} image a URL, or an image/canvas/bitmap that is ready to draw
   */
  async setImage(image) {
    this.#assertOpen();
    const request = ++this.#imageRequest;
    const loaded = typeof image === "string" ? await loadImage(image) : image;
    // A later setImage call, or close(), wins over this one.
    if (this.#closed || request !== this.#imageRequest) return;

    this.#image = loaded;
    this.#imagePrepared = false;
    this.setMode("image");
  }

  /**
   * Change model. The current model keeps running until the new one is ready, so
   * the effect never drops out; if the new one fails, the current one stays.
   * @param {"standard"|"lightweight"} name
   */
  async setModel(name) {
    this.#assertOpen();
    if (!Object.hasOwn(MODELS, name)) throw new Error(`Unknown background model "${name}".`);
    if (name === this.#modelName) return this.#loading ?? undefined;

    this.#modelName = name;
    // Nothing is loaded yet and no effect is on: load it lazily, when an effect is chosen.
    if (!this.#model && !this.#loading && this.#mode === "none") return;
    await this.#load();
  }

  /** Load the selected model now, e.g. while the user is still in the lobby. */
  preload() {
    this.#assertOpen();
    return this.#loading ?? (this.#model ? Promise.resolve() : this.#load());
  }

  #ensureModel() {
    if (this.#model || this.#loading) return;
    this.#load().catch(() => {}); // reported via the "error" event
  }

  #load() {
    const id = ++this.#loadId;
    const name = this.#modelName;
    this.dispatchValueEvent("loading", name);

    const promise = SegmentationModel.create(name, this.#outputContext)
      .then(model => {
        if (this.#closed || id !== this.#loadId) {
          model.close(); // superseded by a newer load, or the node was closed
          return;
        }
        this.#releaseBlur(); // it lives in the old model's context
        this.#model?.close();
        this.#model = model;
        this.dispatchValueEvent("ready", name);
      })
      .catch(error => {
        if (!this.#closed && id === this.#loadId) this.dispatchValueEvent("error", error);
        throw error;
      })
      .finally(() => {
        if (this.#loading === promise) this.#loading = null;
      });

    this.#loading = promise;
    return promise;
  }

  /** @param {VideoFrame} frame */
  process(frame) {
    if (this.#mode === "none" || !this.#model) return frame;

    const width = Math.min(this.#processingWidth, frame.displayWidth);
    const height = Math.round(width * frame.displayHeight / frame.displayWidth);
    this.#resize(width, height);

    this.#frameContext.drawImage(frame, 0, 0, width, height);

    let output = this.#output;
    if (this.#mode === "blur") {
      // The blur keeps the person sharp itself, so its result is the finished frame:
      // no compositing over the original, which would let the sharp frame show
      // through wherever the model is less than fully sure of the background.
      output = this.#model.segment(this.#frame, (mask, maskIsBackground) => this.#blurFrame(mask, maskIsBackground));
    } else {
      if (!this.#imagePrepared) this.#drawImageCover(width, height);
      this.#model.composite(this.#frame, this.#background, this.#frame);
    }

    return new VideoFrame(output, {
      timestamp: frame.timestamp,
      duration: frame.duration ?? undefined,
      alpha: "discard",
    });
  }

  #resize(width, height) {
    for (const canvas of [this.#frame, this.#background, this.#output]) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        this.#imagePrepared = false;
      }
    }
  }

  /**
   * Blur the frame's background on the GPU. The person is left sharp and out of the
   * blur, so they don't smear a halo into it. Returns the finished frame's canvas.
   * @param {import("@mediapipe/tasks-vision").MPMask} mask
   * @param {boolean} maskIsBackground
   */
  #blurFrame(mask, maskIsBackground) {
    if (this.skipFilter) return this.#frame;

    // The blur shares the segmenter's WebGL context, so it reads the mask straight
    // from its GPU texture: no copy to the CPU and back.
    const blur = this.#getBlur(this.#model.gl);
    blur.polarity = maskIsBackground ? -1 : 1;
    // blur.threshold = this.threshold;
    blur.setMaskTexture(mask.getAsWebGLTexture());
    return blur.apply(this.#frame);
  }

  /**
   * The blur filter for the current blurRadius in `gl`. Its kernel size is fixed when
   * its shader compiles, so a new radius means a new filter.
   * @param {WebGL2RenderingContext} gl
   */
  #getBlur(gl) {
    // MutliPassBlur's kernel has a standard deviation of SIZE / (2 * sqrt(2))
    const size = Math.max(1, Math.round(this.blurRadius * 2 * Math.SQRT2));
    if (this.#blur?.gl !== gl || this.#blur.constructor.SIZE !== size) {
      this.#releaseBlur();
      this.#blur = MutliPassBlur.getBlurFilter(size, gl);
    }
    return this.#blur;
  }

  /** Free the blur's GL objects. The context is the model's, so it stays. */
  #releaseBlur() {
    this.#blur?.dispose();
    this.#blur = null;
  }

  /** Scale the image to cover the canvas, cropping the overflow evenly. */
  #drawImageCover(width, height) {
    const image = this.#image;
    const size = sourceSize(image);
    const scale = Math.max(width / size.width, height / size.height);
    const w = size.width * scale;
    const h = size.height * scale;

    const ctx = this.#backgroundContext;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
    this.#imagePrepared = true;
  }

  #assertOpen() {
    if (this.#closed) throw new Error("This BackgroundNode has been closed.");
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#loadId++; // any load still running closes its model when it finishes
    this.#imageRequest++;
    this.#releaseBlur(); // before the model, whose context it uses
    this.#model?.close();
    this.#model = null;
    this.#image = null;
    super.close();
  }
}

export { BackgroundNode, MODELS as BACKGROUND_MODELS };
