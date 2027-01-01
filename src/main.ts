import { EditSession, type MarkerKind } from './edit-session.ts';
import { withoutEmptyLayer } from './edits.ts';
import { Frame, type Point } from './frame.ts';
import { Grid } from './grid.ts';
import type { VertexRect } from './height-layer.ts';
import { createRandom, randomBetween } from './random.ts';
import { BIOMES, DEFAULT_SETTINGS, InvalidSettingsError, LAYOUTS, type MapSettings, validateSettings } from './settings.ts';
import './style.css';
import { EditPanel } from './ui/edit-panel.ts';
import { EditTools } from './ui/edit-tools.ts';
import { getElement } from './ui/elements.ts';
import { saveFile } from './ui/files.ts';
import { HostPanel } from './ui/host-panel.ts';
import { drawPreview, type Overlay, OVERLAYS } from './ui/preview.ts';
import { ReliefView } from './ui/relief-view.ts';
import { renderSettingsForm } from './ui/settings-form.ts';
import type { StartPosition } from './terrain/starts.ts';
import { listMessages } from './validate.ts';
import type { MapPreview, WorkerRequest, WorkerResponse } from './worker.ts';

const REPLAN_DELAY_MS = 200;
const MAX_LISTED_FINDINGS = 5;

const form = getElement('settings', HTMLFormElement);
const canvas = getElement('preview', HTMLCanvasElement);
const status = getElement('status', HTMLParagraphElement);
const facts = getElement('facts', HTMLDListElement);
const findingList = getElement('findings', HTMLUListElement);
const downloadButton = getElement('download', HTMLButtonElement);
const progress = getElement('progress', HTMLProgressElement);
const copyButton = getElement('copy-boxes', HTMLButtonElement);
const boxHint = getElement('box-hint', HTMLParagraphElement);

const settings: MapSettings = { ...DEFAULT_SETTINGS };
const session = new EditSession(new Frame(settings));
const overlays = new Set<Overlay>(['Start boxes', 'Metal', 'Vents']);
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

let preview: MapPreview | undefined;
/** The size and symmetry of the map in the preview; the settings may have moved on. */
let shownFrame: Frame | undefined;
let relief: ReliefView | undefined;
let isDrawScheduled = false;
let isWorkerBusy = false;
/** Settings changed since the last plan was sent. */
let isStale = false;
let replanTimer: number | undefined;
/** Frame of the plan that the worker is busy with. */
let requestedFrame: Frame | undefined;

function send(request: WorkerRequest): void {
  isWorkerBusy = true;
  downloadButton.disabled = true;
  worker.postMessage(request);
}

/** Switches the buttons that depend on the map being up to date with the settings. */
function setPlanned(isPlanned: boolean): void {
  copyButton.disabled = !isPlanned;
  hostPanel.setReady(isPlanned);
}

function requestPlan(): void {
  setPlanned(false);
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
  showStatus('Planning…');
  requestedFrame = new Frame(settings);
  send({ type: 'plan', settings: { ...settings }, edits: withoutEmptyLayer(session.edits) });
}

function scheduleReplan(): void {
  downloadButton.disabled = true;
  setPlanned(false);
  isStale = true;
  clearTimeout(replanTimer);
  replanTimer = window.setTimeout(requestPlan, REPLAN_DELAY_MS);
}

function showStatus(message: string): void {
  status.className = 'status';
  status.textContent = message;
}

function showProblem(message: string): void {
  status.className = 'status problem';
  status.textContent = message;
}

function getGenerated(kind: MarkerKind): readonly Point[] {
  return preview?.[kind] ?? [];
}

function isTouching(point: Point, others: readonly Point[]): boolean {
  return others.some((other) => Math.hypot(point.x - other.x, point.z - other.z) < 24);
}

/** Generated markers without those that the user made their own since the last plan. */
function listGenerated(kind: MarkerKind): Point[] {
  const own = session.locate(kind);
  return getGenerated(kind).filter((marker) => !isTouching(marker, own));
}

/** The start positions of the last plan with the user's changes since then. */
function listStarts(): StartPosition[] {
  const own = session.locateStarts();
  return (preview?.starts ?? []).map((start) =>
    own.find(({ team, player }) => team === start.team && player === start.player) ?? { ...start, isOwn: false });
}

function draw(): void {
  isDrawScheduled = false;
  if (!preview) return;
  const visible = new Set(overlays);
  if (tools.markerKind === 'metalSpots') visible.add('Metal');
  if (tools.markerKind === 'vents') visible.add('Vents');
  if (tools.isPlacingBases) visible.add('Start boxes');
  drawPreview(canvas, {
    preview: { ...preview, metalSpots: listGenerated('metalSpots'), vents: listGenerated('vents') },
    overlays: visible,
    relief: tools.isShaping ? relief?.image : undefined,
    starts: listStarts(),
    startBoxes: session.startBoxes.map((box, team) => ({ ...box, isOwn: session.hasOwnBox(team) })),
    hasBoxHandles: tools.isEditingBoxes,
    ownMetalSpots: session.locate('metalSpots'),
    ownVents: session.locate('vents'),
    brushes: tools.brushes,
    brushRadius: tools.isShaping ? tools.brushRadius : 0,
  });
}

function scheduleDraw(rects: readonly VertexRect[] = []): void {
  const { shown } = session;
  if (relief && shown) for (const rect of rects) relief.update(shown, rect);
  if (isDrawScheduled) return;
  isDrawScheduled = true;
  requestAnimationFrame(draw);
}

function redrawRelief(): void {
  const { shown } = session;
  if (!shown || !preview) return;
  if (relief?.image.width !== preview.width || relief.image.height !== preview.height) relief = new ReliefView(preview.width, preview.height);
  relief.update(shown, { left: 0, top: 0, right: shown.width - 1, bottom: shown.height - 1 });
}

function handleEdit(): void {
  redrawRelief();
  scheduleDraw();
  panel.refresh();
  scheduleReplan();
}

function showPreview(next: MapPreview, frame: Frame): void {
  preview = next;
  shownFrame = frame;
  session.setGround(frame, new Grid(frame.squaresX + 1, frame.squaresZ + 1, next.generatedHeights));
  redrawRelief();
  scheduleDraw();
  showStatus(`Planned in ${(next.milliseconds / 1000).toFixed(1)} s`);
  const vents = next.vents.length + session.locate('vents').length;
  showFacts([
    ['Size', `${settings.width} × ${settings.length}`],
    ['Players', `${next.starts.length}`],
    ['Metal spots', `${next.metalSpots.length + session.locate('metalSpots').length}`],
    ['Vents', `${vents}`],
    ['Trees and rocks', `${next.features.length}`],
  ]);
  showFindings(listMessages(next.findings));
  const needsBoxes = next.starts.some(({ team }) => team > 1 || session.hasOwnBox(team));
  boxHint.textContent = needsBoxes
    ? 'A map file cannot hold these boxes. On another server, paste this command into the battle chat. In a skirmish, drag the boxes on the lobby’s small map until they match. Your own server and the host file below have them already.'
    : 'The game’s default boxes fit this map. If a server uses others, paste this command into the battle chat.';
  setPlanned(true);
}

function showFacts(rows: readonly (readonly [string, string])[]): void {
  facts.replaceChildren(...rows.flatMap(([term, value]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = term;
    dd.textContent = value;
    return [dt, dd];
  }));
}

function showFindings(messages: readonly string[]): void {
  const listed = messages.slice(0, MAX_LISTED_FINDINGS).map((message) => message[0].toUpperCase() + message.slice(1));
  if (messages.length > listed.length) listed.push(`${messages.length - listed.length} more`);
  findingList.replaceChildren(...listed.map((message) => {
    const item = document.createElement('li');
    item.textContent = message;
    return item;
  }));
}

function handleResponse(data: Exclude<WorkerResponse, { type: 'progress' }>): void {
  if (data.type === 'planned') {
    if (requestedFrame) showPreview(data.preview, requestedFrame);
  } else if (data.type === 'built') {
    saveFile(data.fileName, data.archive, 'application/x-7z-compressed');
    const { warnings } = data.report;
    showStatus(`Saved ${data.fileName} (${(data.archive.length / 1e6).toFixed(0)} MB). ${warnings.length === 0
      ? 'All checks passed.' : `Your edits cause ${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}.`}`);
  } else {
    showProblem(data.message);
  }
}

worker.onmessage = ({ data }: MessageEvent<WorkerResponse>): void => {
  if (data.type === 'progress') {
    progress.value = data.fraction;
    showStatus(`${data.stage[0].toUpperCase()}${data.stage.slice(1)}…`);
    return;
  }
  isWorkerBusy = false;
  progress.hidden = true;
  handleResponse(data);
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
  navigator.clipboard.writeText(`!bset mapmetadata_startbox_override ${preview.startBoxOption}`).then(
    () => showStatus('Copied the start box command.'),
    (error: unknown) => showProblem(`Copying failed: ${String(error)}`),
  );
});

function showSettings(): void {
  renderSettingsForm(form, settings, scheduleReplan);
}

getElement('randomize', HTMLButtonElement).addEventListener('click', () => {
  const seed = String(Math.floor(Math.random() * 1e9));
  const random = createRandom(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
  const knob = (): number => Math.round(randomBetween(random, 0.2, 0.8) * 20) / 20;
  Object.assign(settings, {
    seed, layout: pick(LAYOUTS), biome: pick(BIOMES),
    relief: knob(), plateaus: knob(), ramps: knob(), water: knob(), trees: knob(), rocks: knob(), grass: knob(),
  } satisfies Partial<MapSettings>);
  showSettings();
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
    scheduleDraw();
  });
  label.append(checkbox, overlay);
  return label;
}));

const tools = new EditTools(getElement('toolbar', HTMLDivElement), canvas, getElement('tool-hint', HTMLParagraphElement), {
  session, getFrame: () => shownFrame, getGenerated: listGenerated, getStarts: listStarts, showProblem, onDraw: scheduleDraw, onEdit: handleEdit,
});
const hostPanel = new HostPanel({
  getMap: () => preview && { ...preview, maxTeams: settings.teams }, showStatus, showProblem,
});
const panel = new EditPanel({
  session, settings, onEdit: handleEdit, onSettings: showSettings, showStatus, showProblem,
  getGenerated: () => ({ metalSpots: listGenerated('metalSpots'), vents: listGenerated('vents') }),
});

showSettings();
requestPlan();
