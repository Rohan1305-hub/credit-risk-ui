"use strict";
const $ = (id) => document.getElementById(id);
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const NUMERIC = ["loan_amnt", "annual_inc", "dti", "int_rate"];
const TEXT = ["grade", "sub_grade", "addr_state", "purpose"];
const pct = (v) => (v * 100).toFixed(2) + "%";
const base = () => $("apiBase").value.trim().replace(/\/+$/, "");

async function api(path, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90000);
  try {
    const res = await fetch(base() + path, { ...options, signal: ctrl.signal });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* HTML or empty error page */ }
    if (!res.ok) {
      let detail = data?.detail;
      if (Array.isArray(detail)) detail = detail.map((e) => `${e.loc?.slice(1).join(".")}: ${e.msg}`).join("; ");
      if ([502, 503, 504].includes(res.status)) detail = `${detail || "Service unavailable."} It may still be waking up; retry shortly.`;
      throw new Error(`HTTP ${res.status}: ${detail || text.slice(0, 200) || res.statusText}`);
    }
    if (!data) throw new Error("The server did not return JSON. Check the API base URL.");
    return data;
  } catch (err) {
    if (err.name === "AbortError") throw new Error("No response after 90s. Try again.");
    if (err instanceof TypeError) throw new Error("Could not reach the API. Check the URL, CORS settings, or wait for a cold start.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function setStatus(id, message, tone = "") {
  $(id).textContent = message;
  $(id).className = "status " + tone;
}

function syncSubGrades(selected = "") {
  const grade = $("grade").value;
  const sub = $("sub_grade");
  sub.replaceChildren(new Option(grade ? "Not provided" : "Choose a grade first", ""));
  if (grade) for (let i = 1; i <= 5; i++) sub.add(new Option(grade + i));
  sub.disabled = !grade;
  sub.value = selected;
}

const PRESETS = {
  low: { applicant_id: "sample-low-001", loan_amnt: 8000, annual_inc: 120000, dti: 8, int_rate: 7.5, grade: "A", sub_grade: "A2", addr_state: "CA", purpose: "credit_card" },
  high: { applicant_id: "sample-high-001", loan_amnt: 35000, annual_inc: 32000, dti: 38, int_rate: 27.5, grade: "F", sub_grade: "F4", addr_state: "NV", purpose: "small_business" },
};

function applyPreset(values) {
  for (const [key, value] of Object.entries(values)) $(key).value = value;
  syncSubGrades(values.sub_grade);
  setStatus("formError", "");
}

// Blank fields are omitted, so the API applies its None defaults.
function buildPayload() {
  const features = {};
  for (const key of NUMERIC) if ($(key).value !== "") features[key] = Number($(key).value);
  for (const key of TEXT) if ($(key).value.trim()) features[key] = $(key).value.trim();
  return { applicant_id: $("applicant_id").value.trim(), features };
}

const frames = {};
function countUp(id, target, format = pct) {
  const el = $(id);
  const start = performance.now();
  cancelAnimationFrame(frames[id]);
  if (reduced.matches) { el.textContent = format(target); return; }
  const step = (now) => {
    const t = Math.min(1, Math.max(0, (now - start) / 1100));
    el.textContent = format(target * (1 - (1 - t) ** 3));
    if (t < 1) frames[id] = requestAnimationFrame(step);
  };
  frames[id] = requestAnimationFrame(step);
}

function showResult(data) {
  $("emptyState").hidden = true;
  $("result").hidden = false;
  $("resultCard").classList.toggle("declined", data.decision === "DECLINE");
  $("result").getBoundingClientRect(); // lay out before transitioning
  $("gaugeArc").style.strokeDashoffset = 100 - data.calibrated_pd * 100;
  // A round line cap would draw a dot at exactly 0%.
  $("gaugeArc").style.opacity = data.calibrated_pd > 0 ? 1 : 0;
  $("meterFill").style.transform = `scaleX(${data.calibrated_pd})`;
  $("meterMark").style.left = pct(data.threshold);

  countUp("gaugeText", data.calibrated_pd, (v) => (v * 100).toFixed(1) + "%");
  countUp("calPd", data.calibrated_pd);
  countUp("rawPd", data.raw_pd);
  countUp("threshold", data.threshold);

  const badge = $("badge");
  badge.textContent = data.decision;
  badge.classList.remove("pop");
  void badge.offsetWidth;
  badge.classList.add("pop");

  const rows = {
    Applicant: data.applicant_id, Model: data.model_name, Calibration: data.calibration_method,
    "Request ID": data.request_id, Logged: new Date(data.logged_at_utc).toLocaleString(),
  };
  $("meta").replaceChildren(...Object.entries(rows).flatMap(([k, v]) => {
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = k;
    dd.textContent = v;
    return [dt, dd];
  }));
  dispatchEvent(new CustomEvent("scored", { detail: data.decision }));
  $("rawJson").textContent = JSON.stringify(data, null, 2);
}

let logCall = 0;
async function loadLogs() {
  const call = ++logCall;
  setStatus("logStatus", "Loading history…");
  try {
    const started = performance.now();
    const data = await api("/logs?limit=20");
    if (call !== logCall) return;
    $("logRows").replaceChildren(...data.logs.map((log) => {
      const tr = document.createElement("tr");
      const cells = [log.id, new Date(log.logged_at_utc).toLocaleString(), log.applicant_id, log.request_id,
        log.model_name, log.calibration_method, pct(log.raw_pd), pct(log.calibrated_pd), pct(log.threshold), log.decision];
      for (const value of cells) tr.insertCell().textContent = value;
      const tone = log.decision === "DECLINE" ? "bad" : "good";
      const pill = document.createElement("span");
      pill.className = "pill " + tone;
      pill.textContent = log.decision;
      tr.lastChild.replaceChildren(pill);
      [[6, log.raw_pd], [7, log.calibrated_pd]].forEach(([i, v]) => {
        tr.cells[i].className = "num " + tone;
        tr.cells[i].style.setProperty("--p", v * 100 + "%");
      });
      return tr;
    }));
    setStatus("logStatus", data.count ? `${data.count} rows returned in ${Math.round(performance.now() - started)} ms (including network).` : "No scores yet. Score an applicant to start the history.");
  } catch (err) {
    if (call === logCall) setStatus("logStatus", err.message, "bad");
  }
}

$("scoreForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = buildPayload();
  if (!payload.applicant_id) return setStatus("formError", "Enter an applicant ID.", "bad");
  const button = $("scoreBtn");
  button.disabled = true;
  button.classList.add("loading");
  button.textContent = "Scoring…";
  setStatus("formError", "");
  try {
    showResult(await api("/score", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }));
    loadLogs();
  } catch (err) {
    setStatus("formError", err.message, "bad");
  } finally {
    button.disabled = false;
    button.classList.remove("loading");
    button.textContent = "Score applicant";
  }
});

$("healthBtn").addEventListener("click", async () => {
  $("healthBtn").disabled = true;
  setStatus("healthStatus", "Checking… a cold start can take about 50s.");
  try {
    const h = await api("/health");
    setStatus("healthStatus", `API is ${h.status}. Model ${h.model_name}, ${h.calibration_method} calibration, threshold ${pct(h.threshold)}.`, "good");
    loadLogs();
  } catch (err) {
    setStatus("healthStatus", err.message, "bad");
  } finally {
    $("healthBtn").disabled = false;
  }
});

$("docsBtn").addEventListener("click", () => window.open(base() + "/docs", "_blank", "noopener"));
$("refreshBtn").addEventListener("click", loadLogs);
$("apiBase").addEventListener("change", loadLogs);
$("lowBtn").addEventListener("click", () => applyPreset(PRESETS.low));
$("highBtn").addEventListener("click", () => applyPreset(PRESETS.high));
$("grade").addEventListener("change", () => syncSubGrades());
$("addr_state").addEventListener("input", (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, "");
});

loadLogs();

// Background: a drifting network of data points that reacts to the pointer and results.
const canvas = $("bg");
const ctx = canvas.getContext("2d");
const mouse = { x: -999, y: -999 };
let dots = [], color = "110,168,254", wave = 1, frame = 0;

function resize() {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = innerWidth * ratio;
  canvas.height = innerHeight * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const count = Math.min(90, Math.floor(innerWidth * innerHeight / 14000));
  if (dots.length !== count) dots = Array.from({ length: count }, () => ({
    x: Math.random() * innerWidth, y: Math.random() * innerHeight,
    vx: (Math.random() - 0.5) * 0.5, vy: (Math.random() - 0.5) * 0.5,
  }));
  if (reduced.matches) draw();
}

function line(a, b, limit, strength) {
  const d = Math.hypot(a.x - b.x, a.y - b.y);
  if (d >= limit) return;
  ctx.strokeStyle = `rgba(${color},${(1 - d / limit) * strength})`;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

function draw() {
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  const speed = reduced.matches ? 0 : $("scoreBtn").classList.contains("loading") ? 4 : 1;
  dots.forEach((dot, i) => {
    dot.x = (dot.x + dot.vx * speed + innerWidth) % innerWidth;
    dot.y = (dot.y + dot.vy * speed + innerHeight) % innerHeight;
    ctx.fillStyle = `rgba(${color},.75)`;
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, 1.8, 0, Math.PI * 2);
    ctx.fill();
    for (let j = i + 1; j < dots.length; j++) line(dot, dots[j], 120, 0.22);
    line(dot, mouse, 180, 0.6);
  });
  if (wave < 1) { // ripple after a score
    wave += 0.012;
    ctx.strokeStyle = `rgba(${color},${Math.max(0, 1 - wave) * 0.5})`;
    ctx.beginPath();
    ctx.arc(innerWidth / 2, innerHeight / 2, wave * Math.max(innerWidth, innerHeight), 0, Math.PI * 2);
    ctx.stroke();
  }
}

function animate() {
  draw();
  frame = requestAnimationFrame(animate);
}
function startMotion() {
  cancelAnimationFrame(frame);
  if (reduced.matches) draw();
  else animate();
}

function burst(el, hue) {
  const box = el.getBoundingClientRect();
  for (let i = 0; i < 36; i++) {
    const spark = document.createElement("span");
    spark.className = "spark";
    spark.style.cssText = `left:${box.left + box.width / 2}px;top:${box.top + box.height / 2}px;background:hsl(${hue + Math.random() * 60} 85% 65%)`;
    document.body.append(spark);
    const angle = Math.random() * Math.PI * 2;
    const reach = 60 + Math.random() * 130;
    spark.animate([
      { transform: "none", opacity: 1 },
      { transform: `translate(${Math.cos(angle) * reach}px, ${Math.sin(angle) * reach + 60}px) rotate(400deg)`, opacity: 0 },
    ], { duration: 1100, easing: "cubic-bezier(.15,.8,.3,1)" }).onfinish = () => spark.remove();
  }
}

addEventListener("scored", ({ detail }) => {
  const approved = detail === "APPROVE";
  color = approved ? "62,207,142" : "255,107,107";
  wave = 0;
  if (reduced.matches) return draw();
  $("resultCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
  if (approved) setTimeout(() => burst($("badge"), 130), 600);
});

addEventListener("pointermove", (e) => {
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  const card = e.target.closest?.(".card");
  if (!card) return;
  const box = card.getBoundingClientRect();
  card.style.setProperty("--x", e.clientX - box.left + "px");
  card.style.setProperty("--y", e.clientY - box.top + "px");
});
addEventListener("resize", resize);
reduced.addEventListener("change", startMotion);
resize();
startMotion();