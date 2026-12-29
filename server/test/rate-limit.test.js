import test from 'node:test';
import assert from 'node:assert/strict';

import { createRateLimit } from '../src/middleware/rate-limit.js';
import { CODE } from '../src/http/respond.js';

function mockReq({ ip = '127.0.0.1', userId = null, xff = null } = {}) {
    return {
        ip,
        headers: xff ? { 'x-forwarded-for': xff } : {},
        socket: { remoteAddress: ip },
        user: userId ? { id: userId } : undefined,
    };
}

function mockRes() {
    const headers = new Map();
    return {
        statusCode: 200,
        body: null,
        headers,
        setHeader(k, v) {
            headers.set(k.toLowerCase(), v);
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
}

test('createRateLimit: 窗口内放行、超限返回 429 并带 Retry-After', () => {
    const limiter = createRateLimit({ name: 'test-chat', windowMs: 1000, max: 2 });

    let nextCalls = 0;
    for (let i = 0; i < 2; i++) {
        const res = mockRes();
        limiter(mockReq({ ip: '10.0.0.1', userId: 42 }), res, () => {
            nextCalls += 1;
        });
        assert.equal(res.statusCode, 200);
    }
    assert.equal(nextCalls, 2);

    // 第 3 次触发限流
    const blocked = mockRes();
    limiter(mockReq({ ip: '10.0.0.1', userId: 42 }), blocked, () => {
        nextCalls += 1;
    });
    assert.equal(nextCalls, 2);
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.body.code, CODE.TOO_MANY_REQUESTS);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    assert.equal(blocked.headers.get('x-ratelimit-remaining'), '0');
});

test('createRateLimit: 同一 userId 换 IP 仍受 userId 维度限制', () => {
    const limiter = createRateLimit({ name: 'test-uid', windowMs: 1000, max: 1 });

    let passed = 0;
    limiter(mockReq({ xff: '1.1.1.1', userId: 99 }), mockRes(), () => {
        passed += 1;
    });
    assert.equal(passed, 1);

    const res2 = mockRes();
    limiter(mockReq({ xff: '2.2.2.2', userId: 99 }), res2, () => {
        passed += 1;
    });
    assert.equal(passed, 1);
    assert.equal(res2.statusCode, 429);
});

test('createRateLimit: 窗口过期后恢复放行', async () => {
    const limiter = createRateLimit({ name: 'test-expire', windowMs: 40, max: 1 });

    let passed = 0;
    limiter(mockReq({ ip: '10.0.0.9' }), mockRes(), () => {
        passed += 1;
    });
    assert.equal(passed, 1);

    await new Promise((r) => setTimeout(r, 60));

    limiter(mockReq({ ip: '10.0.0.9' }), mockRes(), () => {
        passed += 1;
    });
    assert.equal(passed, 2);
});
