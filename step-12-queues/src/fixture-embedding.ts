// Deterministic fixture for offline evaluation of ranking, citations, and abstention.
// Real model quality is measured separately with Workers AI.
const topics = [
  /discount|price reduction|markdown|percent off/i,
  /return|refund|opened|unopened/i,
  /credit|invoice|payment terms|pay later/i,
  /delivery|dispatch|shipping|deliver/i,
  /warranty|defect|replacement|broken/i,
  /refriger|cold storage|cold chain|vaccin|cooler|chill|temperature/i,
  /barcode|labels?|scanner|scan/i,
];

export function fixtureEmbedding(text: string) {
  const vector = new Array<number>(1024).fill(0);
  topics.forEach((topic, index) => { if (topic.test(text)) vector[index] = 1; });
  if (!vector.some(value => value !== 0)) vector[topics.length] = 1;
  return vector;
}
