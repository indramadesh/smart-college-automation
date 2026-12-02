import { useEffect, useRef, useState } from "react";
import * as faceapi from "face-api.js";

function euclideanDistance(a, b) {

    let sum = 0;

    for (let i = 0; i < a.length; i++) {

        const diff = a[i] - b[i];

        sum += diff * diff;
    }

    return Math.sqrt(sum);
}

function FaceTest() {

    const videoRef = useRef(null);
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {

        const loadModels = async () => {

            await faceapi.nets.tinyFaceDetector.loadFromUri("/models");
            await faceapi.nets.faceLandmark68Net.loadFromUri("/models");
            await faceapi.nets.faceRecognitionNet.loadFromUri("/models");

            console.log("ALL MODELS LOADED");

            setLoaded(true);
        };

        loadModels();

    }, []);

    const startCamera = async () => {

        const stream =
            await navigator.mediaDevices.getUserMedia({
                video: true
            });

        videoRef.current.srcObject = stream;
    };

    const detectFace = async () => {

    const detection =
        await faceapi
            .detectSingleFace(
                videoRef.current,
                new faceapi.TinyFaceDetectorOptions()
            )
            .withFaceLandmarks()
            .withFaceDescriptor();

    if (!detection) {
        alert("No Face Found");
        return;
    }

    const currentEmbedding =
        Array.from(
            detection.descriptor
        );

    const token =
        localStorage.getItem("token");

    const response =
        await fetch(
            "http://localhost:5000/my-face",
            {
                headers: {
                    Authorization:
                        `Bearer ${token}`
                }
            }
        );

    const storedData =
        await response.json();

    const storedEmbedding =
        storedData.embedding;

    const distance =
    euclideanDistance(
        storedEmbedding,
        currentEmbedding
    );

console.log(
    "Distance:",
    distance
);    
    
    if (distance < 0.65) {

    alert("Face Verified");

} else {

    alert("Face Mismatch");
} 

    console.log(
        "Stored Length:",
        storedEmbedding.length
    );

    console.log(
        "Current Length:",
        currentEmbedding.length
    );

    console.log(
        "Stored Embedding:",
        storedEmbedding
    );

    console.log(
        "Current Embedding:",
        currentEmbedding
    );
};

    return (
        <div style={{ textAlign: "center" }}>

            <h1>Face Detection Test</h1>

            <video
                ref={videoRef}
                autoPlay
                muted
                width="500"
                height="400"
                style={{
                    border: "2px solid black"
                }}
            />

            <br /><br />

            {loaded && (
                <>
                    <button onClick={startCamera}>
                        Start Camera
                    </button>

                    <br /><br />

                    <button onClick={detectFace}>
                        Detect Face
                    </button>
                </>
            )}

        </div>
    );
}

export default FaceTest;