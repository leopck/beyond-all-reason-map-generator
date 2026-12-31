import { createHostFile, parseTeams } from '../format/host-file.ts';
import type { MapPreview } from '../worker.ts';
import { getElement } from './elements.ts';
import { saveFile } from './files.ts';

export interface HostPanelHost {
  /** The map on display with its number of teams, or undefined before the first one. */
  readonly getMap: () => (Pick<MapPreview, 'mapName' | 'baseName' | 'startBoxOption'> & { readonly maxTeams: number }) | undefined;
  readonly showStatus: (message: string) => void;
  readonly showProblem: (message: string) => void;
}

/** The player list and the file that one of them hosts a game with. */
export class HostPanel {
  private readonly host: HostPanelHost;
  private readonly roster = getElement('roster', HTMLTextAreaElement);
  private readonly button = getElement('save-host', HTMLButtonElement);

  constructor(host: HostPanelHost) {
    this.host = host;
    this.button.addEventListener('click', () => this.save());
  }

  /** The map name changes with every setting, so there is nothing to save while a plan is pending. */
  setReady(isReady: boolean): void {
    this.button.disabled = !isReady;
  }

  private save(): void {
    const map = this.host.getMap();
    if (!map) return;
    const teams = parseTeams(this.roster.value);
    try {
      saveFile(`${map.baseName}_host.txt`, createHostFile({ ...map, teams }), 'text/plain');
    } catch (error) {
      this.host.showProblem(error instanceof Error ? error.message : String(error));
      return;
    }
    this.host.showStatus(`Saved the host file for ${teams[0][0]}. It only works with the map "${map.mapName}".`);
  }
}
