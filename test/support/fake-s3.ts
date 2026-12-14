import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeS3 {
  url: string;
  files: Map<string, Buffer>;
  stop(): Promise<void>;
}

const bodyOf = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

/** A small S3 server in memory: path-style PUT, GET and DELETE of one object, enough to test the store adapter. */
export async function startFakeS3(bucket: string): Promise<FakeS3> {
  const files = new Map<string, Buffer>();
  const prefix = `/${bucket}/`;
  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://fake');
      const key = decodeURIComponent(url.pathname.slice(prefix.length));
      const body = await bodyOf(req);
      if (req.method === 'PUT') {
        files.set(key, body);
        res.writeHead(200, { etag: '"fake"' }).end();
        return;
      }
      if (req.method === 'DELETE') {
        files.delete(key);
        res.writeHead(204).end();
        return;
      }
      const found = files.get(key);
      if (key === 'boom') {
        res.writeHead(500, { 'content-type': 'application/xml' }).end('<Error><Code>InternalError</Code></Error>');
        return;
      }
      if (found === undefined) {
        res
          .writeHead(404, { 'content-type': 'application/xml' })
          .end('<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>');
        return;
      }
      res.writeHead(200, { 'content-length': found.length }).end(found);
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    files,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
