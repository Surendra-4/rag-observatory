import type { Changed } from "@/lib/lab/parts";
import type { Vectors } from "@/lib/lab/types";

/** Every vector as the part changes it. */
export function changeAll(part: Changed, { data, dim, count }: Vectors): Vectors {
  const changed = new Float32Array(count * part.dim);
  for (let i = 0; i < count; i++) part.apply(data, i * dim, changed, i * part.dim);
  return { data: changed, dim: part.dim, count };
}

/** The same vectors again and again, until there are `count` of them. */
export function repeated({ data, dim, count }: Vectors, wanted: number): Vectors {
  const many = new Float32Array(wanted * dim);
  for (let i = 0; i < wanted; i += count) many.set(data.subarray(0, Math.min(count, wanted - i) * dim), i * dim);
  return { data: many, dim, count: wanted };
}
