import {
  BIOMES, LAYOUTS, type MapSettings, MAX_PLAYERS_PER_TEAM, MAX_SIZE, MIN_SIZE,
} from '../settings.ts';
import { BIOME_DEFINITIONS } from '../surface/biomes.ts';
import { LAYOUT_DEFINITIONS } from '../terrain/layouts.ts';

interface Choice {
  readonly value: string;
  readonly label: string;
}

type Control =
  | { readonly kind: 'text' }
  | { readonly kind: 'select'; readonly choices: readonly Choice[] }
  | { readonly kind: 'range'; readonly min: number; readonly max: number; readonly step: number };

interface Field {
  readonly key: keyof MapSettings;
  readonly label: string;
  readonly control: Control;
}

const KNOB: Control = { kind: 'range', min: 0, max: 1, step: 0.05 };

function numberChoices(from: number, to: number, step: number, unit = ''): Control {
  const choices: Choice[] = [];
  for (let value = from; value <= to; value += step) choices.push({ value: String(value), label: `${value}${unit}` });
  return { kind: 'select', choices };
}

const SECTIONS: readonly { readonly title: string; readonly fields: readonly Field[] }[] = [
  {
    title: 'Map',
    fields: [
      { key: 'name', label: 'Name', control: { kind: 'text' } },
      { key: 'seed', label: 'Seed', control: { kind: 'text' } },
      { key: 'layout', label: 'Layout', control: { kind: 'select', choices: LAYOUTS.map((value) => ({ value, label: LAYOUT_DEFINITIONS[value].label })) } },
      { key: 'biome', label: 'Biome', control: { kind: 'select', choices: BIOMES.map((value) => ({ value, label: BIOME_DEFINITIONS[value].label })) } },
      { key: 'width', label: 'Width (west to east)', control: numberChoices(MIN_SIZE, MAX_SIZE, 2) },
      { key: 'length', label: 'Length (north to south)', control: numberChoices(MIN_SIZE, MAX_SIZE, 2) },
    ],
  },
  {
    title: 'Players',
    fields: [
      { key: 'teams', label: 'Teams', control: { kind: 'select', choices: [{ value: '2', label: '2' }, { value: '4', label: '4 (corners)' }] } },
      { key: 'playersPerTeam', label: 'Players per team', control: numberChoices(1, MAX_PLAYERS_PER_TEAM, 1) },
      { key: 'symmetry', label: 'Symmetry', control: { kind: 'select', choices: [{ value: 'rotate', label: 'Rotated' }, { value: 'mirror', label: 'Mirrored' }] } },
    ],
  },
  {
    title: 'Terrain',
    fields: [
      { key: 'relief', label: 'Height of cliffs', control: KNOB },
      { key: 'plateaus', label: 'Amount of high ground', control: KNOB },
      { key: 'ramps', label: 'Number of ramps', control: KNOB },
      { key: 'water', label: 'Amount of water (lakes, islands)', control: KNOB },
    ],
  },
  {
    title: 'Resources',
    fields: [
      { key: 'metal', label: 'Metal spots', control: KNOB },
      { key: 'ventsPerTeam', label: 'Geothermal vents per team', control: { kind: 'range', min: 0, max: 8, step: 1 } },
      { key: 'minWind', label: 'Lowest wind', control: { kind: 'range', min: 0, max: 25, step: 1 } },
      { key: 'maxWind', label: 'Highest wind', control: { kind: 'range', min: 0, max: 25, step: 1 } },
      { key: 'tidal', label: 'Tidal strength', control: { kind: 'range', min: 0, max: 30, step: 1 } },
    ],
  },
  {
    title: 'Scenery',
    fields: [
      { key: 'trees', label: 'Trees', control: KNOB },
      { key: 'rocks', label: 'Rocks', control: KNOB },
      { key: 'grass', label: 'Grass', control: KNOB },
    ],
  },
];

/** Fills the form with one control per setting. Changes are written to the settings object. */
export function renderSettingsForm(form: HTMLFormElement, settings: MapSettings, onChange: () => void): void {
  form.onsubmit = (event) => event.preventDefault();
  form.replaceChildren(...SECTIONS.map(({ title, fields }) => {
    const section = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = title;
    section.append(legend, ...fields.map((field) => createField(field, settings, onChange)));
    return section;
  }));
}

function createField({ key, label, control }: Field, settings: MapSettings, onChange: () => void): HTMLLabelElement {
  const wrapper = document.createElement('label');
  const caption = document.createElement('span');
  caption.textContent = label;
  const input = createInput(control);
  input.name = key;
  input.value = String(settings[key]);
  const readout = document.createElement('output');
  const showValue = (): void => { readout.textContent = control.kind === 'range' ? input.value : ''; };
  showValue();
  input.addEventListener('input', () => {
    const value = typeof settings[key] === 'number' ? Number(input.value) : input.value;
    Object.assign(settings, { [key]: value });
    showValue();
    onChange();
  });
  wrapper.append(caption, readout, input);
  return wrapper;
}

function createInput(control: Control): HTMLInputElement | HTMLSelectElement {
  if (control.kind === 'select') {
    const select = document.createElement('select');
    select.append(...control.choices.map(({ value, label }) => new Option(label, value)));
    return select;
  }
  const input = document.createElement('input');
  input.type = control.kind;
  if (control.kind === 'range') {
    input.min = String(control.min);
    input.max = String(control.max);
    input.step = String(control.step);
  }
  return input;
}
