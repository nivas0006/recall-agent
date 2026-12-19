/**
 * The HTTP layer: serves the chat page and streams a turn to the browser.
 *
 * Plain node:http, because there are three routes. A turn is streamed as
 * Server-Sent Events: one event per thing the agent does, so the page can show
 * "recalled Tue 3 Nov", "searching …" and the answer as they happen.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { runTurn, type AgentDeps } from './agent.ts';
import { isValidTimeZone } from './memory/time.ts';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

// An explicit list, so a request can never read a file outside public/.
const STATIC: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/markdown.js': { file: 'markdown.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};

const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGE_CHARS = 8000;
const SESSION_ID = /^[\w-]{1,64}$/;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error('Request body too large');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export interface AppOptions extends AgentDeps {
  modelName: string;
  /** The clock. Injected so tests and the AGENT_NOW override can control time. */
  now: () => number;
}

export function createApp(opts: AppOptions): Server {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      // The chat page.
      const asset = req.method === 'GET' ? STATIC[url.pathname] : undefined;
      if (asset) {
        res.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-cache' });
        res.end(await readFile(PUBLIC_DIR + asset.file));
        return;
      }

      // The current chat's history, so a page reload keeps the conversation.
      if (req.method === 'GET' && url.pathname === '/api/session') {
        const sessionId = url.searchParams.get('sessionId') ?? '';
        if (!SESSION_ID.test(sessionId)) return sendJson(res, 400, { error: 'Bad sessionId' });
        const turns = opts.store.sessionTurns(sessionId).map((t) => ({
          id: t.id,
          askedAt: t.askedAt,
          question: t.question,
          answer: t.answer,
          sources: t.sources,
        }));
        return sendJson(res, 200, { model: opts.modelName, turns });
      }

      // One turn, streamed.
      if (req.method === 'POST' && url.pathname === '/api/chat') {
        const body = (await readJson(req)) as { message?: unknown; sessionId?: unknown; tz?: unknown };
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
        if (!message || message.length > MAX_MESSAGE_CHARS) return sendJson(res, 400, { error: 'message must be 1–8000 characters' });
        if (!SESSION_ID.test(sessionId)) return sendJson(res, 400, { error: 'Bad sessionId' });
        // The browser reports the user's timezone; "Monday" means their Monday.
        const tz = typeof body.tz === 'string' && isValidTimeZone(body.tz) ? body.tz : 'UTC';

        // If the user closes the tab or presses Stop, stop paying for the turn.
        const abort = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) abort.abort();
        });

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        for await (const event of runTurn(opts, { message, sessionId, tz, now: opts.now(), signal: abort.signal })) {
          res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        }
        res.end();
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const badRequest = err instanceof SyntaxError; // the body was not valid JSON
      if (!badRequest) console.error(err);
      if (res.headersSent) res.end();
      else sendJson(res, badRequest ? 400 : 500, { error: err instanceof Error ? err.message : 'Server error' });
    }
  });
}
