// Loaded before react-router-serve, which has no setting for this. Node closes idle connections after 5 seconds;
// a load balancer that reuses one at that moment gets a reset, and the shopper an error. Keep them longer than it does.
import http from "node:http";

const { createServer } = http;
http.createServer = (...args) => Object.assign(createServer(...args), { keepAliveTimeout: 75_000, headersTimeout: 80_000 });
