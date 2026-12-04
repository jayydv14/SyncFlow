function errorHandler(err, _req, res, _next) {
  const status = err.statusCode || 500;
  res.status(status).json({
    ok: false,
    error: err.message || 'Internal server error'
  });
}

module.exports = errorHandler;
