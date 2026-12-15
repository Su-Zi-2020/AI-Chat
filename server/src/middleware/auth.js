// 登录态中间件：读完 cookie 里的 sid，查 sessions，挂 req.user。
// 未登录时 req.user 为 null，不直接拦截（由路由自己决定要不要登录）。

import { parseCookies } from './cookies.js';
import { fail, CODE } from '../http/respond.js';
import sessionsDAO from '../db/dao/sessions.js';
import usersDAO from '../db/dao/users.js';
import { config } from '../config/index.js';

export const SESSION_COOKIE = 'sid';

export function attachUser(req, _res, next) { // 把当前登录用户挂到 req 上
    const cookies = parseCookies(req.headers.cookie);
    const session = sessionsDAO.findValid(cookies[SESSION_COOKIE]);

    req.user = session ? usersDAO.findById(session.user_id) : null;
    next();
}

// 需要登录的接口挂这个；未登录直接 401，前端据此弹登录页
export function requireUser(req, res, next) {
    if (!req.user) {
        return fail(res, 401, CODE.UNAUTHORIZED, '请先用 GitHub 登录');
    }
    next();
}

/** 是否在控制台白名单里（login 不分大小写，也支持内部 user id） */
export function isAdmin(user) {
    if (!user) return false;
    const { logins, ids } = config.admin;
    if (!logins.length && !ids.length) return false; // 没配白名单 = 没人能进控制台
    return logins.includes(String(user.login ?? '').toLowerCase()) || ids.includes(user.id);
}

/** 控制台/模型设置专用：已登录 + 在白名单里 */
export function requireAdmin(req, res, next) {
    if (!req.user) {
        return fail(res, 401, CODE.UNAUTHORIZED, '请先用 GitHub 登录');
    }
    if (!isAdmin(req.user)) {
        return fail(res, 403, CODE.FORBIDDEN, '没有权限使用控制台');
    }
    next();
}
