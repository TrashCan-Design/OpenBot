import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";

export function createServerLog(directory) {
  let stream;
  const log = line => {
    try {
      if (!stream) {
        mkdirSync(directory, { recursive: true });
        const file = createWriteStream(join(directory, "server.log"), { flags: "a", mode: 0o600 });
        file.on("error", () => {
          if (stream === file) stream = undefined;
        });
        stream = file;
      }
      if (!stream.writableNeedDrain) stream.write(`[${new Date().toISOString()}] ${line}\n`);
    } catch {
      stream?.destroy();
      stream = undefined;
    }
  };
  log.close = async () => {
    const file = stream;
    stream = undefined;
    if (file && !file.closed) await new Promise(resolve => file.close(resolve));
  };
  return log;
}
