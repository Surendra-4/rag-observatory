/** How large the window is. Media queries go by it, and with them the columns of the Ask room: the test browser's own window is too narrow for all three. */
export const setWindow = (width: number, height = 900): void =>
  (window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({ width, height });
