import crypto from 'node:crypto';

/**
 * Constant-time admin bearer token authentication middleware.
 * Protects all endpoints exposing user, session, conversation, or complaint data.
 *
 * @param {string} expectedToken
 */
export function requireAdminAuth(expectedToken) {
  const expectedBuf = Buffer.from(expectedToken, 'utf8');

  return (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Missing or invalid Authorization header. Expected: Bearer <token>.',
        },
      });
    }

    const provided = authHeader.slice(7).trim();
    const providedBuf = Buffer.from(provided, 'utf8');

    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Invalid admin bearer token.',
        },
      });
    }

    return next();
  };
}
