/** Minimal Telegram Bot API client: only the calls Rook uses. Long polling, no webhook server needed. */

export interface InlineButton { text: string; url?: string; callback_data?: string }
export type Keyboard = InlineButton[][];

export interface TgMessage { message_id: number; chat: { id: number }; text?: string; from?: { id: number } }
export interface TgCallback { id: string; data?: string; message?: TgMessage; from: { id: number } }
export interface TgUpdate { update_id: number; message?: TgMessage; callback_query?: TgCallback }

export interface SendOptions { keyboard?: Keyboard; replyTo?: number }

/** What the bot needs from Telegram. The real client and the test fake both implement this. */
export interface TelegramApi {
  send(chatId: number, html: string, o?: SendOptions): Promise<number>;
  edit(chatId: number, messageId: number, html: string, o?: SendOptions): Promise<void>;
  answer(callbackId: string, text?: string): Promise<void>;
  updates(offset: number, timeoutSec: number): Promise<TgUpdate[]>;
}

export class TelegramError extends Error {
  constructor(readonly method: string, readonly description: string, readonly retryAfter?: number) {
    super(`telegram ${method}: ${description}`);
  }
}

/** Escape text for parse_mode=HTML. */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Telegram rejects messages over 4096 characters; cut at a line break with a visible marker. */
export function fitMessage(html: string, max = 4000): string {
  if (html.length <= max) return html;
  const cut = html.lastIndexOf("\n", max - 20);
  return `${html.slice(0, cut > 0 ? cut : max - 20)}\n…`;
}

export class TelegramClient implements TelegramApi {
  private readonly base: string;
  constructor(token: string, private readonly fetchFn: typeof fetch = fetch) {
    if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set. Create a bot with @BotFather and put the token in .env");
    this.base = `https://api.telegram.org/bot${token}`;
  }

  private async call<T>(method: string, body: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    const res = await this.fetchFn(`${this.base}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json()) as { ok: boolean; result?: T; description?: string; parameters?: { retry_after?: number } };
    if (!json.ok) throw new TelegramError(method, json.description ?? `HTTP ${res.status}`, json.parameters?.retry_after);
    return json.result as T;
  }

  private markup(o?: SendOptions) {
    return o?.keyboard ? { reply_markup: { inline_keyboard: o.keyboard } } : {};
  }

  async send(chatId: number, html: string, o?: SendOptions) {
    const m = await this.call<TgMessage>("sendMessage", {
      chat_id: chatId, text: fitMessage(html), parse_mode: "HTML", link_preview_options: { is_disabled: true },
      ...(o?.replyTo ? { reply_parameters: { message_id: o.replyTo } } : {}), ...this.markup(o),
    });
    return m.message_id;
  }

  async edit(chatId: number, messageId: number, html: string, o?: SendOptions) {
    try {
      await this.call("editMessageText", {
        chat_id: chatId, message_id: messageId, text: fitMessage(html), parse_mode: "HTML",
        link_preview_options: { is_disabled: true }, ...this.markup(o),
      });
    } catch (e) {
      // Editing to identical content is harmless; anything else is a real error.
      if (!(e instanceof TelegramError && e.description.includes("message is not modified"))) throw e;
    }
  }

  async setCommands(cmds: { command: string; description: string }[]) {
    await this.call("setMyCommands", { commands: cmds });
  }

  async answer(callbackId: string, text?: string) {
    await this.call("answerCallbackQuery", { callback_query_id: callbackId, ...(text ? { text } : {}) });
  }

  updates(offset: number, timeoutSec: number) {
    return this.call<TgUpdate[]>("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["message", "callback_query"] }, (timeoutSec + 10) * 1000);
  }
}
