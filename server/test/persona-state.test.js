import test from 'node:test';
import assert from 'node:assert/strict';

import { currentState, renderState } from '../src/services/persona-state.js';

const FORBIDDEN_RP = /花店|包花|浇花|剪枝|搬花/;

test('persona-state: 工作日与周末全天 24 小时不包含强行花店打工角色扮演', () => {
    // 2026-12-28 为周一（工作日），2026-12-27 为周日（周末）
    const sampleDates = [
        [2026, 11, 28],
        [2026, 11, 27],
    ];

    for (const [y, m, d] of sampleDates) {
        for (let hour = 0; hour < 24; hour++) {
            const now = new Date(y, m, d, hour, 30, 0);
            const state = currentState(now);
            const rendered = renderState(now);

            assert.ok(state.period && state.activity && state.energy && state.tone);
            assert.doesNotMatch(
                rendered,
                FORBIDDEN_RP,
                `${y}-${m + 1}-${d} ${hour}:30 状态包含过度角色扮演词: ${rendered}`,
            );
        }
    }
});
