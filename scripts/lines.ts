import { StringDecoder } from 'node:string_decoder';

// Splits on "\n" only. readline also breaks on U+2028 and U+2029, which MusicBrainz titles contain.
export async function* linesOf(chunks: AsyncIterable<Buffer>): AsyncGenerator<string> {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  for await (const chunk of chunks) {
    const parts = (rest + decoder.write(chunk)).split('\n');
    rest = parts.pop() ?? '';
    yield* parts;
  }
  rest += decoder.end();
  if (rest !== '') {
    yield rest;
  }
}
