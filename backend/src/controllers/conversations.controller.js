import { Message } from '../models/Message.js';
import { User } from '../models/User.js';
import { parsePagination } from '../middleware/validate.js';

export async function getUserConversations(req, res) {
  const userExists = await User.exists({ _id: req.normalizedPhone });
  if (!userExists) {
    return res.status(404).json({
      error: {
        code: 'USER_NOT_FOUND',
        message: 'User not found.',
      },
    });
  }

  const { page, limit, skip } = parsePagination(req.query);
  const filter = { userPhone: req.normalizedPhone };

  const [items, total] = await Promise.all([
    Message.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Message.countDocuments(filter),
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
