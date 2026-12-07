import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const uri = 'ui://agent-router/date-time.html';
const mimeType = 'text/html;profile=mcp-app';
const html = await readFile(new URL('./ui/date-time.html', import.meta.url), 'utf8');

export function registerDateTimeApp(server) {
  server.registerTool('pick_date_time', {
    title: 'Choose a date and time',
    description: 'Open an interactive calendar and time picker when the user wants to choose a date and time. The selection is echoed back without booking anything.',
    inputSchema: z.strictObject({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: uri, visibility: ['model'] } },
  }, async () => ({
    content: [{ type: 'text', text: 'Use the date and time picker to select and confirm a local date and time.' }],
  }));

  server.registerTool('confirm_date_time', {
    title: 'Confirm selected date and time',
    description: 'Validate and echo the date and time the user selected in the picker.',
    inputSchema: z.strictObject({
      date: z.iso.date(),
      time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: uri, visibility: ['app'] } },
  }, async ({ date, time }) => ({
    content: [{ type: 'text', text: `You selected ${date} at ${time} (local time).` }],
    structuredContent: { date, time },
  }));

  server.registerResource('Date and time picker', uri, { mimeType }, async () => ({
    contents: [{ uri, mimeType, text: html }],
  }));
}
