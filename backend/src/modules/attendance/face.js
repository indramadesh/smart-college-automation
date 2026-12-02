// Face descriptor helpers. Descriptors are 128-d vectors from face-api.js FaceRecognitionNet.
const DIM = 128;

function isDescriptor(v) {
    return Array.isArray(v) && v.length === DIM && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) < 2);
}

function distance(a, b) {
    let sum = 0;
    for (let i = 0; i < DIM; i++) {
        const d = a[i] - b[i];
        sum += d * d;
    }
    return Math.sqrt(sum);
}

function mean(descriptors) {
    const out = new Array(DIM).fill(0);
    for (const d of descriptors) for (let i = 0; i < DIM; i++) out[i] += d[i];
    return out.map((v) => v / descriptors.length);
}

/** Largest pairwise distance between samples: large values mean the samples are not the same person. */
function maxPairwise(descriptors) {
    let max = 0;
    for (let i = 0; i < descriptors.length; i++)
        for (let j = i + 1; j < descriptors.length; j++) max = Math.max(max, distance(descriptors[i], descriptors[j]));
    return max;
}

module.exports = { DIM, isDescriptor, distance, mean, maxPairwise };
