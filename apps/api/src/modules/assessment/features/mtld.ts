/**
 * Measure of Textual Lexical Diversity (McCarthy and Jarvis 2010): the mean length of word runs that
 * keep the type-token ratio above the threshold, averaged over a forward and a backward pass.
 */
export function mtld(tokens: string[], threshold = 0.72): number {
  if (tokens.length === 0) return 0;
  const forward = mtldPass(tokens, threshold);
  const backward = mtldPass([...tokens].reverse(), threshold);
  return (forward + backward) / 2;
}

function mtldPass(tokens: string[], threshold: number): number {
  let factors = 0;
  let types = new Set<string>();
  let count = 0;
  let ttr = 1;
  for (const t of tokens) {
    count += 1;
    types.add(t);
    ttr = types.size / count;
    if (ttr <= threshold) {
      factors += 1;
      types = new Set();
      count = 0;
      ttr = 1;
    }
  }
  if (count > 0) factors += (1 - ttr) / (1 - threshold); // partial factor for the remainder
  if (factors === 0) return tokens.length; // never fell to the threshold: as diverse as the text is long
  return tokens.length / factors;
}
