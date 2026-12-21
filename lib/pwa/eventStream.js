// Minimal Server-Sent Events writer (same idea as plugins/output/cdn/utils/eventStream.js, but with
// named JSON events and without the wildcard CORS header - these endpoints are session authenticated).
class EventStream {
  constructor(res) {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();
    this.res = res;
  }

  send(event, data) {
    if (this.res.writableEnded) return;
    this.res.write(`event: ${event}\n`);
    this.res.write(`data: ${JSON.stringify(data).replace(/[\n\r]/g, ' ')}\n\n`);
    if (typeof this.res.flush === 'function') this.res.flush();
  }

  progress(data) { this.send('progress', data); }
  result(data) { this.send('result', data); }
  error(message) { this.send('server-error', { message }); }
  end() { if (!this.res.writableEnded) this.res.end(); }
}

module.exports = EventStream;
