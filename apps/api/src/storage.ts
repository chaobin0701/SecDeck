import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Services } from './context.js';

export class ArtifactStorage {
  constructor(readonly services: Services) {}

  localPath(key: string) {
    const directory = path.resolve(this.services.config.dataDirectory, 'artifacts');
    const location = path.resolve(directory, key);
    if (path.dirname(location) !== directory) throw new Error('Invalid artifact path');
    return location;
  }

  async stream(key: string) {
    return createReadStream(this.localPath(key));
  }

  async bytes(key: string): Promise<Buffer> {
    return readFile(this.localPath(key));
  }
}
