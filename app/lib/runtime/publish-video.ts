/**
 * Client helpers for the optional preview video in the publish box.
 *
 * Videos are compressed in the browser to fit Appwrite's per-file bucket
 * limit, uploaded through Studio's server route (the Appwrite key never enters
 * the browser), then linked to the published game document.
 */

export const MAX_PUBLISH_VIDEO_BYTES = 9_000_000;
const OPTIMIZE_VIDEO_ABOVE_BYTES = 7_500_000;
const COMPRESSED_TARGET_BYTES = 8_200_000;
const MAX_PUBLISH_VIDEO_SECONDS = 60;

export type PreparedPublishVideo = {
  file: File;
  duration: number;
  width: number;
  height: number;
  compressed: boolean;
  bytes: number;
};

export type UploadedPublishVideo = {
  fileId: string;
  url: string;
  size: number;
};

export type AttachPublishVideoResult = {
  success: boolean;
  linked: boolean;
  gameId?: string;
  warning?: string;
};

type VideoLike = HTMLVideoElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

function waitForVideoMetadata(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Could not read that video. Use an MP4 or WebM clip.'));
    };
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
    };

    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('error', onError);
    video.load();
  });
}

function chooseRecorderMime(): string {
  const options = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4',
  ];

  if (typeof MediaRecorder !== 'undefined') {
    for (const option of options) {
      try {
        if (MediaRecorder.isTypeSupported(option)) {
          return option;
        }
      } catch {}
    }
  }

  return '';
}

async function compressVideo(
  file: File,
  duration: number,
  sourceWidth: number,
  sourceHeight: number,
  onStatus?: (message: string) => void,
): Promise<File> {
  if (typeof MediaRecorder === 'undefined' || typeof HTMLCanvasElement === 'undefined' || !(HTMLCanvasElement.prototype as any).captureStream) {
    throw new Error('This browser cannot compress the video. Choose a clip smaller than 7 MB.');
  }

  const mimeType = chooseRecorderMime();

  if (!mimeType) {
    throw new Error('This browser cannot compress the video. Choose a clip smaller than 7 MB.');
  }

  const maxWidth = 960;
  const maxHeight = 540;
  const scale = Math.min(1, maxWidth / Math.max(1, sourceWidth), maxHeight / Math.max(1, sourceHeight));
  const width = Math.max(2, Math.round(sourceWidth * scale / 2) * 2);
  const height = Math.max(2, Math.round(sourceHeight * scale / 2) * 2);

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video') as VideoLike;
  video.src = objectUrl;
  video.preload = 'auto';
  video.playsInline = true;
  video.muted = false;
  video.volume = 0;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');

  if (!context) {
    URL.revokeObjectURL(objectUrl);
    throw new Error('This browser could not prepare the video canvas.');
  }

  try {
    await waitForVideoMetadata(video);

    const canvasStream = canvas.captureStream(30);
    const combined = new MediaStream();

    for (const track of canvasStream.getVideoTracks()) {
      combined.addTrack(track);
    }

    let hasAudio = false;

    try {
      const source = typeof video.captureStream === 'function'
        ? video.captureStream()
        : typeof video.mozCaptureStream === 'function'
          ? video.mozCaptureStream()
          : null;
      const audioTracks = source?.getAudioTracks?.() || [];

      for (const track of audioTracks) {
        combined.addTrack(track);
        hasAudio = true;
      }
    } catch {}

    const audioBitsPerSecond = hasAudio ? 96_000 : 0;
    const estimatedVideoBits = Math.floor(((COMPRESSED_TARGET_BYTES * 8) / Math.max(1, duration)) * 0.86);
    const videoBitsPerSecond = Math.max(380_000, Math.min(2_500_000, estimatedVideoBits - audioBitsPerSecond));

    const recorder = new MediaRecorder(combined, {
      mimeType,
      videoBitsPerSecond,
      ...(hasAudio ? { audioBitsPerSecond } : {}),
    });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    const finished = new Promise<Blob>((resolve, reject) => {
      recorder.onerror = () => reject(new Error('The browser could not compress this video.'));
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType.split(';')[0] }));
    });

    let stopped = false;
    let frameHandle = 0;
    const stopRecorder = () => {
      if (stopped) {
        return;
      }

      stopped = true;
      cancelAnimationFrame(frameHandle);
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      } catch {}
    };

    const drawFrame = () => {
      if (stopped) {
        return;
      }

      context.drawImage(video, 0, 0, width, height);
      const progress = duration > 0 ? Math.min(99, Math.round((video.currentTime / duration) * 100)) : 0;
      onStatus?.(`Compressing your video… ${progress}%`);

      if (video.ended) {
        stopRecorder();
        return;
      }

      frameHandle = requestAnimationFrame(drawFrame);
    };

    recorder.start(1000);
    await video.play();
    frameHandle = requestAnimationFrame(drawFrame);

    await new Promise<void>((resolve) => {
      let done = false;
      let guard = 0;
      const finishWaiting = () => {
        if (done) return;
        done = true;
        window.clearTimeout(guard);
        video.removeEventListener('ended', onEnded);
        resolve();
      };
      const onEnded = () => finishWaiting();

      video.addEventListener('ended', onEnded, { once: true });
      guard = window.setTimeout(finishWaiting, Math.max(15_000, duration * 1000 + 15_000));
      finished.then(finishWaiting, finishWaiting);
    });

    stopRecorder();
    const blob = await finished;
    combined.getTracks().forEach((track) => track.stop());
    canvasStream.getTracks().forEach((track) => track.stop());

    if (!blob || blob.size === 0) {
      throw new Error('This browser produced an empty video. Try a different clip.');
    }

    if (blob.size > MAX_PUBLISH_VIDEO_BYTES) {
      throw new Error(
        `The video is still ${(blob.size / 1_000_000).toFixed(1)} MB after compression. Use a clip shorter than 60 seconds or smaller than 7 MB.`,
      );
    }

    const extension = mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'gameplay-preview';
    return new File([blob], `${baseName}-preview.${extension}`, { type: mimeType.split(';')[0] });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function prepareUploadedVideo(
  file: File,
  onStatus?: (message: string) => void,
): Promise<PreparedPublishVideo> {
  const type = (file.type || '').toLowerCase();
  const extension = (file.name.split('.').pop() || '').toLowerCase();
  const isVideo = type === 'video/mp4' || type === 'video/webm' || type === 'video/ogg' || type === 'video/quicktime' || ['mp4', 'webm', 'ogg', 'mov'].includes(extension);

  if (!isVideo) {
    throw new Error('Choose an MP4 or WebM video.');
  }

  if (!file.size) {
    throw new Error('That video file is empty.');
  }

  if (file.size > 150 * 1024 * 1024) {
    throw new Error('That video is larger than 150 MB. Use a short gameplay clip.');
  }

  onStatus?.('Checking your video…');

  const objectUrl = URL.createObjectURL(file);
  const probe = document.createElement('video');
  probe.preload = 'metadata';
  probe.src = objectUrl;
  let duration = 0;
  let width = 0;
  let height = 0;

  try {
    await waitForVideoMetadata(probe);
    duration = Number.isFinite(probe.duration) ? probe.duration : 0;
    width = probe.videoWidth || 0;
    height = probe.videoHeight || 0;
  } finally {
    probe.src = '';
    URL.revokeObjectURL(objectUrl);
  }

  if (duration > MAX_PUBLISH_VIDEO_SECONDS + 0.5) {
    throw new Error(`Preview videos must be ${MAX_PUBLISH_VIDEO_SECONDS} seconds or shorter.`);
  }

  if (file.size <= OPTIMIZE_VIDEO_ABOVE_BYTES) {
    return { file, duration, width, height, compressed: false, bytes: file.size };
  }

  onStatus?.('Compressing your video to fit the upload limit…');
  const compressed = await compressVideo(file, duration, width, height, onStatus);

  return {
    file: compressed,
    duration,
    width,
    height,
    compressed: true,
    bytes: compressed.size,
  };
}

async function readJsonError(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as { error?: string };
    return data.error || fallback;
  } catch {
    return fallback;
  }
}

export async function uploadPublishVideo(file: File): Promise<UploadedPublishVideo> {
  const form = new FormData();
  form.append('video', file, file.name || 'gameplay-preview.webm');

  const response = await fetch('/api/publish-video', {
    method: 'POST',
    body: form,
  });

  if (!response.ok) {
    throw new Error(await readJsonError(response, `Video upload failed (HTTP ${response.status}).`));
  }

  const data = (await response.json()) as { success?: boolean; fileId?: string; url?: string; size?: number };

  if (!data.success || !data.fileId) {
    throw new Error('The video upload did not return a file id.');
  }

  return { fileId: data.fileId, url: data.url || '', size: data.size || file.size };
}

export async function attachPublishVideo(input: {
  videoFileId: string;
  gameId?: string;
  title?: string;
  creatorId?: string;
  since?: number;
}): Promise<AttachPublishVideoResult> {
  const response = await fetch('/api/publish-video', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ intent: 'attach', ...input }),
  });

  if (!response.ok) {
    throw new Error(await readJsonError(response, `Could not link the video (HTTP ${response.status}).`));
  }

  return (await response.json()) as AttachPublishVideoResult;
}
