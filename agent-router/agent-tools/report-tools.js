import { tool } from 'ai';
import { z } from 'zod';

export const reportTools = [
  {
    name: 'report_formatSummary',
    owner: 'reporting-team',
    isEnabled: true,
    tool: tool({
      description: 'Format supplied facts as a titled Markdown bullet summary. Use when the user explicitly asks for a formatted report or summary of supplied facts. This tool does not retrieve data.',
      inputSchema: z.strictObject({
        title: z.string().trim().min(1).max(120),
        facts: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
      }),
      execute: async ({ title, facts }) => ({
        summary: [`## ${singleLine(title)}`, '', ...facts.map((fact) => `- ${singleLine(fact)}`)].join('\n'),
      }),
    }),
  },
];

function singleLine(text) {
  return text.replace(/[\r\n]+/g, ' ');
}
