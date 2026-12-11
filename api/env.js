const app = require('../server/src/index.js');

module.exports = (req, res) => {
    req.url = '/env.js';
    return app(req, res);
};
