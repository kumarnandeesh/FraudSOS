import { Complaint, COMPLAINT_STATUSES } from '../models/Complaint.js';
import { User } from '../models/User.js';
import { parsePagination } from '../middleware/validate.js';
import { applyComplaintUpdates } from '../services/complaint.service.js';

export async function listComplaints(req, res) {
  const { page, limit, skip } = parsePagination(req.query);
  const filter = {};

  if (req.query.status) {
    const status = String(req.query.status).trim().toUpperCase();
    if (!COMPLAINT_STATUSES.includes(status)) {
      return res.status(400).json({
        error: {
          code: 'INVALID_STATUS_FILTER',
          message: `Status filter must be one of: ${COMPLAINT_STATUSES.join(', ')}`,
        },
      });
    }
    filter.status = status;
  }

  const [items, total] = await Promise.all([
    Complaint.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Complaint.countDocuments(filter),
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

export async function getUserComplaints(req, res) {
  const userExists = await User.exists({ _id: req.normalizedPhone });
  if (!userExists) {
    return res.status(404).json({
      error: {
        code: 'USER_NOT_FOUND',
        message: 'User not found.',
      },
    });
  }

  const complaints = await Complaint.find({ userPhone: req.normalizedPhone })
    .sort({ createdAt: -1 })
    .lean();

  return res.json({ data: complaints });
}

export async function getComplaintById(req, res) {
  const complaint = await Complaint.findById(req.params.id).lean();
  if (!complaint) {
    return res.status(404).json({
      error: {
        code: 'COMPLAINT_NOT_FOUND',
        message: 'Complaint not found.',
      },
    });
  }
  return res.json({ data: complaint });
}

export async function patchComplaintById(req, res) {
  const complaint = await Complaint.findById(req.params.id);
  if (!complaint) {
    return res.status(404).json({
      error: {
        code: 'COMPLAINT_NOT_FOUND',
        message: 'Complaint not found.',
      },
    });
  }

  if (complaint.status === 'CONFIRMED') {
    return res.status(409).json({
      error: {
        code: 'COMPLAINT_ALREADY_CONFIRMED',
        message: 'Confirmed complaints cannot be edited.',
      },
    });
  }

  const updated = await applyComplaintUpdates(complaint, req.validatedBody, 'MANUAL_PATCH');
  return res.json({ data: updated });
}
