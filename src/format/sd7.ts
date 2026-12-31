import type { SevenZipModule, SevenZipModuleOptions } from '7z-wasm';

export interface ArchiveFile {
  /** Path inside the archive, with forward slashes. */
  readonly path: string;
  readonly data: Uint8Array;
}

/** Starts a fresh 7-Zip instance; its virtual file system does not survive between archives. */
export type SevenZipFactory = (options: Partial<SevenZipModuleOptions>) => Promise<SevenZipModule>;

export class ArchiveError extends Error {
  override readonly name = 'ArchiveError';
}

/** Packs the files into a .sd7, which is a 7-Zip archive. */
export async function packArchive(files: readonly ArchiveFile[], createSevenZip: SevenZipFactory): Promise<Uint8Array> {
  const messages: string[] = [];
  const record = (line: string): void => { messages.push(line); };
  const sevenZip = await createSevenZip({ print: record, printErr: record });
  const { FS } = sevenZip;
  FS.mkdir('/map');
  FS.chdir('/map');
  for (const folder of listFolders(files)) FS.mkdir(folder);
  for (const { path, data } of files) FS.writeFile(path, data);
  // Without solid blocks the engine can read mapinfo.lua without unpacking the textures.
  sevenZip.callMain(['a', '-t7z', '-m0=lzma', '-mx=3', '-ms=off', '/map.sd7', '.']);
  if (!FS.readdir('/').includes('map.sd7')) throw new ArchiveError(`7-Zip failed: ${messages.slice(-5).join(' ')}`);
  return FS.readFile('/map.sd7');
}

/** Every folder that the paths need, parents first. */
function listFolders(files: readonly ArchiveFile[]): string[] {
  const folders = new Set<string>();
  for (const { path } of files) {
    const parts = path.split('/').slice(0, -1);
    parts.forEach((_, i) => folders.add(parts.slice(0, i + 1).join('/')));
  }
  return [...folders];
}
