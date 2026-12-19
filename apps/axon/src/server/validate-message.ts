import { RequestError } from '../contracts/errors.js';
import { quotePrompt, validQuotes, validQuoteAnchors, type QuoteReference } from '../contracts/quotes.js';

export function validateMessage(text: string, quotes?: QuoteReference[], quoteAnchors?: unknown) {
  if (quotes !== undefined && !validQuotes(quotes)) throw new RequestError('INVALID_INPUT', '请检查引用原文、来源和批注。');
  if (quoteAnchors !== undefined && !validQuoteAnchors(quoteAnchors, quotes)) throw new RequestError('INVALID_INPUT', '引用位置无效。');
  const prompt = quotePrompt(text, quotes);
  if (!prompt) throw new RequestError('EMPTY_MESSAGE', '请输入消息。');
  if (Array.from(prompt).length > 16000) throw new RequestError('INVALID_INPUT', '消息和批注合计过长，请缩减后发送。');
}
