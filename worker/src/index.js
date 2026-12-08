/**
 * Brief2Quote Cloudflare Worker Entrypoint (plain ES module, zero dependencies).
 * Compatible with Cloudflare Workers (Dashboard or Workers Builds) AND direct Node.js import.
 */
import { handleRequest } from './core.js';

export default {
  async fetch(request, env = {}, ctx = null) {
    return handleRequest(request, env, { ctx });
  },
};
