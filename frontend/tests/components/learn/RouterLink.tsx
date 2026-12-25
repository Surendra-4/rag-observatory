import * as React from "react";

/**
 * The router's link as the page "How it works" meets it: a press changes the address a moment later, and no event says
 * so. In a file without the page, which imports next/link itself.
 */
export default React.forwardRef<HTMLAnchorElement, React.AnchorHTMLAttributes<HTMLAnchorElement>>(function RouterLink({ onClick, ...rest }, ref) {
  return (
    <a
      ref={ref} {...rest}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        const { href } = e.currentTarget;
        setTimeout(() => window.history.pushState({ router: true }, "", href), 20);
      }}
    />
  );
});
