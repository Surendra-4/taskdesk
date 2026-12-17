// Deterministic fake OpenAI-compatible engine server for the Web-UI chat e2e test (scripts/chat-e2e.mjs).
// Speaks Ollama (/api/tags, /api/show), LM Studio (/v1/models) and OpenAI streaming chat completions
// (/v1/chat/completions) so Taskdesk runs its real loop engine, real MCP tools (ask_user, card_answer, report_done),
// real Read/Bash tools and real handover transcripts against a fast, zero-cost fake.
import fs from 'node:fs';
import http from 'node:http';
import { inflateSync } from 'node:zlib';

const textOf = (msg) => {
  if (!msg) return '';
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) return msg.content.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('\n');
  return '';
};

const toolName = (req, suffix) => (req.tools ?? []).map((t) => t.function?.name).find((n) => n === suffix || n?.endsWith(`__${suffix}`)) ?? suffix;

/** Inspects a solid RGB PNG's first pixel to verify the real uploaded red.png reached the agent. */
function pngColorName(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 45 || buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71) return 'unknown';
    // Find IDAT chunk
    let off = 8;
    const idat = [];
    while (off + 8 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const type = buf.subarray(off + 4, off + 8).toString('ascii');
      if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
      off += 12 + len;
    }
    const raw = inflateSync(Buffer.concat(idat));
    const [r, g, b] = [raw[1], raw[2], raw[3]];
    if (r > 180 && g < 80 && b < 80) return 'red';
    if (b > 180 && r < 80) return 'blue';
    if (g > 180 && r < 80) return 'green';
    return `rgb(${r},${g},${b})`;
  } catch {
    return 'unreadable';
  }
}

/** Pure decision of what one fake chat-completion request returns (text and/or tool calls). */
export function decideFakeReply(req) {
  const msgs = req.messages ?? [];
  const last = msgs[msgs.length - 1];
  const reportDone = toolName(req, 'report_done');
  const askUser = toolName(req, 'ask_user');
  const cardAnswer = toolName(req, 'card_answer');

  // Follow-up after a tool call returned its result.
  if (last?.role === 'tool') {
    const prevAssistant = [...msgs].reverse().find((m) => m.role === 'assistant' && m.tool_calls?.length);
    const call = prevAssistant?.tool_calls?.find((c) => c.id === last.tool_call_id) ?? prevAssistant?.tool_calls?.[0];
    const fn = call?.function?.name ?? '';
    const out = textOf(last);

    if (fn === askUser || fn === reportDone) {
      // Taskdesk's askBeforeAnswer / cardNeedsText can reject a first card without chat text: retry with text.
      if (/not asked yet|no card was shown|answer .* first|not reported yet/i.test(out)) {
        let args = {};
        try { args = JSON.parse(call?.function?.arguments ?? '{}'); } catch {}
        return { text: 'Sure.', calls: [{ name: fn, args }] };
      }
      return { text: '' };
    }
    if (fn === cardAnswer) {
      return { text: '' };
    }
    if (fn === 'Read') {
      const word = /ZEBRA-\d+/i.exec(out)?.[0] ?? 'MISSING';
      return { calls: [{ name: reportDone, args: { summary: `Word: ${word}` } }] };
    }
    if (fn === 'Bash') {
      const copied = out.trim().split('\n').pop()?.trim() ?? '';
      return { calls: [{ name: reportDone, args: { summary: 'media ok', media: copied ? [copied] : [] } }] };
    }
    return { text: '' };
  }

  const text = textOf(last);
  // On handover, Taskdesk prepends a long [Taskdesk: this chat moved ...] transcript that contains earlier messages
  // (including nested [...] tags). The new user prompt itself is after the closing "]\n\n" of that block, and any
  // trailing "[Taskdesk: ...]" reminder sits at the end: isolate the user's own message.
  const withoutHandover = text.includes('--- End handover summary ---')
    ? text.slice(text.lastIndexOf('\n]\n\n') + 4)
    : text;
  const body = withoutHandover.replace(/\[Taskdesk:[\s\S]*?\]/g, '').trim();
  const allText = msgs.map(textOf).join('\n');

  // 1. Plain text + Markdown + done card
  if (body.includes('CANARY-TEXT-41')) {
    return {
      text: 'CANARY-TEXT-41\n\n```sh\necho canary\n```',
      calls: [{ name: reportDone, args: { summary: 'text ok' } }],
    };
  }

  // 2. Image in: extract uploaded path from composer's "Attached files" list and read real PNG pixels
  if (body.includes('[image #1]') && body.includes('One color fills all of it')) {
    const match = /- (\/[^\s)]+\.png)/i.exec(body);
    const color = match ? pngColorName(match[1]) : 'no-attachment';
    return { calls: [{ name: reportDone, args: { summary: `Color: ${color}` } }] };
  }

  // 3. Text file in: call Taskdesk's real Read tool on the uploaded file path
  if (body.includes('Read the attached text file')) {
    const match = /- (\/[^\s)]+\.txt)/i.exec(body);
    if (!match) return { calls: [{ name: reportDone, args: { summary: 'Word: NO-ATTACHMENT' } }] };
    return { calls: [{ name: 'Read', args: { file_path: match[1] } }] };
  }

  // 4. Question card: single pick + note
  if (body.includes('Canary: pick a fruit')) {
    return {
      calls: [{
        name: askUser,
        args: {
          question: 'Canary: pick a fruit',
          context: 'Pick one fruit and optionally add a note.',
          options: [{ label: 'Apple' }, { label: 'Pear' }, { label: 'Plum' }],
        },
      }],
    };
  }

  // 5. Question card: multi pick
  if (body.includes('Canary: pick colors')) {
    return {
      calls: [{
        name: askUser,
        args: {
          question: 'Canary: pick colors',
          multi: true,
          options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }],
        },
      }],
    };
  }

  // 6. Question card: written answer (input)
  if (body.includes('Canary: type the code')) {
    return {
      calls: [{
        name: askUser,
        args: {
          question: 'Canary: type the code',
          input: { placeholder: 'Code' },
        },
      }],
    };
  }

  // 7. Question card: explain (? -> card_answer)
  if (body.includes('Canary: which plan?')) {
    return {
      calls: [{
        name: askUser,
        args: {
          question: 'Canary: which plan?',
          options: [
            { label: 'Plan A', description: 'First option' },
            { label: 'Plan B', description: 'Second option' },
          ],
        },
      }],
    };
  }

  // 7b. Card question (?) arrived: answer inside the open card with card_answer
  const qid = /\b(q-[a-z0-9]+)\b/i.exec(text)?.[1];
  if (qid && body.includes('EXPLAIN-OK-62')) {
    return {
      calls: [{
        name: cardAnswer,
        args: { question: qid, text: 'Plan A is the recommended option: EXPLAIN-OK-62.' },
      }],
    };
  }

  // 8. Done card: next step
  if (body.includes('next step test') && body.includes('NEXT-STEP-5521')) {
    return {
      calls: [{
        name: reportDone,
        args: {
          summary: 'next step test',
          next_steps: [{
            label: 'Send the code',
            kind: 'here',
            description: 'Sends the canary next-step code back to the agent.',
            reply: 'NEXT-STEP-5521',
          }],
        },
      }],
    };
  }

  // 9. Media out: copy canary.png to ~/ui-walkthroughs/canary-<run>.png via real Bash tool
  if (body.includes('canary.png') && body.includes('ui-walkthroughs/canary-')) {
    const fileName = /(canary-[^\s)]+\.png)/.exec(body)?.[1] ?? 'canary-e2e.png';
    return {
      calls: [{
        name: 'Bash',
        args: { command: `mkdir -p "$HOME/ui-walkthroughs" && cp canary.png "$HOME/ui-walkthroughs/${fileName}" && printf '%s\n' "$HOME/ui-walkthroughs/${fileName}"` },
      }],
    };
  }

  // 10a. Handover part 1: note the code word
  if (body.includes('Remember this code word for later in this chat')) {
    return { calls: [{ name: reportDone, args: { summary: 'noted' } }] };
  }

  // 10b. Handover part 2: extract code word from earlier conversation / handover transcript
  if (body.includes('Which code word did I ask you to remember')) {
    const code = /ORCA-\d+/.exec(allText)?.[0] ?? 'FORGOTTEN';
    return { calls: [{ name: reportDone, args: { summary: `Remembered: ${code}` } }] };
  }

  // Default: user replied to an open card or clicked a next step — echo their exact message into report_done.
  return { calls: [{ name: reportDone, args: { summary: `Received: ${body || text.trim()}` } }] };
}

/** Starts a fake OpenAI/Ollama/LM-Studio server on 127.0.0.1:0. */
export async function startFakeEngine(model = 'fake-model') {
  let n = 0;
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    if (req.method === 'GET' && url.startsWith('/api/tags')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [{ name: model }] }));
      return;
    }
    if (req.method === 'POST' && url.startsWith('/api/show')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        parameters: 'num_ctx 128000',
        model_info: { 'general.context_length': 128000 },
      }));
      return;
    }
    if (req.method === 'GET' && url.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      requests.push(parsed);
      const reply = decideFakeReply(parsed);
      const id = `fake-${++n}`;
      const usage = { prompt_tokens: 120, completion_tokens: 24 };
      if (!parsed.stream) {
        // Non-streaming calls come from Taskdesk's orchestrator / title / brief helpers: always escalate cards cleanly.
        const sys = textOf(parsed.messages?.[0]).toLowerCase();
        const content = sys.includes('orchestrator') || sys.includes('escalate')
          ? JSON.stringify({ action: 'escalate', reason: 'Needs user choice.' })
          : (reply.text ?? 'Canary task');
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          id,
          model,
          choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage,
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      if (reply.text) {
        for (const chunk of reply.text.match(/.{1,12}/gs) ?? []) {
          send({ id, model, choices: [{ delta: { content: chunk } }] });
        }
      }
      (reply.calls ?? []).forEach((c, i) => {
        const args = JSON.stringify(c.args ?? {});
        send({
          id,
          model,
          choices: [{ delta: { tool_calls: [{ index: i, id: `call_${n}_${i}`, type: 'function', function: { name: c.name, arguments: args } }] } }],
        });
      });
      send({ id, model, choices: [{ delta: {}, finish_reason: reply.calls?.length ? 'tool_calls' : 'stop' }] });
      send({ id, model, choices: [], usage });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    model,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
