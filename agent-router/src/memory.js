export class ConversationMemory {
  conversations = new Map();
  active = new Set();

  constructor(limit = 100, turns = 12) {
    this.limit = limit;
    this.turns = turns;
  }

  async turn(id, message, respond) {
    if (this.active.has(id)) throw Object.assign(new Error('Conversation already has a request in progress.'), {
      status: 409, code: 'CONVERSATION_BUSY',
    });
    this.active.add(id);
    try {
      const history = this.conversations.get(id) ?? [];
      const messages = [...history, { role: 'user', content: message }];
      const response = await respond(messages);
      this.conversations.delete(id);
      this.conversations.set(id, [...messages, { role: 'assistant', content: response.slice(0, 8000) }]
        .slice(-this.turns * 2));
      if (this.conversations.size > this.limit) this.conversations.delete(this.conversations.keys().next().value);
      return response;
    } finally {
      this.active.delete(id);
    }
  }
}
