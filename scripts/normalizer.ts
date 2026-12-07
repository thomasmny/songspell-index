import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type Normalizer = {
  NORMALIZER_VERSION: number;
  titleKeys(title: string): { exact: readonly string[]; decorated: readonly string[] };
};

// Titles are keyed with the app's own code, so the index and the app cannot disagree on spelling.
export function loadNormalizer(appDir: string): Promise<Normalizer> {
  return import(pathToFileURL(path.resolve(appDir, 'src/match/text.ts')).href);
}
