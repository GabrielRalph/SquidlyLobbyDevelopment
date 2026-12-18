/** @param {string} url */
async function loadImage(url) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = url;
  await image.decode();
  return image;
}


// Capabilities a shared context's owner may have left on, which would change our draws.
const SHARED_CAPS = ["BLEND", "DEPTH_TEST", "STENCIL_TEST", "SCISSOR_TEST", "CULL_FACE"];
// Texture units whose bindings are saved and restored (filters here use units 0 and 1).
const SHARED_UNITS = 3;

class WebGLHelper {
    locs = {};
    /**
     * True when the context belongs to other code too (e.g. MediaPipe). GL state is then
     * put back after each use, so that code finds the context as it left it.
     */
    shared = false;

    /** @param {WebGLRenderingContext|WebGL2RenderingContext} gl */
    constructor(gl) {
        if (!gl) throw new Error("WebGL is not supported");
        this.gl = gl;
        this.isWebGL2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
    }

    /**
     * Runs fn. In a shared context, first saves the GL state this helper changes and
     * turns off capabilities that would alter its draws, then restores it all after.
     * In a WebGL1 shared context, vertex attribute state is not restored.
     * @template T
     * @param {() => T} fn
     * @returns {T}
     */
    preserveState(fn) {
        if (!this.shared) return fn();
        const {gl, isWebGL2} = this;

        const saved = {
            program: gl.getParameter(gl.CURRENT_PROGRAM),
            arrayBuffer: gl.getParameter(gl.ARRAY_BUFFER_BINDING),
            vao: isWebGL2 ? gl.getParameter(gl.VERTEX_ARRAY_BINDING) : null,
            unpackBuffer: isWebGL2 ? gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING) : null,
            drawFramebuffer: gl.getParameter(gl.FRAMEBUFFER_BINDING),
            readFramebuffer: isWebGL2 ? gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) : null,
            viewport: gl.getParameter(gl.VIEWPORT),
            activeTexture: gl.getParameter(gl.ACTIVE_TEXTURE),
            flipY: gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL),
            premultiply: gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL),
            alignment: gl.getParameter(gl.UNPACK_ALIGNMENT),
            caps: SHARED_CAPS.map(cap => gl.isEnabled(gl[cap])),
            textures: [],
        };
        for (let i = 0; i < SHARED_UNITS; i++) {
            gl.activeTexture(gl.TEXTURE0 + i);
            saved.textures.push(gl.getParameter(gl.TEXTURE_BINDING_2D));
        }

        for (const cap of SHARED_CAPS) gl.disable(gl[cap]);
        // Texture uploads from images fail while a pixel buffer is bound
        if (isWebGL2) gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);

        try {
            return fn();
        } finally {
            for (let i = 0; i < SHARED_UNITS; i++) {
                gl.activeTexture(gl.TEXTURE0 + i);
                gl.bindTexture(gl.TEXTURE_2D, saved.textures[i]);
            }
            gl.activeTexture(saved.activeTexture);
            SHARED_CAPS.forEach((cap, i) => saved.caps[i] ? gl.enable(gl[cap]) : gl.disable(gl[cap]));
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, saved.flipY);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, saved.premultiply);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, saved.alignment);
            gl.viewport(...saved.viewport);
            if (isWebGL2) {
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, saved.drawFramebuffer);
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, saved.readFramebuffer);
                gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, saved.unpackBuffer);
                gl.bindVertexArray(saved.vao);
            } else {
                gl.bindFramebuffer(gl.FRAMEBUFFER, saved.drawFramebuffer);
            }
            gl.bindBuffer(gl.ARRAY_BUFFER, saved.arrayBuffer);
            gl.useProgram(saved.program);
        }
    }

    /**
     * Frees this helper's GL objects. A context of its own is released too; a shared
     * one is left alone. Subclasses free their own objects, then call super.dispose().
     */
    dispose() {
        const {gl} = this;
        if (!gl) return;
        gl.deleteProgram(this.program);
        gl.deleteBuffer(this.quadBuffer);
        gl.deleteTexture(this.texture);
        if (this.vao) gl.deleteVertexArray(this.vao);
        for (const target of this.targets ?? []) {
            gl.deleteFramebuffer(target.framebuffer);
            gl.deleteTexture(target.texture);
        }
        if (!this.shared) gl.getExtension("WEBGL_lose_context")?.loseContext();
        this.gl = null;
    }

    createShader(type, source) {
        const {gl} = this;

        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            const log = gl.getShaderInfoLog(shader);
            gl.deleteShader(shader);
            throw new Error(log);
        }
        return shader;
    }

    /**
     * @param {TexImageSource|null} source  image/video/canvas to upload, or null for an empty texture
     * @param {boolean} flipY
     * @param {number} width   only used when source is null
     * @param {number} height  only used when source is null
     */
    createTexture(source = null, flipY = false, width = 1, height = 1) {
        const {gl} = this;

        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

        if (source) {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
        return tex;
    }

    createProgram(vs, fs) {
        const {gl} = this;
        const prog = gl.createProgram();
        const vertex = this.createShader(gl.VERTEX_SHADER, vs);
        const fragment = this.createShader(gl.FRAGMENT_SHADER, fs);
        gl.attachShader(prog, vertex);
        gl.attachShader(prog, fragment);
        gl.linkProgram(prog);
        // Only flagged for deletion: they are freed along with the program
        gl.deleteShader(vertex);
        gl.deleteShader(fragment);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            const log = gl.getProgramInfoLog(prog);
            gl.deleteProgram(prog);
            throw new Error(log);
        }
        return prog;
    }

    createQuadBuffer(quads) {
        const {gl} = this;
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(quads), gl.STATIC_DRAW);
        return buf;
    }

    /**
     * An empty texture with a framebuffer attached, so a draw can render into it.
     * @param {number} width
     * @param {number} height
     */
    createRenderTarget(width, height) {
        const {gl} = this;
        const texture = this.createTexture(null, false, width, height);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return {texture, framebuffer, width, height};
    }

    /** Resizes a render target's texture if needed (its contents are discarded). */
    resizeRenderTarget(target, width, height) {
        if (target.width === width && target.height === height) return;
        const {gl} = this;
        gl.bindTexture(gl.TEXTURE_2D, target.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        target.width = width;
        target.height = height;
    }


    /**
     * Sets up everything needed to draw a fullscreen quad through a shader:
     * program, quad geometry, and the input texture.
     */
    createImageFilter(vs, fs) {
        const {gl} = this;

        this.program = this.createProgram(vs, fs);

        // Two triangles covering clip space [-1, 1]
        this.quadBuffer = this.createQuadBuffer([
            -1, -1,   1, -1,  -1,  1,
            -1,  1,   1, -1,   1,  1,
        ]);
        this.locs.position = gl.getAttribLocation(this.program, "a_position");

        // In WebGL2, keep the vertex setup in a vertex array object of our own, so
        // drawing never changes vertex state that other users of the context rely on.
        if (this.isWebGL2) {
            this.vao = gl.createVertexArray();
            gl.bindVertexArray(this.vao);
            gl.enableVertexAttribArray(this.locs.position);
            gl.vertexAttribPointer(this.locs.position, 2, gl.FLOAT, false, 0, 0);
            gl.bindVertexArray(null);
        }

        // Common uniforms every filter can use
        this.locs.image = gl.getUniformLocation(this.program, "u_image");
        this.locs.resolution = gl.getUniformLocation(this.program, "u_resolution");
        this.locs.pass = gl.getUniformLocation(this.program, "u_pass");

        // Input texture, re-uploaded on each apply()
        this.texture = this.createTexture();
    }

    
}

class ImageFilter extends WebGLHelper {
    /**
     * @param {HTMLCanvasElement | WebGLRenderingContext | WebGL2RenderingContext} target
     *   a canvas to create a context of its own on, or an existing context to share
     *   (e.g. MediaPipe's, to read its textures directly). When shared, the result is
     *   drawn to that context's canvas and GL state is restored after each use.
     */
    constructor(target = document.createElement("canvas")) {
        const shared = typeof target.getContext !== "function";
        super(shared ? target : target.getContext("webgl", { premultipliedAlpha: false }));
        this.shared = shared;
        this.canvas = this.gl.canvas;

        // Use this.constructor so subclasses can override the static shader getters
        this.preserveState(() => {
            this.createImageFilter(this.constructor.VERTEX_SHADER, this.constructor.FRAGMENT_SHADER);
        });

        // How many times the shader runs; each pass reads the previous pass's output
        this.passes = this.constructor.PASSES;
        // Intermediate targets; passes ping-pong between at most two of them
        this.targets = [];
    }

    /** Number of passes. Subclasses override this, or set this.passes on an instance. */
    static get PASSES() { return 1; }

    /**
     * Hook for subclasses to set their own uniforms before each pass.
     * u_pass is already set when this runs.
     * @param {WebGLRenderingContext} gl
     * @param {WebGLProgram} program
     * @param {number} pass  0-based index of the pass about to be drawn
     */
    setUniforms(gl, program, pass) {}

    /**
     * Runs the filter on an image (or video/canvas) and draws the result to this.canvas.
     * @param {TexImageSource} image
     */
    apply(image) {
        return this.preserveState(() => this.#draw(image));
    }

    /** @param {TexImageSource} image */
    #draw(image) {
        const {gl, canvas} = this;

        const width = image.videoWidth || image.naturalWidth || image.width;
        const height = image.videoHeight || image.naturalHeight || image.height;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;

        gl.viewport(0, 0, width, height);
        gl.useProgram(this.program);

        // Geometry
        if (this.vao) {
            gl.bindVertexArray(this.vao);
        } else {
            gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
            gl.enableVertexAttribArray(this.locs.position);
            gl.vertexAttribPointer(this.locs.position, 2, gl.FLOAT, false, 0, 0);
        }

        // Upload the image into the input texture. Flipping on upload stores it
        // bottom-up, the same way GL stores what it renders into a framebuffer,
        // so the source and intermediate textures share one orientation.
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);

        gl.uniform1i(this.locs.image, 0);
        gl.uniform2f(this.locs.resolution, width, height);

        // Every pass but the last renders into an intermediate target
        const targetCount = Math.min(this.passes - 1, 2);
        for (let i = 0; i < targetCount; i++) {
            if (this.targets[i]) this.resizeRenderTarget(this.targets[i], width, height);
            else this.targets[i] = this.createRenderTarget(width, height);
        }

        let input = this.texture;
        for (let pass = 0; pass < this.passes; pass++) {
            const target = pass === this.passes - 1 ? null : this.targets[pass % 2];

            gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.framebuffer : null);
            gl.bindTexture(gl.TEXTURE_2D, input);
            gl.uniform1i(this.locs.pass, pass);
            this.setUniforms(gl, this.program, pass);
            gl.drawArrays(gl.TRIANGLES, 0, 6);

            if (target) input = target.texture;
        }

        return canvas;
    }

    static get VERTEX_SHADER() {return `
        attribute vec2 a_position;
        varying vec2 v_texCoord;
        void main() {
            // Clip space [-1, 1] -> texture space [0, 1]. No flip needed here:
            // apply() uploads the source flipped, so every texture is bottom-up.
            v_texCoord = a_position * 0.5 + 0.5;
            gl_Position = vec4(a_position, 0.0, 1.0);
        }`
    }

    // Default: pass the image through unchanged
    static get FRAGMENT_SHADER() {return `
        precision mediump float;
        uniform sampler2D u_image;
        varying vec2 v_texCoord;
        void main() {
            gl_FragColor = texture2D(u_image, v_texCoord);
        }`
    }
}



class BrightenFilter extends ImageFilter {
    constructor(canvas, amount = 0.2) {
        super(canvas);
        this.amount = amount;
        this.locs.amount = this.gl.getUniformLocation(this.program, "u_amount");
    }

    setUniforms(gl) {
        gl.uniform1f(this.locs.amount, this.amount);
    }

    static get FRAGMENT_SHADER() {return `
        precision mediump float;
        uniform sampler2D u_image;
        uniform float u_amount;
        varying vec2 v_texCoord;
        void main() {
            vec4 c = texture2D(u_image, v_texCoord);
            gl_FragColor = vec4(clamp(c.rgb + u_amount, 0.0, 1.0), c.a);
        }`
    }
}



class SmallBlur extends ImageFilter {
    static get SIZE() { return 16; }
    static get FRAGMENT_SHADER() {return `
        #define SIZE ${this.SIZE}
        precision mediump float;
        uniform sampler2D u_image;
        uniform vec2 u_resolution;
        varying vec2 v_texCoord;
        vec2 px = 1.0 / u_resolution;

        float s = float(SIZE);
        float d = 2.0 / s;
        float gaussian(int i) {
            float x = float(i) * d;
            return d * exp(-(x * x)) / 1.77245;
        }

        void main() {
            
            vec3 sum = vec3(0.0);
            float count = 0.0;

            vec4 color = texture2D(u_image, v_texCoord);
            if (color.a > 0.0) {
                for (int i = -SIZE; i <= SIZE; i++) {
                    for (int j = -SIZE; j <= SIZE; j++) {
                        vec2 offset = vec2(float(i) * px.x, float(j) * px.y);
                        vec4 c = texture2D(u_image, v_texCoord + offset);
                        if (c.a > 0.0) {
                            float w = gaussian(i) * gaussian(j);
                            count += w;
                            sum += c.rgb * w;
                        }
                    }
                }
                sum = sum / count;
                gl_FragColor = vec4(sum, 1.0);
            } else {
                gl_FragColor = vec4(0.0);
            }
        }`
    }
}




class MutliPassBlur extends ImageFilter {
    /**
     * @param {HTMLCanvasElement | WebGLRenderingContext | WebGL2RenderingContext} target  see ImageFilter
     * @param {TexImageSource} [maskImage]  optional; without one, everything is blurred
     * @param {1|-1} [polarity]  1: the mask is white on what stays sharp; -1: white on what is blurred
     */
    constructor(target, maskImage = null, polarity = 1) {
        super(target);
        this.polarity = polarity;
        this.threshold = 0.5;
        this.threshband = 0.8;
        this.locs.direction = this.gl.getUniformLocation(this.program, "u_direction");
        this.locs.polarity = this.gl.getUniformLocation(this.program, "u_polarity");
        this.locs.mask = this.gl.getUniformLocation(this.program, "u_mask");
        this.locs.maskFlipY = this.gl.getUniformLocation(this.program, "u_maskFlipY");
        this.locs.threshold = this.gl.getUniformLocation(this.program, "u_threshold");
        this.locs.threshband = this.gl.getUniformLocation(this.program, "u_threshband");
        this.locs.original = this.gl.getUniformLocation(this.program, "u_original");
        this.maskTex = this.preserveState(() => this.createTexture(maskImage, true));

        /** @type {WebGLTexture|null} a texture owned elsewhere, used in place of maskTex */
        this.externalMask = null;
        /** True when the external mask's first row is the top of the image */
        this.externalMaskTopFirst = false;
    }

    /**
     * Replaces the mask with one uploaded into this filter's own texture.
     * @param {TexImageSource | {data: Uint8Array|Uint8ClampedArray, width: number, height: number}} mask
     *   an image/canvas/video, or raw values with one byte per pixel (0-255), top row first
     */
    setMask(mask) {
        this.externalMask = null;
        this.preserveState(() => {
            const {gl} = this;
            gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
            // Same orientation as the input image (see apply)
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            if (mask.data) {
                // Rows of 1-byte pixels aren't 4-byte aligned unless the width happens to be
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, mask.width, mask.height, 0,
                              gl.LUMINANCE, gl.UNSIGNED_BYTE, mask.data);
            } else {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
            }
        });
    }

    /**
     * Uses a texture that already lives in this filter's context as the mask, without
     * copying it, e.g. a MediaPipe mask when sharing MediaPipe's context. Only its red
     * channel is read. It must stay valid until apply() has run.
     * @param {WebGLTexture} texture
     * @param {boolean} [topRowFirst=true]  true when the texture's first row is the top of
     *   the image (as with MediaPipe masks); false if it is stored bottom-up like ours
     */
    setMaskTexture(texture, topRowFirst = true) {
        this.externalMask = texture;
        this.externalMaskTopFirst = topRowFirst;
    }

    setUniforms(gl, program, pass) {
        let dir = pass === 0 ? [1,0] : [0,1];
        gl.uniform2fv(this.locs.direction, dir);
        gl.uniform1i(this.locs.polarity, this.polarity);
        gl.uniform1f(this.locs.threshold, this.threshold);
        gl.uniform1f(this.locs.threshband, this.threshband);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.externalMask ?? this.maskTex);
        gl.uniform1i(this.locs.mask, 1);   // the unit number, not the texture
        gl.uniform1i(this.locs.maskFlipY, this.externalMask && this.externalMaskTopFirst ? 1 : 0);
        gl.activeTexture(gl.TEXTURE0);      // apply() binds each pass's input to unit 0

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.uniform1i(this.locs.original, 2);
        gl.activeTexture(gl.TEXTURE0);
    }

    dispose() {
        this.gl?.deleteTexture(this.maskTex);
        this.externalMask = null;
        super.dispose();
    }

   
   
    static get PASSES() { return 2; }
    static get SIZE() { return 16; }
    static get FRAGMENT_SHADER() {return `
        #define SIZE ${this.SIZE}
        precision mediump float;

        uniform sampler2D u_image;
        uniform int u_pass;
        uniform vec2 u_direction;
        uniform vec2 u_resolution;
        varying vec2 v_texCoord;
        uniform float u_threshold;
        uniform float u_threshband;
        uniform int u_polarity;
        uniform sampler2D u_original;

        vec2 px = 1.0 / u_resolution;
        uniform sampler2D u_mask;
        uniform bool u_maskFlipY;

        // Our textures are stored bottom-up; an external mask may be stored top-down
        float sampleMask(vec2 uv) {
            vec4 c = texture2D(u_mask, u_maskFlipY ? vec2(uv.x, 1.0 - uv.y) : uv);
            return u_polarity == 1 ?  1.0 - c.r : c.r;
        }

        float s = float(SIZE);
        float d = 2.0 / s;
        float gaussian(int i) {
            float x = float(i) * d;
            return d * exp(-(x * x)) / 1.77245;
        }
        
        bool thres(float v) {
            return v > (u_threshold - u_threshband/2.0);
        }


        void main() {
            vec3 sum = vec3(0.0);
            float wsum = 0.0;
            

            for (int i = -SIZE; i <= SIZE; i++) {
                vec2 offset = px * u_direction * float(i);
                vec4 c = texture2D(u_image, v_texCoord + offset);

                if (u_pass == 1 || thres(sampleMask(v_texCoord + offset))) {
                    float w = gaussian(i);
                    // Pass 0: the weight. Pass 1: blur pass 0's weight totals (in alpha) with the same weights as the colour.
                    wsum += u_pass == 0 ? w : c.a * w;
                    sum += c.rgb * w;
                }
            }

            if (u_pass == 0) {
                gl_FragColor = vec4(sum, wsum);

            } else {
                float m = sampleMask(v_texCoord);
                vec4 orig = texture2D(u_original, v_texCoord);
                if (thres(m)) {
                    float fade = (m - (u_threshold - u_threshband/2.0)) / u_threshband;
                    fade = clamp(fade, 0.0, 1.0);
                    vec4 blur = vec4(sum/wsum, 1.0);
                    gl_FragColor = mix(orig, blur, fade);
                } else {
                    gl_FragColor = orig;
                }
            }
        

           
        }`
    }

    /**
     * @param {number} size  kernel half-width in pixels
     * @param {HTMLCanvasElement | WebGLRenderingContext | WebGL2RenderingContext} target  see ImageFilter
     * @param {TexImageSource} [mask]
     */
    static getBlurFilter(size, target, mask = null) {
        class BF extends MutliPassBlur {
            static get SIZE() { return size; }
        }
        return new BF(target, mask);
    }
}


export { MutliPassBlur, SmallBlur, ImageFilter, WebGLHelper };