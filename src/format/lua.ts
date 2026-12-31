/** Values that can be written as a Lua literal. Arrays become 1-based tables. */
export type LuaValue = string | number | boolean | readonly LuaValue[] | { readonly [key: string]: LuaValue };

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_INLINE_LENGTH = 90;

/** Lua table with numeric keys starting at 0, as mapinfo uses for teams and terrain types. */
export function zeroBased(values: readonly LuaValue[]): { [key: string]: LuaValue } {
  return Object.fromEntries(values.map((value, i) => [String(i), value]));
}

export function toLua(value: LuaValue, indent = ''): string {
  if (typeof value === 'string') return quoteLuaString(value);
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError(`cannot write ${value} to Lua`);
    return String(Number(value.toFixed(6)));
  }
  const inner = indent + '\t';
  const entries = Array.isArray(value)
    ? value.map((item: LuaValue) => toLua(item, inner))
    : Object.entries(value).map(([key, item]) => `${formatKey(key)} = ${toLua(item, inner)}`);
  const inline = `{ ${entries.join(', ')} }`;
  if (entries.length === 0) return '{}';
  if (inline.length <= MAX_INLINE_LENGTH && !inline.includes('\n')) return inline;
  return `{\n${entries.map((entry) => `${inner}${entry},\n`).join('')}${indent}}`;
}

function formatKey(key: string): string {
  if (/^\d+$/.test(key)) return `[${key}]`;
  return IDENTIFIER.test(key) ? key : `[${quoteLuaString(key)}]`;
}

function quoteLuaString(text: string): string {
  const escaped = text.replace(/[\\"]/g, '\\$&').replace(/[\0-\x1f]/g, (c) => `\\${String(c.charCodeAt(0)).padStart(3, '0')}`);
  return `"${escaped}"`;
}
