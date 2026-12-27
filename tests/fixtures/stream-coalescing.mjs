export const streamChunks = ['抱歉', ',', '刚才确实不太', '正常', '。', '现在', '我会', '连续', '回答', '。'];
export const streamText = streamChunks.join('');

// Real semantic transitions surround ten text deltas; empty siblings and
// transport metadata between them must never become assistant message items.
export function coalescingFrames(protocol, variant = 0) {
  const frames = [];
  if (protocol === 'chat_completions') {
    frames.push({ id: 'initial', choices: [{ index: 0, delta: { reasoning_content: '先检查', content: null } }] });
    const siblings = [
      { reasoning_content: '' }, { reasoning_content: null, reasoning: '' },
      { reasoning_content: '', reasoning: null }, { reasoning_content: null, reasoning: null }, { reasoning: '' },
    ];
    streamChunks.forEach((text, index) => {
      frames.push({
        ...(index % 2 === 0 ? { id: `relay-${index}` } : {}),
        choices: [{ index: 0, delta: { ...siblings[variant], role: 'assistant', content: text, tool_calls: [] } }],
      });
      frames.push({ choices: [], usage: { prompt_tokens: 20, completion_tokens: index + 1 } });
      frames.push({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [] } }] });
    });
    frames.push({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, '[DONE]');
  } else if (protocol === 'anthropic_messages') {
    frames.push(
      { type: 'message_start', message: { id: 'message', usage: { input_tokens: 20 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先检查' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'opaque-signature' } },
      { type: 'content_block_stop', index: 0 },
    );
    streamChunks.forEach((text, index) => {
      const block = index * 2 + 1;
      frames.push(
        { type: 'content_block_start', index: block, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: block, delta: { type: 'thinking_delta', thinking: '' } },
        { type: 'ping' },
        { type: 'message_delta', delta: {}, usage: { output_tokens: index + 1 } },
        { type: 'content_block_delta', index: block, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: block },
      );
    });
    frames.push({ type: 'message_stop' });
  } else if (protocol === 'gemini_native') {
    frames.push({ candidates: [{ content: { parts: [{ thought: true, text: '先检查' }] } }] });
    streamChunks.forEach((text, index) => {
      frames.push({ responseId: `relay-${index}`, candidates: [{ index: 0, content: { role: 'model', parts: [
        { thought: true, text: '' }, { text: null }, { text }, { thoughtSignature: 'opaque-metadata' },
      ] } }] });
      frames.push({ usageMetadata: { promptTokenCount: 20, candidatesTokenCount: index + 1 } });
    });
    frames.push({ candidates: [{ finishReason: 'STOP' }] });
  } else if (protocol === 'responses') {
    frames.push(
      { type: 'response.created', response: { id: 'response' } },
      { type: 'response.output_item.added', item: { type: 'message', id: 'stable-message', role: 'assistant', content: [] }, output_index: 0 },
    );
    streamChunks.forEach((text, index) => frames.push(
      { type: 'response.reasoning_summary_text.delta', delta: '', output_index: 1 },
      { type: 'response.in_progress', response: { id: `relay-${index}` } },
      { type: 'response.output_text.delta', delta: text, output_index: 0, content_index: 0 },
    ));
    frames.push(
      { type: 'response.output_item.done', item: { type: 'message', id: 'stable-message', role: 'assistant', content: [{ type: 'output_text', text: streamText }] }, output_index: 0 },
      { type: 'response.completed', response: { id: 'response', usage: { input_tokens: 20, output_tokens: 10 } } },
    );
  } else throw Error(`Unknown fixture protocol: ${protocol}`);
  return frames;
}

export function encodeSse(frame) {
  return `data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`;
}
