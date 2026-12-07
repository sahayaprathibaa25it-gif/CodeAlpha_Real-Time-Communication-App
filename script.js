
const socket = io();

let localStream = null;
let screenStream = null;
let room = "";
let micEnabled = true;

const peers = {};
const remoteStreams = {};

const localVideo = document.getElementById("localVideo");
const videoGrid = document.getElementById("videoGrid");


// Start camera and microphone
async function startCamera() {
    try {
        localStream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: true
        });

        localVideo.srcObject = localStream;

        document.getElementById("meetingStatus").innerText =
            "Camera and microphone started";

    } catch (error) {
        alert("Camera permission required: " + error.message);
    }
}


// Create WebRTC connection
function createPeer(targetId) {
    if (peers[targetId]) return peers[targetId];

    const peer = new RTCPeerConnection({
        iceServers: [
            { urls: "stun:stun.l.google.com:19302" }
        ]
    });

    peers[targetId] = peer;

    if (localStream) {
        localStream.getTracks().forEach(track => {
            peer.addTrack(track, localStream);
        });
    }

    peer.onicecandidate = event => {
        if (event.candidate) {
            socket.emit("ice-candidate", {
                target: targetId,
                candidate: event.candidate
            });
        }
    };

    peer.ontrack = event => {
        let video = document.getElementById("video-" + targetId);

        if (!video) {
            video = document.createElement("video");
            video.id = "video-" + targetId;
            video.autoplay = true;
            video.playsInline = true;
            videoGrid.appendChild(video);
        }

        video.srcObject = event.streams[0];
    };

    peer.onconnectionstatechange = () => {
        if (peer.connectionState === "failed" ||
            peer.connectionState === "closed") {
            removePeer(targetId);
        }
    };

    return peer;
}


// Send offer to another participant
async function makeOffer(targetId) {
    const peer = createPeer(targetId);

    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);

    socket.emit("offer", {
        target: targetId,
        offer: peer.localDescription
    });
}


// Join meeting
async function joinMeeting() {
    room = document.getElementById("roomInput").value.trim();

    if (!room) {
        alert("Enter a meeting room ID");
        return;
    }

    if (!localStream) {
        await startCamera();
        if (!localStream) return;
    }

    socket.emit("join-room", { room: room });

    document.getElementById("meetingStatus").innerText =
        "Joined meeting: " + room;
}


// Existing participants receive this event
socket.on("user-joined", async data => {
    await makeOffer(data.sid);
});


// New participant receives existing user IDs
socket.on("room-users", async data => {
    for (const userId of data.users) {
        await makeOffer(userId);
    }
});


// Receive offer
socket.on("offer", async data => {
    const peer = createPeer(data.from);

    await peer.setRemoteDescription(
        new RTCSessionDescription(data.offer)
    );

    const answer = await peer.createAnswer();

    await peer.setLocalDescription(answer);

    socket.emit("answer", {
        target: data.from,
        answer: peer.localDescription
    });
});


// Receive answer
socket.on("answer", async data => {
    const peer = peers[data.from];

    if (peer) {
        await peer.setRemoteDescription(
            new RTCSessionDescription(data.answer)
        );
    }
});


// Receive ICE candidate
socket.on("ice-candidate", async data => {
    const peer = peers[data.from];

    if (peer && data.candidate) {
        try {
            await peer.addIceCandidate(
                new RTCIceCandidate(data.candidate)
            );
        } catch (error) {
            console.error("ICE error:", error);
        }
    }
});


// Remove disconnected participant
function removePeer(userId) {
    if (peers[userId]) {
        peers[userId].close();
        delete peers[userId];
    }

    const video = document.getElementById("video-" + userId);

    if (video) video.remove();
}

socket.on("user-left", data => {
    removePeer(data.sid);
});


// Microphone control
function toggleMic() {
    if (!localStream) {
        alert("Start your camera first");
        return;
    }

    micEnabled = !micEnabled;

    localStream.getAudioTracks().forEach(track => {
        track.enabled = micEnabled;
    });

    alert(micEnabled ? "Microphone ON" : "Microphone OFF");
}


// Screen sharing
async function shareScreen() {
    try {
        if (!localStream) {
            alert("Start your camera first");
            return;
        }

        screenStream =
            await navigator.mediaDevices.getDisplayMedia({
                video: true
            });

        const screenTrack = screenStream.getVideoTracks()[0];

        Object.values(peers).forEach(peer => {
            const sender = peer.getSenders().find(
                item => item.track &&
                item.track.kind === "video"
            );

            if (sender) sender.replaceTrack(screenTrack);
        });

        localVideo.srcObject = screenStream;

        screenTrack.onended = stopScreenShare;

    } catch (error) {
        console.log("Screen sharing cancelled:", error);
    }
}


async function stopScreenShare() {
    if (!localStream) return;

    const cameraTrack = localStream.getVideoTracks()[0];

    Object.values(peers).forEach(peer => {
        const sender = peer.getSenders().find(
            item => item.track &&
            item.track.kind === "video"
        );

        if (sender) sender.replaceTrack(cameraTrack);
    });

    if (screenStream) {
        screenStream.getTracks().forEach(track => track.stop());
        screenStream = null;
    }

    localVideo.srcObject = localStream;
}


// File sharing
async function uploadFile() {
    const file = document.getElementById("fileInput").files[0];

    if (!file) {
        alert("Select a file first");
        return;
    }

    const formData = new FormData();
    formData.append("file", file);

    const response = await fetch("/upload", {
        method: "POST",
        body: formData
    });

    const result = await response.json();

    if (!response.ok) {
        alert(result.error || "Upload failed");
        return;
    }

    const link = document.createElement("a");
    link.href = "/files/" + encodeURIComponent(result.filename);
    link.textContent = "Download " + file.name;
    link.download = "";

    document.getElementById("fileResult").appendChild(link);
    document.getElementById("fileResult").appendChild(
        document.createElement("br")
    );
}


// Whiteboard
const canvas = document.getElementById("whiteboard");
const ctx = canvas.getContext("2d");

let drawing = false;
let lastPoint = null;

function getPoint(event) {
    const rect = canvas.getBoundingClientRect();

    return {
        x: (event.clientX - rect.left) *
           canvas.width / rect.width,

        y: (event.clientY - rect.top) *
           canvas.height / rect.height
    };
}

function drawLine(start, end, color = "blue") {
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.stroke();
}

canvas.addEventListener("pointerdown", event => {
    drawing = true;
    lastPoint = getPoint(event);
    canvas.setPointerCapture(event.pointerId);
});

canvas.addEventListener("pointermove", event => {
    if (!drawing) return;

    const point = getPoint(event);

    drawLine(lastPoint, point);

    socket.emit("whiteboard-draw", {
        room: room,
        start: lastPoint,
        end: point
    });

    lastPoint = point;
});

function stopDrawing() {
    drawing = false;
    lastPoint = null;
}

canvas.addEventListener("pointerup", stopDrawing);
canvas.addEventListener("pointercancel", stopDrawing);
canvas.addEventListener("pointerleave", stopDrawing);


// Receive other participants' drawings
socket.on("whiteboard-draw", data => {
    drawLine(data.start, data.end);
});


// Clear whiteboard
function clearBoard() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    socket.emit("whiteboard-clear", { room: room });
}

socket.on("whiteboard-clear", () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
});


// Meeting chat
function sendMessage() {
    const input = document.getElementById("chatInput");
    const message = input.value.trim();

    if (!message || !room) return;

    socket.emit("meeting-chat", {
        room: room,
        message: message
    });

    input.value = "";
}

socket.on("meeting-chat", data => {
    const chat = document.getElementById("chatMessages");

    const message = document.createElement("p");
    message.textContent = data.username + ": " + data.message;

    chat.appendChild(message);
    chat.scrollTop = chat.scrollHeight;
});


// Leave meeting
function leaveMeeting() {
    if (room) {
        socket.emit("leave-room", { room: room });
    }

    Object.keys(peers).forEach(removePeer);

    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }

    if (screenStream) {
        screenStream.getTracks().forEach(track => track.stop());
        screenStream = null;
    }

    localVideo.srcObject = null;
    room = "";

    document.getElementById("meetingStatus").innerText =
        "You left the meeting";
}
