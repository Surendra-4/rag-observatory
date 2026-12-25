/** Six made-up vectors around a question, and random planes through the middle: what "Signatures" keeps of them. */

import { rng } from "@/lib/lab/vectors";

/** Where the vectors lie, in degrees from the question, the nearest first. All are equally long, so they lie on a circle. */
export const ANGLES: readonly number[] = [12, -28, 47, -70, 113, -150];

const random = rng(142255);
/** The angle at which each plane runs through the middle, in degrees from the question. */
export const PLANES: readonly number[] = Array.from({ length: 8 }, () => random() * 180);

const reaches = (angle: number, plane: number) => Math.sin(((angle - plane) * Math.PI) / 180);

/** For each of the first planes, whether a vector lies on the question's side of it. */
export const signatureOf = (angle: number, planes: number): boolean[] =>
  PLANES.slice(0, planes).map((plane) => Math.sign(reaches(angle, plane)) === Math.sign(reaches(0, plane)));

/** How many bits each vector shares with the question. */
export const sharedWith = (planes: number): number[] => ANGLES.map((angle) => signatureOf(angle, planes).filter(Boolean).length);
