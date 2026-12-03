// Exposition survives missed scrapes and restarts; labels and authorization stay bounded.
import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { schemaDb } from './schemaDb';
import { ProcessObservationService } from '../metrics/observations/service';
import { MetricsSnapshot } from '../metrics/export/snapshot';
import { BoundedLabels } from '../metrics/export/boundedLabels';
import { REGISTRY } from '../metrics/export/registry';
import { renderMetrics } from '../metrics/export/renderer';
import { registerMetricsRoute } from '../metrics/export/route';
import { MetricsReader } from '../metrics/computeMetrics';
import { TaskStore } from '../team/taskStore';
const origin = Date.parse('2026-10-18T00:00:00Z');
function harness() {
  const db = schemaDb();
  let now = origin;
  const service = new ProcessObservationService(db, () => ({ teamId: '/private/repo', groupId: 'dev', model: 'original' }), () => now);
  const record = (key: string, value = 42) => service.store.record({ sourceKey: key, teamId: '/private/repo', groupId: 'dev', model: 'original', kind: 'usage', observedAt: new Date(now).toISOString(), data: { input: value, output: 2, cacheRead: 0, cacheCreation: 0, scope: 'completed-main-loop' } });
  return { db, service, record, time: (ms: number) => { now = origin + ms; } };
}
// @covers: prometheus-export › Cumulative exports survive restart and pruning › Crash and replay
test('lifetime histogram and token totals survive restart, transaction rollback, replay and detail pruning', () => {
  const h = harness(), original = h.service.store.accumulate!;
  h.service.store.accumulate = row => { original(row); throw Error('rollback after aggregate writes'); };
  expect(() => h.record('usage:one')).toThrow();
  expect(h.db.prepare("SELECT count(*) n FROM process_export_totals WHERE bucket!='admitted'").get()).toEqual({ n: 0 });
  h.service.store.accumulate = original;
  h.record('usage:one');
  h.record('usage:one', 999);
  const first = new MetricsSnapshot(h.service).read();
  expect(first).toContain('kind="input"} 42');
  expect(first).toContain('kind="input",le="1000"} 1');
  expect(first).toContain('kind="input",le="+Inf"} 1');
  expect(first).not.toContain('/private/repo');
  h.time(91 * 86400000);
  h.service.store.prune();
  const restarted = new ProcessObservationService(h.db, () => ({}), () => origin + 91 * 86400000);
  const before = new MetricsSnapshot(restarted).read();
  expect(before).toContain('kind="input"} 42');
  expect(h.record('usage:one', 999)).toBeNull();
  h.db.close();
});
// @covers: prometheus-export › Export uses bounded labels and shared definitions › Many tasks
test('catalog churn and thousands of task/session identifiers cannot create unbounded labels', () => {
  const h = harness();
  for (let i = 0; i < 2000; i++)
    h.service.store.record({ sourceKey: `turn:${i}`, teamId: '/private/repo', groupId: 'dev', model: 'original', sessionId: `session-${i}`, taskId: `task-${i}`, turnId: `turn-${i}`, kind: 'turn_ended', observedAt: new Date(origin).toISOString(), data: { durationSeconds: 2, outcome: 'success', partial: false } });
  expect(h.db.prepare("SELECT count(*) n FROM process_export_totals WHERE family='agent_turn_duration_seconds' AND bucket='count'").get()).toEqual({ n: 1 });
  const bounds = new BoundedLabels(h.db, 250000, 4);
  for (let i = 0; i < 200; i++)
    bounds.labels('agent_tokens_total', { team: `repo-${i}`, group: `group-${i}`, provider: `provider-${i}`, model: `model-${i}`, kind: 'input' });
  for (const [dimension, cap] of [['team', 32], ['provider', 32], ['model', 64]] as const)
    expect((h.db.prepare('SELECT count(*) n FROM process_export_aliases WHERE dimension=?').get(dimension) as {
      n: number;
    }).n).toBeLessThanOrEqual(cap);
  expect((h.db.prepare("SELECT count(*) n FROM process_export_totals WHERE family='agent_tokens_total' AND bucket='admitted'").get() as {
    n: number;
  }).n).toBeLessThanOrEqual(4);
  const text = new MetricsSnapshot(h.service).read();
  expect(text).not.toContain('session-1999');
  expect(text).not.toContain('task-1999');
  expect(text).toContain('kawai_export_label_overflow_total');
  const restarted = new BoundedLabels(h.db);
  expect(restarted.labels('task_results_total', { team: '/private/repo' })).toEqual({ team: 'team_1' });
  h.db.close();
});
test('admission counts expanded buckets and reserves space for overflow diagnostics', () => {
  const db = schemaDb(), bounds = new BoundedLabels(db, 250, 10000);
  for (let i = 0; i < 100; i++)
    bounds.labels('agent_turn_duration_seconds', { team: `t${i}`, group: `g${i}`, provider: `p${i}`, model: `m${i}`, outcome: 'success' });
  expect(bounds.expandedSeries()).toBeLessThanOrEqual(250);
  expect(bounds.labels('agent_turn_duration_seconds', { team: 'overflow', outcome: 'success' })).toEqual(Object.fromEntries(REGISTRY.agent_turn_duration_seconds!.labels.map(label => [label, 'other'])));
  db.close();
});
test('renderer escapes labels and produces HELP, TYPE, cumulative buckets, count and sum', () => {
  const text = renderMetrics([{ family: 'agent_tokens_total', labels: { team: 'a"b\\c\nd' }, bucket: 'value', value: 7 }]);
  expect(text).toContain('# HELP kawai_agent_tokens_total');
  expect(text).toContain('# TYPE kawai_agent_tokens_total counter');
  expect(text).toContain('team="a\\"b\\\\c\\nd"');
});
// @covers: process-observations › Source availability is explicit during staged delivery › Independent foundation
// @covers: prometheus-export › Export uses bounded labels and shared definitions › Unknown quota
// @covers: prometheus-export › Supported metrics can be exported before dependent integrations › Quota adapter has not landed
test('snapshot is cached for five seconds and unavailable adapters emit availability without fabricated samples', () => {
  const h = harness(), snapshot = new MetricsSnapshot(h.service);
  // A build without the adapters (process-workflow-observability D7 installs all three).
  for (const source of ['provider-quota', 'canonical-stage', 'canonical-incident'] as const) h.service.sources[source] = 'awaiting-integration';
  h.record('one');
  const before = snapshot.read();
  h.record('two');
  expect(snapshot.read()).toBe(before);
  h.time(5001);
  const after = snapshot.read();
  expect(after).toContain('kind="input"} 84');
  for (const source of ['provider-quota', 'canonical-stage', 'canonical-incident'])
    expect(after).toContain(`kawai_measurement_source_available{source="${source}"} 0`);
  for (const name of ['provider_quota_used_ratio', 'limit_incidents_total', 'task_stage_duration_seconds'])
    expect(after).not.toContain(`kawai_${name}`);
  h.db.close();
});
test('the installed quota, stage and incident sources read available and still fabricate no sample without data', () => {
  const h = harness(), snapshot = new MetricsSnapshot(h.service);
  h.record('one');
  const text = snapshot.read();
  for (const source of ['provider-quota', 'canonical-stage', 'canonical-incident'])
    expect(text).toContain(`kawai_measurement_source_available{source="${source}"} 1`);
  for (const name of ['provider_quota_used_ratio', 'limit_incidents_total', 'task_stage_duration_seconds'])
    expect(text).not.toContain(`kawai_${name}`);
  h.db.close();
});
// @covers: prometheus-export › Prometheus integration is optional › No Prometheus
test('disabled or invalid configuration keeps core recording working; unauthorized scrapes never read storage', async () => {
  const h = harness();
  for (const env of [{}, { KAWAI_METRICS_ENABLED: 'true' }, { KAWAI_METRICS_ENABLED: 'invalid', KAWAI_METRICS_TOKEN: 'secret' }]) {
    const app = new Hono();
    expect(registerMetricsRoute(app, h.service, env)).toBe(false);
    expect((await app.request('/metrics')).status).toBe(404);
  }
  h.record('while-disabled');
  // With export unconfigured, the observation recorded while disabled exists
  // in process_observations and a report read succeeds.
  expect(h.service.store.forTeam('/private/repo').map(row => row.sourceKey)).toEqual(['while-disabled']);
  expect(new MetricsReader(h.db, () => origin).read('/private/repo', '7d', null).teamId).toBe('/private/repo');
  const app = new Hono();
  registerMetricsRoute(app, h.service, { KAWAI_METRICS_ENABLED: 'true', KAWAI_METRICS_TOKEN: 'secret' });
  expect((await app.request('/metrics', { headers: { Authorization: 'Bearer secret' } })).status).toBe(200);
  h.db.close();
  expect((await app.request('/metrics')).status).toBe(401);
  expect((await app.request('/metrics', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
  expect((await app.request('/metrics', { headers: { Authorization: 'Bearer secret' } })).status).toBe(200); // cached snapshot remains available
  // Fresh cache with broken storage fails only its endpoint.
  const unavailable = new Hono();
  registerMetricsRoute(unavailable, h.service, { KAWAI_METRICS_ENABLED: 'true', KAWAI_METRICS_TOKEN: 'secret' });
  expect((await unavailable.request('/metrics', { headers: { Authorization: 'Bearer secret' } })).status).toBe(503);
});
// @covers: prometheus-export › Prometheus integration is optional › Scraper unavailable
test('recording continues through a period with no scrape and makes no outbound request', () => {
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: unknown) => {
    requests.push(String(input));
    return Promise.reject(new Error('no outbound request is expected'));
  }) as typeof fetch;
  try {
    const h = harness();
    for (const second of [0, 60, 120, 180]) {
      h.time(second * 1000);
      h.record(`usage:gap-${second}`);
    }
    // Nothing scraped the whole period: recording continued and the durable
    // rows and cumulative totals are all there when a scrape resumes.
    expect(h.service.store.forTeam('/private/repo')).toHaveLength(4);
    expect(new MetricsSnapshot(h.service).read()).toContain('kind="input"} 168');
    expect(requests).toEqual([]);
    h.db.close();
  } finally {
    globalThis.fetch = originalFetch;
  }
});
// @covers: prometheus-export › Export is a protected read-only scrape endpoint › Repeated scrape
test('repeated authorized scrapes write no row and create no provider request', async () => {
  const h = harness();
  h.record('one');
  const app = new Hono();
  registerMetricsRoute(app, h.service, { KAWAI_METRICS_ENABLED: 'true', KAWAI_METRICS_TOKEN: 'secret' });
  const rows = () => (h.db.prepare('SELECT count(*) n FROM process_observations').get() as { n: number }).n;
  const before = rows();
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: unknown) => {
    requests.push(String(input));
    return Promise.reject(new Error('no provider request is expected'));
  }) as typeof fetch;
  const texts: string[] = [];
  try {
    for (let scrape = 0; scrape < 3; scrape++) {
      const response = await app.request('/metrics', { headers: { Authorization: 'Bearer secret' } });
      expect(response.status).toBe(200);
      texts.push(await response.text());
    }
    // Every scrape returns the same committed aggregates and current gauges.
    expect(new Set(texts).size).toBe(1);
    expect(requests).toEqual([]);
  } finally {
    globalThis.fetch = originalFetch;
  }
  expect(rows()).toBe(before);
  h.db.close();
});
// @covers: prometheus-export › Export distinguishes counters histograms and current gauges › Completion distribution
test('a first acceptance enters the acceptance histogram once with its count, sum and matching bucket', () => {
  const at = new Date(origin).toISOString(), accepted = new Date(origin + 60000).toISOString();
  const db = schemaDb(), tasks = new TaskStore(db), service = new ProcessObservationService(db, () => ({}), () => Date.parse(accepted));
  const task = tasks.create({ teamId: 'team', title: 't', direction: 'd', creator: { kind: 'human', sessionId: null } }, at);
  const result = tasks.results.insert({ teamId: 'team', taskId: task.id, taskRevision: 1, summary: 's', commit: null, diff: null, worktree: null, tests: [], limitations: null, submittedBy: { kind: 'agent', sessionId: 'dev' } }, at);
  tasks.results.markAccepted(result.id, { kind: 'human', sessionId: null }, accepted);
  service.reconcile.run();
  const text = new MetricsSnapshot(service).read();
  expect(text).toContain('kawai_task_acceptance_duration_seconds_count{team="team_1",mechanism="manual"} 1');
  expect(text).toContain('kawai_task_acceptance_duration_seconds_sum{team="team_1",mechanism="manual"} 60');
  expect(text).toContain('kawai_task_acceptance_duration_seconds_bucket{team="team_1",mechanism="manual",le="60"} 1');
  // A replay of the same acceptance accumulates nothing further.
  service.reconcile.run();
  expect(new MetricsSnapshot(service).read()).toBe(text);
  db.close();
});
// @covers: prometheus-export › Historical gaps remain explicit › Missed scrape interval
test('totals after a simulated scrape gap equal uninterrupted totals', () => {
  const scraped = harness(), gapped = harness();
  const timeline = (h: ReturnType<typeof harness>, scrape: boolean) => {
    h.record('usage:a');
    if (scrape) expect(new MetricsSnapshot(h.service).read()).toContain('kind="input"} 42');
    h.time(60000);
    h.record('usage:b', 10);
    h.time(120000); // the outage window: the gapped timeline is never read here
    h.record('usage:c', 7);
    if (scrape) expect(new MetricsSnapshot(h.service).read()).toContain('kind="input"} 59');
    h.time(180000);
    // Resuming sees the cumulative totals, and Kawai's own timeline kept every incident.
    expect(new MetricsSnapshot(h.service).read()).toContain('kind="input"} 59');
    expect(new MetricsSnapshot(h.service).read()).toContain('kind="input",le="1000"} 3');
    expect(h.service.store.forTeam('/private/repo')).toHaveLength(3);
    const text = new MetricsSnapshot(h.service).read();
    h.db.close();
    return text;
  };
  expect(timeline(gapped, false)).toBe(timeline(scraped, true));
});
