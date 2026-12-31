import { createRandom, randomBetween } from './random.ts';
import { BIOMES, DEFAULT_SETTINGS, InvalidSettingsError, LAYOUTS, type MapSettings, validateSettings } from './settings.ts';
import './style.css';
import { drawPreview, type Overlay, OVERLAYS } from './ui/preview.ts';
import { renderSettingsForm } from './ui/settings-form.ts';
import type { MapPreview, WorkerRequest, WorkerResponse } from './worker.ts';

const REPLAN_DELAY_MS = 200;

function getElement<T extends HTMLElement>(id: string, type: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`page has no ${type.name} with id "${id}"`);
  return element;
}

const form = getElement('settings', HTMLFormElement);
const canvas = getElement('preview', HTMLCanvasElement);
const status = getElement('status', HTMLParagraphElement);
const facts = getElement('facts', HTMLDListElement);
const downloadButton = getElement('download', HTMLButtonElement);
const progress = getElement('progress', HTMLProgressElement);
const copyButton = getElement('copy-boxes', HTMLButtonElement);
const boxHint = getElement('box-hint', HTMLParagraphElement);

const settings: MapSettings = { ...DEFAULT_SETTINGS };
const overlays = new Set<Overlay>(['Start boxes', 'Metal', 'Vents']);
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

let preview: MapPreview | undefined;
let isWorkerBusy = false;
/** Settings changed since the last plan was sent. */
let isStale = false;
let replanTimer: number | undefined;

function send(request: WorkerRequest): void {
  isWorkerBusy = true;
  downloadButton.disabled = true;
  worker.postMessage(request);
}

function requestPlan(): void {
  isStale = true;
  if (isWorkerBusy) return;
  try {
    validateSettings(settings);
  } catch (error) {
    if (!(error instanceof InvalidSettingsError)) throw error;
    showProblem(error.message);
    return;
  }
  isStale = false;
  status.className = 'status';
  status.textContent = 'Planning…';
  send({ type: 'plan', settings: { ...settings } });
}

function scheduleReplan(): void {
  downloadButton.disabled = true;
  isStale = true;
  clearTimeout(replanTimer);
  replanTimer = window.setTimeout(requestPlan, REPLAN_DELAY_MS);
}

function showProblem(message: string): void {
  status.className = 'status problem';
  status.textContent = message;
  downloadButton.disabled = true;
}

function showPreview(next: MapPreview): void {
  preview = next;
  drawPreview(canvas, next, overlays);
  status.textContent = `Planned in ${(next.milliseconds / 1000).toFixed(1)} s`;
  const rows: [string, string][] = [
    ['Size', `${settings.width} × ${settings.length}`],
    ['Players', `${next.starts.length}`],
    ['Metal spots', `${next.metalSpots.length}`],
    ['Vents', `${next.vents.length}`],
    ['Trees and rocks', `${next.features.length - next.vents.length}`],
  ];
  facts.replaceChildren(...rows.flatMap(([term, value]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = term;
    dd.textContent = value;
    return [dt, dd];
  }));
  boxHint.textContent = settings.teams === 2
    ? 'The game’s default boxes fit this map. Lobbies that ask for boxes take this value as mapmetadata_startboxes_set.'
    : 'Four teams need boxes in the corners. Lobbies take this value as mapmetadata_startboxes_set.';
  copyButton.disabled = false;
}

function saveFile(fileName: string, data: Uint8Array<ArrayBuffer>): void {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/x-7z-compressed' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

worker.onmessage = ({ data }: MessageEvent<WorkerResponse>): void => {
  if (data.type === 'progress') {
    progress.value = data.fraction;
    status.textContent = `${data.stage[0].toUpperCase()}${data.stage.slice(1)}…`;
    return;
  }
  isWorkerBusy = false;
  progress.hidden = true;
  if (data.type === 'planned') showPreview(data.preview);
  else if (data.type === 'built') {
    saveFile(data.fileName, data.archive);
    status.textContent = `Saved ${data.fileName} (${(data.archive.length / 1e6).toFixed(0)} MB). All checks passed.`;
  } else {
    showProblem(data.message);
  }
  if (isStale) requestPlan();
  else downloadButton.disabled = data.type === 'failed';
};
worker.onerror = ({ message }): void => {
  isWorkerBusy = false;
  showProblem(`The generator stopped: ${message}`);
};

downloadButton.addEventListener('click', () => {
  progress.hidden = false;
  progress.value = 0;
  send({ type: 'build' });
});

copyButton.addEventListener('click', () => {
  if (!preview) return;
  navigator.clipboard.writeText(preview.startBoxOption).then(
    () => { status.textContent = 'Copied the start box option.'; },
    (error: unknown) => showProblem(`Copying failed: ${String(error)}`),
  );
});

getElement('randomize', HTMLButtonElement).addEventListener('click', () => {
  const seed = String(Math.floor(Math.random() * 1e9));
  const random = createRandom(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
  const knob = (): number => Math.round(randomBetween(random, 0.2, 0.8) * 20) / 20;
  Object.assign(settings, {
    seed, layout: pick(LAYOUTS), biome: pick(BIOMES),
    relief: knob(), plateaus: knob(), ramps: knob(), water: knob(), trees: knob(), rocks: knob(), grass: knob(),
  } satisfies Partial<MapSettings>);
  renderSettingsForm(form, settings, scheduleReplan);
  requestPlan();
});

getElement('toggles', HTMLDivElement).append(...OVERLAYS.map((overlay) => {
  const label = document.createElement('label');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = overlays.has(overlay);
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) overlays.add(overlay);
    else overlays.delete(overlay);
    if (preview) drawPreview(canvas, preview, overlays);
  });
  label.append(checkbox, overlay);
  return label;
}));

renderSettingsForm(form, settings, scheduleReplan);
requestPlan();
