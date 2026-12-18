import { MutliPassBlur } from "./image-filters.js";

/** @param {string} url */
async function loadImage(url) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = url;
  await image.decode();
  return image;
}

const image = await loadImage(import.meta.resolve("./bg.webp"));
const mask = await loadImage(import.meta.resolve("./mask2.png"));   
const canvas = document.createElement("canvas");
document.body.appendChild(canvas);

const brighten = MutliPassBlur.getBlurFilter(32, canvas, mask);

async function gpuTime(filter, image) {
    const { gl } = filter;
    const ext = gl.getExtension("EXT_disjoint_timer_query");
    if (!ext) { console.warn("Timer query not available"); return; }

    const q = ext.createQueryEXT();
    ext.beginQueryEXT(ext.TIME_ELAPSED_EXT, q);
    filter.apply(image);
    ext.endQueryEXT(ext.TIME_ELAPSED_EXT);

    // The result arrives a few frames later
    while (!ext.getQueryObjectEXT(q, ext.QUERY_RESULT_AVAILABLE_EXT)) {
        await new Promise(requestAnimationFrame);
    }
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { console.warn("Timing invalidated"); return; }

    const ns = ext.getQueryObjectEXT(q, ext.QUERY_RESULT_EXT);
    console.log(`GPU: ${(ns / 1e6).toFixed(3)} ms`);
    ext.deleteQueryEXT(q);
}

gpuTime(brighten, image);