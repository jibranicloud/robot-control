// Keyestudio 4WD controller - HM-10 BLE + USB serial
const HM10_SERVICE = "0000ffe0-0000-1000-8000-00805f9b34fb";
const HM10_CHARACTERISTIC = "0000ffe1-0000-1000-8000-00805f9b34fb";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const $ = id => document.getElementById(id);

let device = null, bleServer = null, txCharacteristic = null;
let serialPort = null, writer = null, reader = null, readLoop = false;
let speed = 150, activeMode = null, gravityEnabled = false;
let lastGravityCommand = "S", gravityCooldown = 0;
let commandQueue = Promise.resolve();
let rxBuffer = "";
const detections = new Map();
let radarAngle = null, radarDistance = null;
let speedHoldTimer = null, joyPointer = null;

function setStatus(connected, label) {
  $("statusText").textContent = label;
  $("statusDot").classList.toggle("online", connected);
  $("disconnectBtn").disabled = !connected;
}
function logCommand(command) { $("lastCommand").textContent = `Last command: ${command}`; }
function setMode(name, hint) {
  $("modeName").textContent = name;
  $("modeHint").textContent = hint;
}
function updateSpeed() {
  $("speedValue").textContent = speed;
  $("speedLabel").textContent = `${speed} / 255`;
  $("speedFill").style.width = `${speed / 255 * 100}%`;
}
function send(command) {
  logCommand(command);
  commandQueue = commandQueue.then(async () => {
    const data = encoder.encode(command);
    if (txCharacteristic) {
      await txCharacteristic.writeValue(data);
      return true;
    }
    if (writer) {
      await writer.write(data);
      return true;
    }
    return false;
  }).catch(err => {
    console.error("Send failed:", err);
    setStatus(false, "Connection error");
    return false;
  });
  return commandQueue;
}
function adjustSpeed(delta) {
  const next = Math.max(0, Math.min(255, speed + delta));
  if (next === speed) return;
  speed = next;
  updateSpeed();
  send(delta > 0 ? "a" : "d");
}
function startSpeedHold(delta) {
  stopSpeedHold();
  adjustSpeed(delta);
  speedHoldTimer = setInterval(() => adjustSpeed(delta), 180);
}
function stopSpeedHold() {
  if (speedHoldTimer) clearInterval(speedHoldTimer);
  speedHoldTimer = null;
}

function handleTelemetryLine(line) {
  const parts = line.trim().split(",");
  if (parts[0] === "D" && parts.length >= 3) {
    const angle = Number(parts[1]), distance = Number(parts[2]);
    if (!Number.isFinite(angle) || !Number.isFinite(distance)) return;
    radarAngle = angle;
    radarDistance = distance;
    if (distance >= 0 && distance <= 250) {
      detections.set(Math.round(angle), { angle, distance, at: Date.now() });
    } else {
      detections.delete(Math.round(angle));
    }
    $("radarAngle").textContent = `${Math.round(angle)}°`;
    $("radarDistance").textContent = distance < 0 ? "No echo" : `${Math.round(distance)} cm`;
    $("radarCount").textContent = [...detections.values()].filter(d => d.distance > 0 && d.distance <= 250).length;
    $("radarState").textContent = "Receiving scans";
    drawRadar();
  } else if (parts[0] === "T" && parts.length >= 3) {
    $("radarState").textContent = "Tracking target";
  }
}
function receiveText(text) {
  rxBuffer += text;
  const lines = rxBuffer.split(/\r?\n/);
  rxBuffer = lines.pop() || "";
  lines.forEach(handleTelemetryLine);
}
function onBleNotification(event) {
  receiveText(decoder.decode(event.target.value));
}
async function connectBLE() {
  if (!navigator.bluetooth) {
    alert("Web Bluetooth is not available in this browser. Open this page in Bluefy.");
    return;
  }
  try {
    setStatus(false, "Searching...");
    device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true, optionalServices: [HM10_SERVICE]
    });
    device.addEventListener("gattserverdisconnected", () => {
      txCharacteristic = null; bleServer = null;
      setStatus(false, "Bluetooth disconnected");
    });
    bleServer = await device.gatt.connect();
    const service = await bleServer.getPrimaryService(HM10_SERVICE);
    txCharacteristic = await service.getCharacteristic(HM10_CHARACTERISTIC);
    if (txCharacteristic.properties.notify || txCharacteristic.properties.indicate) {
      await txCharacteristic.startNotifications();
      txCharacteristic.addEventListener("characteristicvaluechanged", onBleNotification);
      $("connectionHelp").textContent = "Connected to HM-10. Live radar data will appear if this module firmware supports notifications.";
    } else {
      $("connectionHelp").textContent = "Connected for controls. This HM-10 characteristic does not expose notifications, so live radar data may not be available.";
    }
    setStatus(true, `Connected: ${device.name || "HM-10"}`);
  } catch (err) {
    console.error(err);
    txCharacteristic = null;
    setStatus(false, "Bluetooth connection failed");
    alert(`Could not connect to HM-10.\n${err.message}`);
  }
}
async function connectSerial() {
  if (!("serial" in navigator)) {
    alert("USB Serial requires desktop Chrome or Edge.");
    return;
  }
  try {
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: 9600 });
    writer = serialPort.writable.getWriter();
    startSerialRead();
    setStatus(true, "Connected by USB");
  } catch (err) {
    console.error(err);
    alert("Could not open USB serial.");
  }
}
async function startSerialRead() {
  if (!serialPort?.readable || readLoop) return;
  readLoop = true;
  try {
    reader = serialPort.readable.getReader();
    while (readLoop) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) receiveText(decoder.decode(value, { stream: true }));
    }
  } catch (err) {
    if (readLoop) console.warn("Serial read stopped:", err);
  } finally {
    try { reader?.releaseLock(); } catch {}
    reader = null;
    readLoop = false;
  }
}
async function disconnect() {
  stopSpeedHold();
  gravityEnabled = false;
  stopJoystick();
  try {
    await send("S");
    if (reader) { readLoop = false; try { await reader.cancel(); } catch {} }
    if (writer) { writer.releaseLock(); writer = null; }
    if (serialPort) { await serialPort.close(); serialPort = null; }
    if (device?.gatt?.connected) device.gatt.disconnect();
  } catch (err) { console.warn(err); }
  txCharacteristic = null; bleServer = null; device = null;
  setStatus(false, "Not connected");
  deactivateMode(false);
}
function deactivateMode(sendStop = true) {
  activeMode = null;
  gravityEnabled = false;
  document.querySelectorAll(".mode-btn").forEach(b => b.classList.remove("active"));
  if (sendStop) send("S");
  setMode("Manual control", "Robot stopped or ready for manual control.");
}
function activateMode(button, cmd) {
  if (activeMode === cmd) {
    deactivateMode(true);
    return;
  }
  gravityEnabled = false;
  const info = {
    X: ["Line tracking", "Following the line sensors."],
    Y: ["Obstacle avoidance", "Scanning and steering around obstacles."],
    U: ["Ultrasonic following", "Maintaining distance from an object."],
    Z: ["3D radar", "Sweeping the sensor and mapping detected objects."],
    T: ["Object tracking", "Scanning for the closest object and pointing the sensor toward it."]
  }[cmd];
  activeMode = cmd;
  document.querySelectorAll(".mode-btn").forEach(b => b.classList.toggle("active", b === button));
  setMode(info[0], info[1]);
  $("radarState").textContent = cmd === "Z" || cmd === "T" ? "Starting scan" : "Mode inactive";
  send(cmd);
}
function releaseDrive() { send("S"); }
function bindHoldButton(button, cmd) {
  const down = e => {
    e.preventDefault();
    button.setPointerCapture?.(e.pointerId);
    gravityEnabled = false;
    activeMode = null;
    document.querySelectorAll(".mode-btn").forEach(b => b.classList.remove("active"));
    send(cmd);
    const labels = {F:"Forward",B:"Backward",L:"Turning left",R:"Turning right"};
    setMode(labels[cmd], "Manual driving. Release to stop.");
  };
  button.addEventListener("pointerdown", down);
  ["pointerup","pointercancel","lostpointercapture"].forEach(ev => button.addEventListener(ev, releaseDrive));
}
document.querySelectorAll(".drive-btn").forEach(btn => {
  const cmd = btn.dataset.command;
  if (cmd === "S") btn.addEventListener("click", () => { deactivateMode(true); });
  else bindHoldButton(btn, cmd);
});
$("stopBtn").addEventListener("click", () => deactivateMode(true));

document.querySelectorAll(".mode-btn[data-command]").forEach(btn =>
  btn.addEventListener("click", () => activateMode(btn, btn.dataset.command))
);
$("increaseBtn").addEventListener("pointerdown", e => { e.preventDefault(); startSpeedHold(15); });
$("decreaseBtn").addEventListener("pointerdown", e => { e.preventDefault(); startSpeedHold(-15); });
["pointerup","pointercancel","lostpointercapture"].forEach(ev => {
  $("increaseBtn").addEventListener(ev, stopSpeedHold);
  $("decreaseBtn").addEventListener(ev, stopSpeedHold);
});
window.addEventListener("pointerup", stopSpeedHold);
window.addEventListener("blur", () => { stopSpeedHold(); send("S"); });

function stopJoystick() {
  joyPointer = null;
  $("joyKnob").style.transform = "translate(0px,0px)";
}
function joystickCommand(dx, dy) {
  const threshold = 0.32;
  let cmd = "S";
  if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > threshold) cmd = dx > 0 ? "R" : "L";
  else if (Math.abs(dy) > threshold) cmd = dy > 0 ? "B" : "F";
  if (cmd !== joystickCommand.last) {
    joystickCommand.last = cmd;
    send(cmd);
    const labels = {F:"Forward",B:"Backward",L:"Turning left",R:"Turning right",S:"Stopped"};
    setMode(labels[cmd], "Virtual joystick control.");
  }
}
const joystick = $("joystick"), joyKnob = $("joyKnob");
joystick.addEventListener("pointerdown", e => {
  e.preventDefault(); joyPointer = e.pointerId; joystick.setPointerCapture(e.pointerId);
  moveJoystick(e);
});
joystick.addEventListener("pointermove", e => { if (joyPointer === e.pointerId) moveJoystick(e); });
function moveJoystick(e) {
  const r = joystick.getBoundingClientRect();
  const max = r.width * .31;
  let dx = e.clientX - (r.left + r.width/2), dy = e.clientY - (r.top + r.height/2);
  const len = Math.hypot(dx,dy);
  if (len > max) { dx = dx/len*max; dy = dy/len*max; }
  joyKnob.style.transform = `translate(${dx}px,${dy}px)`;
  joystickCommand(dx/max, dy/max);
}
function endJoystick(e) {
  if (joyPointer !== e.pointerId) return;
  stopJoystick(); joystickCommand.last = "S"; send("S");
}
["pointerup","pointercancel","lostpointercapture"].forEach(ev => joystick.addEventListener(ev, endJoystick));

$("gravityBtn").addEventListener("click", async () => {
  if (gravityEnabled) {
    gravityEnabled = false; $("gravityBtn").classList.remove("active"); send("S");
    setMode("Manual control", "Gravity control disabled."); return;
  }
  if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
    try {
      const permission = await DeviceOrientationEvent.requestPermission();
      if (permission !== "granted") { alert("Motion permission was not granted."); return; }
    } catch { alert("Could not enable motion controls."); return; }
  }
  deactivateMode(false);
  gravityEnabled = true;
  $("gravityBtn").classList.add("active");
  setMode("Gravity control", "Tilt gently to steer. Tap the mode again to turn it off.");
  send("S");
});
window.addEventListener("deviceorientation", e => {
  if (!gravityEnabled || Date.now() - gravityCooldown < 180) return;
  const beta = e.beta || 0, gamma = e.gamma || 0;
  let cmd = "S";
  if (gamma > 18) cmd = "R";
  else if (gamma < -18) cmd = "L";
  else if (beta > 22) cmd = "B";
  else if (beta < -22) cmd = "F";
  if (cmd !== lastGravityCommand) {
    lastGravityCommand = cmd; gravityCooldown = Date.now(); send(cmd);
  }
});

window.addEventListener("keydown", e => {
  if (e.repeat) return;
  const keys = {ArrowUp:"F",w:"F",ArrowDown:"B",s:"B",ArrowLeft:"L",a:"L",ArrowRight:"R",d:"R"," ":"S"};
  if (keys[e.key]) { e.preventDefault(); send(keys[e.key]); }
  if (e.key === "+" || e.key === "=") adjustSpeed(15);
  if (e.key === "-" || e.key === "_") adjustSpeed(-15);
});
window.addEventListener("keyup", e => {
  if (["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","w","a","s","d"].includes(e.key)) send("S");
});
$("disconnectBtn").addEventListener("click", disconnect);
$("bleBtn").addEventListener("click", connectBLE);
$("serialBtn").addEventListener("click", connectSerial);
$("clearRadarBtn").addEventListener("click", () => {
  detections.clear(); $("radarCount").textContent = "0";
  $("radarAngle").textContent = "—"; $("radarDistance").textContent = "—";
  $("radarState").textContent = "Map cleared"; drawRadar();
});

// Perspective radar canvas: polar angle + range mapped onto a faux 3D ground plane.
function drawRadar() {
  const canvas = $("radarCanvas"), ctx = canvas.getContext("2d");
  const rect = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
  if (canvas.width !== Math.round(w*dpr) || canvas.height !== Math.round(h*dpr)) {
    canvas.width = Math.round(w*dpr); canvas.height = Math.round(h*dpr);
  }
  ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,w,h);
  const cx=w/2, horizon=h*.12, base=h*.91, maxR=Math.min(w*.43,(base-horizon)*.72);
  ctx.strokeStyle="rgba(75,207,193,.24)"; ctx.lineWidth=1;
  // Perspective fan rays.
  for(let a=0;a<=180;a+=15){
    const rad=(a-90)*Math.PI/180;
    const x=cx+Math.sin(rad)*maxR;
    const y=base-Math.cos(rad)*maxR*.78;
    ctx.beginPath();ctx.moveTo(cx,base);ctx.lineTo(x,y);ctx.stroke();
  }
  // Curved distance bands projected as ellipses.
  for(let r=1;r<=4;r++){
    const rr=maxR*r/4;
    ctx.beginPath();ctx.ellipse(cx,base,rr,rr*.72,0,Math.PI,Math.PI*2);ctx.stroke();
    ctx.fillStyle="rgba(165,203,220,.55)";ctx.font="9px system-ui";ctx.fillText(`${r*50}cm`,cx+rr-25,base-rr*.72-4);
  }
  // Vertical perspective grid.
  ctx.strokeStyle="rgba(75,207,193,.10)";
  for(let i=-4;i<=4;i++){
    const x=cx+i*maxR/4;ctx.beginPath();ctx.moveTo(cx+(x-cx)*.12,horizon);ctx.lineTo(x,base);ctx.stroke();
  }
  ctx.fillStyle="rgba(100,226,210,.85)";ctx.font="10px system-ui";ctx.fillText("ROBOT",cx-18,base+13);
  // Plot recent sensor returns.
  const now=Date.now();
  for(const d of detections.values()){
    if(d.distance<=0 || d.distance>200 || now-d.at>15000) continue;
    const angle=(d.angle-90)*Math.PI/180;
    const rr=maxR*Math.min(d.distance,200)/200;
    const x=cx+Math.sin(angle)*rr;
    const y=base-Math.cos(angle)*rr*.72;
    const alpha=Math.max(.25,1-(now-d.at)/15000);
    ctx.globalAlpha=alpha;
    ctx.fillStyle="#ffbd69";ctx.shadowColor="#ffbd69";ctx.shadowBlur=10;
    ctx.beginPath();ctx.arc(x,y,4.2,0,Math.PI*2);ctx.fill();
    ctx.shadowBlur=0;
    ctx.fillStyle="#d7e6f5";ctx.font="9px system-ui";
    ctx.fillText(`${Math.round(d.distance)}cm`,x+6,y-5);
  }
  ctx.globalAlpha=1;
  if(radarAngle!==null){
    const rad=(radarAngle-90)*Math.PI/180;
    const x=cx+Math.sin(rad)*maxR, y=base-Math.cos(rad)*maxR*.78;
    ctx.strokeStyle="#55e3d2";ctx.lineWidth=2;ctx.shadowColor="#55e3d2";ctx.shadowBlur=9;
    ctx.beginPath();ctx.moveTo(cx,base);ctx.lineTo(x,y);ctx.stroke();ctx.shadowBlur=0;
  }
}
window.addEventListener("resize", drawRadar);
document.addEventListener("contextmenu", e => e.preventDefault());
document.addEventListener("selectstart", e => { if (!["INPUT","TEXTAREA"].includes(e.target.tagName)) e.preventDefault(); });
updateSpeed(); setStatus(false,"Not connected"); drawRadar();
