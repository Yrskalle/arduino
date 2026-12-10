// Weather light: fetches a TAF, evaluates it against the user's minimums
// (see taf.js) and reports green / yellow / red, both on the page and to
// the Arduino through the onStatus callback.

import { parseTaf, evaluateTaf } from './taf.js';

const TAF_URL = 'https://aviationweather.gov/api/data/taf?format=raw&ids=';
const STORAGE_KEY = 'arduino-lab.weather';
const REFETCH_MS = 30 * 60_000;   // A TAF changes at most every few hours.
const REEVALUATE_MS = 60_000;     // The window moves with the clock.
const DEFAULTS = { station: 'ESSA', hours: 3, ceiling: 1500, visibility: 5000, wind: 25 };

// Board letters for each status; 'none' and errors switch the light off.
export const WX_CODES = { green: 'G', yellow: 'Y', red: 'R', none: '0', error: '0' };

const STATUS_TEXT = {
  green: 'Grönt – inom dina minima',
  yellow: 'Gult – bara TEMPO/PROB under dina minima',
  red: 'Rött – under dina minima',
  none: 'TAF:en gäller inte för vald tid',
  error: 'Ingen TAF',
};
const KIND_TEXT = { base: 'Grundprognos', fm: 'FM', becmg: 'BECMG', tempo: 'TEMPO', prob: 'PROB' };

const $ = (id) => document.getElementById(id);

function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

function formatUtc(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())}/${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`;
}

function describeProblem(p) {
  const n = (v) => v.toLocaleString('sv-SE');
  switch (p.type) {
    case 'ceiling': return `Molnbas ${n(p.value)} ft (min ${n(p.limit)})`;
    case 'visibility': return `Sikt ${n(p.value)} m (min ${n(p.limit)})`;
    case 'wind': return `Vind ${p.value} kt (max ${p.limit})`;
    case 'weather': return `Väder ${p.value}`;
    default: return p.type;
  }
}

/**
 * Wires up the weather card. onStatus(status) is called whenever the
 * status changes ('green' | 'yellow' | 'red' | 'none' | 'error').
 * Returns { status() } so the app can resend it after reconnecting.
 */
export function setupWeather(onStatus) {
  const ui = {
    form: $('wx-form'),
    station: $('wx-station'),
    hours: $('wx-hours'),
    ceiling: $('wx-ceiling'),
    visibility: $('wx-visibility'),
    wind: $('wx-wind'),
    lamp: $('wx-lamp'),
    status: $('wx-status'),
    meta: $('wx-meta'),
    findings: $('wx-findings'),
    raw: $('wx-raw'),
    paste: $('wx-paste'),
    pasteButton: $('wx-paste-button'),
  };

  const settings = loadSettings();
  ui.station.value = settings.station;
  ui.hours.value = String(settings.hours);
  ui.ceiling.value = settings.ceiling;
  ui.visibility.value = settings.visibility;
  ui.wind.value = settings.wind;

  let rawTaf = null;
  let fetchedAt = null;
  let source = null; // 'api' or 'manual'
  let currentStatus = 'none';
  let errorText = null;

  function readSettings() {
    const number = (el, fallback) => (Number.isFinite(el.valueAsNumber) ? el.valueAsNumber : fallback);
    const next = {
      station: ui.station.value.trim().toUpperCase(),
      hours: Number(ui.hours.value),
      ceiling: number(ui.ceiling, DEFAULTS.ceiling),
      visibility: number(ui.visibility, DEFAULTS.visibility),
      wind: number(ui.wind, DEFAULTS.wind),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  }

  function setStatus(status) {
    ui.lamp.dataset.status = status;
    if (status !== currentStatus) {
      currentStatus = status;
      onStatus(status);
    }
  }

  function render() {
    ui.findings.replaceChildren();
    if (errorText) {
      setStatus('error');
      ui.status.textContent = `${STATUS_TEXT.error}: ${errorText}`;
      return;
    }
    if (!rawTaf) return;

    const s = readSettings();
    const now = Date.now();
    let taf;
    try {
      taf = parseTaf(rawTaf, now);
    } catch (error) {
      setStatus('error');
      ui.status.textContent = `${STATUS_TEXT.error}: kunde inte tolka TAF:en (${error.message})`;
      return;
    }
    const result = evaluateTaf(taf, s, now, now + s.hours * 3_600_000);
    setStatus(result.status);

    ui.status.textContent = result.status === 'none'
      ? `${STATUS_TEXT.none} (giltig ${formatUtc(taf.validFrom)}–${formatUtc(taf.validTo)})`
      : `${STATUS_TEXT[result.status]} nästa ${s.hours} h`;
    ui.raw.textContent = taf.raw;
    const fetched = source === 'manual' ? 'inklistrad' : `hämtad ${new Date(fetchedAt).toLocaleTimeString('sv-SE')}`;
    ui.meta.textContent = `${taf.station}, utfärdad ${formatUtc(taf.issued)}, ${fetched}`;

    for (const finding of result.findings) {
      const item = document.createElement('li');
      const head = document.createElement('div');
      const kind = KIND_TEXT[finding.kind] + (finding.beforeChange ? ' (före ändringen)' : '');
      head.className = 'wx-finding-head';
      head.textContent = `${formatUtc(finding.from)}–${formatUtc(finding.to)} · ${kind}`;
      const group = document.createElement('code');
      group.textContent = finding.text || '(grundprognos)';
      const problems = document.createElement('div');
      problems.textContent = finding.problems.map(describeProblem).join(', ');
      item.append(head, group, problems);
      ui.findings.append(item);
    }
  }

  async function fetchTaf() {
    const { station } = readSettings();
    if (!/^[A-Z][A-Z0-9]{3}$/.test(station)) {
      errorText = 'skriv en ICAO-kod med fyra tecken, t.ex. ESSA';
      render();
      return;
    }
    ui.status.textContent = `Hämtar TAF för ${station} …`;
    try {
      const response = await fetch(TAF_URL + station, { cache: 'no-store' });
      if (!response.ok) throw new Error(`servern svarade ${response.status}`);
      const text = (await response.text()).trim();
      if (!text) throw new Error(`ingen TAF finns för ${station}`);
      // Only the first TAF if several come back.
      rawTaf = text.split(/\n(?=TAF\b)/)[0];
      fetchedAt = Date.now();
      source = 'api';
      errorText = null;
    } catch (error) {
      errorText = error instanceof TypeError
        ? 'kunde inte nå aviationweather.gov – klistra in TAF:en för hand nedan'
        : error.message;
    }
    render();
  }

  ui.form.addEventListener('submit', (event) => {
    event.preventDefault();
    fetchTaf();
  });
  for (const el of [ui.hours, ui.ceiling, ui.visibility, ui.wind]) {
    el.addEventListener('change', render);
  }
  ui.pasteButton.addEventListener('click', () => {
    const text = ui.paste.value.trim();
    if (!text) return;
    rawTaf = text;
    source = 'manual';
    errorText = null;
    render();
  });

  setInterval(() => { if (source === 'api') fetchTaf(); }, REFETCH_MS);
  setInterval(render, REEVALUATE_MS);
  fetchTaf();

  return { status: () => currentStatus };
}
