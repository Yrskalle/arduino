import { SerialTransport } from './serial-transport.js';
import { setupWeather, WX_CODES } from './weather.js';

const WINDOW_MS = 30_000;
const LOG_LIMIT = 200;

const $ = (id) => document.getElementById(id);
const ui = {
  status: $('status'),
  connect: $('connect'),
  unsupported: $('unsupported'),
  ledIndicator: $('led-indicator'),
  ledText: $('led-text'),
  btnIndicator: $('btn-indicator'),
  btnText: $('btn-text'),
  pwm: $('pwm'),
  pwmIndicator: $('pwm-indicator'),
  pwmText: $('pwm-text'),
  ledToggle: $('led-toggle'),
  a0Value: $('a0-value'),
  chart: $('a0-chart'),
  tooltip: $('a0-tooltip'),
  rate: $('rate'),
  log: $('log'),
  sendForm: $('send-form'),
  sendInput: $('send-input'),
  sendButton: $('send-button'),
};

const transport = new SerialTransport();
const samples = []; // { t: timestamp in ms, v: 0-1023 }
let ledOn = false;
let hoverX = null;

// ---------- Connection ----------

function setConnected(connected, message) {
  ui.status.dataset.state = connected ? 'connected' : (message ? 'error' : 'disconnected');
  ui.status.textContent = message || (connected ? 'Ansluten' : 'Inte ansluten');
  ui.connect.textContent = connected ? 'Koppla från' : 'Anslut';
  for (const el of [ui.ledToggle, ui.pwm, ui.rate, ui.sendInput, ui.sendButton]) {
    el.disabled = !connected;
  }
}

ui.connect.addEventListener('click', async () => {
  if (transport.connected) {
    await transport.disconnect();
    return;
  }
  try {
    await transport.connect();
    setConnected(true);
    addLog('Ansluten. Arduinon startar om, vänta på HELLO …', 'info');
  } catch (error) {
    if (error.name === 'NotFoundError') return; // The user closed the port picker.
    setConnected(false, 'Kunde inte ansluta');
    addLog(error.message, 'err');
  }
});

transport.onClose = () => {
  setConnected(false);
  addLog('Frånkopplad.', 'info');
};

// ---------- Protocol ----------

transport.onLine = (line) => {
  const [command, argument] = line.split(' ');
  switch (command) {
    case 'A0': {
      const value = Number(argument);
      if (Number.isFinite(value)) addSample(value);
      return; // Too frequent for the log.
    }
    case 'HELLO':
      // The board restarts when the page connects: give it the weather light again.
      send(`WX ${WX_CODES[weather.status()]}`);
      break;
    case 'LED':
      ledOn = argument === '1';
      renderLed();
      break;
    case 'BTN': {
      const pressed = argument === '1';
      ui.btnIndicator.dataset.pressed = String(pressed);
      ui.btnText.textContent = `Knappen (pin 2): ${pressed ? 'intryckt' : 'släppt'}`;
      break;
    }
    case 'PWM': {
      const level = Number(argument);
      // Don't move the slider under the user's finger while they drag it.
      if (Number.isFinite(level) && !pwmDragging) ui.pwm.value = level;
      if (Number.isFinite(level)) renderPwm(level);
      break;
    }
    case 'RATE':
      if ([...ui.rate.options].some((o) => o.value === argument)) ui.rate.value = argument;
      break;
  }
  addLog(line, command === 'ERR' ? 'err' : 'in');
};

async function send(line) {
  try {
    addLog(line, 'out');
    await transport.send(line);
  } catch (error) {
    addLog(error.message, 'err');
  }
}

ui.ledToggle.addEventListener('click', () => send(ledOn ? 'LED 0' : 'LED 1'));
// Dragging the slider fires many input events; send at most one command per
// PWM_SEND_MS and always the final value, so the serial line is not flooded.
const PWM_SEND_MS = 50;
let pwmDragging = false;
let pwmSendTimer = null;
let pwmLastSent = null;

function sendPwm() {
  pwmSendTimer = null;
  const level = ui.pwm.value;
  if (level === pwmLastSent) return;
  pwmLastSent = level;
  send(`PWM ${level}`);
}

ui.pwm.addEventListener('input', () => {
  pwmDragging = true;
  renderPwm(Number(ui.pwm.value));
  if (pwmSendTimer === null) pwmSendTimer = setTimeout(sendPwm, PWM_SEND_MS);
});
ui.pwm.addEventListener('change', () => {
  pwmDragging = false;
  clearTimeout(pwmSendTimer);
  sendPwm();
});

ui.rate.addEventListener('change', () => send(`RATE ${ui.rate.value}`));
ui.sendForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const line = ui.sendInput.value.trim();
  if (!line) return;
  send(line);
  ui.sendInput.value = '';
});

// ---------- Rendering ----------

function renderLed() {
  ui.ledIndicator.dataset.on = String(ledOn);
  ui.ledText.textContent = ledOn ? 'Tänd' : 'Släckt';
  ui.ledToggle.textContent = ledOn ? 'Släck' : 'Tänd';
}

function renderPwm(level) {
  ui.pwmText.textContent = `${Math.round((level / 255) * 100)} %`;
  // Dim but visible when off, so the indicator never disappears entirely.
  ui.pwmIndicator.style.opacity = String(level === 0 ? 0.15 : 0.3 + (level / 255) * 0.7);
}

function addLog(text, kind = 'in') {
  const prefix = { out: '→ ', in: '← ', err: '! ', info: '· ' }[kind];
  const row = document.createElement('div');
  row.className = kind;
  row.textContent = `${new Date().toLocaleTimeString('sv-SE')}  ${prefix}${text}`;
  ui.log.append(row);
  while (ui.log.childElementCount > LOG_LIMIT) ui.log.firstElementChild.remove();
  ui.log.scrollTop = ui.log.scrollHeight;
}

function addSample(value) {
  const now = performance.now();
  samples.push({ t: now, v: value });
  while (samples.length && samples[0].t < now - WINDOW_MS) samples.shift();
  ui.a0Value.textContent = value;
}

function css(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function drawChart() {
  const canvas = ui.chart;
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const left = 36;
  const top = 8;
  const bottom = height - 20;
  const right = width - 4;
  const now = performance.now();
  const x = (t) => right - ((now - t) / WINDOW_MS) * (right - left);
  const y = (v) => bottom - (v / 1023) * (bottom - top);

  // Recessive grid and axis labels.
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = css('--text-secondary');
  ctx.strokeStyle = css('--grid');
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const value of [0, 512, 1023]) {
    ctx.beginPath();
    ctx.moveTo(left, Math.round(y(value)) + 0.5);
    ctx.lineTo(right, Math.round(y(value)) + 0.5);
    ctx.stroke();
    ctx.fillText(String(value), left - 6, y(value));
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  for (const seconds of [30, 20, 10, 0]) {
    ctx.textAlign = seconds === 30 ? 'left' : seconds === 0 ? 'right' : 'center';
    ctx.fillText(seconds === 0 ? 'nu' : `-${seconds} s`, x(now - seconds * 1000), height - 4);
  }

  // The line itself.
  if (samples.length > 1) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, 0, right - left, height);
    ctx.clip();
    ctx.strokeStyle = css('--series-1');
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    samples.forEach((s, i) => (i === 0 ? ctx.moveTo(x(s.t), y(s.v)) : ctx.lineTo(x(s.t), y(s.v))));
    ctx.stroke();
    ctx.restore();
  }

  // Hover crosshair and tooltip.
  if (hoverX !== null && hoverX >= left && samples.length) {
    const t = now - ((right - hoverX) / (right - left)) * WINDOW_MS;
    let nearest = samples[0];
    for (const s of samples) if (Math.abs(s.t - t) < Math.abs(nearest.t - t)) nearest = s;
    const px = x(nearest.t);
    ctx.strokeStyle = css('--text-secondary');
    ctx.beginPath();
    ctx.moveTo(Math.round(px) + 0.5, top);
    ctx.lineTo(Math.round(px) + 0.5, bottom);
    ctx.stroke();
    ctx.fillStyle = css('--series-1');
    ctx.strokeStyle = css('--surface-1');
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(px, y(nearest.v), 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ui.tooltip.hidden = false;
    ui.tooltip.textContent = `${nearest.v}  ·  ${((now - nearest.t) / 1000).toFixed(1)} s sedan`;
    const tipWidth = ui.tooltip.offsetWidth;
    ui.tooltip.style.left = `${Math.min(Math.max(px - tipWidth / 2, 0), width - tipWidth)}px`;
  } else {
    ui.tooltip.hidden = true;
  }

  requestAnimationFrame(drawChart);
}

ui.chart.addEventListener('pointermove', (event) => {
  hoverX = event.offsetX;
});
ui.chart.addEventListener('pointerleave', () => {
  hoverX = null;
});

// ---------- Start ----------

const weather = setupWeather((status) => {
  if (transport.connected) send(`WX ${WX_CODES[status]}`);
});

if (!SerialTransport.isSupported()) {
  ui.unsupported.hidden = false;
  ui.connect.disabled = true;
}
renderLed();
setConnected(false);
requestAnimationFrame(drawChart);
