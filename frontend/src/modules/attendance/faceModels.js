// face-api.js pipeline (PRD 4: TinyFaceDetector + FaceLandmark68Net + FaceRecognitionNet -> 128-d descriptor).
// Models are served from /public/models and loaded once per page session.
import * as faceapi from "face-api.js";

let loading = null;

export function loadFaceModels() {
    if (!loading) {
        loading = Promise.all([
            faceapi.nets.tinyFaceDetector.loadFromUri("/models"),
            faceapi.nets.faceLandmark68Net.loadFromUri("/models"),
            faceapi.nets.faceRecognitionNet.loadFromUri("/models"),
        ]).catch((err) => {
            loading = null;
            throw err;
        });
    }
    return loading;
}

const detectorOptions = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });

/**
 * Detect exactly one face. Returns { descriptor:number[], score, box } or a { problem } explaining why not.
 */
export async function detectFace(video) {
    const all = await faceapi.detectAllFaces(video, detectorOptions);
    if (all.length === 0) return { problem: "No face detected — look straight at the camera." };
    if (all.length > 1) return { problem: "More than one face detected — only you should be in the frame." };
    const det = await faceapi.detectSingleFace(video, detectorOptions).withFaceLandmarks().withFaceDescriptor();
    if (!det) return { problem: "Face not clear — hold still in good light." };
    const { box } = det.detection;
    const minSide = Math.min(video.videoWidth, video.videoHeight);
    if (box.width < minSide * 0.2) return { problem: "Move closer to the camera." };
    return { descriptor: Array.from(det.descriptor), score: det.detection.score, box };
}

/** Start a camera stream on a <video>. facingMode: 'user' (selfie) or 'environment'. */
export async function startCamera(video, facingMode = "user") {
    if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera is not available. Use HTTPS (or localhost) and a modern browser.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode, width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
    });
    video.srcObject = stream;
    await video.play().catch(() => {});
    await new Promise((resolve) => {
        if (video.readyState >= 2) resolve();
        else video.onloadeddata = () => resolve();
    });
    return stream;
}

export function stopCamera(video) {
    const stream = video?.srcObject;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (video) video.srcObject = null;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
