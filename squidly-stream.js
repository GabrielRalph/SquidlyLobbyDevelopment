import { StreamGraph } from "./SquidlyUtilities/StreamsAndDevices/stream-graph.js";
import { BackgroundNode } from "./VideoBackground/background-node.js";

const SquidlySG = new StreamGraph()

const bg = new BackgroundNode({model: "lightweight", processingWidth: 640, blurRadius: 20})
bg.setMode("blur");
bg.threshold = 0.5;
window.bg = bg;
// bg.on("error", e => console.error("[background]", e));
// bg.on("ready", m => console.log("[background] ready:", m));

SquidlySG.audioInput.connect(SquidlySG.audioOutput);
SquidlySG.videoInput
    .connect(bg)
    .connect(SquidlySG.videoOutput);


export default SquidlySG;