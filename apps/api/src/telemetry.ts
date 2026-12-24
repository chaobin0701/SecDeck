import { NodeSDK } from '@opentelemetry/sdk-node';
import { trace, metrics, SpanStatusCode, type Span } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import {
  PeriodicExportingMetricReader,
  InMemoryMetricExporter,
  AggregationTemporality,
} from '@opentelemetry/sdk-metrics';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import type { FastifyInstance, FastifyRequest } from 'fastify';

let sdk: NodeSDK | undefined;
let memory: InMemorySpanExporter | undefined;
export function installTelemetry(app: FastifyInstance, enabled: boolean) {
  if (!enabled) return;
  if (!sdk) {
    const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    memory = endpoint ? undefined : new InMemorySpanExporter();
    sdk = new NodeSDK({
      serviceName: 'sentinelforge-api',
      traceExporter:
        memory ?? new OTLPTraceExporter({ url: `${endpoint!.replace(/\/$/, '')}/v1/traces` }),
      metricReaders: [
        new PeriodicExportingMetricReader({
          exporter: endpoint
            ? new OTLPMetricExporter({ url: `${endpoint.replace(/\/$/, '')}/v1/metrics` })
            : new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
          exportIntervalMillis: 10000,
        }),
      ],
    });
    sdk.start();
  }
  const tracer = trace.getTracer('sentinelforge-api');
  const meter = metrics.getMeter('sentinelforge-api');
  const count = meter.createCounter('http.server.requests');
  const duration = meter.createHistogram('http.server.duration', { unit: 'ms' });
  const spans = new WeakMap<FastifyRequest, { span: Span; start: number }>();
  app.addHook('onRequest', async (request) => {
    const route = request.routeOptions.url ?? 'unmatched';
    spans.set(request, {
      span: tracer.startSpan(`${request.method} ${route}`, {
        attributes: {
          'http.request.method': request.method,
          'http.route': route,
          'request.id': request.id,
        },
      }),
      start: performance.now(),
    });
  });
  app.addHook('onResponse', async (request, reply) => {
    const current = spans.get(request);
    if (!current) return;
    const elapsed = performance.now() - current.start;
    const attributes = {
      'http.route': request.routeOptions.url ?? 'unmatched',
      'http.response.status_code': reply.statusCode,
    };
    count.add(1, attributes);
    duration.record(elapsed, attributes);
    current.span.setAttributes(attributes);
    if (reply.statusCode >= 500) current.span.setStatus({ code: SpanStatusCode.ERROR });
    current.span.end();
    if ((memory?.getFinishedSpans().length ?? 0) > 500) memory?.reset();
  });
}
export function telemetryStatus() {
  return {
    enabled: Boolean(sdk),
    exporter: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? 'otlp' : 'memory',
    recentTraces:
      memory
        ?.getFinishedSpans()
        .slice(-20)
        .map((span) => ({
          name: span.name,
          traceId: span.spanContext().traceId,
          status: span.status.code,
        })) ?? [],
  };
}
export async function stopTelemetry() {
  await sdk?.shutdown();
}
