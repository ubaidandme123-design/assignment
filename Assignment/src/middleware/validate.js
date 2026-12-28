const AppError = require('../utils/AppError');

const formatZodIssues = (issues = []) =>
  issues
    .map((issue) => {
      const path = issue.path.length ? `${issue.path.join('.')}: ` : '';
      return `${path}${issue.message}`;
    })
    .join('; ');

/**
 * Zod validation middleware.
 * Express 5 note: req.query is read-only, so validated query values are stored
 * on req.validatedQuery and never assigned back to req.query.
 *
 * @param {import('zod').ZodTypeAny} schema
 * @param {'body' | 'query' | 'params'} source
 */
const validate = (schema, source = 'body') => (req, _res, next) => {
  const rawInput = source === 'body' ? req.body ?? {} : req[source] ?? {};
  const result = schema.safeParse(rawInput);

  if (!result.success) {
    return next(new AppError(formatZodIssues(result.error.issues), 400));
  }

  if (source === 'body') {
    req.body = result.data;
  } else if (source === 'query') {
    req.validatedQuery = result.data;
  } else if (source === 'params') {
    req.validatedParams = result.data;
  }

  return next();
};

module.exports = validate;
