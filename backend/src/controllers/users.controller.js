import { User } from '../models/User.js';
import { Session } from '../models/Session.js';
import { parsePagination } from '../middleware/validate.js';

export async function listUsers(req, res) {
  const { page, limit, skip } = parsePagination(req.query);
  const [items, total] = await Promise.all([
    User.find().sort({ updatedAt: -1 }).skip(skip).limit(limit).lean(),
    User.countDocuments(),
  ]);

  return res.json({
    data: items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    },
  });
}

export async function getUserByPhone(req, res) {
  const user = await User.findById(req.normalizedPhone).lean();
  if (!user) {
    return res.status(404).json({
      error: {
        code: 'USER_NOT_FOUND',
        message: 'User not found.',
      },
    });
  }
  return res.json({ data: user });
}

export async function getUserSession(req, res) {
  const session = await Session.findOne({ userPhone: req.normalizedPhone }).lean();
  if (!session) {
    return res.status(404).json({
      error: {
        code: 'SESSION_NOT_FOUND',
        message: 'Session not found for this user.',
      },
    });
  }
  return res.json({ data: session });
}
