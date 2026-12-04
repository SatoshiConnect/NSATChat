export const LIVE_CAMERA_FILTERS = Object.freeze({
  original: "none",
  soft: "brightness(1.035) saturate(1.04) contrast(0.98) blur(0.25px)",
  glow: "brightness(1.08) saturate(1.12) contrast(1.025)",
});

export function liveCameraFilterValue(filter) {
  return LIVE_CAMERA_FILTERS[filter] || LIVE_CAMERA_FILTERS.original;
}

const CAMERA_ADJUSTMENTS = Object.freeze({
  original: { brightness: 1, saturation: 1, contrast: 1, softness: 0 },
  soft: { brightness: 1.035, saturation: 1.04, contrast: 0.98, softness: 0.18 },
  glow: { brightness: 1.08, saturation: 1.12, contrast: 1.025, softness: 0.04 },
});

function withTimeout(promise, duration, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), duration); }),
  ]).finally(() => clearTimeout(timer));
}

function createWebGLCameraRenderer(canvas, width, height) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, preserveDrawingBuffer: false });
  if (!gl) return null;
  const vertexSource = `attribute vec2 a_position;
    attribute vec2 a_uv;
    varying vec2 v_uv;
    void main() { gl_Position = vec4(a_position, 0.0, 1.0); v_uv = a_uv; }`;
  const fragmentSource = `precision mediump float;
    uniform sampler2D u_image;
    uniform vec2 u_texel;
    uniform float u_brightness;
    uniform float u_saturation;
    uniform float u_contrast;
    uniform float u_softness;
    varying vec2 v_uv;
    void main() {
      vec3 color = texture2D(u_image, v_uv).rgb;
      if (u_softness > 0.0) {
        vec3 neighbours = texture2D(u_image, v_uv + vec2(u_texel.x, 0.0)).rgb
          + texture2D(u_image, v_uv - vec2(u_texel.x, 0.0)).rgb
          + texture2D(u_image, v_uv + vec2(0.0, u_texel.y)).rgb
          + texture2D(u_image, v_uv - vec2(0.0, u_texel.y)).rgb;
        color = mix(color, neighbours * 0.25, u_softness);
      }
      color = (color - 0.5) * u_contrast + 0.5;
      float luminance = dot(color, vec3(0.299, 0.587, 0.114));
      color = mix(vec3(luminance), color, u_saturation) * u_brightness;
      gl_FragColor = vec4(color, 1.0);
    }`;
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      throw new Error("Camera filters could not be initialized.");
    }
    return shader;
  };
  const vertex = compile(gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    throw new Error("Camera filters could not be initialized.");
  }
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1, 0, 1,
    1, -1, 1, 1,
    -1, 1, 0, 0,
    1, 1, 1, 0,
  ]), gl.STATIC_DRAW);
  gl.useProgram(program);
  const position = gl.getAttribLocation(program, "a_position");
  const uv = gl.getAttribLocation(program, "a_uv");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(uv);
  gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 16, 8);
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.uniform1i(gl.getUniformLocation(program, "u_image"), 0);
  const uniforms = Object.fromEntries(["brightness", "saturation", "contrast", "softness"].map((name) => [name, gl.getUniformLocation(program, `u_${name}`)]));
  const texel = gl.getUniformLocation(program, "u_texel");

  return {
    render(video, filter) {
      const adjustments = CAMERA_ADJUSTMENTS[filter] || CAMERA_ADJUSTMENTS.original;
      gl.viewport(0, 0, width, height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      gl.uniform2f(texel, 1 / Math.max(1, video.videoWidth), 1 / Math.max(1, video.videoHeight));
      gl.uniform1f(uniforms.brightness, adjustments.brightness);
      gl.uniform1f(uniforms.saturation, adjustments.saturation);
      gl.uniform1f(uniforms.contrast, adjustments.contrast);
      gl.uniform1f(uniforms.softness, adjustments.softness);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    dispose() {
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}

/** Create a lightweight canvas track so the selected filter is included in the live broadcast. */
export async function createCameraFilterPipeline(sourceTrack, {
  filter = "original",
  fps = 24,
  documentRef = globalThis.document,
  mediaStreamFactory = (tracks) => new MediaStream(tracks),
  requestFrame = (callback) => requestAnimationFrame(callback),
  cancelFrame = (id) => cancelAnimationFrame(id),
} = {}) {
  if (!sourceTrack || sourceTrack.readyState === "ended") throw new Error("The camera track is not active.");
  if (!documentRef?.createElement || typeof HTMLCanvasElement === "undefined") throw new Error("Camera filters are not available in this browser.");

  const video = documentRef.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = mediaStreamFactory([sourceTrack]);
  try {
    await new Promise((resolve, reject) => {
      if (video.readyState >= 1 && video.videoWidth) return resolve();
      const onReady = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error("The camera preview could not be started.")); };
      const timeout = setTimeout(() => { cleanup(); reject(new Error("The camera has not produced a video frame yet. Try again.")); }, 8000);
      const cleanup = () => {
        clearTimeout(timeout);
        video.removeEventListener("loadedmetadata", onReady);
        video.removeEventListener("error", onError);
      };
      video.addEventListener("loadedmetadata", onReady, { once: true });
      video.addEventListener("error", onError, { once: true });
    });
    await withTimeout(video.play(), 8000, "The camera preview did not start in time.");
  } catch (error) {
    video.srcObject = null;
    throw error;
  }

  const settings = sourceTrack.getSettings?.() || {};
  const sourceWidth = video.videoWidth || settings.width || 720;
  const sourceHeight = video.videoHeight || settings.height || 1280;
  const scale = Math.min(1, 1280 / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  let canvas = documentRef.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  let context = canvas.getContext("2d", { alpha: false });
  let webglRenderer = null;
  if (!context || !("filter" in context)) {
    canvas = documentRef.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    try { webglRenderer = createWebGLCameraRenderer(canvas, width, height); }
    catch { webglRenderer = null; }
    context = null;
  }
  if ((!context && !webglRenderer) || typeof canvas.captureStream !== "function") {
    video.srcObject = null;
    throw new Error("Camera filters are not available in this browser.");
  }

  const output = canvas.captureStream(fps);
  const outputTrack = output.getVideoTracks()[0];
  if (!outputTrack) {
    output.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    throw new Error("The filtered camera did not provide a video track.");
  }
  let selectedFilterName = Object.hasOwn(CAMERA_ADJUSTMENTS, filter) ? filter : "original";
  let selectedFilter = liveCameraFilterValue(selectedFilterName);
  let frameId = 0;
  let stopped = false;
  let lastDrawAt = 0;
  const draw = (timestamp) => {
    if (stopped) return;
    frameId = requestFrame(draw);
    if (timestamp - lastDrawAt < 1000 / fps || video.readyState < 2) return;
    lastDrawAt = timestamp;
    if (webglRenderer) {
      webglRenderer.render(video, selectedFilterName);
    } else {
      context.filter = selectedFilter;
      context.fillStyle = "#000";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const fit = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const drawWidth = video.videoWidth * fit;
      const drawHeight = video.videoHeight * fit;
      context.drawImage(video, (canvas.width - drawWidth) / 2, (canvas.height - drawHeight) / 2, drawWidth, drawHeight);
      context.filter = "none";
    }
  };
  frameId = requestFrame(draw);

  return {
    track: outputTrack,
    filtersAvailable: Boolean(context || webglRenderer),
    setFilter(nextFilter) {
      selectedFilterName = Object.hasOwn(CAMERA_ADJUSTMENTS, nextFilter) ? nextFilter : "original";
      selectedFilter = liveCameraFilterValue(selectedFilterName);
    },
    async replaceSource(nextTrack) {
      if (stopped) throw new Error("The camera filter pipeline has stopped.");
      video.srcObject = mediaStreamFactory([nextTrack]);
      await withTimeout(video.play(), 8000, "The selected camera did not start producing video.");
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cancelFrame(frameId);
      output.getTracks().forEach((track) => track.stop());
      webglRenderer?.dispose();
      video.pause();
      video.srcObject = null;
    },
  };
}

export function cameraConstraints(facingMode, { audio = false, exact = false } = {}) {
  return {
    video: {
      facingMode: exact ? { exact: facingMode } : { ideal: facingMode },
      width: { ideal: 720 },
      height: { ideal: 1280 },
      frameRate: { ideal: 24, max: 24 },
    },
    audio: audio ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true } : false,
  };
}

export async function switchCameraTrack({ acquire, facingMode, replace, previousTrack }) {
  const captured = await acquire(cameraConstraints(facingMode, { exact: true }));
  const nextTrack = captured.getVideoTracks()[0];
  if (!nextTrack || nextTrack.readyState === "ended") {
    captured.getTracks().forEach((track) => track.stop());
    throw new Error("The selected camera did not provide a video track.");
  }

  try {
    await replace(nextTrack);
  } catch (error) {
    captured.getTracks().forEach((track) => track.stop());
    throw error;
  }

  previousTrack?.stop();
  return { captured, nextTrack };
}
