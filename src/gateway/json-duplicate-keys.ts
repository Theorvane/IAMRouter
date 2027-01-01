// Raw bounded JSON object key inspection before dispatch. JSON.parse silently keeps the
// last duplicate property; compare decoded top-level names so unicode escapes cannot bypass.
function stringEnd(raw: string, start: number): number {
  for (let index = start + 1; index < raw.length; index++) {
    const code = raw.charCodeAt(index);
    if (code === 0x5c) {
      index++;
      continue;
    }
    if (code === 0x22) return index;
  }
  return -1;
}

function skipValue(raw: string, start: number): number {
  const first = raw[start];
  if (first === '"') {
    const end = stringEnd(raw, start);
    return end < 0 ? raw.length : end + 1;
  }
  if (first === '{' || first === '[') {
    let depth = 0;
    for (let index = start; index < raw.length; index++) {
      const char = raw[index];
      if (char === '"') {
        const end = stringEnd(raw, index);
        if (end < 0) return raw.length;
        index = end;
        continue;
      }
      if (char === '{' || char === '[') depth++;
      else if (char === '}' || char === ']') {
        depth--;
        if (depth === 0) return index + 1;
      }
    }
    return raw.length;
  }
  let index = start;
  while (index < raw.length && raw[index] !== ',' && raw[index] !== '}') index++;
  return index;
}

/** True when a valid JSON top-level object repeats any decoded property name. */
export function hasDuplicateJsonObjectKeys(raw: string): boolean {
  let index = 0;
  const skipWhitespace = () => {
    while (index < raw.length) {
      const char = raw[index];
      if (char === ' ' || char === '\t' || char === '\n' || char === '\r') index++;
      else break;
    }
  };
  skipWhitespace();
  if (raw[index] !== '{') return false;
  index++;
  skipWhitespace();
  if (raw[index] === '}') return false;
  const seen = new Set<string>();
  while (index < raw.length) {
    skipWhitespace();
    if (raw[index] !== '"') return false;
    const start = index;
    const end = stringEnd(raw, start);
    if (end < 0) return false;
    let key: string;
    try {
      key = JSON.parse(raw.slice(start, end + 1)) as string;
    } catch {
      return false;
    }
    if (seen.has(key)) return true;
    seen.add(key);
    index = end + 1;
    skipWhitespace();
    if (raw[index] !== ':') return false;
    index++;
    skipWhitespace();
    index = skipValue(raw, index);
    skipWhitespace();
    if (raw[index] === '}') return false;
    if (raw[index] !== ',') return false;
    index++;
  }
  return false;
}
