import assert from 'node:assert/strict';
import dns from 'node:dns';
import dgram from 'node:dgram';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { test } from 'node:test';
import { isBlockedNetworkFunction, probeNetworkGuard } from './offline-network-guard.mjs';

test('offline QA blocks Node network entry points before any connection is opened', () => {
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
  assert.equal(isBlockedNetworkFunction(dns.lookup), true);
  assert.equal(isBlockedNetworkFunction(dns.promises.lookup), true);
  if (typeof globalThis.WebSocket === 'function') {
    assert.equal(isBlockedNetworkFunction(globalThis.WebSocket), true);
  }
  assert.equal(probeNetworkGuard(), true);
});

test('offline QA rejects external, loopback, and inherited-descriptor socket requests', () => {
  let expectedCall = 0;
  const expectBlocked = (operation, connect) => {
    process.stderr.write(`OFFLINE_QA_EXPECTED_NETWORK_ATTEMPT:${operation}:${process.pid}:${++expectedCall}\n`);
    assert.throws(connect, (error) => error?.code === 'ERR_OFFLINE_QA_NETWORK_BLOCKED');
  };
  const socket = new net.Socket();

  try {
    expectBlocked('net.connect', () => net.connect({ host: '203.0.113.1', port: 443 }));
    expectBlocked('net.createConnection', () => net.createConnection({ host: '127.0.0.1', port: 80 }));
    expectBlocked('net.Socket.connect', () => socket.connect({ host: 'localhost', port: 80 }));
    expectBlocked('net.connect', () => net.connect({ fd: 0 }));
    expectBlocked('dns.lookup', () => dns.lookup('example.invalid', () => undefined));
    expectBlocked('dns.promises.lookup', () => dns.promises.lookup('example.invalid'));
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
