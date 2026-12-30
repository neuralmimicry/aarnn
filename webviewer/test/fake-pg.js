// Preloaded by webviewer.test.js (node -r): replaces the PostgreSQL client with one that
// connects at once and finds no neurons, so the server can be tested without a database.
const Module = require('module');

class Client {
    async connect() {}
    async query() { return { rows: [] }; }
}

const load = Module._load;
Module._load = function (name, ...rest) {
    return name === 'pg' ? { Client } : load.call(this, name, ...rest);
};
