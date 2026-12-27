/** The address of the example's vectors with what tells one version of them from the next (next.config.ts), so that a browser may keep them. */
export const versioned = (address: string): string => (process.env.EXAMPLE_VECTORS ? `${address}?v=${process.env.EXAMPLE_VECTORS}` : address);
