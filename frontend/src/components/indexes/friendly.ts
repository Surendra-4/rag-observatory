/** FAISS reports problems in C++ terms. Say what they mean for this library. */
export function explainSkip(reason: string): string {
  const training = reason.match(/training points \((\d+)\) should be at least as large as number of clusters \((\d+)\)/i);
  if (training) return `Needs at least ${Number(training[2]).toLocaleString()} passages to train. The library has ${Number(training[1]).toLocaleString()}.`;
  const pq = reason.match(/(\d+) training points? .*?(\d+)/);
  if (/training/i.test(reason) && pq) return "Needs more passages to train than the library has.";
  if (/dimension|divisible|multiple of/i.test(reason)) return "These settings don’t fit the size of the vectors. Try the defaults.";
  return reason.length > 160 ? `${reason.slice(0, 157)}…` : reason;
}
