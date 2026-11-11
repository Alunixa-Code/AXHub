// Dependencies are supplied by the pinned host: do not bundle a second React or
// a second diff renderer into the desktop application.
export function createDiffViewport({React, jsx, Virtualizer, Context}) {
  return function DiffViewport({children, className = '', ...props}) {
    const [virtualizer] = React.useState(() => new Virtualizer());
    const attach = React.useCallback(node => {
      if (node?.parentElement) virtualizer.setup(node.parentElement, node);
      else virtualizer.cleanUp();
    }, [virtualizer]);
    return jsx.jsx('div', {
      ...props,
      className: `min-h-0 flex-1 ${className}`,
      'data-axhub-diff-viewport': '',
      children: jsx.jsx(Context.Provider, {
        value: virtualizer,
        children: jsx.jsx('div', {className: 'flex flex-col gap-1', ref: attach, children}),
      }),
    });
  };
}
