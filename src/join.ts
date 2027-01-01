import { createJoinFile, JOIN_SYSTEMS, JoinLinkError, type JoinSystem, parseServerLink, type ServerLink } from './format/join-file.ts';
import './style.css';
import { getElement } from './ui/elements.ts';
import { saveFile } from './ui/files.ts';

const SYSTEM_LABELS: Readonly<Record<JoinSystem, string>> = { windows: 'Download for Windows', linux: 'Download for Linux' };

const IN_THE_GAME = 'The game updates itself, starts and shows a list of rooms. Click the room to join. The map downloads by itself.';
const NEXT_TIME = 'Next time, start "BAR with friends" and skip all of this.';
const INSTRUCTIONS: Readonly<Record<JoinSystem, readonly string[]>> = {
  windows: [
    'Open the downloaded file join-bar-friends.bat. If the browser asks, keep the file.',
    'If Windows warns about an unknown publisher, choose More info, then Run anyway.',
    IN_THE_GAME, NEXT_TIME,
  ],
  linux: ['Open a terminal and run: bash ~/Downloads/join-bar-friends.sh', IN_THE_GAME, NEXT_TIME],
};

const problem = getElement('problem', HTMLParagraphElement);
const form = getElement('join', HTMLFormElement);
const player = getElement('player', HTMLInputElement);

function showProblem(message: string): void {
  problem.textContent = message;
  problem.hidden = false;
}

function showInstructions(system: JoinSystem): void {
  getElement('instructions', HTMLOListElement).replaceChildren(...INSTRUCTIONS[system].map((step) => {
    const item = document.createElement('li');
    item.textContent = step;
    return item;
  }));
  getElement('next', HTMLDivElement).hidden = false;
}

function download(system: JoinSystem, link: ServerLink): void {
  problem.hidden = true;
  try {
    const { fileName, content } = createJoinFile(system, link, player.value);
    saveFile(fileName, content, 'application/octet-stream');
    showInstructions(system);
  } catch (error) {
    if (!(error instanceof JoinLinkError)) throw error;
    showProblem(error.message);
  }
}

function createDownloadButton(system: JoinSystem, link: ServerLink, isSuggested: boolean): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = SYSTEM_LABELS[system];
  button.classList.toggle('primary', isSuggested);
  button.addEventListener('click', () => download(system, link));
  return button;
}

function showPage(): void {
  let link: ServerLink;
  try {
    link = parseServerLink(location.hash);
  } catch (error) {
    if (!(error instanceof JoinLinkError)) throw error;
    getElement('steps', HTMLDivElement).hidden = true;
    showProblem(error.message);
    return;
  }
  const suggested: JoinSystem = /Linux|X11/.test(navigator.userAgent) ? 'linux' : 'windows';
  getElement('server', HTMLElement).textContent = link.server;
  getElement('downloads', HTMLDivElement).replaceChildren(
    ...JOIN_SYSTEMS.map((system) => createDownloadButton(system, link, system === suggested)),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    download(suggested, link);
  });
  player.focus();
}

window.addEventListener('hashchange', () => location.reload());
showPage();
