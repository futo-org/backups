// Keeps `IN (...)` lists well under PostgreSQL's 65,535 bind-parameter limit for audiences of any size.
const CHUNK_SIZE = 5000;

export function* chunked<T>(items: T[], size = CHUNK_SIZE): Generator<T[]> {
  for (let offset = 0; offset < items.length; offset += size) {
    yield items.slice(offset, offset + size);
  }
}
