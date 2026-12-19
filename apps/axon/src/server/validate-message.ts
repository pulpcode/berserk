import { RequestError } from '../contracts/errors.js';
import { quotePrompt, validQuotes, type QuoteReference } from '../contracts/quotes.js';

export function validateMessage(text: string, quotes?: QuoteReference[]) {
  if (quotes !== undefined && !validQuotes(quotes)) throw new RequestError('INVALID_INPUT', '请检查引用原文、来源和批注。');
  const prompt = quotePrompt(text, quotes);
  if (!prompt) throw new RequestError('EMPTY_MESSAGE', '请输入消息。');
  if (Array.from(prompt).length > 16000) throw new RequestError('INVALID_INPUT', '消息和批注合计过长，请缩减后发送。');
}
