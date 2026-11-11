function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error(`Pinned diff patch anchor changed: ${anchor}`);
  return source.replace(anchor, replacement);
}

export function patchDiffRoute(source) {
  return 'import{DiffViewport as AxhubDiffViewport}from"./axhub-diff-viewport.js";'
    + replaceOnce(source,
      'Q=(0,P.jsx)(`div`,{className:`flex flex-col gap-1 overflow-y-auto p-[var(--padding-panel)] pt-0`,children:Z})',
      'Q=(0,P.jsx)(AxhubDiffViewport,{className:`overflow-y-auto p-[var(--padding-panel)] pt-0`,changedLines:T+E,children:Z})');
}

export function patchDiffLimits(source) {
  source = replaceOnce(source, 'let V=Me,H=je>Gn',
    'let V=Se==null?Me:axhubVirtualSummaryTooLarge(l),H=je>Gn||Se?.axhubLargeView===!0');
  source = replaceOnce(source, 'let rt=tt,at;',
    'let rt=Se==null?tt:axhubVirtualMetadataTooLarge($e),at;');
  source = replaceOnce(source, 'fileDiff:ot,metrics:te,viewType:be',
    'fileDiff:ot,metrics:Se?.axhubMetrics??te,viewType:be');
  return 'import{virtualSummaryTooLarge as axhubVirtualSummaryTooLarge,virtualMetadataTooLarge as axhubVirtualMetadataTooLarge}from"./diff-limits.js";' + source;
}
