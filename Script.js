/* =========================================================
   0. DESMOS Offline Time-Bound License Manager
   Plans: M (Monthly), Y (Yearly), L (Lifetime)
   ========================================================= */

// इस SECRET_SALT को अपनी पसंद से बदल लें (और keygen.html में भी बिल्कुल यही रखें)
const SECRET_SALT = "DESMOS_AMAR_PRIVATE_KEY_2026_!@#";

const LIC_KEY = "desmos_license_data";
const DEV_KEY = "desmos_device_id";
const TIME_KEY = "desmos_last_seen_ts";

// 1. यूनिक Device ID बनाएँ / लाएँ
function getDeviceId() {
  let id = localStorage.getItem(DEV_KEY);
  if (!id) {
    const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
    id = "DSM-" + rand;
    localStorage.setItem(DEV_KEY, id);
  }
  return id;
}

// 2. हल्का SHA-256 सिग्नेचर बनाने वाला फ़ंक्शन (Web Crypto API)
async function generateSignature(deviceId, plan, expiryStr) {
  const raw = `${deviceId}|${plan}|${expiryStr}|${SECRET_SALT}`;
  const buf = new TextEncoder().encode(raw);
  const hashBuf = await crypto.subtle.digest("SHA-256", buf);
  const hex = Array.from(new Uint8Array(hashBuf))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return hex.slice(0, 8);
}

// 3. एक्सेस कोड चेक करें और सेव करें
// कोड फॉर्मेट: PLAN-YYYYMMDD-SIGNATURE (जैसे Y-20271220-9F3A1B2C)
async function activateLicense(accessCode) {
  const parts = accessCode.trim().toUpperCase().split("-");
  if (parts.length !== 3) {
    return { ok: false, msg: "गलत एक्सेस कोड फॉर्मेट!" };
  }

  const [plan, expiryStr, providedSig] = parts;
  if (!["M", "Y", "L"].includes(plan)) {
    return { ok: false, msg: "अमान्य प्लान टाइप!" };
  }

  const deviceId = getDeviceId();
  const expectedSig = await generateSignature(deviceId, plan, expiryStr);

  if (providedSig !== expectedSig) {
    return { ok: false, msg: "यह कोड इस डिवाइस के लिए अमान्य है!" };
  }

  if (plan !== "L") {
    const expDate = parseYYYYMMDD(expiryStr);
    if (!expDate || Date.now() > expDate.getTime()) {
      return { ok: false, msg: "यह एक्सेस कोड एक्सपायर हो चुका है!" };
    }
  }

  localStorage.setItem(LIC_KEY, JSON.stringify({ plan, expiryStr, sig: providedSig }));
  localStorage.setItem(TIME_KEY, String(Date.now()));
  return { ok: true, plan, expiryStr };
}

// 4. ऐप खुलते ही लाइसेंस की वैधता चेक करें
async function checkLicenseStatus() {
  const saved = JSON.parse(localStorage.getItem(LIC_KEY) || "null");
  if (!saved) return { valid: false, reason: "लाइसेंस एक्टिव नहीं है।" };

  const deviceId = getDeviceId();
  const expectedSig = await generateSignature(deviceId, saved.plan, saved.expiryStr);
  if (saved.sig !== expectedSig) {
    return { valid: false, reason: "लाइसेंस डेटा में छेड़छाड़ पाई गई।" };
  }

  // एंटी-चीट: फोन की तारीख पीछे करने से रोकें
  const now = Date.now();
  const lastSeen = Number(localStorage.getItem(TIME_KEY) || 0);
  if (now + 60000 < lastSeen) {
    return { valid: false, reason: "फोन की तारीख बदली गई है। नया एक्सेस कोड दर्ज करें।" };
  }
  localStorage.setItem(TIME_KEY, String(Math.max(now, lastSeen)));

  if (saved.plan === "L") {
    return { valid: true, label: "Lifetime Access" };
  }

  const expDate = parseYYYYMMDD(saved.expiryStr);
  if (!expDate || now > expDate.getTime()) {
    return { valid: false, reason: "आपका एक्सेस समाप्त हो गया है। नया कोड लें।" };
  }

  const daysLeft = Math.ceil((expDate.getTime() - now) / (1000 * 60 * 60 * 24));
  const label = saved.plan === "M" ? `Monthly (${daysLeft} दिन शेष)` : `Yearly (${daysLeft} दिन शेष)`;
  return { valid: true, label };
}

function parseYYYYMMDD(str) {
  if (!/^\d{8}$/.test(str)) return null;
  const y = Number(str.slice(0, 4));
  const m = Number(str.slice(4, 6)) - 1;
  const d = Number(str.slice(6, 8));
  return new Date(y, m, d, 23, 59, 59);
}

/* =========================================================
   DESMOS: Splash + 0..1 Boot Animation + Encrypted ntfy.sh
   Multi-Room Chat + Media Preview + Room-Gated WebRTC Call
   ========================================================= */

const STORAGE_KEY = "desmos_config_v1";
const MAX_MEDIA_BYTES = 14 * 1024 * 1024; // ~14 MB safe limit for ntfy.sh

// Default config
let config = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") || {
  prefix: "desmos_demo_x9",
  rooms: ["1", "2", "3"],
  password: "change_me_now",
  name: "User_" + Math.floor(100 + Math.random() * 900),
  pin: "1111"
};

let clientId = localStorage.getItem("desmos_client_id");
if (!clientId) {
  clientId = "cid_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  localStorage.setItem("desmos_client_id", clientId);
}

// App State
let calcExpr = "";
let activeRoom = config.rooms[0] || "1";
let isChatOpen = false;
let seenIds = new Set();
let roomMessages = {}; // { "1": [msgObj...] }
let unreadCounts = {}; // { "1": 0 }
let eventSources = {}; // { "1": EventSource }
let appInitialized = false;

// WebRTC State
let peerConn = null;
let localStream = null;
let callRoom = null;
const RTC_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" }
  ]
};

// DOM References
const splashEl = document.getElementById("desmos-splash");
const bootStatusEl = document.getElementById("boot-status");
const calcScreen = document.getElementById("calc-screen");
const chatScreen = document.getElementById("chat-screen");
const exprEl = document.getElementById("calc-expression");
const resEl = document.getElementById("calc-result");

// License DOM References
const licenseScreen = document.getElementById("license-screen");
const licDeviceIdEl = document.getElementById("lic-device-id");
const btnCopyDevId = document.getElementById("btn-copy-dev-id");
const licCodeInput = document.getElementById("lic-code-input");
const licErrorEl = document.getElementById("lic-error");
const btnActivateLic = document.getElementById("btn-activate-lic");

const configModal = document.getElementById("config-modal");
const cfgPrefix = document.getElementById("cfg-prefix");
const cfgRooms = document.getElementById("cfg-rooms");
const cfgPass = document.getElementById("cfg-pass");
const cfgName = document.getElementById("cfg-name");
const cfgPin = document.getElementById("cfg-pin");

const roomTabsEl = document.getElementById("room-tabs");
const activeRoomTitle = document.getElementById("active-room-title");
const chatMessagesEl = document.getElementById("chat-messages");
const msgInput = document.getElementById("msg-input");
const fileInput = document.getElementById("file-input");

const callBar = document.getElementById("call-bar");
const callStateText = document.getElementById("call-state-text");
const btnAnswerCall = document.getElementById("btn-answer-call");
const btnEndCall = document.getElementById("btn-end-call");
const remoteAudio = document.getElementById("remote-audio");

/* ---------------- 1. Boot, Splash & License Check ---------------- */
window.addEventListener("DOMContentLoaded", () => {
  initCalculator();
  initConfigUI();
  initChatUI();
  initLicenseUI();

  // Splash logo for 1.4s -> License Check -> Boot Animation
  setTimeout(async () => {
    splashEl.classList.add("hide");
    await verifyAndStartApp();
  }, 1400);
});

async function verifyAndStartApp() {
  const status = await checkLicenseStatus();
  if (!status.valid) {
    showLicenseLock(status.reason);
    return;
  }

  if (licenseScreen) licenseScreen.classList.add("hidden");
  if (!appInitialized) {
    connectAllRooms();
    appInitialized = true;
  }
  runNumberBootAnimation(status.label);
}

function showLicenseLock(reason) {
  if (!licenseScreen) return;
  if (licDeviceIdEl) licDeviceIdEl.value = getDeviceId();
  if (licErrorEl) licErrorEl.textContent = reason || "";
  licenseScreen.classList.remove("hidden");
}

function initLicenseUI() {
  if (!licenseScreen) return;

  if (btnCopyDevId) {
    btnCopyDevId.addEventListener("click", async () => {
      const id = getDeviceId();
      try {
        await navigator.clipboard.writeText(id);
        btnCopyDevId.textContent = "Copied!";
      } catch {
        licDeviceIdEl.select();
        document.execCommand("copy");
        btnCopyDevId.textContent = "Copied!";
      }
      setTimeout(() => { btnCopyDevId.textContent = "Copy"; }, 1800);
    });
  }

  if (btnActivateLic) {
    btnActivateLic.addEventListener("click", async () => {
      const code = licCodeInput.value.trim();
      if (!code) {
        licErrorEl.textContent = "कृपया एक्सेस कोड दर्ज करें।";
        return;
      }
      const res = await activateLicense(code);
      if (!res.ok) {
        licErrorEl.textContent = res.msg;
        return;
      }
      licErrorEl.textContent = "";
      licCodeInput.value = "";
      await verifyAndStartApp();
    });
  }
}

function runNumberBootAnimation(planLabel) {
  const sequence = ["0", "9", "8", "7", "6", "5", "4", "3", "2", "1"];
  const colors = [
    "#00e5ff", "#ff4081", "#7c4dff", "#ff9100", "#00e676",
    "#ffd600", "#ff1744", "#40c4ff", "#ea80fc", "#69f0ae"
  ];
  const stepDelay = 120;

  sequence.forEach((num, idx) => {
    const btn = document.querySelector(`.num-btn[data-num="${num}"]`);
    if (!btn) return;
    setTimeout(() => {
      btn.style.setProperty("--glow-color", colors[idx % colors.length]);
      btn.classList.add("boot-glow");
      setTimeout(() => {
        btn.classList.remove("boot-glow");
        btn.style.removeProperty("--glow-color");
      }, 180);

      if (idx === sequence.length - 1) {
        setTimeout(() => {
          bootStatusEl.textContent = planLabel
            ? `Application ready to use • ${planLabel}`
            : "Application ready to use";
          bootStatusEl.style.opacity = "1";
          setTimeout(() => { bootStatusEl.style.opacity = "0"; }, 3000);
        }, 200);
      }
    }, idx * stepDelay);
  });
}

/* ---------------- 2. Calculator Logic ---------------- */
function initCalculator() {
  document.querySelectorAll(".num-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.num;
      calcExpr += val;
      updateCalcDisplay();
    });
  });

  document.querySelectorAll("[data-action]").forEach(btn => {
    btn.addEventListener("click", () => {
      const act = btn.dataset.action;
      if (act === "clear") {
        calcExpr = "";
        resEl.textContent = "0";
      } else if (act === "backspace") {
        calcExpr = calcExpr.slice(0, -1);
      } else if (act === "dot") {
        calcExpr += ".";
      } else if (act === "op") {
        calcExpr += btn.dataset.val;
      } else if (act === "equals") {
        handleEquals();
        return;
      }
      updateCalcDisplay();
    });
  });
}

function updateCalcDisplay() {
  exprEl.textContent = calcExpr;
  if (!calcExpr) resEl.textContent = "0";
}

function handleEquals() {
  const trimmed = calcExpr.trim();
  // Check unlock PIN
  if (trimmed === String(config.pin)) {
    calcExpr = "";
    updateCalcDisplay();
    openChatScreen(config.rooms[0] || "1");
    return;
  }
  // Safe arithmetic evaluation
  try {
    if (!/^[0-9+\-*/%.() ]+$/.test(trimmed)) return;
    const out = Function(`"use strict"; return (${trimmed})`)();
    resEl.textContent = Number.isFinite(out) ? String(out) : "Error";
    calcExpr = String(out);
  } catch {
    resEl.textContent = "Error";
  }
}

/* ---------------- 3. Config Modal ---------------- */
function initConfigUI() {
  document.getElementById("open-config-btn").addEventListener("click", () => {
    cfgPrefix.value = config.prefix;
    cfgRooms.value = config.rooms.join(",");
    cfgPass.value = config.password;
    cfgName.value = config.name;
    cfgPin.value = config.pin;
    configModal.classList.remove("hidden");
  });

  document.getElementById("cfg-cancel").addEventListener("click", () => {
    configModal.classList.add("hidden");
  });

  document.getElementById("cfg-save").addEventListener("click", () => {
    const rooms = cfgRooms.value
      .split(",")
      .map(r => r.trim())
      .filter(r => /^[1-9]$/.test(r));

    config = {
      prefix: cfgPrefix.value.trim() || "desmos_demo_x9",
      rooms: rooms.length ? [...new Set(rooms)] : ["1"],
      password: cfgPass.value || "change_me_now",
      name: cfgName.value.trim() || "User",
      pin: cfgPin.value.trim() || "1111"
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    configModal.classList.add("hidden");
    reconnectAllRooms();
    renderRoomTabs();
  });
}

/* ---------------- 4. Web Crypto API (AES-GCM) ---------------- */
async function deriveKey(password, roomId) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: enc.encode("desmos_salt_" + config.prefix + "_" + roomId),
      iterations: 50000,
      hash: "SHA-256"
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptPayload(obj, roomId) {
  const key = await deriveKey(config.password, roomId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(obj));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
  return {
    iv: arrayBufToBase64(iv),
    ct: arrayBufToBase64(cipher)
  };
}

async function decryptPayload(encObj, roomId) {
  const key = await deriveKey(config.password, roomId);
  const iv = base64ToArrayBuf(encObj.iv);
  const ct = base64ToArrayBuf(encObj.ct);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return JSON.parse(new TextDecoder().decode(plain));
}

function arrayBufToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToArrayBuf(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

/* ---------------- 5. ntfy.sh Multi-Room Messaging ---------------- */
function getTopic(roomId) {
  return `${config.prefix}_r${roomId}`;
}

function reconnectAllRooms() {
  Object.values(eventSources).forEach(es => es.close());
  eventSources = {};
  connectAllRooms();
}

function connectAllRooms() {
  config.rooms.forEach(roomId => {
    if (!roomMessages[roomId]) roomMessages[roomId] = [];
    if (unreadCounts[roomId] == null) unreadCounts[roomId] = 0;

    const topic = getTopic(roomId);
    const es = new EventSource(`https://ntfy.sh/${encodeURIComponent(topic)}/sse`);

    es.onmessage = async (event) => {
      try {
        const envelope = JSON.parse(event.data);
        if (!envelope.message) return;
        const parsed = JSON.parse(envelope.message);

        // Decrypt using room password
        const payload = await decryptPayload(parsed, roomId);
        if (!payload.id || seenIds.has(payload.id)) return;
        seenIds.add(payload.id);

        if (payload.type === "rtc") {
          handleRtcSignal(roomId, payload);
          return;
        }

        roomMessages[roomId].push(payload);
        if (isChatOpen && activeRoom === roomId) {
          renderMessages();
        } else if (payload.senderId !== clientId) {
          unreadCounts[roomId] = (unreadCounts[roomId] || 0) + 1;
          updateRoomIndicators();
        }
      } catch {
        // Ignore non-matching / wrong-password messages silently
      }
    };

    eventSources[roomId] = es;
  });
}

async function sendToRoom(roomId, payload) {
  const topic = getTopic(roomId);
  const encrypted = await encryptPayload(payload, roomId);
  await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify(encrypted)
  });
}

function updateRoomIndicators() {
  // Update number button dots on calculator screen
  for (let i = 1; i <= 9; i++) {
    const dot = document.getElementById(`dot-${i}`);
    if (!dot) continue;
    const count = unreadCounts[String(i)] || 0;
    dot.classList.toggle("visible", count > 0);
  }
  renderRoomTabs();
}

/* ---------------- 6. Chat UI & Media ---------------- */
function initChatUI() {
  document.getElementById("btn-back-calc").addEventListener("click", () => {
    isChatOpen = false;
    chatScreen.classList.remove("active");
    calcScreen.classList.add("active");
    updateRoomIndicators();
  });

  document.getElementById("btn-switch-room").addEventListener("click", () => {
    const idx = config.rooms.indexOf(activeRoom);
    const next = config.rooms[(idx + 1) % config.rooms.length];
    switchRoom(next);
  });

  document.getElementById("btn-send").addEventListener("click", sendTextMessage);
  msgInput.addEventListener("keydown", e => {
    if (e.key === "Enter") sendTextMessage();
  });

  document.getElementById("btn-attach").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", handleFileSelect);

  document.getElementById("btn-audio-call").addEventListener("click", startAudioCall);
  btnAnswerCall.addEventListener("click", answerIncomingCall);
  btnEndCall.addEventListener("click", endCall);
}

async function openChatScreen(roomId) {
  // चैट रूम खोलते समय भी लाइसेंस चेक करें (ताकि एक्सपायर होने पर तुरंत लॉक हो जाए)
  const status = await checkLicenseStatus();
  if (!status.valid) {
    showLicenseLock(status.reason);
    return;
  }

  isChatOpen = true;
  calcScreen.classList.remove("active");
  chatScreen.classList.add("active");
  switchRoom(roomId);
}

function switchRoom(roomId) {
  activeRoom = roomId;
  unreadCounts[roomId] = 0;
  activeRoomTitle.textContent = `Room #${roomId}`;
  updateRoomIndicators();
  renderMessages();
}

function renderRoomTabs() {
  roomTabsEl.innerHTML = "";
  config.rooms.forEach(r => {
    const tab = document.createElement("button");
    tab.className = "room-tab" + (r === activeRoom ? " active" : "");
    tab.textContent = `Room ${r}`;
    const c = unreadCounts[r] || 0;
    if (c > 0) {
      const badge = document.createElement("span");
      badge.className = "tab-badge";
      badge.textContent = c;
      tab.appendChild(badge);
    }
    tab.addEventListener("click", () => switchRoom(r));
    roomTabsEl.appendChild(tab);
  });
}

async function sendTextMessage() {
  const text = msgInput.value.trim();
  if (!text) return;
  msgInput.value = "";
  const msg = {
    id: clientId + "_" + Date.now(),
    type: "text",
    senderId: clientId,
    senderName: config.name,
    text,
    ts: Date.now()
  };
  seenIds.add(msg.id);
  if (!roomMessages[activeRoom]) roomMessages[activeRoom] = [];
  roomMessages[activeRoom].push(msg);
  renderMessages();
  await sendToRoom(activeRoom, msg);
}

async function handleFileSelect(e) {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  if (file.size > MAX_MEDIA_BYTES) {
    alert("फाइल का साइज़ 14 MB से कम रखें (ntfy.sh लिमिट)।");
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    const msg = {
      id: clientId + "_" + Date.now(),
      type: "media",
      senderId: clientId,
      senderName: config.name,
      mime: file.type,
      fileName: file.name,
      dataUrl: reader.result,
      ts: Date.now()
    };
    seenIds.add(msg.id);
    if (!roomMessages[activeRoom]) roomMessages[activeRoom] = [];
    roomMessages[activeRoom].push(msg);
    renderMessages();
    await sendToRoom(activeRoom, msg);
  };
  reader.readAsDataURL(file);
}

function renderMessages() {
  const list = roomMessages[activeRoom] || [];
  chatMessagesEl.innerHTML = "";
  list.forEach(m => {
    const div = document.createElement("div");
    div.className = "msg " + (m.senderId === clientId ? "me" : "other");

    const meta = document.createElement("div");
    meta.className = "msg-meta";
    const t = new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    meta.textContent = `${m.senderName} • ${t}`;
    div.appendChild(meta);

    if (m.type === "text") {
      const txt = document.createElement("div");
      txt.textContent = m.text;
      div.appendChild(txt);
    } else if (m.type === "media") {
      if (m.mime.startsWith("image/")) {
        const img = document.createElement("img");
        img.src = m.dataUrl;
        img.className = "msg-media";
        div.appendChild(img);
      } else if (m.mime.startsWith("audio/")) {
        const aud = document.createElement("audio");
        aud.src = m.dataUrl;
        aud.controls = true;
        aud.className = "msg-media";
        div.appendChild(aud);
      } else if (m.mime.startsWith("video/")) {
        const vid = document.createElement("video");
        vid.src = m.dataUrl;
        vid.controls = true;
        vid.className = "msg-media";
        div.appendChild(vid);
      } else {
        const link = document.createElement("a");
        link.href = m.dataUrl;
        link.download = m.fileName || "file";
        link.textContent = `📄 ${m.fileName || "Download File"}`;
        link.style.color = "#00e5ff";
        div.appendChild(link);
      }
    }
    chatMessagesEl.appendChild(div);
  });
  chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
}

/* ---------------- 7. Room-Gated WebRTC Voice Call ---------------- */
let pendingOffer = null;

async function startAudioCall() {
  if (!isChatOpen) return;
  callRoom = activeRoom;
  showCallBar("Calling Room #" + callRoom + "...", false);

  localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  createPeerConnection();
  localStream.getTracks().forEach(t => peerConn.addTrack(t, localStream));

  const offer = await peerConn.createOffer();
  await peerConn.setLocalDescription(offer);

  await sendToRoom(callRoom, {
    id: clientId + "_rtc_" + Date.now(),
    type: "rtc",
    subtype: "offer",
    senderId: clientId,
    senderName: config.name,
    sdp: offer
  });
}

async function handleRtcSignal(roomId, signal) {
  if (signal.senderId === clientId) return;
  // Room-gated: ignore calls if user isn't inside the same open room
  if (!isChatOpen || activeRoom !== roomId) return;

  if (signal.subtype === "offer") {
    pendingOffer = signal.sdp;
    callRoom = roomId;
    showCallBar(`Incoming call from ${signal.senderName}`, true);
  } else if (signal.subtype === "answer" && peerConn) {
    await peerConn.setRemoteDescription(new RTCSessionDescription(signal.sdp));
    showCallBar("In Call • Room #" + callRoom, false);
  } else if (signal.subtype === "candidate" && peerConn && signal.candidate) {
    await peerConn.addIceCandidate(new RTCIceCandidate(signal.candidate));
  } else if (signal.subtype === "hangup") {
    cleanupCall();
  }
}

async function answerIncomingCall() {
  if (!pendingOffer || !callRoom) return;
  localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  createPeerConnection();
  localStream.getTracks().forEach(t => peerConn.addTrack(t, localStream));

  await peerConn.setRemoteDescription(new RTCSessionDescription(pendingOffer));
  const answer = await peerConn.createAnswer();
  await peerConn.setLocalDescription(answer);
  pendingOffer = null;

  await sendToRoom(callRoom, {
    id: clientId + "_rtc_" + Date.now(),
    type: "rtc",
    subtype: "answer",
    senderId: clientId,
    sdp: answer
  });
  showCallBar("In Call • Room #" + callRoom, false);
}

function createPeerConnection() {
  peerConn = new RTCPeerConnection(RTC_CONFIG);
  peerConn.onicecandidate = (e) => {
    if (e.candidate && callRoom) {
      sendToRoom(callRoom, {
        id: clientId + "_ice_" + Date.now(),
        type: "rtc",
        subtype: "candidate",
        senderId: clientId,
        candidate: e.candidate
      });
    }
  };
  peerConn.ontrack = (e) => {
    remoteAudio.srcObject = e.streams[0];
  };
}

async function endCall() {
  if (callRoom) {
    await sendToRoom(callRoom, {
      id: clientId + "_end_" + Date.now(),
      type: "rtc",
      subtype: "hangup",
      senderId: clientId
    });
  }
  cleanupCall();
}

function cleanupCall() {
  if (peerConn) {
    peerConn.close();
    peerConn = null;
  }
  if (localStream) {
    localStream.getTracks().forEach(t => t.stop());
    localStream = null;
  }
  pendingOffer = null;
  callRoom = null;
  callBar.classList.add("hidden");
}

function showCallBar(text, showAnswer) {
  callStateText.textContent = text;
  btnAnswerCall.classList.toggle("hidden", !showAnswer);
  callBar.classList.remove("hidden");
}
