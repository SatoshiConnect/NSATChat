import assert from "node:assert/strict";
import test from "node:test";
import { cameraConstraints, switchCameraTrack } from "./liveCamera.js";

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
