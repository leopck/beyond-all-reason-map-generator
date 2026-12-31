import type { EditSession, HeightRange } from '../edit-session.ts';
import { hasEdits, withoutEmptyLayer, withoutUnusedStarts } from '../edits.ts';
import { encodePng } from '../format/png.ts';
import { ELMOS_PER_SQUARE, type Point } from '../frame.ts';
import { computeCoverage, createLayerFromImage, type HeightImage } from '../height-layer.ts';
import { decodeProject, encodeProject, findHeightRange, type Project } from '../project.ts';
import { DEFAULT_HEIGHT_RANGE, ELMOS_PER_SIZE_UNIT, type MapSettings, MAX_SIZE, MIN_SIZE } from '../settings.ts';
import { getElement } from './elements.ts';
import { readHeightImage, saveFile } from './files.ts';

/** Heightmap vertices per map size unit. */
const VERTICES_PER_UNIT = ELMOS_PER_SIZE_UNIT / ELMOS_PER_SQUARE;

export interface EditPanelHost {
  readonly session: EditSession;
  readonly settings: MapSettings;
  readonly getGenerated: () => { readonly metalSpots: readonly Point[]; readonly vents: readonly Point[] };
  readonly onEdit: () => void;
  /** The settings object was changed from outside the form. */
  readonly onSettings: () => void;
  readonly showStatus: (message: string) => void;
  readonly showProblem: (message: string) => void;
}

/** The buttons for the user's own edits: height maps, undo, projects. */
export class EditPanel {
  private readonly host: EditPanelHost;
  private readonly summary = getElement('edit-summary', HTMLParagraphElement);
  private readonly fill = getElement('fill-resources', HTMLInputElement);
  private readonly undoButton = getElement('undo', HTMLButtonElement);
  private readonly clearButton = getElement('clear-edits', HTMLButtonElement);
  private readonly rangeFields = getElement('height-range', HTMLDivElement);
  private readonly lowest = getElement('lowest', HTMLInputElement);
  private readonly highest = getElement('highest', HTMLInputElement);

  constructor(host: EditPanelHost) {
    this.host = host;
    const { session } = host;
    const onClick = (id: string, action: () => void | Promise<void>): void => {
      getElement(id, HTMLButtonElement).addEventListener('click', () => { void this.attempt(action); });
    };
    onClick('undo', () => this.edit(() => session.undo()));
    onClick('clear-edits', () => this.edit(() => session.clear()));
    onClick('keep-all', () => this.edit(() => {
      const { metalSpots, vents } = host.getGenerated();
      session.keepMarkers(metalSpots, vents);
    }));
    onClick('save-heights', () => this.saveHeights());
    onClick('save-project', () => this.saveProject());
    this.fill.addEventListener('change', () => this.edit(() => session.setFillResources(this.fill.checked)));
    this.connectFileButton('load-heights', 'heights-file', (file) => this.loadHeights(file));
    this.connectFileButton('open-project', 'project-file', (file) => this.openProject(file));
    for (const input of [this.lowest, this.highest]) input.addEventListener('change', () => this.changeRange());
    window.addEventListener('keydown', (event) => {
      const isTyping = event.target instanceof HTMLTextAreaElement
        || (event.target instanceof HTMLInputElement && event.target.type === 'text');
      if (event.key !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || isTyping || !session.canUndo) return;
      event.preventDefault();
      this.edit(() => session.undo());
    });
    this.refresh();
  }

  private edit(change: () => void): void {
    change();
    this.host.onEdit();
  }

  private async attempt(action: () => void | Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.host.showProblem(error instanceof Error ? error.message : String(error));
    }
  }

  private connectFileButton(buttonId: string, inputId: string, load: (file: File) => Promise<void>): void {
    const input = getElement(inputId, HTMLInputElement);
    getElement(buttonId, HTMLButtonElement).addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) void this.attempt(() => load(file));
    });
  }

  /** Shows the current state of the session. */
  refresh(): void {
    const { session, settings } = this.host;
    const edits = withoutEmptyLayer(session.edits);
    const { fillResources, heights } = edits;
    const { metalSpots, vents, starts, startBoxes } = withoutUnusedStarts(edits, settings);
    const parts = [
      countItems(metalSpots, 'metal spot', 'metal spots'), countItems(vents, 'vent', 'vents'),
      countItems(starts, 'start position', 'start positions'), countItems(startBoxes, 'start box', 'start boxes'),
      heights && `${Math.max(1, Math.round(computeCoverage(heights) * 100))} % of the ground`,
    ].filter((part) => typeof part === 'string');
    this.summary.textContent = parts.length > 0
      ? `Yours: ${parts.join(', ')}. These stay when you change settings or randomize.`
      : 'Nothing yet. What you place or shape stays when you change settings or randomize.';
    this.fill.checked = fillResources;
    this.undoButton.disabled = !session.canUndo;
    this.clearButton.disabled = !hasEdits(edits);
    const { imageRange } = session;
    this.rangeFields.hidden = imageRange === undefined;
    if (imageRange) [this.lowest.value, this.highest.value] = imageRange.map(String);
  }

  private changeRange(): void {
    const range: HeightRange = [Number(this.lowest.value), Number(this.highest.value)];
    if (!range.every(Number.isFinite) || range[1] <= range[0]) {
      this.host.showProblem('The height of white must be greater than the height of black.');
      return;
    }
    this.edit(() => this.host.session.setImageRange(range));
  }

  private async loadHeights(file: File): Promise<void> {
    const { session, settings } = this.host;
    const image = await readHeightImage(file);
    const isResized = this.adoptImageSize(image);
    const range = parseRangeFromName(file.name) ?? [DEFAULT_HEIGHT_RANGE.lowest, DEFAULT_HEIGHT_RANGE.highest];
    const layer = createLayerFromImage(
      image, settings.width * VERTICES_PER_UNIT + 1, settings.length * VERTICES_PER_UNIT + 1, range[0], range[1],
    );
    session.setHeightImage(layer, range);
    if (isResized) this.host.onSettings();
    this.host.onEdit();
  }

  /** Height maps of BAR maps have 64 pixels per size unit plus one, which tells the map size. */
  private adoptImageSize({ width, height }: HeightImage): boolean {
    const { settings } = this.host;
    const [mapWidth, mapLength] = [width, height].map((pixels) => (pixels - 1) / VERTICES_PER_UNIT);
    const isMapSize = [mapWidth, mapLength].every((size) => size % 2 === 0 && size >= MIN_SIZE && size <= MAX_SIZE);
    if (!isMapSize || (settings.width === mapWidth && settings.length === mapLength)) return false;
    settings.width = mapWidth;
    settings.length = mapLength;
    return true;
  }

  private async saveHeights(): Promise<void> {
    const { shown } = this.host.session;
    if (!shown) return;
    const { lowest, highest } = findHeightRange(shown.data);
    const values = shown.data.map((height) => (height - lowest) / (highest - lowest));
    const file = await encodePng({ width: shown.width, height: shown.height, values });
    saveFile(`${this.baseName}_heights_${lowest}_to_${highest}.png`, file, 'image/png');
    this.host.showStatus(`Saved the height map. Black is ${lowest} and white is ${highest} elmos.`);
  }

  private async saveProject(): Promise<void> {
    const { session, settings } = this.host;
    const project: Project = { settings, edits: session.edits };
    saveFile(`${this.baseName}.barmap.json`, await encodeProject(project), 'application/json');
    this.host.showStatus('Saved the settings and your edits. Open the file here to continue later.');
  }

  private async openProject(file: File): Promise<void> {
    const project = await decodeProject(await file.text());
    Object.assign(this.host.settings, project.settings);
    this.host.session.load(project);
    this.host.onSettings();
    this.host.onEdit();
  }

  private get baseName(): string {
    return this.host.settings.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'map';
  }
}

function countItems({ length }: readonly unknown[], one: string, many: string): string | undefined {
  return length > 0 ? `${length} ${length === 1 ? one : many}` : undefined;
}

/** Reads the heights of black and white from names like "map_heights_-90_to_310.png". */
function parseRangeFromName(name: string): HeightRange | undefined {
  const match = /_(-?\d+)_to_(-?\d+)/.exec(name);
  if (!match) return undefined;
  const [lowest, highest] = [Number(match[1]), Number(match[2])];
  return highest > lowest ? [lowest, highest] : undefined;
}
