import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { Complaint } from '../src/models/Complaint.js';
import { installInMemoryModels } from './helpers/inMemoryStore.js';

const TEST_CONFIG = {
  nodeEnv: 'test',
  port: 0,
  demoMode: true,
  apiAdminToken: 'super-secret-admin-token-12345',
  corsOrigins: ['http://localhost:5173'],
  whatsapp: {
    clientId: 'fraudsos-test',
    authPath: './.wwebjs_auth',
    allowedNumbers: ['+919876543210'],
  },
};

/**
 * Invoke an Express app in-process without binding a TCP port.
 */
function invokeApp(app, { method = 'GET', url = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = new PassThrough();
    req.method = method;
    req.url = url;
    req.originalUrl = url;
    req.headers = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );
    req.socket = new EventEmitter();
    req.socket.remoteAddress = '127.0.0.1';
    req.connection = req.socket;

    const chunks = [];
    const resHeaders = {};
    const res = new EventEmitter();
    res.statusCode = 200;
    res.locals = {};
    res.setHeader = (name, value) => {
      resHeaders[name.toLowerCase()] = value;
    };
    res.getHeader = (name) => resHeaders[name.toLowerCase()];
    res.removeHeader = (name) => {
      delete resHeaders[name.toLowerCase()];
    };
    res.writeHead = (code, hdrs = {}) => {
      res.statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) {
        resHeaders[k.toLowerCase()] = v;
      }
      return res;
    };
    res.write = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    };
    res.end = (chunk) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = raw ? JSON.parse(raw) : null;
      } catch {
        json = null;
      }
      resolve({ status: res.statusCode, headers: resHeaders, body: json, raw });
    };

    app.handle(req, res, (err) => {
      if (err) reject(err);
    });

    if (body !== null && body !== undefined) {
      const payload = typeof body === 'string' ? body : JSON.stringify(body);
      req.headers['content-length'] = String(Buffer.byteLength(payload));
      req.push(payload);
    }
    req.push(null);
  });
}

describe('REST API endpoints', () => {
  it('enforces auth, readiness, user/session/complaint reads, and PATCH validation', async (t) => {
    installInMemoryModels(t);

    await User.findByIdAndUpdate('+919876543210', {
      $setOnInsert: { _id: '+919876543210' },
      $set: { name: 'Asha', preferredLanguage: 'en' },
    });
    const draft = await Complaint.create({
      complaintRef: 'FSOS-20261229-ABC123',
      userPhone: '+919876543210',
      status: 'DRAFT',
    });
    await Session.create({
      userPhone: '+919876543210',
      chatId: '919876543210@c.us',
      currentState: 'MISSING_DETAILS',
      activeComplaintId: draft._id,
    });

    let readyFlag = false;
    const app = createApp({
      config: TEST_CONFIG,
      whatsappService: {
        isReady: () => readyFlag,
        getStatus: () => ({ initialized: true, authenticated: true, ready: readyFlag }),
      },
      dbReadyFn: () => readyFlag,
    });

    // 1. Health & Ready
    const healthRes = await invokeApp(app, { url: '/api/v1/health' });
    assert.equal(healthRes.status, 200);

    const notReadyRes = await invokeApp(app, { url: '/api/v1/ready' });
    assert.equal(notReadyRes.status, 503);

    readyFlag = true;
    const readyRes = await invokeApp(app, { url: '/api/v1/ready' });
    assert.equal(readyRes.status, 200);

    // 2. Auth enforcement
    const unauthRes = await invokeApp(app, { url: '/api/v1/users' });
    assert.equal(unauthRes.status, 401);

    const forbiddenRes = await invokeApp(app, {
      url: '/api/v1/users',
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(forbiddenRes.status, 403);

    const headers = {
      Authorization: `Bearer ${TEST_CONFIG.apiAdminToken}`,
      'Content-Type': 'application/json',
    };

    // 3. Protected reads
    const userRes = await invokeApp(app, { url: '/api/v1/users/%2B919876543210', headers });
    assert.equal(userRes.status, 200);
    assert.equal(userRes.body.data._id, '+919876543210');

    const sessionRes = await invokeApp(app, {
      url: '/api/v1/users/%2B919876543210/session',
      headers,
    });
    assert.equal(sessionRes.status, 200);

    // 4. PATCH draft complaint
    const patchRes = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/v1/complaints/${draft._id}`,
      headers,
      body: {
        victimDetails: { state: 'Karnataka' },
        transaction: { amountPaise: 500000, bankName: 'SBI' },
      },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.data.transaction.amountPaise, 500000);

    // 5. Reject PATCH on CONFIRMED complaint with 409
    draft.status = 'CONFIRMED';
    await draft.save();
    const conflictRes = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/v1/complaints/${draft._id}`,
      headers,
      body: { category: 'OTHER' },
    });
    assert.equal(conflictRes.status, 409);
  });
});
