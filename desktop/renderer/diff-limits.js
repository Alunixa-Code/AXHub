// Virtualization bounds DOM size, not input storage or individual line layout.
// These limits apply only when the host has an actual Pierre virtualizer.
export const virtualDiffLimits = Object.freeze({
  lines: 200_000,
  textUnits: 32 * 1024 * 1024,
  lineUnits: 64 * 1024,
});

const metadataCache = new WeakMap();
const validCount = value => Number.isSafeInteger(value) && value >= 0;

export function virtualSummaryTooLarge(diff) {
  const {additions, deletions, changedBytes, maxChangedLineBytes} = diff;
  if (![additions, deletions, changedBytes, maxChangedLineBytes].every(validCount)) return true;
  return additions + deletions > virtualDiffLimits.lines
    || changedBytes > virtualDiffLimits.textUnits
    || maxChangedLineBytes > virtualDiffLimits.lineUnits;
}

export function virtualMetadataTooLarge(metadata) {
  const cached = metadataCache.get(metadata);
  if (cached !== undefined) return cached;
  const {additionLines, deletionLines} = metadata;
  let tooLarge = !Array.isArray(additionLines) || !Array.isArray(deletionLines);
  if (!tooLarge) {
    tooLarge = additionLines.length + deletionLines.length > virtualDiffLimits.lines;
    let textUnits = 0;
    if (!tooLarge) outer: for (const lines of [additionLines, deletionLines]) {
      for (const line of lines) {
        if (typeof line !== 'string' || line.length > virtualDiffLimits.lineUnits) {
          tooLarge = true;
          break outer;
        }
        textUnits += line.length;
        if (textUnits > virtualDiffLimits.textUnits) {
          tooLarge = true;
          break outer;
        }
      }
    }
  }
  metadataCache.set(metadata, tooLarge);
  return tooLarge;
}
