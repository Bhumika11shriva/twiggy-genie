const headers = () => ({
  'content-type': 'application/json',
  authorization: `Bearer ${localStorage.getItem('token') || ''}`,
});

export async function api(path, method = 'GET', body) {
  const res = await fetch(`/api${path}`, { method, headers: headers(), body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
}

/** Reads a server-sent event stream (fetch, so we can send the auth header). */
export async function stream(path, onEvent, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, { method, headers: headers(), body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const parts = buffer.split('\n\n');
    buffer = parts.pop();
    for (const part of parts) {
      const event = part.match(/^event: (.*)$/m)?.[1];
      const data = part.match(/^data: (.*)$/m)?.[1];
      if (event && data) onEvent(event, JSON.parse(data));
    }
  }
}
