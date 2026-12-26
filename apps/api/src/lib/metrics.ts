// Lightweight in-process metrics (exposed to admins at /api/metrics). Kept dependency-free on purpose.
const publishDelays: number[] = [];

export const metrics = {
  startedAt: Date.now(),
  wsConnections: 0,
  wsConnectionsTotal: 0,
  wsSlowClientDisconnects: 0,
  replayGapsDetected: 0,
  replayGapsFilled: 0,
  reconcileFills: 0,
  aiJobFailures: 0,
  aiFallbacks: 0,
  aiJobsOk: 0,
  moderationRejected: 0,
  moderationUnavailable: 0,
  outboxPublished: 0,
  outboxErrors: 0,
  ballsCommitted: 0,
  simulatorHeartbeatAt: 0,
  recordPublishDelay(ms: number) {
    publishDelays.push(ms);
    if (publishDelays.length > 500) publishDelays.shift();
  },
  snapshot() {
    const s = [...publishDelays].sort((a, b) => a - b);
    const pct = (p: number) => (s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : null);
    const { recordPublishDelay: _r, snapshot: _s, ...rest } = this;
    return {
      ...rest,
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      simulatorHeartbeatAgeMs: this.simulatorHeartbeatAt ? Date.now() - this.simulatorHeartbeatAt : null,
      outboxPublishDelayMs: { p50: pct(50), p95: pct(95), max: s.length ? s[s.length - 1] : null, samples: s.length },
    };
  },
};
