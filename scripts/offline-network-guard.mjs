import dns from 'node:dns';
import dgram from 'node:dgram';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import workerThreads from 'node:worker_threads';
import { syncBuiltinESMExports } from 'node:module';

const guardSymbol = Symbol.for('jackhammer.offline-qa.network-guard');
const markerSymbol = Symbol.for('jackhammer.offline-qa.blocked-network-function');
const existingGuard = Reflect.get(globalThis, guardSymbol);

if (existingGuard) {
  throw new Error('Offline QA network guard loaded more than once.');
}

const guardState = {
  version: 1,
  blockedAttempts: 0,
  probeCount: 0,
  localTransportConnections: 0,
};

Object.defineProperty(globalThis, guardSymbol, {
  configurable: false,
  enumerable: false,
  value: guardState,
  writable: false,
});

function blockNetworkAttempt(operation, probe = false) {
  if (probe) {
    guardState.probeCount += 1;
    process.stderr.write(`OFFLINE_QA_GUARD_PROBE:${process.pid}:${guardState.probeCount}\n`);
  } else {
    guardState.blockedAttempts += 1;
    process.stderr.write(`OFFLINE_QA_NETWORK_ATTEMPT:${operation}:${process.pid}:${guardState.blockedAttempts}\n`);
  }

  const error = new Error('Outbound network access is disabled during offline QA.');
  error.code = 'ERR_OFFLINE_QA_NETWORK_BLOCKED';
  throw error;
}

function createBlocker(operation) {
  const blocker = function blockedNetworkOperation() {
    return blockNetworkAttempt(operation);
  };
  Object.defineProperty(blocker, markerSymbol, { value: true });
  return blocker;
}

function isArgumentsObject(value) {
  return value !== null
    && typeof value === 'object'
    && Object.prototype.toString.call(value) === '[object Arguments]';
}

function getForwardedSocketOptions(value) {
  if (!isArgumentsObject(value) && !Array.isArray(value)) {
    return value;
  }

  const firstArgument = Object.getOwnPropertyDescriptor(value, '0');
  return firstArgument && Object.hasOwn(firstArgument, 'value') ? firstArgument.value : undefined;
}

function isLocalIpcPath(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return false;
  }

  if (process.platform === 'win32') {
    const normalized = value.toLowerCase();
    return normalized.startsWith('\\\\.\\pipe\\') || normalized.startsWith('\\\\?\\pipe\\');
  }

  return value.startsWith('/') || value.startsWith('\0');
}

function createSocketBlocker(target, key, operation) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || typeof descriptor.value !== 'function') {
    return;
  }

  const original = descriptor.value;
  const blocker = function guardedSocketConnection(...args) {
    const options = args[0];
    const forwardedOptions = getForwardedSocketOptions(options);
    const optionPath = typeof forwardedOptions === 'string'
      ? forwardedOptions
      : forwardedOptions !== null && typeof forwardedOptions === 'object'
        ? Reflect.get(forwardedOptions, 'path')
        : undefined;
    const localTransport = isLocalIpcPath(optionPath);

    if (!localTransport) {
      const optionKeys = forwardedOptions !== null && typeof forwardedOptions === 'object'
        ? Object.getOwnPropertyNames(forwardedOptions).slice(0, 8).join('+') || 'empty'
        : 'none';
      const nestedArguments = options !== null && typeof options === 'object'
        ? Object.getOwnPropertyNames(options).slice(0, 8).join('+') || 'empty'
        : 'none';
      const shape = [
        typeof forwardedOptions,
        `args-${args.length}`,
        typeof optionPath === 'string' ? 'path' : 'no-path',
        `path-${isLocalIpcPath(optionPath) ? 'local-ipc' : 'unqualified'}`,
        `keys-${optionKeys}`,
        `wrapper-${nestedArguments}`,
      ].join(',');
      process.stderr.write(`OFFLINE_QA_BLOCKED_SOCKET_SHAPE:${shape}:${process.pid}:${guardState.blockedAttempts + 1}\n`);
      return blockNetworkAttempt(operation);
    }

    guardState.localTransportConnections += 1;
    process.stderr.write(`OFFLINE_QA_LOCAL_TRANSPORT:${operation}:${process.pid}:${guardState.localTransportConnections}\n`);
    return Reflect.apply(original, this, args);
  };
  Object.defineProperty(blocker, markerSymbol, { value: true });

  Object.defineProperty(target, key, {
    ...descriptor,
    value: blocker,
  });
}

function replaceFunction(target, key, operation) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || typeof descriptor.value !== 'function') {
    return;
  }

  Object.defineProperty(target, key, {
    ...descriptor,
    value: createBlocker(operation),
  });
}

replaceFunction(globalThis, 'fetch', 'fetch');
replaceFunction(http, 'request', 'http.request');
replaceFunction(http, 'get', 'http.get');
replaceFunction(https, 'request', 'https.request');
replaceFunction(https, 'get', 'https.get');
replaceFunction(http2, 'connect', 'http2.connect');
createSocketBlocker(net, 'connect', 'net.connect');
createSocketBlocker(net, 'createConnection', 'net.createConnection');
createSocketBlocker(net.Socket.prototype, 'connect', 'net.Socket.connect');
replaceFunction(tls, 'connect', 'tls.connect');
replaceFunction(dgram, 'createSocket', 'dgram.createSocket');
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

const resolverPrototypes = [
  { target: dns.Resolver?.prototype, prefix: 'dns.Resolver' },
  { target: dns.promises.Resolver?.prototype, prefix: 'dns.promises.Resolver' },
];

for (const method of dnsQueryMethods) {
  replaceFunction(dns, method, `dns.${method}`);
  replaceFunction(dns.promises, method, `dns.promises.${method}`);
  for (const { target, prefix } of resolverPrototypes) {
    if (target) {
      replaceFunction(target, method, `${prefix}.${method}`);
    }
  }
}
replaceFunction(globalThis, 'WebSocket', 'WebSocket');

const workerDescriptor = Object.getOwnPropertyDescriptor(workerThreads, 'Worker');
if (workerDescriptor && typeof workerDescriptor.value === 'function') {
  class OfflineQaWorker {
    constructor() {
      const error = new Error('Worker threads are disabled during offline QA.');
      error.code = 'ERR_OFFLINE_QA_WORKER_THREADS_BLOCKED';
      throw error;
    }
  }

  Object.defineProperty(workerThreads, 'Worker', {
    ...workerDescriptor,
    value: OfflineQaWorker,
  });
}

syncBuiltinESMExports();

export function isBlockedNetworkFunction(value) {
  return typeof value === 'function' && Reflect.get(value, markerSymbol) === true;
}

export function probeNetworkGuard() {
  try {
    blockNetworkAttempt('guard-probe', true);
  } catch (error) {
    if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ERR_OFFLINE_QA_NETWORK_BLOCKED') {
      return true;
    }

    throw error;
  }

  return false;
}
