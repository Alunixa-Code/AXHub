import {ggn as react, npn as jsx} from './app-shared-40678a67f0e3.js';
import {dHn as Virtualizer, fHn as initializeVirtualizer} from './app-initial-25361a10f2bf.js';
import {a as initializeContext, i as Context} from './codex-diff-css-7ed82a278fa1.js';
import {createDiffViewport} from './diff-viewport.js';

initializeVirtualizer();
initializeContext();
export const DiffViewport = createDiffViewport({React: react(), jsx: jsx(), Virtualizer, Context});
