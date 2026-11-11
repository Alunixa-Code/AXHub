// Dependencies are supplied by the pinned host: do not bundle a second React or
// a second diff renderer into the desktop application.
export function createDiffViewport({React, jsx, Virtualizer, Context, measureMetrics = () => undefined}) {
  return function DiffViewport({children, className = '', changedLines = 0, ...props}) {
    // Keep a small pre-render buffer; the host default renders several extra
    // screens of syntax spans and forces their layout after every update.
    const [virtualizer] = React.useState(() => new Virtualizer({
      overscrollSize: 200,
      intersectionObserverMargin: 1000,
    }));
    virtualizer.axhubLargeView = changedLines > 2000;
    virtualizer.axhubMetrics = measureMetrics(changedLines);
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
        children: jsx.jsx('div', {
          className: 'flex flex-col gap-1',
          style: {contain: 'layout style'},
          ref: attach, children,
        }),
      }),
    });
  };
}
