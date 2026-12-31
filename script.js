// Robot Control Dashboard — HM-10 BLE / USB Serial
// Radar telemetry line format: D,angle,distance\n
const HM10_SERVICE="0000ffe0-0000-1000-8000-00805f9b34fb";
const HM10_CHARACTERISTIC="0000ffe1-0000-1000-8000-00805f9b34fb";
const $=id=>document.getElementById(id);
const encoder=new TextEncoder();
let device=null,bleServer=null,txCharacteristic=null,serialPort=null,writer=null;
let speed=150,activeMode=null,gravityEnabled=false,lastGravityCommand="S",gravityCooldown=0;
let writeQueue=Promise.resolve(),speedHoldTimer=null,joystickPointer=null,radarAngle=90,radarDistance=null;
const modeInfo={
  line:["Line tracking","Following the line sensor input."],
  avoid:["Obstacle avoidance","Avoiding obstacles using the ultrasonic sensor."],
  follow:["Ultrasonic following","Following an object at a distance."],
  gravity:["Gravity control","Tilt your phone gently to steer."],
  radar:["Radar mode","Servo scanning and reporting distance readings."]
};
function setStatus(connected,label){$("statusText").textContent=label;$("statusDot").classList.toggle("online",connected);$("disconnectBtn").disabled=!connected;}
function logCommand(c){$("lastCommand").textContent=`Last command: ${c}`;}
function updateSpeed(){ $("speedValue").textContent=speed;$("speedLabel").textContent=`${speed} / 255`;$("speedFill").style.width=`${speed/255*100}%`; }
function send(command){
  logCommand(command);
  writeQueue=writeQueue.then(async()=>{
    const data=encoder.encode(command);
    if(txCharacteristic){await txCharacteristic.writeValue(data);return true;}
    if(writer){await writer.write(data);return true;}
    setStatus(false,"Not connected");return false;
  }).catch(err=>{console.error("Send failed",err);setStatus(false,"Connection error");return false;});
  return writeQueue;
}
function setActiveMode(mode){
  activeMode=mode;
  document.querySelectorAll(".mode-btn").forEach(b=>b.classList.toggle("active",b.dataset.mode===mode));
  const info=mode?modeInfo[mode]:["Manual control","Manual driving controls are ready."];
  $("modeName").textContent=info[0];$("modeHint").textContent=info[1];
}
function stopMotion(){gravityEnabled=false;$("gravityBtn").classList.remove("active");send("S");}
async function connectBLE(){
  if(!navigator.bluetooth){alert("Web Bluetooth is unavailable in this browser. Open this page in Bluefy on iPhone.");return;}
  try{
    setStatus(false,"Searching for robot...");
    device=await navigator.bluetooth.requestDevice({acceptAllDevices:true,optionalServices:[HM10_SERVICE]});
    device.addEventListener("gattserverdisconnected",()=>{txCharacteristic=null;bleServer=null;setStatus(false,"Bluetooth disconnected");});
    bleServer=await device.gatt.connect();
    const service=await bleServer.getPrimaryService(HM10_SERVICE);
    txCharacteristic=await service.getCharacteristic(HM10_CHARACTERISTIC);
    if(txCharacteristic.properties.notify){
      await txCharacteristic.startNotifications();
      txCharacteristic.addEventListener("characteristicvaluechanged",handleBLEData);
    }
    setStatus(true,`Connected: ${device.name||"HM-10 Robot"}`);
    $("connectionHelp").textContent="HM-10 connected. Incoming telemetry appears when the Arduino sends it.";
  }catch(err){console.error(err);txCharacteristic=null;setStatus(false,"Bluetooth connection failed");alert("Could not connect: "+err.message);}
}
async function connectSerial(){
  if(!("serial" in navigator)){alert("Web Serial is unavailable here. Use desktop Chrome or Edge.");return;}
  try{serialPort=await navigator.serial.requestPort();await serialPort.open({baudRate:9600});writer=serialPort.writable.getWriter();setStatus(true,"Connected by USB");$("connectionHelp").textContent="USB serial connected at 9600 baud. Telemetry can be read over USB in a future update.";}
  catch(err){console.error(err);alert("USB connection could not be opened.");}
}
async function disconnect(){
  try{if(txCharacteristic||writer)await send("S");if(writer){writer.releaseLock();writer=null;}if(serialPort){await serialPort.close();serialPort=null;}if(device?.gatt?.connected)device.gatt.disconnect();}
  catch(err){console.error(err);}
  txCharacteristic=null;bleServer=null;device=null;gravityEnabled=false;stopSpeedHold();setActiveMode(null);setStatus(false,"Not connected");
}
function adjustSpeed(delta){const next=Math.max(0,Math.min(255,speed+delta));if(next===speed)return;speed=next;updateSpeed();send(delta>0?"a":"d");}
function stopSpeedHold(){if(speedHoldTimer){clearInterval(speedHoldTimer);speedHoldTimer=null;}}
function bindHold(button,action,interval=180){let started=false;const start=e=>{e.preventDefault();if(started)return;started=true;action();stopSpeedHold();speedHoldTimer=setInterval(action,interval);};const end=()=>{started=false;stopSpeedHold();};button.addEventListener("pointerdown",start);["pointerup","pointercancel","lostpointercapture","pointerleave"].forEach(ev=>button.addEventListener(ev,end));}
$("bleBtn").addEventListener("click",connectBLE);$("serialBtn").addEventListener("click",connectSerial);$("disconnectBtn").addEventListener("click",disconnect);
$("increaseBtn").addEventListener("contextmenu",e=>e.preventDefault());$("decreaseBtn").addEventListener("contextmenu",e=>e.preventDefault());
bindHold($("increaseBtn"),()=>adjustSpeed(15));bindHold($("decreaseBtn"),()=>adjustSpeed(-15));
document.querySelectorAll(".drive-btn").forEach(btn=>{
  const cmd=btn.dataset.command;let held=false;
  const down=e=>{e.preventDefault();if(held)return;held=true;btn.setPointerCapture?.(e.pointerId);gravityEnabled=false;setActiveMode(null);send(cmd);};
  const up=()=>{if(!held)return;held=false;send("S");};
  btn.addEventListener("pointerdown",down);["pointerup","pointercancel","lostpointercapture"].forEach(ev=>btn.addEventListener(ev,up));
});
$("stopBtn").addEventListener("click",()=>{setActiveMode(null);stopMotion();});
document.querySelectorAll(".mode-btn[data-mode]").forEach(btn=>btn.addEventListener("click",async()=>{
  const mode=btn.dataset.mode;
  if(activeMode===mode){setActiveMode(null);stopMotion();return;}
  if(mode==="gravity"){
    if(typeof DeviceOrientationEvent!=="undefined"&&typeof DeviceOrientationEvent.requestPermission==="function"){
      try{const p=await DeviceOrientationEvent.requestPermission();if(p!=="granted"){alert("Motion permission was not granted.");return;}}catch(e){alert("Could not enable motion controls.");return;}
    }
    gravityEnabled=true;lastGravityCommand="S";setActiveMode(mode);send("S");return;
  }
  gravityEnabled=false;setActiveMode(mode);send(btn.dataset.command);
}));
window.addEventListener("deviceorientation",e=>{
  if(!gravityEnabled)return;const now=Date.now();if(now-gravityCooldown<180)return;
  let cmd="S";const beta=e.beta||0,gamma=e.gamma||0;
  if(gamma>18)cmd="R";else if(gamma< -18)cmd="L";else if(beta>22)cmd="B";else if(beta< -22)cmd="F";
  if(cmd!==lastGravityCommand){lastGravityCommand=cmd;gravityCooldown=now;send(cmd);}
});
window.addEventListener("keydown",e=>{
  if(e.repeat)return;const keys={ArrowUp:"F",w:"F",ArrowDown:"B",s:"B",ArrowLeft:"L",a:"L",ArrowRight:"R",d:"R"," ":"S"};
  const cmd=keys[e.key];if(cmd){e.preventDefault();setActiveMode(null);send(cmd);}
  if(e.key==="+"||e.key==="=")adjustSpeed(15);if(e.key==="-"||e.key==="_")adjustSpeed(-15);
});
window.addEventListener("keyup",e=>{if(["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","w","a","s","d"].includes(e.key))send("S");});
window.addEventListener("blur",()=>{stopSpeedHold();send("S");});

// Joystick sends a direction while dragged; returning to center sends stop.
const joy=$("joystick"),stick=$("stick");let joyActive=false,lastJoyCommand="S";
function joystickMove(e){
  const r=joy.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;
  let dx=e.clientX-cx,dy=e.clientY-cy;const max=r.width*.31,len=Math.hypot(dx,dy);
  if(len>max){dx=dx/len*max;dy=dy/len*max;}
  stick.style.left=`calc(50% + ${dx}px)`;stick.style.top=`calc(50% + ${dy}px)`;
  const ax=Math.abs(dx),ay=Math.abs(dy);let cmd="S";
  if(Math.hypot(dx,dy)>max*.28){if(ax>ay*1.15)cmd=dx>0?"R":"L";else cmd=dy>0?"B":"F";}
  if(cmd!==lastJoyCommand){lastJoyCommand=cmd;setActiveMode(null);send(cmd);}
}
function joystickEnd(){if(!joyActive)return;joyActive=false;lastJoyCommand="S";stick.style.left="50%";stick.style.top="50%";send("S");}
joy.addEventListener("pointerdown",e=>{e.preventDefault();joyActive=true;joy.setPointerCapture(e.pointerId);joystickMove(e);});
joy.addEventListener("pointermove",e=>{if(joyActive)joystickMove(e);});
["pointerup","pointercancel","lostpointercapture"].forEach(ev=>joy.addEventListener(ev,joystickEnd));

// Incoming BLE messages: D,angle,distance. Accept newline-delimited text.
let rxBuffer="";
function handleBLEData(event){const value=event.target.value;const bytes=new Uint8Array(value.buffer,value.byteOffset,value.byteLength);rxBuffer+=new TextDecoder().decode(bytes);let lines=rxBuffer.split(/\r?\n/);rxBuffer=lines.pop().slice(-300);lines.forEach(parseTelemetry);}
function parseTelemetry(line){
  const p=line.trim().split(",");if(p.length<3||p[0]!=="D")return;
  const angle=Number(p[1]),distance=Number(p[2]);if(!Number.isFinite(angle)||!Number.isFinite(distance))return;
  radarAngle=Math.max(0,Math.min(180,angle));radarDistance=Math.max(0,distance);
  $("radarAngle").textContent=`ANGLE ${Math.round(radarAngle)}°`;$("radarDistance").textContent=`DISTANCE ${Math.round(radarDistance)} cm`;$("radarState").textContent="RECEIVING DATA";
  $("lastTelemetry").textContent=`Last robot data: angle ${Math.round(radarAngle)}°, distance ${Math.round(radarDistance)} cm`;
  drawRadar();
}
const canvas=$("radarCanvas"),ctx=canvas.getContext("2d");let radarPoints=[];
function drawRadar(){
  const w=canvas.width,h=canvas.height,cx=w/2,cy=h-12,maxR=h-38;
  ctx.clearRect(0,0,w,h);ctx.fillStyle="#04130d";ctx.fillRect(0,0,w,h);
  ctx.strokeStyle="#145b35";ctx.lineWidth=1;
  [0.25,0.5,0.75,1].forEach(f=>{ctx.beginPath();ctx.arc(cx,cy,maxR*f,Math.PI,Math.PI*2);ctx.stroke();});
  ctx.beginPath();ctx.moveTo(20,cy);ctx.lineTo(w-20,cy);ctx.stroke();
  [0,45,90,135,180].forEach(a=>{const rad=Math.PI-a*Math.PI/180;ctx.beginPath();ctx.moveTo(cx,cy);ctx.lineTo(cx+Math.cos(rad)*maxR,cy-Math.sin(rad)*maxR);ctx.stroke();});
  const rad=Math.PI-radarAngle*Math.PI/180;ctx.strokeStyle="#4cff91";ctx.lineWidth=3;ctx.shadowColor="#39ff83";ctx.shadowBlur=12;ctx.beginPath();ctx.moveTo(cx,cy);ctx.lineTo(cx+Math.cos(rad)*maxR,cy-Math.sin(rad)*maxR);ctx.stroke();ctx.shadowBlur=0;
  if(radarDistance!==null&&radarDistance<=200){const rr=radarDistance/200*maxR;const x=cx+Math.cos(rad)*rr,y=cy-Math.sin(rad)*rr;ctx.fillStyle="#7dffad";ctx.shadowColor="#48ff8c";ctx.shadowBlur=15;ctx.beginPath();ctx.arc(x,y,6,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;}
  ctx.fillStyle="#55d98c";ctx.font="14px monospace";ctx.fillText("0°",18,cy-9);ctx.fillText("90°",cx+8,24);ctx.fillText("180°",w-58,cy-9);
}
drawRadar();updateSpeed();setActiveMode(null);setStatus(false,"Not connected");
