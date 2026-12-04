import assert from "node:assert/strict";
import test from "node:test";
import { cameraConstraints, createCameraFilterPipeline, liveCameraFilterValue, switchCameraTrack } from "./liveCamera.js";

test("live beauty filters are explicit, bounded visual effects with a safe original default", () => {
  assert.equal(liveCameraFilterValue("original"), "none");
  assert.match(liveCameraFilterValue("soft"), /blur\(0\.25px\)/);
  assert.match(liveCameraFilterValue("glow"), /brightness\(/);
  assert.equal(liveCameraFilterValue("unknown"), "none");
});

test("filtered camera pipeline draws a size-preserving frame, can change filters and camera, and cleans up", async () => {
  const previousCanvasType = globalThis.HTMLCanvasElement;
  globalThis.HTMLCanvasElement = class HTMLCanvasElement {};
  const callbacks = new Map();
  const calls = [];
  let filterAtDraw = "";
  let frameId = 0;
  const context = {
    filter: "none",
    fillStyle: "",
    fillRect: (...args) => calls.push(["fill", ...args]),
    drawImage: (...args) => { filterAtDraw = context.filter; calls.push(["draw", ...args]); },
  };
  const outputTrack = { stop: () => calls.push(["track-stop"]) };
  const video = {
    readyState: 2,
    videoWidth: 480,
    videoHeight: 640,
    addEventListener() {},
    removeEventListener() {},
    play: async () => {},
    pause: () => calls.push(["pause"]),
  };
  const canvas = {
    getContext: () => context,
    captureStream: (fps) => {
      calls.push(["capture", fps]);
      return { getVideoTracks: () => [outputTrack], getTracks: () => [outputTrack] };
    },
  };
  const mediaStreamFactory = (tracks) => ({ getVideoTracks: () => tracks, tracks });
  const documentRef = { createElement: (name) => name === "video" ? video : canvas };

  try {
    const pipeline = await createCameraFilterPipeline({ readyState: "live", getSettings: () => ({ width: 480, height: 640 }) }, {
      filter: "soft",
      documentRef,
      mediaStreamFactory,
      requestFrame: (callback) => { const id = ++frameId; callbacks.set(id, callback); return id; },
      cancelFrame: (id) => callbacks.delete(id),
    });
    assert.equal(pipeline.track, outputTrack);
    assert.equal(pipeline.filtersAvailable, true);
    assert.equal(canvas.width, 480);
    assert.equal(canvas.height, 640);
    assert.equal(context.filter, "none");
    pipeline.setFilter("glow");
    const drawFrame = [...callbacks.values()][0];
    drawFrame(100);
    assert.equal(filterAtDraw, liveCameraFilterValue("glow"));
    assert.equal(context.filter, "none");
    assert.ok(calls.some(([kind]) => kind === "draw"));
    const replacement = { readyState: "live" };
    await pipeline.replaceSource(replacement);
    assert.deepEqual(video.srcObject.tracks, [replacement]);
    pipeline.stop();
    assert.ok(calls.some(([kind]) => kind === "track-stop"));
    assert.equal(video.srcObject, null);
  } finally {
    if (previousCanvasType === undefined) delete globalThis.HTMLCanvasElement;
    else globalThis.HTMLCanvasElement = previousCanvasType;
  }
});

test("camera capture requests portrait framing without forcing a crop or digital zoom", () => {
  assert.deepEqual(cameraConstraints("user", { audio: true }), {
    video: {
      facingMode: { ideal: "user" },
      width: { ideal: 720 },
      height: { ideal: 1280 },
      frameRate: { ideal: 24, max: 24 },
    },
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  assert.deepEqual(cameraConstraints("environment", { exact: true }).video.facingMode, { exact: "environment" });
});

test("camera switch replaces the published track before stopping the old camera", async () => {
  const calls = [];
  const previousTrack = { stop: () => calls.push("stop-old") };
  const nextTrack = { readyState: "live", stop: () => calls.push("stop-new") };
  const captured = { getVideoTracks: () => [nextTrack], getTracks: () => [nextTrack] };
  const result = await switchCameraTrack({
    acquire: async (constraints) => { calls.push(constraints.video.facingMode); return captured; },
    facingMode: "environment",
    replace: async (track) => { assert.equal(track, nextTrack); calls.push("replace"); },
    previousTrack,
  });
  assert.equal(result.captured, captured);
  assert.deepEqual(calls, [{ exact: "environment" }, "replace", "stop-old"]);
});

test("failed track replacement stops the newly opened camera and keeps old track alive", async () => {
  let oldTrackStopped = false;
  let newTrackStopped = false;
  const nextTrack = { readyState: "live", stop: () => { newTrackStopped = true; } };
  const previousTrack = { stop: () => { oldTrackStopped = true; } };
  const captured = { getVideoTracks: () => [nextTrack], getTracks: () => [nextTrack] };
  await assert.rejects(switchCameraTrack({
    acquire: async () => captured,
    facingMode: "user",
    replace: async () => { throw new Error("replace failed"); },
    previousTrack,
  }), /replace failed/);
  assert.equal(newTrackStopped, true);
  assert.equal(oldTrackStopped, false);
});
