import assert from 'node:assert/strict';
import dns from 'node:dns';
import dgram from 'node:dgram';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { isBlockedNetworkFunction, probeNetworkGuard } from './offline-network-guard.mjs';

const dnsQueryMethods = [
  'lookup',
  'lookupService',
  'resolve',
  'resolve4',
  'resolve6',
  'resolveAny',
  'resolveCaa',
  'resolveCname',
  'resolveMx',
  'resolveNaptr',
  'resolveNs',
  'resolvePtr',
  'resolveSoa',
  'resolveSrv',
  'resolveTlsa',
  'resolveTxt',
  'reverse',
];

test('offline QA marks instrumented Node network entry points as blocked', () => {
  assert.equal(isBlockedNetworkFunction(globalThis.fetch), true);
  assert.equal(isBlockedNetworkFunction(http.request), true);
  assert.equal(isBlockedNetworkFunction(http.get), true);
  assert.equal(isBlockedNetworkFunction(https.request), true);
  assert.equal(isBlockedNetworkFunction(https.get), true);
  assert.equal(isBlockedNetworkFunction(http2.connect), true);
  assert.equal(isBlockedNetworkFunction(net.connect), true);
  assert.equal(isBlockedNetworkFunction(net.createConnection), true);
  assert.equal(isBlockedNetworkFunction(net.Socket.prototype.connect), true);
  assert.equal(isBlockedNetworkFunction(tls.connect), true);
  assert.equal(isBlockedNetworkFunction(dgram.createSocket), true);
  assert.equal(probeNetworkGuard(), true);
});

test('offline QA blocks DNS module, promises, and resolver instance queries before lookup', () => {
  const resolver = new dns.Resolver();
  const promiseResolver = new dns.promises.Resolver();

  for (const method of dnsQueryMethods) {
    if (typeof dns[method] === 'function') {
      expectBlocked(`dns.${method}`, () => Reflect.apply(dns[method], dns, dnsArguments(method)));
    }
    if (typeof dns.promises[method] === 'function') {
      expectBlocked(`dns.promises.${method}`, () => Reflect.apply(dns.promises[method], dns.promises, dnsArguments(method)));
    }
    if (typeof resolver[method] === 'function') {
      expectBlocked(`dns.Resolver.${method}`, () => Reflect.apply(resolver[method], resolver, dnsArguments(method)));
    }
    if (typeof promiseResolver[method] === 'function') {
      expectBlocked(
        `dns.promises.Resolver.${method}`,
        () => Reflect.apply(promiseResolver[method], promiseResolver, dnsArguments(method)),
      );
    }
  }

  assert.equal(isBlockedNetworkFunction(dns.Resolver.prototype.resolve4), true);
  assert.equal(isBlockedNetworkFunction(dns.promises.Resolver.prototype.resolve4), true);
  if (typeof dns.resolveTlsa === 'function') {
    assert.equal(isBlockedNetworkFunction(dns.Resolver.prototype.resolveTlsa), true);
    assert.equal(isBlockedNetworkFunction(dns.promises.Resolver.prototype.resolveTlsa), true);
  }
});

test('offline QA rejects external, loopback, and inherited-descriptor socket requests', () => {
  const socket = new net.Socket();

  try {
    expectBlocked('net.connect', () => net.connect({ host: '203.0.113.1', port: 443 }));
    expectBlocked('net.createConnection', () => net.createConnection({ host: '127.0.0.1', port: 80 }));
    expectBlocked('net.Socket.connect', () => socket.connect({ host: 'localhost', port: 80 }));
    expectBlocked('net.connect', () => net.connect({ fd: 0 }));
    expectBlocked('http2.connect', () => http2.connect('https://example.invalid'));
    expectBlocked('fetch', () => globalThis.fetch('https://example.invalid'));
    process.stderr.write('OFFLINE_QA_SCENARIO_RESULT:network-negative-probes:passed\n');
  } catch (error) {
    process.stderr.write('OFFLINE_QA_SCENARIO_RESULT:network-negative-probes:failed\n');
    throw error;
  } finally {
    socket.destroy();
  }
});

test('offline QA denies Worker thread creation instead of allowing an unguarded isolate', () => {
  try {
    assert.throws(
      () => new Worker('require("node:worker_threads").parentPort.postMessage("started")', { eval: true }),
      (error) => error?.code === 'ERR_OFFLINE_QA_WORKER_THREADS_BLOCKED',
    );
    process.stderr.write('OFFLINE_QA_SCENARIO_RESULT:worker-thread-creation-blocked:passed\n');
  } catch (error) {
    process.stderr.write('OFFLINE_QA_SCENARIO_RESULT:worker-thread-creation-blocked:failed\n');
    throw error;
  }
});

function expectBlocked(operation, call) {
  process.stderr.write(`OFFLINE_QA_EXPECTED_NETWORK_ATTEMPT:${operation}:${process.pid}:1\n`);
  assert.throws(call, (error) => error?.code === 'ERR_OFFLINE_QA_NETWORK_BLOCKED');
}

function dnsArguments(method) {
  return method === 'lookupService'
    ? ['127.0.0.1', 80, () => undefined]
    : ['example.invalid', () => undefined];
}
