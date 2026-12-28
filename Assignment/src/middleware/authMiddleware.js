const jwt = require('jsonwebtoken');
const User = require('../models/User');
const AppError = require('../utils/AppError');

const extractToken = (req) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  if (req.cookies && req.cookies.token) {
    return req.cookies.token;
  }

  return null;
};

const protect = async (req, _res, next) => {
  try {
    const token = extractToken(req);
    if (!token) {
      return next(new AppError('Not authorized: authentication token missing', 401));
    }

    if (!process.env.JWT_SECRET) {
      return next(new AppError('Server authentication configuration error', 500));
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id);

    if (!user) {
      return next(new AppError('Not authorized: user no longer exists', 401));
    }

    req.user = user;
    return next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return next(new AppError('Not authorized: token has expired', 401));
    }
    if (err.name === 'JsonWebTokenError') {
      return next(new AppError('Not authorized: invalid token', 401));
    }
    return next(err);
  }
};

const authorize = (...roles) => (req, _res, next) => {
  if (!req.user) {
    return next(new AppError('Not authorized: authentication required', 401));
  }

  if (!roles.includes(req.user.role)) {
    return next(new AppError(`Forbidden: role '${req.user.role}' cannot access this resource`, 403));
  }

  return next();
};

module.exports = { protect, authorize };
