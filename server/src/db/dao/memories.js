// 长期记忆表读写：支持软删除（valid_until）与用户隔离。

import { getDatabase } from '../index.js';

class MemoriesDAO {
    listActive(userId) {
        const db = getDatabase();
        return db
            .prepare(
                `SELECT id, content, category, importance, created_at AS createdAt, updated_at AS updatedAt
                 FROM memories
                 WHERE user_id = ? AND valid_until IS NULL
                 ORDER BY importance DESC, updated_at DESC`,
            )
            .all(userId);
    }

    insert({ userId, content, category = 'fact', importance = 3 }) {
        const db = getDatabase();
        const now = Date.now();
        const info = db
            .prepare(
                `INSERT INTO memories (user_id, content, category, importance, created_at, updated_at, valid_until)
                 VALUES (?, ?, ?, ?, ?, ?, NULL)`,
            )
            .run(userId, content, category, Math.min(5, Math.max(1, Number(importance) || 3)), now, now);
        return info.lastInsertRowid;
    }

    invalidate(id, userId) {
        const db = getDatabase();
        const now = Date.now();
        return db
            .prepare(`UPDATE memories SET valid_until = ?, updated_at = ? WHERE id = ? AND user_id = ? AND valid_until IS NULL`)
            .run(now, now, id, userId).changes;
    }

    deleteById(id, userId) {
        return this.invalidate(id, userId);
    }
}

export default new MemoriesDAO();
