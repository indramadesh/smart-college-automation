import { useEffect, useRef } from "react";
import { Html5QrcodeScanner } from "html5-qrcode";
import * as faceapi from "face-api.js";

function QRScanner() {

    const hasScanned = useRef(false);
    const scannerRef = useRef(null);
    const videoRef = useRef(null);

    const startCamera = async () => {

        try {

            const stream =
                await navigator.mediaDevices.getUserMedia({
                    video: true
                });

            videoRef.current.srcObject = stream;

        } catch (err) {

            console.error(err);

            alert("Camera access denied");
        }
    };

const verifyFace = async () => {

    console.log("STEP 1 - verifyFace called");

    const detection =
        await faceapi
            .detectSingleFace(
                videoRef.current,
                new faceapi.TinyFaceDetectorOptions()
            )
            .withFaceLandmarks()
            .withFaceDescriptor();

    console.log("STEP 2 - detection completed");

    if (!detection) {

        console.log("STEP 3 - no face found");
        alert("No Face Found");
        return false;
    }

    console.log("STEP 4 - face detected");

    const embedding =
        Array.from(
            detection.descriptor
        );

    console.log("STEP 5 - embedding generated");

    const res =
        await fetch(
            "http://localhost:5000/verify-face",
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization:
                        `Bearer ${localStorage.getItem("token")}`
                },
                body: JSON.stringify({
                    embedding
                })
            }
        );

    console.log("STEP 6 - verify-face response received");

    const data =
        await res.json();

    console.log("STEP 7 - response parsed");

    console.log(data);

    alert(JSON.stringify(data));

    return data.verified;
};

    useEffect(() => {

        const initialize = async () => {

            try {

                await faceapi.nets.tinyFaceDetector
                    .loadFromUri("/models");

                await faceapi.nets.faceLandmark68Net
                    .loadFromUri("/models");

                await faceapi.nets.faceRecognitionNet
                    .loadFromUri("/models");

                console.log(
                    "Face Models Loaded"
                );

                await startCamera();

                const scanner =
                    new Html5QrcodeScanner(
                        "reader",
                        {
                            fps: 10,
                            qrbox: {
                                width: 250,
                                height: 250
                            },
                            rememberLastUsedCamera: true
                        },
                        false
                    );

                scannerRef.current = scanner;

                scanner.render(

                    async (decodedText) => {

                        console.log("QR DETECTED");

                        if (hasScanned.current)
                            return;

                        hasScanned.current = true;

                        console.log(
                            "QR DATA:",
                            decodedText
                        );

                        try {

                          alert(
    "QR Accepted.\nLook at the camera.\nFace verification will start in 5 seconds."
);

await new Promise(
    resolve =>
        setTimeout(resolve, 5000)
);

const verified =
    await verifyFace();
                            if (!verified) {

                                hasScanned.current = false;

                                return;
                            }

                            const res =
                                await fetch(
                                    "http://localhost:5000/scan-attendance",
                                    {
                                        method: "POST",
                                        headers: {
                                            "Content-Type":
                                                "application/json",
                                            Authorization:
                                                `Bearer ${localStorage.getItem("token")}`
                                        },
                                        body: JSON.stringify({
                                            qrData: decodedText
                                        })
                                    }
                                );

                            const data =
                                await res.json();

                            if (data.error) {

                                alert(data.error);

                                hasScanned.current = false;

                                return;
                            }

                            await scanner.clear();

                            alert(
                                "✅ Attendance Marked"
                            );

                            window.location.replace(
                                "/dashboard"
                            );

                        } catch (err) {

                            console.error(err);

                            hasScanned.current = false;
                        }
                    },

                    () => {}
                );

            } catch (err) {

                console.error(err);
            }
        };

        initialize();

        return () => {

            if (scannerRef.current) {

                scannerRef.current
                    .clear()
                    .catch(() => {});
            }

            if (
                videoRef.current &&
                videoRef.current.srcObject
            ) {

                videoRef.current.srcObject
                    .getTracks()
                    .forEach(track =>
                        track.stop()
                    );
            }
        };

    }, []);

    return (
        <div style={{ textAlign: "center" }}>

            <h2>
                📷 Scan QR + Face Verification
            </h2>

            <p style={{ color: "gray" }}>
                Face must match before
                attendance is marked
            </p>

            <video
                ref={videoRef}
                autoPlay
                muted
                width="300"
                style={{
                    border: "2px solid black",
                    marginBottom: "20px"
                }}
            />

            <div
                id="reader"
                style={{
                    width: "300px",
                    margin: "auto",
                    borderRadius: "10px",
                    overflow: "hidden"
                }}
            />
        </div>
    );
}

export default QRScanner;