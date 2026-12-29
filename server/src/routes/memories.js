// POST /api/memories        读取当前用户的有效长期记忆
// POST /api/memories/delete 手动遗忘单条记忆

import { Router } from 'express';
import { success, fail, CODE } from '../http/respond.js';
import { requireUser } from '../middleware/auth.js';
import memoriesDAO from '../db/dao/memories.js';

const router = Router();

router.post('/', requireUser, (req, res) => {
    const memories = memoriesDAO.listActive(req.user.id);
    success(res, { memories });
});

router.post('/delete', requireUser, (req, res) => {
    const id = Number(req.body?.id);
    if (!Number.isInteger(id) || id <= 0) {
        return fail(res, 400, CODE.BAD_PARAM, '非法的记忆 id');
    }
    const deleted = memoriesDAO.deleteById(id, req.user.id);
    success(res, { deleted });
});

export default router;
