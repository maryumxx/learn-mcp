import { z } from "zod";
import { fixtureEmbedding } from "./fixture-embedding.ts";

export const embeddingLength = 1024;
const resultSchema = z.object({ data: z.array(z.array(z.number().finite()).length(embeddingLength)) });
export type Embed = (texts: string[]) => Promise<number[][]>;

export function validatedEmbeddings(response: unknown, expected: number) {
  const { data } = resultSchema.parse(response);
  if (data.length !== expected || data.some(vector => !vector.some(value => value !== 0))) {
    throw new Error("The embedding service returned an invalid batch.");
  }
  return data;
}

export function workerEmbedder(ai: Ai | undefined, fixtureMode: boolean): Embed {
  return async texts => {
    if (fixtureMode) return texts.map(fixtureEmbedding);
    if (!ai) throw new Error("The Worker needs an AI binding.");
    return validatedEmbeddings(await ai.run("@cf/baai/bge-m3", { text: texts }), texts.length);
  };
}
