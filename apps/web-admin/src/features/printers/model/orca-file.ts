import { strFromU8, unzipSync } from 'fflate';

export type OrcaSettings = Record<string, string | string[]>;

const PROJECT_SETTINGS = 'Metadata/project_settings.config';
/** OrcaSlicer writes its settings as the last thing in the G-code, about 40 KB of them. */
const GCODE_TAIL_BYTES = 1024 * 1024;
/** Never leaves the browser: G-code snippets, scripts, printer addresses and logins, notes. */
const PRIVATE = /gcode$|host|api_?key|password|user|post_process|plugin|serial|notes$|thumbnail/i;

const HOW_TO = 'Slice any model in OrcaSlicer with your settings, export the G-code and upload it.';

function withoutPrivate(entries: Iterable<[string, unknown]>): OrcaSettings {
  const settings: OrcaSettings = {};
  for (const [key, value] of entries) {
    if (PRIVATE.test(key)) {
      continue;
    }
    if (
      typeof value === 'string' ||
      (Array.isArray(value) && value.every((item) => typeof item === 'string'))
    ) {
      settings[key] = value as string | string[];
    }
  }
  return settings;
}

export function settingsFromGcode(tail: string): OrcaSettings {
  const block = /; CONFIG_BLOCK_START\r?\n([\s\S]*?); CONFIG_BLOCK_END/.exec(tail)?.[1];
  if (!block) {
    throw new Error(`No OrcaSlicer settings found in that G-code. ${HOW_TO}`);
  }
  const lines = block.matchAll(/^; ([A-Za-z0-9_]+) = (.*?)\r?$/gm);
  return withoutPrivate([...lines].map((line) => [line[1] as string, line[2] as string]));
}

export function settingsFromProject(zip: Uint8Array): OrcaSettings {
  let text: Uint8Array | undefined;
  try {
    text = unzipSync(zip, { filter: (entry) => entry.name === PROJECT_SETTINGS })[PROJECT_SETTINGS];
  } catch {
    throw new Error('That 3MF file could not be opened.');
  }
  if (!text) {
    throw new Error(`That 3MF has no slicer settings in it. ${HOW_TO}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(text));
  } catch {
    parsed = null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`The settings in that 3MF could not be read. ${HOW_TO}`);
  }
  return withoutPrivate(Object.entries(parsed));
}

/** The full slicer settings in a sliced G-code or a saved OrcaSlicer project. */
export async function readOrcaFile(file: File): Promise<OrcaSettings> {
  if (/\.gcode$/i.test(file.name)) {
    return settingsFromGcode(await file.slice(-GCODE_TAIL_BYTES).text());
  }
  if (/\.3mf$/i.test(file.name)) {
    return settingsFromProject(new Uint8Array(await file.arrayBuffer()));
  }
  if (/\.json$/i.test(file.name)) {
    throw new Error(`An exported preset only holds part of your settings. ${HOW_TO}`);
  }
  throw new Error('Choose a .gcode or .3mf file made with OrcaSlicer.');
}
