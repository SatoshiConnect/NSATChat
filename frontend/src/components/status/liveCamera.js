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
