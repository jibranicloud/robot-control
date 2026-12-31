
// ============================================
// ROBOT CONTROL DASHBOARD
// HM-10 BLE + USB SERIAL
// ============================================

let device = null;
let bleServer = null;
let txCharacteristic = null;

let serialPort = null;
let writer = null;

let speed = 150;

let gravityEnabled = false;
let lastGravityCommand = "S";
let gravityCooldown = 0;

// HM-10 Bluetooth UUIDs
const HM10_SERVICE = "0000ffe0-0000-1000-8000-00805f9b34fb";
const HM10_CHARACTERISTIC = "0000ffe1-0000-1000-8000-00805f9b34fb";

const encoder = new TextEncoder();

const $ = id => document.getElementById(id);

const statusText = $("statusText");
const statusDot = $("statusDot");

// ============================================
// CONNECTION STATUS
// ============================================

function setStatus(connected, label) {
    statusText.textContent = label;
    statusDot.classList.toggle("online", connected);
    $("disconnectBtn").disabled = !connected;
}

function logCommand(command) {
    $("lastCommand").textContent = `Last command: ${command}`;
}

// ============================================
// SPEED DISPLAY
// ============================================

function updateSpeed() {
    $("speedValue").textContent = speed;
    $("speedLabel").textContent = `${speed} / 255`;
    $("speedFill").style.width = `${speed / 255 * 100}%`;
}

function adjustSpeed(delta) {
    speed = Math.max(0, Math.min(255, speed + delta));

    updateSpeed();

    // Arduino receives a/d to adjust its saved speed.
    send(delta > 0 ? "a" : "d");
}

// ============================================
// SEND COMMAND TO ROBOT
// ============================================

async function send(command) {
    logCommand(command);

    try {
        const data = encoder.encode(command);

        // Bluetooth connection
        if (txCharacteristic) {
            await txCharacteristic.writeValue(data);
            return true;
        }

        // USB serial connection
        if (writer) {
            await writer.write(data);
            return true;
        }

        setStatus(false, "Not connected");
        return false;

    } catch (err) {
        console.error("Command error:", err);
        setStatus(false, "Connection error");
        return false;
    }
}

// ============================================
// MODE DISPLAY
// ============================================

function setMode(name, hint) {
    $("modeName").textContent = name;
    $("modeHint").textContent = hint;

    document.querySelectorAll(".mode-btn").forEach(btn => {
        btn.classList.remove("active");
    });
}

// ============================================
// HM-10 BLUETOOTH CONNECTION
// ============================================

async function connectBLE() {

    if (!navigator.bluetooth) {
        alert(
            "Web Bluetooth is unavailable in this browser. " +
            "Open the website in a browser that supports Web Bluetooth."
        );
        return;
    }

    try {
        setStatus(false, "Searching for robot...");

        // Find HM-10
        device = await navigator.bluetooth.requestDevice({
            acceptAllDevices: true,
            optionalServices: [HM10_SERVICE]
        });

        // Handle unexpected disconnection
        device.addEventListener(
            "gattserverdisconnected",
            () => {
                txCharacteristic = null;
                bleServer = null;
                setStatus(false, "Bluetooth disconnected");
            }
        );

        // Connect to HM-10
        bleServer = await device.gatt.connect();

        // Get HM-10 service
        const service = await bleServer.getPrimaryService(
            HM10_SERVICE
        );

        // Get HM-10 characteristic
        txCharacteristic = await service.getCharacteristic(
            HM10_CHARACTERISTIC
        );

        setStatus(
            true,
            `Connected: ${device.name || "HM-10 Robot"}`
        );

        $("connectionHelp").textContent =
            "Connected using HM-10 Bluetooth LE. " +
            "Robot controls are ready.";

        console.log("HM-10 connected successfully.");

    } catch (err) {

        console.error("Bluetooth connection error:", err);

        txCharacteristic = null;

        setStatus(false, "Bluetooth connection failed");

        alert(
            "Could not connect to the HM-10.\n\n" +
            err.message +
            "\n\nMake sure the robot is powered on and the Bluetooth module is nearby."
        );
    }
}

// ============================================
// USB SERIAL CONNECTION
// ============================================

async function connectSerial() {

    if (!("serial" in navigator)) {
        alert(
            "Web Serial is unavailable here. " +
            "Use desktop Chrome or Edge over HTTPS or localhost."
        );
        return;
    }

    try {
        serialPort = await navigator.serial.requestPort();

        await serialPort.open({
            baudRate: 9600
        });

        writer = serialPort.writable.getWriter();

        setStatus(true, "Connected by USB");

        $("connectionHelp").textContent =
            "USB serial connected at 9600 baud.";

        console.log("USB connected successfully.");

    } catch (err) {

        console.error("USB connection error:", err);

        alert("USB connection could not be opened.");
    }
}

// ============================================
// DISCONNECT
// ============================================

async function disconnect() {

    try {

        // Stop robot before disconnecting
        if (txCharacteristic || writer) {
            await send("S");
        }

        // Release USB writer
        if (writer) {
            writer.releaseLock();
            writer = null;
        }

        // Close USB port
        if (serialPort) {
            await serialPort.close();
            serialPort = null;
        }

        // Disconnect Bluetooth
        if (device?.gatt?.connected) {
            device.gatt.disconnect();
        }

    } catch (err) {
        console.error("Disconnect error:", err);
    }

    txCharacteristic = null;
    bleServer = null;
    device = null;

    gravityEnabled = false;
    $("gravityBtn").classList.remove("active");

    setStatus(false, "Not connected");
}

// ============================================
// CONNECTION BUTTONS
// ============================================

$("bleBtn").addEventListener("click", connectBLE);

$("serialBtn").addEventListener("click", connectSerial);

$("disconnectBtn").addEventListener("click", disconnect);

$("increaseBtn").addEventListener("click", () => {
    adjustSpeed(15);
});

$("decreaseBtn").addEventListener("click", () => {
    adjustSpeed(-15);
});

// ============================================
// MANUAL DRIVING CONTROLS
// ============================================

function releaseDrive() {
    send("S");
}

document.querySelectorAll(".drive-btn").forEach(btn => {

    const cmd = btn.dataset.command;

    // Stop button
    if (cmd === "S") {

        btn.addEventListener("click", () => {

            send("S");

            setMode(
                "Manual control",
                "Motors stopped."
            );

        });

        return;
    }

    // Press movement button
    const down = e => {

        e.preventDefault();

        btn.setPointerCapture?.(e.pointerId);

        send(cmd);

        const names = {
            F: "Forward",
            B: "Backward",
            L: "Turning left",
            R: "Turning right"
        };

        setMode(names[cmd], "Manual driving");

    };

    btn.addEventListener("pointerdown", down);

    btn.addEventListener("pointerup", releaseDrive);

    btn.addEventListener("pointercancel", releaseDrive);

    btn.addEventListener("lostpointercapture", releaseDrive);

});

// Separate stop button
$("stopBtn").addEventListener("click", () => {

    gravityEnabled = false;

    $("gravityBtn").classList.remove("active");

    send("S");

    setMode(
        "Manual control",
        "Motors stopped."
    );

});

// ============================================
// AUTOMATIC ROBOT MODES
// ============================================

document.querySelectorAll(
    ".mode-btn[data-command]"
).forEach(btn => {

    btn.addEventListener("click", () => {

        gravityEnabled = false;

        $("gravityBtn").classList.remove("active");

        const cmd = btn.dataset.command;

        const info = {

            X: [
                "Line tracking",
                "Following the line sensor input."
            ],

            Y: [
                "Obstacle avoidance",
                "Avoiding obstacles using the ultrasonic sensor."
            ],

            U: [
                "Ultrasonic following",
                "Following an object at a distance."
            ]

        }[cmd];

        if (!info) return;

        send(cmd);

        setMode(info[0], info[1]);

        btn.classList.add("active");

    });

});

// ============================================
// GRAVITY CONTROL
// ============================================

$("gravityBtn").addEventListener("click", async () => {

    if (!gravityEnabled) {

        // Request iPhone motion permission if required
        if (
            typeof DeviceOrientationEvent !== "undefined" &&
            typeof DeviceOrientationEvent.requestPermission === "function"
        ) {

            try {

                const permission =
                    await DeviceOrientationEvent.requestPermission();

                if (permission !== "granted") {

                    alert("Motion permission was not granted.");

                    return;
                }

            } catch (err) {

                alert("Could not enable motion controls.");

                return;
            }

        }

        gravityEnabled = true;

        setMode(
            "Gravity control",
            "Tilt your phone gently to steer. Tap again to turn it off."
        );

        $("gravityBtn").classList.add("active");

        send("S");

    } else {

        gravityEnabled = false;

        $("gravityBtn").classList.remove("active");

        send("S");

        setMode(
            "Manual control",
            "Gravity control disabled."
        );

    }

});

// Read phone orientation
window.addEventListener("deviceorientation", e => {

    if (!gravityEnabled) return;

    const now = Date.now();

    if (now - gravityCooldown < 180) return;

    let cmd = "S";

    const beta = e.beta || 0;
    const gamma = e.gamma || 0;

    // Left and right
    if (gamma > 18) {
        cmd = "R";
    }

    else if (gamma < -18) {
        cmd = "L";
    }

    // Forward and backward
    else if (beta > 22) {
        cmd = "B";
    }

    else if (beta < -22) {
        cmd = "F";
    }

    if (cmd !== lastGravityCommand) {

        lastGravityCommand = cmd;

        gravityCooldown = now;

        send(cmd);

    }

});

// ============================================
// MAC KEYBOARD CONTROLS
// ============================================

window.addEventListener("keydown", e => {

    if (e.repeat) return;

    const keys = {

        ArrowUp: "F",
        w: "F",

        ArrowDown: "B",
        s: "B",

        ArrowLeft: "L",
        a: "L",

        ArrowRight: "R",
        d: "R",

        " ": "S"

    };

    const cmd = keys[e.key];

    if (cmd) {

        e.preventDefault();

        send(cmd);

    }

    if (e.key === "+" || e.key === "=") {
        adjustSpeed(15);
    }

    if (e.key === "-" || e.key === "_") {
        adjustSpeed(-15);
    }

});

window.addEventListener("keyup", e => {

    if (
        [
            "ArrowUp",
            "ArrowDown",
            "ArrowLeft",
            "ArrowRight",
            "w",
            "a",
            "s",
            "d"
        ].includes(e.key)
    ) {

        send("S");

    }

});

// ============================================
// SAFETY: STOP WHEN WINDOW LOSES FOCUS
// ============================================

window.addEventListener("blur", () => {
    send("S");
});

// ============================================
// INITIALIZE DASHBOARD
// ============================================

updateSpeed();

setStatus(false, "Not connected");

console.log("Robot Control Dashboard initialized.");
console.log("Bluetooth protocol: HM-10 BLE");
console.log("Service UUID:", HM10_SERVICE);
console.log("Characteristic UUID:", HM10_CHARACTERISTIC);
